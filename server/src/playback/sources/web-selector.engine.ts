import { Logger } from '@nestjs/common';
import * as cheerio from 'cheerio';
import type { ParsedMediaSourceEntry } from '../../media-source/media-source.service';
import { evalJsonPathStrings } from './json-path.util';
import {
  absUrl,
  applyLinkTemplate,
  buildSearchKeyword,
  buildVideoHeaders,
  compileAnimekoRegex,
  extractBalancedJsonObject,
  extractShortCoreKeyword,
  guessBaseUrl,
  isLikelyPlaceholderMedia,
  isSubjectNameMatch,
  looksLikeCaptcha,
  looksLikeMedia,
  normalizeMediaUrl,
  resolveEffectiveTier,
  subjectBaseUrl,
  titleKeywordScore,
} from './source-helpers';
import type {
  MediaSourceSearchEngine,
  PlayCandidate,
  ResolvedMedia,
  SourceFetchTextFn,
} from './source.types';

export type SelectedSubject = { name: string; url: string };
export type SelectedEpisode = {
  name: string;
  url: string;
  channel?: string;
  exact: boolean;
};

/**
 * Animeko `SelectorMediaSource` 解析引擎（`factoryId: 'web-selector'`）。
 *
 * 完整对齐 Animeko 五步模型 + 播放期解析：
 * 1. searchSubjects（按 subjectFormatId 发送 Accept 头）
 * 2. selectSubjects（支持 `a` / `indexed` / `json-path-indexed` + `linkTemplate` + `rawBaseUrl`）
 *    - 遵循 `PageEvaluator` 原则：解析优先于验证码启发式检测
 *    - 遵循 `preferShorterName` 排序 + 前 3 条目顺序回退（跳过未开播空季）
 * 3. searchEpisodes
 * 4. selectEpisodes（支持 `index-grouped` / `no-channel` + `selectEpisodeLinksFromList`）
 * 5. resolvePlayUrl（透传完整 `searchConfig`，支持 MacCMS `player_aaaa` encrypt=0/1/2 + `playerconfig.js` + `matchVideoUrl` + `matchNestedUrl` + `iframe`）
 */
export class WebSelectorSourceEngine implements MediaSourceSearchEngine {
  readonly factoryId = 'web-selector';
  private readonly logger = new Logger(WebSelectorSourceEngine.name);

  constructor(private readonly fetchText: SourceFetchTextFn) {}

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
    if (!shortCore || shortCore === primary) {
      return [];
    }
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
    const template = String(sc.searchUrl || '');
    if (!template) return { candidates: [], reachable: false };

    const q = (queryKeyword || '').trim();
    if (!q) return { candidates: [], reachable: false };

    const searchUrl = template.replace(/\{keyword\}/g, encodeURIComponent(q));
    const isJsonSearch =
      String(sc.subjectFormatId || '') === 'json-path-indexed';

    let body: string;
    try {
      body = await this.fetchText(searchUrl, {
        sc,
        accept: isJsonSearch
          ? 'application/json, text/html;q=0.9, */*;q=0.8'
          : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      });
    } catch (e) {
      this.logger.debug(
        `web search ${entry.name}: ${e instanceof Error ? e.message : e}`,
      );
      return { candidates: [], reachable: false };
    }

    // 对齐 Animeko PageEvaluator：解析优先于启发式验证码检测，避免正常页面被误拦
    const subjects = this.selectSubjects(body, sc, searchUrl);
    if (!subjects.length) {
      if (looksLikeCaptcha(body, searchUrl)) {
        this.logger.debug(`web captcha blocked: ${entry.name}`);
        return { candidates: [], reachable: false };
      }
      this.logger.debug(`web no subjects: ${entry.name} q=${q}`);
      return { candidates: [], reachable: true };
    }

    const filterByName =
      sc.autoMatch?.filterBySubjectName ?? sc.filterBySubjectName;
    const filtered =
      filterByName === false
        ? subjects
        : subjects.filter((subject) =>
            isSubjectNameMatch(subject.name, matchKeyword),
          );
    if (!filtered.length) {
      this.logger.debug(`web subject filtered: ${entry.name} q=${q}`);
      return { candidates: [], reachable: true };
    }

