import { createHash } from 'crypto';
import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { spawn, spawnSync } from 'child_process';
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import { cpus, tmpdir } from 'os';
import { dirname, join } from 'path';
import { Readable } from 'stream';
import { transcodeConfig } from '../core/config/config';

/** 支持手动切换的 HLS 清晰度档位（remux = 零转码 fMP4 原画直出） */
export type TranscodeQuality = 'remux' | 'source' | '720p' | '480p';

export type TranscodeQualityOption = {
  key: TranscodeQuality;
  label: string;
  /** 目标高度（0 表示保持片源原始分辨率） */
  height: number;
};

export type BatchTranscodeOptions = {
  filePath: string;
  startIndex: number;
  segmentCount: number;
  startSec: number;
  /** 可选：不传或 <=0 时一路连续转码至片尾（Jellyfin 式单进程） */
  totalDurationSec?: number | null;
  segmentSec: number;
  probed: ProbedMedia | null;
  outDir: string;
  quality?: TranscodeQuality;
  onSegmentReady: (index: number, path: string) => void;
  signal?: AbortSignal;
};

export type SubtitleTrack = {
  /** 全局 stream index，ffmpeg 用 `-map 0:<index>` 取 */
  index: number;
  codec: string;
  language: string;
  title: string;
  /** PGS/DVD 这类图形字幕无法转成 VTT */
  convertible: boolean;
};

export type ProbedMedia = {
  /** 容器格式，如 matroska,webm / mov,mp4 */
  formatName: string;
  videoCodec: string;
  videoProfile?: string;
  videoLevel?: number;
  videoPixFmt?: string;
  audioCodec: string;
  audioChannels?: number;
  width: number;
  height: number;
  durationSec: number;
  /** 内嵌字幕轨（外挂字幕文件目前不下载，见 playback-architecture.md） */
  subtitleTracks: SubtitleTrack[];
};

/** 浏览器 `<video>` 直接播不了的容器 */
const REMUX_CONTAINER = /\.(mkv|avi|wmv|mov|flv|rmvb|m2ts|vob|ogm)$/i;
/** 浏览器能硬解/软解的常见视频编码 */
const BROWSER_VIDEO_CODEC = /^(h264|vp8|vp9|av1|theora)$/i;
/** 支持无损拷贝进 fMP4 HLS 直出的视频编码（HEVC + H.264） */
const DIRECT_REMUX_VIDEO_CODEC = /^(hevc|h265|h264|avc1?)$/i;

/**
 * 播放转封装 / 转码（ffmpeg）。
 *
 * 关键取舍：**输入走 pipe，只喂「已下载的字节」**。
 *
 * qBittorrent 默认预分配，磁盘上的文件大小一开始就是整集大小，直接把路径丢给
 * ffmpeg 会把未下载的空洞当成有效数据（花屏）甚至一路读到 EOF 立刻结束。
 * 所以这里按当前已下载字节数截断输入：下载到哪儿就转封装到哪儿，前端播放器
 * 缓冲耗尽后重试，下一次请求能多转一段 —— 这就是 mkv 的「边下边播」。
 */
@Injectable()
export class MediaTranscodeService {
  private readonly logger = new Logger(MediaTranscodeService.name);
  private available: boolean | null = null;
  private encoder: string | null = null;

  isEnabled(): boolean {
    return transcodeConfig.enabled;
  }

  /** ffmpeg 是否可用（结果缓存；只在首次真正需要时探测） */
  checkAvailable(): boolean {
    if (!this.isEnabled()) return false;
    if (this.available != null) return this.available;
    try {
      const res = spawnSync(transcodeConfig.ffmpegPath, ['-version'], {
        timeout: 5000,
      });
      this.available = res.status === 0;
      if (!this.available) {
        this.logger.warn(
          `ffmpeg 不可用（${transcodeConfig.ffmpegPath}），mkv/HEVC 资源无法转封装`,
        );
      }
    } catch {
      this.available = false;
    }
    return this.available;
  }

  /** 是否是浏览器不认的容器（需要转封装） */
  needsRemux(fileName: string): boolean {
    return REMUX_CONTAINER.test(fileName || '');
  }

  /** 视频编码是否浏览器可能不支持（HEVC / MPEG-2 / VC-1 等） */
  needsVideoTranscode(codec?: string): boolean {
    if (!codec) return false;
    return !BROWSER_VIDEO_CODEC.test(codec);
  }

  /** 视频编码是否支持无损封装进 fMP4 HLS 直出（HEVC / H.264） */
  supportsDirectRemux(probed?: ProbedMedia | null): boolean {
    if (!probed?.videoCodec) return false;
    return DIRECT_REMUX_VIDEO_CODEC.test(probed.videoCodec);
  }

