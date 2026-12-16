import { Injectable, Logger } from '@nestjs/common';
import { playbackConfig } from '../core/config/config';
import { outboundGet } from '../core/http/outbound';
import {
  MediaSourceService,
  ParsedMediaSourceEntry,
} from '../media-source/media-source.service';
import {
  buildSearchKeyword,
  DEFAULT_BROWSER_UA,
  DEFAULT_SOURCE_TIER,
  extractShortCoreKeyword,
  isLikelyPlaceholderMedia,
  isSubjectNameMatch,
  JsonApiRateLimitError,
  JsonApiSourceEngine,
  PlayCandidate,
  ResolvedMedia,
  RssSourceEngine,
  SourceFetchTextOptions,
  SourceHealthTracker,
  WebSelectorSourceEngine,
} from './sources';

export {
  buildSearchKeyword,
  extractShortCoreKeyword,
  isSubjectNameMatch,
  PlayCandidate,
  ResolvedMedia,
};

@Injectable()
export class SourceSearchService {
  private readonly logger = new Logger(SourceSearchService.name);
  private readonly health = new SourceHealthTracker();
  private readonly rssEngine: RssSourceEngine;
  private readonly webSelectorEngine: WebSelectorSourceEngine;
  private readonly jsonApiEngine: JsonApiSourceEngine;
  /** 播放解析短时缓存（60s）：探针验证通过后建会话直接复用，避免二次解析/撞 429 */
  private readonly resolvedCache = new Map<
    string,
    { at: number; media: ResolvedMedia }
  >();
  private readonly resolvedCacheTtlMs = 60 * 1000;

  constructor(private readonly mediaSources: MediaSourceService) {
    const fetchDelegate = (url: string, opts?: SourceFetchTextOptions) =>
      this.fetchText(url, opts);
    this.rssEngine = new RssSourceEngine(fetchDelegate);
    this.webSelectorEngine = new WebSelectorSourceEngine(fetchDelegate);
    this.jsonApiEngine = new JsonApiSourceEngine();
  }

  /**
   * 并行搜用户订阅：RSS(BT) + 按健康度与 tier 排序后的流媒体源（json-api + web-selector）。
   * 单源失败只记日志，不拖垮整次；整体受 searchBudgetMs 限制。
   */
  async search(opts: {
    userId: string;
    keyword: string;
    episodeSort: number;
    altKeywords?: string[];
    maxWebSources?: number;
  }): Promise<PlayCandidate[]> {
    const keyword = (opts.keyword || '').trim();
    if (!keyword) return [];
    const ep = opts.episodeSort;
    const budget = playbackConfig.searchBudgetMs;
    const started = Date.now();

    let entries: ParsedMediaSourceEntry[] = [];
    try {
      entries = await this.mediaSources.loadEnabledEntries(opts.userId);
    } catch (e) {
      this.logger.warn(`load sources: ${e instanceof Error ? e.message : e}`);
      return [];
    }

    const rssEntries = entries.filter((e) => e.factoryId === 'rss');
    const streamEntries = this.health.sortEntries(
      entries.filter(
        (e) => e.factoryId === 'json-api' || e.factoryId === 'web-selector',
      ),
    );
    const maxWeb = opts.maxWebSources ?? playbackConfig.searchMaxWebSources;
    const streamSlice = streamEntries.slice(0, maxWeb);

    const tasks: Promise<PlayCandidate[]>[] = [];

    for (const entry of rssEntries) {
      tasks.push(
        this.withTimeout(
          this.runEngineSearch(entry, keyword, ep),
          playbackConfig.searchSourceTimeoutMs,
          `rss:${entry.name}`,
        ),
      );
    }

    for (const entry of streamSlice) {
      tasks.push(
        this.withTimeout(
          this.runEngineSearch(entry, keyword, ep),
          playbackConfig.searchSourceTimeoutMs,
          `${entry.factoryId}:${entry.name}`,
        ),
      );
    }

    // 备用关键词只塞前 2 个高优流媒体源，控制总并发量
    for (const alt of (opts.altKeywords || []).slice(0, 1)) {
      if (!alt?.trim()) continue;
      for (const entry of streamSlice.slice(0, 2)) {
        tasks.push(
          this.withTimeout(
            this.runEngineSearch(entry, alt.trim(), ep),
            playbackConfig.searchSourceTimeoutMs,
            `alt-${entry.factoryId}:${entry.name}`,
          ),
        );
      }
    }

    const settled = await Promise.allSettled(
      tasks.map((p) => this.raceBudget(p, budget - (Date.now() - started))),
    );

    const results: PlayCandidate[] = [];
    for (const s of settled) {
      if (s.status === 'fulfilled' && Array.isArray(s.value)) {
        results.push(...s.value);
      }
    }

    this.logger.log(
      `search "${keyword}" ep=${ep}: ${results.length} hits from ${
        tasks.length
      } tasks in ${Date.now() - started}ms`,
    );
    return this.dedupeSort(results);
  }