    const preferShorter =
      sc.autoMatch?.preferShorterName ??
      sc.selectorSubjectFormatA?.preferShorterName ??
      sc.selectorSubjectFormatIndexed?.preferShorterName ??
      sc.selectorSubjectFormatJsonPathIndexed?.preferShorterName ??
      true;

    filtered.sort((a, b) => {
      const scoreDiff =
        titleKeywordScore(b.name, matchKeyword) -
        titleKeywordScore(a.name, matchKeyword);
      if (scoreDiff !== 0) return scoreDiff;
      return preferShorter ? a.name.length - b.name.length : 0;
    });

    // 顺序尝试前 3 个匹配条目（跳过尚未开播的空季，如第 3 季占位页）
    const trySubjects = filtered.slice(0, 3);
    const out: PlayCandidate[] = [];

    for (const subject of trySubjects) {
      let detailHtml: string;
      try {
        detailHtml = await this.fetchText(subject.url, {
          sc,
          accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        });
      } catch {
        continue;
      }

      const episodes = this.selectEpisodes(
        detailHtml,
        sc,
        subject.url,
        episodeSort,
      );
      if (!episodes.length) {
        if (looksLikeCaptcha(detailHtml, subject.url)) {
          this.logger.debug(`web detail captcha: ${entry.name} ${subject.url}`);
        }
        continue;
      }

      for (const ep of episodes) {
        const channelPart = ep.channel ? `${ep.channel} · ` : '';
        const effectiveTier = resolveEffectiveTier(entry, ep.channel);
        out.push({
          kind: 'stream',
          title: `${subject.name} · ${channelPart}${ep.name}`,
          uri: ep.url,
          sourceName: entry.name,
          subscriptionName: entry.subscriptionName,
          factoryId: this.factoryId,
          tier: effectiveTier,
          score:
            50 +
            titleKeywordScore(subject.name, matchKeyword) +
            (ep.exact ? 30 : 0) +
            Math.max(0, 20 - effectiveTier * 5),
          headers: buildVideoHeaders(sc, ep.url),
          episodeSort,
          channel: ep.channel,
          resolved: false,
        });
      }
      if (out.length) break;
    }

