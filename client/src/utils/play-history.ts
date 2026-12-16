import localCache from '@/utils/cache'
import { prunePlaySnapshots } from '@/utils/play-snapshots'

/** 最近播放记录（localStorage，单设备） */
export interface PlayHistoryItem {
  bangumiId: number
  title: string
  cover: string
  episodeSort: number | null
  /** 集标题（可选） */
  episodeName?: string
  /** 当前集已观看位置（秒） */
  currentTime?: number
  /** 当前集总时长（秒） */
  duration?: number
  /** 最近播放时间戳（ms） */
  time: number
}

const HISTORY_KEY = 'playHistory'
const HISTORY_MAX = 20
const HISTORY_TTL_MS = 30 * 24 * 60 * 60 * 1000

function isValidHistoryItem(item: unknown, now: number): item is PlayHistoryItem {
  if (!item || typeof item !== 'object') return false
  const record = item as Partial<PlayHistoryItem>
  return (
    typeof record.bangumiId === 'number' &&
    typeof record.time === 'number' &&
    Number.isFinite(record.time) &&
    record.time > 0 &&
    now - record.time <= HISTORY_TTL_MS
  )
}

export function getPlayHistory(): PlayHistoryItem[] {
  const raw = localCache.getCache(HISTORY_KEY)
  if (!Array.isArray(raw)) return []
  const now = Date.now()
  const valid = raw.filter((item) => isValidHistoryItem(item, now)).slice(0, HISTORY_MAX)
  if (valid.length !== raw.length) {
    localCache.setCache(HISTORY_KEY, valid)
    void prunePlaySnapshots(valid.map((v) => v.bangumiId))
  }
  return valid
}

/** 记录一次播放：同番剧去重（保留最新集），仅保留近 30 天、上限 20 条 */
export function addPlayHistory(item: PlayHistoryItem): PlayHistoryItem[] {
  if (!item || typeof item.bangumiId !== 'number') return getPlayHistory()
  const now = Date.now()
  const time = item.time || now
  if (!Number.isFinite(time) || time <= 0 || now - time > HISTORY_TTL_MS) {
    return getPlayHistory()
  }
  const existing = getPlayHistory()
  const prev = existing.find((it) => it.bangumiId === item.bangumiId)
  const rest = existing.filter((it) => it.bangumiId !== item.bangumiId)
  const nextEp = item.episodeSort ?? null
  const sameEp = prev != null && prev.episodeSort === nextEp

  const next = [
    {
      bangumiId: item.bangumiId,
      title: item.title || prev?.title || `番剧 #${item.bangumiId}`,
      cover: item.cover || prev?.cover || '',
      episodeSort: nextEp,
      episodeName: item.episodeName ?? (sameEp ? prev?.episodeName : undefined),
      currentTime: item.currentTime ?? (sameEp ? prev?.currentTime : undefined),
      duration: item.duration ?? (sameEp ? prev?.duration : undefined),
      time,
    },
    ...rest,
  ].slice(0, HISTORY_MAX)
  localCache.setCache(HISTORY_KEY, next)
  if (existing.length >= HISTORY_MAX) {
    void prunePlaySnapshots(next.map((v) => v.bangumiId))
  }
  return next
}

/** 更新当前番剧的秒级观看进度（不覆盖封面与集名） */
export function updatePlayProgress(
  bangumiId: number,
  currentTime: number,
  duration?: number,
  episodeSort?: number | null,
): void {
  if (!bangumiId || !Number.isFinite(currentTime) || currentTime < 0) return
  const list = getPlayHistory()
  const idx = list.findIndex((it) => it.bangumiId === bangumiId)
  if (idx < 0) return

  const target = list[idx]
  if (episodeSort != null && target.episodeSort != null && target.episodeSort !== episodeSort) {
    return
  }

  const nextDuration =
    duration && Number.isFinite(duration) && duration > 0 ? Math.floor(duration) : target.duration
  list[idx] = {
    ...target,
    currentTime: Math.floor(currentTime),
    duration: nextDuration,
    time: Date.now(),
  }
  localCache.setCache(HISTORY_KEY, list)
}