  /** 一次搜索同时返回最优 stream / bt，避免 createFromEpisode 搜两遍 */
  async pickBest(opts: {
    userId: string;
    keyword: string;
    episodeSort: number;
    altKeywords?: string[];
  }): Promise<{
    stream: PlayCandidate | null;
    bt: PlayCandidate | null;
    all: PlayCandidate[];
  }> {
    const all = await this.search(opts);
    const stream =
      all.find(
        (c) => c.kind === 'stream' && c.resolved && /^https?:\/\//i.test(c.uri),
      ) ||
      all.find((c) => c.kind === 'stream' && /^https?:\/\//i.test(c.uri)) ||
      null;
    const bt =
      all.find((c) => c.kind === 'bt') ||
      all.find((c) => c.uri.startsWith('magnet:')) ||
      null;
    return { stream, bt, all };
  }

  async pickBestStream(opts: {
    userId: string;
    keyword: string;
    episodeSort: number;
    altKeywords?: string[];
  }): Promise<PlayCandidate | null> {
    const { stream } = await this.pickBest(opts);
    return stream;
  }

  async pickBestBt(opts: {
    userId: string;
    keyword: string;
    episodeSort: number;
    altKeywords?: string[];
  }): Promise<PlayCandidate | null> {
    const { bt } = await this.pickBest(opts);
    return bt;
  }

  /** 按单站点配置搜索（抽屉逐源状态用，支持 rss / web-selector / json-api） */
  async searchOne(opts: {
    factoryId: string;
    name: string;
    searchConfig: Record<string, any>;
    keyword: string;
    episodeSort: number;
    altKeyword?: string;
    subscriptionName?: string;
    tier?: number;
    channelTiers?: Record<string, number>;
  }): Promise<PlayCandidate[]> {
    const entry: ParsedMediaSourceEntry = {
      factoryId: opts.factoryId,
      name: opts.name,
      description: '',
      iconUrl: '',
      tier: opts.tier ?? DEFAULT_SOURCE_TIER,
      ...(opts.channelTiers ? { channelTiers: opts.channelTiers } : {}),
      searchConfig: opts.searchConfig || {},
      subscriptionUrl: '',
      subscriptionName: opts.subscriptionName || '',
    };
    const keyword = (opts.keyword || '').trim();
    if (!keyword) return [];
    const ep = opts.episodeSort;
    const timeout = playbackConfig.searchSourceTimeoutMs;

    try {
      if (entry.factoryId === 'rss') {
        let list = await this.withTimeout(
          this.rssEngine.search(entry, keyword, ep, keyword),
          timeout,
          `one-rss:${entry.name}`,
        );
        if (!list.length) {
          const clause = buildSearchKeyword(keyword, entry.searchConfig || {});
          if (clause && clause !== keyword) {
            list = await this.withTimeout(
              this.rssEngine.search(entry, clause, ep, keyword),
              timeout,
              `one-rss-clause:${entry.name}`,
            );
          }
        }
        if (!list.length && opts.altKeyword?.trim()) {
          const alt = opts.altKeyword.trim();
          list = await this.withTimeout(
            this.rssEngine.search(entry, alt, ep, alt),
            timeout,
            `one-rss-alt:${entry.name}`,
          );
        }
        return list || [];
      }

      if (
        entry.factoryId === 'web-selector' ||
        entry.factoryId === 'json-api'
      ) {
        let list = await this.withTimeout(
          this.runEngineSearch(entry, keyword, ep, keyword),
          timeout,
          `one-${entry.factoryId}:${entry.name}`,
        );
        if ((!list || !list.length) && opts.altKeyword?.trim()) {
          const alt = opts.altKeyword.trim();
          list = await this.withTimeout(
            this.runEngineSearch(entry, alt, ep, alt),
            timeout,
            `one-${entry.factoryId}-alt:${entry.name}`,
          );
        }
        return list || [];
      }

      return [];
    } catch (e) {
      this.logger.debug(
        `searchOne ${opts.name}: ${e instanceof Error ? e.message : e}`,
      );
      return [];
    }
  }

  private resolvedCacheKey(
    userId: string,
    opts: {
      streamUrl: string;
      factoryId?: string;
      sourceName?: string;
      apiParams?: Record<string, string>;
    },
  ): string {
    const apiKey = opts.apiParams
      ? Object.keys(opts.apiParams)
          .sort()
          .map((k) => `${k}=${opts.apiParams?.[k] ?? ''}`)
          .join('&')
      : '';
    return `${userId}::${opts.factoryId || ''}::${opts.sourceName || ''}::${
      opts.streamUrl
    }::${apiKey}`;
  }

  /** 探针或流校验判定该解析结果无效（如假片/403）时，主动驱逐短时缓存 */
  invalidateResolvedCandidate(
    userId: string,
    opts: {
      streamUrl: string;
      factoryId?: string;
      sourceName?: string;
      apiParams?: Record<string, string>;
    },
  ): void {
    this.resolvedCache.delete(this.resolvedCacheKey(userId, opts));
  }

  /** 回写播放期（解析/探针/拉流）成功状态到健康度跟踪器 */
  recordPlaybackSuccess(factoryId?: string, sourceName?: string): void {
    const name = (sourceName || '').trim();
    const fid = (factoryId || '').trim();
    if (name && (fid === 'web-selector' || fid === 'json-api')) {
      this.health.recordSuccess(fid, name);
    }
  }

  /** 回写播放期（解析无媒体/假片/429/拉流失败）失败状态，让坏源自动沉底 */
  recordPlaybackFailure(factoryId?: string, sourceName?: string): void {
    const name = (sourceName || '').trim();
    const fid = (factoryId || '').trim();
    if (name && (fid === 'web-selector' || fid === 'json-api')) {
      this.health.recordFailure(fid, name);
    }
  }

  /**
   * 播放期统一解析入口（对齐 Animeko `ApiVideoMediaResolver` + `WebVideoMatcher`）：
   * - 通过 userId 查回服务端订阅配置，避免客户端伪造任意 play URL（防 SSRF）
   * - `json-api`：调用 `JsonApiSourceEngine.resolvePlayback` 实时签发短时效直链
   * - `web-selector`：携带完整 `searchConfig`（matchVideo / userAgent / cookies）解析播放页
   * - 命中 60s 短时缓存时直接复用（probe → createFromStream 零重复请求）
   */
  async resolvePlayCandidate(
    userId: string,
    opts: {
      streamUrl: string;
      factoryId?: string;
      sourceName?: string;
      apiParams?: Record<string, string>;
      headers?: Record<string, string>;
    },
  ): Promise<ResolvedMedia | null> {
    const cacheKey = this.resolvedCacheKey(userId, opts);
    const cached = this.resolvedCache.get(cacheKey);
    if (cached && Date.now() - cached.at < this.resolvedCacheTtlMs) {
      return cached.media;
    }

    const matchedEntry = await this.findSourceEntry(
      userId,
      opts.factoryId,
      opts.sourceName,
    );
    const effectiveFactoryId = opts.factoryId || matchedEntry?.factoryId;
    const effectiveSourceName = opts.sourceName || matchedEntry?.name;

    let resolved: ResolvedMedia | null = null;
    try {
      if (
        (opts.factoryId === 'json-api' ||
          matchedEntry?.factoryId === 'json-api') &&
        matchedEntry &&
        opts.apiParams
      ) {
        resolved = await this.jsonApiEngine.resolvePlayback(
          matchedEntry,
          opts.apiParams,
        );
      } else {
        resolved = await this.webSelectorEngine.resolvePlayUrl(
          opts.streamUrl,
          matchedEntry?.searchConfig,
          opts.headers,
        );
      }
    } catch (e) {
      this.recordPlaybackFailure(effectiveFactoryId, effectiveSourceName);
      if (e instanceof JsonApiRateLimitError) throw e;
      return null;
    }

    if (!resolved?.url || isLikelyPlaceholderMedia(resolved.url)) {
      this.recordPlaybackFailure(effectiveFactoryId, effectiveSourceName);
      return null;
    }

    this.resolvedCache.set(cacheKey, { at: Date.now(), media: resolved });
    return resolved;
  }

  /** 兼容直调：将剧集播放页解析为 m3u8 / mp4 */
  async resolvePlayUrl(
    pageOrMediaUrl: string,
    searchConfig?: Record<string, any>,
    extraHeaders?: Record<string, string>,
  ): Promise<ResolvedMedia | null> {
    return this.webSelectorEngine.resolvePlayUrl(
      pageOrMediaUrl,
      searchConfig,
      extraHeaders,
    );
  }

  // ─────────────────── internal orchestration ───────────────────

  private async runEngineSearch(
    entry: ParsedMediaSourceEntry,
    keyword: string,
    episodeSort: number,
    matchKeyword = keyword,
  ): Promise<PlayCandidate[]> {
    try {
      let hits: PlayCandidate[] = [];
      if (entry.factoryId === 'rss') {
        hits = await this.rssEngine.search(
          entry,
          keyword,
          episodeSort,
          matchKeyword,
        );
      } else if (entry.factoryId === 'web-selector') {
        hits = await this.webSelectorEngine.search(
          entry,
          keyword,
          episodeSort,
          matchKeyword,
        );
      } else if (entry.factoryId === 'json-api') {
        hits = await this.jsonApiEngine.search(
          entry,
          keyword,
          episodeSort,
          matchKeyword,
        );
      }
      if (hits.length) {
        this.health.recordSuccess(entry.factoryId, entry.name);
      }
      return hits;
    } catch (e) {
      this.health.recordFailure(entry.factoryId, entry.name);
      throw e;
    }
  }

  private async findSourceEntry(
    userId: string,
    factoryId?: string,
    sourceName?: string,
  ): Promise<ParsedMediaSourceEntry | null> {
    const name = (sourceName || '').trim();
    if (!name && !factoryId) return null;
    try {
      const entries = await this.mediaSources.loadEnabledEntries(userId);
      if (factoryId && name) {
        const exact = entries.find(
          (e) => e.factoryId === factoryId && e.name === name,
        );
        if (exact) return exact;
      }
      if (name) {
        return entries.find((e) => e.name === name) || null;
      }
      return null;
    } catch {
      return null;
    }
  }

  private async fetchText(
    url: string,
    opts?: SourceFetchTextOptions,
  ): Promise<string> {
    const headers: Record<string, string> = {
      'User-Agent': DEFAULT_BROWSER_UA,
      Accept:
        opts?.accept ||
        'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    };
    const cookies = opts?.sc?.matchVideo?.cookies;
    if (cookies) headers.Cookie = cookies;
    const referer = opts?.sc?.matchVideo?.addHeadersToVideo?.referer;
    if (typeof referer === 'string' && referer.trim()) {
      headers.Referer = referer.trim();
    }
    const ua =
      (typeof opts?.sc?.userAgent === 'string' && opts.sc.userAgent.trim()) ||
      opts?.sc?.matchVideo?.addHeadersToVideo?.userAgent;
    if (ua) headers['User-Agent'] = ua;

    if (opts?.extraHeaders) {
      for (const [k, v] of Object.entries(opts.extraHeaders)) {
        if (v != null && String(v).trim()) headers[k] = String(v);
      }
    }

    const res = await outboundGet(url, {
      timeout: opts?.timeout ?? 10000,
      responseType: 'text',
      headers,
      transformResponse: [(d) => d],
    });
    return typeof res.data === 'string' ? res.data : String(res.data);
  }

  private async withTimeout<T>(
    p: Promise<T>,
    ms: number,
    label: string,
  ): Promise<T> {
    let timer: NodeJS.Timeout | null = null;
    try {
      return await Promise.race([
        p,
        new Promise<T>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`timeout ${ms}ms`)),
            Math.max(500, ms),
          );
        }),
      ]);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (label.includes(':')) {
        const [fid, name] = label.split(':');
        const normalizedFid = fid.replace(/^(one-|alt-)/, '');
        if (
          name &&
          (normalizedFid === 'web-selector' || normalizedFid === 'json-api')
        ) {
          this.health.recordFailure(normalizedFid, name);
        }
      }
      this.logger.debug(`${label}: ${msg}`);
      return [] as unknown as T;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async raceBudget<T>(p: Promise<T>, remainMs: number): Promise<T> {
    if (remainMs <= 200) return [] as unknown as T;
    return this.withTimeout(p, remainMs, 'budget');
  }

  private dedupeSort(list: PlayCandidate[]): PlayCandidate[] {
    const seen = new Set<string>();
    const unique: PlayCandidate[] = [];
    const sorted = [...list].sort((a, b) => {
      const ta = a.tier ?? DEFAULT_SOURCE_TIER;
      const tb = b.tier ?? DEFAULT_SOURCE_TIER;
      if (a.kind === 'stream' && b.kind === 'stream' && ta !== tb) {
        return ta - tb;
      }
      return b.score - a.score;
    });
    for (const c of sorted) {
      const key = `${c.kind}|${c.uri}`;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(c);
    }
    return unique.slice(0, 30);
  }
}
