import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { transcodeConfig } from '../core/config/config';
import { MediaTranscodeService, ProbedMedia } from './media-transcode.service';
import { PlaybackService } from './playback.service';

describe('HLS transcode & playback smoothness optimizations', () => {
  const originalConfig = { ...transcodeConfig };

  afterEach(() => {
    Object.assign(transcodeConfig, originalConfig);
    jest.restoreAllMocks();
  });

  describe('MediaTranscodeService scaling policy', () => {
    it('auto-caps to 720p for libx264 on <=2 CPU cores and keeps native height otherwise', () => {
      transcodeConfig.maxHeight = null;
      const svc = new MediaTranscodeService();

      expect(svc.resolveMaxHeight('libx264', 2)).toBe(720);
      expect(svc.resolveMaxHeight('libx264', 1)).toBe(720);
      expect(svc.resolveMaxHeight('libx264', 4)).toBe(0);
      expect(svc.resolveMaxHeight('h264_videotoolbox', 2)).toBe(0);
      expect(svc.resolveMaxHeight('h264_nvenc', 2)).toBe(0);
    });

    it('honors explicit PLAYBACK_TRANSCODE_MAX_HEIGHT override and never upscales', () => {
      const svc = new MediaTranscodeService();
      transcodeConfig.maxHeight = 720;

      const probed1080: ProbedMedia = {
        formatName: 'matroska',
        videoCodec: 'hevc',
        audioCodec: 'aac',
        width: 1920,
        height: 1080,
        durationSec: 1420,
        subtitleTracks: [],
      };
      const probed720: ProbedMedia = {
        ...probed1080,
        width: 1280,
        height: 720,
      };

      expect(svc.buildScaleFilterArgs(probed1080, 'libx264')).toEqual([
        '-vf',
        'scale=-2:trunc(min(720\\,ih)/2)*2:flags=fast_bilinear',
      ]);
      expect(svc.buildScaleFilterArgs(probed720, 'libx264')).toEqual([]);

      transcodeConfig.maxHeight = 0;
      expect(svc.buildScaleFilterArgs(probed1080, 'libx264')).toEqual([]);
    });

    it('lets user quality choice override default cap and builds non-upscaling options', () => {
      const svc = new MediaTranscodeService();
      transcodeConfig.maxHeight = null;

      const probed1080: ProbedMedia = {
        formatName: 'matroska',
        videoCodec: 'hevc',
        audioCodec: 'aac',
        width: 1920,
        height: 1080,
        durationSec: 1420,
        subtitleTracks: [],
      };
      const probed720: ProbedMedia = {
        ...probed1080,
        width: 1280,
        height: 720,
      };

      // 2 核默认推荐 720p，但用户显式选 source（原画）时不缩放
      expect(svc.defaultQuality('libx264', 2)).toBe('720p');
      expect(svc.defaultQuality('libx264', 4)).toBe('source');
      expect(svc.normalizeQuality('source', 'libx264', 2)).toBe('source');
      expect(svc.normalizeQuality('480p', 'libx264', 4)).toBe('480p');
      expect(svc.normalizeQuality(undefined, 'libx264', 2)).toBe('720p');

      expect(svc.buildScaleFilterArgs(probed1080, 'libx264', 'source')).toEqual(
        [],
      );
      expect(svc.buildScaleFilterArgs(probed1080, 'libx264', '720p')).toEqual([
        '-vf',
        'scale=-2:trunc(min(720\\,ih)/2)*2:flags=fast_bilinear',
      ]);
      expect(svc.buildScaleFilterArgs(probed1080, 'libx264', '480p')).toEqual([
        '-vf',
        'scale=-2:trunc(min(480\\,ih)/2)*2:flags=fast_bilinear',
      ]);

      expect(svc.availableQualities(probed1080).map((q) => q.key)).toEqual([
        'source',
        '720p',
        '480p',
      ]);
      expect(svc.availableQualities(probed720).map((q) => q.key)).toEqual([
        'source',
        '480p',
      ]);
    });

    it('produces a valid ffmpeg filtergraph expression for 720p and 480p when ffmpeg is installed', () => {
      const svc = new MediaTranscodeService();
      if (!svc.checkAvailable()) return;

      const probed1080: ProbedMedia = {
        formatName: 'matroska',
        videoCodec: 'hevc',
        audioCodec: 'aac',
        width: 1920,
        height: 1080,
        durationSec: 10,
        subtitleTracks: [],
      };

      for (const quality of ['720p', '480p'] as const) {
        const filterArgs = svc.buildScaleFilterArgs(
          probed1080,
          'libx264',
          quality,
        );
        const res = spawnSync(
          transcodeConfig.ffmpegPath,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-f',
            'lavfi',
            '-i',
            'testsrc=duration=0.2:size=1920x1080:rate=10',
            ...filterArgs,
            '-f',
            'null',
            '-',
          ],
          { timeout: 10000 },
        );
        expect(res.status).toBe(0);
      }
    });
  });

  describe('PlaybackService batching, fast-path refresh, and urgent preemption', () => {
    let workDir: string;
    let fakeMediaPath: string;
    let segDir: string;

    beforeEach(() => {
      workDir = mkdtempSync(join(tmpdir(), 'anime-chat-hls-spec-'));
      fakeMediaPath = join(workDir, 'episode.mkv');
      writeFileSync(fakeMediaPath, Buffer.alloc(1024 * 600, 1));
      segDir = join(workDir, 'cache');
    });

    afterEach(() => {
      rmSync(workDir, { recursive: true, force: true });
    });

    function createService(overrides?: {
      session?: Record<string, any>;
      transcoder?: Partial<MediaTranscodeService>;
    }) {
      const session = {
        id: 'sess-1',
        user_id: 'u1',
        group_id: 'g1',
        source_uri: 'magnet:?xt=urn:btih:abc',
        info_hash: 'abc',
        file_index: 0,
        file_name: 'episode.mkv',
        local_path: fakeMediaPath,
        status: 'ready',
        progress: 1,
        size_bytes: String(1024 * 600),
        downloaded_bytes: String(1024 * 600),
        ...overrides?.session,
      };

      const sessionRepo = {
        findOne: jest.fn().mockResolvedValue(session),
        save: jest.fn().mockResolvedValue(session),
      };
      const groupRepo = { findOne: jest.fn().mockResolvedValue(null) };
      const groupUserMapRepo = { findOne: jest.fn().mockResolvedValue(null) };
      const qb = {
        isEnabled: jest.fn().mockReturnValue(true),
        getTorrent: jest.fn(),
        getFiles: jest.fn().mockResolvedValue([]),
      };
      const probed: ProbedMedia = {
        formatName: 'matroska',
        videoCodec: 'hevc',
        audioCodec: 'aac',
        width: 1920,
        height: 1080,
        durationSec: 120,
        subtitleTracks: [],
      };
      const transcoder = {
        checkAvailable: jest.fn().mockReturnValue(true),
        probe: jest.fn().mockReturnValue(probed),
        segmentDir: jest.fn((_id: string, quality?: string) =>
          quality ? join(segDir, quality) : segDir,
        ),
        normalizeQuality: jest.fn((raw?: string) => raw || '720p'),
        defaultQuality: jest.fn().mockReturnValue('720p'),
        availableQualities: jest.fn().mockReturnValue([
          { key: 'source', label: '原画 1080p', height: 1080 },
          { key: '720p', label: '高清 720p', height: 720 },
          { key: '480p', label: '流畅 480p', height: 480 },
        ]),
        transcodeSegment: jest.fn(),
        transcodeSegmentBatch: jest.fn(),
        cleanupSegmentCache: jest.fn(),
        ...overrides?.transcoder,
      };

      const svc = new PlaybackService(
        sessionRepo as any,
        groupRepo as any,
        groupUserMapRepo as any,
        qb as any,
        {} as any,
        transcoder as any,
      );

      return { svc, session, sessionRepo, qb, transcoder, probed };
    }

    it('skips qB HTTP and DB writes on getHlsSegment when session is ready and file exists', async () => {
      transcodeConfig.prefetchSegments = 0;
      const { svc, qb, sessionRepo } = createService();
      const qDir = join(segDir, 'source');
      const cachedPath = join(qDir, '3.ts');
      rmSync(segDir, { recursive: true, force: true });
      const { mkdirSync } = await import('fs');
      mkdirSync(qDir, { recursive: true });
      writeFileSync(cachedPath, Buffer.alloc(2048, 7));

      const res = await svc.getHlsSegment('sess-1', 'u1', 3, 'source');

      expect(res.path).toBe(cachedPath);
      expect(res.size).toBe(2048);
      expect(qb.getTorrent).not.toHaveBeenCalled();
      expect(sessionRepo.save).not.toHaveBeenCalled();
    });

    it('isolates segment cache and playlist query by selected quality', async () => {
      transcodeConfig.prefetchSegments = 0;
      const { svc } = createService();

      const m3u8Source = await svc.getHlsPlaylist(
        'sess-1',
        'u1',
        'tok',
        'source',
      );
      const m3u8Low = await svc.getHlsPlaylist('sess-1', 'u1', 'tok', '480p');

      expect(m3u8Source).toContain('/hls/0.ts?token=tok&quality=source');
      expect(m3u8Low).toContain('/hls/0.ts?token=tok&quality=480p');
    });

    it('caps batch count at cached segments, total end, and undownloaded frontier', async () => {
      transcodeConfig.segmentSeconds = 6;
      const { svc, session } = createService();
      const { mkdirSync } = await import('fs');
      mkdirSync(segDir, { recursive: true });
      writeFileSync(join(segDir, '2.ts'), Buffer.alloc(1024));

      // 0 and 1 are uncached, 2 is cached → stops at 2
      expect(svc.computeBatchCount(session as any, 120, 0, 5)).toBe(2);
      // near end of 120s (20 segments: 0..19), starting at 18 → only 2 segments left
      expect(svc.computeBatchCount(session as any, 120, 18, 5)).toBe(2);

      // downloading at 25% of 120s (= 30s = 5 segments: 0..4)
      const dlSession = {
        ...session,
        status: 'downloading',
        downloaded_bytes: String(Math.floor(1024 * 600 * 0.25)),
      };
      // start=3 (18s), 4 (24s), 5 (30s -> downloaded+1=31 >= 30), 6 (36s -> stops)
      expect(svc.computeBatchCount(dlSession as any, 120, 3, 5)).toBe(3);
    });

    it('resolves first segment immediately while batch continues and shares work across concurrent callers', async () => {
      transcodeConfig.segmentSeconds = 6;
      transcodeConfig.batchSegments = 3;
      transcodeConfig.prefetchSegments = 0;
      transcodeConfig.concurrency = 1;

      const { mkdirSync } = await import('fs');
      mkdirSync(segDir, { recursive: true });

      let finishBatch!: () => void;
      const batchMock = jest.fn(async (opts: any) => {
        mkdirSync(opts.outDir, { recursive: true });
        const p0 = join(opts.outDir, `${opts.startIndex}.ts`);
        writeFileSync(p0, Buffer.alloc(1111));
        opts.onSegmentReady(opts.startIndex, p0);

        await new Promise<void>((r) => {
          finishBatch = r;
        });

        const p1 = join(opts.outDir, `${opts.startIndex + 1}.ts`);
        writeFileSync(p1, Buffer.alloc(2222));
        opts.onSegmentReady(opts.startIndex + 1, p1);

        const p2 = join(opts.outDir, `${opts.startIndex + 2}.ts`);
        writeFileSync(p2, Buffer.alloc(3333));
        opts.onSegmentReady(opts.startIndex + 2, p2);
        return [opts.startIndex, opts.startIndex + 1, opts.startIndex + 2];
      });

      const { svc } = createService({
        transcoder: { transcodeSegmentBatch: batchMock },
      });

      // 两位观众并发请求同一分片 10：首批仅启动一次 ffmpeg 且首片立刻返回（不必等整批结束）
      const [r1, r2] = await Promise.all([
        svc.getHlsSegment('sess-1', 'u1', 10),
        svc.getHlsSegment('sess-1', 'u1', 10),
      ]);
      expect(r1.size).toBe(1111);
      expect(r2.size).toBe(1111);
      expect(batchMock).toHaveBeenCalledTimes(1);

      // 此时分片 11 正在同一批次内转码，请求 11 复用同一任务不会再起新 ffmpeg
      const p11Promise = svc.getHlsSegment('sess-1', 'u1', 11);
      finishBatch();
      const r11 = await p11Promise;
      expect(r11.size).toBe(2222);
      expect(batchMock).toHaveBeenCalledTimes(1);
    });

    it('preempts an unrelated background prefetch batch when an urgent seek arrives', async () => {
      transcodeConfig.segmentSeconds = 6;
      transcodeConfig.batchSegments = 3;
      transcodeConfig.prefetchSegments = 6;
      transcodeConfig.concurrency = 1;

      const { mkdirSync } = await import('fs');
      mkdirSync(segDir, { recursive: true });

      let prefetchAborted = false;
      const batchMock = jest.fn(async (opts: any) => {
        if (opts.startIndex === 0) {
          // 后台预转码：模拟长耗时并监听 abort
          await new Promise<void>((_res, rej) => {
            opts.signal?.addEventListener('abort', () => {
              prefetchAborted = true;
              rej(new Error('transcode batch aborted'));
            });
          });
          return [];
        }
        // 高优 seek 分片 15
        mkdirSync(opts.outDir, { recursive: true });
        const p15 = join(opts.outDir, `${opts.startIndex}.ts`);
        writeFileSync(p15, Buffer.alloc(4444));
        opts.onSegmentReady(opts.startIndex, p15);
        return [opts.startIndex];
      });

      const { svc } = createService({
        transcoder: { transcodeSegmentBatch: batchMock },
      });

      // getHlsPlaylist 触发 0..2 的后台预转码
      await svc.getHlsPlaylist('sess-1', 'u1', 'tok');
      // 等待微任务让预转码进入 activePrefetchJobs
      await new Promise((r) => setImmediate(r));

      // 用户直接 seek 到分片 15：应立即抢占中止 0..2 的预转码并返回 15.ts
      const res = await svc.getHlsSegment('sess-1', 'u1', 15);
      expect(prefetchAborted).toBe(true);
      expect(res.size).toBe(4444);

      svc.onModuleDestroy();
    });
  });
});
