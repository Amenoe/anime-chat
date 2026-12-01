import { Injectable, Logger } from '@nestjs/common';
import { bangumiConfig } from '../core/config/config';
import { outboundGet, outboundPost } from '../core/http/outbound';
import {
  buildHourlyHotList,
  computeEpisodeState,
  EpisodeState,
  EpisodeSummary,
  extractAirTimeMap,
  formatShanghaiDate,
  getShanghaiHourSeed,
  HotBuckets,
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

  private hotBucketsCache: {
    buckets: HotBuckets<BangumiSubjectItem>;
    fetchedAt: number;
  } | null = null;
  private hotInFlight: Promise<HotBuckets<BangumiSubjectItem>> | null = null;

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
      const res = await outboundGet<{ data?: EpisodeSummary[] }>(
        `${bangumiConfig.baseUrl}/v0/episodes`,
        {
          params: { subject_id: subject.id, type: 0, limit: 100 },
          headers: BANGUMI_HEADERS,
          timeout: Math.min(bangumiConfig.timeoutMs, 6000),
          responseType: 'json',
        },
      );
      const episodes = Array.isArray(res.data?.data) ? res.data.data : [];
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
