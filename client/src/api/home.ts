import request from '@/common/request'
import bangumiRequest from '@/common/request/bangumi'
import type {
  ICalendarItem,
  IBangumiSearchResult,
  IBangumiSubject,
  IBangumiEpisode,
  IBangumiEpisodeResult,
} from './types'

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: unknown; response?: { status?: unknown } }
  return e.response?.status === 404 || e.code === 404
}

export function getCalendarData(): Promise<ICalendarItem[]> {
  return request
    .get<ICalendarItem[]>({
      url: '/bangumi/calendar',
      timeout: 25000,
      silentError: true,
    })
    .catch(() => bangumiRequest.get<any, ICalendarItem[]>('/calendar'))
}

export function getHotAnime(limit = 24, offset = 0): Promise<IBangumiSearchResult> {
  return request
    .get<{ data: IBangumiSubject[]; hourSeed?: string }>({
      url: '/bangumi/hot',
      params: { limit },
      timeout: 25000,
      silentError: true,
    })
    .then((res) => {
      const list = res.data ?? []
      if (!list.length) {
        throw new Error('empty hot anime list')
      }
      return {
        total: list.length,
        limit,
        offset,
        data: list,
      }
    })
    .catch(() =>
      bangumiRequest.post<any, IBangumiSearchResult>(
        '/v0/search/subjects',
        { filter: { type: [2] }, sort: 'heat' },
        { params: { limit, offset } },
      ),
    )
}

export async function getSubjectDetail(id: number): Promise<IBangumiSubject> {
  try {
    return await request.get<IBangumiSubject>({
      url: `/bangumi/subjects/${id}`,
      timeout: 25000,
      silentError: true,
    })
  } catch (err) {
    if (isNotFoundError(err)) throw err
    return bangumiRequest.get<any, IBangumiSubject>(`/v0/subjects/${id}`)
  }
}

export async function getEpisodes(
  subjectId: number,
  limit = 100,
  offset = 0,
): Promise<IBangumiEpisodeResult> {
  try {
    return await request.get<IBangumiEpisodeResult>({
      url: `/bangumi/subjects/${subjectId}/episodes`,
      params: { limit, offset },
      timeout: 25000,
      silentError: true,
    })
  } catch (err) {
    if (isNotFoundError(err)) throw err
  }

  try {
    const legacy = await bangumiRequest.get<
      any,
      { eps?: IBangumiEpisode[] | null; code?: number; error?: string }
    >(`/subject/${subjectId}/ep`, { silentError: true })
    if (typeof legacy?.code === 'number' && legacy.code >= 400) {
      throw new Error(legacy.error || 'Bangumi 剧集信息不存在')
    }
    if (legacy && typeof legacy === 'object' && 'eps' in legacy) {
      const list = Array.isArray(legacy.eps) ? legacy.eps : []
      return {
        total: list.length,
        limit,
        offset,
        data: list.slice(offset, offset + limit).map((ep) => ({
          ...ep,
          ep: ep.ep ?? ep.sort,
          name_cn: ep.name_cn ?? '',
          airdate: ep.airdate ?? '',
          duration: ep.duration ?? '',
          desc: ep.desc ?? '',
          subject_id: ep.subject_id ?? subjectId,
        })),
      }
    }
  } catch {
    // 继续回退官方 /v0/episodes
  }

  return bangumiRequest.get<any, IBangumiEpisodeResult>('/v0/episodes', {
    params: { subject_id: subjectId, limit, offset },
  })
}
