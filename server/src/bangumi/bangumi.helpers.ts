export interface EpisodeSummary {
  sort: number;
  airdate?: string;
  type?: number;
}

export interface EpisodeState {
  latest_episode: number | null;
  episode_text: string | null;
  is_paused: boolean;
}

export interface HotBuckets<T extends { id: number }> {
  seasonal: T[];
  recentHigh: T[];
  classic: T[];
}

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

function toShanghaiClock(date: Date): Date {
  return new Date(date.getTime() + SHANGHAI_OFFSET_MS);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 将时刻格式化为 Asia/Shanghai（UTC+8）YYYY-MM-DD */
export function formatShanghaiDate(date: Date): string {
  const sh = toShanghaiClock(date);
  return `${sh.getUTCFullYear()}-${pad2(sh.getUTCMonth() + 1)}-${pad2(
    sh.getUTCDate(),
  )}`;
}

/** 生成 Asia/Shanghai 每小时唯一种子，供热门推荐按小时确定性轮换 */
export function getShanghaiHourSeed(date: Date): string {
  const sh = toShanghaiClock(date);
  return `${formatShanghaiDate(date)}-${pad2(sh.getUTCHours())}`;
}

/** 返回 Asia/Shanghai 当天所在自然周（周一至周日）起止日期 YYYY-MM-DD */
export function getCurrentWeekRange(now: Date): {
  todayStr: string;
  weekStartStr: string;
  weekEndStr: string;
} {
  const sh = toShanghaiClock(now);
  const day = sh.getUTCDay(); // 0=周日 .. 6=周六
  const offsetToMon = day === 0 ? -6 : 1 - day;
  const mon = new Date(
    Date.UTC(
      sh.getUTCFullYear(),
      sh.getUTCMonth(),
      sh.getUTCDate() + offsetToMon,
    ),
  );
  const sun = new Date(mon.getTime() + 6 * 86400000);
  const fmt = (d: Date) =>
    `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(
      d.getUTCDate(),
    )}`;
  return {
    todayStr: fmt(
      new Date(
        Date.UTC(sh.getUTCFullYear(), sh.getUTCMonth(), sh.getUTCDate()),
      ),
    ),
    weekStartStr: fmt(mon),
    weekEndStr: fmt(sun),
  };
}

function parseShanghaiHHMM(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let candidate = raw.trim();
  if (candidate.startsWith('R/')) {
    candidate = candidate.slice(2);
  }
  const slashIdx = candidate.indexOf('/');
  if (slashIdx > 0) {
    candidate = candidate.slice(0, slashIdx);
  }
  // 仅当包含明确时间部分时才转换时刻，避免纯日期字符串伪造出 08:00 / 00:00
  if (!candidate.includes('T')) return null;
  const parsed = new Date(candidate);
  if (Number.isNaN(parsed.getTime())) return null;
  const sh = toShanghaiClock(parsed);
  return `${pad2(sh.getUTCHours())}:${pad2(sh.getUTCMinutes())}`;
}

/**
 * 从 bangumi-data JSON 中抽取 `bgm_id -> 北京时间 HH:MM` 映射。
 * 优先取条目的 broadcast / begin，再回退到首个带精确时刻的站点字段。
 */
export function extractAirTimeMap(rawData: unknown): Map<number, string> {
  const result = new Map<number, string>();
  const items = Array.isArray(rawData)
    ? rawData
    : rawData &&
      typeof rawData === 'object' &&
      Array.isArray((rawData as { items?: unknown }).items)
    ? (rawData as { items: unknown[] }).items
    : [];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as {
      begin?: string;
      broadcast?: string;
      sites?: Array<{
        site?: string;
        id?: string;
        begin?: string;
        broadcast?: string;
      }>;
    };
    const sites = Array.isArray(rec.sites) ? rec.sites : [];
    const bgmSite = sites.find((s) => s?.site === 'bangumi' && s.id);
    const bgmId = bgmSite ? Number(bgmSite.id) : NaN;
    if (!Number.isInteger(bgmId) || bgmId <= 0) continue;

    let time = parseShanghaiHHMM(rec.broadcast) || parseShanghaiHHMM(rec.begin);
    if (!time) {
      for (const s of sites) {
        time = parseShanghaiHHMM(s?.broadcast) || parseShanghaiHHMM(s?.begin);
        if (time) break;
      }
    }
    if (time) {
      result.set(bgmId, time);
    }
  }
  return result;
}

