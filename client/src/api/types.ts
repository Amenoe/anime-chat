/**
 * Bangumi API 数据类型
 */

export interface IBangumiImages {
  large: string
  common: string
  medium: string
  small: string
  grid: string
}

export interface IBangumiRating {
  rank: number
  total: number
  count: Record<string, number>
  score: number
}

export interface IBangumiSubject {
  id: number
  type: number
  name: string
  name_cn: string
  summary: string
  date: string
  images: IBangumiImages
  eps: number
  rating: IBangumiRating
  tags: Array<{ name: string; count: number }>
  collection: {
    wish: number
    collect: number
    doing: number
    on_hold: number
    dropped: number
  }
  infobox?: Array<{ key: string; value: string | Array<{ v: string }> }>
  volumes: number
  locked: boolean
  nsfw: boolean
  platform: string
  total_episodes: number
  /** 以下为后端 /api/bangumi/calendar 聚合补充字段（可选） */
  air_time?: string | null
  latest_episode?: number | null
  episode_text?: string | null
  is_paused?: boolean
}

export interface IBangumiEpisode {
  id: number
  type: number
  name: string
  name_cn: string
  sort: number
  ep: number
  airdate: string
  duration: string
  desc: string
  subject_id: number
}

export interface ICalendarItem {
  weekday: { en: string; cn: string; ja: string; id: number }
  items: IBangumiSubject[]
}

export interface IBangumiSearchResult {
  total: number
  limit: number
  offset: number
  data: IBangumiSubject[]
}

export interface IBangumiEpisodeResult {
  total: number
  limit: number
  offset: number
  data: IBangumiEpisode[]
}

/**
 * 用户认证相关类型（使用自建后端）
 */

export interface ILogin {
  username: string
  password: string
}

export interface IRegister {
  username: string
  nickname: string
  password: string
}

export interface ILoginData {
  user_id: string
  username: string
  token: string
  accessToken: string
  refreshToken: string
  tokenType?: 'Bearer'
  expiresIn?: number
  refreshExpiresIn?: number
  /** 后端成熟化后附带完整用户信息，可省一次 getUserInfo */
  user?: IUserInfo
}

export interface IUserInfo {
  user_id: string
  username: string
  nickname: string
  avatar: string
  role: string
  status: number
  create_time: string
}

/** 追番状态：想看 / 在看 / 看完 */
export type UserAnimeStatus = 'wish' | 'watching' | 'done'

export interface IUserAnime {
  id: string
  user_id: string
  bangumi_id: number
  status: UserAnimeStatus
  title: string | null
  name_cn: string | null
  cover: string | null
  /** 看到第几集（Bangumi 的 sort，可能带小数）；0 = 还没开始 */
  watched_episode: number
  /** 总集数；0 = 未知 */
  total_episodes: number
  create_time: string
  update_time: string
}

export interface IUserAnimePayload {
  bangumi_id: number
  status: UserAnimeStatus
  title?: string
  name_cn?: string
  cover?: string
  /** 看到第几集，播放页上报 */
  watched_episode?: number
  /** 总集数，追番时从详情带上 */
  total_episodes?: number
}
