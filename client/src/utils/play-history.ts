import {
  fetchPlayHistory,
  syncPlayHistoryBatch,
  upsertPlayHistory,
  type IPlayHistoryRow,
  type IPlayHistoryUpsertPayload,
} from '@/api/play-history'
import localCache from '@/utils/cache'
import { prunePlaySnapshots } from '@/utils/play-snapshots'

/** 最近播放记录（按账号隔离的本地缓存 + 数据库跨设备同步） */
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

const LEGACY_HISTORY_KEY = 'playHistory'
const HISTORY_KEY_PREFIX = 'playHistory:'
const HISTORY_MAX = 20
const HISTORY_TTL_MS = 30 * 24 * 60 * 60 * 1000
const SYNC_MIN_INTERVAL_MS = 15_000
const REMOTE_PROGRESS_INTERVAL_MS = 30_000

const syncedUsersInSession = new Set<string>()
const lastProgressSyncAt = new Map<number, number>()
let activeSyncUserId = ''
let activeSyncPromise: Promise<PlayHistoryItem[]> | null = null
let lastSyncAt = 0

function resolveUserId(explicitUserId?: string | null): string {
  if (explicitUserId && typeof explicitUserId === 'string') return explicitUserId
  const cachedUser = localCache.getCache('userInfo') as { user_id?: string } | null
  return typeof cachedUser?.user_id === 'string' ? cachedUser.user_id : ''
}

function storageKeyFor(userId: string): string {
  return userId ? `${HISTORY_KEY_PREFIX}${userId}` : `${HISTORY_KEY_PREFIX}anon`
}

function hasAuthToken(): boolean {
  const token = localCache.getCache('token')
  return typeof token === 'string' && token.trim().length > 0
}

function isValidHistoryItem(item: unknown, now: number): item is PlayHistoryItem {
  if (!item || typeof item !== 'object') return false
  const record = item as Partial<PlayHistoryItem>
  return (
    typeof record.bangumiId === 'number' &&
    Number.isFinite(record.bangumiId) &&
    record.bangumiId > 0 &&
    typeof record.time === 'number' &&
    Number.isFinite(record.time) &&
    record.time > 0 &&
    now - record.time <= HISTORY_TTL_MS
  )
}

function normalizeList(
  items: unknown,
  now = Date.now(),
): { valid: PlayHistoryItem[]; changed: boolean } {
  if (!Array.isArray(items)) return { valid: [], changed: false }
  const dedup = new Map<number, PlayHistoryItem>()
  for (const raw of items) {
    if (!isValidHistoryItem(raw, now)) continue
    const prev = dedup.get(raw.bangumiId)
    if (!prev || raw.time > prev.time) {
      dedup.set(raw.bangumiId, raw)
    }
  }
  const valid = [...dedup.values()].sort((a, b) => b.time - a.time).slice(0, HISTORY_MAX)
  return { valid, changed: valid.length !== items.length }
}

/** 一次性把旧全局 `playHistory` 迁移到当前账号隔离键，避免老用户升级丢历史 */
function migrateLegacyIfNeeded(userId: string): void {
  if (!userId) return
  const scopedKey = storageKeyFor(userId)
  if (localCache.getCache(scopedKey) != null) return
  const legacyRaw = localCache.getCache(LEGACY_HISTORY_KEY)
  if (!Array.isArray(legacyRaw)) return
  const { valid } = normalizeList(legacyRaw)
  if (valid.length > 0) {
    localCache.setCache(scopedKey, valid)
  }
  localCache.delCache(LEGACY_HISTORY_KEY)
}

