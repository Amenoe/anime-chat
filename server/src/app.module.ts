import { Module } from '@nestjs/common';
import { UserModule } from './user/user.module';
import { GroupModule } from './group/group.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from './auth/auth.module';
import { DBConifg } from './core/config/config';
import { ChatModule } from './chat/chat.module';
import { UserAnimeModule } from './user-anime/user-anime.module';
import { StorageModule } from './storage/storage.module';
import { PlaybackModule } from './playback/playback.module';
import { MediaSourceModule } from './media-source/media-source.module';
import { RoomModule } from './room/room.module';
import { AiModule } from './ai/ai.module';
import { DanmakuModule } from './danmaku/danmaku.module';
import { TrackModule } from './track/track.module';
import { AdminModule } from './admin/admin.module';
import { HealthModule } from './health/health.module';
import { BangumiModule } from './bangumi/bangumi.module';
import { PlayHistoryModule } from './play-history/play-history.module';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      ...DBConifg,
      autoLoadEntities: true,
      // 仅开发环境默认自动同步表结构；test / production 走 docs/schema.sql 预演真实上线 DDL，
      // 确需临时自动建表时可显式设 DB_SYNCHRONIZE=true
      synchronize:
        process.env.DB_SYNCHRONIZE != null
          ? process.env.DB_SYNCHRONIZE.toLowerCase() === 'true'
          : process.env.NODE_ENV === 'development',
    }),
    StorageModule,
    UserModule,
    GroupModule,
    AuthModule,
    ChatModule,
    UserAnimeModule,
    MediaSourceModule,
    PlaybackModule,
    RoomModule,
    AiModule,
    TrackModule,
    AdminModule,
    DanmakuModule,
    HealthModule,
    BangumiModule,
    PlayHistoryModule,
  ],
})
export class AppModule {}