export function formatEpisodeLabel(sort: number): string {
  if (Number.isInteger(sort) && sort >= 0 && sort < 10) {
    return `第0${sort}话`;
  }
  return `第${sort}话`;
}

/**
 * 根据正片分集列表与本周日期区间推导当前最新话数及停更状态。
 */
export function computeEpisodeState(
  episodes: EpisodeSummary[],
  now: Date,
  totalEps?: number,
): EpisodeState {
  const mainEps = episodes
    .filter(
      (ep) =>
        ep &&
        (ep.type === undefined || ep.type === 0) &&
        Number.isFinite(ep.sort),
    )
    .slice()
    .sort((a, b) => a.sort - b.sort);

  const { todayStr, weekStartStr, weekEndStr } = getCurrentWeekRange(now);

  const validDated = mainEps.filter(
    (ep): ep is EpisodeSummary & { airdate: string } =>
      typeof ep.airdate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(ep.airdate),
  );
  const normalizeDate = (s: string) => s.slice(0, 10);

  const thisWeekEps = validDated.filter((ep) => {
    const d = normalizeDate(ep.airdate);
    return d >= weekStartStr && d <= weekEndStr;
  });

  if (thisWeekEps.length > 0) {
    const latest = thisWeekEps[thisWeekEps.length - 1];
    return {
      latest_episode: latest.sort,
      episode_text: formatEpisodeLabel(latest.sort),
      is_paused: false,
    };
  }

  const airedEps = validDated.filter(
    (ep) => normalizeDate(ep.airdate) <= todayStr,
  );
  const futureEps = validDated.filter(
    (ep) => normalizeDate(ep.airdate) > weekEndStr,
  );

  if (airedEps.length > 0 && futureEps.length > 0) {
    const lastAired = airedEps[airedEps.length - 1];
    return {
      latest_episode: lastAired.sort,
      episode_text: '本周停更',
      is_paused: true,
    };
  }

  if (airedEps.length > 0) {
    const lastAired = airedEps[airedEps.length - 1];
    return {
      latest_episode: lastAired.sort,
      episode_text: formatEpisodeLabel(lastAired.sort),
      is_paused: false,
    };
  }

  if (futureEps.length > 0) {
    return {
      latest_episode: null,
      episode_text: '即将开播',
      is_paused: false,
    };
  }

  return {
    latest_episode: null,
    episode_text: totalEps && totalEps > 0 ? `全${totalEps}话` : null,
    is_paused: false,
  };
}

