import {
  BadRequestException,
  Controller,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Query,
} from '@nestjs/common';
import { BangumiService } from './bangumi.service';
import { EpisodesQueryDto } from './dto/episodes-query.dto';
import { HotQueryDto } from './dto/hot-query.dto';

/**
 * 公共 Bangumi 聚合接口（无需登录）：
 * - GET /api/bangumi/calendar：融合每周放送、最新已播话数、停更状态与 bangumi-data 放送时刻
 * - GET /api/bangumi/hot：当季/近三年高分/经典混合热榜（按小时轮换）
 * - GET /api/bangumi/subjects/:id：番剧条目详情（15 分钟缓存）
 * - GET /api/bangumi/subjects/:id/episodes：剧集列表（30 分钟缓存，三路兜底）
 */
@Controller('bangumi')
export class BangumiController {
  constructor(private readonly bangumiService: BangumiService) {}

  @Get('calendar')
  @Header('Cache-Control', 'no-store')
  getCalendar() {
    return this.bangumiService.getCalendar();
  }

  @Get('hot')
  @Header('Cache-Control', 'no-store')
  getHot(@Query() query: HotQueryDto) {
    return this.bangumiService.getHot(query.limit ?? 24);
  }

  @Get('subjects/:id')
  @Header('Cache-Control', 'no-store')
  getSubject(@Param('id', ParseIntPipe) id: number) {
    if (id <= 0) {
      throw new BadRequestException('条目 ID 必须为正整数');
    }
    return this.bangumiService.getSubject(id);
  }

  @Get('subjects/:id/episodes')
  @Header('Cache-Control', 'no-store')
  getSubjectEpisodes(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: EpisodesQueryDto,
  ) {
    if (id <= 0) {
      throw new BadRequestException('条目 ID 必须为正整数');
    }
    return this.bangumiService.getSubjectEpisodes(id, query);
  }
}
