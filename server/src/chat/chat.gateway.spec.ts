import { ChatGateway } from './chat.gateway';
import { RoomModerationService } from 'src/room/room-moderation.service';

describe('ChatGateway reply messages', () => {
  const makeMocks = () => {
    const userQueryBuilder = {
      where: jest.fn().mockReturnThis(),
      getOne: jest.fn(),
    };
    const userRepo = {
      createQueryBuilder: jest.fn(() => userQueryBuilder),
      find: jest.fn(),
    };
    const groupMessageRepo = {
      findOne: jest.fn(),
      find: jest.fn(),
      create: jest.fn((data: any) => ({ ...data })),
      save: jest.fn(async (entity: any) => ({
        id: entity.id || 'msg-new-1',
        ...entity,
      })),
    };
    const roomModeration = new RoomModerationService();
    const gateway = new ChatGateway(
      userRepo as any,
      {} as any,
      {} as any,
      {} as any,
      groupMessageRepo as any,
      {} as any,
      roomModeration,
    );

    const roomEmit = jest.fn();
    (gateway as any).server = {
      to: jest.fn(() => ({ emit: roomEmit })),
    };

    const client = {
      id: 'sock-1',
      emit: jest.fn(),
      join: jest.fn(),
    } as any;

    return {
      gateway,
      userRepo,
      userQueryBuilder,
      groupMessageRepo,
      roomEmit,
      client,
    };
  };

  it('persists reply_to_id and broadcasts hydrated reply_to for same-room message', async () => {
    const { gateway, userQueryBuilder, groupMessageRepo, roomEmit, client } =
      makeMocks();

    userQueryBuilder.getOne
      .mockResolvedValueOnce({
        user_id: 'u-sender',
        nickname: '小樱',
        avatar: '/a.png',
        role: 'user',
        disabled_at: null,
      })
      .mockResolvedValueOnce({
        user_id: 'u-orig',
        nickname: '知世',
      });

    groupMessageRepo.findOne.mockResolvedValue({
      id: 'msg-orig-1',
      group_id: 'g-1',
      user_id: 'u-orig',
      message: '这一集太神了',
      message_type: 'text',
    });

    await gateway.sendGroupMessage(client, {
      group_id: 'g-1',
      user_id: 'u-sender',
      message: '同意！',
      message_type: 'text',
      reply_to_id: 'msg-orig-1',
    });

    expect(groupMessageRepo.findOne).toHaveBeenCalledWith({
      where: { id: 'msg-orig-1', group_id: 'g-1' },
    });
    expect(groupMessageRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        group_id: 'g-1',
        message: '同意！',
        reply_to_id: 'msg-orig-1',
      }),
    );
    expect(roomEmit).toHaveBeenCalledWith(
      'groupMessage',
      expect.objectContaining({
        code: 200,
        data: expect.objectContaining({
          id: 'msg-new-1',
          reply_to_id: 'msg-orig-1',
          reply_to: {
            id: 'msg-orig-1',
            user_id: 'u-orig',
            nickname: '知世',
            message: '这一集太神了',
            message_type: 'text',
          },
        }),
      }),
    );
  });

  it('ignores cross-room or nonexistent reply_to_id without leaking content', async () => {
    const { gateway, userQueryBuilder, groupMessageRepo, roomEmit, client } =
      makeMocks();

    userQueryBuilder.getOne.mockResolvedValueOnce({
      user_id: 'u-sender',
      nickname: '小樱',
      avatar: '',
      role: 'user',
      disabled_at: null,
    });
    groupMessageRepo.findOne.mockResolvedValue(null);

    await gateway.sendGroupMessage(client, {
      group_id: 'g-1',
      user_id: 'u-sender',
      message: '普通发言',
      message_type: 'text',
      reply_to_id: 'msg-other-room',
    });

    expect(groupMessageRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        reply_to_id: null,
      }),
    );
    expect(roomEmit).toHaveBeenCalledWith(
      'groupMessage',
      expect.objectContaining({
        code: 200,
        data: expect.objectContaining({
          reply_to_id: null,
          reply_to: null,
        }),
      }),
    );
  });

  it('batch-hydrates reply_to in history and falls back when target is missing', async () => {
    const { gateway, userRepo, groupMessageRepo, client } = makeMocks();

    // DESC order from DB: m3 -> m2 -> m1
    groupMessageRepo.find
      .mockResolvedValueOnce([
        {
          id: 'm3',
          group_id: 'g-1',
          user_id: 'u2',
          message: '追问已删消息',
          message_type: 'text',
          reply_to_id: 'm-missing',
          time: 300,
        },
        {
          id: 'm2',
          group_id: 'g-1',
          user_id: 'u2',
          message: '回复 m1',
          message_type: 'text',
          reply_to_id: 'm1',
          time: 200,
        },
        {
          id: 'm1',
          group_id: 'g-1',
          user_id: 'u1',
          message: '第一条',
          message_type: 'text',
          reply_to_id: null,
          time: 100,
        },
      ])
      .mockResolvedValueOnce([]); // extra query for m-missing returns nothing

    userRepo.find.mockResolvedValue([
      { user_id: 'u1', nickname: '甲', avatar: '', role: 'user' },
      { user_id: 'u2', nickname: '乙', avatar: '', role: 'root' },
    ]);

    await gateway.getGroupMessage(client, 'g-1');

    expect(client.emit).toHaveBeenCalledWith('chatData', [
      expect.objectContaining({
        id: 'm1',
        reply_to_id: null,
        reply_to: null,
      }),
      expect.objectContaining({
        id: 'm2',
        reply_to_id: 'm1',
        reply_to: {
          id: 'm1',
          user_id: 'u1',
          nickname: '甲',
          message: '第一条',
          message_type: 'text',
        },
      }),
      expect.objectContaining({
        id: 'm3',
        reply_to_id: 'm-missing',
        reply_to: {
          id: 'm-missing',
          user_id: '',
          nickname: '',
          message: '原消息已不可用',
          message_type: 'text',
          deleted: true,
        },
      }),
    ]);
  });
});
