import type { ParsedMediaSourceEntry } from '../../media-source/media-source.service';

export const DEFAULT_BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

export const DEFAULT_SOURCE_TIER = 2;

const CJK_RE = /[\u4e00-\u9fff\u3040-\u30ff]/;
const SEASON_MARKER_RE =
  /^(?:第?[一二三四五六七八九十\d]+[季期部篇话集]|最终季|完结篇|前篇|后篇|上篇|下篇|第[一二三四五六七八九十\d]+部分)$/;

export function buildSearchKeyword(
  keyword: string,
  sc: Record<string, any> = {},
): string {
  const raw = (keyword || '').trim();
  if (!raw) return '';

  const removeSpecial =
    sc.autoMatch?.searchRemoveSpecial ?? sc.searchRemoveSpecial;
  let cleaned = raw;
  if (removeSpecial !== false) {
    cleaned = cleaned.replace(/剧场版|特别篇|OVA|OAD|SP/gi, ' ');
  }

  if (CJK_RE.test(cleaned)) {
    const rawClauses = cleaned
      .split(
        /[，、。！？：；,!?·・~～—\-－_()（）【】\[\]「」『』《》〈〉\/\\|&\s]+/,
      )
      .map((s) => s.trim())
      .filter(Boolean);
    const nonSeason = rawClauses.filter((s) => !SEASON_MARKER_RE.test(s));
    const pool = nonSeason.length ? nonSeason : rawClauses;
    const cjkPool = pool.filter((s) => CJK_RE.test(s) && s.length >= 2);
    const pickFrom = cjkPool.length ? cjkPool : pool;
    let best = '';
    for (const part of pickFrom) {
      if (part.length > best.length) best = part;
    }
    return best || raw;
  }

  const noBrackets = cleaned.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').trim();
  const base = noBrackets || cleaned;
  const normalized = base
    .replace(/[^A-Za-z0-9\s.-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized || raw;
}

/**
 * 长中文分句（CJK 字符 ≥ 10）在可达站点主词 0 命中时的末尾短核降级，
 * 用于绕开「所托」vs「委托」等译名差异；太短则返回 null。
 */
export function extractShortCoreKeyword(primaryClause: string): string | null {
  const clause = (primaryClause || '').trim();
  const cjkCount = (clause.match(/[\u4e00-\u9fff\u3040-\u30ff]/g) || []).length;
  if (cjkCount < 10) return null;

  let core = clause.slice(-6);
  if (/^[的了到做在是和与给把被将为人向从]/.test(core)) {
    core = clause.slice(-5);
  }
  if (core.length < 4 || core === clause) return null;
  return core;
}

function longestCommonSubstringLength(a: string, b: string): number {
  if (!a || !b) return 0;
  let best = 0;
  let prev = new Array(b.length + 1).fill(0) as number[];
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0) as number[];
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1] + 1;
        if (cur[j] > best) best = cur[j];
      }
    }
    prev = cur;
  }
  return best;
}

/** 站点条目名与目标标题是否足够相似（去标点、大小写后比较） */
export function isSubjectNameMatch(
  subjectName: string,
  keyword: string,
): boolean {
  const norm = (value: string) =>
    (value || '').toLowerCase().replace(/[^\w\u4e00-\u9fff\u3040-\u30ff]/g, '');
  const a = norm(subjectName);
  const b = norm(keyword);
  // 名称没抓到时不拦，保持站点原有行为
  if (!a || !b) return true;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const common = longestCommonSubstringLength(a, b);
  // 至少 4 个连续字，且达到较短一方 40%，兼顾译名微差并拦截「你好世界」等短前缀撞车
  return common >= Math.max(4, Math.min(a.length, b.length) * 0.4);
}

/**
 * 编译 Animeko 订阅 JSON 中的 Java/Kotlin 正则：
 * 剥离 JS RegExp 不支持的 `(?i)` / `(?m)` / `(?s)` 内联标志，避免抛 SyntaxError。
 */
export function compileAnimekoRegex(
  pattern: string | undefined | null,
  defaultFlags = 'i',
): RegExp | null {
  if (!pattern || typeof pattern !== 'string') return null;
  let flags = defaultFlags;
  let cleaned = pattern.replace(/^\(\?([imsx]+)\)/, (_m, f: string) => {
    for (const ch of f) {
      if ('ims'.includes(ch) && !flags.includes(ch)) flags += ch;
    }
    return '';
  });
  cleaned = cleaned.replace(/\(\?i\)/g, '');
  try {
    return new RegExp(cleaned, flags);
  } catch {
    return null;
  }
}

