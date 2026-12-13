import { config as loadEnv } from 'dotenv';
import { existsSync } from 'fs';
import { cpus } from 'os';
import { join } from 'path';

/**
 * development / test / production 三套配置：
 *   .env.development  ← pnpm start:dev
 *   .env.test         ← NODE_ENV=test（仅存测试服务器，避免干扰本地 Jest）
 *   .env.production   ← pnpm start:prod
 */
const nodeEnv = process.env.NODE_ENV || 'development';
const cwd = process.cwd();
const envFile = join(cwd, `.env.${nodeEnv}`);
if (existsSync(envFile)) {
  loadEnv({ path: envFile, override: false });
} else if (nodeEnv !== 'test') {
  // eslint-disable-next-line no-console
  console.warn(
    `[config] missing ${envFile} — set env vars or create .env.${nodeEnv}`,
  );
}

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === '') {
    throw new Error(
      `Missing env ${name}. Create .env.${nodeEnv} and fill in values.`,
    );
  }
  return value;
}

export const appConfig = {
  nodeEnv,
  isDev: nodeEnv === 'development',
  isTest: nodeEnv === 'test',
  isProd: nodeEnv === 'production',
};

function durationToSeconds(value: string): number {
  const match = value.trim().match(/^(\d+(?:\.\d+)?)([smhd]?)$/i);
  if (!match) throw new Error(`Invalid JWT duration: ${value}`);
  const amount = Number(match[1]);
  const unit = (match[2] || 's').toLowerCase();
  return amount * ({ s: 1, m: 60, h: 3600, d: 86400 }[unit] || 1);
}

/**
 * 双 token：
 *   accessToken  —— 随请求头下发，短时效（默认 2h），不落库
 *   refreshToken —— 仅用于 /api/auth/refresh 换新，长时效（默认 30d），落库可吊销
 * JWT_REFRESH_SECRET 缺省时由主密钥派生，避免与 accessToken 混用同一密钥。
 */
export const jwtConfig = {
  secret: required('JWT_SECRET', 'dev-only-change-me'),
  refreshSecret:
    process.env.JWT_REFRESH_SECRET ||
    `${required('JWT_SECRET', 'dev-only-change-me')}:refresh`,
  accessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '2h',
  refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '30d',
  accessExpiresInSec: durationToSeconds(
    process.env.JWT_ACCESS_EXPIRES_IN || '2h',
  ),
  refreshExpiresInSec: durationToSeconds(
    process.env.JWT_REFRESH_EXPIRES_IN || '30d',
  ),
};

export const DBConifg = {
  type: 'mysql' as const,
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  username: required('DB_USERNAME', 'root'),
  password: required('DB_PASSWORD'),
  database: required('DB_DATABASE', 'anime_chat'),
};

/** MinIO：仅头像 */
export const minioConfig = {
  endPoint: process.env.MINIO_ENDPOINT || '127.0.0.1',
  port: Number(process.env.MINIO_PORT || 9000),
  useSSL: (process.env.MINIO_USE_SSL || 'false').toLowerCase() === 'true',
  accessKey: required('MINIO_ACCESS_KEY', ''),
  secretKey: required('MINIO_SECRET_KEY', ''),
  bucket: process.env.MINIO_BUCKET || 'anime-chat',
  avatarPrefix: process.env.MINIO_AVATAR_PREFIX || 'avatars',
};

/**
 * qBittorrent：BT 边下边播
 * 下载目录与 compose 卷对齐
 */
export const qbittorrentConfig = {
  baseUrl: (process.env.QB_URL || 'http://127.0.0.1:8085').replace(/\/$/, ''),
  username: process.env.QB_USERNAME || 'admin',
  password: process.env.QB_PASSWORD || 'adminadmin',
  downloadPath:
    process.env.QB_DOWNLOAD_PATH ||
    (nodeEnv === 'development'
      ? '/Users/rain/Movies/anime'
      : join(cwd, 'data', 'bt-downloads')),
  enabled: (process.env.QB_ENABLED || 'false').toLowerCase() === 'true',
};

export const playbackConfig = {
  playableProgress: Number(process.env.PLAYBACK_PLAYABLE_PROGRESS || 0.15),
  playableMinBytes: Number(
    process.env.PLAYBACK_PLAYABLE_MIN_BYTES || 30 * 1024 * 1024,
  ),
  pollIntervalMs: Number(process.env.PLAYBACK_POLL_INTERVAL_MS || 3000),
  /** 单次搜源整体时限 ms（低于前端 60s 超时） */
  searchBudgetMs: Number(process.env.PLAYBACK_SEARCH_BUDGET_MS || 25000),
  /** 单个 web 源探测超时 */
  searchSourceTimeoutMs: Number(
    process.env.PLAYBACK_SEARCH_SOURCE_TIMEOUT_MS || 8000,
  ),
  /** 并行探测的流媒体源数量上限（json-api + web-selector，按健康度与 tier 排序取前 N 个） */
  searchMaxWebSources: Number(process.env.PLAYBACK_SEARCH_MAX_WEB || 10),
};

