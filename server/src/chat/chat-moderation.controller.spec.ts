import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ChatModerationController } from './chat-moderation.controller';
import { RoomModerationService } from '../room/room-moderation.service';

describe('ChatModerationController', () => {
  let groupRepo: any;
  let userRepo: any;
  let roomService: any;
  let roomModeration: RoomModerationService;
  let adminUserService: any;
  let chatGateway: any;
  let controller: ChatModerationController;

  const rootUser = {
    user_id: 'u-root',
    username: 'root',
    nickname: '超管',
    role: 'root',
  };
  const hostUser = {
    user_id: 'u-host',
    username: 'host',
    nickname: '房主',
    role: 'user',
  };
  const viewerUser = {
    user_id: 'u-viewer',
    username: 'v1',
    nickname: '观众A',
    role: 'user',
  };
  const sampleGroup = {
    group_id: 'g-1',
    season_id: 's-1',
    anime_id: 1001,
    host_user_id: 'u-host',
  };

  beforeEach(() => {
    groupRepo = {
      findOne: jest.fn(async ({ where }) =>
        where.group_id === sampleGroup.group_id ? { ...sampleGroup } : null,
      ),
    };
    userRepo = {
      findOne: jest.fn(async ({ where }) => {
        const list = [rootUser, hostUser, viewerUser];
        return list.find((u) => u.user_id === where.user_id) ?? null;
      }),
    };
    roomService = { transferHost: jest.fn(async () => ({ ...sampleGroup })) };
    roomModeration = new RoomModerationService();
    adminUserService = { setBanned: jest.fn(async () => ({})) };
    chatGateway = {
      notifyMuted: jest.fn(async () => undefined),
      notifyUnmuted: jest.fn(async () => undefined),
      evictUserFromRoom: jest.fn(async () => undefined),
      evictUserFromAllRooms: jest.fn(async () => undefined),
      isUserOnlineInRoom: jest.fn(() => true),
      notifyHostTransferred: jest.fn(async () => undefined),
    };
    controller = new ChatModerationController(
      groupRepo,
      userRepo,
      roomService,
      roomModeration,
      adminUserService,
      chatGateway,
    );
  });

  it('rejects non-host normal viewer with 403', async () => {
    await expect(
      controller.moderate({ user: viewerUser, headers: {} }, 'g-1', {
        targetUserId: 'u-host',
        action: 'mute',
        durationMinutes: 5,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('allows host to mute/kick viewer, but blocks host from global ban or targeting root', async () => {
    const res = await controller.moderate(
      { user: hostUser, headers: {} },
      'g-1',
      {
        targetUserId: 'u-viewer',
        action: 'mute',
        durationMinutes: 30,
        reason: '刷屏',
      },
    );
    expect(res.ok).toBe(true);
    expect(roomModeration.getMute('g-1', 'u-viewer')?.reason).toBe('刷屏');
    expect(chatGateway.notifyMuted).toHaveBeenCalledTimes(1);

    await expect(
      controller.moderate({ user: hostUser, headers: {} }, 'g-1', {
        targetUserId: 'u-viewer',
        action: 'ban',
        reason: '恶意广告',
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.moderate({ user: hostUser, headers: {} }, 'g-1', {
        targetUserId: 'u-root',
        action: 'kick',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('allows root to globally ban viewer and evicts them from all rooms', async () => {
    const res = await controller.moderate(
      { user: rootUser, headers: { 'user-agent': 'jest' }, ip: '127.0.0.1' },
      'g-1',
      { targetUserId: 'u-viewer', action: 'ban', reason: '发违规图' },
    );
    expect(res.ok).toBe(true);
    expect(adminUserService.setBanned).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u-root', username: 'root' }),
      'u-viewer',
      { banned: true, reason: '发违规图' },
    );
    expect(chatGateway.evictUserFromAllRooms).toHaveBeenCalledTimes(1);
  });

  it('blocks self-targeting and rejects transfer_host in VOD rooms (anime_id=0)', async () => {
    await expect(
      controller.moderate({ user: rootUser, headers: {} }, 'g-1', {
        targetUserId: 'u-root',
        action: 'kick',
      }),
    ).rejects.toThrow(BadRequestException);

    groupRepo.findOne.mockResolvedValueOnce({ ...sampleGroup, anime_id: 0 });
    await expect(
      controller.moderate({ user: hostUser, headers: {} }, 'g-1', {
        targetUserId: 'u-viewer',
        action: 'transfer_host',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
