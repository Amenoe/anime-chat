import { Logger } from '@nestjs/common';
import { outboundGet, outboundPost } from '../../core/http/outbound';
import type { ParsedMediaSourceEntry } from '../../media-source/media-source.service';
import {
  evalJsonPath,
  evalJsonPathFirstString,
  evalJsonPathStrings,
} from './json-path.util';
import {
  absUrl,
  buildSearchKeyword,
  DEFAULT_BROWSER_UA,
  extractShortCoreKeyword,
  isSubjectNameMatch,
  parseHeaderLines,
  resolveEffectiveTier,
  titleKeywordScore,
} from './source-helpers';
import type {
  MediaSourceSearchEngine,
  PlayCandidate,
  ResolvedMedia,
} from './source.types';

export type JsonApiHttpRequest = {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
  timeout?: number;
};

export type JsonApiHttpExecutor = (
  req: JsonApiHttpRequest,
) => Promise<{ status: number; data: string; retryAfterMs?: number }>;

/**
 * 源站返回 HTTP 429 限流（或仍处于本进程短冷却期内）时抛出，
 * 供上层探针与自动选源立即熔断同站剩余线路，避免雪崩重试。
 */
export class JsonApiRateLimitError extends Error {
  readonly rateLimited = true;
  constructor(readonly sourceName: string, readonly retryAfterMs: number) {
    super(`HTTP 429 (cooldown ${Math.ceil(retryAfterMs / 1000)}s)`);
    this.name = 'JsonApiRateLimitError';
  }
}

type ParsedJsonApiEpisode = {
  id: string;
  name: string;
  sort: number;
  isMainStory: boolean;
  channel?: string;
  channelMatch?: string;
  playUrl: string;
  inlineVideoUrl?: string;
};

/**
 * Animeko `JsonApiMediaSource` 解析引擎（`factoryId: 'json-api'`）。
 *
 * 三阶段纯 JSON 接口流程（如 `稀饭动漫 Next` Tier 0、`AniWatch`）：
 * 1. `search`：GET/POST 搜索接口 + JSONPath 提取条目与别名
 * 2. `subject`：条目剧集接口，支持 `grouped` / `no-channel` / `declared` 三种线路格式
 * 3. `play`（播放期按需签发）：调用签发接口或回查剧集内嵌地址，严格隔离 API 请求头与视频 CDN 请求头
 */
export class JsonApiSourceEngine implements MediaSourceSearchEngine {
  readonly factoryId = 'json-api';
  private readonly logger = new Logger(JsonApiSourceEngine.name);
  /** 同集换线路 60 秒播放响应缓存（对齐 Animeko，避免切换线路重复请求签发接口） */
  private readonly playCache = new Map<string, { at: number; json: unknown }>();
  private readonly playCacheTtlMs = 60 * 1000;
  /** 源级请求节流时间戳（对齐 Animeko `JsonApiMediaSource`: 三阶段共用 requestInterval） */
  private readonly lastRequestAt = new Map<string, number>();
  /** 源级 429 限流冷却截止时间戳，避免自动选源对同站多线路连续轰炸 */
  private readonly rateLimitedUntil = new Map<string, number>();

  constructor(
    private readonly executeHttp: JsonApiHttpExecutor = defaultJsonApiExecutor,
    private readonly rateLimitCooldownMs = 20_000,
  ) {}

  getRateLimitRemainingMs(sourceName: string): number {
    const until = this.rateLimitedUntil.get(sourceName) || 0;
    return Math.max(0, until - Date.now());
  }

  clearRateLimit(sourceName: string): void {
    this.rateLimitedUntil.delete(sourceName);
  }

  async search(
    entry: ParsedMediaSourceEntry,
    keyword: string,
    episodeSort: number,
    matchKeyword = keyword,
  ): Promise<PlayCandidate[]> {
    const sc = entry.searchConfig || {};
    const primary = buildSearchKeyword(keyword, sc);
    if (!primary) return [];

    const first = await this.searchOnce(
      entry,
      primary,
      matchKeyword,
      episodeSort,
    );
    if (first.candidates.length || !first.reachable) {
      return first.candidates;
    }

    const shortCore = extractShortCoreKeyword(primary);
    if (!shortCore || shortCore === primary) return [];
    const second = await this.searchOnce(
      entry,
      shortCore,
      matchKeyword,
      episodeSort,
    );
    return second.candidates;
  }