/**
 * 播放转封装 / 转码（ffmpeg）。
 *
 * 浏览器只认 mp4/webm 这类容器与 h264/vp9/av1 这类编码；番剧磁力常见的
 * `xxx.mkv`（HEVC 10bit + ASS 字幕）无法直接播。服务端用 ffmpeg 把**已下载的部分**
 * 转成 fMP4 流，才能做到「边下边播」而不是等整集下完。
 *
 * 未安装 ffmpeg 时自动降级：会话仍可创建，但这类资源会提示换源，
 * 不影响 mp4 直链/种子。
 */
const cpuCount = Math.max(1, cpus().length || 1);

function parseOptionalInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw == null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export const transcodeConfig = {
  ffmpegPath: (process.env.FFMPEG_PATH || 'ffmpeg').trim(),
  ffprobePath: (process.env.FFPROBE_PATH || 'ffprobe').trim(),
  enabled: (process.env.PLAYBACK_TRANSCODE || 'true').toLowerCase() === 'true',
  /**
   * auto = 优先硬件编码（macOS 的 h264_videotoolbox、NVIDIA 的 h264_nvenc），
   * 都没有时回落 libx264。也可显式指定编码器名。
   */
  videoEncoder: (process.env.PLAYBACK_VIDEO_ENCODER || 'auto').trim(),
  /** libx264 预设（720p / 480p 默认 veryfast）；硬件编码忽略该值 */
  preset: (process.env.PLAYBACK_TRANSCODE_PRESET || 'veryfast').trim(),
  /**
   * 1080p 原画软转预设（仅 quality=source 且走 libx264 生效）：
   * 2 核及以下默认 superfast（空间换时间，稳住 ~2x 实时速度防后半段掉帧）；4 核+ 沿用 preset。
   */
  sourcePreset: (
    process.env.PLAYBACK_TRANSCODE_SOURCE_PRESET ||
    (cpuCount <= 2
      ? 'superfast'
      : process.env.PLAYBACK_TRANSCODE_PRESET || 'veryfast')
  ).trim(),
  /** libx264 恒定质量系数（18~30，默认 23；越大越省 CPU 与码率） */
  crf: parseOptionalInt(process.env.PLAYBACK_TRANSCODE_CRF, 23, 18, 30),
  /** 转码输出码率上限 */
  maxBitrate: (process.env.PLAYBACK_TRANSCODE_MAX_BITRATE || '6M').trim(),
  /**
   * 转码最大输出高度（像素）：
   * - 未配置（null）：2 核及以下机器走软件 libx264 时自动推荐 720p（像素量降 2.25x，防 2C2G 持续满载限频）；
   *   硬件编码或 4 核以上默认保持原分辨率；
   * - 显式设 0：强制保持原分辨率；
   * - 显式设 720 / 1080 等正数：按该高度等比限高（不放大）。
   */
  maxHeight:
    process.env.PLAYBACK_TRANSCODE_MAX_HEIGHT != null &&
    process.env.PLAYBACK_TRANSCODE_MAX_HEIGHT.trim() !== ''
      ? parseOptionalInt(process.env.PLAYBACK_TRANSCODE_MAX_HEIGHT, 0, 0, 2160)
      : null,
  /**
   * 并发 ffmpeg 上限：2 核机器默认 1（避免双进程多线程争抢 vCPU 引发负载飙升与首片延迟）；
   * 4 核及以上默认 floor(cores / 2)，上限 4。
   */
  concurrency: parseOptionalInt(
    process.env.PLAYBACK_TRANSCODE_CONCURRENCY,
    Math.min(4, Math.max(1, Math.floor(cpuCount / 2))),
    1,
    4,
  ),
  /**
   * 单次分片 HTTP 请求的最长等待时间（毫秒，默认 12000ms）：
   * 超时后立刻返回 503 + Retry-After 让前端快速退避重试（后台连续转码继续不中断），避免卡死 30s 报超时。
   */
  segmentWaitMs: parseOptionalInt(
    process.env.PLAYBACK_HLS_SEGMENT_WAIT_MS,
    12000,
    3000,
    60000,
  ),
  /** 单次批量切片兼容参数（连续单进程模式下默认一路转至片尾/已缓存边界） */
  batchSegments: parseOptionalInt(
    process.env.PLAYBACK_HLS_BATCH_SEGMENTS,
    5,
    1,
    12,
  ),
  /** 后台预转码窗口兼容参数 */
  prefetchSegments: parseOptionalInt(
    process.env.PLAYBACK_HLS_PREFETCH_SEGMENTS,
    24,
    0,
    120,
  ),
  /**
   * HLS 分片时长（秒）。
   *
   * mkv/HEVC 走「零转码 fMP4 直出（支持端）或连续单进程 H.264 转码（降级端）+ 按文件哈希共享磁盘缓存」。
   */
  segmentSeconds: Math.max(2, Number(process.env.PLAYBACK_HLS_SEGMENT || 6)),
  /** 分片缓存目录（默认系统临时目录） */
  hlsCacheDir: (process.env.PLAYBACK_HLS_CACHE_DIR || '').trim(),
  /** 缓存保留时长（小时，默认 24 小时，配合 LRU 容量上限自动淘汰） */
  hlsCacheTtlHours: Number(process.env.PLAYBACK_HLS_CACHE_TTL_HOURS || 24),
  /** 缓存磁盘上限（MB，默认 3072 MB = 3 GB；超限时按最近访问时间 LRU 淘汰整集目录） */
  hlsCacheMaxMb: parseOptionalInt(
    process.env.PLAYBACK_HLS_CACHE_MAX_MB,
    3072,
    256,
    65536,
  ),
};

