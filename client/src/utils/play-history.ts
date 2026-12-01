import localCache from '@/utils/cache'

/** 最近播放记录（localStorage，单设备） */
export interface PlayHistoryItem {
  bangumiId: number
  title: string
  cover: string
  episodeSort: number | null
  /** 集标题（可选，如「第 3 话 · 标题」） */
  episodeName?: string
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
  const rest = getPlayHistory().filter((it) => it.bangumiId !== item.bangumiId)
  const next = [
    {
      bangumiId: item.bangumiId,
      title: item.title || `番剧 #${item.bangumiId}`,
      cover: item.cover || '',
      episodeSort: item.episodeSort ?? null,
      episodeName: item.episodeName,
      time,
    },
    ...rest,
  ].slice(0, HISTORY_MAX)
  localCache.setCache(HISTORY_KEY, next)
  return next
}
