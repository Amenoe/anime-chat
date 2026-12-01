import {
  buildSearchKeyword,
  extractShortCoreKeyword,
  isSubjectNameMatch,
  SourceSearchService,
} from './source-search.service';
import type { ParsedMediaSourceEntry } from '../media-source/media-source.service';

describe('source-search helpers & fallback', () => {
  describe('buildSearchKeyword', () => {
    it('extracts longest non-season Chinese clause instead of concatenating across punctuation', () => {
      expect(
        buildSearchKeyword('你好，我是受心上人所托来做恋爱药的魔女。'),
      ).toBe('我是受心上人所托来做恋爱药的魔女');
      expect(buildSearchKeyword('Re：从零开始的异世界生活 第三季')).toBe(
        '从零开始的异世界生活',
      );
      expect(buildSearchKeyword('86 -不存在的战区-')).toBe('不存在的战区');
      expect(buildSearchKeyword('Dr.STONE 石纪元')).toBe('石纪元');
      expect(buildSearchKeyword('【我推的孩子】')).toBe('我推的孩子');
      expect(
        buildSearchKeyword('辉夜大小姐想让我告白～天才们的恋爱头脑战～'),
      ).toBe('辉夜大小姐想让我告白');
      expect(buildSearchKeyword('葬送的芙莉莲')).toBe('葬送的芙莉莲');
      expect(buildSearchKeyword('恋爱药')).toBe('恋爱药');
    });

    it('preserves clean English phrases and drops bracketed subtitles', () => {
      expect(buildSearchKeyword("Fate/stay night [Heaven's Feel]")).toBe(
        'Fate stay night',
      );
      expect(buildSearchKeyword('Solo Leveling')).toBe('Solo Leveling');
    });
  });

  describe('extractShortCoreKeyword', () => {
    it('extracts tail core keyword for long Chinese clauses and strips leading particles', () => {
      expect(extractShortCoreKeyword('我是受心上人所托来做恋爱药的魔女')).toBe(
        '恋爱药的魔女',
      );
      expect(
        extractShortCoreKeyword('不时用俄语小声说真心话的邻桌艾莉同学'),
      ).toBe('邻桌艾莉同学');
      expect(extractShortCoreKeyword('青春猪头少年不会梦到兔女郎学姐')).toBe(
        '兔女郎学姐',
      );
    });

    it('returns null for short titles', () => {
      expect(extractShortCoreKeyword('葬送的芙莉莲')).toBeNull();
      expect(extractShortCoreKeyword('恋爱药')).toBeNull();
    });
  });

  describe('isSubjectNameMatch', () => {
    it('matches variant punctuation and minor translation differences', () => {
      expect(
        isSubjectNameMatch(
          '你好、我是受心上人所托来做恋爱药的魔女',
          '你好，我是受心上人所托来做恋爱药的魔女。',
        ),
      ).toBe(true);
      expect(
        isSubjectNameMatch(
          '你好、我是受心上人委托来做恋爱药的魔女',
          '你好，我是受心上人所托来做恋爱药的魔女。',
        ),
      ).toBe(true);
    });

    it('rejects unrelated titles sharing only a short prefix', () => {
      expect(
        isSubjectNameMatch(
          '你好世界',
          '你好，我是受心上人所托来做恋爱药的魔女。',
        ),
      ).toBe(false);
      expect(
        isSubjectNameMatch(
          '再见龙生，你好人生',
          '你好，我是受心上人所托来做恋爱药的魔女。',
        ),
      ).toBe(false);
    });

    it('keeps Japanese kana when matching altKeyword', () => {
      expect(
        isSubjectNameMatch(
          'どうも、好きな人に惚れ薬を依頼された魔女です。',
          'どうも、好きな人に惚れ薬を依頼された魔女です。',
        ),
      ).toBe(true);
      expect(
        isSubjectNameMatch(
          'まったく関係ないアニメ',
          'どうも、好きな人に惚れ薬を依頼された魔女です。',
        ),
      ).toBe(false);
    });
  });

  describe('searchOne short-core fallback', () => {
    const entry: ParsedMediaSourceEntry = {
      factoryId: 'web-selector',
      name: '测试动漫站',
      description: '',
      iconUrl: '',
      searchConfig: {
        searchUrl: 'https://example.com/search?wd={keyword}',
        subjectFormatId: 'a',
        selectorSubjectFormatA: {
          selectLists: 'a.vod',
        },
        channelFormatId: 'index-grouped',
        selectorChannelFormatFlattened: {
          selectChannelNames: '.tab',
          selectEpisodeLists: '.list',
          selectEpisodesFromList: 'a',
        },
      },
      subscriptionUrl: 'https://example.com/sub.json',
      subscriptionName: 'test-sub',
    };

    const fullTitle = '你好，我是受心上人所托来做恋爱药的魔女。';

    it('falls back to short core when site is reachable with 0 hits and still filters by full title', async () => {
      const svc = new SourceSearchService({} as any);
      const fetchedUrls: string[] = [];

      jest
        .spyOn(svc as any, 'fetchText')
        .mockImplementation(async (url: string) => {
          fetchedUrls.push(url);
          if (
            url.includes(encodeURIComponent('我是受心上人所托来做恋爱药的魔女'))
          ) {
            return '<html><body><div class="empty">没有找到</div></body></html>';
          }
          if (url.includes(encodeURIComponent('恋爱药的魔女'))) {
            return `<html><body>
              <a class="vod" href="/vod/1.html" title="完全无关的新番">完全无关的新番</a>
              <a class="vod" href="/vod/2.html" title="你好、我是受心上人委托来做恋爱药的魔女">你好、我是受心上人委托来做恋爱药的魔女</a>
            </body></html>`;
          }
          if (url === 'https://example.com/vod/2.html') {
            return `<html><body>
              <span class="tab">默认线路</span>
              <div class="list"><a href="/play/2-1.html">第01集</a></div>
            </body></html>`;
          }
          return '';
        });

      const hits = await svc.searchOne({
        factoryId: entry.factoryId,
        name: entry.name,
        searchConfig: entry.searchConfig,
        keyword: fullTitle,
        episodeSort: 1,
      });

      expect(fetchedUrls).toHaveLength(3);
      expect(fetchedUrls[0]).toContain(
        encodeURIComponent('我是受心上人所托来做恋爱药的魔女'),
      );
      expect(fetchedUrls[1]).toContain(encodeURIComponent('恋爱药的魔女'));
      expect(hits).toHaveLength(1);
      expect(hits[0].title).toContain('你好、我是受心上人委托来做恋爱药的魔女');
      expect(hits[0].uri).toBe('https://example.com/play/2-1.html');
    });

    it('does not issue secondary short-core request when site is unreachable or gated by captcha', async () => {
      const svc = new SourceSearchService({} as any);
      const fetchMock = jest
        .spyOn(svc as any, 'fetchText')
        .mockRejectedValueOnce(new Error('connect ETIMEDOUT'))
        .mockResolvedValueOnce(
          '<html><title>Just a moment...</title><div class="cf-challenge"></div></html>',
        );

      const hitsErr = await svc.searchOne({
        factoryId: entry.factoryId,
        name: entry.name,
        searchConfig: entry.searchConfig,
        keyword: fullTitle,
        episodeSort: 1,
      });
      const hitsCaptcha = await svc.searchOne({
        factoryId: entry.factoryId,
        name: entry.name,
        searchConfig: entry.searchConfig,
        keyword: fullTitle,
        episodeSort: 1,
      });

      expect(hitsErr).toEqual([]);
      expect(hitsCaptcha).toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
});