/** 解析 Animeko 多行请求头配置（每行 `Key: Value`） */
export function parseHeaderLines(
  raw: string | undefined | null,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!raw || typeof raw !== 'string') return headers;
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (key && value) headers[key] = value;
  }
  return headers;
}

/** 计算有效阶级：channelTiers[channel] ?? source.tier ?? 2 */
export function resolveEffectiveTier(
  entry: Pick<ParsedMediaSourceEntry, 'tier' | 'channelTiers'>,
  channel?: string,
): number {
  if (
    channel &&
    entry.channelTiers &&
    typeof entry.channelTiers[channel] === 'number'
  ) {
    return entry.channelTiers[channel];
  }
  if (typeof entry.tier === 'number' && Number.isFinite(entry.tier)) {
    return entry.tier;
  }
  return DEFAULT_SOURCE_TIER;
}

export function absUrl(base: string, href: string): string {
  try {
    return new URL(href, base).toString();
  } catch {
    return href;
  }
}

export function applyLinkTemplate(
  linkTemplate: string | undefined | null,
  rawHref: string,
): string {
  if (!linkTemplate || !linkTemplate.trim()) return rawHref;
  return linkTemplate.replace(/\{value\}/g, rawHref);
}

export function guessBaseUrl(sc: Record<string, any>, pageUrl: string): string {
  if (sc.rawBaseUrl && String(sc.rawBaseUrl).trim()) {
    return String(sc.rawBaseUrl).trim();
  }
  try {
    const u = new URL(pageUrl);
    return `${u.protocol}//${u.host}`;
  } catch {
    return pageUrl;
  }
}

export function subjectBaseUrl(subjectUrl: string): string {
  try {
    const u = new URL(subjectUrl);
    // Animeko: drop last path segment
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length) parts.pop();
    u.pathname = '/' + parts.join('/');
    u.search = '';
    u.hash = '';
    return u.toString().replace(/\/?$/, '/');
  } catch {
    return subjectUrl;
  }
}

