/**
 * 播放关键帧本地缓存（IndexedDB）。
 *
 * 在放映室观看时通过离屏 <canvas> 采集 16:9 画面缩略图（WebP，单张约 12–22 KB），
 * 仅存本机浏览器供首页「最近播放」主推卡悬停预览，不上传服务器、不占用 localStorage。
 * 任何隐私模式/跨域/存储受限场景均静默降级，不影响播放。
 */

export interface PlaySnapshotFrame {
  blob: Blob
  /** 截帧对应的视频播放时刻（秒） */
  time: number
  /** 采集时间戳（ms） */
  capturedAt: number
}

interface PlaySnapshotRecord {
  bangumiId: number
  episodeSort: number | null
  frames: PlaySnapshotFrame[]
  updatedAt: number
}

const DB_NAME = 'anime-chat-snapshots'
const STORE_NAME = 'frames'
const DB_VERSION = 1
const MAX_FRAMES = 3
const MIN_FRAME_GAP_SEC = 45
const TARGET_WIDTH = 480
const TARGET_HEIGHT = 270
const PROBE_WIDTH = 48
const PROBE_HEIGHT = 27

let dbPromise: Promise<IDBDatabase | null> | null = null

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'bangumiId' })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => {
        dbPromise = null
        resolve(null)
      }
    } catch {
      dbPromise = null
      resolve(null)
    }
  })
  return dbPromise
}

/** 过滤全黑/全白转场帧，避免截出黑屏片头 */
function isUsableFrame(canvas: HTMLCanvasElement): boolean {
  try {
    const probe = document.createElement('canvas')
    probe.width = PROBE_WIDTH
    probe.height = PROBE_HEIGHT
    const pctx = probe.getContext('2d', { willReadFrequently: true })
    if (!pctx) return true
    pctx.drawImage(canvas, 0, 0, PROBE_WIDTH, PROBE_HEIGHT)
    const { data } = pctx.getImageData(0, 0, PROBE_WIDTH, PROBE_HEIGHT)
    const count = PROBE_WIDTH * PROBE_HEIGHT
    let sum = 0
    let sumSq = 0
    for (let i = 0; i < data.length; i += 4) {
      const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
      sum += luma
      sumSq += luma * luma
    }
    const mean = sum / count
    const variance = Math.max(0, sumSq / count - mean * mean)
    const stdDev = Math.sqrt(variance)
    if (mean < 16 || stdDev < 9) return false
    if (mean > 240 && stdDev < 12) return false
    return true
  } catch {
    return false
  }
}

function encodeCanvas(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob(
        (webp) => {
          if (webp && webp.size > 0) {
            resolve(webp)
            return
          }
          canvas.toBlob((jpeg) => resolve(jpeg && jpeg.size > 0 ? jpeg : null), 'image/jpeg', 0.8)
        },
        'image/webp',
        0.76,
      )
    } catch {
      resolve(null)
    }
  })
}

/** 从正在播放的 <video> 截取一帧 16:9 缩略图；黑屏或跨域受限时返回 null */
export async function captureVideoFrame(video: HTMLVideoElement | null): Promise<Blob | null> {
  if (!video || video.readyState < 2) return null
  const vw = video.videoWidth
  const vh = video.videoHeight
  if (!vw || !vh) return null

  try {
    const canvas = document.createElement('canvas')
    canvas.width = TARGET_WIDTH
    canvas.height = TARGET_HEIGHT
    const ctx = canvas.getContext('2d')
    if (!ctx) return null

    // 居中裁切为 16:9（等价 object-fit: cover），防止非 16:9 片源拉伸变形
    const srcRatio = vw / vh
    const dstRatio = TARGET_WIDTH / TARGET_HEIGHT
    let sx = 0
    let sy = 0
    let sw = vw
    let sh = vh
    if (srcRatio > dstRatio) {
      sw = vh * dstRatio
      sx = (vw - sw) / 2
    } else if (srcRatio < dstRatio) {
      sh = vw / dstRatio
      sy = (vh - sh) / 2
    }

    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, TARGET_WIDTH, TARGET_HEIGHT)
    if (!isUsableFrame(canvas)) return null
    return await encodeCanvas(canvas)
  } catch {
    return null
  }
}

/** 写入一帧关键帧（同番最多保留 3 帧、按视频时刻升序，切集时自动重置） */
export async function savePlaySnapshot(
  bangumiId: number,
  episodeSort: number | null,
  time: number,
  blob: Blob,
): Promise<void> {
  if (!bangumiId || !Number.isFinite(time) || time < 0 || !blob || blob.size === 0) return
  const db = await openDb()
  if (!db) return

  const now = Date.now()
  const roundedTime = Math.floor(time)

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      const getReq = store.get(bangumiId)

      getReq.onsuccess = () => {
        const existing = getReq.result as PlaySnapshotRecord | undefined
        const sameEpisode =
          existing &&
          (episodeSort == null ||
            existing.episodeSort == null ||
            existing.episodeSort === episodeSort)

        const frames: PlaySnapshotFrame[] = sameEpisode ? [...existing.frames] : []
        const nextFrame: PlaySnapshotFrame = { blob, time: roundedTime, capturedAt: now }

        const nearIdx = frames.findIndex((f) => Math.abs(f.time - roundedTime) < MIN_FRAME_GAP_SEC)
        if (nearIdx >= 0) {
          frames[nearIdx] = nextFrame
        } else if (frames.length < MAX_FRAMES) {
          frames.push(nextFrame)
        } else {
          let oldestIdx = 0
          for (let i = 1; i < frames.length; i++) {
            if (frames[i].capturedAt < frames[oldestIdx].capturedAt) oldestIdx = i
          }
          frames[oldestIdx] = nextFrame
        }

        frames.sort((a, b) => a.time - b.time)

        const record: PlaySnapshotRecord = {
          bangumiId,
          episodeSort: episodeSort ?? existing?.episodeSort ?? null,
          frames,
          updatedAt: now,
        }
        store.put(record)
      }

      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

/** 读取某部番已缓存的关键帧（若传入 episodeSort 且与缓存集数不匹配则忽略旧集画面） */
export async function getPlaySnapshots(
  bangumiId: number,
  episodeSort?: number | null,
): Promise<PlaySnapshotFrame[]> {
  if (!bangumiId) return []
  const db = await openDb()
  if (!db) return []

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).get(bangumiId)
      req.onsuccess = () => {
        const record = req.result as PlaySnapshotRecord | undefined
        if (!record?.frames?.length) {
          resolve([])
          return
        }
        if (
          episodeSort != null &&
          record.episodeSort != null &&
          record.episodeSort !== episodeSort
        ) {
          resolve([])
          return
        }
        resolve(record.frames)
      }
      req.onerror = () => resolve([])
    } catch {
      resolve([])
    }
  })
}

/** 清理已不在近 30 天播放记录中的过期截帧 */
export async function prunePlaySnapshots(keepBangumiIds: number[]): Promise<void> {
  const db = await openDb()
  if (!db) return
  const keep = new Set(keepBangumiIds)

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      const keysReq = store.getAllKeys()
      keysReq.onsuccess = () => {
        for (const key of keysReq.result) {
          if (typeof key === 'number' && !keep.has(key)) {
            store.delete(key)
          }
        }
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}
