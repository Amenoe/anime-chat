import type { ParsedMediaSourceEntry } from '../../media-source/media-source.service';
import {
  buildVideoHeaders,
  compileAnimekoRegex,
  normalizeMediaUrl,
} from './source-helpers';
import { WebSelectorSourceEngine } from './web-selector.engine';

describe('WebSelectorSourceEngine', () => {
  it('parses json-path-indexed search results with linkTemplate and rawBaseUrl, and decodes player_aaaa encrypt=2', async () => {
    const encodedM3u8 = Buffer.from(
      encodeURIComponent('https://cdn.girigiri.test/frieren/01.mp4'),
      'utf8',
    ).toString('base64');

    const seenAccepts: Record<string, string | undefined> = {};
    const engine = new WebSelectorSourceEngine(async (url, opts) => {
      seenAccepts[url] = opts?.accept;
      if (url.includes('/api.php/Vod/get_list')) {
        return JSON.stringify({
          code: 1,
          info: {
            rows: [
              { vod_id: 26879, vod_name: '葬送的芙莉莲 第二季' },
              { vod_id: 10086, vod_name: '葬送的芙莉莲' },
            ],
          },
        });
      }
      if (url === 'https://bg.girigirilove.com/GV10086/') {
        return `<html><body>
          <div class="anthology-tab"><div class="swiper-wrapper"><a>简中10</a></div></div>
          <div class="anthology-list"><div class="anthology-list-box">
            <ul class="anthology-list-play"><li><a href="/playGV10086-1-1/">01</a></li></ul>
          </div></div>
        </body></html>`;
      }
      if (url === 'https://bg.girigirilove.com/playGV10086-1-1/') {
        return `<script>var player_aaaa={"flag":"play","encrypt":2,"url":"${encodedM3u8}"};</script>`;
      }
      return '';
    });

    const entry: ParsedMediaSourceEntry = {
      factoryId: 'web-selector',
      name: 'girigiri愛動漫',
      description: '',
      iconUrl: '',
      tier: 1,
      searchConfig: {
        searchUrl:
          'https://m3u8.girigirilove.com/api.php/Vod/get_list?vod_name={keyword}',
        rawBaseUrl: 'https://bg.girigirilove.com',
        subjectFormatId: 'json-path-indexed',
        selectorSubjectFormatJsonPathIndexed: {
          selectLinks: '$.info.rows[*].vod_id',
          selectNames: '$.info.rows[*].vod_name',
          linkTemplate: '/GV{value}/',
        },
        channelFormatId: 'index-grouped',
        selectorChannelFormatFlattened: {
          selectChannelNames: '.anthology-tab > .swiper-wrapper > a',
          matchChannelName: '^(?<ch>.+?)(?:\\s*\\d+)?$',
          selectEpisodeLists: '.anthology-list > .anthology-list-box',
          selectEpisodesFromList: '.anthology-list-play a[href]',
          matchEpisodeSortFromName:
            '^(?:第\\s*)?(?<ep>\\d+(?:\\.\\d+)?)(?:\\s*[话集])?$',
        },
        matchVideo: {
          matchVideoUrl:
            '(?i)(?:^|[?&]url=)(?<v>https?://[^?#\\s"\'<>]+?\\.(?:m3u8|mp4)(?:\\?[^#\\s"\'<>]*)?)(?=&|$)',
          addHeadersToVideo: {
            referer: 'https://ani.girigirilove.com/',
          },
        },
      },
      subscriptionUrl: 'https://sub.creamycake.org/v1/css1.json',
      subscriptionName: 'css1',
    };

    const candidates = await engine.search(entry, '葬送的芙莉莲', 1);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].uri).toBe(
      'https://bg.girigirilove.com/playGV10086-1-1/',
    );
    expect(candidates[0].channel).toBe('简中');
    expect(candidates[0].tier).toBe(1);
    expect(
      Object.values(seenAccepts).some((a) => a?.includes('application/json')),
    ).toBe(true);

    const resolved = await engine.resolvePlayUrl(
      candidates[0].uri,
      entry.searchConfig,
      candidates[0].headers,
    );
    expect(resolved?.url).toBe('https://cdn.girigiri.test/frieren/01.mp4');
    expect(resolved?.headers?.Referer).toBe('https://ani.girigirilove.com/');
  });

  it('follows PageEvaluator parse-first rule and skips empty future season subjects', async () => {
    const engine = new WebSelectorSourceEngine(async (url) => {
      if (url.includes('/search')) {
        // Contains "captcha" + "verify" in footer script, but valid subjects exist!
        return `<html><body>
          <script>/* captcha verify widget */</script>
          <a class="item" href="/vod/s3.html" title="葬送的芙莉莲 第三季 黄金乡篇">葬送的芙莉莲 第三季 黄金乡篇</a>
          <a class="item" href="/vod/s1.html" title="葬送的芙莉莲">葬送的芙莉莲</a>
        </body></html>`;
      }
      if (url.endsWith('/vod/s3.html')) {
        return '<html><body><div class="list"></div></body></html>';
      }
      if (url.endsWith('/vod/s1.html')) {
        return '<html><body><span class="tab">主线</span><div class="list"><a href="/play/1.html">第01集</a></div></body></html>';
      }
      return '';
    });

    const entry: ParsedMediaSourceEntry = {
      factoryId: 'web-selector',
      name: '海星测试',
      description: '',
      iconUrl: '',
      searchConfig: {
        searchUrl: 'https://haixing.test/search?wd={keyword}',
        subjectFormatId: 'a',
        selectorSubjectFormatA: {
          selectLists: 'a.item',
          preferShorterName: true,
        },
        channelFormatId: 'index-grouped',
        selectorChannelFormatFlattened: {
          selectChannelNames: '.tab',
          selectEpisodeLists: '.list',
          selectEpisodesFromList: 'a',
        },
      },
      subscriptionUrl: '',
      subscriptionName: '',
    };

    const hits = await engine.search(entry, '葬送的芙莉莲', 1);
    expect(hits).toHaveLength(1);
    expect(hits[0].uri).toBe('https://haixing.test/play/1.html');
  });

  it('respects explicit empty Referer, strips (?i) inline regex flags, and rejects bogus template URLs', () => {
    const headers = buildVideoHeaders(
      { matchVideo: { addHeadersToVideo: { referer: '' } } },
      'https://ios.mifun.org/vodplay/1-1-1.html',
    );
    expect(headers.Referer).toBeUndefined();

    const fallbackHeaders = buildVideoHeaders(
      {},
      'https://ios.mifun.org/vodplay/1-1-1.html',
    );
    expect(fallbackHeaders.Referer).toBe('https://ios.mifun.org/');

    const re = compileAnimekoRegex(
      '(?i)(?:^|[?&]url=)(?<v>https?://[^?&#]+\\.m3u8)',
    );
    expect(re).not.toBeNull();
    const m = 'https://p.test/?url=https://cdn.test/a.m3u8'.match(re!);
    expect(m?.groups?.v).toBe('https://cdn.test/a.m3u8');

    expect(normalizeMediaUrl('https://data.m3u8')).toBeNull();
    expect(normalizeMediaUrl('https://cdn.example.com/live/index.m3u8')).toBe(
      'https://cdn.example.com/live/index.m3u8',
    );
  });

  it('decodes player_aaaa encrypt=1 and resolves playerconfig.js iframe parser', async () => {
    const engine = new WebSelectorSourceEngine(async (url) => {
      if (url === 'https://site.test/play/enc1.html') {
        return `<script>var player_aaaa={"encrypt":1,"url":"https%3A%2F%2Fcdn.site.test%2Fep1.m3u8"};</script>`;
      }
      if (url === 'https://site.test/play/cfg.html') {
        return `
          <script>var player_aaaa={"encrypt":0,"from":"bfzym3u8","url":"TOKEN_123"};</script>
          <script src="/static/js/playerconfig.js?t=1"></script>
        `;
      }
      if (url === 'https://site.test/static/js/playerconfig.js?t=1') {
        return `MacPlayerConfig.player_list={"bfzym3u8":{"parse":"https://parse.site.test/?url="}};`;
      }
      if (url === 'https://parse.site.test/?url=TOKEN_123') {
        return `<script>const src = "https://real.cdn.test/hls/01/index.m3u8";</script>`;
      }
      return '';
    });

    const enc1 = await engine.resolvePlayUrl(
      'https://site.test/play/enc1.html',
    );
    expect(enc1?.url).toBe('https://cdn.site.test/ep1.m3u8');

    const viaCfg = await engine.resolvePlayUrl(
      'https://site.test/play/cfg.html',
    );
    expect(viaCfg?.url).toBe('https://real.cdn.test/hls/01/index.m3u8');
  });

  it('rejects opaque encrypt=3 page-wide fallback and placeholder/ad MP4 URLs', async () => {
    const engine = new WebSelectorSourceEngine(async (url) => {
      if (url === 'https://www.mutefun.tv/vodplay/2225-2-11.html') {
        return `<html><script>
          var player_aaaa={"flag":"play","encrypt":3,"url":"ENCRYPTED_OPAQUE_PAYLOAD"};
          var adBg = "https://highlight-video.cdn.bcebos.com/video/6s/2fe165b6-125e-11ed-9dfe-6c92bf7d7c14.mp4?v_from_s=bdapp-resbox-hna";
          var fallbackPromo = "https://promo.example.com/intro.mp4";
        </script></html>`;
      }
      if (url === 'https://www.qkacg.top/vodplay/5403-11-1.html') {
        return `<html><script>
          var ad = "https://consumer.huawei.com/content/dam/huawei-cbg-site/cn/mkt/pdp/phones/mate50-pro/video/tvc-video.mp4";
        </script></html>`;
      }
      return '';
    });

    const mutefun = await engine.resolvePlayUrl(
      'https://www.mutefun.tv/vodplay/2225-2-11.html',
    );
    expect(mutefun).toBeNull();

    const qkacg = await engine.resolvePlayUrl(
      'https://www.qkacg.top/vodplay/5403-11-1.html',
    );
    expect(qkacg).toBeNull();
  });
});