  private async searchOnce(
    entry: ParsedMediaSourceEntry,
    queryKeyword: string,
    matchKeyword: string,
    episodeSort: number,
  ): Promise<{ candidates: PlayCandidate[]; reachable: boolean }> {
    const sc = entry.searchConfig || {};
    const searchStage = sc.search || {};
    const subjectStage = sc.subject || {};
    if (!searchStage.request?.url || !subjectStage.request?.url) {
      return { candidates: [], reachable: false };
    }

    const pageSize = Number(searchStage.pageSize || 20);
    const searchReq = this.prepareRequest(sc, searchStage.request, {
      keyword: queryKeyword,
      page: '1',
      pageSize: String(pageSize),
    });
    if (!searchReq) return { candidates: [], reachable: false };

    let searchJson: unknown;
    try {
      searchJson = await this.executeJson(searchReq, entry.name, sc);
    } catch (e) {
      this.logger.debug(
        `json-api search ${entry.name}: ${e instanceof Error ? e.message : e}`,
      );
      return { candidates: [], reachable: false };
    }
    if (searchJson == null) return { candidates: [], reachable: true };

    const items = evalJsonPath(searchJson, searchStage.selectItems || '$[*]');
    const filterByName =
      sc.autoMatch?.filterBySubjectName ?? sc.filterBySubjectName;

    type Subj = { id: string; name: string; matchedName: string };
    const subjects: Subj[] = [];
    for (const item of items) {
      const id = evalJsonPathFirstString(item, searchStage.selectId || '$.id');
      const name = evalJsonPathFirstString(
        item,
        searchStage.selectName || '$.title',
      );
      if (!id || !name) continue;
      const aliases = searchStage.selectAliases
        ? evalJsonPathStrings(item, searchStage.selectAliases)
        : [];
      const allNames = [name, ...aliases];
      const matchedName =
        filterByName === false
          ? name
          : allNames.find((n) => isSubjectNameMatch(n, matchKeyword));
      if (!matchedName) continue;
      subjects.push({ id, name, matchedName });
    }

    if (!subjects.length) return { candidates: [], reachable: true };

    const preferShorter = sc.autoMatch?.preferShorterName !== false;
    subjects.sort((a, b) => {
      const scoreDiff =
        titleKeywordScore(b.matchedName, matchKeyword) -
        titleKeywordScore(a.matchedName, matchKeyword);
      if (scoreDiff !== 0) return scoreDiff;
      return preferShorter ? a.name.length - b.name.length : 0;
    });

    const out: PlayCandidate[] = [];
    for (const subj of subjects.slice(0, 3)) {
      const detailReq = this.prepareRequest(sc, subjectStage.request, {
        id: subj.id,
        subjectId: subj.id,
      });
      if (!detailReq) continue;

      let detailJson: unknown;
      try {
        detailJson = await this.executeJson(detailReq, entry.name, sc);
      } catch {
        continue;
      }
      if (detailJson == null) continue;

      const parsedEpisodes = this.parseEpisodes(
        detailJson,
        subjectStage,
        subj.id,
        sc.baseUrl || '',
      );
      const picked = this.filterMatchingEpisodes(parsedEpisodes, episodeSort);
      if (!picked.length) continue;

      for (const ep of picked) {
        const channelPart = ep.channel ? `${ep.channel} · ` : '';
        const effectiveTier = resolveEffectiveTier(entry, ep.channel);
        const videoHeaders = this.buildVideoHeaders(sc);
        const candidateUri = this.buildUniqueEpisodeUri(
          ep.playUrl,
          ep.channel,
          ep.id,
          sc.baseUrl || '',
        );

        out.push({
          kind: 'stream',
          title: `${subj.name} · ${channelPart}${ep.name}`,
          uri: candidateUri,
          sourceName: entry.name,
          subscriptionName: entry.subscriptionName,
          factoryId: this.factoryId,
          tier: effectiveTier,
          score:
            60 +
            titleKeywordScore(subj.matchedName, matchKeyword) +
            (ep.isMainStory ? 25 : 0) +
            Math.max(0, 25 - effectiveTier * 5),
          headers: videoHeaders,
          episodeSort,
          channel: ep.channel,
          resolved: false,
          apiParams: {
            id: ep.id,
            subjectId: subj.id,
            ...(ep.channel ? { channel: ep.channel } : {}),
            ...(ep.channelMatch ? { channelMatch: ep.channelMatch } : {}),
          },
        });
      }
      if (out.length) break;
    }

    return { candidates: out, reachable: true };
  }

