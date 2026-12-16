import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { SyncPlayHistoryDto } from './dto/sync-play-history.dto';
import { UpsertPlayHistoryDto } from './dto/upsert-play-history.dto';
import { PlayHistoryService } from './play-history.service';

@Controller('play-history')
@UseGuards(AuthGuard('jwt'))
export class PlayHistoryController {
  constructor(private readonly playHistoryService: PlayHistoryService) {}

  @Get()
  list(@Req() req) {
    return this.playHistoryService.list(req.user.user_id);
  }

  @Put()
  upsert(@Req() req, @Body() dto: UpsertPlayHistoryDto) {
    return this.playHistoryService.upsert(req.user.user_id, dto);
  }

  @Post('sync')
  syncBatch(@Req() req, @Body() dto: SyncPlayHistoryDto) {
    return this.playHistoryService.syncBatch(req.user.user_id, dto.items);
  }

  @Delete(':bangumiId')
  remove(@Req() req, @Param('bangumiId', ParseIntPipe) bangumiId: number) {
    return this.playHistoryService.remove(req.user.user_id, bangumiId);
  }
}