function rowToItem(row: IPlayHistoryRow): PlayHistoryItem {
  const ts = new Date(row.watched_at).getTime()
  return {
    bangumiId: row.bangumi_id,
    title: row.title || `番剧 #${row.bangumi_id}`,
    cover: row.cover || '',
    episodeSort: row.episode_sort ?? null,
    episodeName: row.episode_name || undefined,
    currentTime: row.position_sec > 0 ? row.position_sec : undefined,
    duration: row.duration_sec > 0 ? row.duration_sec : undefined,
    time: Number.isFinite(ts) && ts > 0 ? ts : Date.now(),
  }
}

function itemToPayload(item: PlayHistoryItem): IPlayHistoryUpsertPayload {
  const payload: IPlayHistoryUpsertPayload = {
    bangumi_id: item.bangumiId,
    title: item.title.slice(0, 255),
    cover: (item.cover || '').slice(0, 512),
    watched_at: Math.floor(item.time),
  }
  if (item.episodeSort != null) payload.episode_sort = item.episodeSort
  if (item.episodeName) payload.episode_name = item.episodeName.slice(0, 255)
  if (item.currentTime != null && item.currentTime >= 0) {
    payload.position_sec = Math.floor(item.currentTime)
  }
  if (item.duration != null && item.duration > 0) {
    payload.duration_sec = Math.floor(item.duration)
  }
  return payload
}

function mergeLists(
  localItems: PlayHistoryItem[],
  remoteItems: PlayHistoryItem[],
): PlayHistoryItem[] {
  const now = Date.now()
  const map = new Map<number, PlayHistoryItem>()
  for (const item of [...remoteItems, ...localItems]) {
    if (!isValidHistoryItem(item, now)) continue
    const prev = map.get(item.bangumiId)
    if (!prev || item.time > prev.time) {
      map.set(item.bangumiId, item)
    } else if (item.time === prev.time) {
      map.set(item.bangumiId, {
        ...prev,
        episodeName: prev.episodeName || item.episodeName,
        currentTime: Math.max(prev.currentTime ?? 0, item.currentTime ?? 0) || undefined,
        duration: prev.duration || item.duration,
      })
    }
  }
  return [...map.values()].sort((a, b) => b.time - a.time).slice(0, HISTORY_MAX)
}

export function getPlayHistory(explicitUserId?: string | null): PlayHistoryItem[] {
  const userId = resolveUserId(explicitUserId)
  migrateLegacyIfNeeded(userId)
  const key = storageKeyFor(userId)
  const raw = localCache.getCache(key)
  const { valid, changed } = normalizeList(raw)
  if (changed) {
    localCache.setCache(key, valid)
    void prunePlaySnapshots(valid.map((v) => v.bangumiId))
  }
  return valid
}

/**
 * 与后端数据库双向同步当前账号的最近播放记录：
 * - 当前会话首次同步且本地已有记录时走 `POST /play-history/sync` 批量合并上云；
 * - 之后走 `GET /play-history` 拉取云端最新并按时间合并回本地缓存；
 * - 离线/未登录/请求失败时静默返回本地缓存。
 */
export async function syncPlayHistory(
  force = false,
  explicitUserId?: string | null,
): Promise<PlayHistoryItem[]> {
  const userId = resolveUserId(explicitUserId)
  const localItems = getPlayHistory(userId)
  if (!userId || !hasAuthToken()) return localItems

  const now = Date.now()
  if (activeSyncPromise && activeSyncUserId === userId) {
    return activeSyncPromise
  }
  if (
    !force &&
    activeSyncUserId === userId &&
    syncedUsersInSession.has(userId) &&
    now - lastSyncAt < SYNC_MIN_INTERVAL_MS
  ) {
    return localItems
  }

  activeSyncUserId = userId
  activeSyncPromise = (async () => {
    try {
      const needInitialMerge = !syncedUsersInSession.has(userId) && localItems.length > 0
      const rows = needInitialMerge
        ? await syncPlayHistoryBatch(localItems.map(itemToPayload))
        : await fetchPlayHistory()
      const remoteItems = Array.isArray(rows) ? rows.map(rowToItem) : []
      // 防止异步返回期间用户已切换账号
      if (resolveUserId() !== userId) {
        return getPlayHistory()
      }
      const merged = needInitialMerge
        ? remoteItems.slice(0, HISTORY_MAX)
        : mergeLists(getPlayHistory(userId), remoteItems)
      localCache.setCache(storageKeyFor(userId), merged)
      syncedUsersInSession.add(userId)
      lastSyncAt = Date.now()
      return merged
    } catch {
      return getPlayHistory(userId)
    } finally {
      if (activeSyncUserId === userId) {
        activeSyncPromise = null
      }
    }
  })()

  return activeSyncPromise
}

