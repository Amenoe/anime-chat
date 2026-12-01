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

@Module({
  imports: [
    TypeOrmModule.forRoot({
      ...DBConifg,
      autoLoadEntities: true,
      // 仅开发环境自动同步表结构；生产走 docs/schema.sql / 迁移
      synchronize: process.env.NODE_ENV !== 'production',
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
  ],
})
export class AppModule {}