    return { candidates: out, reachable: true };
  }

  /** 对齐 Animeko `SelectorSubjectFormat`：a / indexed / json-path-indexed + linkTemplate */
  selectSubjects(
    rawBody: string,
    sc: Record<string, any>,
    pageUrl: string,
  ): SelectedSubject[] {
    const formatId = String(sc.subjectFormatId || 'a');
    const out: SelectedSubject[] = [];
    const base = guessBaseUrl(sc, pageUrl);

    if (formatId === 'json-path-indexed') {
      const cfg = sc.selectorSubjectFormatJsonPathIndexed || {};
      const selectLinks = String(cfg.selectLinks || "$[*]['url', 'link']");
      const selectNames = String(cfg.selectNames || "$[*]['title','name']");
      const linkTemplate = cfg.linkTemplate ? String(cfg.linkTemplate) : '';

      let json: unknown;
      try {
        json = JSON.parse((rawBody || '').trim());
      } catch {
        return [];
      }
      const links = evalJsonPathStrings(json, selectLinks);
      const names = evalJsonPathStrings(json, selectNames);
      const n = Math.min(links.length, names.length);
      for (let i = 0; i < n; i++) {
        const href = applyLinkTemplate(linkTemplate, links[i]);
        if (!href || !names[i]) continue;
        out.push({ name: names[i], url: absUrl(base || pageUrl, href) });
      }
    } else if (formatId === 'indexed') {
      const $ = cheerio.load(rawBody);
      const cfg = sc.selectorSubjectFormatIndexed || {};
      const linkTemplate = cfg.linkTemplate ? String(cfg.linkTemplate) : '';
      const names = $(cfg.selectNames || '').toArray();
      const links = $(cfg.selectLinks || '').toArray();
      const n = Math.max(names.length, links.length);
      for (let i = 0; i < n; i++) {
        const nameEl = names[i];
        const linkEl = links[i] || names[i];
        const name =
          (nameEl ? $(nameEl).text().trim() : '') ||
          $(linkEl).attr('title')?.trim() ||
          $(linkEl).text().trim() ||
          '';
        const rawHref = $(linkEl).attr('href') || '';
        if (!rawHref || !name) continue;
        const href = applyLinkTemplate(linkTemplate, rawHref);
        out.push({ name, url: absUrl(base || pageUrl, href) });
      }
    } else {
      const $ = cheerio.load(rawBody);
      const cfg = sc.selectorSubjectFormatA || {};
      const sel = cfg.selectLists || 'a';
      const linkTemplate = cfg.linkTemplate ? String(cfg.linkTemplate) : '';
      $(sel).each((_, el) => {
        const name =
          $(el).attr('title')?.trim() ||
          $(el).text().trim() ||
          $(el).find('img').attr('alt')?.trim() ||
          '';
        const rawHref = $(el).attr('href') || '';
        if (!rawHref || !name) return;
        const href = applyLinkTemplate(linkTemplate, rawHref);
        out.push({ name, url: absUrl(base || pageUrl, href) });
      });
    }

    const seen = new Set<string>();
    return out
      .filter((s) => {
        if (seen.has(s.url)) return false;
        seen.add(s.url);
        return true;
      })
      .slice(0, 25);
  }

  /** 对齐 Animeko `SelectorChannelFormat`：index-grouped + no-channel */
  selectEpisodes(
    html: string,
    sc: Record<string, any>,
    subjectUrl: string,
    episodeSort: number,
  ): SelectedEpisode[] {
    const $ = cheerio.load(html);
    const channelFormatId = String(sc.channelFormatId || 'index-grouped');
    const flat = sc.selectorChannelFormatFlattened || {};
    const noCh = sc.selectorChannelFormatNoChannel || {};
    const base = subjectBaseUrl(subjectUrl);

    const epReSrc =
      (channelFormatId === 'no-channel'
        ? noCh.matchEpisodeSortFromName
        : flat.matchEpisodeSortFromName) ||
      flat.matchEpisodeSortFromName ||
      noCh.matchEpisodeSortFromName ||
      '第\\s*(?<ep>.+)\\s*[话集]';
    const epRe =
      compileAnimekoRegex(epReSrc, 'i') || /第\s*(?<ep>.+)\s*[话集]/i;

    type Ep = {
      name: string;
      url: string;
      channel?: string;
      sort: number;
    };
    const all: Ep[] = [];

    const parseSort = (name: string): number => {
      const m = name.match(epRe);
      if (m) {
        const raw = (m.groups?.ep || m[1] || '').toString();
        const n = parseFloat(raw.replace(/[^\d.]/g, ''));
        if (Number.isFinite(n)) return n;
      }
      const m2 = name.match(/(?:EP?|第)?\s*(\d{1,3}(?:\.\d)?)/i);
      if (m2) return parseFloat(m2[1]);
      if (
        /^(正片|高清版)$/.test(name.trim()) ||
        /(2160P|1440P|4K|2K|1080P|720P)/i.test(name)
      ) {
        return 1;
      }
      return NaN;
    };

    if (channelFormatId === 'index-grouped' && flat.selectEpisodeLists) {
      const chSel = flat.selectChannelNames || '';
      const listSel = flat.selectEpisodeLists || '';
      const epSel = flat.selectEpisodesFromList || 'a';
      const matchCh = flat.matchChannelName
        ? compileAnimekoRegex(flat.matchChannelName, 'i')
        : null;

      const channelNodes = chSel ? $(chSel).toArray() : [];
      const channelNames = channelNodes.map((el) => {
        const text = $(el).text().trim();
        if (!text) return null;
        if (!matchCh) return text;
        const m = text.match(matchCh);
        if (!m) return null;
        return (m.groups?.ch || m[1] || text).toString().trim() || text;
      });
      const anyChannelMatched = channelNames.some(Boolean);

      const lists = listSel ? $(listSel).toArray() : [];
      for (let i = 0; i < lists.length; i++) {
        if (
          matchCh &&
          anyChannelMatched &&
          i < channelNames.length &&
          channelNames[i] === null
        ) {
          continue;
        }
        const channel =
          channelNames[i] != null
            ? channelNames[i]!
            : channelNames.find((c) => c) || undefined;

        const list = lists[i];
        const linksSel = flat.selectEpisodeLinksFromList;
        const linkHrefs = linksSel
          ? $(list)
              .find(linksSel)
              .toArray()
              .map((a) => $(a).attr('href') || '')
          : null;

        $(list)
          .find(epSel)
          .each((idx, el) => {
            const name =
              $(el).text().trim() || $(el).attr('title')?.trim() || '';
            if (!name) return;
            if (channelNames.includes(name)) return;
            const href =
              (linkHrefs && linkHrefs[idx]) ||
              $(el).attr('href') ||
              $(el).closest('a').attr('href') ||
              '';
            if (!href) return;
            all.push({
              name,
              url: absUrl(base, href),
              channel: channel || undefined,
              sort: parseSort(name),
            });
          });
      }
    }

    if (!all.length) {
      const epSel = noCh.selectEpisodes || '';
      const linkSel = noCh.selectEpisodeLinks || '';
      if (epSel) {
        const nameNodes = $(epSel).toArray();
        const linkNodes = linkSel ? $(linkSel).toArray() : nameNodes;
        for (let i = 0; i < Math.max(nameNodes.length, linkNodes.length); i++) {
          const n = nameNodes[i] || linkNodes[i];
          const l = linkNodes[i] || nameNodes[i];
          const name = $(n).text().trim() || $(n).attr('title')?.trim() || '';
          const href =
            $(l).attr('href') || $(l).closest('a').attr('href') || '';
          if (!name || !href) continue;
          all.push({
            name,
            url: absUrl(base, href),
            sort: parseSort(name),
          });
        }
      }
    }

    if (!all.length) {
      $('a').each((_, a) => {
        const name = $(a).text().trim();
        if (!/第\s*\d+|EP?\s*\d+|\b\d{1,3}\s*[话集]/i.test(name)) return;
        const href = $(a).attr('href') || '';
        if (!href) return;
        all.push({
          name,
          url: absUrl(base, href),
          sort: parseSort(name),
        });
      });
    }

    const target = Math.floor(episodeSort);
    const exact = all.filter(
      (e) => Number.isFinite(e.sort) && Math.floor(e.sort) === target,
    );
    const pool = exact.length ? exact : all;

    // 每条线路保留一条最匹配
    const byChannel = new Map<string, Ep>();
    for (const e of pool) {
      const key = e.channel || e.url;
      const prev = byChannel.get(key);
      if (!prev) {
        byChannel.set(key, e);
        continue;
      }
      const prevExact =
        Number.isFinite(prev.sort) && Math.floor(prev.sort) === target;
      const curExact = Number.isFinite(e.sort) && Math.floor(e.sort) === target;
      if (curExact && !prevExact) byChannel.set(key, e);
    }

    return [...byChannel.values()].map((e) => ({
      name: e.name,
      url: e.url,
      channel: e.channel,
      exact: Number.isFinite(e.sort) && Math.floor(e.sort) === target,
    }));
  }

  /**
   * 播放期：将剧集播放页解析为 m3u8 / mp4 直链。
   * 支持透传完整 `searchConfig`（matchVideo + userAgent），解码 MacCMS encrypt=0/1/2 及 playerconfig.js。
   */
  async resolvePlayUrl(
    pageOrMediaUrl: string,
    searchConfig?: Record<string, any>,
    extraHeaders?: Record<string, string>,
  ): Promise<ResolvedMedia | null> {
    const url = (pageOrMediaUrl || '').trim();
    if (!url) return null;

    const sc = this.mergeConfigWithExtraHeaders(searchConfig, extraHeaders);
    if (looksLikeMedia(url)) {
      if (isLikelyPlaceholderMedia(url)) return null;
      return {
        url,
        headers: this.mergeFinalVideoHeaders(sc, url, extraHeaders),
      };
    }

    let html: string;
    try {
      html = await this.fetchText(url, {
        sc,
        timeout: 15000,
        extraHeaders,
      });
    } catch (e) {
      this.logger.warn(
        `resolvePlayUrl fetch failed: ${e instanceof Error ? e.message : e}`,
      );
      return null;
    }

    const video = await this.resolveVideoFromHtml(html, sc, url);
    if (!video?.url) {
      if (looksLikeCaptcha(html, url)) {
        this.logger.warn(`resolvePlayUrl captcha: ${url.slice(0, 120)}`);
      } else {
        this.logger.warn(
          `resolvePlayUrl no media in page: ${url.slice(0, 120)} htmlLen=${
            html?.length || 0
          }`,
        );
      }
      return null;
    }

    const finalHeaders = this.mergeFinalVideoHeaders(sc, url, extraHeaders);
    if (
      video.extraReferer &&
      typeof sc.matchVideo?.addHeadersToVideo?.referer !== 'string'
    ) {
      finalHeaders.Referer = video.extraReferer;
    }

    return {
      url: video.url,
      headers: finalHeaders,
    };
  }

  /** 解码 MacCMS `player_aaaa.url`：encrypt=0 明文，1 URL 编码，2 Base64 + URL 编码 */
  decodePlayerAaaaUrl(obj: Record<string, any>): string | null {
    const raw = typeof obj?.url === 'string' ? obj.url.trim() : '';
    if (!raw) return null;
    const encrypt = Number(obj?.encrypt || 0);
    if (encrypt === 1) {
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
    if (encrypt === 2) {
      try {
        const decoded = Buffer.from(raw, 'base64').toString('utf8');
        try {
          return decodeURIComponent(decoded);
        } catch {
          return decoded;
        }
      } catch {
        return raw;
      }
    }
    return raw;
  }

  private async resolveVideoFromHtml(
    html: string,
    sc: Record<string, any>,
    pageUrl: string,
  ): Promise<{ url: string; extraReferer?: string } | null> {
    const mv = sc.matchVideo || {};
    const siteVideoRe = compileAnimekoRegex(mv.matchVideoUrl, 'i');
    const genericMediaRe =
      /(https?:\/\/[^\s"'<>\\]+?\.(?:mp4|m3u8|mkv|flv)(?:\?[^\s"'<>\\]*)?)/i;

    const tryMatch = (
      text: string,
      allowGenericFallback = true,
    ): string | null => {
      const decoded = text
        .replace(/\\u002F/gi, '/')
        .replace(/\\\//g, '/')
        .replace(/&amp;/g, '&');

      // 优先逐 URL 执行站点 matchVideoUrl（对齐 Animeko WebVideoMatcher）
      if (siteVideoRe) {
        const candidateUrls = [
          ...decoded.matchAll(/https?:\/\/[^\s"'<>\\`]+/g),
        ].map((m) => m[0]);
        for (const candidate of candidateUrls) {
          const m = candidate.match(siteVideoRe);
          if (!m) continue;
          const picked = normalizeMediaUrl(m.groups?.v || m[0] || '');
          if (picked && !isLikelyPlaceholderMedia(picked)) return picked;
        }
      }

      if (!allowGenericFallback) return null;

      const fallback = decoded.match(genericMediaRe);
      if (fallback) {
        const picked = normalizeMediaUrl(fallback[1] || fallback[0]);
        if (picked && !isLikelyPlaceholderMedia(picked)) return picked;
      }
      return null;
    };

    // 1) MacCMS `player_aaaa`（支持 encrypt=0/1/2 与 playerconfig.js 嵌套解析）
    const aaaaJson = extractBalancedJsonObject(html, /player_aaaa\s*=/i);
    let hasOpaquePlayerAaaa = false;
    if (aaaaJson) {
      try {
        const obj = JSON.parse(aaaaJson) as Record<string, any>;
        const encrypt = Number(obj?.encrypt || 0);
        const decodedPrimary = this.decodePlayerAaaaUrl(obj);
        // 页面存在加密/不透明的 player_aaaa（如 encrypt=3）时，正片不可能裸露在整页 HTML 里；
        // 若这里解不出，禁止后续整页通用正则乱抓页面里的广告/占位 MP4。
        hasOpaquePlayerAaaa =
          encrypt >= 3 ||
          (Boolean(decodedPrimary) && !looksLikeMedia(decodedPrimary));
        const candidates = [decodedPrimary, obj.url_next, obj.link].filter(
          (x): x is string => typeof x === 'string' && x.trim().length > 0,
        );
        for (const c of candidates) {
          const u = normalizeMediaUrl(c);
          if (
            u &&
            !isLikelyPlaceholderMedia(u) &&
            (looksLikeMedia(u) || (siteVideoRe && siteVideoRe.test(u)))
          ) {
            return { url: u };
          }
        }
        const foundInJson = tryMatch(aaaaJson, true);
        if (foundInJson) return { url: foundInJson };

        // 非直链 token：尝试查站点 `playerconfig.js` 的 `player_list[from].parse`
        if (decodedPrimary && typeof obj.from === 'string' && obj.from.trim()) {
          const viaPlayerConfig = await this.resolveViaMacCmsPlayerConfig(
            html,
            pageUrl,
            obj.from.trim(),
            decodedPrimary,
            sc,
            (t) => tryMatch(t, true),
          );
          if (viaPlayerConfig) return viaPlayerConfig;
        }
      } catch (e) {
        this.logger.debug(
          `player_aaaa parse fail: ${e instanceof Error ? e.message : e}`,
        );
      }
    }

    // 2) 直接匹配页面文本（存在未解出的加密 player_aaaa 时仅允许站点专属 matchVideoUrl，禁整页兜底）
    const direct = tryMatch(html, !hasOpaquePlayerAaaa);
    if (direct) return { url: direct };

    // 3) 常见内联播放器字段（排除占位/广告视频；不透明 player_aaaa 页面跳过整页兜底）
    if (!hasOpaquePlayerAaaa) {
      const playerPatterns = [
        /<video[^>]+src=["']([^"']+)["']/i,
        /<source[^>]+src=["']([^"']+)["']/i,
        /src\s*[:=]\s*["'](https?:[^"']+\.(?:m3u8|mp4)[^"']*)["']/i,
        /"url"\s*:\s*"((?:https?:)?\\?\/\\?\/[^"]+\.(?:m3u8|mp4)[^"]*)"/i,
      ];
      for (const re of playerPatterns) {
        const m = re.exec(html);
        if (m?.[1]) {
          const u = normalizeMediaUrl(m[1]);
          if (u && !isLikelyPlaceholderMedia(u)) return { url: u };
        }
      }
    }

    // 4) 嵌套解析页（Animeko matchNestedUrl）
    if (mv.enableNestedUrl && mv.matchNestedUrl && mv.matchNestedUrl !== '$^') {
      const nestedRe = compileAnimekoRegex(mv.matchNestedUrl, 'i');
      if (nestedRe) {
        const hrefs = [...html.matchAll(/https?:\/\/[^\s"'<>\\]+/g)].map(
          (x) => x[0],
        );
        const seenNested = new Set<string>();
        for (const h of hrefs) {
          if (seenNested.size >= 5) break;
          if (!nestedRe.test(h) || seenNested.has(h)) continue;
          seenNested.add(h);
          try {
            const nestedHtml = await this.fetchText(h, {
              sc,
              timeout: 8000,
              extraHeaders: { Referer: pageUrl },
            });
            const v = tryMatch(nestedHtml);
            if (v) {
              return { url: v, extraReferer: new URL(h).origin + '/' };
            }
          } catch {
            /* skip */
          }
        }
      }
    }

    // 5) iframe 兜底
    const $ = cheerio.load(html);
    const iframes = $('iframe')
      .toArray()
      .map((el) => $(el).attr('src'))
      .filter((s): s is string => Boolean(s));
    for (const iframe of iframes.slice(0, 3)) {
      try {
        const iframeUrl = absUrl(pageUrl, iframe);
        const iframeHtml = await this.fetchText(iframeUrl, {
          sc,
          timeout: 8000,
          extraHeaders: { Referer: pageUrl },
        });
        const v = tryMatch(iframeHtml);
        if (v) {
          return { url: v, extraReferer: new URL(iframeUrl).origin + '/' };
        }
      } catch {
        /* skip */
      }
    }

    return null;
  }

  private async resolveViaMacCmsPlayerConfig(
    html: string,
    pageUrl: string,
    from: string,
    encodedUrl: string,
    sc: Record<string, any>,
    tryMatch: (text: string) => string | null,
  ): Promise<{ url: string; extraReferer?: string } | null> {
    const scriptSrc = html.match(
      /src=["']([^"']*playerconfig\.js[^"']*)["']/i,
    )?.[1];
    if (!scriptSrc) return null;
    try {
      const pcUrl = absUrl(pageUrl, scriptSrc);
      const pcText = await this.fetchText(pcUrl, {
        sc,
        timeout: 6000,
        extraHeaders: { Referer: pageUrl },
      });
      const escapedFrom = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const parseMatch = pcText.match(
        new RegExp(
          `"${escapedFrom}"\\s*:\\s*\\{[^}]*?"parse"\\s*:\\s*"([^"]*)"`,
          'i',
        ),
      );
      const parseBase = parseMatch?.[1]?.replace(/\\\//g, '/').trim();
      if (!parseBase || !/^https?:\/\//i.test(parseBase)) return null;

      const iframeUrl = `${parseBase}${encodeURIComponent(encodedUrl)}`;
      const iframeHtml = await this.fetchText(iframeUrl, {
        sc,
        timeout: 8000,
        extraHeaders: { Referer: pageUrl },
      });
      const v = tryMatch(iframeHtml);
      if (v) {
        return { url: v, extraReferer: new URL(iframeUrl).origin + '/' };
      }
    } catch {
      /* skip */
    }
    return null;
  }

  private mergeConfigWithExtraHeaders(
    searchConfig?: Record<string, any>,
    extraHeaders?: Record<string, string>,
  ): Record<string, any> {
    const sc: Record<string, any> = searchConfig
      ? {
          ...searchConfig,
          matchVideo: searchConfig.matchVideo
            ? {
                ...searchConfig.matchVideo,
                addHeadersToVideo: searchConfig.matchVideo.addHeadersToVideo
                  ? { ...searchConfig.matchVideo.addHeadersToVideo }
                  : undefined,
              }
            : undefined,
        }
      : {};

    if (!extraHeaders || !Object.keys(extraHeaders).length) return sc;

    const hasExplicitSiteReferer =
      typeof sc.matchVideo?.addHeadersToVideo?.referer === 'string';
    const extraReferer = extraHeaders.Referer ?? extraHeaders.referer;
    const extraUa = extraHeaders['User-Agent'] ?? extraHeaders['user-agent'];
    const extraCookie = extraHeaders.Cookie ?? extraHeaders.cookie;

    sc.matchVideo = {
      ...(sc.matchVideo || {}),
      cookies: extraCookie || sc.matchVideo?.cookies || '',
      addHeadersToVideo: {
        ...(sc.matchVideo?.addHeadersToVideo || {}),
        ...(hasExplicitSiteReferer
          ? {}
          : extraReferer != null
          ? { referer: extraReferer }
          : {}),
        ...(extraUa ? { userAgent: extraUa } : {}),
      },
    };
    return sc;
  }

  private mergeFinalVideoHeaders(
    sc: Record<string, any>,
    pageUrl: string,
    extraHeaders?: Record<string, string>,
  ): Record<string, string> {
    const base = buildVideoHeaders(sc, pageUrl);
    const merged: Record<string, string> = { ...base };
    const explicitEmptyReferer =
      sc?.matchVideo?.addHeadersToVideo?.referer === '';
    if (extraHeaders) {
      for (const [k, v] of Object.entries(extraHeaders)) {
        if (v == null || !String(v).trim()) continue;
        if (explicitEmptyReferer && k.toLowerCase() === 'referer') continue;
        merged[k] = String(v);
      }
    }
    return merged;
  }
}
