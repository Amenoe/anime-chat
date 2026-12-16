import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, ValidateNested } from 'class-validator';
import { UpsertPlayHistoryDto } from './upsert-play-history.dto';

export class SyncPlayHistoryDto {
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => UpsertPlayHistoryDto)
  items: UpsertPlayHistoryDto[];
}
