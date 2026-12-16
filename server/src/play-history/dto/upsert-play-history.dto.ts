import { Type } from 'class-transformer';
import {
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class UpsertPlayHistoryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  bangumi_id: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  cover?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  episode_sort?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  episode_name?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position_sec?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  duration_sec?: number;

  /** 客户端记录的播放时间戳（ms），服务端会钳制在近 30 天至当前+60s 范围内 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  watched_at?: number;
}
