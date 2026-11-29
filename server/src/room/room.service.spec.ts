import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { RoomService } from './room.service';

function makeQueryBuilder(result: unknown) {
  return {
    select: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    groupBy: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(result),
    getRawMany: jest.fn().mockResolvedValue(result),
  };
}

describe('RoomService', () => {
  let groupRepo: any;
  let msgRepo: any;
  let mapRepo: any;
  let userRepo: any;
  let service: RoomService;

  beforeEach(() => {
    groupRepo = {
      create: jest.fn((v) => v),
      save: jest.fn(async (v) => v),
      findOne: jest.fn(),
      remove: jest.fn(),
      createQueryBuilder: jest.fn(),
    };
    msgRepo = { find: jest.fn(), remove: jest.fn() };
    mapRepo = {
      find: jest.fn(),
      remove: jest.fn(),
      createQueryBuilder: jest.fn(),
    };
    userRepo = { createQueryBuilder: jest.fn() };
    service = new RoomService(groupRepo, msgRepo, mapRepo, userRepo);
  });

  it('createVodRoom creates private room unbound to anime (anime_id=0, is_public=0)', async () => {
    const room = await service.createVodRoom('u1', '   周末电影夜   ');
    expect(room.anime_id).toBe(0);
    expect(room.is_public).toBe(0);
    expect(room.group_name).toBe('周末电影夜');
    expect(room.host_user_id).toBe('u1');
    expect(room.season_id).toBeTruthy();
  });

  it('createRoom populates default group_name and trims cover', async () => {
    const room = await service.createRoom('u1', {
      anime_id: 10380,
      episode_sort: 5,
      cover: '  https://example.com/cover.jpg  ',
    });
    expect(room.group_name).toBe('番剧 #10380 第 5 话');
    expect(room.cover).toBe('https://example.com/cover.jpg');
    expect(room.playback_status).toBe('idle');
  });

  it('listPublic escapes LIKE wildcards and sorts by online_count > playing > create_time', async () => {
    const groups = [
      {
        group_id: 'g-idle-new',
        season_id: 's1',
        anime_id: 1,
        group_name: '100% 番剧A',
        cover: null,
        playback_status: 'idle',
        playback_episode_sort: 1,
        playback_title: '',
        host_user_id: 'h1',
        create_time: '2000',
        password: 'secret-should-not-leak',
      },
      {
        group_id: 'g-playing',
        season_id: 's2',
        anime_id: 2,
        group_name: '100% 番剧B',
        cover: 'https://img/b.jpg',
        playback_status: 'playing',
        playback_episode_sort: 2,
        playback_title: 'EP2',
        host_user_id: 'h2',
        create_time: '1000',
      },
      {
        group_id: 'g-popular',
        season_id: 's3',
        anime_id: 3,
        group_name: '100% 番剧C',
        cover: null,
        playback_status: 'idle',
        playback_episode_sort: 3,
        playback_title: '',
        host_user_id: 'h1',
        create_time: '500',
      },
    ];

    const gQb = makeQueryBuilder(groups);
    const mQb = makeQueryBuilder([
      { group_id: 'g-popular', cnt: '5' },
      { group_id: 'g-playing', cnt: '1' },
      { group_id: 'g-idle-new', cnt: '1' },
    ]);
    const uQb = makeQueryBuilder([
      { user_id: 'h1', nickname: 'Alice', avatar: '/a.png' },
      { user_id: 'h2', nickname: 'Bob', avatar: '/b.png' },
    ]);

    groupRepo.createQueryBuilder.mockReturnValue(gQb);
    mapRepo.createQueryBuilder.mockReturnValue(mQb);
    userRepo.createQueryBuilder.mockReturnValue(uQb);

    const list = await service.listPublic(10, '100%_test');

    expect(gQb.where).toHaveBeenCalledWith('g.anime_id > 0');
    expect(gQb.andWhere).toHaveBeenCalledWith('g.is_public = 1');
    expect(gQb.andWhere).toHaveBeenCalledWith(
      "(g.group_name LIKE :kw ESCAPE '!' OR g.playback_title LIKE :kw ESCAPE '!')",
      { kw: '%100!%!_test%' },
    );

    expect(list.map((r) => r.group_id)).toEqual([
      'g-popular',
      'g-playing',
      'g-idle-new',
    ]);
    expect(list[0].online_count).toBe(5);
    expect(list[0].host_nickname).toBe('Alice');
    expect('password' in list[2]).toBe(false);
  });

  it('updatePlayback enforces host permission and room existence', async () => {
    groupRepo.findOne.mockResolvedValue(null);
    await expect(
      service.updatePlayback('missing', 'u1', { playback_status: 'playing' }),
    ).rejects.toThrow(NotFoundException);

    groupRepo.findOne.mockResolvedValue({
      group_id: 'g1',
      host_user_id: 'owner',
    });
    await expect(
      service.updatePlayback('g1', 'intruder', { playback_status: 'playing' }),
    ).rejects.toThrow(ForbiddenException);

    const updated = await service.updatePlayback('g1', 'owner', {
      playback_status: 'playing',
      playback_position: 42,
    });
    expect(updated.playback_status).toBe('playing');
    expect(updated.playback_position).toBe(42);
    expect(updated.playback_updated_at).toBeInstanceOf(Date);
  });
});
