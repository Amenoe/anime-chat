import request from '@/common/request'

export interface IPlayHistoryRow {
  id: string
  user_id: string
  bangumi_id: number
  title: string
  cover: string
  episode_sort: number | null
  episode_name: string | null
  position_sec: number
  duration_sec: number
  watched_at: string
  create_time: string
  update_time: string
}

export interface IPlayHistoryUpsertPayload {
  bangumi_id: number
  title?: string
  cover?: string
  episode_sort?: number | null
  episode_name?: string
  position_sec?: number
  duration_sec?: number
  watched_at?: number
}

const SILENT_HEADERS = { 'X-Silent': '1' }

/** 拉取当前账号近 30 天最近播放记录（静默失败，不打断首屏） */
export function fetchPlayHistory() {
  return request.get<IPlayHistoryRow[]>({
    url: '/play-history',
    headers: SILENT_HEADERS,
  })
}

/** 上报单条最近播放记录或秒级进度（静默失败） */
export function upsertPlayHistory(data: IPlayHistoryUpsertPayload) {
  return request.put<IPlayHistoryRow>({
    url: '/play-history',
    data,
    headers: SILENT_HEADERS,
  })
}

/** 批量合并客户端本地历史至数据库，返回权威列表 */
export function syncPlayHistoryBatch(items: IPlayHistoryUpsertPayload[]) {
  return request.post<IPlayHistoryRow[]>({
    url: '/play-history/sync',
    data: { items },
    headers: SILENT_HEADERS,
  })
}

/** 删除单条播放历史 */
export function removePlayHistory(bangumiId: number) {
  return request.delete<{ deleted: boolean }>({
    url: `/play-history/${bangumiId}`,
  })
}
