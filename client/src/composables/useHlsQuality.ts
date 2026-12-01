import type { Ref } from 'vue'
import type { PlaybackSessionView, TranscodeQuality, TranscodeQualityOption } from '@/api/playback'

const QUALITY_STORAGE_KEY = 'player-hls-quality-v2'
const REMUX_FAILED_PREFIX = 'player-hls-remux-failed:'
const VALID_QUALITIES = new Set<TranscodeQuality>(['remux', 'source', '720p', '480p'])

function readSavedQuality(): TranscodeQuality | null {
  try {
    const v = localStorage.getItem(QUALITY_STORAGE_KEY) as TranscodeQuality | null
    return v && VALID_QUALITIES.has(v) ? v : null
  } catch {
    return null
  }
}

/** 根据后端探测的片源编码生成端侧能力探测键（区分 H.264 / HEVC 8-bit / HEVC 10-bit） */
function resolveRemuxCodecKey(s: PlaybackSessionView | null): string | null {
  if (!s?.videoCodec) return null
  const codec = s.videoCodec.toLowerCase()
  if (codec === 'h264' || codec === 'avc' || codec === 'avc1') return 'h264'
  if (codec === 'hevc' || codec === 'h265') {
    const is10Bit =
      /main\s*10/i.test(s.videoProfile || '') || /10(le|be)?/i.test(s.videoPixFmt || '')
    return is10Bit ? 'hevc-10bit' : 'hevc-8bit'
  }
  return null
}

function isRemuxMarkedFailed(codecKey: string): boolean {
  try {
    return sessionStorage.getItem(`${REMUX_FAILED_PREFIX}${codecKey}`) === '1'
  } catch {
    return false
  }
}

/** 精确探测当前浏览器 MSE / 原生 HLS 是否支持该片源 fMP4 无损直出 */
function probeBrowserDirectSupport(codecKey: string): boolean {
  if (typeof window === 'undefined') return false
  if (typeof MediaSource !== 'undefined' && typeof MediaSource.isTypeSupported === 'function') {
    if (codecKey === 'h264') {
      return MediaSource.isTypeSupported('video/mp4; codecs="avc1.640028"')
    }
    if (codecKey === 'hevc-10bit') {
      return (
        MediaSource.isTypeSupported('video/mp4; codecs="hvc1.2.4.L123.B0"') ||
        MediaSource.isTypeSupported('video/mp4; codecs="hvc1.2.4.L120.90"')
      )
    }
    if (codecKey === 'hevc-8bit') {
      return (
        MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90"') ||
        MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L123.B0"')
      )
    }
    return false
  }
  // iOS Safari 无 MSE，但原生 <video> 支持 fMP4 HEVC / H.264 HLS
  try {
    const v = document.createElement('video')
    return v.canPlayType('application/vnd.apple.mpegurl') !== ''
  } catch {
    return false
  }
}

/**
 * HLS 清晰度选择（点播室 / 放映室共用，偏好写入 localStorage）：
 *
 * - 支持且文件 `ready` 时，默认推荐 `remux`（原画直出·零转码，2.7s 封装后全程 0 CPU）；
 * - 不支持 HEVC 的端（如 Firefox / 部分微信 WebView）自动回退服务端推荐的 H.264 档位（2C2G 默认 720p）；
 * - 若某台设备 MSE 误报导致直出解码失败，调用 `markRemuxFailed()` 立刻无感降级到 720p 并在本会话记住。
 */
export function useHlsQuality(session: Ref<PlaybackSessionView | null>) {
  const savedQuality = ref<TranscodeQuality | null>(readSavedQuality())
  const runtimeFailedCodecs = ref<Set<string>>(new Set())

  const codecKey = computed(() => resolveRemuxCodecKey(session.value))

  const directRemuxAvailable = computed<boolean>(() => {
    const s = session.value
    if (!s?.remuxRequired || !s.directRemuxSupported || s.status !== 'ready') return false
    const key = codecKey.value
    if (!key) return false
    if (runtimeFailedCodecs.value.has(key) || isRemuxMarkedFailed(key)) return false
    return probeBrowserDirectSupport(key)
  })

  const qualityOptions = computed<TranscodeQualityOption[]>(() => {
    const s = session.value
    if (!s?.remuxRequired) return []
    const base: TranscodeQualityOption[] = s.transcodeQualities?.length
      ? s.transcodeQualities.map((q) => ({ ...q }))
      : [
          { key: 'source', label: '原画', height: 0 },
          { key: '720p', label: '高清 720p', height: 720 },
          { key: '480p', label: '流畅 480p', height: 480 },
        ]
    if (!directRemuxAvailable.value) return base

    const srcHeight = base.find((q) => q.key === 'source')?.height || 0
    const renamed = base.map((q) =>
      q.key === 'source'
        ? { ...q, label: srcHeight > 0 ? `原画转码 ${srcHeight}p` : '原画转码' }
        : q,
    )
    return [
      {
        key: 'remux',
        label: srcHeight > 0 ? `原画直出 ${srcHeight}p（零转码）` : '原画直出（零转码）',
        height: srcHeight,
      },
      ...renamed,
    ]
  })

  const defaultQuality = computed<TranscodeQuality>(() => {
    if (directRemuxAvailable.value) return 'remux'
    return session.value?.defaultQuality || '720p'
  })

  const activeQuality = computed<TranscodeQuality>(() => {
    const opts = qualityOptions.value
    const saved = savedQuality.value
    if (saved && opts.some((o) => o.key === saved)) {
      return saved
    }
    const def = defaultQuality.value
    if (opts.some((o) => o.key === def)) return def
    return opts[0]?.key || 'source'
  })

  function setQuality(q: string) {
    if (!VALID_QUALITIES.has(q as TranscodeQuality)) return
    const next = q as TranscodeQuality
    savedQuality.value = next
    try {
      localStorage.setItem(QUALITY_STORAGE_KEY, next)
    } catch {
      /* ignore */
    }
  }

  /** 原画直出播放异常时无感降级到 H.264 推荐档位，并在当前会话内记住该编码不走直出 */
  function markRemuxFailed(): TranscodeQuality {
    const key = codecKey.value
    if (key) {
      const next = new Set(runtimeFailedCodecs.value)
      next.add(key)
      runtimeFailedCodecs.value = next
      try {
        sessionStorage.setItem(`${REMUX_FAILED_PREFIX}${key}`, '1')
      } catch {
        /* ignore */
      }
    }
    if (savedQuality.value === 'remux') {
      savedQuality.value = null
      try {
        localStorage.removeItem(QUALITY_STORAGE_KEY)
      } catch {
        /* ignore */
      }
    }
    return session.value?.defaultQuality || '720p'
  }

  return {
    qualityOptions,
    defaultQuality,
    activeQuality,
    directRemuxAvailable,
    setQuality,
    markRemuxFailed,
  }
}
