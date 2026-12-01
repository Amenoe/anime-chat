import type { Ref } from 'vue'
import type { PlaybackSessionView, TranscodeQuality, TranscodeQualityOption } from '@/api/playback'

const QUALITY_STORAGE_KEY = 'player-hls-quality'
const VALID_QUALITIES = new Set<TranscodeQuality>(['source', '720p', '480p'])

function readSavedQuality(): TranscodeQuality | null {
  try {
    const v = localStorage.getItem(QUALITY_STORAGE_KEY) as TranscodeQuality | null
    return v && VALID_QUALITIES.has(v) ? v : null
  } catch {
    return null
  }
}

/**
 * 转码清晰度选择（点播室 / 放映室共用，偏好写入 localStorage）。
 *
 * - 未手动选过时跟随服务端推荐档位 `session.defaultQuality`（2C2G 默认 720p，高配/硬解默认原画）；
 * - 用户一旦手动选择（如切回原画 1080p 或 480p），后续播放优先沿用该偏好。
 */
export function useHlsQuality(session: Ref<PlaybackSessionView | null>) {
  const savedQuality = ref<TranscodeQuality | null>(readSavedQuality())

  const qualityOptions = computed<TranscodeQualityOption[]>(() => {
    const s = session.value
    if (!s?.remuxRequired) return []
    return s.transcodeQualities?.length
      ? s.transcodeQualities
      : [
          { key: 'source', label: '原画', height: 0 },
          { key: '720p', label: '高清 720p', height: 720 },
          { key: '480p', label: '流畅 480p', height: 480 },
        ]
  })

  const defaultQuality = computed<TranscodeQuality>(() => session.value?.defaultQuality || '720p')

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

  return {
    qualityOptions,
    defaultQuality,
    activeQuality,
    setQuality,
  }
}
