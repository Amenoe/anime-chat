import request from '@/common/request'
import bangumiRequest from '@/common/request/bangumi'
import type {
  ICalendarItem,
  IBangumiSearchResult,
  IBangumiSubject,
  IBangumiEpisodeResult,
} from './types'

export function getCalendarData(): Promise<ICalendarItem[]> {
  return request
    .get<ICalendarItem[]>({ url: '/bangumi/calendar' })
    .catch(() => bangumiRequest.get<any, ICalendarItem[]>('/calendar'))
}

export function getHotAnime(limit = 24, offset = 0): Promise<IBangumiSearchResult> {
  return request
    .get<{ data: IBangumiSubject[]; hourSeed?: string }>({
      url: '/bangumi/hot',
      params: { limit },
    })
    .then((res) => ({
      total: res.data?.length ?? 0,
      limit,
      offset,
      data: res.data ?? [],
    }))
    .catch(() =>
      bangumiRequest.post<any, IBangumiSearchResult>(
        '/v0/search/subjects',
        { filter: { type: [2] }, sort: 'heat' },
        { params: { limit, offset } },
      ),
    )
}

export function getSubjectDetail(id: number) {
  return bangumiRequest.get<any, IBangumiSubject>(`/v0/subjects/${id}`)
}

export function getEpisodes(subjectId: number, limit = 100, offset = 0) {
  return bangumiRequest.get<any, IBangumiEpisodeResult>('/v0/episodes', {
    params: { subject_id: subjectId, limit, offset },
  })
}