  /**
   * 播放期按需签发真实媒体直链（对齐 Animeko `ApiVideoMediaResolver`）。
   * 仅返回视频 CDN 所需请求头，绝不向 CDN 泄露 API Key / Authorization。
   */
  async resolvePlayback(
    entry: ParsedMediaSourceEntry,
    apiParams: Record<string, string>,
  ): Promise<ResolvedMedia | null> {
    const sc = entry.searchConfig || {};
    const playStage = sc.play || {};
    const episodeId = (apiParams?.id || '').trim();
    const subjectId = (apiParams?.subjectId || '').trim();
    const channelMatch = (
      apiParams?.channelMatch ||
      apiParams?.channel ||
      ''
    ).trim();

    if (!episodeId && !subjectId) return null;

    // 路径 1：配置了独立的 play 签发请求
    if (playStage.request?.url) {
      const cacheKey = `${entry.name}::${subjectId}::${episodeId}`;
      const cached = this.playCache.get(cacheKey);
      let playJson: unknown;
      if (cached && Date.now() - cached.at < this.playCacheTtlMs) {
        playJson = cached.json;
      } else {
        const playReq = this.prepareRequest(sc, playStage.request, {
          id: episodeId,
          episodeId,
          subjectId,
          channel: channelMatch,
        });
        if (!playReq) return null;
        try {
          playJson = await this.executeJson(playReq, entry.name, sc);
        } catch (e) {
          this.logger.warn(
            `json-api play ${entry.name}: ${
              e instanceof Error ? e.message : e
            }`,
          );
          if (e instanceof JsonApiRateLimitError) throw e;
          return null;
        }
        if (playJson != null) {
          this.playCache.set(cacheKey, { at: Date.now(), json: playJson });
        }
      }

      if (playJson == null) return null;
      const url = this.extractPlayVideoUrl(playJson, playStage, channelMatch);
      if (url) {
        return { url, headers: this.buildVideoHeaders(sc) };
      }
    }

    // 路径 2：剧集列表自带 selectVideoUrl（播放时重拉条目详情获取最新签名直链）
    const subjectStage = sc.subject || {};
    if (subjectStage.request?.url && subjectStage.episodes?.selectVideoUrl) {
      const detailReq = this.prepareRequest(sc, subjectStage.request, {
        id: subjectId,
        subjectId,
      });
      if (!detailReq) return null;
      try {
        const detailJson = await this.executeJson(detailReq, entry.name, sc);
        if (detailJson == null) return null;
        const episodes = this.parseEpisodes(
          detailJson,
          subjectStage,
          subjectId,
          sc.baseUrl || '',
        );
        const target = episodes.find(
          (e) =>
            e.id === episodeId &&
            (!channelMatch || e.channel === channelMatch) &&
            e.inlineVideoUrl,
        );
        if (target?.inlineVideoUrl) {
          return {
            url: target.inlineVideoUrl,
            headers: this.buildVideoHeaders(sc),
          };
        }
      } catch (e) {
        this.logger.warn(
          `json-api replay subject ${entry.name}: ${
            e instanceof Error ? e.message : e
          }`,
        );
      }
    }

    return null;
  }

