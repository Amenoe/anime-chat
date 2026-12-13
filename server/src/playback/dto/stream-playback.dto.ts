import {
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  MinLength,
} from 'class-validator';

/** 流媒体直链播放（m3u8 / mp4 等） */
export class StreamPlaybackDto {
  @IsString()
  @IsUrl({ require_protocol: true })
  streamUrl: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  title?: string;

  /** 源站要求的 Referer / Cookie / User-Agent 等 */
  @IsOptional()
  @IsObject()
  headers?: Record<string, string>;

  @IsOptional()
  @IsInt()
  bangumiId?: number;

  @IsOptional()
  episodeSort?: number;

  @IsOptional()
  @IsString()
  groupId?: string;

  /** 数据源类型（web-selector / json-api），用于在服务端查回完整 searchConfig */
  @IsOptional()
  @IsString()
  factoryId?: string;

  /** 数据源名称，配合 factoryId 查回服务端订阅配置（防 SSRF 且透传 matchVideo / play 阶段） */
  @IsOptional()
  @IsString()
  sourceName?: string;

  /** json-api 播放期按需签发参数（id / subjectId / channel / channelMatch） */
  @IsOptional()
  @IsObject()
  apiParams?: Record<string, string>;
}
