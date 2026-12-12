import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export const MODERATION_ACTIONS = [
  'mute',
  'unmute',
  'kick',
  'ban',
  'transfer_host',
] as const;

export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

export class ModerateRoomDto {
  @IsString()
  @MinLength(1)
  targetUserId: string;

  @IsIn(MODERATION_ACTIONS)
  action: ModerationAction;

  /** 禁言时长（分钟）；0 或省略表示本场永久禁言 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1440)
  durationMinutes?: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}