  prepareRequest(
    sc: Record<string, any>,
    reqCfg: Record<string, any>,
    variables: Record<string, string>,
  ): JsonApiHttpRequest | null {
    const rawUrl = String(reqCfg?.url || '').trim();
    if (!rawUrl) return null;

    const substitutedUrl = this.substitute(rawUrl, variables, 'url');
    const url = /^https?:\/\//i.test(substitutedUrl)
      ? substitutedUrl
      : sc.baseUrl
      ? absUrl(String(sc.baseUrl).trim(), substitutedUrl)
      : '';
    if (!url || !/^https?:\/\//i.test(url)) return null;

    const commonHeaders = parseHeaderLines(sc.headers);
    const stageHeaders = parseHeaderLines(reqCfg.headers);
    const mergedHeaders: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent':
        (typeof sc.userAgent === 'string' && sc.userAgent.trim()) ||
        DEFAULT_BROWSER_UA,
    };

    for (const [k, v] of Object.entries({
      ...commonHeaders,
      ...stageHeaders,
    })) {
      if (k.toLowerCase() === 'user-agent') continue;
      mergedHeaders[k] = this.substitute(v, variables, 'none');
    }

    const method =
      String(reqCfg.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET';
    let body: string | undefined;
    if (method === 'POST' && reqCfg.body && String(reqCfg.body).trim()) {
      body = this.substitute(String(reqCfg.body), variables, 'json');
      const hasCt = Object.keys(mergedHeaders).some(
        (k) => k.toLowerCase() === 'content-type',
      );
      if (!hasCt) mergedHeaders['Content-Type'] = 'application/json';
    }

    return { url, method, headers: mergedHeaders, body, timeout: 12000 };
  }

  private async executeJson(
    req: JsonApiHttpRequest,
    sourceKey?: string,
    sc?: Record<string, any>,
  ): Promise<unknown> {
    if (sourceKey) {
      const remain = this.getRateLimitRemainingMs(sourceKey);
      if (remain > 0) {
        throw new JsonApiRateLimitError(sourceKey, remain);
      }
    }

    const intervalMs = Math.max(
      0,
      Math.min(5000, Number(sc?.requestInterval || 0)),
    );
    const throttle = async (minGapMs: number) => {
      if (!sourceKey || minGapMs <= 0) return;
      const prev = this.lastRequestAt.get(sourceKey) || 0;
      const wait = minGapMs - (Date.now() - prev);
      if (wait > 0) {
        await new Promise((r) => setTimeout(r, wait));
      }
      this.lastRequestAt.set(sourceKey, Date.now());
    };

    await throttle(intervalMs);
    const res = await this.executeHttp(req);
    if (res.status === 429) {
      // 收到 429 立即进入站点级短冷却，不再盲目立刻重试把限流窗口打满
      const cooldown = Math.min(
        60_000,
        Math.max(this.rateLimitCooldownMs, res.retryAfterMs || 0),
      );
      if (sourceKey) {
        this.rateLimitedUntil.set(sourceKey, Date.now() + cooldown);
        this.lastRequestAt.set(sourceKey, Date.now());
      }
      throw new JsonApiRateLimitError(sourceKey || 'json-api', cooldown);
    }
    if (res.status === 404) return null;
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}`);
    }
    const text = (res.data || '').trim();
    if (!text) return null;
    return JSON.parse(text);
  }

  private parseEpisodes(
    detailJson: unknown,
    subjectStage: Record<string, any>,
    subjectId: string,
    baseUrl: string,
  ): ParsedJsonApiEpisode[] {
    const formatId = String(subjectStage.channelFormatId || 'no-channel');
    const epCfg = subjectStage.episodes || {};
    const typeMap = this.parseKeyValueLines(epCfg.typeMapping);
    const out: ParsedJsonApiEpisode[] = [];

    const readEpisodeList = (
      container: unknown,
      channel?: string,
      channelMatch?: string,
    ) => {
      const rawEps = evalJsonPath(container, epCfg.selectEpisodes || '$[*]');
      for (const raw of rawEps) {
        const id = evalJsonPathFirstString(raw, epCfg.selectId || '$.id');
        if (!id) continue;
        const sortStr = epCfg.selectSort
          ? evalJsonPathFirstString(raw, epCfg.selectSort)
          : null;
        const nameRaw = epCfg.selectName
          ? evalJsonPathFirstString(raw, epCfg.selectName)
          : null;
        const sort = this.parseSortNumber(sortStr || nameRaw || '');
        const rawType = epCfg.selectType
          ? evalJsonPathFirstString(raw, epCfg.selectType)
          : null;
        const mappedType = rawType
          ? typeMap[rawType.toLowerCase()] || rawType
          : 'MainStory';
        const isMainStory =
          !rawType || /^(mainstory|main|movie|正片)$/i.test(mappedType);

        const displayName = epCfg.nameTemplate
          ? this.substitute(
              String(epCfg.nameTemplate),
              {
                sort: sortStr || (Number.isFinite(sort) ? String(sort) : ''),
                name: nameRaw || '',
              },
              'none',
            ).trim()
          : nameRaw || (Number.isFinite(sort) ? `第${sort}集` : id);

        const playUrl = epCfg.episodeUrlTemplate
          ? this.substitute(
              String(epCfg.episodeUrlTemplate),
              { id, subjectId },
              'none',
            )
          : absUrl(baseUrl || 'https://json-api.local', `/play/${id}`);

        const inlineVideoUrl = epCfg.selectVideoUrl
          ? evalJsonPathFirstString(raw, epCfg.selectVideoUrl) || undefined
          : undefined;

        out.push({
          id,
          name: displayName || `第${sort}集`,
          sort,
          isMainStory,
          channel,
          channelMatch: channelMatch ?? channel,
          playUrl,
          inlineVideoUrl,
        });
      }
    };

    if (formatId === 'grouped') {
      const grouped = subjectStage.channelFormatGrouped || {};
      const channels = evalJsonPath(
        detailJson,
        grouped.selectChannels || '$.sources[*]',
      );
      for (const ch of channels) {
        const chName =
          evalJsonPathFirstString(ch, grouped.selectChannelName || '$.name') ||
          '默认线路';
        readEpisodeList(ch, chName, chName);
      }
    } else if (formatId === 'declared') {
      const declared = subjectStage.channelFormatDeclared || {};
      const entries = this.parseDeclaredChannels(declared.channels);
      if (entries.length) {
        for (const { label, match } of entries) {
          readEpisodeList(detailJson, label, match);
        }
      } else {
        readEpisodeList(detailJson);
      }
    } else {
      readEpisodeList(detailJson);
    }

    return out;
  }

  private filterMatchingEpisodes(
    episodes: ParsedJsonApiEpisode[],
    episodeSort: number,
  ): ParsedJsonApiEpisode[] {
    const target = Math.floor(episodeSort);
    const exact = episodes.filter(
      (e) => Number.isFinite(e.sort) && Math.floor(e.sort) === target,
    );
    const mainExact = exact.filter((e) => e.isMainStory);
    const pool = mainExact.length ? mainExact : exact;

    const byChannel = new Map<string, ParsedJsonApiEpisode>();
    for (const ep of pool) {
      const key = ep.channel || ep.id;
      if (!byChannel.has(key)) byChannel.set(key, ep);
    }
    return [...byChannel.values()];
  }

  private extractPlayVideoUrl(
    playJson: unknown,
    playStage: Record<string, any>,
    channelMatch: string,
  ): string | null {
    const selectVideoUrl = String(playStage.selectVideoUrl || '').trim();
    if (!selectVideoUrl) return null;

    const toSafeUrl = (raw: string | null): string | null => {
      if (!raw || !/^https?:\/\//i.test(raw)) return null;
      try {
        return new URL(raw).toString();
      } catch {
        return raw;
      }
    };

    const selectCandidates = String(playStage.selectCandidates || '').trim();
    if (!selectCandidates) {
      return toSafeUrl(evalJsonPathFirstString(playJson, selectVideoUrl));
    }

    const selectCandidateChannel = String(
      playStage.selectCandidateChannel || '',
    ).trim();
    const rawCandidates = evalJsonPath(playJson, selectCandidates);
    const candidates: Array<{ ch: string | null; url: string }> = [];
    for (const item of rawCandidates) {
      const url = toSafeUrl(evalJsonPathFirstString(item, selectVideoUrl));
      if (!url) continue;
      const ch = selectCandidateChannel
        ? evalJsonPathFirstString(item, selectCandidateChannel)
        : null;
      candidates.push({ ch, url });
    }
    if (!candidates.length) return null;

    if (!channelMatch || !selectCandidateChannel) {
      return candidates[0].url;
    }
    const exact = candidates.find(
      (c) => c.ch && c.ch.toLowerCase() === channelMatch.toLowerCase(),
    );
    if (exact) return exact.url;
    if (playStage.fallbackToFirstCandidate !== false) {
      return candidates[0].url;
    }
    return candidates[0].url;
  }

  /**
   * 严格隔离视频请求头：仅透传 `play.referer`、`play.videoHeaders`、`userAgent`，
   * 绝不将 `searchConfig.headers` 中的 API Key / Authorization 带给第三方视频 CDN。
   */
  private buildVideoHeaders(sc: Record<string, any>): Record<string, string> {
    const headers: Record<string, string> = {
      'User-Agent':
        (typeof sc.userAgent === 'string' && sc.userAgent.trim()) ||
        DEFAULT_BROWSER_UA,
    };
    const playReferer = sc.play?.referer;
    if (typeof playReferer === 'string' && playReferer.trim()) {
      headers.Referer = playReferer.trim();
    }
    const extraVideoHeaders = parseHeaderLines(sc.play?.videoHeaders);
    for (const [k, v] of Object.entries(extraVideoHeaders)) {
      headers[k] = v;
    }
    return headers;
  }

  private buildUniqueEpisodeUri(
    playUrl: string,
    channel: string | undefined,
    episodeId: string,
    baseUrl: string,
  ): string {
    const base = /^https?:\/\//i.test(playUrl)
      ? playUrl
      : absUrl(
          baseUrl || 'https://json-api.local',
          playUrl || `/play/${episodeId}`,
        );
    if (!channel) return base;
    const hash = `ch=${encodeURIComponent(channel)}`;
    return base.includes('#') ? `${base}&${hash}` : `${base}#${hash}`;
  }

