import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  AdminUserService,
  type AdminActor,
} from 'src/admin/admin-user.service';
import { Group } from 'src/group/entities/group.entity';
import { RoomModerationService } from 'src/room/room-moderation.service';
import { RoomService } from 'src/room/room.service';
import { User } from 'src/user/entities/user.entity';
import { extractClientIp } from 'src/utils/ip';
import { ChatGateway } from './chat.gateway';
import { ModerateRoomDto } from './dto/moderate-room.dto';

/**
 * 聊天室管理操作（JWT 鉴权，不信任 socket 握手 query）：
 * - 全站管理员（role === 'root'）：任意房间可执行 mute / unmute / kick / transfer_host / ban（全站封禁）
 * - 房主（group.host_user_id === actor）：本房间对普通成员可执行 mute / unmute / kick / transfer_host，禁止 ban
 */
@Controller('chat/rooms')
export class ChatModerationController {
  constructor(
    @InjectRepository(Group)
    private readonly groupRepo: Repository<Group>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly roomService: RoomService,
    private readonly roomModeration: RoomModerationService,
    private readonly adminUserService: AdminUserService,
    private readonly chatGateway: ChatGateway,
  ) {}

  @UseGuards(AuthGuard('jwt'))
  @Post(':groupId/moderate')
  async moderate(
    @Req() req,
    @Param('groupId') groupId: string,
    @Body() dto: ModerateRoomDto,
  ) {
    const actor: User = req.user;
    const group = await this.groupRepo.findOne({
      where: { group_id: groupId },
    });
    if (!group) {
      throw new NotFoundException('房间不存在');
    }

    const isRoot = actor.role === 'root';
    const isHost = group.host_user_id === actor.user_id;
    if (!isRoot && !isHost) {
      throw new ForbiddenException('只有管理员或房主可以执行此操作');
    }

    if (dto.targetUserId === actor.user_id) {
      throw new BadRequestException('不能对自己执行该操作');
    }

    const target = await this.userRepo.findOne({
      where: { user_id: dto.targetUserId },
    });
    if (!target) {
      throw new NotFoundException('目标用户不存在');
    }

    if (target.role === 'root') {
      throw new ForbiddenException('不能对站点管理员执行该操作');
    }
    if (!isRoot && group.host_user_id === target.user_id) {
      throw new ForbiddenException('不能对房主执行该操作');
    }

    const reason = (dto.reason || '').trim();

    switch (dto.action) {
      case 'mute': {
        const durationSec =
          dto.durationMinutes && dto.durationMinutes > 0
            ? dto.durationMinutes * 60
            : null;
        const record = this.roomModeration.mute(
          groupId,
          target.user_id,
          durationSec,
          actor.user_id,
          reason,
        );
        await this.chatGateway.notifyMuted(
          groupId,
          target,
          actor,
          record,
          dto.durationMinutes || 0,
        );
        return {
          ok: true,
          action: dto.action,
          target_user_id: target.user_id,
          muted_until: record.mutedUntil,
        };
      }

      case 'unmute': {
        this.roomModeration.unmute(groupId, target.user_id);
        await this.chatGateway.notifyUnmuted(groupId, target, actor);
        return {
          ok: true,
          action: dto.action,
          target_user_id: target.user_id,
        };
      }

      case 'kick': {
        this.roomModeration.kick(
          groupId,
          target.user_id,
          actor.user_id,
          reason,
        );
        await this.chatGateway.evictUserFromRoom(
          groupId,
          target,
          actor,
          'kicked',
          reason,
        );
        return {
          ok: true,
          action: dto.action,
          target_user_id: target.user_id,
        };
      }

      case 'ban': {
        if (!isRoot) {
          throw new ForbiddenException('只有站点管理员可以全站封禁账号');
        }
        const banReason = reason || '聊天室违规';
        const adminActor: AdminActor = {
          userId: actor.user_id,
          username: actor.username,
          ip: extractClientIp(req),
          userAgent:
            typeof req.headers?.['user-agent'] === 'string'
              ? req.headers['user-agent']
              : '',
        };
        await this.adminUserService.setBanned(adminActor, target.user_id, {
          banned: true,
          reason: banReason,
        });
        await this.chatGateway.evictUserFromAllRooms(
          target,
          actor,
          banReason,
          groupId,
        );
        return {
          ok: true,
          action: dto.action,
          target_user_id: target.user_id,
        };
      }

      case 'transfer_host': {
        if (group.anime_id === 0) {
          throw new BadRequestException('点播室不支持转让房主');
        }
        if (!this.chatGateway.isUserOnlineInRoom(groupId, target.user_id)) {
          throw new BadRequestException('对方不在当前房间，无法转让房主');
        }
        await this.roomService.transferHost(groupId, target.user_id);
        await this.chatGateway.notifyHostTransferred(group, target, actor);
        return {
          ok: true,
          action: dto.action,
          target_user_id: target.user_id,
        };
      }
    }
  }
}
