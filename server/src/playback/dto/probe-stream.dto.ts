import { IsObject, IsOptional, IsString, IsUrl } from 'class-validator';

/** 流媒体候选轻量探针请求（不创建会话、不广播房间） */
export class ProbeStreamDto {
  @IsString()
  @IsUrl({ require_protocol: true })
  streamUrl: string;

  /** 源站要求的 Referer / Cookie / User-Agent 等 */
  @IsOptional()
  @IsObject()
  headers?: Record<string, string>;

  /** 数据源类型（web-selector / json-api） */
  @IsOptional()
  @IsString()
  factoryId?: string;

  /** 数据源名称，配合 factoryId 查回服务端订阅配置 */
  @IsOptional()
  @IsString()
  sourceName?: string;

  /** json-api 播放期按需签发参数（id / subjectId / channel / channelMatch） */
  @IsOptional()
  @IsObject()
  apiParams?: Record<string, string>;
}
