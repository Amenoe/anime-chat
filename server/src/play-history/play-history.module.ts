import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PlayHistory } from './entities/play-history.entity';
import { PlayHistoryController } from './play-history.controller';
import { PlayHistoryService } from './play-history.service';

@Module({
  imports: [TypeOrmModule.forFeature([PlayHistory])],
  controllers: [PlayHistoryController],
  providers: [PlayHistoryService],
  exports: [PlayHistoryService],
})
export class PlayHistoryModule {}
