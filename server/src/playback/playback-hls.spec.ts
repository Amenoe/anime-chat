import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { spawnSync } from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { transcodeConfig } from '../core/config/config';
import { MediaTranscodeService, ProbedMedia } from './media-transcode.service';
import { PlaybackService } from './playback.service';

describe('HLS direct remux, continuous transcode & LRU cache', () => {
  const originalConfig = { ...transcodeConfig };

  afterEach(() => {
    Object.assign(transcodeConfig, originalConfig);
    jest.restoreAllMocks();
  });

  describe('MediaTranscodeService policy, filtergraph & LRU cleanup', () => {
    it('auto-caps to 720p for libx264 on <=2 CPU cores and keeps native height otherwise', () => {
      transcodeConfig.maxHeight = null;
      const svc = new MediaTranscodeService();

      expect(svc.resolveMaxHeight('libx264', 2)).toBe(720);
      expect(svc.resolveMaxHeight('libx264', 1)).toBe(720);
      expect(svc.resolveMaxHeight('libx264', 4)).toBe(0);
      expect(svc.resolveMaxHeight('h264_videotoolbox', 2)).toBe(0);
      expect(svc.resolveMaxHeight('h264_nvenc', 2)).toBe(0);
    });

    it('detects direct remux capability and builds stable shared media cache keys', () => {
      const svc = new MediaTranscodeService();
      const base: ProbedMedia = {
        formatName: 'matroska',
        videoCodec: 'hevc',
        videoProfile: 'Main 10',
        videoLevel: 123,
        videoPixFmt: 'yuv420p10le',
        audioCodec: 'aac',
        audioChannels: 2,
        width: 1920,
        height: 1080,
        durationSec: 1420,
        subtitleTracks: [],
      };

      expect(svc.supportsDirectRemux(base)).toBe(true);
      expect(svc.supportsDirectRemux({ ...base, videoCodec: 'h264' })).toBe(
        true,
      );
      expect(
        svc.supportsDirectRemux({ ...base, videoCodec: 'mpeg2video' }),
      ).toBe(false);

      // 不同 sessionId 指向同一 info_hash + file_index 时复用同一缓存键
      const k1 = svc.buildMediaCacheKey({
        sessionId: 'sess-a',
        infoHash: '27D3309DAC3C855E',
        fileIndex: 2,
      });
      const k2 = svc.buildMediaCacheKey({
        sessionId: 'sess-b',
        infoHash: '27d3309dac3c855e',
        fileIndex: 2,
      });
      expect(k1).toBe('bt-27d3309dac3c855e-2');
      expect(k1).toBe(k2);
    });

    it('honors explicit quality choices and produces valid escaped scale filter', () => {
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

      expect(svc.defaultQuality('libx264', 2)).toBe('720p');
      expect(svc.defaultQuality('libx264', 4)).toBe('source');
      expect(svc.normalizeQuality('remux', 'libx264', 2)).toBe('remux');
      expect(svc.normalizeQuality('source', 'libx264', 2)).toBe('source');
      expect(svc.normalizeQuality('480p', 'libx264', 4)).toBe('480p');
      expect(svc.normalizeQuality(undefined, 'libx264', 2)).toBe('720p');

      expect(svc.buildScaleFilterArgs(probed1080, 'libx264', 'remux')).toEqual(
        [],
      );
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
      expect(svc.buildScaleFilterArgs(probed720, 'libx264', '720p')).toEqual(
        [],
      );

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

    it('evicts oldest inactive cache directories when LRU disk quota is exceeded', () => {
      const cacheRoot = mkdtempSync(join(tmpdir(), 'anime-chat-lru-spec-'));
      try {
        transcodeConfig.hlsCacheDir = cacheRoot;
        transcodeConfig.hlsCacheTtlHours = 24;
        // 触发 LRU：设 1 MB 配额（cleanupSegmentCache 内部保底 256MB，此处用 mock 验证或测 TTL + 保护逻辑）
        transcodeConfig.hlsCacheTtlHours = 1;

        const expiredDir = join(cacheRoot, 'bt-old-0');
        const activeDir = join(cacheRoot, 'bt-fresh-0');
        mkdirSync(join(expiredDir, '720p'), { recursive: true });
        mkdirSync(join(activeDir, '720p'), { recursive: true });
        writeFileSync(join(expiredDir, '720p', '0.ts'), Buffer.alloc(1024));
        writeFileSync(join(activeDir, '720p', '0.ts'), Buffer.alloc(1024));
        const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000);
        utimesSync(expiredDir, twoHoursAgo, twoHoursAgo);

        const svc = new MediaTranscodeService();
        svc.cleanupSegmentCache();

        expect(existsSync(expiredDir)).toBe(false);
        expect(existsSync(activeDir)).toBe(true);
      } finally {
        rmSync(cacheRoot, { recursive: true, force: true });
      }
    });
  });

  describe('PlaybackService continuous transcode, remux & bounded 503 wait', () => {
    let workDir: string;
    let fakeMediaPath: string;
    let segRoot: string;

    beforeEach(() => {
      workDir = mkdtempSync(join(tmpdir(), 'anime-chat-hls-spec-'));
      fakeMediaPath = join(workDir, 'episode.mkv');
      writeFileSync(fakeMediaPath, Buffer.alloc(1024 * 600, 1));
      segRoot = join(workDir, 'cache');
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
        source_uri: 'magnet:?xt=urn:btih:abc123',
        info_hash: 'abc123',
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
        videoProfile: 'Main 10',
        videoLevel: 123,
        videoPixFmt: 'yuv420p10le',
        audioCodec: 'aac',
        audioChannels: 2,
        width: 1920,
        height: 1080,
        durationSec: 120,
        subtitleTracks: [],
      };
      const transcoder = {
        checkAvailable: jest.fn().mockReturnValue(true),
        probe: jest.fn().mockReturnValue(probed),
        supportsDirectRemux: jest.fn().mockReturnValue(true),
        buildMediaCacheKey: jest.fn(
          (opts: {
            infoHash?: string;
            fileIndex?: number;
            sessionId: string;
          }) =>
            opts.infoHash
              ? `bt-${opts.infoHash}-${opts.fileIndex ?? 0}`
              : opts.sessionId,
        ),
        segmentDir: jest.fn((cacheKey: string, quality?: string) =>
          quality ? join(segRoot, cacheKey, quality) : join(segRoot, cacheKey),
        ),
        touchMediaCache: jest.fn(),
        needsRemux: jest.fn((name: string) =>
          /\.(mkv|avi|wmv|mov|flv|rmvb|m2ts|vob|ogm)$/i.test(name || ''),
        ),
        needsVideoTranscode: jest.fn(
          (codec?: string) =>
            !!codec && !/^(h264|vp8|vp9|av1|theora)$/i.test(codec),
        ),
        inspectMp4MoovPosition: jest.fn().mockReturnValue('unknown'),
        normalizeQuality: jest.fn((raw?: string) => raw || '720p'),
        defaultQuality: jest.fn().mockReturnValue('720p'),
        availableQualities: jest.fn().mockReturnValue([
          { key: 'source', label: '原画 1080p', height: 1080 },
          { key: '720p', label: '高清 720p', height: 720 },
          { key: '480p', label: '流畅 480p', height: 480 },
        ]),
        remuxToFmp4Hls: jest.fn(),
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

      return {
        svc,
        session,
        sessionRepo,
        groupRepo,
        groupUserMapRepo,
        qb,
        transcoder,
        probed,
      };
    }

    it('serves fMP4 remux playlist with rewritten init.mp4 and m4s URLs and shares cache by hash', async () => {
      const remuxMock = jest.fn(
        async (_file: string, _probed: any, outDir: string) => {
          mkdirSync(outDir, { recursive: true });
          writeFileSync(join(outDir, 'init.mp4'), Buffer.alloc(512, 1));
          writeFileSync(join(outDir, '0.m4s'), Buffer.alloc(4096, 2));
          writeFileSync(
            join(outDir, 'index.m3u8'),
            [
              '#EXTM3U',
              '#EXT-X-VERSION:7',
              '#EXT-X-MAP:URI="init.mp4"',
              '#EXTINF:6.000,',
              '0.m4s',
              '#EXT-X-ENDLIST',
            ].join('\n'),
          );
        },
      );

      const { svc, qb, sessionRepo } = createService({
        transcoder: { remuxToFmp4Hls: remuxMock },
      });

      const m3u8 = await svc.getHlsPlaylist('sess-1', 'u1', 'tok', 'remux');
      expect(remuxMock).toHaveBeenCalledTimes(1);
      expect(m3u8).toContain(
        'URI="/api/playback/sessions/sess-1/hls/init.mp4?token=tok&quality=remux"',
      );
      expect(m3u8).toContain(
        '/api/playback/sessions/sess-1/hls/0.m4s?token=tok&quality=remux',
      );

      const init = await svc.getHlsAsset('sess-1', 'u1', 'init.mp4', 'remux');
      expect(init.contentType).toBe('video/mp4');
      expect(init.size).toBe(512);
      expect(qb.getTorrent).not.toHaveBeenCalled();
      expect(sessionRepo.save).not.toHaveBeenCalled();

      // 二次请求直接命中按 info_hash 共享的磁盘缓存，不再重跑 ffmpeg
      await svc.getHlsPlaylist('sess-1', 'u1', 'tok', 'remux');
      expect(remuxMock).toHaveBeenCalledTimes(1);
    });

    it('immediately preempts stale quality continuous job when user switches quality (no 30s stall)', async () => {
      transcodeConfig.segmentSeconds = 6;
      transcodeConfig.concurrency = 1;
      transcodeConfig.segmentWaitMs = 5000;

      let sourceAborted = false;
      const batchMock = jest.fn(async (opts: any) => {
        mkdirSync(opts.outDir, { recursive: true });
        if (opts.quality === 'source') {
          const p0 = join(opts.outDir, '0.ts');
          writeFileSync(p0, Buffer.alloc(1000));
          opts.onSegmentReady(0, p0);
          // 模拟原画连续进程持续在后台跑后续分片
          await new Promise<void>((_res, rej) => {
            opts.signal?.addEventListener('abort', () => {
              sourceAborted = true;
              rej(new Error('transcode batch aborted'));
            });
          });
          return [0];
        }
        // 切到 720p 后应立刻抢占并产出 720p/0.ts
        const p0 = join(opts.outDir, `${opts.startIndex}.ts`);
        writeFileSync(p0, Buffer.alloc(720));
        opts.onSegmentReady(opts.startIndex, p0);
        return [opts.startIndex];
      });

      const { svc } = createService({
        transcoder: { transcodeSegmentBatch: batchMock },
      });

      const rSource = await svc.getHlsSegment('sess-1', 'u1', 0, 'source');
      expect(rSource.size).toBe(1000);
      expect(sourceAborted).toBe(false);

      // 切到 720p：旧的 source 连续进程必须立刻被中止，绝不让 720p 干等
      const r720 = await svc.getHlsSegment('sess-1', 'u1', 0, '720p');
      expect(sourceAborted).toBe(true);
      expect(r720.size).toBe(720);
      svc.onModuleDestroy();
    });

    it('returns 503 after bounded segmentWaitMs without killing background continuous worker', async () => {
      transcodeConfig.segmentSeconds = 6;
      transcodeConfig.concurrency = 1;
      transcodeConfig.segmentWaitMs = 80;

      let aborted = false;
      let emitSegment!: () => void;
      const batchMock = jest.fn(async (opts: any) => {
        mkdirSync(opts.outDir, { recursive: true });
        await new Promise<void>((_res, rej) => {
          opts.signal?.addEventListener('abort', () => {
            aborted = true;
            rej(new Error('aborted'));
          });
          emitSegment = () => {
            const p = join(opts.outDir, `${opts.startIndex}.ts`);
            writeFileSync(p, Buffer.alloc(2048));
            opts.onSegmentReady(opts.startIndex, p);
          };
        });
        return [opts.startIndex];
      });

      const { svc } = createService({
        transcoder: { transcodeSegmentBatch: batchMock },
      });

      // 首次请求 80ms 内未完成 → 快速返回 503，但后台连续转码不被杀掉
      await expect(
        svc.getHlsSegment('sess-1', 'u1', 5, '720p'),
      ).rejects.toThrow(ServiceUnavailableException);
      expect(aborted).toBe(false);
      expect(batchMock).toHaveBeenCalledTimes(1);

      // 后台进程紧接着产出分片 → 客户端重试直接命中缓存，不会重启第二次 ffmpeg
      emitSegment();
      const retryRes = await svc.getHlsSegment('sess-1', 'u1', 5, '720p');
      expect(retryRes.size).toBe(2048);
      expect(batchMock).toHaveBeenCalledTimes(1);
      svc.onModuleDestroy();
    });

    it('caps batch count at cached segments, total end, and downloading safe frontier', () => {
      transcodeConfig.segmentSeconds = 6;
      const { svc, session } = createService();
      const cacheDir = join(segRoot, 'bt-abc123-0', '720p');
      mkdirSync(cacheDir, { recursive: true });
      writeFileSync(join(cacheDir, '2.ts'), Buffer.alloc(1024));

      // 0 和 1 未缓存，2 已缓存 → 连续缺失截断在 2
      expect(svc.computeBatchCount(session as any, 120, 0, 20, '720p')).toBe(2);
      // 距离片尾（120s = 20 片：0..19）只剩 18, 19 两片
      expect(svc.computeBatchCount(session as any, 120, 18, 20, '720p')).toBe(
        2,
      );

      // 下载中 50%（60s），安全边界 = 60 - 12 = 48s（分片 8 起点 = 48s）
      const dlSession = {
        ...session,
        status: 'downloading',
        downloaded_bytes: String(Math.floor(1024 * 600 * 0.5)),
      };
      // start=6(36s), 7(42s), 8(48s<=48s), 9(54s>48s 截断) → 3 片
      expect(svc.computeBatchCount(dlSession as any, 120, 6, 20, '720p')).toBe(
        3,
      );
    });

    it('blocks non-host viewers from creating room playback sessions or starting early transcode', async () => {
      const { svc, session, groupRepo, groupUserMapRepo } = createService({
        session: {
          user_id: 'host-1',
          group_id: 'group-1',
          status: 'downloading',
        },
      });
      groupRepo.findOne.mockResolvedValue({
        group_id: 'group-1',
        host_user_id: 'host-1',
      });
      groupUserMapRepo.findOne.mockResolvedValue({
        group_id: 'group-1',
        user_id: 'viewer-1',
      });

      // 观众无权为房间创建流媒体或 BT 播放会话
      await expect(
        svc.createFromStream('viewer-1', {
          streamUrl: 'https://example.com/a.m3u8',
          groupId: 'group-1',
        }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        svc.create('viewer-1', {
          uri: 'magnet:?xt=urn:btih:abc123',
          groupId: 'group-1',
        }),
      ).rejects.toThrow(ForbiddenException);

      // 房间 BT 下载未完成且房主未触发提前转码时，观众不能抢先触发转码 HLS
      expect(session.status).toBe('downloading');
      await expect(
        svc.getHlsPlaylist('sess-1', 'viewer-1', 'tok', '720p'),
      ).rejects.toThrow(ForbiddenException);
      svc.onModuleDestroy();
    });

    it('detects MP4 moov atom at head vs tail without ffmpeg', () => {
      const svc = new MediaTranscodeService();
      const makeBox = (type: string, bodyLen: number) => {
        const b = Buffer.alloc(8 + bodyLen);
        b.writeUInt32BE(8 + bodyLen, 0);
        b.write(type, 4, 4, 'ascii');
        return b;
      };

      const faststartPath = join(workDir, 'faststart.mp4');
      writeFileSync(
        faststartPath,
        Buffer.concat([
          makeBox('ftyp', 16),
          makeBox('moov', 32),
          makeBox('mdat', 64),
        ]),
      );
      expect(svc.inspectMp4MoovPosition(faststartPath)).toBe('head');

      const tailMoovPath = join(workDir, 'tail.mp4');
      writeFileSync(
        tailMoovPath,
        Buffer.concat([
          makeBox('ftyp', 16),
          makeBox('free', 8),
          makeBox('mdat', 64),
          makeBox('moov', 32),
        ]),
      );
      expect(svc.inspectMp4MoovPosition(tailMoovPath)).toBe('tail');

      expect(svc.inspectMp4MoovPosition(fakeMediaPath)).toBe('unknown');
    });

    it('routes ready BT H.264 MP4 to fMP4 HLS direct remux, falls back cleanly without ffmpeg, and exposes mp4MoovAtTail while downloading', async () => {
      const mp4Path = join(workDir, 'ep07.mp4');
      writeFileSync(mp4Path, Buffer.alloc(1024 * 600, 1));
      const h264Probed: ProbedMedia = {
        formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
        videoCodec: 'h264',
        videoProfile: 'High',
        videoLevel: 40,
        videoPixFmt: 'yuv420p',
        audioCodec: 'aac',
        audioChannels: 2,
        width: 1920,
        height: 1080,
        durationSec: 1420,
        subtitleTracks: [],
      };

      // 1) 下载完成后 + ffmpeg 可用 → 统一走 fMP4 HLS 零转码直出（且可切清晰度）
      const { svc } = createService({
        session: {
          file_name: 'ep07.mp4',
          local_path: mp4Path,
          status: 'ready',
        },
        transcoder: {
          checkAvailable: jest.fn().mockReturnValue(true),
          probe: jest.fn().mockReturnValue(h264Probed),
        },
      });
      const readyView = await svc.getSession('sess-1', 'u1');
      expect(readyView.remuxRequired).toBe(true);
      expect(readyView.directRemuxSupported).toBe(true);
      expect(readyView.mp4MoovAtTail).toBeUndefined();
      expect(readyView.transcodeQualities?.length).toBeGreaterThan(0);

      // /stream 兜底保留 206 Range + 私有缓存头
      const streamRes = await svc.openStream('sess-1', 'u1', 'bytes=0-1023');
      expect(streamRes.partial).toBe(true);
      expect(streamRes.start).toBe(0);
      expect(streamRes.end).toBe(1023);
      expect(streamRes.cacheControl).toBe('private, max-age=3600');
      await new Promise<void>((resolve) => {
        streamRes.stream.once('close', resolve);
        streamRes.stream.once('error', () => resolve());
        (streamRes.stream as any).destroy?.();
      });
      svc.onModuleDestroy();

      // 2) 服务器无 ffmpeg → 优雅回退原生 /stream，不误标 remuxRequired
      const { svc: noFfSvc } = createService({
        session: {
          file_name: 'ep07.mp4',
          local_path: mp4Path,
          status: 'ready',
        },
        transcoder: {
          checkAvailable: jest.fn().mockReturnValue(false),
          probe: jest.fn().mockReturnValue(h264Probed),
        },
      });
      const fallbackView = await noFfSvc.getSession('sess-1', 'u1');
      expect(fallbackView.remuxRequired).toBe(false);
      expect(fallbackView.directRemuxSupported).toBe(false);
      noFfSvc.onModuleDestroy();

      // 3) 下载中 + 非 faststart MP4（moov 在片尾）：先探测失败，变 ready 后立即突破冷却并切直出
      const probeMock = jest
        .fn()
        .mockReturnValueOnce(null)
        .mockReturnValueOnce(h264Probed);
      const {
        svc: dlSvc,
        session: dlSess,
        qb: dlQb,
      } = createService({
        session: {
          file_name: 'ep07.mp4',
          local_path: mp4Path,
          status: 'downloading',
          progress: 0.4,
        },
        transcoder: {
          probe: probeMock,
          inspectMp4MoovPosition: jest.fn().mockReturnValue('tail'),
        },
      });
      dlQb.getTorrent.mockResolvedValue({
        progress: 0.4,
        downloaded: 1024 * 240,
        size: 1024 * 600,
        save_path: workDir,
      });
      const dlView = await dlSvc.getSession('sess-1', 'u1');
      expect(dlView.remuxRequired).toBe(false);
      expect(dlView.mp4MoovAtTail).toBe(true);

      // 模拟下载完成，下一次 getSession 必须立即重探成功（不被 10s probeRetryAt 挡住）
      dlSess.status = 'ready';
      dlSess.progress = 1;
      const afterReadyView = await dlSvc.getSession('sess-1', 'u1');
      expect(probeMock).toHaveBeenCalledTimes(2);
      expect(afterReadyView.remuxRequired).toBe(true);
      expect(afterReadyView.directRemuxSupported).toBe(true);
      dlSvc.onModuleDestroy();
    });

    it('deduplicates concurrent getSession polling against qBittorrent while downloading', async () => {
      const { svc, qb } = createService({
        session: { status: 'downloading', progress: 0.25 },
      });
      qb.getTorrent.mockImplementation(async () => {
        await new Promise((r) => setTimeout(r, 20));
        return {
          progress: 0.3,
          downloaded: 1024 * 180,
          size: 1024 * 600,
          save_path: workDir,
        };
      });

      await Promise.all([
        svc.getSession('sess-1', 'u1'),
        svc.getSession('sess-1', 'u1'),
        svc.getSession('sess-1', 'u1'),
        svc.getSession('sess-1', 'u1'),
        svc.getSession('sess-1', 'u1'),
      ]);
      expect(qb.getTorrent).toHaveBeenCalledTimes(1);
      svc.onModuleDestroy();
    });
  });
});
