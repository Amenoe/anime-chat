import {
  BadGatewayException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { bangumiConfig } from '../core/config/config';
import { outboundGet, outboundPost } from '../core/http/outbound';
import {
  BangumiEpisodeItem,
  buildHourlyHotList,
  computeEpisodeState,
  EpisodeState,
  extractAirTimeMap,
  formatShanghaiDate,
  getShanghaiHourSeed,
  HotBuckets,
  isLegacyBangumiError,
  normalizeBangumiEpisodes,
  paginateEpisodes,
} from './bangumi.helpers';

export interface BangumiSubjectItem {
  id: number;
  type?: number;
  name: string;
  name_cn?: string;
  air_date?: string;
  date?: string;
  eps?: number;
  eps_count?: number;
  total_episodes?: number;
  air_time?: string | null;
  latest_episode?: number | null;
  episode_text?: string | null;
  is_paused?: boolean;
  [key: string]: any;
}

export interface BangumiCalendarDay {
  weekday: { en: string; cn: string; ja: string; id: number };
  items: BangumiSubjectItem[];
}

const BANGUMI_HEADERS = {
  'User-Agent': 'anime-chat/1.0 (https://github.com/anime-chat)',
  Accept: 'application/json',
};

const EPISODE_CACHE_TTL_MS = 3 * 60 * 60 * 1000;
const SUBJECT_CACHE_TTL_MS = 15 * 60 * 1000;
const SUBJECT_EPISODES_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_DETAIL_CACHE_SIZE = 500;
const CALENDAR_ENRICH_BUDGET_MS = 7000;
const EPISODE_CONCURRENCY = 8;

@Injectable()
export class BangumiService {
  private readonly logger = new Logger(BangumiService.name);

  private calendarCache: {
    data: BangumiCalendarDay[];
    fetchedAt: number;
  } | null = null;
  private calendarInFlight: Promise<BangumiCalendarDay[]> | null = null;

  private airTimeCache: {
    map: Map<number, string>;
    fetchedAt: number;
  } | null = null;
  private airTimeInFlight: Promise<Map<number, string>> | null = null;

  private episodeCache = new Map<
    number,
    { state: EpisodeState; fetchedAt: number }
  >();

  private subjectCache = new Map<
    number,
    { data: BangumiSubjectItem; fetchedAt: number }
  >();
  private subjectInFlight = new Map<number, Promise<BangumiSubjectItem>>();

  private subjectEpisodesCache = new Map<
    number,
    { data: BangumiEpisodeItem[]; fetchedAt: number }
  >();
  private subjectEpisodesInFlight = new Map<
    number,
    Promise<BangumiEpisodeItem[]>
  >();

  private hotBucketsCache: {
    buckets: HotBuckets<BangumiSubjectItem>;
    fetchedAt: number;
  } | null = null;
  private hotInFlight: Promise<HotBuckets<BangumiSubjectItem>> | null = null;

  private setBoundedCache<T>(
    cache: Map<number, { data: T; fetchedAt: number }>,
    key: number,
    data: T,
  ): void {
    if (cache.has(key)) {
      cache.delete(key);
    }
    cache.set(key, { data, fetchedAt: Date.now() });
    if (cache.size > MAX_DETAIL_CACHE_SIZE) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
  }

  async getSubject(id: number): Promise<BangumiSubjectItem> {
    const cached = this.subjectCache.get(id);
    if (cached && Date.now() - cached.fetchedAt < SUBJECT_CACHE_TTL_MS) {
      return cached.data;
    }
    const existing = this.subjectInFlight.get(id);
    if (existing) return existing;

    const task = (async () => {
      try {
        const res = await outboundGet<BangumiSubjectItem>(
          `${bangumiConfig.baseUrl}/v0/subjects/${id}`,
          {
            headers: BANGUMI_HEADERS,
            timeout: bangumiConfig.timeoutMs,
            responseType: 'json',
          },
        );
        const subject = res.data;
        if (!subject || typeof subject !== 'object' || !subject.id) {
          throw new BadGatewayException('Bangumi 条目数据格式异常');
        }
        this.setBoundedCache(this.subjectCache, id, subject);
        return subject;
      } catch (err: any) {
        if (err instanceof BadGatewayException) throw err;
        if (err?.response?.status === 404) {
          throw new NotFoundException('未找到该番剧条目');
        }
        throw new BadGatewayException('Bangumi 条目信息获取失败，请稍后重试');
      } finally {
        this.subjectInFlight.delete(id);
      }
    })();

    this.subjectInFlight.set(id, task);
    return task;
  }

  async getSubjectEpisodes(
    subjectId: number,
    query: { type?: number; limit?: number; offset?: number } = {},
  ): Promise<{
    total: number;
    limit: number;
    offset: number;
    data: BangumiEpisodeItem[];
  }> {
    const episodes = await this.loadSubjectEpisodes(subjectId);
    return paginateEpisodes(episodes, query);
  }

  private async loadSubjectEpisodes(
    subjectId: number,
    timeoutOverrideMs?: number,
  ): Promise<BangumiEpisodeItem[]> {
    const cached = this.subjectEpisodesCache.get(subjectId);
    if (
      cached &&
      Date.now() - cached.fetchedAt < SUBJECT_EPISODES_CACHE_TTL_MS
    ) {
      return cached.data;
    }
    const existing = this.subjectEpisodesInFlight.get(subjectId);
    if (existing) return existing;

    const timeout = timeoutOverrideMs ?? bangumiConfig.timeoutMs;
    const task = (async () => {
      try {
        // 1. 优先旧版 /subject/:id/ep（单次返回全量，兼容当前 /v0/episodes 上游 502）
        try {
          const res = await outboundGet<unknown>(
            `${bangumiConfig.baseUrl}/subject/${subjectId}/ep`,
            {
              headers: BANGUMI_HEADERS,
              timeout,
              responseType: 'json',
            },
          );
          const legacyErr = isLegacyBangumiError(res.data);
          if (legacyErr) {
            if (legacyErr.code === 404) {
              throw new NotFoundException('未找到该番剧剧集');
            }
          } else if (
            res.data &&
            typeof res.data === 'object' &&
            'eps' in res.data
          ) {
            const list = normalizeBangumiEpisodes(res.data, subjectId);
            this.setBoundedCache(this.subjectEpisodesCache, subjectId, list);
            return list;
          }
        } catch (err: any) {
          if (err instanceof NotFoundException) throw err;
          if (err?.response?.status === 404) {
            throw new NotFoundException('未找到该番剧剧集');
          }
        }

        // 2. 回退 /p1/subjects/:id/episodes（next.bgm.tv）
        try {
          const res = await outboundGet<{ data?: unknown }>(
            `${bangumiConfig.baseUrl}/p1/subjects/${subjectId}/episodes`,
            {
              params: { limit: 100, offset: 0 },
              headers: BANGUMI_HEADERS,
              timeout,
              responseType: 'json',
            },
          );
          if (Array.isArray(res.data?.data)) {
            const list = normalizeBangumiEpisodes(res.data, subjectId);
            this.setBoundedCache(this.subjectEpisodesCache, subjectId, list);
            return list;
          }
        } catch (err: any) {
          if (err?.response?.status === 404) {
            throw new NotFoundException('未找到该番剧剧集');
          }
        }

        // 3. 最终回退官方 /v0/episodes
        try {
          const res = await outboundGet<{ data?: unknown }>(
            `${bangumiConfig.baseUrl}/v0/episodes`,
            {
              params: { subject_id: subjectId, limit: 100, offset: 0 },
              headers: BANGUMI_HEADERS,
              timeout,
              responseType: 'json',
            },
          );
          if (Array.isArray(res.data?.data)) {
            const list = normalizeBangumiEpisodes(res.data, subjectId);
            this.setBoundedCache(this.subjectEpisodesCache, subjectId, list);
            return list;
          }
        } catch (err: any) {
          if (err?.response?.status === 404) {
            throw new NotFoundException('未找到该番剧剧集');
          }
        }

        throw new BadGatewayException('Bangumi 剧集信息获取失败，请稍后重试');
      } finally {
        this.subjectEpisodesInFlight.delete(subjectId);
      }
    })();

    this.subjectEpisodesInFlight.set(subjectId, task);
    return task;
  }

  async getCalendar(): Promise<BangumiCalendarDay[]> {
    const now = Date.now();
    if (this.calendarCache) {
      const age = now - this.calendarCache.fetchedAt;
      if (age < bangumiConfig.calendarTtlMs) {
        return this.calendarCache.data;
      }
      // 过期先返回旧缓存，后台异步刷新保证首屏秒开
      void this.refreshCalendar().catch(() => undefined);
      return this.calendarCache.data;
    }

    return this.refreshCalendar();
  }

  async getHot(
    limit = 24,
  ): Promise<{ data: BangumiSubjectItem[]; hourSeed: string }> {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 40);
    const buckets = await this.loadHotBuckets();
    const hourSeed = getShanghaiHourSeed(new Date());
    const data = buildHourlyHotList(buckets, safeLimit, hourSeed);
    return { data, hourSeed };
  }

  private async refreshCalendar(): Promise<BangumiCalendarDay[]> {
    if (this.calendarInFlight) return this.calendarInFlight;

    this.calendarInFlight = (async () => {
      const [rawDays, airTimeMap] = await Promise.all([
        this.fetchRawCalendar(),
        this.loadAirTimeMap(),
      ]);

      const allSubjects: BangumiSubjectItem[] = [];
      for (const day of rawDays) {
        if (Array.isArray(day.items)) {
          allSubjects.push(...day.items);
        }
      }

      const uncachedSubjects = allSubjects.filter((item) => {
        const hit = this.episodeCache.get(item.id);
        return !hit || Date.now() - hit.fetchedAt >= EPISODE_CACHE_TTL_MS;
      });

      const pendingIds = await this.enrichSubjectsWithinBudget(
        uncachedSubjects,
        CALENDAR_ENRICH_BUDGET_MS,
      );

      const enriched = this.assembleCalendarDays(rawDays, airTimeMap);
      this.calendarCache = { data: enriched, fetchedAt: Date.now() };

      // 冷启动时若有超出 7s 预算的条目，后台继续补全并更新缓存
      if (pendingIds.length > 0) {
        void this.enrichRemainingInBackground(rawDays, pendingIds, airTimeMap);
      }

      return enriched;
    })();

    try {
      return await this.calendarInFlight;
    } finally {
      this.calendarInFlight = null;
    }
  }

  private async fetchRawCalendar(): Promise<BangumiCalendarDay[]> {
    const res = await outboundGet<BangumiCalendarDay[]>(
      `${bangumiConfig.baseUrl}/calendar`,
      {
        headers: BANGUMI_HEADERS,
        timeout: bangumiConfig.timeoutMs,
        responseType: 'json',
      },
    );
    return Array.isArray(res.data) ? res.data : [];
  }

  private async loadAirTimeMap(): Promise<Map<number, string>> {
    const now = Date.now();
    if (
      this.airTimeCache &&
      now - this.airTimeCache.fetchedAt < bangumiConfig.dataTtlMs
    ) {
      return this.airTimeCache.map;
    }
    if (this.airTimeInFlight) return this.airTimeInFlight;

    this.airTimeInFlight = (async () => {
      try {
        const res = await outboundGet<unknown>(bangumiConfig.dataUrl, {
          timeout: Math.min(bangumiConfig.timeoutMs, 8000),
          responseType: 'json',
        });
        const map = extractAirTimeMap(res.data);
        this.airTimeCache = { map, fetchedAt: Date.now() };
        return map;
      } catch (e) {
        this.logger.warn(
          `bangumi-data 拉取失败，降级忽略时刻字段: ${
            e instanceof Error ? e.message : e
          }`,
        );
        return this.airTimeCache?.map ?? new Map<number, string>();
      }
    })();

    try {
      return await this.airTimeInFlight;
    } finally {
      this.airTimeInFlight = null;
    }
  }

  private async fetchSubjectEpisodes(
    subject: BangumiSubjectItem,
  ): Promise<void> {
    try {
      const episodes = await this.loadSubjectEpisodes(
        subject.id,
        Math.min(bangumiConfig.timeoutMs, 6000),
      );
      const totalEps =
        subject.eps_count || subject.eps || subject.total_episodes || 0;
      const state = computeEpisodeState(episodes, new Date(), totalEps);
      this.episodeCache.set(subject.id, { state, fetchedAt: Date.now() });
    } catch {
      // 单个番剧失败时保留兜底，不阻断整体日历
    }
  }

  private async enrichSubjectsWithinBudget(
    subjects: BangumiSubjectItem[],
    budgetMs: number,
  ): Promise<BangumiSubjectItem[]> {
    if (subjects.length === 0) return [];
    const deadline = Date.now() + budgetMs;
    let cursor = 0;
    let timedOut = false;

    const worker = async () => {
      while (cursor < subjects.length) {
        if (Date.now() >= deadline) {
          timedOut = true;
          return;
        }
        const idx = cursor;
        cursor += 1;
        await this.fetchSubjectEpisodes(subjects[idx]);
      }
    };

    const workers = Array.from(
      { length: Math.min(EPISODE_CONCURRENCY, subjects.length) },
      () => worker(),
    );
    await Promise.all(workers);

    return timedOut ? subjects.slice(cursor) : [];
  }

  private async enrichRemainingInBackground(
    rawDays: BangumiCalendarDay[],
    remaining: BangumiSubjectItem[],
    airTimeMap: Map<number, string>,
  ): Promise<void> {
    try {
      await this.enrichSubjectsWithinBudget(remaining, 25000);
      this.calendarCache = {
        data: this.assembleCalendarDays(rawDays, airTimeMap),
        fetchedAt: Date.now(),
      };
    } catch {
      /* 忽略后台补全异常 */
    }
  }

  private assembleCalendarDays(
    rawDays: BangumiCalendarDay[],
    airTimeMap: Map<number, string>,
  ): BangumiCalendarDay[] {
    return rawDays.map((day) => ({
      weekday: day.weekday,
      items: (Array.isArray(day.items) ? day.items : []).map((item) => {
        const epState = this.episodeCache.get(item.id)?.state;
        const totalEps = item.eps_count || item.eps || item.total_episodes || 0;
        return {
          ...item,
          date: item.date || item.air_date || '',
          air_time: airTimeMap.get(item.id) ?? null,
          latest_episode: epState?.latest_episode ?? null,
          episode_text:
            epState?.episode_text ?? (totalEps > 0 ? `全${totalEps}话` : null),
          is_paused: epState?.is_paused ?? false,
        };
      }),
    }));
  }

  private async loadHotBuckets(): Promise<HotBuckets<BangumiSubjectItem>> {
    const now = Date.now();
    if (this.hotBucketsCache) {
      const age = now - this.hotBucketsCache.fetchedAt;
      if (age < bangumiConfig.hotTtlMs) {
        return this.hotBucketsCache.buckets;
      }
      void this.refreshHotBuckets().catch(() => undefined);
      return this.hotBucketsCache.buckets;
    }

    return this.refreshHotBuckets();
  }

  private async refreshHotBuckets(): Promise<HotBuckets<BangumiSubjectItem>> {
    if (this.hotInFlight) return this.hotInFlight;

    this.hotInFlight = (async () => {
      const now = new Date();
      const fourMonthsAgo = formatShanghaiDate(
        new Date(now.getTime() - 120 * 86400000),
      );
      const threeYearsAgo = formatShanghaiDate(
        new Date(now.getTime() - 3 * 365 * 86400000),
      );

      const search = (
        body: Record<string, unknown>,
        limit = 30,
      ): Promise<BangumiSubjectItem[]> =>
        outboundPost<{ data?: BangumiSubjectItem[] }>(
          `${bangumiConfig.baseUrl}/v0/search/subjects`,
          body,
          {
            params: { limit, offset: 0 },
            headers: {
              ...BANGUMI_HEADERS,
              'Content-Type': 'application/json',
            },
            timeout: bangumiConfig.timeoutMs,
            responseType: 'json',
          },
        ).then((r) => (Array.isArray(r.data?.data) ? r.data.data : []));

      const [seasonalRes, recentRes, classicRes] = await Promise.allSettled([
        search(
          {
            filter: { type: [2], air_date: [`>=${fourMonthsAgo}`] },
            sort: 'heat',
          },
          30,
        ),
        search(
          {
            filter: {
              type: [2],
              air_date: [`>=${threeYearsAgo}`],
              rating: ['>=7.5'],
            },
            sort: 'heat',
          },
          30,
        ),
        search({ filter: { type: [2] }, sort: 'heat' }, 40),
      ]);

      const buckets: HotBuckets<BangumiSubjectItem> = {
        seasonal: seasonalRes.status === 'fulfilled' ? seasonalRes.value : [],
        recentHigh: recentRes.status === 'fulfilled' ? recentRes.value : [],
        classic: classicRes.status === 'fulfilled' ? classicRes.value : [],
      };

      if (
        buckets.seasonal.length ||
        buckets.recentHigh.length ||
        buckets.classic.length
      ) {
        this.hotBucketsCache = { buckets, fetchedAt: Date.now() };
      } else if (this.hotBucketsCache) {
        return this.hotBucketsCache.buckets;
      } else {
        throw new BadGatewayException('Bangumi 热门推荐获取失败，请稍后重试');
      }

      return buckets;
    })();

    try {
      return await this.hotInFlight;
    } finally {
      this.hotInFlight = null;
    }
  }
}
