import type { ParsedMediaSourceEntry } from '../../media-source/media-source.service';
import {
  JsonApiHttpRequest,
  JsonApiRateLimitError,
  JsonApiSourceEngine,
} from './json-api.engine';

describe('JsonApiSourceEngine', () => {
  const xifanNextEntry: ParsedMediaSourceEntry = {
    factoryId: 'json-api',
    name: '稀饭动漫 Next',
    description: '',
    iconUrl: '',
    tier: 0,
    searchConfig: {
      baseUrl: 'https://api.xifanacg.com',
      headers:
        'apikey: secret_api_key\nAuthorization: Bearer secret_api_key\nOrigin: https://next.xifanacg.com',
      userAgent: 'AnimekoTestUA/1.0',
      search: {
        request: {
          url: 'https://api.xifanacg.com/rest/v1/rpc/search_animes',
          method: 'POST',
          body: '{"search_term":"{keyword}","page_number":{page},"items_per_page":{pageSize}}',
        },
        pageSize: 50,
        selectItems: '$[*]',
        selectName: '$.title',
        selectId: '$.id',
      },
      subject: {
        request: {
          url: 'https://api.xifanacg.com/rest/v1/rpc/get_anime_detail',
          method: 'POST',
          body: '{"p_id":{id}}',
        },
        channelFormatId: 'grouped',
        channelFormatGrouped: {
          selectChannels: '$.sources[*]',
          selectChannelName: '$.name',
        },
        episodes: {
          selectEpisodes: '$.episodes[*]',
          selectName: '$.title',
          selectId: '$.id',
          selectSort: '$.episode_number',
          selectType: '$.kind',
          typeMapping: 'main=MainStory\nsp=SP',
          nameTemplate: '{sort} {name}',
          episodeUrlTemplate:
            'https://next.xifanacg.com/anime/{subjectId}/play/{id}',
        },
      },
      play: {
        request: {
          url: 'https://api.xifanacg.com/functions/v1/issue-web-playback',
          method: 'POST',
          body: '{"action":"fallback","episode_id":{id}}',
        },
        selectCandidates: '$.candidates[*]',
        selectCandidateChannel: '$.source_name',
        selectVideoUrl: '$.url',
        fallbackToFirstCandidate: false,
        referer: '',
      },
    },
    subscriptionUrl: 'https://sub.creamycake.org/v1/css1.json',
    subscriptionName: 'css1',
  };

  it('executes 3-stage search/subject/play, caches play response across channels, and isolates API keys from video headers', async () => {
    const requests: JsonApiHttpRequest[] = [];
    const engine = new JsonApiSourceEngine(async (req) => {
      requests.push(req);
      if (req.url.endsWith('/search_animes')) {
        return {
          status: 200,
          data: JSON.stringify([{ id: 26, title: '葬送的芙莉莲' }]),
        };
      }
      if (req.url.endsWith('/get_anime_detail')) {
        return {
          status: 200,
          data: JSON.stringify({
            sources: [
              {
                name: '主线-1',
                episodes: [
                  { id: 999, kind: 'sp', title: '特别篇', episode_number: 1 },
                  {
                    id: 329,
                    kind: 'main',
                    title: '冒险结束',
                    episode_number: 1,
                  },
                ],
              },
              {
                name: '备用-1',
                episodes: [
                  {
                    id: 329,
                    kind: 'main',
                    title: '冒险结束',
                    episode_number: 1,
                  },
                ],
              },
            ],
          }),
        };
      }
      if (req.url.endsWith('/issue-web-playback')) {
        return {
          status: 200,
          data: JSON.stringify({
            candidates: [
              { source_name: '主线-1', url: 'https://cdn1.xf.test/01.mp4' },
              { source_name: '备用-1', url: 'https://cdn2.xf.test/01.m3u8' },
            ],
          }),
        };
      }
      return { status: 404, data: '' };
    });

    const hits = await engine.search(xifanNextEntry, '葬送的芙莉莲', 1);
    expect(hits).toHaveLength(2);
    // MainStory preferred over SP, distinct URIs per channel
    expect(hits[0].apiParams?.id).toBe('329');
    expect(hits[0].uri).not.toBe(hits[1].uri);
    expect(hits[0].tier).toBe(0);
    // API request included apikey, candidate video headers MUST NOT include apikey/Authorization
    expect(requests[0].headers.apikey).toBe('secret_api_key');
    expect(hits[0].headers?.apikey).toBeUndefined();
    expect(hits[0].headers?.Authorization).toBeUndefined();

    // Resolve both channels — second call hits 60s playCache (only 1 play HTTP request!)
    const r1 = await engine.resolvePlayback(xifanNextEntry, hits[0].apiParams!);
    const r2 = await engine.resolvePlayback(xifanNextEntry, hits[1].apiParams!);
    expect(r1?.url).toBe('https://cdn1.xf.test/01.mp4');
    expect(r2?.url).toBe('https://cdn2.xf.test/01.m3u8');
    expect(r1?.headers?.apikey).toBeUndefined();
    expect(r1?.headers?.Authorization).toBeUndefined();
    expect(r1?.headers?.['User-Agent']).toBe('AnimekoTestUA/1.0');
    expect(
      requests.filter((r) => r.url.endsWith('/issue-web-playback')),
    ).toHaveLength(1);
  });

  it('supports no-channel GET json-api sources like AniWatch', async () => {
    const aniWatch: ParsedMediaSourceEntry = {
      factoryId: 'json-api',
      name: 'AniWatch',
      description: '',
      iconUrl: '',
      tier: 4,
      searchConfig: {
        baseUrl: 'https://www.aniwatch.top',
        headers: 'Cookie: b=b1',
        search: {
          request: {
            url: 'https://www.aniwatch.top/api/animes?q={keyword}&page={page}&limit={pageSize}',
            method: 'GET',
          },
          selectItems: '$.data.list[*]',
          selectName: '$.title',
          selectId: '$.id',
        },
        subject: {
          request: {
            url: 'https://www.aniwatch.top/api/animes/{id}/episodes',
            method: 'GET',
          },
          channelFormatId: 'no-channel',
          episodes: {
            selectEpisodes: '$.data[*]',
            selectName: '$.title',
            selectId: '$.id',
            selectSort: '$.number',
            episodeUrlTemplate: 'https://www.aniwatch.top/play/{id}',
          },
        },
        play: {
          request: {
            url: 'https://www.aniwatch.top/api/episodes/{id}',
            method: 'GET',
          },
          selectVideoUrl: '$.data.video_url',
          referer: 'https://www.aniwatch.top/',
        },
      },
      subscriptionUrl: '',
      subscriptionName: '',
    };

    const engine = new JsonApiSourceEngine(async (req) => {
      if (req.url.includes('/api/animes?q=')) {
        return {
          status: 200,
          data: JSON.stringify({
            data: { list: [{ id: 'a1', title: '胆大党' }] },
          }),
        };
      }
      if (req.url.includes('/api/animes/a1/episodes')) {
        return {
          status: 200,
          data: JSON.stringify({
            data: [{ id: 'ep1', title: '第一话', number: 1 }],
          }),
        };
      }
      if (req.url.includes('/api/episodes/ep1')) {
        return {
          status: 200,
          data: JSON.stringify({
            data: { video_url: 'https://cdn.aniwatch.test/ep1.mp4' },
          }),
        };
      }
      return { status: 404, data: '' };
    });

    const hits = await engine.search(aniWatch, '胆大党', 1);
    expect(hits).toHaveLength(1);
    const resolved = await engine.resolvePlayback(aniWatch, hits[0].apiParams!);
    expect(resolved?.url).toBe('https://cdn.aniwatch.test/ep1.mp4');
    expect(resolved?.headers?.Referer).toBe('https://www.aniwatch.top/');
  });

  it('short-circuits with JsonApiRateLimitError on HTTP 429 without retry storm during cooldown', async () => {
    let playAttempts = 0;
    const engine = new JsonApiSourceEngine(async (req) => {
      if (req.url.endsWith('/issue-web-playback')) {
        playAttempts += 1;
        if (playAttempts === 1) {
          return { status: 429, data: 'Too Many Requests' };
        }
        return {
          status: 200,
          data: JSON.stringify({
            candidates: [
              { source_name: '主线-1', url: 'https://cdn1.xf.test/11.mp4' },
            ],
          }),
        };
      }
      return { status: 404, data: '' };
    }, 15_000);

    // 首次遇到 429：立即抛 JsonApiRateLimitError，不再原地重发第二次
    await expect(
      engine.resolvePlayback(xifanNextEntry, {
        id: '203950',
        subjectId: '3446',
        channel: '主线-1',
      }),
    ).rejects.toBeInstanceOf(JsonApiRateLimitError);
    expect(playAttempts).toBe(1);
    expect(engine.getRateLimitRemainingMs('稀饭动漫 Next')).toBeGreaterThan(0);

    // 冷却期内再试同站其他线路：直接熔断，0 次上游请求
    await expect(
      engine.resolvePlayback(xifanNextEntry, {
        id: '203950',
        subjectId: '3446',
        channel: '主线-2',
      }),
    ).rejects.toBeInstanceOf(JsonApiRateLimitError);
    expect(playAttempts).toBe(1);

    // 冷却结束后恢复正常签发
    engine.clearRateLimit('稀饭动漫 Next');
    const resolved = await engine.resolvePlayback(xifanNextEntry, {
      id: '203950',
      subjectId: '3446',
      channel: '主线-1',
    });
    expect(resolved?.url).toBe('https://cdn1.xf.test/11.mp4');
    expect(playAttempts).toBe(2);
  });
});