/** 规范化媒体 URL，并拦截 `https://data.m3u8` 这类 JS 模板假链接 */
export function normalizeMediaUrl(raw: string): string | null {
  if (!raw) return null;
  let u = raw
    .replace(/\\u002F/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .trim();
  u = u.replace(/["'<>\\\s].*$/, '');
  if (u.startsWith('//')) u = 'https:' + u;
  if (!/^https?:\/\//i.test(u)) return null;
  try {
    const parsed = new URL(u);
    if (
      !parsed.hostname.includes('.') ||
      /^(data|url|src|video|play|host|link|file)\.(m3u8|mp4|flv|mkv)$/i.test(
        parsed.hostname,
      )
    ) {
      return null;
    }
  } catch {
    return null;
  }
  return u;
}

/**
 * 识别常见网站反爬/广告/占位假视频（如 2k动漫 encrypt=3 兜底抓到的 6 秒百度云占位 MP4、
 * 次元方舟页面里的华为广告视频），防止误判为正片并提前中止自动选源。
 */
const PLACEHOLDER_MEDIA_PATTERNS = [
  /highlight-video\.cdn\.bcebos\.com/i,
  /\/video\/[1-9]s\//i,
  /consumer\.huawei\.com\/.*\/tvc-video/i,
  /\/(?:tvc-video|ad-video|sample-video|test-video|placeholder)\.(?:mp4|m3u8)/i,
];

export function isLikelyPlaceholderMedia(url: string): boolean {
  const u = (url || '').trim();
  if (!u) return false;
  return PLACEHOLDER_MEDIA_PATTERNS.some((re) => re.test(u));
}

export function looksLikeMedia(url: string): boolean {
  return (
    /\.(mp4|m3u8|mkv|webm|m4v|flv|ts)(\?|$)/i.test(url) ||
    /m3u8|bilivideo|akamaized|cloudflarestorage|tos-cn|sign\.bytetos|douyinvod/i.test(
      url,
    )
  );
}

/** 从 HTML 中提取 MacCMS `player_aaaa` 等平衡花括号 JSON */
export function extractBalancedJsonObject(
  html: string,
  marker: RegExp,
): string | null {
  const m = html.match(marker);
  if (!m || m.index == null) return null;
  const start = html.indexOf('{', m.index);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (esc) {
        esc = false;
        continue;
      }
      if (ch === '\\') {
        esc = true;
        continue;
      }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * 构造视频请求头（对齐 Animeko `matchWebVideo`）。
 *
 * 关键细节：站点若显式配置 `addHeadersToVideo.referer === ""`，表示禁止发送 Referer
 * （抖音/字节 CDN 等带第三方 Referer 会直接 403），仅当未配置（undefined/null）时才兜底页面 origin。
 */
export function buildVideoHeaders(
  sc: Record<string, any>,
  pageUrl: string,
): Record<string, string> {
  const headers: Record<string, string> = {};
  const add = sc?.matchVideo?.addHeadersToVideo || {};

  if (typeof add.referer === 'string') {
    const trimmed = add.referer.trim();
    if (trimmed) headers.Referer = trimmed;
    // 显式空字符串 ""：不设置 Referer，防止误带 Referer 触发 CDN 403
  } else if (pageUrl) {
    try {
      headers.Referer = new URL(pageUrl).origin + '/';
    } catch {
      /* ignore */
    }
  }

  headers['User-Agent'] =
    (typeof sc?.userAgent === 'string' && sc.userAgent.trim()) ||
    (typeof add.userAgent === 'string' && add.userAgent.trim()) ||
    DEFAULT_BROWSER_UA;

  if (sc?.matchVideo?.cookies && String(sc.matchVideo.cookies).trim()) {
    headers.Cookie = String(sc.matchVideo.cookies).trim();
  }
  return headers;
}

/**
 * 启发式验证码/WAF 分类器（对齐 Animeko `WebCaptchaDetector`）：
 * 仅在 selector 解析出 0 条结果后调用，不先于解析拦截，避免误杀正常页面。
 */
export function looksLikeCaptcha(html: string, url: string): boolean {
  const h = (html || '').slice(0, 12000).toLowerCase();
  const u = (url || '').toLowerCase();
  if (
    u.includes('__cf_chl_') ||
    u.includes('/cdn-cgi/challenge-platform/') ||
    h.includes('cf-turnstile') ||
    h.includes('challenges.cloudflare.com/turnstile') ||
    h.includes('cf-browser-verification') ||
    h.includes('id="cf-challenge"') ||
    h.includes("id='cf-challenge'") ||
    h.includes('window._cf_chl_opt')
  ) {
    return true;
  }
  if (h.includes('just a moment') || h.includes('checking your browser')) {
    return true;
  }
  if (
    h.includes('/.safeline/static/favicon.png') ||
    h.includes('id="slg-box"') ||
    h.includes('id="slg-title"')
  ) {
    return true;
  }
  const hasVerifyImg =
    h.includes('ds-verify-img') || h.includes('/verify/index.html');
  const hasVerifyInput =
    h.includes('name="verify"') ||
    h.includes("name='verify'") ||
    html.includes('请输入验证码') ||
    html.includes('請輸入驗證碼');
  if (hasVerifyImg && hasVerifyInput) {
    return true;
  }
  if (h.includes('captcha') && h.includes('verify')) {
    return true;
  }
  return false;
}

export function titleKeywordScore(title: string, keyword: string): number {
  const t = (title || '').toLowerCase();
  const parts = keyword
    .toLowerCase()
    .split(/\s+/)
    .filter((p) => p.length >= 1);
  if (!parts.length) return 0;
  let s = 0;
  for (const p of parts) {
    if (t.includes(p)) s += 10;
  }
  const compact = keyword.replace(/\s+/g, '').toLowerCase();
  if (compact && t.replace(/\s+/g, '').includes(compact)) s += 15;
  return s;
}

export function extractEpisode(title: string): number | null {
  const patterns = [
    /第\s*(\d{1,3}(?:\.\d)?)\s*[话集]/,
    /\[(\d{1,3}(?:\.\d)?)\]/,
    /\s-\s(\d{1,3}(?:\.\d)?)\s/,
    /[Ee][Pp]?(\d{1,3})/,
    /\s(\d{2,3})\s*(?:END|Fin|v\d)?[\s.\[]/i,
  ];
  for (const re of patterns) {
    const m = title.match(re);
    if (m) return parseFloat(m[1]);
  }
  return null;
}

export function matchesEpisode(title: string, ep: number): boolean {
  const n = extractEpisode(title);
  if (n == null) return false;
  return Math.floor(n) === Math.floor(ep);
}

export function episodeScore(title: string, ep: number): number {
  if (matchesEpisode(title, ep)) return 40;
  const n = extractEpisode(title);
  if (n == null) return 0;
  return -15;
}
