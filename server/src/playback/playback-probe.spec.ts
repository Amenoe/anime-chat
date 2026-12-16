import { Readable } from 'stream';
import { outboundGet } from '../core/http/outbound';
import { PlaybackService } from './playback.service';
import { JsonApiRateLimitError } from './sources';

jest.mock('../core/http/outbound', () => ({
  outboundGet: jest.fn(),
  outboundPost: jest.fn(),
}));

const mockedOutboundGet = outboundGet as jest.MockedFunction<
  typeof outboundGet
>;

function makeService(overrides?: {
  resolvePlayCandidate?: jest.Mock;
  invalidateResolvedCandidate?: jest.Mock;
  recordPlaybackSuccess?: jest.Mock;
  recordPlaybackFailure?: jest.Mock;
}) {
  const sessionRepo = {
    create: jest.fn((v) => ({ id: 'sess-1', ...v })),
    save: jest.fn(async (v) => v),
  };
  const groupRepo = {};
  const groupUserMapRepo = {};
  const qb = {};
  const sourceSearch = {
    resolvePlayCandidate: overrides?.resolvePlayCandidate ?? jest.fn(),
    invalidateResolvedCandidate:
      overrides?.invalidateResolvedCandidate ?? jest.fn(),
    recordPlaybackSuccess: overrides?.recordPlaybackSuccess ?? jest.fn(),
    recordPlaybackFailure: overrides?.recordPlaybackFailure ?? jest.fn(),
  };
  const transcoder = {};

  const service = new PlaybackService(
    sessionRepo as any,
    groupRepo as any,
    groupUserMapRepo as any,
    qb as any,
    sourceSearch as any,
    transcoder as any,
  );
  return { service, sourceSearch };
}

describe('PlaybackService.probeStreamCandidate', () => {
  beforeEach(() => {
    mockedOutboundGet.mockReset();
  });

  it('accepts valid HLS playlist with reachable first segment and records success', async () => {
    const resolvePlayCandidate = jest.fn().mockResolvedValue({
      url: 'https://cdn.giri.test/ep11/playlist.m3u8',
      headers: { Referer: 'https://bg.giri.test/' },
    });
    const recordPlaybackSuccess = jest.fn();
    const { service } = makeService({
      resolvePlayCandidate,
      recordPlaybackSuccess,
    });

    mockedOutboundGet
      .mockResolvedValueOnce({
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
        data: [
          '#EXTM3U',
          '#EXT-X-TARGETDURATION:10',
          '#EXTINF:10.0,',
          '0000.ts',
          '#EXTINF:10.0,',
          '0001.ts',
          '#EXTINF:10.0,',
          '0002.ts',
          '#EXT-X-ENDLIST',
        ].join('\n'),
      } as any)
      .mockResolvedValueOnce({
        status: 206,
        headers: { 'content-type': 'video/mp2t' },
        data: Readable.from(Buffer.from([0x47, 0x40])),
      } as any);

    const res = await service.probeStreamCandidate('u1', {
      streamUrl: 'https://bg.giri.test/play/11/',
      factoryId: 'web-selector',
      sourceName: 'girigiri愛動漫',
    });

    expect(res).toEqual({ ok: true, playMode: 'hls', durationSec: 30 });
    expect(recordPlaybackSuccess).toHaveBeenCalledWith(
      'web-selector',
      'girigiri愛動漫',
    );
  });

  it('rejects short 665 KB dummy MP4 and invalidates resolved cache', async () => {
    const resolvePlayCandidate = jest.fn().mockResolvedValue({
      url: 'https://cdn.example.test/dummy.mp4',
      headers: {},
    });
    const invalidateResolvedCandidate = jest.fn();
    const recordPlaybackFailure = jest.fn();
    const { service } = makeService({
      resolvePlayCandidate,
      invalidateResolvedCandidate,
      recordPlaybackFailure,
    });

    mockedOutboundGet.mockResolvedValueOnce({
      status: 206,
      headers: {
        'content-type': 'video/mp4',
        'content-range': 'bytes 0-1023/681391',
      },
      data: Readable.from(Buffer.alloc(16)),
    } as any);

    const res = await service.probeStreamCandidate('u1', {
      streamUrl: 'https://site.test/vodplay/1.html',
      factoryId: 'web-selector',
      sourceName: '2k动漫',
    });

    expect(res.ok).toBe(false);
    expect(res.sizeBytes).toBe(681391);
    expect(invalidateResolvedCandidate).toHaveBeenCalledTimes(1);
    expect(recordPlaybackFailure).toHaveBeenCalledWith(
      'web-selector',
      '2k动漫',
    );
  });

  it('accepts full-size MP4 stream (206 Content-Range >= 5MB)', async () => {
    const resolvePlayCandidate = jest.fn().mockResolvedValue({
      url: 'https://apn.moedot.test/11-new.mp4?sign=ok',
      headers: {},
    });
    const recordPlaybackSuccess = jest.fn();
    const { service } = makeService({
      resolvePlayCandidate,
      recordPlaybackSuccess,
    });

    mockedOutboundGet.mockResolvedValueOnce({
      status: 206,
      headers: {
        'content-type': 'video/mp4',
        'content-range': 'bytes 0-1023/185000000',
      },
      data: Readable.from(Buffer.alloc(16)),
    } as any);

    const res = await service.probeStreamCandidate('u1', {
      streamUrl: 'https://next.xifanacg.com/anime/3446/play/203950#ch=主线-1',
      factoryId: 'json-api',
      sourceName: '稀饭动漫 Next',
      apiParams: { id: '203950', subjectId: '3446', channel: '主线-1' },
    });

    expect(res).toEqual({
      ok: true,
      playMode: 'stream',
      sizeBytes: 185000000,
    });
    expect(recordPlaybackSuccess).toHaveBeenCalledWith(
      'json-api',
      '稀饭动漫 Next',
    );
  });

  it('surfaces rateLimited=true when json-api hits HTTP 429 cooldown', async () => {
    const resolvePlayCandidate = jest
      .fn()
      .mockRejectedValue(new JsonApiRateLimitError('稀饭动漫 Next', 20_000));
    const { service } = makeService({ resolvePlayCandidate });

    const res = await service.probeStreamCandidate('u1', {
      streamUrl: 'https://next.xifanacg.com/anime/3446/play/203950#ch=主线-1',
      factoryId: 'json-api',
      sourceName: '稀饭动漫 Next',
      apiParams: { id: '203950', subjectId: '3446', channel: '主线-1' },
    });

    expect(res.ok).toBe(false);
    expect(res.rateLimited).toBe(true);
    expect(res.retryAfterMs).toBe(20_000);
    expect(mockedOutboundGet).not.toHaveBeenCalled();
  });

  it('rejects HTML error page disguised behind .mp4 URL', async () => {
    const { service } = makeService();
    mockedOutboundGet.mockResolvedValueOnce({
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      data: Readable.from(Buffer.from('<html>403</html>')),
    } as any);

    const res = await service.probeStreamCandidate('u1', {
      streamUrl: 'https://cdn.example.test/broken.mp4',
      factoryId: 'web-selector',
      sourceName: '某站点',
    });

    expect(res.ok).toBe(false);
  });
});
