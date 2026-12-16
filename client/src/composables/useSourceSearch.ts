import { notify } from '@/utils/notify'
import { useRoomStore } from '@/stores/modules/room'
import { useHomeStore } from '@/stores/modules/home'
import { useLoginStore } from '@/stores/modules/login'
import {
  buildHlsPlaylistUrl,
  buildPlaybackStreamUrl,
  createPlaybackSession,
  createStreamPlaybackSession,
  probeStreamCandidate,
  searchOneSource,
  type PlayCandidate,
} from '@/api/playback'
import { listMediaSourceCatalog, type MediaCatalogEntry } from '@/api/media-source'
import {
  applyCatalogPrefs,
  isCatalogEnabled,
  loadCatalogCache,
  loadCatalogPrefs,
  saveCatalogCache,
} from '@/utils/media-catalog-cache'

export type RowStatus = 'pending' | 'searching' | 'done' | 'empty' | 'error'

export type SearchRow = {
  key: string
  name: string
  factoryId: string
  iconUrl: string
  tier?: number
  channelTiers?: Record<string, number>
  status: RowStatus
  error?: string
  candidates: PlayCandidate[]
  searchConfig: Record<string, any>
  subscriptionName: string
}

export function candidateKey(c: PlayCandidate) {
  return `${c.kind}::${c.uri}`
}

/** 自动选源：源下发后 10s 内未真正播放（未触发有效 play / 未报错）→ 切换下一路有结果的源 */
const AUTO_PLAY_TIMEOUT = 10000
/** 跨站点并发轻探针上限（同站点严格串行，避免触发 429 限流） */
const PROBE_CONCURRENCY = 3
/** 低优线路先通过探针时，若高优（上次可用源 / Tier 0）仍在探测，最多宽限等待 800ms */
const HIGH_PRIORITY_GRACE_MS = 800
/** 判定正片有效起播的最短时长（秒），拦截 6 秒假占位视频 */
const MIN_VALID_PLAYBACK_DURATION_SEC = 60

/** 持久缓存 key：按番剧 + 集数，跨会话复用搜索结果 */
const SOURCE_PERSIST_PREFIX = 'room-source-cache:v3:'
const LEGACY_SOURCE_PERSIST_PREFIX = 'room-source-cache:v2:'
/** 上次真实播通站点记忆（按用户隔离 + 番剧维度，切集/重进秒连可用源） */
const PREFERRED_SOURCE_PREFIX = 'room-preferred-source:v1:'
const PREFERRED_SOURCE_TTL_MS = 30 * 24 * 3600 * 1000
const PREFERRED_SOURCE_MAX_ITEMS = 80

type PreferredSourceEntry = {
  sourceName: string
  factoryId?: string
  at: number
}

