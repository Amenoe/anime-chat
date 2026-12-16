import request from '@/common/request'
import localCache from '@/utils/cache'

export type PlaybackStatus =
  | 'created'
  | 'fetching'
  | 'downloading'
  | 'playable'
  | 'ready'
  | 'failed'

export type TranscodeQuality = 'remux' | 'source' | '720p' | '480p'

export type TranscodeQualityOption = {
  key: TranscodeQuality
  label: string
  height: number
}

export type PlaybackSessionView = {
  id: string
  status: PlaybackStatus
  progress: number
  sizeBytes: number
  downloadedBytes: number
  fileName: string
  fileIndex: number
  infoHash: string
  errorMessage?: string
  bangumiId: number | null
  episodeSort: number | null
  playUrl: string | null
  playMode: 'progressive' | 'stream' | 'hls'
  /** true = 走服务端 HLS 通道（mkv/HEVC 转码或已下完 BT 零转码 fMP4 直出） */
  remuxRequired?: boolean
  /** true = 文件已下完且后端支持无损 fMP4 直出（前端结合 MediaSource 探测是否启用） */
  directRemuxSupported?: boolean
  /** true = 下载中的 MP4 索引（moov）位于文件末尾，边下边播无法起播，建议等下载完成 */
  mp4MoovAtTail?: boolean
  /** 片源视频编码信息（用于前端精确探测是否支持 HEVC/H.264 零转码直出） */
  videoCodec?: string
  videoProfile?: string
  videoLevel?: number
  videoPixFmt?: string
  /** 转码播放时可选清晰度列表（原画 / 720p / 480p） */
  transcodeQualities?: TranscodeQualityOption[]
  /** 服务端推荐默认转码清晰度 */
  defaultQuality?: TranscodeQuality
}

export type CreatePlaybackBody = {
  uri: string
  bangumiId?: number
  episodeSort?: number
  fileIndex?: number
  groupId?: string
}

export type StreamPlaybackBody = {
  streamUrl: string
  title?: string
  headers?: Record<string, string>
  bangumiId?: number
  episodeSort?: number
  groupId?: string
  factoryId?: string
  sourceName?: string
  apiParams?: Record<string, string>
}

export type ProbeStreamBody = {
  streamUrl: string
  headers?: Record<string, string>
  factoryId?: string
  sourceName?: string
  apiParams?: Record<string, string>
}

export type ProbeStreamResult = {
  ok: boolean
  rateLimited?: boolean
  retryAfterMs?: number
  reason?: string
  playMode?: 'stream' | 'hls'
  durationSec?: number
  sizeBytes?: number
}

export type AutoPlaybackBody = {
  keyword: string
  episodeSort: number
  bangumiId?: number
  altKeyword?: string
  fileIndex?: number
}

export type PlayCandidate = {
  kind: 'bt' | 'stream'
  title: string
  uri: string
  sourceName: string
  subscriptionName: string
  score: number
  factoryId?: string
  tier?: number
  headers?: Record<string, string>
  episodeSort?: number
  channel?: string
  /** 是否已是 m3u8/mp4；false 表示剧集播放页/API 标识，点播放时后端再解析 */
  resolved?: boolean
  apiParams?: Record<string, string>
}

export function createPlaybackSession(data: CreatePlaybackBody) {
  return request.post<PlaybackSessionView>({
    url: '/playback/sessions',
    data,
  })
}

export function createStreamPlaybackSession(data: StreamPlaybackBody) {
  return request.post<PlaybackSessionView>({
    url: '/playback/sessions/stream',
    data,
  })
}

/** 数据源搜索 → 优先流媒体，否则 BT */
export function createAutoPlaybackSession(data: AutoPlaybackBody) {
  return request.post<PlaybackSessionView>({
    url: '/playback/sessions/auto',
    data,
    // 搜源可能跨多个外网站点，需长于默认 10s
    timeout: 60000,
  })
}

