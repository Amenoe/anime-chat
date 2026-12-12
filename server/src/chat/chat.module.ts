import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminModule } from 'src/admin/admin.module';
import { Anime } from 'src/anime/entities/anime.entity';
import { Group } from 'src/group/entities/group.entity';
import { GroupMessage } from 'src/group/entities/group_message.entity';
import { GroupUserMap } from 'src/group/entities/group_user_map.entity';
import { RoomModule } from 'src/room/room.module';
import { User } from 'src/user/entities/user.entity';
import { ChatGateway } from './chat.gateway';
import { ChatMediaController } from './chat-media.controller';
import { ChatMediaService } from './chat-media.service';
import { ChatModerationController } from './chat-moderation.controller';
import { ChatService } from './chat.service';
import { UserSticker } from './entities/user-sticker.entity';
import { UserStickerController } from './user-sticker.controller';
import { UserStickerService } from './user-sticker.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      User,
      Anime,
      Group,
      GroupUserMap,
      GroupMessage,
      UserSticker,
    ]),
    RoomModule,
    AdminModule,
  ],
  controllers: [
    ChatMediaController,
    UserStickerController,
    ChatModerationController,
  ],
  providers: [ChatGateway, ChatService, ChatMediaService, UserStickerService],
})
export class ChatModule {}