/** 可选：仅运维在服务端代拉外网时配置 */
export const outboundConfig = {
  proxyUrl: (process.env.OUTBOUND_PROXY || '').trim(),
};

/**
 * 弹幕（dandanplay 开放平台）。
 * 签名仅在服务端执行（防 AppSecret 泄露）；未配置时接口返回空，不影响播放。
 */
export const danmakuConfig = {
  appId: (process.env.DANDANPLAY_APP_ID || '').trim(),
  appSecret: (process.env.DANDANPLAY_APP_SECRET || '').trim(),
  callback: (process.env.DANDANPLAY_CALLBACK || '').trim(),
  /** 单集弹幕上限：超限按时间均匀抽样 */
  maxItems: Number(process.env.DANMAKU_MAX_ITEMS || 6000),
};

/**
 * AI 网关：将前端对话请求转发至 anime-ai（8013），本服务只负责鉴权、配额、落库与 SSE 透传。
 * 会话历史权威来源为本服务 MySQL，`historyWindow` 是唯一的历史窗口裁剪点。
 */
export const aiConfig = {
  /** 总开关（支持管理端热改；关闭后 /api/ai/chat 在写 SSE 头前直接 503） */
  enabled: (process.env.AI_ENABLED || 'true').toLowerCase() !== 'false',
  serviceUrl: (process.env.AI_SERVICE_URL || 'http://127.0.0.1:8013').replace(
    /\/+$/,
    '',
  ),
  /** 必须与 anime-ai 的 `ai.internal-token` 一致，否则被拒 401 */
  internalToken: process.env.AI_INTERNAL_TOKEN || '',
  /** 每日每人对话配额（次）。<= 0 表示不限量（仅供本地调试） */
  dailyQuota: Number(process.env.AI_DAILY_QUOTA || 50),
  /** 单条用户消息长度上限，与 anime-ai 侧 DTO 保持一致 */
  maxMessageLength: Number(process.env.AI_MAX_MESSAGE_LENGTH || 2000),
  /** 每次送给模型的最近消息条数（唯一的历史裁剪点） */
  historyWindow: Number(process.env.AI_HISTORY_WINDOW || 20),
  /**
   * 建连/首字节超时；同时是 Node http 的 **socket 空闲超时**。
   *
   * 工具执行期间（Bangumi/TMDB 跨境请求）可能几十秒不产出 SSE 事件，
   * 30s 会把「工具还在跑」误判成「上游挂了」并掐断连接 —— 用户看到的就是
   * 「AI 服务连接中断」。120s 给工具留足时间，整轮总时限仍由 streamTimeoutMs 兜底。
   */
  upstreamTimeoutMs: Number(process.env.AI_UPSTREAM_TIMEOUT_MS || 120000),
  /** 单次流式总时限，需大于 anime-ai 侧模型超时（60s） */
  streamTimeoutMs: Number(process.env.AI_STREAM_TIMEOUT_MS || 180000),
};

/** 聊天图片/语音本地存储清理配置（避免 2C2G 小鸡磁盘被历史房间媒体撑满） */
export const chatMediaConfig = {
  /** 媒体文件保留天数（<=0 表示不自动清理；默认 7 天） */
  ttlDays: Number(process.env.CHAT_MEDIA_TTL_DAYS || 7),
};

/** Bangumi 聚合接口与定时刷新缓存（每日放送话数/时刻 + 按小时轮换热榜） */
export const bangumiConfig = {
  baseUrl: (
    process.env.BANGUMI_BASE_URL || 'https://bgmapi.rainmory.xyz'
  ).replace(/\/+$/, ''),
  dataUrl: (
    process.env.BANGUMI_DATA_URL ||
    'https://unpkg.com/bangumi-data@0.3/dist/data.json'
  ).trim(),
  timeoutMs: Number(process.env.BANGUMI_TIMEOUT_MS || 15000),
  calendarTtlMs:
    Number(process.env.BANGUMI_CALENDAR_TTL_MINUTES || 60) * 60 * 1000,
  hotTtlMs: Number(process.env.BANGUMI_HOT_TTL_MINUTES || 60) * 60 * 1000,
  dataTtlMs: 6 * 60 * 60 * 1000,
};
