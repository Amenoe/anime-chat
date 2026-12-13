import type { ParsedMediaSourceEntry } from '../../media-source/media-source.service';
import {
  episodeScore,
  resolveEffectiveTier,
  titleKeywordScore,
} from './source-helpers';
import type {
  MediaSourceSearchEngine,
  PlayCandidate,
  SourceFetchTextFn,
} from './source.types';

export type RssItem = {
  title: string;
  link: string;
  enclosure: string;
  magnet: string;
};

/**
 * RSS / BT 数据源解析引擎（`factoryId: 'rss'`，如动漫花园、蜜柑、AnimeGarden）。
 */
export class RssSourceEngine implements MediaSourceSearchEngine {
  readonly factoryId = 'rss';

  constructor(private readonly fetchText: SourceFetchTextFn) {}

  async search(
    entry: ParsedMediaSourceEntry,
    keyword: string,
    episodeSort: number,
    matchKeyword = keyword,
  ): Promise<PlayCandidate[]> {
    const sc = entry.searchConfig || {};
    const template = String(sc.searchUrl || '');
    if (!template) return [];

    // AnimeGarden 等 URL 内 JSON 占位：keyword 需编码
    const url = template.replace(/\{keyword\}/g, encodeURIComponent(keyword));
    const xml = await this.fetchText(url, {
      accept: 'application/rss+xml, application/xml, text/xml, */*',
    });
    const items = this.parseRssItems(xml);
    const filterEp = sc.filterByEpisodeSort !== false;
    const tier = resolveEffectiveTier(entry);

    const scored: PlayCandidate[] = [];
    for (const item of items) {
      const uri = item.magnet || item.enclosure || item.link;
      if (!uri) continue;
      if (!uri.startsWith('magnet:') && !/^https?:\/\//i.test(uri)) continue;

      let score = 10;
      score += titleKeywordScore(item.title, matchKeyword);
      score += episodeScore(item.title, episodeSort);

      scored.push({
        kind: 'bt',
        title: item.title,
        uri: item.magnet || uri,
        sourceName: entry.name,
        subscriptionName: entry.subscriptionName,
        factoryId: this.factoryId,
        tier,
        score,
        episodeSort,
      });
    }

    // 有精确集数优先；若过滤后为空则回退全部（避免 0 结果）
    if (filterEp) {
      const matched = scored.filter((c) => c.score >= 40);
      if (matched.length) return matched;
    }
    return scored;
  }

  parseRssItems(xml: string): RssItem[] {
    const items: RssItem[] = [];
    const parts = xml.split(/<item[\s>]/i);
    for (let i = 1; i < parts.length; i++) {
      const block = parts[i].split(/<\/item>/i)[0] || '';
      const title = this.xmlTag(block, 'title');
      const link = this.xmlTag(block, 'link');
      const enclosure =
        block.match(/enclosure[^>]+url=["']([^"']+)["']/i)?.[1] || '';
      let magnet = '';
      const mag = block.match(/magnet:\?[^<"'\s]+/i);
      if (mag) magnet = mag[0].replace(/&amp;/g, '&');
      const desc = this.xmlTag(block, 'description');
      if (!magnet) {
        const m2 = desc.match(/magnet:\?[^<"'\s]+/i);
        if (m2) magnet = m2[0].replace(/&amp;/g, '&');
      }
      // nyaa: <link> 常是详情，enclosure/torrent 在 guid
      const guid = this.xmlTag(block, 'guid');
      items.push({
        title: this.decodeXml(title),
        link: this.decodeXml(link || guid),
        enclosure: this.decodeXml(enclosure),
        magnet,
      });
    }
    return items;
  }

  private xmlTag(block: string, tag: string): string {
    const re = new RegExp(
      `<${tag}[^>]*>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))</${tag}>`,
      'i',
    );
    const m = block.match(re);
    return (m?.[1] ?? m?.[2] ?? '').trim();
  }

  private decodeXml(s: string): string {
    return s
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
  }
}