  /**
   * 极速扫描 MP4 顶层 box 顺序，判断 `moov` 索引是否在片尾（非 faststart）：
   * - 仅读顶层 box 头（每次 16 字节，最多 32 个 box，耗时 <0.5ms）；
   * - `moov` 先于 `mdat` 返回 `'head'`，`mdat` 先于 `moov` 返回 `'tail'`（下载未完成前浏览器无法边下边播）。
   */
  inspectMp4MoovPosition(filePath: string): 'head' | 'tail' | 'unknown' {
    if (!filePath || !/\.(mp4|m4v)$/i.test(filePath)) return 'unknown';
    let fd: number | null = null;
    try {
      const st = statSync(filePath);
      if (!st.isFile() || st.size < 16) return 'unknown';
      fd = openSync(filePath, 'r');
      const hdr = Buffer.alloc(16);
      let pos = 0;
      let sawFtyp = false;
      for (let i = 0; i < 32 && pos + 8 <= st.size; i++) {
        const read = readSync(fd, hdr, 0, Math.min(16, st.size - pos), pos);
        if (read < 8) break;
        let boxSize = hdr.readUInt32BE(0);
        const boxType = hdr.toString('ascii', 4, 8);
        if (boxSize === 1) {
          if (read < 16) break;
          boxSize = Number(hdr.readBigUInt64BE(8));
        } else if (boxSize === 0) {
          boxSize = st.size - pos;
        }
        if (!Number.isFinite(boxSize) || boxSize < 8) break;
        if (boxType === 'ftyp') sawFtyp = true;
        if (boxType === 'moov') return 'head';
        if (boxType === 'mdat') return sawFtyp ? 'tail' : 'unknown';
        pos += boxSize;
      }
      return 'unknown';
    } catch {
      return 'unknown';
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          /* ignore */
        }
      }
    }
  }

  /**
   * 按媒体文件生成稳定的共享缓存键（跨房间 / 跨会话复用，空间换时间）：
   * - BT 种子优先用 `bt-<infoHash>-<fileIndex>`；
   * - 非 BT 本地文件回退路径 + 体积短哈希；
   * - 兜底使用 sessionId。
   */
  buildMediaCacheKey(opts: {
    sessionId: string;
    infoHash?: string | null;
    fileIndex?: number | null;
    localPath?: string | null;
    sizeBytes?: number | string | null;
  }): string {
    const hash = String(opts.infoHash || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    if (hash) {
      const idx =
        typeof opts.fileIndex === 'number' && opts.fileIndex >= 0
          ? opts.fileIndex
          : 0;
      return `bt-${hash}-${idx}`;
    }
    if (opts.localPath) {
      const digest = createHash('sha1')
        .update(`${opts.localPath}:${opts.sizeBytes || 0}`)
        .digest('hex')
        .slice(0, 20);
      return `file-${digest}`;
    }
    return opts.sessionId;
  }

  /**
   * 读取媒体信息。
   *
   * 下载中的文件可能不完整（缺少结尾的 cues），ffprobe 仍能读出头部编码信息；
   * 失败返回 null，由调用方按「先 copy 试试」处理。
   */
  probe(filePath: string): ProbedMedia | null {
    if (!this.checkProbe()) return null;
    try {
      const res = spawnSync(
        transcodeConfig.ffprobePath,
        [
          '-v',
          'error',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          filePath,
        ],
        { timeout: 8000, maxBuffer: 8 * 1024 * 1024 },
      );
      if (res.status !== 0 || !res.stdout) return null;
      const parsed = JSON.parse(res.stdout.toString()) as {
        format?: { format_name?: string; duration?: string };
        streams?: Array<{
          index?: number;
          codec_type?: string;
          codec_name?: string;
          profile?: string;
          level?: number;
          pix_fmt?: string;
          channels?: number;
          width?: number;
          height?: number;
          tags?: { language?: string; title?: string };
        }>;
      };
      const streams = parsed.streams || [];
      const video = streams.find((s) => s.codec_type === 'video');
      const audio = streams.find((s) => s.codec_type === 'audio');
      const graphicSub = /pgs|dvd_subtitle|dvb_subtitle|xsub/i;
      const subtitleTracks: SubtitleTrack[] = streams
        .filter((s) => s.codec_type === 'subtitle')
        .map((s, i) => ({
          index: typeof s.index === 'number' ? s.index : i,
          codec: s.codec_name || '',
          language: s.tags?.language || '',
          title: s.tags?.title || '',
          convertible: !graphicSub.test(s.codec_name || ''),
        }));
      return {
        formatName: parsed.format?.format_name || '',
        videoCodec: video?.codec_name || '',
        videoProfile: video?.profile || '',
        videoLevel: typeof video?.level === 'number' ? video.level : 0,
        videoPixFmt: video?.pix_fmt || '',
        audioCodec: audio?.codec_name || '',
        audioChannels: typeof audio?.channels === 'number' ? audio.channels : 0,
        width: video?.width || 0,
        height: video?.height || 0,
        durationSec: Number(parsed.format?.duration || 0),
        subtitleTracks,
      };
    } catch (e) {
      this.logger.debug(
        `ffprobe 失败: ${e instanceof Error ? e.message : String(e)}`,
      );
      return null;
    }
  }

  /**
   * 把本地文件的 `[0, availBytes)` 转成 frag-mp4 流。
   *
   * @param filePath   本地视频路径
   * @param availBytes 已下载字节数（必须 > 0）
   * @param probed     可选：已探测的编码信息，用来决定 copy 还是转码
   * @param forceTranscode 强制转码（比如浏览器不支持 HEVC）
   */
  openFmp4Stream(
    filePath: string,
    availBytes: number,
    probed?: ProbedMedia | null,
    forceTranscode = false,
  ): NodeJS.ReadableStream {
    if (!this.checkAvailable()) {
      throw new ServiceUnavailableException(
        '服务器未安装 ffmpeg，无法播放 mkv/HEVC 资源，请换 mp4 源',
      );
    }
    if (!Number.isFinite(availBytes) || availBytes < 1024 * 512) {
      throw new ServiceUnavailableException('缓冲不足，请稍候');
    }

    const transcodeVideo =
      forceTranscode || this.needsVideoTranscode(probed?.videoCodec);
    const copyVideo = !transcodeVideo;
    // HEVC 用 copy 时必须打 hvc1，否则 Safari/部分 Chrome 不认
    const isHevc = /^(hevc|h265)$/i.test(probed?.videoCodec || '');

    const args: string[] = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-fflags',
      '+genpts',
      '-i',
      'pipe:0',
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
    ];

    if (copyVideo) {
      args.push('-c:v', 'copy');
      if (isHevc) args.push('-tag:v', 'hvc1');
    } else {
      args.push(...this.videoEncodeArgs());
    }

    if (/^(aac|mp3)$/i.test(probed?.audioCodec || '')) {
      args.push('-c:a', 'copy');
    } else {
      args.push('-c:a', 'aac', '-b:a', '160k', '-ac', '2');
    }

    args.push(
      '-movflags',
      'frag_keyframe+empty_moov+default_base_moof',
      '-f',
      'mp4',
      'pipe:1',
    );

    this.logger.log(
      `fMP4 ${copyVideo ? 'remux' : 'transcode'} ${
        probed?.videoCodec || '?'
      } avail=${(availBytes / 1048576).toFixed(1)}MB`,
    );

    const ff = spawn(transcodeConfig.ffmpegPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const input = createReadStream(filePath, { start: 0, end: availBytes - 1 });
    input.on('error', (e) => {
      this.logger.debug(`转封装输入读取失败: ${e.message}`);
      ff.kill('SIGKILL');
    });
    // ffmpeg 提前退出时写端会 EPIPE，属正常（例如探测到不完整数据）
    ff.stdin.on('error', () => undefined);
    input.pipe(ff.stdin);

    let stderrTail = '';
    ff.stderr.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-800);
    });
    ff.on('exit', (code) => {
      if (code && code !== 0) {
        this.logger.debug(`ffmpeg exit ${code}: ${stderrTail}`);
      }
    });

    const stream = ff.stdout as unknown as Readable;
    // 浏览器断开/取消时，别把转码进程留在后台跑
    stream.on('close', () => {
      if (!ff.killed) ff.kill('SIGKILL');
      input.destroy();
    });
    stream.on('error', () => {
      if (!ff.killed) ff.kill('SIGKILL');
      input.destroy();
    });
    return stream;
  }

  private checkProbe(): boolean {
    if (!this.checkAvailable()) return false;
    try {
      const res = spawnSync(transcodeConfig.ffprobePath, ['-version'], {
        timeout: 5000,
      });
      return res.status === 0;
    } catch {
      return false;
    }
  }

  /** 归一化清晰度参数；未传或非法时回退服务器默认档位 */
  normalizeQuality(
    raw?: string | null,
    encoder = this.pickVideoEncoder(),
    cpuCores = Math.max(1, cpus().length || 1),
  ): TranscodeQuality {
    const v = String(raw || '')
      .trim()
      .toLowerCase();
    if (v === 'remux' || v === 'direct') return 'remux';
    if (v === 'source' || v === 'original' || v === '1080p') return 'source';
    if (v === '720p' || v === '720') return '720p';
    if (v === '480p' || v === '480') return '480p';
    return this.defaultQuality(encoder, cpuCores);
  }

  /**
   * 默认推荐清晰度：
   * - 显式配了 `PLAYBACK_TRANSCODE_MAX_HEIGHT=0` 时默认 `source`（原画）；
   * - 2 核以下软解默认推荐 `720p`（用户仍可随时手动切回原画或 480p）；
   * - 硬件编码器或 4 核以上默认 `source`。
   */
  defaultQuality(
    encoder = this.pickVideoEncoder(),
    cpuCores = Math.max(1, cpus().length || 1),
  ): TranscodeQuality {
    const h = this.resolveMaxHeight(encoder, cpuCores);
    if (h > 0 && h <= 480) return '480p';
    if (h > 0 && h <= 720) return '720p';
    return 'source';
  }

  /** 根据片源分辨率生成可选清晰度列表（只提供原画与低于原画的档位，不放大） */
  availableQualities(probed?: ProbedMedia | null): TranscodeQualityOption[] {
    const srcH = probed?.height || 0;
    const list: TranscodeQualityOption[] = [
      {
        key: 'source',
        label: srcH > 0 ? `原画 ${srcH}p` : '原画',
        height: srcH,
      },
    ];
    if (!srcH || srcH > 720) {
      list.push({ key: '720p', label: '高清 720p', height: 720 });
    }
    if (!srcH || srcH > 480) {
      list.push({ key: '480p', label: '流畅 480p', height: 480 });
    }
    return list;
  }

  /** 清晰度档位对应的目标最大高度（0 = 保持原分辨率） */
  qualityToMaxHeight(
    quality?: TranscodeQuality,
    encoder = this.pickVideoEncoder(),
    cpuCores = Math.max(1, cpus().length || 1),
  ): number {
    if (quality === 'remux' || quality === 'source') return 0;
    if (quality === '720p') return 720;
    if (quality === '480p') return 480;
    return this.resolveMaxHeight(encoder, cpuCores);
  }

  /** 清晰度档位对应的码率上限（480p 额外压低码率进一步降带宽，原画与 720p 尊重环境上限） */
  private resolveMaxBitrate(quality?: TranscodeQuality): string {
    if (quality === '480p') return '1200k';
    return transcodeConfig.maxBitrate;
  }

  /**
   * 决定默认转码最大输出高度（像素；0 = 保持原分辨率）：
   * - 显式配置了 `PLAYBACK_TRANSCODE_MAX_HEIGHT` 时以配置为准；
   * - 未配置时，2 核及以下机器走软件 `libx264` 自动推荐 720p（像素量降 2.25x，防 2C2G 持续满载限频）；
   * - 硬件编码器或 4 核及以上机器默认保持原分辨率。
   */
  resolveMaxHeight(
    encoder = this.pickVideoEncoder(),
    cpuCores = Math.max(1, cpus().length || 1),
  ): number {
    if (transcodeConfig.maxHeight !== null) {
      return transcodeConfig.maxHeight;
    }
    if (encoder === 'libx264' && cpuCores <= 2) {
      return 720;
    }
    return 0;
  }

  /** 按需限高缩放滤镜（只缩小不放大，保持偶数宽高与原比例；ffmpeg 滤镜内逗号须转义） */
  buildScaleFilterArgs(
    probed?: ProbedMedia | null,
    encoder = this.pickVideoEncoder(),
    quality?: TranscodeQuality,
  ): string[] {
    const maxH = this.qualityToMaxHeight(quality, encoder);
    if (maxH <= 0) return [];
    if (probed?.height && probed.height <= maxH) return [];
    return ['-vf', `scale=-2:trunc(min(${maxH}\\,ih)/2)*2:flags=fast_bilinear`];
  }

  /** 计算单个 ffmpeg 进程应使用的线程数，避免多进程多线程争抢 vCPU */
  private resolveThreads(cpuCores = Math.max(1, cpus().length || 1)): number {
    const concurrency = Math.max(1, transcodeConfig.concurrency);
    return Math.max(1, Math.floor(cpuCores / concurrency));
  }

  /** H.264 编码参数（硬件优先，回落 libx264） */
  private videoEncodeArgs(
    encoder = this.pickVideoEncoder(),
    quality?: TranscodeQuality,
  ): string[] {
    const bitrate = this.resolveMaxBitrate(quality);
    if (encoder === 'h264_videotoolbox') {
      return [
        '-c:v',
        encoder,
        '-allow_sw',
        '1',
        '-b:v',
        bitrate,
        '-pix_fmt',
        'yuv420p',
      ];
    }
    if (encoder === 'h264_nvenc') {
      return [
        '-c:v',
        encoder,
        '-preset',
        'p4',
        '-b:v',
        bitrate,
        '-pix_fmt',
        'yuv420p',
      ];
    }
    if (encoder === 'h264_qsv') {
      return ['-c:v', encoder, '-b:v', bitrate, '-pix_fmt', 'yuv420p'];
    }
    const preset =
      quality === 'source'
        ? transcodeConfig.sourcePreset
        : transcodeConfig.preset;
    return [
      '-c:v',
      'libx264',
      '-preset',
      preset,
      '-crf',
      String(transcodeConfig.crf),
      '-maxrate',
      bitrate,
      '-bufsize',
      quality === '480p' ? '2400k' : '6M',
      '-threads',
      String(this.resolveThreads()),
      '-pix_fmt',
      'yuv420p',
    ];
  }

  /**
   * 整集零转码封装为 fMP4 HLS（`init.mp4` + 关键帧对齐 `.m4s` + `index.m3u8`）。
   *
   * 仅做流拷贝（`-c:v copy`），2C2G 上 24 分钟 1080p HEVC-10bit 实测仅耗时 ~2.7 秒；
   * 音频为双声道 AAC/MP3 时直拷，其余（FLAC/Opus/5.1 等）极速转为双声道 AAC 保浏览器兼容。
   * 全部文件先落临时目录，最后原子移动 `index.m3u8` 作为整集完成标记。
   */
  async remuxToFmp4Hls(
    filePath: string,
    probed: ProbedMedia | null,
    outDir: string,
  ): Promise<void> {
    if (!this.checkAvailable()) {
      throw new ServiceUnavailableException(
        '服务器未安装 ffmpeg，无法封装直出流',
      );
    }
    mkdirSync(outDir, { recursive: true });
    this.touchDir(dirname(outDir));

    const stagingDir = join(
      outDir,
      `.remux-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    );
    mkdirSync(stagingDir, { recursive: true });

    const isHevc = /^(hevc|h265)$/i.test(probed?.videoCodec || '');
    const copyAudio =
      /^(aac|mp3)$/i.test(probed?.audioCodec || '') &&
      (!probed?.audioChannels || probed.audioChannels <= 2);

    const args: string[] = [
      '-hide_banner',
      '-y',
      '-loglevel',
      'error',
      '-i',
      filePath,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-c:v',
      'copy',
    ];
    if (isHevc) {
      args.push('-tag:v', 'hvc1');
    }
    if (copyAudio) {
      args.push('-c:a', 'copy');
    } else {
      args.push('-c:a', 'aac', '-b:a', '128k', '-ac', '2');
    }
    args.push(
      '-f',
      'hls',
      '-hls_time',
      String(transcodeConfig.segmentSeconds),
      '-hls_list_size',
      '0',
      '-hls_playlist_type',
      'vod',
      '-hls_segment_type',
      'fmp4',
      '-hls_fmp4_init_filename',
      'init.mp4',
      '-hls_segment_filename',
      join(stagingDir, '%d.m4s'),
      join(stagingDir, 'index.m3u8'),
    );

    try {
      const t0 = Date.now();
      await this.runFfmpeg(args);
      const files = readdirSync(stagingDir);
      for (const name of files) {
        if (name === 'index.m3u8') continue;
        if (!/^(init\.mp4|\d+\.m4s)$/.test(name)) continue;
        renameSync(join(stagingDir, name), join(outDir, name));
      }
      const stagedM3u8 = join(stagingDir, 'index.m3u8');
      if (!existsSync(stagedM3u8)) {
        throw new Error('ffmpeg fMP4 封装未产出 index.m3u8');
      }
      // index.m3u8 最后落盘，作为「整集直出缓存就绪」的原子标记
      renameSync(stagedM3u8, join(outDir, 'index.m3u8'));
      this.touchDir(dirname(outDir));
      this.logger.log(`fMP4 HLS remux 完成 (${Date.now() - t0}ms): ${outDir}`);
    } finally {
      try {
        rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * 连续单进程转码 HLS 分片（Jellyfin 风格 `-f hls -hls_flags temp_file`）：
   * - `totalDurationSec` 省略时一路连续转码至片尾，省去按批启停与 HEVC 长 GOP 重复回溯解码；
   * - `-hls_flags temp_file` 让每片完成后原子落盘，通过 `onSegmentReady` 立刻释放等待中的 HTTP 请求；
   * - 支持 `AbortSignal`：切清晰度或大幅拖动时立即中止旧进程，已落盘的分片全部保留复用。
   */
  async transcodeSegmentBatch(opts: BatchTranscodeOptions): Promise<number[]> {
    if (!this.checkAvailable()) {
      throw new ServiceUnavailableException(
        '服务器未安装 ffmpeg，无法播放 mkv/HEVC 资源，请换 mp4 源',
      );
    }
    const {
      filePath,
      startIndex,
      segmentCount,
      startSec,
      totalDurationSec,
      segmentSec,
      probed,
      outDir,
      quality,
      onSegmentReady,
      signal,
    } = opts;

    mkdirSync(outDir, { recursive: true });
    this.touchDir(dirname(outDir));
    const stagingDir = join(
      outDir,
      `.batch-${startIndex}-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 6)}`,
    );
    mkdirSync(stagingDir, { recursive: true });

    const encoder = this.pickVideoEncoder();
    const safeStart = Math.max(0, startSec);
    const args: string[] = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      String(safeStart),
      '-i',
      filePath,
    ];
    if (typeof totalDurationSec === 'number' && totalDurationSec > 0) {
      args.push('-t', String(totalDurationSec));
    }
    args.push(
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      ...this.buildScaleFilterArgs(probed, encoder, quality),
      ...this.videoEncodeArgs(encoder, quality),
    );

    if (encoder === 'libx264') {
      args.push('-sc_threshold', '0', '-x264-params', 'scenecut=0');
    }
    args.push(
      '-force_key_frames',
      `expr:gte(t,n_forced*${segmentSec})`,
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-ac',
      '2',
      '-output_ts_offset',
      String(safeStart),
      '-f',
      'hls',
      '-hls_time',
      String(segmentSec),
      '-hls_list_size',
      '0',
      '-hls_flags',
      'temp_file',
      '-start_number',
      String(startIndex),
      '-hls_segment_filename',
      join(stagingDir, '%d.ts'),
      join(stagingDir, 'index.m3u8'),
    );

    const emitted = new Set<number>();
    const endExclusive = startIndex + segmentCount;

    const flushReadySegments = () => {
      let names: string[];
      try {
        names = readdirSync(stagingDir);
      } catch {
        return;
      }
      const readyIndices: number[] = [];
      for (const name of names) {
        // -hls_flags temp_file 写入期间为 .ts.tmp，仅正式改名为 <idx>.ts 后才视为完整
        const m = /^(\d+)\.ts$/.exec(name);
        if (!m) continue;
        const idx = Number(m[1]);
        if (idx < startIndex || idx >= endExclusive || emitted.has(idx)) {
          continue;
        }
        readyIndices.push(idx);
      }
      readyIndices.sort((a, b) => a - b);
      for (const idx of readyIndices) {
        const staged = join(stagingDir, `${idx}.ts`);
        const finalPath = join(outDir, `${idx}.ts`);
        try {
          if (existsSync(finalPath)) {
            rmSync(staged, { force: true });
          } else {
            renameSync(staged, finalPath);
          }
          emitted.add(idx);
          onSegmentReady(idx, finalPath);
        } catch {
          /* 若此刻正在竞争重命名，留待下轮扫描 */
        }
      }
    };

    try {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error('transcode batch aborted'));
          return;
        }

        const ff = spawn(transcodeConfig.ffmpegPath, args, {
          stdio: ['ignore', 'ignore', 'pipe'],
        });
        let err = '';
        let aborted = false;

        const pollTimer = setInterval(flushReadySegments, 120);
        const cleanupListeners = () => {
          clearInterval(pollTimer);
          signal?.removeEventListener('abort', onAbort);
        };

        const onAbort = () => {
          aborted = true;
          flushReadySegments();
          try {
            if (!ff.killed) ff.kill('SIGKILL');
          } catch {
            /* ignore */
          }
        };
        signal?.addEventListener('abort', onAbort, { once: true });

        ff.stderr.on('data', (chunk: Buffer) => {
          err = (err + chunk.toString()).slice(-600);
        });
        ff.on('error', (e) => {
          cleanupListeners();
          flushReadySegments();
          reject(e);
        });
        ff.on('exit', (code) => {
          cleanupListeners();
          flushReadySegments();
          if (aborted) {
            reject(new Error('transcode batch aborted'));
          } else if (code === 0) {
            resolve();
          } else {
            reject(new Error(`ffmpeg 批量转码失败 (${code}): ${err}`));
          }
        });
      });

      return Array.from(emitted).sort((a, b) => a - b);
    } finally {
      try {
        rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * 转码单个 HLS 分片到磁盘（单分片直出 / 批量兜底路径）。
   *
   * `-ss` 放在 `-i` 前做**输入侧精确 seek**：每段都从指定时间点重新编码，
   * 段时长稳定在 `durationSec`，播放器按 EXTINF 拼接就不漂移。
   */
  async transcodeSegment(
    filePath: string,
    startSec: number,
    durationSec: number,
    probed: ProbedMedia | null,
    outPath: string,
    quality?: TranscodeQuality,
  ): Promise<void> {
    if (!this.checkAvailable()) {
      throw new ServiceUnavailableException(
        '服务器未安装 ffmpeg，无法播放 mkv/HEVC 资源，请换 mp4 源',
      );
    }
    mkdirSync(dirname(outPath), { recursive: true });
    this.touchDir(dirname(dirname(outPath)));
    const tmp = `${outPath}.part`;
    const encoder = this.pickVideoEncoder();

    const args = [
      '-hide_banner',
      '-y',
      '-loglevel',
      'error',
      '-ss',
      String(Math.max(0, startSec)),
      '-t',
      String(durationSec),
      // 保留原始时间戳：hls.js 依赖连续 PTS 拼接相邻分片，每段从 0 计时会在段尾卡住
      '-copyts',
      '-i',
      filePath,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      ...this.buildScaleFilterArgs(probed, encoder, quality),
      ...this.videoEncodeArgs(encoder, quality),
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-ac',
      '2',
      '-avoid_negative_ts',
      'disabled',
      '-f',
      'mpegts',
      tmp,
    ];

    try {
      await new Promise<void>((resolve, reject) => {
        const ff = spawn(transcodeConfig.ffmpegPath, args, {
          stdio: ['ignore', 'ignore', 'pipe'],
        });
        let err = '';
        ff.stderr.on('data', (chunk: Buffer) => {
          err = (err + chunk.toString()).slice(-600);
        });
        ff.on('error', reject);
        ff.on('exit', (code) => {
          if (code === 0) resolve();
          else reject(new Error(`ffmpeg 分片转码失败 (${code}): ${err}`));
        });
      });

      renameSync(tmp, outPath);
    } catch (e) {
      try {
        rmSync(tmp, { force: true });
      } catch {
        /* ignore */
      }
      throw e;
    }
  }

  /**
   * 提取内嵌字幕轨并转成 WebVTT。
   *
   * ASS 会丢掉样式/字体（ffmpeg 的 webvtt 只保留对白）——这是刻意的：
   * 浏览器原生字幕只认 VTT，保留样式要引入 libass，代价太大。
   */
  async extractSubtitleVtt(
    filePath: string,
    streamIndex: number,
    outPath: string,
  ): Promise<void> {
    if (!this.checkAvailable()) {
      throw new ServiceUnavailableException(
        '服务器未安装 ffmpeg，无法提取内嵌字幕',
      );
    }
    mkdirSync(dirname(outPath), { recursive: true });
    const tmp = `${outPath}.part`;
    try {
      await this.runFfmpeg([
        '-hide_banner',
        '-y',
        '-loglevel',
        'error',
        '-i',
        filePath,
        '-map',
        `0:${streamIndex}`,
        '-c:s',
        'webvtt',
        '-f',
        'webvtt',
        tmp,
      ]);
      // 双语字幕（ASS 里原文/译文各一条 Dialogue）转出来是同一时刻的多个 cue，
      // 浏览器会把它们叠在同一行 —— 合并成一条多行 cue，才能上下两行正常显示
      try {
        const raw = readFileSync(tmp, 'utf8');
        writeFileSync(tmp, this.normalizeVtt(raw), 'utf8');
      } catch {
        /* 后处理失败就用 ffmpeg 原样输出 */
      }
      renameSync(tmp, outPath);
    } catch (e) {
      try {
        rmSync(tmp, { force: true });
      } catch {
        /* ignore */
      }
      throw e;
    }
  }

  /** 合并「开始时间相同」的相邻 cue（双语字幕），其余内容原样保留 */
  private normalizeVtt(raw: string): string {
    const lines = raw.replace(/\r\n/g, '\n').split('\n');
    const head: string[] = [];
    let i = 0;
    while (i < lines.length && lines[i].trim() !== '') head.push(lines[i++]);
    while (i < lines.length && lines[i].trim() === '') i++;

    const timeRe =
      /^(\d{2}:\d{2}:\d{2}\.\d{3}|\d{2}:\d{2}\.\d{3})\s+-->\s+(\d{2}:\d{2}:\d{2}\.\d{3}|\d{2}:\d{2}\.\d{3})/;
    type Block = { start: string; end: string; text: string[] };
    const blocks: Block[] = [];

    while (i < lines.length) {
      const timeLine = lines[i++];
      const m = timeRe.exec(timeLine);
      if (!m) {
        // 非标准块（NOTE/STYLE 等）：原样塞回去
        blocks.push({ start: timeLine, end: '', text: [] });
        while (i < lines.length && lines[i].trim() !== '')
          blocks[blocks.length - 1].text.push(lines[i++]);
        while (i < lines.length && lines[i].trim() === '') i++;
        continue;
      }
      const text: string[] = [];
      while (i < lines.length && lines[i].trim() !== '') text.push(lines[i++]);
      while (i < lines.length && lines[i].trim() === '') i++;

      const last = blocks[blocks.length - 1];
      if (last && last.end && last.start === m[1]) {
        last.text.push(...text);
        last.end = m[2];
      } else {
        blocks.push({ start: m[1], end: m[2], text });
      }
    }

    const body = blocks.map((b) =>
      b.end
        ? `${b.start} --> ${b.end}\n${b.text.join('\n')}`
        : `${b.start}\n${b.text.join('\n')}`,
    );
    return [head.join('\n'), ...body].join('\n\n') + '\n';
  }

  /** 跑一次 ffmpeg，等它退出（失败抛错并带上 stderr 尾部） */
  private runFfmpeg(args: string[]): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const ff = spawn(transcodeConfig.ffmpegPath, args, {
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let err = '';
      ff.stderr.on('data', (chunk: Buffer) => {
        err = (err + chunk.toString()).slice(-600);
      });
      ff.on('error', reject);
      ff.on('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg 失败 (${code}): ${err}`));
      });
    });
  }

  /** 某个媒体的分片缓存目录（传 quality 时按清晰度隔离子目录，字幕放媒体根目录共用） */
  segmentDir(cacheKey: string, quality?: TranscodeQuality): string {
    const root =
      transcodeConfig.hlsCacheDir || join(tmpdir(), 'anime-chat-hls');
    return quality ? join(root, cacheKey, quality) : join(root, cacheKey);
  }

  /** 刷新媒体缓存目录 mtime（供缓存命中时续期 LRU，防止正在播放的剧集被淘汰） */
  touchMediaCache(cacheKey: string): void {
    this.touchDir(this.segmentDir(cacheKey));
  }

  /** 刷新会话缓存目录 mtime，避免子目录写入后外层会话目录被 TTL/LRU 误清理 */
  private touchDir(dir: string) {
    try {
      const now = new Date();
      utimesSync(dir, now, now);
    } catch {
      /* ignore */
    }
  }

  /** 递归计算单个媒体缓存目录占用字节数 */
  private dirSizeBytes(dir: string, depth = 0): number {
    if (depth > 3) return 0;
    let total = 0;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return 0;
    }
    for (const name of entries) {
      const p = join(dir, name);
      try {
        const st = statSync(p);
        if (st.isDirectory()) total += this.dirSizeBytes(p, depth + 1);
        else if (st.isFile()) total += st.size;
      } catch {
        /* ignore */
      }
    }
    return total;
  }

  /**
   * 清理过期与超容量的分片缓存（TTL + LRU 磁盘配额双保险）：
   * 1. 先按 `hlsCacheTtlHours`（默认 24 小时）清理过期目录；
   * 2. 若剩余总占用仍超 `hlsCacheMaxMb`（默认 3072 MB = 3 GB），按目录 `mtime` 从旧到新 LRU 淘汰
   *    （最近 60s 内活跃访问的目录跳过，避免误删当前正在播的番剧）。
   */
  cleanupSegmentCache(): void {
    const root =
      transcodeConfig.hlsCacheDir || join(tmpdir(), 'anime-chat-hls');
    try {
      if (!existsSync(root)) return;
      const ttl = transcodeConfig.hlsCacheTtlHours * 3600 * 1000;
      const maxBytes =
        Math.max(256, transcodeConfig.hlsCacheMaxMb) * 1024 * 1024;
      const now = Date.now();
      const kept: Array<{ dir: string; mtimeMs: number; size: number }> = [];

      for (const name of readdirSync(root)) {
        const dir = join(root, name);
        try {
          const st = statSync(dir);
          if (!st.isDirectory()) continue;
          if (now - st.mtimeMs > ttl) {
            rmSync(dir, { recursive: true, force: true });
            continue;
          }
          kept.push({
            dir,
            mtimeMs: st.mtimeMs,
            size: this.dirSizeBytes(dir),
          });
        } catch {
          /* 单个目录失败不影响其它 */
        }
      }

      let totalBytes = kept.reduce((sum, item) => sum + item.size, 0);
      if (totalBytes <= maxBytes) return;

      kept.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const item of kept) {
        if (totalBytes <= maxBytes) break;
        // 保护 60 秒内活跃读写的剧集不被淘汰
        if (now - item.mtimeMs < 60_000) continue;
        try {
          rmSync(item.dir, { recursive: true, force: true });
          totalBytes -= item.size;
          this.logger.log(
            `HLS 缓存 LRU 淘汰: ${item.dir} (${(item.size / 1048576).toFixed(
              1,
            )} MB)`,
          );
        } catch {
          /* ignore */
        }
      }
    } catch (e) {
      this.logger.debug(
        `HLS 缓存清理失败: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /** 选一个可用的 H.264 编码器：显式配置 > 硬件 > libx264 */
  private pickVideoEncoder(): string {
    if (this.encoder) return this.encoder;
    const configured = transcodeConfig.videoEncoder;
    if (configured && configured !== 'auto') {
      this.encoder = configured;
      return this.encoder;
    }
    const candidates = [
      'h264_videotoolbox',
      'h264_nvenc',
      'h264_qsv',
      'h264_amf',
    ];
    let encoders = '';
    try {
      const res = spawnSync(
        transcodeConfig.ffmpegPath,
        ['-hide_banner', '-encoders'],
        { timeout: 5000 },
      );
      encoders = res.stdout?.toString() || '';
    } catch {
      encoders = '';
    }
    this.encoder =
      candidates.find((name) => encoders.includes(name)) || 'libx264';
    this.logger.log(`转码编码器: ${this.encoder}`);
    return this.encoder;
  }
}