  private substitute(
    template: string,
    vars: Record<string, string>,
    mode: 'url' | 'json' | 'none',
  ): string {
    return template.replace(/\{(\w+)\}/g, (_m, key: string) => {
      const val = vars[key] ?? '';
      if (mode === 'url') return encodeURIComponent(val);
      if (mode === 'json') return JSON.stringify(val).slice(1, -1);
      return val;
    });
  }

  private parseSortNumber(raw: string): number {
    const cleaned = (raw || '').trim();
    if (!cleaned) return NaN;
    if (/^\d+(?:\.\d+)?$/.test(cleaned)) return parseFloat(cleaned);
    const m = cleaned.match(/(?:第|EP?)?\s*(\d{1,4}(?:\.\d)?)/i);
    if (m) return parseFloat(m[1]);
    return NaN;
  }

  private parseKeyValueLines(raw: unknown): Record<string, string> {
    const map: Record<string, string> = {};
    if (typeof raw !== 'string') return map;
    for (const line of raw.split(/\r?\n/)) {
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim().toLowerCase();
      const v = line.slice(eq + 1).trim();
      if (k && v) map[k] = v;
    }
    return map;
  }

  private parseDeclaredChannels(
    raw: unknown,
  ): Array<{ label: string; match: string }> {
    const list: Array<{ label: string; match: string }> = [];
    if (typeof raw !== 'string') return list;
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf('=');
      if (eq > 0) {
        const label = trimmed.slice(0, eq).trim();
        const match = trimmed.slice(eq + 1).trim();
        if (label) list.push({ label, match: match || label });
      } else {
        list.push({ label: trimmed, match: trimmed });
      }
    }
    return list;
  }
}

async function defaultJsonApiExecutor(
  req: JsonApiHttpRequest,
): Promise<{ status: number; data: string; retryAfterMs?: number }> {
  const conf = {
    timeout: req.timeout ?? 12000,
    responseType: 'text' as const,
    headers: req.headers,
    transformResponse: [(d: any) => d],
    validateStatus: (s: number) => s >= 200 && s < 500,
  };
  const res =
    req.method === 'POST'
      ? await outboundPost<string>(req.url, req.body, conf)
      : await outboundGet<string>(req.url, conf);
  const rawRetryAfter = Number(res.headers?.['retry-after']);
  const retryAfterMs =
    Number.isFinite(rawRetryAfter) && rawRetryAfter > 0
      ? rawRetryAfter * 1000
      : undefined;
  return {
    status: res.status,
    data: typeof res.data === 'string' ? res.data : String(res.data ?? ''),
    retryAfterMs,
  };
}
