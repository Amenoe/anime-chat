import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

export class EpisodesQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'limit 必须为整数' })
  @Min(1, { message: 'limit 不能小于 1' })
  @Max(200, { message: 'limit 不能超过 200' })
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'offset 必须为整数' })
  @Min(0, { message: 'offset 不能小于 0' })
  offset?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'type 必须为整数' })
  @Min(0, { message: 'type 不能小于 0' })
  @Max(6, { message: 'type 不能超过 6' })
  type?: number;
}
