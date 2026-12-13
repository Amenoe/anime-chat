import type { ParsedMediaSourceEntry } from '../../media-source/media-source.service';

export type PlayCandidate = {
  /**
   * bt = 磁力/种子；
   * stream = 流媒体（可能是剧集播放页、JSON API 虚拟播放标识或 m3u8/mp4 直链）
   * 对齐 Animeko：搜索阶段通常只给播放页/API 标识，真正视频在播放时再签发/解析。
   */
  kind: 'bt' | 'stream';
  title: string;
  /** magnet / torrent / 播放页 / JSON API 虚拟播放 URL / 直链 */
  uri: string;
  sourceName: string;
  subscriptionName: string;
  score: number;
  /** 数据源类型（web-selector / json-api / rss） */
  factoryId?: string;
  /** 有效阶级（越小越优先，0 为最高级；来自 channelTiers[channel] ?? source.tier ?? 2） */
  tier?: number;
  /** 流媒体播放可选请求头（Referer / User-Agent / Cookie 等） */
  headers?: Record<string, string>;
  episodeSort?: number;
  /** 线路名（web 多线路 / json-api 分组线路） */
  channel?: string;
  /** 是否已是可直接播放的媒体 URL */
  resolved?: boolean;
  /** json-api 播放期按需签发所需参数（仅传轻量 ID，避免暴露 API Key 或大配置） */
  apiParams?: Record<string, string>;
};

export type ResolvedMedia = {
  url: string;
  headers?: Record<string, string>;
};

export type SourceFetchTextOptions = {
  sc?: Record<string, any>;
  accept?: string;
  timeout?: number;
  extraHeaders?: Record<string, string>;
};

export type SourceFetchTextFn = (
  url: string,
  opts?: SourceFetchTextOptions,
) => Promise<string>;

export interface MediaSourceSearchEngine {
  readonly factoryId: string;
  search(
    entry: ParsedMediaSourceEntry,
    keyword: string,
    episodeSort: number,
    matchKeyword?: string,
  ): Promise<PlayCandidate[]>;
}