function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function deterministicShuffle<T>(arr: T[], rand: () => number): T[] {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * 按当前小时种子对「当季热门 + 近三年高分 + 经典高热」混合池进行确定性抽样与去重。
 */
export function buildHourlyHotList<T extends { id: number }>(
  buckets: HotBuckets<T>,
  limit: number,
  hourSeed: string,
): T[] {
  if (limit <= 0) return [];
  const rand = mulberry32(hashSeed(hourSeed));

  const sPool = deterministicShuffle(buckets.seasonal, rand);
  const rPool = deterministicShuffle(buckets.recentHigh, rand);
  const cPool = deterministicShuffle(buckets.classic, rand);

  const seasonalQuota = Math.round(limit * 0.45);
  const recentQuota = Math.round(limit * 0.35);
  const classicQuota = Math.max(0, limit - seasonalQuota - recentQuota);

  const seen = new Set<number>();
  const picked: T[] = [];

  const take = (pool: T[], count: number) => {
    let taken = 0;
    for (const item of pool) {
      if (taken >= count || picked.length >= limit) break;
      if (!item || typeof item.id !== 'number' || seen.has(item.id)) continue;
      seen.add(item.id);
      picked.push(item);
      taken += 1;
    }
  };

  take(sPool, seasonalQuota);
  take(rPool, recentQuota);
  take(cPool, classicQuota);

  // 配额某桶不足时，从其余桶按交错顺序补满 limit
  if (picked.length < limit) {
    const leftovers = [...sPool, ...rPool, ...cPool];
    take(leftovers, limit - picked.length);
  }

  return picked;
}

export interface BangumiEpisodeItem {
  id: number;
  type: number;
  name: string;
  name_cn: string;
  sort: number;
  ep: number;
  airdate: string;
  duration: string;
  desc: string;
  subject_id: number;
}

/**
 * 识别 Bangumi 旧版接口（如 /subject/:id/ep）在 HTTP 200 下返回的错误体。
 */
export function isLegacyBangumiError(
  raw: unknown,
): { code: number; message: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as { code?: unknown; error?: unknown };
  if (typeof rec.code === 'number' && rec.code >= 400) {
    return {
      code: rec.code,
      message: typeof rec.error === 'string' ? rec.error : 'Bangumi 请求失败',
    };
  }
  return null;
}

/**
 * 统一归一化三种 Bangumi 剧集接口返回结构：
 * - /subject/:id/ep -> { eps: [...] }
 * - /p1/subjects/:id/episodes -> { data: [{ nameCN, subjectID, ... }] }
 * - /v0/episodes -> { data: [{ name_cn, subject_id, ... }] }
 */
export function normalizeBangumiEpisodes(
  raw: unknown,
  subjectId: number,
): BangumiEpisodeItem[] {
  if (!raw || typeof raw !== 'object') return [];
  const rec = raw as { eps?: unknown; data?: unknown };
  const list = Array.isArray(rec.eps)
    ? rec.eps
    : Array.isArray(rec.data)
    ? rec.data
    : [];

  const result: BangumiEpisodeItem[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const ep = item as Record<string, unknown>;
    const id = Number(ep.id);
    if (!Number.isFinite(id)) continue;
    const sort = Number(ep.sort);
    const normalizedSort = Number.isFinite(sort) ? sort : 0;
    const epNum = Number(ep.ep);
    const normalizedEp = Number.isFinite(epNum) ? epNum : normalizedSort;
    const epType = Number(ep.type);
    const rawSubjectId = Number(ep.subject_id ?? ep.subjectID ?? subjectId);

    result.push({
      id,
      type: Number.isFinite(epType) ? epType : 0,
      name: typeof ep.name === 'string' ? ep.name : '',
      name_cn:
        typeof ep.name_cn === 'string'
          ? ep.name_cn
          : typeof ep.nameCN === 'string'
          ? ep.nameCN
          : '',
      sort: normalizedSort,
      ep: normalizedEp,
      airdate: typeof ep.airdate === 'string' ? ep.airdate : '',
      duration: typeof ep.duration === 'string' ? ep.duration : '',
      desc: typeof ep.desc === 'string' ? ep.desc : '',
      subject_id: Number.isFinite(rawSubjectId) ? rawSubjectId : subjectId,
    });
  }
  return result;
}

export function paginateEpisodes(
  episodes: BangumiEpisodeItem[],
  opts: { type?: number; limit?: number; offset?: number } = {},
): {
  total: number;
  limit: number;
  offset: number;
  data: BangumiEpisodeItem[];
} {
  const filtered =
    typeof opts.type === 'number'
      ? episodes.filter((ep) => ep.type === opts.type)
      : episodes;
  const total = filtered.length;
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? 100)), 200);
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  return {
    total,
    limit,
    offset,
    data: filtered.slice(offset, offset + limit),
  };
}