/** 记录一次播放：立即写入本账号缓存并静默同步数据库（同番去重，近 30 天上限 20 条） */
export function addPlayHistory(item: PlayHistoryItem): PlayHistoryItem[] {
  const userId = resolveUserId()
  if (!item || typeof item.bangumiId !== 'number') return getPlayHistory(userId)
  const now = Date.now()
  const time = item.time || now
  if (!Number.isFinite(time) || time <= 0 || now - time > HISTORY_TTL_MS) {
    return getPlayHistory(userId)
  }
  const existing = getPlayHistory(userId)
  const prev = existing.find((it) => it.bangumiId === item.bangumiId)
  const rest = existing.filter((it) => it.bangumiId !== item.bangumiId)
  const nextEp = item.episodeSort ?? null
  const sameEp = prev != null && prev.episodeSort === nextEp

  const saved: PlayHistoryItem = {
    bangumiId: item.bangumiId,
    title: item.title || prev?.title || `番剧 #${item.bangumiId}`,
    cover: item.cover || prev?.cover || '',
    episodeSort: nextEp,
    episodeName: item.episodeName ?? (sameEp ? prev?.episodeName : undefined),
    currentTime: item.currentTime ?? (sameEp ? prev?.currentTime : undefined),
    duration: item.duration ?? (sameEp ? prev?.duration : undefined),
    time,
  }

  const next = [saved, ...rest].slice(0, HISTORY_MAX)
  localCache.setCache(storageKeyFor(userId), next)
  if (existing.length >= HISTORY_MAX) {
    void prunePlaySnapshots(next.map((v) => v.bangumiId))
  }

  if (userId && hasAuthToken()) {
    lastProgressSyncAt.set(saved.bangumiId, now)
    void upsertPlayHistory(itemToPayload(saved)).catch(() => undefined)
  }

  return next
}

/** 更新当前番剧的秒级观看进度（本地立即更新，远端节流或 forceSync 时立即上报） */
export function updatePlayProgress(
  bangumiId: number,
  currentTime: number,
  duration?: number,
  episodeSort?: number | null,
  forceSync = false,
): void {
  if (!bangumiId || !Number.isFinite(currentTime) || currentTime < 0) return
  const userId = resolveUserId()
  const list = getPlayHistory(userId)
  const idx = list.findIndex((it) => it.bangumiId === bangumiId)
  if (idx < 0) return

  const target = list[idx]
  if (episodeSort != null && target.episodeSort != null && target.episodeSort !== episodeSort) {
    return
  }

  const now = Date.now()
  const nextDuration =
    duration && Number.isFinite(duration) && duration > 0 ? Math.floor(duration) : target.duration
  const updated: PlayHistoryItem = {
    ...target,
    currentTime: Math.floor(currentTime),
    duration: nextDuration,
    time: now,
  }
  list[idx] = updated
  localCache.setCache(storageKeyFor(userId), list)

  if (!userId || !hasAuthToken()) return
  const lastRemote = lastProgressSyncAt.get(bangumiId) ?? 0
  if (forceSync || now - lastRemote >= REMOTE_PROGRESS_INTERVAL_MS) {
    lastProgressSyncAt.set(bangumiId, now)
    void upsertPlayHistory(itemToPayload(updated)).catch(() => undefined)
  }
}