export function useSourceSearch(opts?: { clearPlayerHint?: () => void }) {
  const roomStore = useRoomStore()
  const homeStore = useHomeStore()
  const loginStore = useLoginStore()
  const clearPlayerHint = opts?.clearPlayerHint

  const isHost = computed(() => roomStore.role === 'host')
  const playbackState = computed(() => roomStore.playbackState)
  const currentEpisodeSort = computed(() => playbackState.value?.episode_sort ?? null)
  const bangumiId = computed(() => homeStore.animeDetail?.id ?? 0)
  const animeTitle = computed(() => {
    return homeStore.animeDetail?.name_cn || homeStore.animeDetail?.name || ''
  })
  const playbackTitle = computed(() => {
    return playbackState.value?.title || animeTitle.value || ''
  })
  const hasActiveSource = computed(() => {
    const ps = playbackState.value
    return !!(ps?.stream_url || ps?.session_id)
  })

  // ── 搜索状态 ──────────────────────────────────────────────
  const sourceDrawerVisible = ref(false)
  const sourceSearching = ref(false)
  const sourceCreating = ref(false)
  const searchRows = ref<SearchRow[]>([])
  const searchingEpisode = ref(0)
  const searchKeyword = ref('')
  let searchToken = 0
  const searchCache = new Map<string, { rows: SearchRow[]; searching: boolean; token: number }>()

  watch(
    animeTitle,
    (val, prev) => {
      const next = (val || '').trim()
      const prevTrimmed = (prev || '').trim()
      if (!searchKeyword.value.trim() || searchKeyword.value.trim() === prevTrimmed) {
        searchKeyword.value = next
      }
    },
    { immediate: true },
  )

  // ── 当前源标记（自动与手动共用） ────────────────────────────
  const currentSourceKey = ref('')
  const currentSourceUri = ref('')
  const activeSourceName = ref('')
  const activeSourceFactoryId = ref('')

  function clearCurrentSource() {
    currentSourceKey.value = ''
    currentSourceUri.value = ''
    activeSourceName.value = ''
    activeSourceFactoryId.value = ''
  }

  // ── 上次播通站点记忆（按用户隔离 + 番剧维度） ───────────────
  function preferredStorageKey() {
    const userId = loginStore.userInfo?.user_id || 'anon'
    return `${PREFERRED_SOURCE_PREFIX}${userId}`
  }

  function loadPreferredSourceMap(): Record<string, PreferredSourceEntry> {
    try {
      const raw = localStorage.getItem(preferredStorageKey())
      if (!raw) return {}
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  function getPreferredSourceName(): string {
    const aid = String(bangumiId.value || animeTitle.value || '').trim()
    if (!aid) return ''
    const map = loadPreferredSourceMap()
    const entry = map[aid]
    if (!entry?.sourceName) return ''
    if (Date.now() - (entry.at || 0) > PREFERRED_SOURCE_TTL_MS) return ''
    return entry.sourceName
  }

  function rememberWorkingSource(sourceName?: string, factoryId?: string) {
    const name = (sourceName || '').trim()
    const aid = String(bangumiId.value || animeTitle.value || '').trim()
    if (!name || !aid) return
    try {
      const map = loadPreferredSourceMap()
      map[aid] = { sourceName: name, factoryId, at: Date.now() }
      const keys = Object.keys(map)
      if (keys.length > PREFERRED_SOURCE_MAX_ITEMS) {
        keys
          .sort((a, b) => (map[a]?.at || 0) - (map[b]?.at || 0))
          .slice(0, keys.length - PREFERRED_SOURCE_MAX_ITEMS)
          .forEach((k) => delete map[k])
      }
      localStorage.setItem(preferredStorageKey(), JSON.stringify(map))
    } catch {
      /* 隐私模式等忽略 */
    }
  }

  // ── 自动选源状态（跨站并发轻探针赛马） ───────────────────────
  const autoMode = ref(false)
  const autoQueue = ref<PlayCandidate[]>([])
  const autoTried = new Set<string>()
  const rateLimitedSites = new Set<string>()
  const probingSites = new Set<string>()
  const sitePrimaryFailed = new Set<string>()
  const inFlightProbes = new Map<string, { candidate: PlayCandidate; priority: number }>()
  let pendingWinner: { candidate: PlayCandidate; priority: number } | null = null
  let winnerGraceTimer: ReturnType<typeof setTimeout> | null = null
  const autoPlayingUri = ref('')
  const autoStatus = ref('')
  const currentSourceLabel = ref('')
  let autoPlayGen = 0
  let playWatchTimer: ReturnType<typeof setTimeout> | null = null
  let autoBootstrapped = false
  let rememberedWorkingUri = ''

  function cacheKey(keyword: string, sort: number) {
    return `${keyword}::${sort}`
  }

  function persistKey(sort: number) {
    // 加上 user id：同一浏览器换账号后不能复用上一个人的搜源结果
    const userId = loginStore.userInfo?.user_id || 'anon'
    return `${bangumiId.value || animeTitle.value || 'anime'}:${userId}:${sort}`
  }

  /** 旧版 key（无用户维度），读到就顺手清掉 */
  function legacyPersistKey(sort: number) {
    return `${bangumiId.value || animeTitle.value || 'anime'}:${sort}`
  }

  function loadPersistedRows(sort: number): SearchRow[] | null {
    try {
      sessionStorage.removeItem(SOURCE_PERSIST_PREFIX + legacyPersistKey(sort))
      sessionStorage.removeItem(LEGACY_SOURCE_PERSIST_PREFIX + legacyPersistKey(sort))
      sessionStorage.removeItem(LEGACY_SOURCE_PERSIST_PREFIX + persistKey(sort))
      const raw = sessionStorage.getItem(SOURCE_PERSIST_PREFIX + persistKey(sort))
      if (!raw) return null
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return null
      if (typeof parsed.t === 'number' && Date.now() - parsed.t > 24 * 3600 * 1000) {
        sessionStorage.removeItem(SOURCE_PERSIST_PREFIX + persistKey(sort))
        return null
      }
      const rows = Array.isArray(parsed.rows) ? (parsed.rows as SearchRow[]) : null
      if (!rows?.length) return null
      const hasError = rows.some((r) => r.status === 'error')
      const hasHits = rows.some((r) => r.status === 'done' && (r.candidates?.length ?? 0) > 0)
      if (hasError || !hasHits) {
        sessionStorage.removeItem(SOURCE_PERSIST_PREFIX + persistKey(sort))
        return null
      }
      return rows
    } catch {
      return null
    }
  }

  function savePersistedRows(sort: number, rows: SearchRow[]) {
    try {
      const storageKey = SOURCE_PERSIST_PREFIX + persistKey(sort)
      const hasError = rows.some((r) => r.status === 'error')
      const hasHits = rows.some((r) => r.status === 'done' && (r.candidates?.length ?? 0) > 0)
      if (hasError || !hasHits) {
        sessionStorage.removeItem(storageKey)
        return
      }
      sessionStorage.setItem(storageKey, JSON.stringify({ t: Date.now(), rows }))
    } catch {
      /* 存储不可用（隐私模式等）时忽略 */
    }
  }

  // ── 派生展示 ──────────────────────────────────────────────
  const drawerTitle = computed(() => {
    const ep = searchingEpisode.value
    const name = animeTitle.value || playbackTitle.value
    const base = ep ? `${name} · 第 ${ep} 话` : '搜源'
    return sourceSearching.value ? `${base}（搜索中）` : base
  })

  /** 仅表达动态选源/切源状态；线路名由 PlayerPane 单一展示，避免与 session.fileName 重复 */
  const sourceStatusText = computed(() => {
    if (autoStatus.value) return autoStatus.value
    if (sourceSearching.value) return '正在搜索可用线路…'
    return ''
  })

  /** 打开抽屉时兜底：播放状态已有源但本会话未记录 key 时，用播放标题匹配候选 */
  function syncCurrentSourceFromPlayback() {
    if (currentSourceKey.value) return
    const title = (playbackState.value?.title || currentSourceLabel.value || '').trim()
    console.log('[src-debug] syncCurrentSourceFromPlayback', {
      title,
      candidateCount: searchRows.value.reduce((n, r) => n + r.candidates.length, 0),
    })
    if (!title) return
    for (const row of searchRows.value) {
      for (const c of row.candidates) {
        const t = (c.title || c.channel || '').trim()
        if (t && (t === title || t.includes(title) || title.includes(t))) {
          currentSourceKey.value = candidateKey(c)
          currentSourceUri.value = c.uri
          console.log('[src-debug] syncCurrentSourceFromPlayback 匹配', {
            title,
            matched: t,
            key: candidateKey(c),
          })
          return
        }
      }
    }
  }

  function patchRow(index: number, patch: Partial<SearchRow>) {
    const cur = searchRows.value[index]
    if (!cur) return
    searchRows.value.splice(index, 1, { ...cur, ...patch })
  }

  async function ensureCatalogEntries(): Promise<MediaCatalogEntry[]> {
    // 与个人中心共用同一份按用户隔离的缓存；换账号不能沿用上一个人的站点
    const userId = loginStore.userInfo?.user_id || ''
    const prefs = loadCatalogPrefs()
    let entries = loadCatalogCache(userId)
    if (!entries?.length) {
      const res = await listMediaSourceCatalog()
      const list = res?.entries || []
      entries = list
      // 部分订阅失败时不写缓存，避免 12 小时内都少站点
      if (list.length && !res?.errors?.length) saveCatalogCache(list, userId)
    }
    const merged = applyCatalogPrefs(entries || [], prefs)
    const enabled = merged.filter((e) => isCatalogEnabled(e.key, prefs))
    const preferred = getPreferredSourceName()
    if (!preferred) return enabled
    // 把本番上次真实播通的站点提到搜源首位，切集时优先搜它
    return [...enabled].sort((a, b) => {
      const pa = a.name === preferred ? 0 : 1
      const pb = b.name === preferred ? 0 : 1
      return pa - pb
    })
  }

  function candidateSiteName(c: PlayCandidate): string {
    return (c.sourceName || c.title || '').trim()
  }

  function isHighPriorityCandidate(c: PlayCandidate): boolean {
    const preferred = getPreferredSourceName()
    if (preferred && candidateSiteName(c) === preferred) return true
    return (typeof c.tier === 'number' ? c.tier : 2) === 0
  }

  function sortAutoQueue() {
    const preferred = getPreferredSourceName()
    autoQueue.value.sort((a, b) => {
      const ka = a.kind === 'stream' ? 0 : 1
      const kb = b.kind === 'stream' ? 0 : 1
      if (ka !== kb) return ka - kb
      if (preferred) {
        const pa = candidateSiteName(a) === preferred ? 0 : 1
        const pb = candidateSiteName(b) === preferred ? 0 : 1
        if (pa !== pb) return pa - pb
      }
      const ta = typeof a.tier === 'number' ? a.tier : 2
      const tb = typeof b.tier === 'number' ? b.tier : 2
      if (ta !== tb) return ta - tb
      return (b.score || 0) - (a.score || 0)
    })
  }

  function enqueueCandidates(
    hits: PlayCandidate[],
    siteName: string,
    opts?: { deferDrain?: boolean },
  ) {
    const ordered = [
      ...hits.filter((h) => h.kind === 'stream'),
      ...hits.filter((h) => h.kind !== 'stream'),
    ]
    for (const c of ordered) {
      const normalized: PlayCandidate = {
        ...c,
        title: c.title || c.channel || siteName,
        sourceName: c.sourceName || siteName,
      }
      const key = candidateKey(normalized)
      if (autoTried.has(key)) continue
      if (rateLimitedSites.has(candidateSiteName(normalized))) continue
      if (autoQueue.value.some((q) => candidateKey(q) === key)) continue
      autoQueue.value.push(normalized)
    }
    sortAutoQueue()
    if (autoMode.value && !opts?.deferDrain) void drainAutoQueue()
  }

  function clearPlayWatch() {
    if (playWatchTimer) {
      clearTimeout(playWatchTimer)
      playWatchTimer = null
    }
  }

  function clearWinnerGrace() {
    if (winnerGraceTimer) {
      clearTimeout(winnerGraceTimer)
      winnerGraceTimer = null
    }
    pendingWinner = null
  }

  function resetProbeState() {
    clearWinnerGrace()
    inFlightProbes.clear()
    probingSites.clear()
  }

  function stopAutoMode(reason?: string) {
    autoMode.value = false
    autoPlayGen++
    clearPlayWatch()
    resetProbeState()
    if (reason) autoStatus.value = reason
  }

  function hasPendingHighPriorityProbe(): boolean {
    for (const p of inFlightProbes.values()) {
      if (p.priority === 0) return true
    }
    return false
  }

  function commitProbeWinner(c: PlayCandidate) {
    if (!autoMode.value || !isHost.value || autoPlayingUri.value) return
    clearWinnerGrace()
    inFlightProbes.clear()
    probingSites.clear()
    void tryAutoCandidate(c)
  }

  function pickNextStreamProbe(): PlayCandidate | null {
    // 第一优先：尚未试过/未在探测中/未限流的「新站点」主力线路（跨站并发赛马）
    let idx = autoQueue.value.findIndex((c) => {
      if (c.kind !== 'stream') return false
      const site = candidateSiteName(c)
      if (rateLimitedSites.has(site) || probingSites.has(site) || sitePrimaryFailed.has(site)) {
        return false
      }
      return !autoTried.has(candidateKey(c))
    })
    // 第二优先：跨站新站点都已派出时，再补试非 429 失败站点的备用线路（同站仍严格串行）
    if (idx === -1) {
      idx = autoQueue.value.findIndex((c) => {
        if (c.kind !== 'stream') return false
        const site = candidateSiteName(c)
        if (rateLimitedSites.has(site) || probingSites.has(site)) return false
        return !autoTried.has(candidateKey(c))
      })
    }
    if (idx === -1) return null
    const [picked] = autoQueue.value.splice(idx, 1)
    return picked
  }

  function launchStreamProbe(c: PlayCandidate, gen: number) {
    const key = candidateKey(c)
    const site = candidateSiteName(c)
    const priority = isHighPriorityCandidate(c) ? 0 : 1
    autoTried.add(key)
    probingSites.add(site)
    inFlightProbes.set(key, { candidate: c, priority })
    if (!autoPlayingUri.value) {
      autoStatus.value = '正在验证可用线路…'
    }

    void probeStreamCandidate({
      streamUrl: c.uri,
      headers: c.headers,
      factoryId: c.factoryId,
      sourceName: c.sourceName,
      apiParams: c.apiParams,
    })
      .then((res) => {
        if (gen !== autoPlayGen || !autoMode.value || autoPlayingUri.value) return
        inFlightProbes.delete(key)
        probingSites.delete(site)

        if (res?.ok) {
          if (priority === 0 || !hasPendingHighPriorityProbe()) {
            commitProbeWinner(c)
            return
          }
          // 低优线路先通过，高优（上次可用源/Tier 0）仍在探测中 → 最多宽限 800ms
          if (!pendingWinner || priority < pendingWinner.priority) {
            pendingWinner = { candidate: c, priority }
          }
          if (!winnerGraceTimer) {
            winnerGraceTimer = setTimeout(() => {
              winnerGraceTimer = null
              if (gen !== autoPlayGen || !autoMode.value || autoPlayingUri.value) return
              if (pendingWinner) {
                commitProbeWinner(pendingWinner.candidate)
              }
            }, HIGH_PRIORITY_GRACE_MS)
          }
          return
        }

        if (res?.rateLimited) {
          // 同站 429 熔断：本轮自动选源跳过该站全部剩余线路
          rateLimitedSites.add(site)
          autoQueue.value = autoQueue.value.filter((q) => candidateSiteName(q) !== site)
        } else {
          sitePrimaryFailed.add(site)
        }

        // 若所有高优探针均已结束且已有低优胜出者，立刻起播不等宽限计时器到期
        if (pendingWinner && !hasPendingHighPriorityProbe()) {
          commitProbeWinner(pendingWinner.candidate)
          return
        }

        void drainAutoQueue()
      })
      .catch(() => {
        if (gen !== autoPlayGen || !autoMode.value || autoPlayingUri.value) return
        inFlightProbes.delete(key)
        probingSites.delete(site)
        sitePrimaryFailed.add(site)
        if (pendingWinner && !hasPendingHighPriorityProbe()) {
          commitProbeWinner(pendingWinner.candidate)
          return
        }
        void drainAutoQueue()
      })
  }

  async function drainAutoQueue() {
    if (!autoMode.value || !isHost.value) return
    if (sourceCreating.value) return
    if (autoPlayingUri.value) return

    const gen = autoPlayGen

    // 1. 跨站点并发轻探针（最多 PROBE_CONCURRENCY 路，同站点严格不并发）
    while (inFlightProbes.size < PROBE_CONCURRENCY) {
      const next = pickNextStreamProbe()
      if (!next) break
      launchStreamProbe(next, gen)
    }

    if (inFlightProbes.size > 0 || pendingWinner) return

    // 2. 所有流媒体候选均已探测完毕且搜索也结束时，再兜底尝试 BT 候选
    if (!sourceSearching.value) {
      const btIdx = autoQueue.value.findIndex(
        (c) => c.kind !== 'stream' && !autoTried.has(candidateKey(c)),
      )
      if (btIdx !== -1) {
        const [bt] = autoQueue.value.splice(btIdx, 1)
        autoTried.add(candidateKey(bt))
        await tryAutoCandidate(bt)
        return
      }
      if (!hasActiveSource.value) {
        stopAutoMode('未找到可播放线路，可手动「选源开播」')
      }
    }
  }

  async function tryAutoCandidate(c: PlayCandidate) {
    if (!autoMode.value || !isHost.value) return
    const gen = ++autoPlayGen
    const label = c.title || c.channel || c.sourceName || '线路'
    autoStatus.value = '正在连接线路…'
    autoPlayingUri.value = c.uri
    currentSourceLabel.value = label

    const ok = await selectCandidate(c, { fromAuto: true })
    if (gen !== autoPlayGen) return

    if (!ok) {
      clearCurrentSource()
      autoPlayingUri.value = ''
      sitePrimaryFailed.add(candidateSiteName(c))
      autoStatus.value = '线路不可用，切换下一路…'
      void drainAutoQueue()
      return
    }

    clearPlayWatch()
    playWatchTimer = setTimeout(() => {
      if (!autoMode.value) return
      if (gen !== autoPlayGen) return
      if (autoPlayingUri.value === c.uri) {
        clearCurrentSource()
        sitePrimaryFailed.add(candidateSiteName(c))
        autoStatus.value = '线路超时，切换下一路…'
        autoPlayingUri.value = ''
        void drainAutoQueue()
      }
    }, AUTO_PLAY_TIMEOUT)
  }

  function onPlayerError() {
    if (!autoMode.value || !isHost.value) return
    if (!autoPlayingUri.value) return
    if (activeSourceName.value) {
      sitePrimaryFailed.add(activeSourceName.value)
    }
    autoStatus.value = '播放失败，切换下一路…'
    clearCurrentSource()
    autoPlayingUri.value = ''
    clearPlayWatch()
    void drainAutoQueue()
  }

  /**
   * 真正开始播放：校验视频时长合理后再确认起播成功并停止自动换源。
   * 若时长明确为极短片（< 60s，如 6 秒假占位 MP4），视为无效源继续换下一路。
   */
  function onPlaybackStarted(durationSec?: number, currentTimeSec?: number) {
    if (
      typeof durationSec === 'number' &&
      Number.isFinite(durationSec) &&
      durationSec > 0 &&
      durationSec < MIN_VALID_PLAYBACK_DURATION_SEC
    ) {
      if (autoMode.value && isHost.value && autoPlayingUri.value) {
        onPlayerError()
      }
      return
    }

    const durationConfirmed =
      durationSec === Infinity ||
      (typeof durationSec === 'number' &&
        Number.isFinite(durationSec) &&
        durationSec >= MIN_VALID_PLAYBACK_DURATION_SEC) ||
      (typeof currentTimeSec === 'number' && Number.isFinite(currentTimeSec) && currentTimeSec >= 4)

    if (!durationConfirmed) return

    if (activeSourceName.value && currentSourceUri.value !== rememberedWorkingUri) {
      rememberedWorkingUri = currentSourceUri.value
      rememberWorkingSource(activeSourceName.value, activeSourceFactoryId.value)
    }
    if (autoMode.value && autoPlayingUri.value) {
      stopAutoMode()
      autoStatus.value = ''
    }
  }

  function formatSearchError(e: any): string {
    const status = e?.response?.status
    const msg = String(e?.response?.data?.message || e?.message || '')
    if (status >= 500) return '服务端异常 (500)，可点击重搜'
    if (e?.code === 'ECONNABORTED' || /timeout/i.test(msg)) return '请求超时'
    return msg || '搜索失败'
  }

  async function startSearch(
    sort: number,
    opts?: { openDrawer?: boolean; keyword?: string; force?: boolean },
  ) {
    searchingEpisode.value = sort
    const defaultKeyword = (
      homeStore.animeDetail?.name_cn ||
      homeStore.animeDetail?.name ||
      ''
    ).trim()
    const rawInput =
      opts?.keyword !== undefined ? opts.keyword : searchKeyword.value || defaultKeyword
    const keyword = rawInput.trim() || defaultKeyword
    if (opts?.keyword !== undefined || !searchKeyword.value.trim()) {
      searchKeyword.value = keyword
    }
    const isCustomKeyword = Boolean(defaultKeyword && keyword !== defaultKeyword)
    const key = cacheKey(keyword, sort)
    const cached = opts?.force ? undefined : searchCache.get(key)
    const cachedHasError = Boolean(
      cached && !cached.searching && cached.rows.some((r) => r.status === 'error'),
    )
    console.log('[src-debug] startSearch', {
      sort,
      keyword,
      key,
      hitMemory: !!cached,
      cachedSearching: cached?.searching,
      openDrawer: !!opts?.openDrawer,
      force: !!opts?.force,
      currentEpisodeSort: currentEpisodeSort.value,
      playbackState: playbackState.value
        ? {
            episode_sort: playbackState.value.episode_sort,
            episode_id: playbackState.value.episode_id,
            status: playbackState.value.status,
          }
        : null,
    })
    if (!keyword) {
      if (opts?.openDrawer) {
        notify({ type: 'warning', title: '番剧名称未知，无法搜源' })
      }
      return
    }

    if (opts?.openDrawer) {
      sourceDrawerVisible.value = true
      sourceCreating.value = false
    }

    if (cached && !cachedHasError) {
      // 僵尸缓存：搜索被更新的搜索打断且从未完成（rows 为空且 token 已过期），需重新发起
      if (!(cached.searching && !cached.rows.length && cached.token !== searchToken)) {
        searchRows.value = cached.rows
        sourceSearching.value = cached.searching
        if (autoMode.value) {
          for (const row of cached.rows) {
            if (row.candidates?.length) {
              enqueueCandidates(row.candidates, row.name, { deferDrain: true })
            }
          }
          void drainAutoQueue()
        }
        return
      }
    }

    // 会话外持久缓存仅用于默认番名，自定义关键词或强制重搜跳过持久缓存
    const persisted = !opts?.force && !cached && !isCustomKeyword ? loadPersistedRows(sort) : null
    if (persisted && persisted.length) {
      /*
       * 站点列表必须与当前订阅对齐。之前这里直接展示持久缓存，结果
       * 「个人中心已经恢复 18 个流媒体源，番剧搜源仍只有两个 BT 源」——
       * 那份缓存是修复前只拉到 bt1 时写下的，还能活 24 小时。
       */
      let entries: MediaCatalogEntry[] = []
      try {
        entries = await ensureCatalogEntries()
      } catch {
        entries = []
      }
      const persistedKeys = new Set(persisted.map((r) => r.key))
      const sameStations =
        entries.length > 0 &&
        entries.length === persistedKeys.size &&
        entries.every((e) => persistedKeys.has(e.key))

      if (sameStations) {
        const byKey = new Map(persisted.map((r) => [r.key, r]))
        searchRows.value = entries.map((e) => {
          const hit = byKey.get(e.key)
          return hit
            ? {
                ...hit,
                key: e.key,
                name: e.name,
                factoryId: e.factoryId,
                iconUrl: e.iconUrl,
                tier: e.tier,
                channelTiers: e.channelTiers,
                searchConfig: e.searchConfig || {},
                subscriptionName: e.subscriptionName,
              }
            : {
                key: e.key,
                name: e.name,
                factoryId: e.factoryId,
                iconUrl: e.iconUrl,
                tier: e.tier,
                channelTiers: e.channelTiers,
                status: 'pending' as RowStatus,
                candidates: [],
                searchConfig: e.searchConfig || {},
                subscriptionName: e.subscriptionName,
              }
        })
        console.log('[src-debug] startSearch 命中持久缓存', {
          key,
          rows: searchRows.value.length,
        })
        sourceSearching.value = false
        searchCache.set(key, {
          rows: searchRows.value,
          searching: false,
          token: searchToken,
        })
        // 自动选源模式下同样把持久缓存候选入队尝试播放（先全部入队排序再统一派出跨站探针）
        if (autoMode.value) {
          for (const row of searchRows.value) {
            if (row.candidates?.length) {
              enqueueCandidates(row.candidates, row.name, { deferDrain: true })
            }
          }
          void drainAutoQueue()
        }
        return
      }

      // 站点集合变了（订阅增删 / 账号切换 / 之前缓存残缺）：丢弃缓存重新搜
      console.log('[src-debug] 持久缓存与当前站点不一致，重新搜索', {
        key,
        persisted: persisted.length,
        entries: entries.length,
      })
      try {
        sessionStorage.removeItem(SOURCE_PERSIST_PREFIX + persistKey(sort))
      } catch {
        /* 存储不可用时忽略 */
      }
    }

    const token = ++searchToken
    searchRows.value = []
    sourceSearching.value = true
    searchCache.set(key, { rows: searchRows.value, searching: true, token })

    void (async () => {
      try {
        const entries = await ensureCatalogEntries()
        if (token !== searchToken) return

        searchRows.value = entries.map((e) => ({
          key: e.key,
          name: e.name,
          factoryId: e.factoryId,
          iconUrl: e.iconUrl,
          tier: e.tier,
          channelTiers: e.channelTiers,
          status: 'pending' as RowStatus,
          candidates: [],
          searchConfig: e.searchConfig || {},
          subscriptionName: e.subscriptionName,
        }))
        searchCache.set(key, {
          rows: searchRows.value,
          searching: true,
          token,
        })

        const concurrency = 4
        let idx = 0
        const runNext = async (): Promise<void> => {
          if (token !== searchToken) return
          const i = idx++
          if (i >= searchRows.value.length) return
          const row = searchRows.value[i]
          patchRow(i, { status: 'searching' })
          try {
            const hits =
              (await searchOneSource({
                factoryId: row.factoryId,
                name: row.name,
                searchConfig: row.searchConfig,
                keyword,
                episodeSort: sort,
                altKeyword: isCustomKeyword ? undefined : homeStore.animeDetail?.name,
                subscriptionName: row.subscriptionName,
                tier: row.tier,
                channelTiers: row.channelTiers,
              })) || []
            if (token !== searchToken) return
            patchRow(i, {
              candidates: hits,
              status: hits.length ? 'done' : 'empty',
              error: undefined,
            })
            searchCache.set(key, {
              rows: searchRows.value,
              searching: true,
              token,
            })
            if (hits.length && autoMode.value) {
              enqueueCandidates(hits, row.name)
            }
          } catch (e: any) {
            if (token !== searchToken) return
            patchRow(i, { status: 'error', error: formatSearchError(e) })
            searchCache.set(key, {
              rows: searchRows.value,
              searching: true,
              token,
            })
          }
          await runNext()
        }

        void Promise.all(Array.from({ length: concurrency }, () => runNext())).finally(() => {
          if (token === searchToken) {
            sourceSearching.value = false
            searchCache.set(key, {
              rows: searchRows.value,
              searching: false,
              token,
            })
            if (!isCustomKeyword) savePersistedRows(sort, searchRows.value)
            if (autoMode.value) void drainAutoQueue()
          }
        })
      } catch {
        if (token === searchToken) {
          sourceSearching.value = false
          searchCache.set(key, {
            rows: searchRows.value,
            searching: false,
            token,
          })
          if (!isCustomKeyword) savePersistedRows(sort, searchRows.value)
          if (autoMode.value) void drainAutoQueue()
        }
      }
    })()
  }

  function retrySearch(customKeyword?: string) {
    if (!isHost.value) return
    stopAutoMode()
    autoStatus.value = ''
    autoPlayingUri.value = ''
    const sort = searchingEpisode.value || currentEpisodeSort.value || 1
    void startSearch(sort, { keyword: customKeyword, force: true })
  }

  function openSearchDrawer() {
    if (!isHost.value) return
    stopAutoMode()
    autoStatus.value = ''
    autoPlayingUri.value = ''
    const sort = currentEpisodeSort.value || 1
    console.log('[src-debug] openSearchDrawer', {
      sort,
      currentEpisodeSort: currentEpisodeSort.value,
      hasActiveSource: hasActiveSource.value,
      currentSourceKey: currentSourceKey.value,
    })
    // startSearch 现在要先对齐站点列表（异步），等行建好再匹配当前源
    void startSearch(sort, { openDrawer: true }).finally(() => syncCurrentSourceFromPlayback())
  }

  function beginAutoSelect() {
    if (!isHost.value) return
    if (hasActiveSource.value) return
    const sort = currentEpisodeSort.value || 1
    console.log('[src-debug] beginAutoSelect', {
      sort,
      currentEpisodeSort: currentEpisodeSort.value,
      keyword: homeStore.animeDetail?.name_cn || homeStore.animeDetail?.name,
    })
    autoMode.value = true
    autoPlayGen++
    clearPlayWatch()
    resetProbeState()
    autoQueue.value = []
    autoTried.clear()
    rateLimitedSites.clear()
    sitePrimaryFailed.clear()
    autoPlayingUri.value = ''
    autoStatus.value = '自动选源中…'
    void startSearch(sort, { openDrawer: false })
  }

  async function selectCandidate(
    c: PlayCandidate,
    opts?: { fromAuto?: boolean },
  ): Promise<boolean> {
    if (!isHost.value || sourceCreating.value) return false
    sourceCreating.value = true
    if (!opts?.fromAuto) {
      stopAutoMode()
      autoPlayingUri.value = ''
      currentSourceLabel.value = c.title || c.channel || c.sourceName || ''
    }
    try {
      const groupId = roomStore.group?.group_id
      const epSort = searchingEpisode.value || currentEpisodeSort.value || undefined
      console.log('[src-debug] selectCandidate', {
        kind: c.kind,
        uri: c.uri,
        epSort,
        searchingEpisode: searchingEpisode.value,
        currentEpisodeSort: currentEpisodeSort.value,
        fromAuto: !!opts?.fromAuto,
      })
      let sessionId: string

      let playMode: 'progressive' | 'stream' | 'hls' = 'progressive'
      let remuxRequired = false
      if (c.kind === 'stream') {
        const s = await createStreamPlaybackSession({
          streamUrl: c.uri,
          title: c.title,
          headers: c.headers,
          bangumiId: bangumiId.value || undefined,
          episodeSort: epSort,
          groupId,
          factoryId: c.factoryId,
          sourceName: c.sourceName,
          apiParams: c.apiParams,
        })
        sessionId = s.id
        playMode = s.playMode || 'stream'
      } else {
        const s = await createPlaybackSession({
          uri: c.uri,
          bangumiId: bangumiId.value || undefined,
          episodeSort: epSort,
          groupId,
        })
        sessionId = s.id
        playMode = s.playMode || 'progressive'
        remuxRequired = !!s.remuxRequired
      }

      clearPlayerHint?.()

      roomStore.sendControl('set_source', {
        session_id: sessionId,
        // mkv/HEVC：走 HLS 分片（真实时长 + 可拖动）；其它走原生 Range 流
        stream_url: remuxRequired
          ? buildHlsPlaylistUrl(sessionId)
          : buildPlaybackStreamUrl(sessionId, { hls: playMode === 'hls' }),
        episode_sort: epSort,
        title: c.title || playbackTitle.value,
      })
      currentSourceKey.value = candidateKey(c)
      currentSourceUri.value = c.uri
      activeSourceName.value = candidateSiteName(c)
      activeSourceFactoryId.value = c.factoryId || ''

      if (!opts?.fromAuto) {
        sourceDrawerVisible.value = false
        autoStatus.value = ''
      }
      return true
    } catch {
      return false
    } finally {
      sourceCreating.value = false
    }
  }

  // 源被切集/失效清空（stream_url 置空）时，同步清除「当前源」标记
  watch(
    () => playbackState.value?.stream_url || '',
    (url) => {
      if (!url) clearCurrentSource()
    },
  )

  // 房主进房且尚无片源 → 自动选源
  watch(
    [isHost, () => homeStore.animeDetail?.id, hasActiveSource],
    ([host, animeId, hasSrc]) => {
      if (!host || !animeId || hasSrc || autoBootstrapped) return
      autoBootstrapped = true
      nextTick(() => beginAutoSelect())
    },
    { immediate: true },
  )

  // 房主切集后若无源，自动再选
  watch(
    () => playbackState.value?.episode_sort,
    (sort, prev) => {
      if (!isHost.value) return
      if (sort == null || sort === prev) return
      if (hasActiveSource.value) return
      beginAutoSelect()
    },
  )

  function teardown() {
    searchToken++
    sourceSearching.value = false
    searchCache.clear()
    stopAutoMode()
    autoPlayGen++
  }

  return {
    sourceDrawerVisible,
    sourceSearching,
    sourceCreating,
    searchRows,
    searchingEpisode,
    searchKeyword,
    animeTitle,
    currentSourceKey,
    autoMode,
    autoPlayingUri,
    autoStatus,
    currentSourceLabel,
    drawerTitle,
    sourceStatusText,
    openSearchDrawer,
    retrySearch,
    beginAutoSelect,
    selectCandidate: (c: PlayCandidate) => selectCandidate(c),
    onPlayerError,
    onPlaybackStarted,
    teardown,
  }
}
