import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Group } from '../group/entities/group.entity';
import { GroupMessage } from '../group/entities/group_message.entity';
import { GroupUserMap } from '../group/entities/group_user_map.entity';
import { User } from '../user/entities/user.entity';
import { RoomService } from './room.service';
import { RoomController } from './room.controller';
import { RoomModerationService } from './room-moderation.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Group, GroupMessage, GroupUserMap, User]),
  ],
  controllers: [RoomController],
  providers: [RoomService, RoomModerationService],
  exports: [RoomService, RoomModerationService],
})
export class RoomModule {}
