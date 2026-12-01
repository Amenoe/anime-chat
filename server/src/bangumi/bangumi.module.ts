import { Module } from '@nestjs/common';
import { BangumiController } from './bangumi.controller';
import { BangumiService } from './bangumi.service';

@Module({
  controllers: [BangumiController],
  providers: [BangumiService],
  exports: [BangumiService],
})
export class BangumiModule {}