export function getPlaybackSession(id: string) {
  return request.get<PlaybackSessionView>({
    url: `/playback/sessions/${id}`,
  })
}

export function searchPlaybackSources(keyword: string, episodeSort: number, altKeyword?: string) {
  return request.get<PlayCandidate[]>({
    url: '/playback/search',
    params: { keyword, episodeSort, altKeyword },
    timeout: 60000,
  })
}

/** 流媒体候选轻量探针（不建会话、不广播，供自动选源跨站并发赛马） */
export function probeStreamCandidate(data: ProbeStreamBody) {
  return request.post<ProbeStreamResult>({
    url: '/playback/probe',
    data,
    timeout: 12000,
    silentError: true,
  })
}

/** 单站点搜索（抽屉） */
export function searchOneSource(data: {
  factoryId: string
  name: string
  searchConfig: Record<string, any>
  keyword: string
  episodeSort: number
  altKeyword?: string
  subscriptionName?: string
  tier?: number
  channelTiers?: Record<string, number>
}) {
  return request.post<PlayCandidate[]>({
    url: '/playback/search-one',
    data,
    timeout: 30000,
    // 单站点异常已在抽屉对应行内联展示，避免并发报错连弹全局通知
    silentError: true,
  })
}

export type SubtitleTrackView = {
  /** 全局 stream index，取字幕时原样带回 */
  index: number
  label: string
  language?: string
  codec?: string
}

/** 当前会话的内嵌字幕轨（外挂字幕文件目前不下载） */
export function getSessionSubtitles(sessionId: string) {
  return request.get<SubtitleTrackView[]>({
    url: `/playback/sessions/${sessionId}/subtitles`,
  })
}

/** `<track>` 无法带 Authorization 头，字幕地址和 stream 一样走 ?token= */
export function buildSubtitleUrl(sessionId: string, trackIndex: number) {
  const token = localCache.getCache('token') || ''
  const base = import.meta.env.VITE_BASE_API || '/api'
  const params = new URLSearchParams()
  if (token) params.set('token', token)
  const q = params.toString()
  return `${base}/playback/sessions/${sessionId}/subtitle/${trackIndex}.vtt${q ? `?${q}` : ''}`
}

/**
 * mkv/HEVC 的 HLS 播放列表地址。
 *
 * 与 `stream` 的区别：m3u8 里带全部 EXTINF + ENDLIST，播放器能算出**真实总时长**
 * 并支持拖动进度（拖动时只请求对应分片，服务端按需转码）。
 */
export function buildHlsPlaylistUrl(sessionId: string, quality?: TranscodeQuality) {
  const token = localCache.getCache('token') || ''
  const base = import.meta.env.VITE_BASE_API || '/api'
  const params = new URLSearchParams()
  if (token) params.set('token', token)
  if (quality) params.set('quality', quality)
  const q = params.toString()
  return `${base}/playback/sessions/${sessionId}/hls.m3u8${q ? `?${q}` : ''}`
}

/**
 * 播放器拉流 URL。
 * - token：video/hls 无法自定义 Authorization
 * - type=m3u8：仅流媒体/HLS 会话需要（代理 path 不含 .m3u8，靠 query 触发 hls.js）
 *   BT progressive 不要带 type=m3u8
 */
export function buildPlaybackStreamUrl(
  sessionId: string,
  opts?: { hls?: boolean; remux?: boolean },
) {
  const token = localCache.getCache('token') || ''
  const base = import.meta.env.VITE_BASE_API || '/api'
  const params = new URLSearchParams()
  if (token) params.set('token', token)
  if (opts?.hls) params.set('type', 'm3u8')
  // mkv / HEVC：让服务端走 ffmpeg 转封装（fMP4）
  if (opts?.remux) params.set('format', 'fmp4')
  const q = params.toString()
  return `${base}/playback/sessions/${sessionId}/stream${q ? `?${q}` : ''}`
}
