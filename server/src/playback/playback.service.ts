import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createReadStream, existsSync, readFileSync, statSync } from 'fs';
import { basename, isAbsolute, join, resolve } from 'path';
import { Readable } from 'stream';
import { Repository } from 'typeorm';
import {
  playbackConfig,
  qbittorrentConfig,
  transcodeConfig,
} from '../core/config/config';
import { outboundGet } from '../core/http/outbound';
import { Group } from '../group/entities/group.entity';
import { GroupUserMap } from '../group/entities/group_user_map.entity';
import { CreatePlaybackDto } from './dto/create-playback.dto';
import { AutoPlaybackDto } from './dto/auto-playback.dto';
import { ProbeStreamDto } from './dto/probe-stream.dto';
import { StreamPlaybackDto } from './dto/stream-playback.dto';
import {
  PlaybackSession,
  PlaybackStatus,
} from './entities/playback-session.entity';
import {
  MediaTranscodeService,
  ProbedMedia,
  TranscodeQuality,
} from './media-transcode.service';
import { QbittorrentService } from './qbittorrent.service';
import { PlayCandidate, SourceSearchService } from './source-search.service';
import { isLikelyPlaceholderMedia, JsonApiRateLimitError } from './sources';

export type ProbeStreamResult = {
  ok: boolean;
  rateLimited?: boolean;
  retryAfterMs?: number;
  reason?: string;
  playMode?: 'stream' | 'hls';
  durationSec?: number;
  sizeBytes?: number;
};

/** 探针判定正片 MP4 的最小合理体积（5 MB）：过滤 665 KB 的 6 秒假片/广告片 */
const MIN_PROBE_MP4_BYTES = 5 * 1024 * 1024;
/** 探针判定正片 HLS 的最小合理总时长（60s）或分片数（>= 3） */
const MIN_PROBE_HLS_DURATION_SEC = 60;
const MIN_PROBE_HLS_SEGMENTS = 3;

type SegmentWaiter = {
  resolve: (path: string) => void;
  reject: (err: Error) => void;
};

/** Jellyfin 式连续单进程转码作业（按媒体哈希 + 清晰度隔离，一路连续写入缓存直至片尾或已缓存边界） */
type ContinuousJob = {
  segDir: string;
  cacheKey: string;
  quality: TranscodeQuality;
  startIndex: number;
  endIndex: number;
  lastEmittedIndex: number;
  controller: AbortController;
  startedAt: number;
  lastDemandAt: number;
  waiters: Map<number, SegmentWaiter[]>;
  done: boolean;
  error?: Error;
};

