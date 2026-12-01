import { Controller, Get, Query } from '@nestjs/common';
import { BangumiService } from './bangumi.service';
import { HotQueryDto } from './dto/hot-query.dto';

/**
 * 公共 Bangumi 聚合接口（无需登录）：
 * - GET /api/bangumi/calendar：融合每周放送、最新已播话数、停更状态与 bangumi-data 放送时刻
 * - GET /api/bangumi/hot：当季/近三年高分/经典混合热榜（按小时轮换）
 */
@Controller('bangumi')
export class BangumiController {
  constructor(private readonly bangumiService: BangumiService) {}

  @Get('calendar')
  getCalendar() {
    return this.bangumiService.getCalendar();
  }

  @Get('hot')
  getHot(@Query() query: HotQueryDto) {
    return this.bangumiService.getHot(query.limit ?? 24);
  }
}