@Injectable()
export class PlaybackService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PlaybackService.name);
  private timer: NodeJS.Timeout | null = null;
  /** sessionId → 流媒体源请求头 */
  private streamHeaders = new Map<string, Record<string, string>>();
  /** 无 `.m3u8` 后缀但经首字节探测确认为 HLS 播放列表的会话集合 */
  private hlsSessionIds = new Set<string>();
  /** 本地文件探测结果缓存（path → 编码信息），避免每次 Range 请求都跑 ffprobe */
  private probeCache = new Map<string, ProbedMedia | null>();
  /** 探测失败后的冷却时间（避免对半截文件反复跑 ffprobe） */
  private probeRetryAt = new Map<string, number>();
  /** MP4 moov 原子位置缓存（head / tail），避免轮询重复读盘 */
  private mp4MoovCache = new Map<string, 'head' | 'tail'>();
  private hlsCleanupTimer: NodeJS.Timeout | null = null;
  /** 单分片兜底 / 字幕提取任务去重 */
  private segmentTasks = new Map<string, Promise<string>>();
  /** 整集 fMP4 零转码封装去重（remuxDir → Promise） */
  private remuxTasks = new Map<string, Promise<void>>();
  /** 运行中的 Jellyfin 式连续单进程 H.264 转码作业（segDir → job） */
  private activeJobs = new Map<string, ContinuousJob>();
  /** 字幕/兜底单分片并发闸门 */
  private activeTranscodes = 0;
  private urgentQueue: Array<() => void> = [];
  /** 上次触发 LRU 缓存巡检的时间（节流，避免频繁扫描磁盘） */
  private lastCacheCleanupAt = 0;
  /** 非 ready 会话在高频轮询/分片请求下的 refresh 节流与并发去重 */
  private lastRefreshAt = new Map<string, number>();
  private inflightRefresh = new Map<string, Promise<PlaybackSession>>();

  constructor(
    @InjectRepository(PlaybackSession)
    private readonly sessionRepo: Repository<PlaybackSession>,
    @InjectRepository(Group)
    private readonly groupRepo: Repository<Group>,
    @InjectRepository(GroupUserMap)
    private readonly groupUserMapRepo: Repository<GroupUserMap>,
    private readonly qb: QbittorrentService,
    private readonly sourceSearch: SourceSearchService,
    private readonly transcoder: MediaTranscodeService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      this.pollActiveSessions().catch((e) =>
        this.logger.warn(`poll: ${e instanceof Error ? e.message : e}`),
      );
    }, playbackConfig.pollIntervalMs);

    // HLS 分片缓存按 TTL + LRU 容量上限清理，防止长时间运行撑满磁盘
    this.hlsCleanupTimer = setInterval(
      () => this.transcoder.cleanupSegmentCache(),
      30 * 60 * 1000,
    );
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.hlsCleanupTimer) clearInterval(this.hlsCleanupTimer);
    for (const job of Array.from(this.activeJobs.values())) {
      this.abortContinuousJob(job, '服务关闭，转码已中止');
    }
    this.activeJobs.clear();
  }

  async qbHealth() {
    if (!this.qb.isEnabled()) {
      return { ok: false, message: 'QB_ENABLED=false（BT 播放不可用）' };
    }
    return this.qb.healthCheck();
  }

  /** 从用户数据源搜索 BT + 流媒体候选 */
  async searchSources(
    userId: string,
    keyword: string,
    episodeSort: number,
    alt?: string,
  ): Promise<PlayCandidate[]> {
    return this.sourceSearch.search({
      userId,
      keyword,
      episodeSort,
      altKeywords: alt ? [alt] : [],
    });
  }

  /** 单站点搜索（抽屉） */
  async searchOneSource(
    _userId: string,
    body: {
      factoryId: string;
      name: string;
      searchConfig: Record<string, any>;
      keyword: string;
      episodeSort: number;
      altKeyword?: string;
      subscriptionName?: string;
      tier?: number;
      channelTiers?: Record<string, number>;
    },
  ): Promise<PlayCandidate[]> {
    return this.sourceSearch.searchOne(body);
  }

  /**
   * 兼容旧 auto：服务端代搜（可能受机房网络限制）。
   * 推荐前端在浏览器搜源后调用 sessions/stream 或 sessions。
   */
  async createFromEpisode(userId: string, dto: AutoPlaybackDto) {
    const { stream, bt } = await this.sourceSearch.pickBest({
      userId,
      keyword: dto.keyword,
      episodeSort: dto.episodeSort,
      altKeywords: dto.altKeyword ? [dto.altKeyword] : [],
    });

    if (stream && /^https?:\/\//i.test(stream.uri)) {
      return this.createFromStream(userId, {
        streamUrl: stream.uri,
        title: stream.title,
        headers: stream.headers,
        bangumiId: dto.bangumiId,
        episodeSort: dto.episodeSort,
        factoryId: stream.factoryId,
        sourceName: stream.sourceName,
        apiParams: stream.apiParams,
      });
    }

    if (bt) {
      return this.create(userId, {
        uri: bt.uri,
        bangumiId: dto.bangumiId,
        episodeSort: dto.episodeSort,
        fileIndex: dto.fileIndex,
      });
    }

    throw new BadRequestException(
      `服务端未找到资源。请使用前端浏览器搜源（走用户网络），或手动粘贴 magnet / 直链`,
    );
  }

  /**
   * 流媒体候选轻量探针（不写库、不广播房间、不拉正片）：
   * 1. 解析播放页/签发直链（命中后写入 60s 短缓存，后续 createFromStream 直接复用）
   * 2. HLS：拉取 m3u8 校验 #EXTM3U、总时长/分片数，并对首片发 2 字节 Range 确认可达
   * 3. MP4/直链：发 1KB Range 校验状态、Content-Type 与总大小（拦截假占位短片与报错页）
   */
  async probeStreamCandidate(
    userId: string,
    dto: ProbeStreamDto,
  ): Promise<ProbeStreamResult> {
    let url = (dto.streamUrl || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, reason: 'streamUrl 无效' };
    }

    let headers: Record<string, string> = { ...(dto.headers || {}) };
    const needsResolve =
      dto.factoryId === 'json-api' ||
      Boolean(dto.apiParams && Object.keys(dto.apiParams).length) ||
      !this.looksLikeMedia(url);

    if (needsResolve) {
      try {
        const resolved = await this.sourceSearch.resolvePlayCandidate(userId, {
          streamUrl: url,
          factoryId: dto.factoryId,
          sourceName: dto.sourceName,
          apiParams: dto.apiParams,
          headers,
        });
        if (!resolved?.url) {
          return { ok: false, reason: '无法从播放页解析出有效视频地址' };
        }
        url = resolved.url;
        headers = resolved.headers ? { ...resolved.headers } : headers;
      } catch (e) {
        if (e instanceof JsonApiRateLimitError) {
          return {
            ok: false,
            rateLimited: true,
            retryAfterMs: e.retryAfterMs,
            reason: '源站限流 (429)',
          };
        }
        return { ok: false, reason: '解析播放地址失败' };
      }
    }

    if (isLikelyPlaceholderMedia(url)) {
      this.sourceSearch.invalidateResolvedCandidate(userId, dto);
      this.sourceSearch.recordPlaybackFailure(dto.factoryId, dto.sourceName);
      return { ok: false, reason: '疑似占位/广告视频' };
    }

    let isHls = this.looksLikeHlsPlaylist(url);
    if (!isHls && !/\.(mp4|mkv|webm|flv|m4v)(\?|$)/i.test(url)) {
      isHls = await this.probeIsHlsUrl(url, headers);
    }

    const result = isHls
      ? await this.probeHlsMedia(url, headers)
      : await this.probeDirectMedia(url, headers);

    if (result.ok) {
      this.sourceSearch.recordPlaybackSuccess(dto.factoryId, dto.sourceName);
    } else {
      this.sourceSearch.invalidateResolvedCandidate(userId, dto);
      this.sourceSearch.recordPlaybackFailure(dto.factoryId, dto.sourceName);
    }
    return result;
  }

  private buildProbeHeaders(
    extra: Record<string, string>,
    rangeHeader?: string,
  ): Record<string, string> {
    const headers: Record<string, string> = {
      'User-Agent':
        extra['User-Agent'] ||
        extra['userAgent'] ||
        extra['user-agent'] ||
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      'Sec-Fetch-Dest': 'video',
      'Sec-Fetch-Mode': 'no-cors',
      'Sec-Fetch-Site': 'cross-site',
    };
    for (const [rawKey, rawVal] of Object.entries(extra)) {
      const val = rawVal == null ? '' : String(rawVal).trim();
      if (!val) continue;
      const lower = rawKey.toLowerCase();
      if (lower === 'user-agent' || lower === 'useragent') {
        headers['User-Agent'] = val;
      } else if (lower === 'referer') {
        headers.Referer = val;
      } else {
        headers[rawKey] = val;
      }
    }
    if (rangeHeader) headers.Range = rangeHeader;
    return headers;
  }

  private async probeHlsMedia(
    playlistUrl: string,
    extraHeaders: Record<string, string>,
    depth = 0,
  ): Promise<ProbeStreamResult> {
    try {
      const res = await outboundGet<string>(playlistUrl, {
        responseType: 'text',
        headers: this.buildProbeHeaders(extraHeaders),
        timeout: 6000,
        maxRedirects: 5,
        validateStatus: (s) => s >= 200 && s < 400,
        transformResponse: [(d) => d],
      });
      const text =
        typeof res.data === 'string' ? res.data : String(res.data ?? '');
      if (!text.includes('#EXTM3U')) {
        return { ok: false, reason: '非有效 HLS 播放列表' };
      }

      const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      // Master playlist：下钻到首个变体子列表继续验证
      if (text.includes('#EXT-X-STREAM-INF') && depth < 1) {
        let pickNext = false;
        for (const line of lines) {
          if (line.startsWith('#EXT-X-STREAM-INF')) {
            pickNext = true;
            continue;
          }
          if (pickNext && !line.startsWith('#')) {
            const variantUrl = new URL(line, playlistUrl).toString();
            return this.probeHlsMedia(variantUrl, extraHeaders, depth + 1);
          }
        }
        return { ok: false, reason: 'HLS 主列表缺少子流' };
      }

      let totalDurationSec = 0;
      const segments: string[] = [];
      for (const line of lines) {
        if (line.startsWith('#EXTINF:')) {
          const sec = parseFloat(line.slice(8).split(',')[0]);
          if (Number.isFinite(sec) && sec > 0) totalDurationSec += sec;
          continue;
        }
        if (line.startsWith('#')) continue;
        segments.push(line);
      }

      if (
        segments.length === 0 ||
        (segments.length < MIN_PROBE_HLS_SEGMENTS &&
          totalDurationSec < MIN_PROBE_HLS_DURATION_SEC)
      ) {
        return {
          ok: false,
          reason: 'HLS 片段过少或时长过短',
          durationSec: Math.round(totalDurationSec),
        };
      }

      // 校验首片实际可拉取（仅读响应头立即关闭流，避免源站忽略 Range 时拉完整片）
      const firstSegUrl = new URL(segments[0], playlistUrl).toString();
      const segRes = await outboundGet<NodeJS.ReadableStream>(firstSegUrl, {
        responseType: 'stream',
        headers: this.buildProbeHeaders(extraHeaders, 'bytes=0-1'),
        timeout: 5000,
        maxRedirects: 5,
        validateStatus: (s) => s >= 200 && s < 400,
      });
      (segRes.data as any)?.on?.('error', () => undefined);
      (segRes.data as any)?.destroy?.();
      const segCt = String(segRes.headers['content-type'] || '').toLowerCase();
      if (segCt.includes('text/html') || segCt.includes('application/json')) {
        return { ok: false, reason: 'HLS 首片返回非视频内容' };
      }

      return {
        ok: true,
        playMode: 'hls',
        durationSec:
          totalDurationSec > 0 ? Math.round(totalDurationSec) : undefined,
      };
    } catch (e) {
      const status = (e as any)?.response?.status;
      if (status === 429) {
        return { ok: false, rateLimited: true, reason: 'HLS 源站限流 (429)' };
      }
      return { ok: false, reason: 'HLS 播放列表或首片不可达' };
    }
  }

  private async probeDirectMedia(
    mediaUrl: string,
    extraHeaders: Record<string, string>,
  ): Promise<ProbeStreamResult> {
    try {
      const res = await outboundGet<NodeJS.ReadableStream>(mediaUrl, {
        responseType: 'stream',
        headers: this.buildProbeHeaders(extraHeaders, 'bytes=0-1023'),
        timeout: 6000,
        maxRedirects: 5,
        validateStatus: (s) => s >= 200 && s < 400,
      });
      // 拿到状态码与响应头后立即关闭流，防止源站忽略 Range 返回 200 整文件把内存打爆
      (res.data as any)?.on?.('error', () => undefined);
      (res.data as any)?.destroy?.();
      const ct = String(res.headers['content-type'] || '').toLowerCase();
      if (
        ct.includes('text/html') ||
        ct.includes('text/plain') ||
        ct.includes('application/json') ||
        ct.includes('application/xml')
      ) {
        return { ok: false, reason: '直链返回非视频内容' };
      }

      const contentRange = String(res.headers['content-range'] || '');
      let totalSize = 0;
      const rangeMatch = /bytes\s+\d+-\d+\/(\d+)/i.exec(contentRange);
      if (rangeMatch) {
        totalSize = parseInt(rangeMatch[1], 10);
      } else if (res.status === 200) {
        totalSize = parseInt(String(res.headers['content-length'] || '0'), 10);
      }

      if (totalSize > 0 && totalSize < MIN_PROBE_MP4_BYTES) {
        return {
          ok: false,
          reason: '视频体积过小，疑似占位/广告片段',
          sizeBytes: totalSize,
        };
      }

      return {
        ok: true,
        playMode: 'stream',
        sizeBytes: totalSize > 0 ? totalSize : undefined,
      };
    } catch (e) {
      const status = (e as any)?.response?.status;
      if (status === 429) {
        return { ok: false, rateLimited: true, reason: '视频源站限流 (429)' };
      }
      return { ok: false, reason: '直链不可达或被拒绝' };
    }
  }

  /**
   * 流媒体会话：
   * - 若 streamUrl 已是 m3u8/mp4 → 直接代理
   * - 若是剧集播放页（Animeko 搜源产出）→ 再 resolve 真实视频地址
   */
  async createFromStream(userId: string, dto: StreamPlaybackDto) {
    await this.assertRoomHost(dto.groupId, userId);
    let url = (dto.streamUrl || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      throw new BadRequestException('streamUrl 须为 http(s) 地址');
    }

    let headers = { ...(dto.headers || {}) };

    // 播放页 / json-api → 真实媒体（对齐 Animeko ApiVideoMediaResolver + WebVideoMatcher）
    // 由服务端按 factoryId + sourceName 查回完整 searchConfig，透传 matchVideo / play 阶段配置
    const needsResolve =
      dto.factoryId === 'json-api' ||
      Boolean(dto.apiParams && Object.keys(dto.apiParams).length) ||
      !this.looksLikeMedia(url);

    if (needsResolve) {
      this.logger.log(
        `resolve play source [${dto.factoryId || 'web'}:${
          dto.sourceName || 'manual'
        }]: ${url.slice(0, 120)}`,
      );
      let resolved: { url: string; headers?: Record<string, string> } | null;
      try {
        resolved = await this.sourceSearch.resolvePlayCandidate(userId, {
          streamUrl: url,
          factoryId: dto.factoryId,
          sourceName: dto.sourceName,
          apiParams: dto.apiParams,
          headers,
        });
      } catch (e) {
        if (e instanceof JsonApiRateLimitError) {
          throw new BadRequestException(
            '源站请求过于频繁，请稍后重试或切换其他线路',
          );
        }
        throw e;
      }
      if (resolved?.url && this.looksLikeMedia(resolved.url)) {
        url = resolved.url;
        // 以解析阶段产出的请求头为准（严格遵循显式空 Referer 与 json-api 头隔离）
        headers = resolved.headers ? { ...resolved.headers } : headers;
        this.logger.log(`resolved media: ${url.slice(0, 160)}`);
      } else if (resolved?.url) {
        // 解析出 URL 但扩展名不标准，仍尝试当媒体用
        url = resolved.url;
        headers = resolved.headers ? { ...resolved.headers } : headers;
        this.logger.log(`resolved nonstandard media: ${url.slice(0, 160)}`);
      } else {
        // 禁止把 HTML 播放页当视频流代理（会「创建成功但播不了」）
        throw new BadRequestException(
          '无法从播放页解析出视频地址，请换线路或数据源',
        );
      }
    }

    if (isLikelyPlaceholderMedia(url)) {
      this.sourceSearch.invalidateResolvedCandidate(userId, dto);
      this.sourceSearch.recordPlaybackFailure(dto.factoryId, dto.sourceName);
      throw new BadRequestException(
        '解析到疑似占位/广告视频，请换线路或数据源',
      );
    }

    let isHls = this.looksLikeHlsPlaylist(url);
    if (!isHls && !/\.(mp4|mkv|webm|flv|m4v)(\?|$)/i.test(url)) {
      isHls = await this.probeIsHlsUrl(url, headers);
    }

    const session = this.sessionRepo.create({
      user_id: userId,
      group_id: dto.groupId || '',
      bangumi_id: dto.bangumiId ?? null,
      episode_sort: dto.episodeSort ?? null,
      source_uri: url,
      status: 'ready',
      file_index: 0,
      file_name: dto.title || basename(url.split('?')[0]) || 'stream',
      local_path: '',
      size_bytes: '0',
      downloaded_bytes: '0',
      progress: 1,
      info_hash: '',
      minio_object: '',
    });
    await this.sessionRepo.save(session);

    if (Object.keys(headers).length) {
      this.streamHeaders.set(session.id, headers);
    }
    if (isHls) {
      this.hlsSessionIds.add(session.id);
    }
    // m3u8 → hls（前端加 type=m3u8）；mp4 等仍为 stream progressive
    const mode = isHls ? 'hls' : 'stream';
    return this.toView(session, mode);
  }

  /**
   * 创建 BT 播放会话。
   *
   * **不再等 metadata**：先落库（fetching）立刻返回，前端拿到 id 就能挂播放器/轮询；
   * 选文件、开顺序下载、等元数据都在后台 `prepareTorrent` 里做。
   *
   * 以前这里要同步等到文件列表（最长 30s），失败就 400，表现就是「还没下载就说不能播」。
   */
  async create(userId: string, dto: CreatePlaybackDto) {
    await this.assertRoomHost(dto.groupId, userId);
    const uri = (dto.uri || '').trim();
    if (!uri.startsWith('magnet:') && !/^https?:\/\//i.test(uri)) {
      throw new BadRequestException('uri 须为 magnet: 或 http(s) 种子/直链');
    }

    // 直链视频 → 流媒体通道
    if (
      /^https?:\/\//i.test(uri) &&
      this.looksLikeMedia(uri) &&
      !/\.torrent(\?|$)/i.test(uri)
    ) {
      return this.createFromStream(userId, {
        streamUrl: uri,
        bangumiId: dto.bangumiId,
        episodeSort: dto.episodeSort,
      });
    }

    this.qb.assertEnabled();

    const session = this.sessionRepo.create({
      user_id: userId,
      group_id: dto.groupId || '',
      bangumi_id: dto.bangumiId ?? null,
      episode_sort: dto.episodeSort ?? null,
      source_uri: uri,
      status: 'fetching',
      file_index: dto.fileIndex ?? -1,
    });
    await this.sessionRepo.save(session);

    void this.prepareTorrent(session, dto);

    return this.toView(session, 'progressive');
  }

  /** 后台补齐种子 metadata：选文件、置顺序下载、算本地路径 */
  private async prepareTorrent(
    session: PlaybackSession,
    dto: CreatePlaybackDto,
  ): Promise<void> {
    try {
      const hash = await this.qb.addMagnetOrUrl(session.source_uri);
      session.info_hash = hash;
      session.status = 'downloading';
      await this.sessionRepo.save(session);

      const files = await this.waitForFiles(hash, 20000);
      if (!files.length) {
        // 还没拿到 metadata 不是「不能播」，只是慢：保持 fetching，后续轮询会自动补齐
        session.status = 'fetching';
        session.error_message = '种子信息获取中（磁力可能需要 1-2 分钟）';
        await this.sessionRepo.save(session);
        return;
      }

      await this.applyTorrentFiles(session, files, dto.fileIndex);
    } catch (e) {
      const msg = e instanceof Error ? e.message : '创建播放会话失败';
      // 「添加种子超时 / metadata 未就绪」都属于暂时状态，别标 failed
      const transient = /metadata|超时|timeout|timed out/i.test(msg);
      session.status = transient ? 'fetching' : 'failed';
      session.error_message = msg;
      await this.sessionRepo.save(session).catch(() => undefined);
      this.logger.warn(`prepareTorrent ${session.id}: ${msg}`);
    }
  }

  /** 从 qB 文件列表里选定视频文件并发起顺序下载 */
  private async applyTorrentFiles(
    session: PlaybackSession,
    files: Array<{ index: number; name: string; size: number }>,
    fileIndex?: number,
  ): Promise<void> {
    const file =
      fileIndex != null
        ? files.find((f) => f.index === fileIndex)
        : this.qb.pickBestVideoFile(files as never);
    if (!file) {
      session.status = 'failed';
      session.error_message = '未找到可播放的视频文件';
      await this.sessionRepo.save(session);
      return;
    }

    // 只下这一个文件 + 顺序下载：整包（字幕/截图/其它集）会抢带宽，也拖慢边下边播
    await this.qb.setOnlyFile(session.info_hash, file.index);
    await this.qb.setSequential(session.info_hash, true);

    session.file_index = file.index;
    session.file_name = file.name;
    session.size_bytes = String(file.size);
    session.local_path = this.resolveLocalPath(file.name);
    session.status = 'downloading';
    session.error_message = '';
    await this.sessionRepo.save(session);
  }

  /** 等 qB 拿到文件列表（metadata）。下载中拿不到列表时给出明确失败原因 */
  private async waitForFiles(hash: string, timeoutMs: number) {
    const deadline = Date.now() + timeoutMs;
    let files = await this.qb.getFiles(hash);
    while (!files.length && Date.now() < deadline) {
      await this.sleep(1000);
      files = await this.qb.getFiles(hash);
    }
    return files;
  }

  async getSession(id: string, userId: string) {
    const session = await this.findOwned(id, userId);
    await this.refreshThrottled(session);
    let mode: 'progressive' | 'stream' | 'hls' = 'progressive';
    if (this.isStreamSession(session)) {
      mode =
        this.hlsSessionIds.has(session.id) ||
        this.looksLikeHlsPlaylist(session.source_uri)
          ? 'hls'
          : 'stream';
    } else if (session.local_path) {
      // 探测结果走内存缓存（首探一次 ffprobe），便于返回准确的原画分辨率与可选清晰度列表
      await this.probeLocal(session).catch(() => null);
    }
    return this.toView(session, mode);
  }

  async listFiles(id: string, userId: string) {
    const session = await this.findOwned(id, userId);
    if (!session.info_hash) return [];
    return this.qb.getFiles(session.info_hash);
  }

  /**
   * 出流：
   * 1) 流媒体：代理远端 URL（Range）；HLS playlist 会改写相对 URI 并同源代理分片/密钥
   * 2) BT 原生容器（mp4/webm/ts）：下载中即可出流，只读**已下载区间**
   * 3) BT 非原生容器（mkv/HEVC）：ffmpeg 把已下载部分转成 fMP4 流
   */
  async openStream(
    id: string,
    userId: string,
    rangeHeader?: string,
    opts?: { accessToken?: string; forceTranscode?: boolean },
  ): Promise<{
    stream: NodeJS.ReadableStream;
    contentType: string;
    size: number;
    start: number;
    end: number;
    partial: boolean;
    cacheControl?: string;
  }> {
    const session = await this.findOwned(id, userId);
    await this.refreshThrottled(session);

    if (session.status === 'failed') {
      throw new BadRequestException(session.error_message || '播放失败');
    }

    if (this.isStreamSession(session)) {
      return this.openRemoteStream(session, rangeHeader, opts?.accessToken);
    }

    if (!session.local_path) {
      throw new ServiceUnavailableException('正在解析种子，请稍候');
    }

    const probed = await this.probeLocal(session);
    const remux = this.transcoder.needsRemux(session.file_name);
    const badCodec = this.transcoder.needsVideoTranscode(probed?.videoCodec);
    if (remux || badCodec || opts?.forceTranscode) {
      return this.openRemuxedStream(session, rangeHeader, probed);
    }

    // 原生容器：下载中也允许出流，但只返回真实落地的字节
    const avail = await this.waitForAvailable(session, rangeHeader, 15000);
    if (avail < 1024) {
      throw new ServiceUnavailableException('缓冲不足，请稍候');
    }
    const st = statSync(session.local_path);
    const size = st.size;
    const { start, end, partial } = this.computeRange(rangeHeader, size, avail);
    return {
      stream: createReadStream(session.local_path, { start, end }),
      contentType: this.guessContentType(session.file_name),
      size,
      start,
      end,
      partial,
      // 已下载完成的本地媒体允许浏览器缓存已读字节，减少拖动回看时的重复拉流
      cacheControl:
        session.status === 'ready' ? 'private, max-age=3600' : 'no-store',
    };
  }

  /**
   * 当前会话的内嵌字幕轨列表（只列能转 VTT 的；PGS 这类图形字幕没法转）。
   *
   * 外挂字幕文件（种子里的 .srt/.ass）目前**不下载** —— 只下载选中的视频文件，
   * 见 `docs/playback-architecture.md`。
   */
  async getSubtitleTracks(id: string, userId: string) {
    const session = await this.findOwned(id, userId);
    await this.refreshOne(session);
    if (session.status === 'failed') {
      throw new BadRequestException(session.error_message || '播放失败');
    }
    const probed = await this.probeLocal(session);
    return (probed?.subtitleTracks || [])
      .filter((t) => t.convertible)
      .map((t, i) => ({
        index: t.index,
        label: t.title || t.language || `字幕 ${i + 1}`,
        language: t.language,
        codec: t.codec,
      }));
  }

  /** 计算会话对应的共享媒体缓存键（按 info_hash + file_index 跨房间复用） */
  resolveCacheKey(session: PlaybackSession): string {
    return this.transcoder.buildMediaCacheKey({
      sessionId: session.id,
      infoHash: session.info_hash,
      fileIndex: session.file_index,
      localPath: session.local_path,
      sizeBytes: session.size_bytes,
    });
  }

  /** 把某条内嵌字幕轨转成 WebVTT（按媒体哈希共享缓存，重复请求/跨房间不再跑 ffmpeg） */
  async getSubtitleVtt(
    id: string,
    userId: string,
    trackIndex: number,
  ): Promise<string> {
    const session = await this.findOwned(id, userId);
    await this.refreshOne(session);
    const probed = await this.probeLocal(session);
    const track = (probed?.subtitleTracks || []).find(
      (t) => t.index === trackIndex && t.convertible,
    );
    if (!track) throw new NotFoundException('字幕轨不存在');

    const cacheKey = this.resolveCacheKey(session);
    const outPath = join(
      this.transcoder.segmentDir(cacheKey),
      `sub-${trackIndex}.vtt`,
    );
    if (this.isFilePath(outPath)) {
      this.transcoder.touchMediaCache(cacheKey);
      return readFileSync(outPath, 'utf8');
    }

    const inflight = this.segmentTasks.get(outPath);
    if (inflight) {
      await inflight;
      return readFileSync(outPath, 'utf8');
    }

    const task = this.runWithConcurrencyLimit(async () => {
      await this.transcoder.extractSubtitleVtt(
        session.local_path,
        trackIndex,
        outPath,
      );
      return outPath;
    });
    this.segmentTasks.set(outPath, task);
    try {
      await task;
      return readFileSync(outPath, 'utf8');
    } finally {
      this.segmentTasks.delete(outPath);
    }
  }

  /**
   * HLS 播放列表（mkv/HEVC 专用）：
   * - `quality=remux`：整集零转码 fMP4 HLS（2.7s 封装后全程 0 CPU，需文件下载完成 `ready`）；
   * - `quality=source|720p|480p`：整条静态 VOD playlist，配合 Jellyfin 式连续单进程转码按需落盘复用。
   */
  async getHlsPlaylist(
    id: string,
    userId: string,
    token?: string,
    qualityRaw?: string,
  ): Promise<string> {
    const session = await this.findOwned(id, userId);
    await this.refreshThrottled(session);
    if (session.status === 'failed') {
      throw new BadRequestException(session.error_message || '播放失败');
    }
    if (!this.transcoder.checkAvailable()) {
      throw new BadRequestException(
        '服务器未安装 ffmpeg，无法播放 mkv/HEVC 资源，请换 mp4 源',
      );
    }

    const probed = await this.probeLocal(session);
    const duration = probed?.durationSec || 0;
    if (duration < 1) {
      throw new ServiceUnavailableException('正在读取视频信息，请稍候');
    }

    const quality = this.transcoder.normalizeQuality(qualityRaw);
    const cacheKey = this.resolveCacheKey(session);
    const params = new URLSearchParams();
    if (token) params.set('token', token);
    params.set('quality', quality);
    const q = `?${params.toString()}`;

    if (quality === 'remux') {
      if (!this.transcoder.supportsDirectRemux(probed)) {
        throw new BadRequestException(
          '当前片源编码不支持无损直出，请切换转码清晰度',
        );
      }
      if (session.status !== 'ready') {
        throw new ServiceUnavailableException(
          '资源下载中，完成后自动启用原画直出',
        );
      }
      const remuxDir = await this.ensureRemuxReady(session, probed, cacheKey);
      this.transcoder.touchMediaCache(cacheKey);
      const raw = readFileSync(join(remuxDir, 'index.m3u8'), 'utf8');
      return this.rewriteLocalRemuxM3u8(raw, id, q);
    }

    // 若片头未缓存且当前没有占满并发槽，拿到 playlist 即启动连续转码预热，减少首片等待
    const segDir = this.transcoder.segmentDir(cacheKey, quality);
    const hasEarlyTranscode =
      this.isFilePath(join(segDir, '0.ts')) || this.activeJobs.has(segDir);
    if (
      session.group_id &&
      session.status !== 'ready' &&
      !hasEarlyTranscode &&
      !(await this.isRoomHost(session.group_id, userId))
    ) {
      throw new ForbiddenException('下载完成后自动开播，仅房主可提前转码播放');
    }
    if (
      !hasEarlyTranscode &&
      this.activeJobs.size < Math.max(1, transcodeConfig.concurrency)
    ) {
      this.startContinuousJob(session, probed, cacheKey, quality, 0);
    }

    const seg = transcodeConfig.segmentSeconds;
    const count = Math.ceil(duration / seg);
    const lines = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      `#EXT-X-TARGETDURATION:${Math.ceil(seg)}`,
      '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXT-X-PLAYLIST-TYPE:VOD',
    ];
    for (let i = 0; i < count; i++) {
      const d = Math.min(seg, duration - i * seg);
      lines.push(`#EXTINF:${d.toFixed(3)},`);
      lines.push(`/api/playback/sessions/${id}/hls/${i}.ts${q}`);
    }
    lines.push('#EXT-X-ENDLIST');
    return lines.join('\n');
  }

  /** 将本地 fMP4 remux 产出的 index.m3u8 改写为带会话 ID、token 与 quality=remux 的 API 路径 */
  private rewriteLocalRemuxM3u8(
    raw: string,
    sessionId: string,
    querySuffix: string,
  ): string {
    return raw
      .split(/\r?\n/)
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith('#EXT-X-MAP:')) {
          return line.replace(
            /URI="([^"]+)"/i,
            (_m, uri: string) =>
              `URI="/api/playback/sessions/${sessionId}/hls/${basename(
                uri,
              )}${querySuffix}"`,
          );
        }
        if (!trimmed.startsWith('#') && /\.(m4s|mp4|ts)$/i.test(trimmed)) {
          return `/api/playback/sessions/${sessionId}/hls/${basename(
            trimmed,
          )}${querySuffix}`;
        }
        return line;
      })
      .join('\n');
  }

  /** 确保整集 fMP4 零转码直出目录已生成（同文件并发请求复用同一个封装任务，不占 H.264 CPU 槽） */
  private async ensureRemuxReady(
    session: PlaybackSession,
    probed: ProbedMedia,
    cacheKey: string,
  ): Promise<string> {
    const remuxDir = this.transcoder.segmentDir(cacheKey, 'remux');
    const m3u8Path = join(remuxDir, 'index.m3u8');
    if (this.isFilePath(m3u8Path)) return remuxDir;

    let task = this.remuxTasks.get(remuxDir);
    if (!task) {
      this.maybeTriggerCacheCleanup();
      task = this.transcoder
        .remuxToFmp4Hls(session.local_path, probed, remuxDir)
        .finally(() => {
          if (this.remuxTasks.get(remuxDir) === task) {
            this.remuxTasks.delete(remuxDir);
          }
        });
      this.remuxTasks.set(remuxDir, task);
    }
    await task;
    return remuxDir;
  }

  /** 读取零转码 fMP4 HLS 的初始化段（init.mp4）或媒体分片（<n>.m4s） */
  async getHlsAsset(
    id: string,
    userId: string,
    fileName: string,
    qualityRaw?: string,
  ): Promise<{ path: string; size: number; contentType: string }> {
    const cleanName = String(fileName || '').trim();
    if (!/^(init\.mp4|\d+\.m4s)$/.test(cleanName)) {
      throw new BadRequestException('无效的 HLS 资源名');
    }
    const session = await this.findOwned(id, userId);
    await this.refreshThrottled(session);
    if (session.status === 'failed') {
      throw new BadRequestException(session.error_message || '播放失败');
    }
    const quality = this.transcoder.normalizeQuality(qualityRaw || 'remux');
    if (quality !== 'remux') {
      throw new BadRequestException('fMP4 分片仅用于原画直出档位');
    }

    const cacheKey = this.resolveCacheKey(session);
    const remuxDir = this.transcoder.segmentDir(cacheKey, 'remux');
    const assetPath = join(remuxDir, cleanName);
    if (!this.isFilePath(assetPath)) {
      const probed = await this.probeLocal(session);
      if (!probed || session.status !== 'ready') {
        throw new ServiceUnavailableException('原画直出尚未就绪，请稍候');
      }
      await this.ensureRemuxReady(session, probed, cacheKey);
    }
    if (!this.isFilePath(assetPath)) {
      throw new NotFoundException('分片不存在');
    }
    this.transcoder.touchMediaCache(cacheKey);
    return {
      path: assetPath,
      size: statSync(assetPath).size,
      contentType: 'video/mp4',
    };
  }

  /**
   * 单个 H.264 HLS 分片（Jellyfin 式连续单进程 + 12s 有界等待）：
   * - 命中磁盘缓存直接返回，空闲时顺手续跑前方空洞直至片尾（空间换时间）；
   * - 未命中时：若同档位连续进程即将写到该片（3 片内）直接复用等待；否则立即抢占中止无关/远端旧进程，
   *   从当前分片起拉起连续单进程一路转到片尾/已缓存边界（彻底消除切画质/拖动时的 30s 排队阻塞）；
   * - 单次 HTTP 最长等待 `segmentWaitMs`（默认 12s）：超时立刻返回 503 让前端 1.5s 后重试，后台进程不中断。
   */
  async getHlsSegment(
    id: string,
    userId: string,
    index: number,
    qualityRaw?: string,
  ): Promise<{ path: string; size: number }> {
    const session = await this.findOwned(id, userId);
    await this.refreshThrottled(session);
    if (session.status === 'failed') {
      throw new BadRequestException(session.error_message || '播放失败');
    }

    const probed = await this.probeLocal(session);
    const duration = probed?.durationSec || 0;
    if (duration < 1) {
      throw new ServiceUnavailableException('正在读取视频信息，请稍候');
    }

    const seg = transcodeConfig.segmentSeconds;
    const total = Math.ceil(duration / seg);
    if (!Number.isFinite(index) || index < 0 || index >= total) {
      throw new BadRequestException('分片不存在');
    }

    const start = index * seg;
    const dur = Math.min(seg, duration - start);
    // 还没下到这个位置：让 hls.js 自己退避重试，别把 0 字节当视频返回
    const downloaded = this.downloadedSeconds(session, duration);
    if (session.status !== 'ready' && downloaded + 1 < start) {
      throw new ServiceUnavailableException('该位置尚未下载，请稍候');
    }

    const quality = this.transcoder.normalizeQuality(qualityRaw);
    const effectiveQuality: TranscodeQuality =
      quality === 'remux' ? this.transcoder.defaultQuality() : quality;
    const cacheKey = this.resolveCacheKey(session);
    const segDir = this.transcoder.segmentDir(cacheKey, effectiveQuality);
    const outPath = join(segDir, `${index}.ts`);

    if (this.isFilePath(outPath)) {
      this.transcoder.touchMediaCache(cacheKey);
      const existingJob = this.activeJobs.get(segDir);
      if (existingJob && !existingJob.done) {
        existingJob.lastDemandAt = Date.now();
      } else {
        this.ensureContinuousAhead(
          session,
          probed,
          cacheKey,
          effectiveQuality,
          index + 1,
        );
      }
      return { path: outPath, size: statSync(outPath).size };
    }

    // 若同档位已有连续进程即将产出该分片（距离前沿 <= 3 片），直接复用等待
    let job = this.activeJobs.get(segDir);
    const jobCoversSoon =
      job &&
      !job.done &&
      index >= job.startIndex &&
      index <= job.endIndex &&
      index <= Math.max(job.startIndex, job.lastEmittedIndex) + 3;

    if (jobCoversSoon && job) {
      job.lastDemandAt = Date.now();
    } else {
      // 同档位大幅拖动（远超当前进度或往回跳）：中止旧连续进程（已写完的分片保留）
      if (job && !job.done) {
        this.abortContinuousJob(job, '拖动跳转，重启连续转码');
      }
      // 跨清晰度/跨剧集抢占：若并发槽已满，立刻中止最久无新需求的无关连续进程，避免 30s 优先级反转
      this.evictExcessContinuousJobs(segDir);
      job = this.startContinuousJob(
        session,
        probed,
        cacheKey,
        effectiveQuality,
        index,
      );
    }

    if (job) {
      try {
        const path = await this.waitForJobSegment(
          job,
          index,
          outPath,
          transcodeConfig.segmentWaitMs,
        );
        this.transcoder.touchMediaCache(cacheKey);
        return { path, size: statSync(path).size };
      } catch (e) {
        if (this.isFilePath(outPath)) {
          this.transcoder.touchMediaCache(cacheKey);
          return { path: outPath, size: statSync(outPath).size };
        }
        // 有界等待超时：不杀后台连续进程，返回 503 让前端 1.5s 后重试直接拿结果
        if (e instanceof ServiceUnavailableException) {
          throw e;
        }
        // 若是被更新的 seek/切清晰度抢占，快速返回 503 让旧请求退避即可，不额外起单分片兜底
        if (e instanceof Error && /aborted|中止|抢占|跳转/.test(e.message)) {
          throw new ServiceUnavailableException('转码位置已切换，请稍候重试');
        }
        this.logger.warn(
          `continuous hls ${cacheKey}[${effectiveQuality}]#${index} failed, fallback single: ${
            e instanceof Error ? e.message : e
          }`,
        );
      }
    }

    // 单分片兜底（仅当连续进程异常失败时触发）
    const existing = this.segmentTasks.get(outPath);
    if (existing) {
      const path = await this.raceWithWaitTimeout(
        existing,
        transcodeConfig.segmentWaitMs,
      );
      return { path, size: statSync(path).size };
    }
    const fallbackTask = this.runWithConcurrencyLimit(async () => {
      if (this.isFilePath(outPath)) return outPath;
      await this.transcoder.transcodeSegment(
        session.local_path,
        start,
        dur,
        probed,
        outPath,
        effectiveQuality,
      );
      return outPath;
    });
    this.segmentTasks.set(outPath, fallbackTask);
    try {
      const path = await this.raceWithWaitTimeout(
        fallbackTask,
        transcodeConfig.segmentWaitMs,
      );
      this.transcoder.touchMediaCache(cacheKey);
      return { path, size: statSync(path).size };
    } finally {
      this.segmentTasks.delete(outPath);
    }
  }

  /**
   * 计算从 `startIndex` 起连续缺失的分片数：
   * 遇到已缓存分片、未下载安全边界或片尾即截断，避免重复转码已落盘区间。
   */
  computeBatchCount(
    session: PlaybackSession,
    duration: number,
    startIndex: number,
    maxCount: number,
    quality?: TranscodeQuality,
  ): number {
    const seg = transcodeConfig.segmentSeconds;
    const total = Math.ceil(duration / seg);
    const downloaded = this.downloadedSeconds(session, duration);
    const safeFrontier =
      session.status === 'ready' ? duration : Math.max(0, downloaded - 2 * seg);
    const cacheKey = this.resolveCacheKey(session);
    const segDir = this.transcoder.segmentDir(cacheKey, quality);
    const limit = Math.max(1, maxCount);

    let count = 0;
    for (let i = 0; i < limit; i++) {
      const idx = startIndex + i;
      if (idx >= total) break;
      const segStart = idx * seg;
      if (session.status !== 'ready') {
        // 至少允许当前请求首片（downloaded + 1 >= segStart），后续连续预转限制在安全边界内防读空洞
        const boundary = i === 0 ? downloaded + 1 : safeFrontier;
        if (boundary < segStart) break;
      }
      const p = join(segDir, `${idx}.ts`);
      if (this.isFilePath(p)) break;
      count += 1;
    }
    return count;
  }

  /** 缓存命中时若槽位空闲且前方存在未转码空洞，自动续跑连续单进程（空间换时间） */
  private ensureContinuousAhead(
    session: PlaybackSession,
    probed: ProbedMedia,
    cacheKey: string,
    quality: TranscodeQuality,
    fromIndex: number,
  ) {
    if (this.activeJobs.size >= Math.max(1, transcodeConfig.concurrency)) {
      return;
    }
    const segDir = this.transcoder.segmentDir(cacheKey, quality);
    if (this.activeJobs.has(segDir)) return;
    if (!session.local_path || !this.isFilePath(session.local_path)) return;

    const duration = probed.durationSec || 0;
    const seg = transcodeConfig.segmentSeconds;
    const total = Math.ceil(duration / seg);
    const downloaded = this.downloadedSeconds(session, duration);
    const safeFrontier =
      session.status === 'ready' ? duration : Math.max(0, downloaded - 2 * seg);

    let nextMissing = -1;
    for (let idx = Math.max(0, fromIndex); idx < total; idx++) {
      if (session.status !== 'ready' && safeFrontier < idx * seg) break;
      if (!this.isFilePath(join(segDir, `${idx}.ts`))) {
        nextMissing = idx;
        break;
      }
    }
    if (nextMissing < 0) return;
    this.startContinuousJob(session, probed, cacheKey, quality, nextMissing);
  }

  /** 并发槽满时立即中止最久无新请求的无关连续进程，防止旧画质/旧剧集阻塞当前播放 */
  private evictExcessContinuousJobs(keepSegDir: string) {
    const limit = Math.max(1, transcodeConfig.concurrency);
    while (this.activeJobs.size >= limit) {
      let victim: ContinuousJob | null = null;
      for (const job of this.activeJobs.values()) {
        if (job.segDir === keepSegDir) continue;
        if (!victim || job.lastDemandAt < victim.lastDemandAt) {
          victim = job;
        }
      }
      if (!victim) break;
      this.abortContinuousJob(victim, '新播放请求抢占转码槽位');
    }
  }

  /** 中止单个连续进程，保留已落盘分片并立刻释放槽位 */
  private abortContinuousJob(job: ContinuousJob, reason: string) {
    if (job.done) return;
    job.done = true;
    job.error = new Error(`transcode batch aborted: ${reason}`);
    if (this.activeJobs.get(job.segDir) === job) {
      this.activeJobs.delete(job.segDir);
    }
    try {
      job.controller.abort();
    } catch {
      /* ignore */
    }
    for (const [, list] of Array.from(job.waiters.entries())) {
      for (const w of list) w.reject(job.error);
    }
    job.waiters.clear();
  }

  /** 启动一条 Jellyfin 式连续单进程转码作业（从 startIndex 一路写到片尾或下一段已缓存边界） */
  private startContinuousJob(
    session: PlaybackSession,
    probed: ProbedMedia,
    cacheKey: string,
    quality: TranscodeQuality,
    startIndex: number,
  ): ContinuousJob | undefined {
    const duration = probed.durationSec || 0;
    const seg = transcodeConfig.segmentSeconds;
    const total = Math.ceil(duration / seg);
    const count = this.computeBatchCount(
      session,
      duration,
      startIndex,
      Math.max(1, total - startIndex),
      quality,
    );
    if (count <= 0) return undefined;

    this.maybeTriggerCacheCleanup();

    const segDir = this.transcoder.segmentDir(cacheKey, quality);
    const startSec = startIndex * seg;
    const endIndex = startIndex + count - 1;
    const runsToEof = session.status === 'ready' && endIndex >= total - 1;
    const totalDurationSec = runsToEof
      ? null
      : Math.min(count * seg, Math.max(0.5, duration - startSec));

    const job: ContinuousJob = {
      segDir,
      cacheKey,
      quality,
      startIndex,
      endIndex,
      lastEmittedIndex: startIndex - 1,
      controller: new AbortController(),
      startedAt: Date.now(),
      lastDemandAt: Date.now(),
      waiters: new Map(),
      done: false,
    };
    this.activeJobs.set(segDir, job);

    void this.transcoder
      .transcodeSegmentBatch({
        filePath: session.local_path,
        startIndex,
        segmentCount: count,
        startSec,
        totalDurationSec,
        segmentSec: seg,
        probed,
        outDir: segDir,
        quality,
        signal: job.controller.signal,
        onSegmentReady: (idx, readyPath) => {
          if (idx > job.lastEmittedIndex) job.lastEmittedIndex = idx;
          const list = job.waiters.get(idx);
          if (list) {
            job.waiters.delete(idx);
            for (const w of list) w.resolve(readyPath);
          }
        },
      })
      .then(() => {
        job.done = true;
        if (this.activeJobs.get(segDir) === job) {
          this.activeJobs.delete(segDir);
        }
        for (const [idx, list] of Array.from(job.waiters.entries())) {
          job.waiters.delete(idx);
          const p = join(segDir, `${idx}.ts`);
          if (this.isFilePath(p)) {
            for (const w of list) w.resolve(p);
          } else {
            const err = new Error(`分片 ${idx} 连续转码未产出`);
            for (const w of list) w.reject(err);
          }
        }
        // 若中间跳过了已缓存区间、后方仍有缺失空洞且槽位空闲，顺手续完剩余片段（空间换时间）
        if (session.status === 'ready' && !job.controller.signal.aborted) {
          setImmediate(() =>
            this.ensureContinuousAhead(
              session,
              probed,
              cacheKey,
              quality,
              endIndex + 1,
            ),
          );
        }
      })
      .catch((err) => {
        job.done = true;
        const error =
          err instanceof Error ? err : new Error(String(err || '转码失败'));
        job.error = error;
        if (this.activeJobs.get(segDir) === job) {
          this.activeJobs.delete(segDir);
        }
        for (const [idx, list] of Array.from(job.waiters.entries())) {
          job.waiters.delete(idx);
          const p = join(segDir, `${idx}.ts`);
          if (this.isFilePath(p)) {
            for (const w of list) w.resolve(p);
          } else {
            for (const w of list) w.reject(error);
          }
        }
      });

    return job;
  }

  /** 在连续进程上等待指定分片落盘（带 12s 有界超时，超时抛 503 且不杀后台进程） */
  private waitForJobSegment(
    job: ContinuousJob,
    index: number,
    outPath: string,
    waitMs: number,
  ): Promise<string> {
    if (this.isFilePath(outPath)) return Promise.resolve(outPath);
    if (job.done) {
      return Promise.reject(job.error || new Error(`分片 ${index} 未产出`));
    }
    return new Promise<string>((resolve, reject) => {
      const waiter: SegmentWaiter = {
        resolve: (p) => {
          clearTimeout(timer);
          resolve(p);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      const timer = setTimeout(() => {
        const list = job.waiters.get(index);
        if (list) {
          const next = list.filter((w) => w !== waiter);
          if (next.length) job.waiters.set(index, next);
          else job.waiters.delete(index);
        }
        if (this.isFilePath(outPath)) {
          resolve(outPath);
        } else {
          reject(new ServiceUnavailableException('分片转码中，请稍候重试'));
        }
      }, waitMs);

      const list = job.waiters.get(index) || [];
      list.push(waiter);
      job.waiters.set(index, list);
    });
  }

  /** 为兜底单分片任务增加有界等待，避免客户端干等 30s 超时 */
  private raceWithWaitTimeout(
    task: Promise<string>,
    waitMs: number,
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new ServiceUnavailableException('分片转码中，请稍候重试'));
      }, waitMs);
      task.then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });
  }

  /** 节流触发 TTL + LRU 缓存巡检（每 5 分钟最多执行一次） */
  private maybeTriggerCacheCleanup() {
    const now = Date.now();
    if (now - this.lastCacheCleanupAt < 5 * 60 * 1000) return;
    this.lastCacheCleanupAt = now;
    setImmediate(() => this.transcoder.cleanupSegmentCache());
  }

  /**
   * 已下载到第几秒。
   *
   * 依赖「顺序下载」：未下完时前 N 秒是连续的。ready 就直接算全片，
   * 避免 downloaded 统计（含重复分片）比文件大小略小导致最后几片被误判未下载。
   */
  private downloadedSeconds(
    session: PlaybackSession,
    duration: number,
  ): number {
    if (session.status === 'ready') return duration;
    const size = Number(session.size_bytes) || 0;
    if (!size) return 0;
    const avail = this.availableBytes(session);
    return Math.min(duration, (avail / size) * duration);
  }

  /** 字幕/兜底单分片并发闸门 */
  private async runWithConcurrencyLimit<T>(fn: () => Promise<T>): Promise<T> {
    const limit = Math.max(1, transcodeConfig.concurrency);
    if (this.activeTranscodes >= limit) {
      await new Promise<void>((resolve) => {
        this.urgentQueue.push(resolve);
      });
    }
    this.activeTranscodes += 1;
    try {
      return await fn();
    } finally {
      this.activeTranscodes -= 1;
      const next = this.urgentQueue.shift();
      if (next) next();
    }
  }

  /** 非 ready 会话在高频轮询/分片请求下的轻量 refresh：ready 直接跳过，下载中 1.5s 节流 + 并发去重 */
  private async refreshThrottled(session: PlaybackSession) {
    if (session.status === 'ready' && this.isFilePath(session.local_path)) {
      return session;
    }
    const inflight = this.inflightRefresh.get(session.id);
    if (inflight) {
      const latest = await inflight;
      Object.assign(session, latest);
      return session;
    }
    const now = Date.now();
    const last = this.lastRefreshAt.get(session.id) || 0;
    if (now - last < 1500 && session.local_path) {
      return session;
    }
    this.lastRefreshAt.set(session.id, now);
    const task = this.refreshOne(session).finally(() => {
      if (this.inflightRefresh.get(session.id) === task) {
        this.inflightRefresh.delete(session.id);
      }
    });
    this.inflightRefresh.set(session.id, task);
    return task;
  }

  /** mkv / HEVC 等：把已下载部分转成 fMP4（不依赖 Range，不支持 seek） */
  private async openRemuxedStream(
    session: PlaybackSession,
    rangeHeader: string | undefined,
    probed: ProbedMedia | null,
  ): Promise<{
    stream: NodeJS.ReadableStream;
    contentType: string;
    size: number;
    start: number;
    end: number;
    partial: boolean;
  }> {
    if (!this.transcoder.checkAvailable()) {
      throw new BadRequestException(
        '服务器未安装 ffmpeg，无法播放 mkv/HEVC 资源，请换 mp4 源',
      );
    }
    if (session.status === 'fetching') {
      throw new ServiceUnavailableException('正在解析种子，请稍候');
    }
    const avail = await this.waitForAvailable(session, rangeHeader, 15000);
    if (avail < 1024 * 512) {
      throw new ServiceUnavailableException('缓冲不足，请稍候');
    }
    const stream = this.transcoder.openFmp4Stream(
      session.local_path,
      avail,
      probed,
    );
    return {
      stream,
      contentType: 'video/mp4',
      size: 0,
      start: 0,
      end: 0,
      partial: false,
    };
  }

  /**
   * 等「够读」的字节数。
   *
   * 播放器一上来就请求 `bytes=0-`（甚至整段），下载中的文件只有前几 MB，
   * 这里不会直接 400，而是等一段（默认 15s）再按已有范围返回 ——
   * 配合前端「缓冲不足自动重试」，就是边下边播。
   */
  private async waitForAvailable(
    session: PlaybackSession,
    rangeHeader: string | undefined,
    timeoutMs: number,
  ): Promise<number> {
    const need = this.rangeStart(rangeHeader);
    const deadline = Date.now() + timeoutMs;
    let avail = this.availableBytes(session);
    while (Date.now() < deadline) {
      if (avail > need && avail >= 1024) return avail;
      // 已下完就没必要再等
      if (session.status === 'ready' && avail > 0) return avail;
      await this.sleep(500);
      await this.refreshOne(session).catch(() => undefined);
      avail = this.availableBytes(session);
    }
    return avail;
  }

  /** 已下载/可读字节数：预分配时磁盘大小是整集，不能直接当可用范围 */
  private availableBytes(session: PlaybackSession): number {
    if (!session.local_path || !existsSync(session.local_path)) return 0;
    const st = statSync(session.local_path);
    if (session.status === 'ready') return st.size;
    const downloaded = Number(session.downloaded_bytes) || 0;
    if (downloaded > 0) return Math.min(st.size, downloaded);
    return st.size;
  }

  private rangeStart(rangeHeader?: string): number {
    if (!rangeHeader) return 0;
    const m = /bytes=(\d*)-/.exec(rangeHeader);
    if (!m || m[1] === '') return 0;
    const n = parseInt(m[1], 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  /** 把请求区间裁剪到已下载范围：未下到的地方不返回 0 字节 */
  private computeRange(
    rangeHeader: string | undefined,
    size: number,
    avail: number,
  ): { start: number; end: number; partial: boolean } {
    const maxEnd = Math.min(size - 1, Math.max(0, avail - 1));
    if (!rangeHeader) {
      // 没有 Range 时浏览器按「整段」处理；下载中只能先给到已下载位置
      return { start: 0, end: maxEnd, partial: maxEnd < size - 1 };
    }
    const m = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
    if (!m) return { start: 0, end: maxEnd, partial: maxEnd < size - 1 };
    const start = m[1] === '' ? 0 : parseInt(m[1], 10) || 0;
    const requestedEnd = m[2] === '' ? size - 1 : parseInt(m[2], 10);
    if (start > maxEnd) {
      throw new ServiceUnavailableException('缓冲不足，请稍候');
    }
    return {
      start,
      end: Math.min(requestedEnd, maxEnd),
      partial: true,
    };
  }

  /** 探测本地视频编码（带缓存：下载中的文件头部信息是稳定的） */
  private async probeLocal(
    session: PlaybackSession,
  ): Promise<ProbedMedia | null> {
    if (!session.local_path || !existsSync(session.local_path)) return null;
    const st = statSync(session.local_path);
    if (st.size < 1024 * 512) return null;
    const cached = this.probeCache.get(session.local_path);
    if (cached !== undefined && cached !== null) return cached;
    if (cached === null) {
      // 下载完成后立刻重探（非 faststart MP4 下载中途 moov 未到位会探测失败，下完即可成功）
      if (session.status !== 'ready') {
        const retryAt = this.probeRetryAt.get(session.local_path) || 0;
        if (Date.now() < retryAt) return null;
      }
    }
    const probed = this.transcoder.probe(session.local_path);
    if (probed) {
      this.probeCache.set(session.local_path, probed);
      this.probeRetryAt.delete(session.local_path);
    } else {
      this.probeCache.set(session.local_path, null);
      this.probeRetryAt.set(session.local_path, Date.now() + 10_000);
    }
    return probed;
  }

  /**
   * 代理 HLS 分片 / enc.key / 嵌套 m3u8（避免浏览器 CORS 与相对路径错解析）
   */
  async openRemoteAsset(
    id: string,
    userId: string,
    remoteUrl: string,
    rangeHeader?: string,
    opts?: { accessToken?: string },
  ): Promise<{
    stream: NodeJS.ReadableStream;
    contentType: string;
    size: number;
    start: number;
    end: number;
    partial: boolean;
  }> {
    const session = await this.findOwned(id, userId);
    if (!this.isStreamSession(session)) {
      throw new BadRequestException('仅流媒体会话支持 asset 代理');
    }
    const url = (remoteUrl || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      throw new BadRequestException('asset url 无效');
    }
    // 仅允许 http(s)；防止 file:// 等
    return this.proxyRemoteUrl(session, url, rangeHeader, opts?.accessToken);
  }

  private async openRemoteStream(
    session: PlaybackSession,
    rangeHeader?: string,
    accessToken?: string,
  ) {
    return this.proxyRemoteUrl(
      session,
      session.source_uri,
      rangeHeader,
      accessToken,
    );
  }

  private buildRemoteHeaders(
    session: PlaybackSession,
    rangeHeader?: string,
  ): Record<string, string> {
    const extra = this.streamHeaders.get(session.id) || {};
    const headers: Record<string, string> = {
      'User-Agent':
        extra['User-Agent'] ||
        extra['userAgent'] ||
        extra['user-agent'] ||
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      'Sec-Fetch-Dest': 'video',
      'Sec-Fetch-Mode': 'no-cors',
      'Sec-Fetch-Site': 'cross-site',
    };
    for (const [rawKey, rawVal] of Object.entries(extra)) {
      const val = rawVal == null ? '' : String(rawVal).trim();
      if (!val) continue;
      const lower = rawKey.toLowerCase();
      if (lower === 'user-agent' || lower === 'useragent') {
        headers['User-Agent'] = val;
      } else if (lower === 'referer') {
        headers.Referer = val;
      } else {
        headers[rawKey] = val;
      }
    }
    if (rangeHeader) headers.Range = rangeHeader;
    return headers;
  }

  /** 对无扩展名的签名流媒体 URL 探测前 512 字节，判断是否为 HLS 播放列表 */
  private async probeIsHlsUrl(
    url: string,
    headers: Record<string, string>,
  ): Promise<boolean> {
    try {
      const reqHeaders: Record<string, string> = {
        'User-Agent':
          headers['User-Agent'] ||
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Range: 'bytes=0-511',
      };
      if (headers.Referer?.trim()) reqHeaders.Referer = headers.Referer.trim();
      const res = await outboundGet<ArrayBuffer>(url, {
        responseType: 'arraybuffer',
        headers: reqHeaders,
        timeout: 4000,
        maxRedirects: 5,
        validateStatus: (s) => s >= 200 && s < 400,
      });
      const ct = String(res.headers['content-type'] || '').toLowerCase();
      if (ct.includes('mpegurl')) return true;
      const buf = Buffer.isBuffer(res.data)
        ? res.data
        : res.data instanceof ArrayBuffer
        ? Buffer.from(new Uint8Array(res.data))
        : Buffer.from(String(res.data || ''));
      const head = buf.slice(0, 128).toString('utf8');
      return head.includes('#EXTM3U');
    } catch {
      return false;
    }
  }

  private async proxyRemoteUrl(
    session: PlaybackSession,
    url: string,
    rangeHeader?: string,
    accessToken?: string,
  ) {
    let safeUrl = url;
    try {
      safeUrl = new URL(url).toString();
    } catch {
      /* keep original */
    }
    const headers = this.buildRemoteHeaders(session, rangeHeader);
    const treatAsHls =
      this.looksLikeHlsPlaylist(safeUrl) ||
      // 主 source 若是 m3u8（含首字节探测确认的无后缀 HLS），按 playlist 处理
      (url === session.source_uri &&
        (this.hlsSessionIds.has(session.id) ||
          this.looksLikeHlsPlaylist(session.source_uri)));

    try {
      if (treatAsHls) {
        // playlist 必须完整改写；忽略 Range，避免 206 半截 m3u8
        const h = { ...headers };
        delete h.Range;
        delete h.range;
        const res = await outboundGet<string>(safeUrl, {
          responseType: 'text',
          headers: h,
          timeout: 60000,
          maxRedirects: 5,
          validateStatus: (s) => s >= 200 && s < 400,
          transformResponse: [(d) => d],
        });
        const raw =
          typeof res.data === 'string' ? res.data : String(res.data ?? '');
        const rewritten = this.rewriteM3u8(
          raw,
          safeUrl,
          session.id,
          accessToken,
        );
        const buf = Buffer.from(rewritten, 'utf8');
        return {
          stream: Readable.from(buf),
          contentType: 'application/vnd.apple.mpegurl',
          size: buf.length,
          start: 0,
          end: Math.max(0, buf.length - 1),
          partial: false,
        };
      }

      const res = await outboundGet(safeUrl, {
        responseType: 'stream',
        headers,
        timeout: 60000,
        maxRedirects: 5,
        validateStatus: (s) => s >= 200 && s < 400,
      });

      const contentType =
        (res.headers['content-type'] as string) ||
        this.guessContentType(session.file_name || url);

      // 源站把 m3u8 标成 octet-stream 时按 URL 识别，looksLikeHlsPlaylist 覆盖常见路径

      const contentLength = parseInt(
        String(res.headers['content-length'] || '0'),
        10,
      );
      const contentRange = String(res.headers['content-range'] || '');
      const partial = res.status === 206 || !!contentRange;

      let start = 0;
      let end = contentLength > 0 ? contentLength - 1 : 0;
      let size = contentLength;

      if (contentRange) {
        const m = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/.exec(contentRange);
        if (m) {
          start = parseInt(m[1], 10);
          end = parseInt(m[2], 10);
          if (m[3] !== '*') size = parseInt(m[3], 10);
          else size = end + 1;
        }
      } else if (rangeHeader && contentLength > 0) {
        const parsed = this.parseRange(rangeHeader, contentLength);
        start = parsed.start;
        end = parsed.end;
      }

      return {
        stream: res.data as NodeJS.ReadableStream,
        contentType,
        size: size || 0,
        start,
        end,
        partial,
      };
    } catch (e) {
      this.logger.warn(
        `remote stream ${session.id}: ${e instanceof Error ? e.message : e}`,
      );
      throw new BadRequestException(
        '拉流失败：源站不可达或需要特殊鉴权，可换源或改用 BT',
      );
    }
  }

  private looksLikeHlsPlaylist(url: string) {
    return (
      /\.m3u8(\?|$)/i.test(url || '') || /[?&]type=m3u8\b/i.test(url || '')
    );
  }

  /**
   * 将 m3u8 内相对路径 / 外链改为同源 asset 代理，使 enc.key 与 ts 不直连 CDN。
   */
  private rewriteM3u8(
    body: string,
    playlistUrl: string,
    sessionId: string,
    accessToken?: string,
  ): string {
    let base: URL;
    try {
      base = new URL(playlistUrl);
    } catch {
      return body;
    }

    const toProxy = (ref: string): string => {
      const abs = this.resolveAgainstBase(ref, base);
      if (!abs) return ref;
      const q = new URLSearchParams();
      q.set('url', abs);
      if (accessToken) q.set('token', accessToken);
      // 与全局 prefix /api 一致，供浏览器同源请求
      return `/api/playback/sessions/${sessionId}/asset?${q.toString()}`;
    };

    return body
      .split(/\r?\n/)
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;

        if (trimmed.startsWith('#')) {
          // #EXT-X-KEY:...,URI="enc.key",...  / #EXT-X-MAP:URI="..."
          // #EXT-X-MEDIA:...,URI="..."
          return line.replace(
            /URI\s*=\s*(["'])([^"']+)\1/gi,
            (_m, quote: string, uri: string) => {
              if (/^data:/i.test(uri)) return `URI=${quote}${uri}${quote}`;
              return `URI=${quote}${toProxy(uri)}${quote}`;
            },
          );
        }

        // 分片或嵌套 playlist 行
        if (/^https?:\/\//i.test(trimmed) || !trimmed.startsWith('#')) {
          // 保留行首空白
          const lead = line.match(/^\s*/)?.[0] || '';
          return lead + toProxy(trimmed);
        }
        return line;
      })
      .join('\n');
  }

  private resolveAgainstBase(ref: string, base: URL): string | null {
    const raw = (ref || '').trim();
    if (!raw || raw.startsWith('#')) return null;
    try {
      return new URL(raw, base).toString();
    } catch {
      return null;
    }
  }

  private isStreamSession(session: PlaybackSession) {
    return (
      !session.info_hash &&
      /^https?:\/\//i.test(session.source_uri || '') &&
      !/\.torrent(\?|$)/i.test(session.source_uri || '')
    );
  }

  private looksLikeMedia(url: string) {
    return (
      /\.(mp4|m3u8|mkv|webm|m4v|flv|ts)(\?|$)/i.test(url) ||
      /m3u8|bilivideo|akamaized|cloudflarestorage|tos-cn|sign\.bytetos/i.test(
        url,
      )
    );
  }

  /** 房间内仅房主可创建绑定该房间的播放会话 */
  private async assertRoomHost(
    groupId: string | undefined,
    userId: string,
  ): Promise<void> {
    if (!groupId) return;
    const group = await this.groupRepo.findOne({
      where: { group_id: groupId },
    });
    if (!group) throw new NotFoundException('房间不存在');
    if (group.host_user_id !== userId) {
      throw new ForbiddenException('只有房主可以为房间选择播放源');
    }
  }

  private async isRoomHost(groupId: string, userId: string): Promise<boolean> {
    if (!groupId) return false;
    const group = await this.groupRepo.findOne({
      where: { group_id: groupId },
    });
    return Boolean(group && group.host_user_id === userId);
  }

  private async findOwned(id: string, userId: string) {
    const session = await this.sessionRepo.findOne({ where: { id } });
    if (!session) throw new NotFoundException('播放会话不存在');

    if (session.user_id === userId) return session;

    if (session.group_id) {
      const group = await this.groupRepo.findOne({
        where: { group_id: session.group_id },
      });
      if (group && group.host_user_id === userId) return session;

      const membership = await this.groupUserMapRepo.findOne({
        where: { group_id: session.group_id, user_id: userId },
      });
      if (membership) return session;
    }

    throw new NotFoundException('播放会话不存在');
  }

  private async pollActiveSessions() {
    if (!this.qb.isEnabled()) return;
    const list = await this.sessionRepo
      .createQueryBuilder('s')
      .where('s.status IN (:...st)', {
        st: ['fetching', 'downloading', 'playable'],
      })
      .orderBy('s.update_time', 'DESC')
      .take(30)
      .getMany();
    for (const s of list) {
      try {
        await this.refreshOne(s);
      } catch (e) {
        this.logger.debug(
          `refresh ${s.id}: ${e instanceof Error ? e.message : e}`,
        );
      }
    }
  }

  private async refreshOne(session: PlaybackSession) {
    if (this.isStreamSession(session)) {
      if (session.status !== 'ready') {
        session.status = 'ready';
        session.progress = 1;
        await this.sessionRepo.save(session);
      }
      return session;
    }

    if (!session.info_hash) return session;
    if (!this.qb.isEnabled()) return session;

    // metadata 迟到（磁力可能要 1-2 分钟）：补选文件后自动开始下载
    if (!session.file_name) {
      const files = await this.qb.getFiles(session.info_hash);
      if (files.length) {
        await this.applyTorrentFiles(session, files);
        return session;
      }
    }

    // 已下完且本地普通文件已确认存在：跳过 qB HTTP 与 MySQL 写入（高频 HLS 分片请求热路径）；
    // 仅当历史会话 local_path 缺失或指向目录时才往下自愈刷新。
    if (session.status === 'ready' && this.isFilePath(session.local_path)) {
      return session;
    }

    const info = await this.qb.getTorrent(session.info_hash);
    if (!info) return session;

    session.progress = info.progress ?? 0;
    session.downloaded_bytes = String(info.downloaded ?? 0);
    if (info.size) session.size_bytes = String(info.size);

    session.local_path = this.resolveLocalPath(
      session.file_name,
      info.save_path,
      info.content_path,
    );

    const localReady =
      !!session.local_path &&
      existsSync(session.local_path) &&
      statSync(session.local_path).size >=
        Math.min(
          playbackConfig.playableMinBytes,
          Number(session.size_bytes) || playbackConfig.playableMinBytes,
        );

    if (info.progress >= 0.999) {
      // 下满但文件还没出现（预分配/路径映射问题）时别标 ready，否则前端会一直重试空文件
      if (session.local_path && existsSync(session.local_path)) {
        session.status = 'ready';
        // 下完立即清除探测失败冷却，确保非 faststart MP4 切 ready 当次即可探出编码并走 fMP4 HLS 直出
        this.probeRetryAt.delete(session.local_path);
        await this.sessionRepo.save(session);
        return session;
      }
    }

    if (localReady || info.progress >= playbackConfig.playableProgress) {
      session.status = 'playable';
    } else if (session.status !== 'failed') {
      session.status = 'downloading';
    }

    await this.sessionRepo.save(session);
    return session;
  }

  /**
   * 把 qB 的容器路径映射到宿主机路径。
   *
   * ⚠️ 只接受**文件**：多文件种子的 `content_path` 是目录（如
   * `/downloads/Big Buck Bunny`），以前只要 existsSync 就返回，结果
   * `local_path` 指向目录，出流时 statSync 读到 160 字节、播放器永远「缓冲不足」，
   * 表现就是「下载完也播不了」。
   */
  private resolveLocalPath(
    fileName: string,
    savePath?: string,
    contentPath?: string,
  ) {
    const hostRoot = resolve(qbittorrentConfig.downloadPath);

    if (
      contentPath &&
      contentPath.includes('/') &&
      !contentPath.endsWith('/')
    ) {
      const mapped = this.mapContainerPathToHost(contentPath, hostRoot);
      if (mapped && this.isFilePath(mapped)) return mapped;
    }

    if (fileName) {
      const byName = join(hostRoot, fileName);
      if (this.isFilePath(byName)) return byName;
    }

    if (savePath) {
      const mappedSave = this.mapContainerPathToHost(savePath, hostRoot);
      if (mappedSave && fileName) {
        const p = join(mappedSave, fileName);
        if (this.isFilePath(p)) return p;
      }
    }

    return fileName ? join(hostRoot, fileName) : hostRoot;
  }

  /** 存在且是普通文件（新下载的文件还没落地时返回 false） */
  private isFilePath(path: string): boolean {
    try {
      return existsSync(path) && statSync(path).isFile();
    } catch {
      return false;
    }
  }

  private mapContainerPathToHost(containerPath: string, hostRoot: string) {
    const p = containerPath.replace(/\/+$/, '');
    if (p === '/downloads' || p.startsWith('/downloads/')) {
      const rel = p === '/downloads' ? '' : p.slice('/downloads/'.length);
      return rel ? join(hostRoot, rel) : hostRoot;
    }
    if (isAbsolute(p) && existsSync(p)) return p;
    return null;
  }

  private parseRange(rangeHeader: string, size: number) {
    let start = 0;
    let end = size - 1;
    let partial = false;
    const m = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
    if (m) {
      if (m[1] !== '') start = parseInt(m[1], 10);
      if (m[2] !== '') end = parseInt(m[2], 10);
      if (Number.isNaN(start)) start = 0;
      if (Number.isNaN(end) || end >= size) end = size - 1;
      if (start > end || start >= size) {
        throw new BadRequestException('Invalid Range');
      }
      partial = true;
    }
    return { start, end, partial };
  }

  private guessContentType(name: string) {
    const lower = (name || '').toLowerCase();
    if (lower.includes('.m3u8')) return 'application/vnd.apple.mpegurl';
    if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
    if (lower.endsWith('.webm')) return 'video/webm';
    if (lower.endsWith('.mkv')) return 'video/x-matroska';
    if (lower.endsWith('.ts')) return 'video/mp2t';
    return 'application/octet-stream';
  }

  private resolveMp4MoovAtTail(session: PlaybackSession): boolean {
    if (
      this.isStreamSession(session) ||
      session.status === 'ready' ||
      !session.local_path ||
      !/\.(mp4|m4v)$/i.test(session.file_name || session.local_path)
    ) {
      return false;
    }
    const cached = this.mp4MoovCache.get(session.local_path);
    if (cached) return cached === 'tail';
    const pos = this.transcoder.inspectMp4MoovPosition(session.local_path);
    if (pos === 'head' || pos === 'tail') {
      this.mp4MoovCache.set(session.local_path, pos);
    }
    return pos === 'tail';
  }

  private toView(
    session: PlaybackSession,
    playMode: 'progressive' | 'stream' | 'hls' = 'progressive',
  ) {
    // 不再是「playable/ready 才给地址」：下载中也要给，前端先挂播放器、缓冲不足自动重试
    const playable = session.status !== 'failed';
    const probed = this.probeCache.get(session.local_path) ?? null;
    const baseRemuxRequired =
      !this.isStreamSession(session) &&
      (this.transcoder.needsRemux(session.file_name) ||
        this.transcoder.needsVideoTranscode(probed?.videoCodec));
    // 已下载完成的 BT MP4（H.264/HEVC）在 ffmpeg 可用时也统一走 fMP4 HLS 零转码直出：
    // 免疫非 faststart（moov 在片尾）、按 6s 分片控峰值带宽、并获得 720p/480p 降级切换能力
    const readyDirectHls =
      !this.isStreamSession(session) &&
      session.status === 'ready' &&
      this.transcoder.checkAvailable() &&
      this.transcoder.supportsDirectRemux(probed);
    const remuxRequired = baseRemuxRequired || readyDirectHls;
    const directRemuxSupported =
      remuxRequired &&
      session.status === 'ready' &&
      this.transcoder.supportsDirectRemux(probed);
    const mp4MoovAtTail = this.resolveMp4MoovAtTail(session) || undefined;
    const transcodeQualities = remuxRequired
      ? this.transcoder.availableQualities(probed)
      : undefined;
    const rawDefaultQuality = remuxRequired
      ? this.transcoder.defaultQuality()
      : undefined;
    // 片源本身 <= 720p 时候选列表不含独立 720p 档，默认档位回落到「原画」以便前端正确标注推荐项
    const defaultQuality =
      rawDefaultQuality &&
      transcodeQualities?.some((q) => q.key === rawDefaultQuality)
        ? rawDefaultQuality
        : transcodeQualities?.[0]?.key;
    return {
      id: session.id,
      status: session.status as PlaybackStatus,
      progress: session.progress,
      sizeBytes: Number(session.size_bytes) || 0,
      downloadedBytes: Number(session.downloaded_bytes) || 0,
      fileName: session.file_name,
      fileIndex: session.file_index,
      infoHash: session.info_hash,
      errorMessage: session.error_message || undefined,
      bangumiId: session.bangumi_id,
      episodeSort: session.episode_sort,
      playUrl: playable ? `/api/playback/sessions/${session.id}/stream` : null,
      playMode,
      /** true = 走服务端 HLS 通道（mkv/HEVC 转码或已下完 BT 零转码 fMP4 直出） */
      remuxRequired,
      /** true = 已下载完成且片源支持 fMP4 无损直出（前端再结合 MediaSource.isTypeSupported 决定是否启用） */
      directRemuxSupported,
      /** true = 下载中的 MP4 索引（moov）位于文件末尾，边下边播无法起播，建议等下载完成 */
      mp4MoovAtTail,
      /** 片源视频编码信息（供前端精确做 MediaSource.isTypeSupported 探测） */
      videoCodec: probed?.videoCodec || undefined,
      videoProfile: probed?.videoProfile || undefined,
      videoLevel: probed?.videoLevel || undefined,
      videoPixFmt: probed?.videoPixFmt || undefined,
      /** 转码播放时可选清晰度列表（原画 / 720p / 480p） */
      transcodeQualities,
      /** 服务端推荐默认转码清晰度（2C2G 默认 720p，高配/硬解默认原画，用户可随时切换） */
      defaultQuality,
    };
  }

  private sleep(ms: number) {
    return new Promise((r) => setTimeout(r, ms));
  }
}
