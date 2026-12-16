import {
  PlayHistoryService,
  PLAY_HISTORY_TTL_MS,
} from './play-history.service';

describe('PlayHistoryService', () => {
  let repo: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    delete: jest.Mock;
    find: jest.Mock;
  };
  let service: PlayHistoryService;

  beforeEach(() => {
    repo = {
      findOne: jest.fn(),
      create: jest.fn((v) => v),
      save: jest.fn(async (v) => v),
      delete: jest.fn(),
      find: jest.fn(async () => []),
    };
    service = new PlayHistoryService(repo as any);
  });

  it('upsert creates a new record with default fallback title', async () => {
    repo.findOne.mockResolvedValue(null);
    const saved = await service.upsert('u1', {
      bangumi_id: 10380,
      episode_sort: 1,
      position_sec: 504,
      duration_sec: 1450,
    });

    expect(saved).toMatchObject({
      user_id: 'u1',
      bangumi_id: 10380,
      title: '番剧 #10380',
      cover: '',
      episode_sort: 1,
      episode_name: null,
      position_sec: 504,
      duration_sec: 1450,
    });
    expect(saved.watched_at).toBeInstanceOf(Date);
  });

  it('upsert preserves existing episode_name and duration on same episode update', async () => {
    const prevTime = new Date(Date.now() - 60_000);
    repo.findOne.mockResolvedValue({
      id: 'row-1',
      user_id: 'u1',
      bangumi_id: 10380,
      title: '命运石之门',
      cover: 'https://img/sg.jpg',
      episode_sort: 1,
      episode_name: '开始与结束的序幕',
      position_sec: 120,
      duration_sec: 1450,
      watched_at: prevTime,
    });

    const saved = await service.upsert('u1', {
      bangumi_id: 10380,
      episode_sort: 1,
      position_sec: 600,
    });

    expect(saved.title).toBe('命运石之门');
    expect(saved.episode_name).toBe('开始与结束的序幕');
    expect(saved.position_sec).toBe(600);
    expect(saved.duration_sec).toBe(1450);
  });

  it('upsert resets episode_name and progress when switching to a different episode', async () => {
    repo.findOne.mockResolvedValue({
      id: 'row-1',
      user_id: 'u1',
      bangumi_id: 10380,
      title: '命运石之门',
      cover: 'https://img/sg.jpg',
      episode_sort: 1,
      episode_name: '开始与结束的序幕',
      position_sec: 1120,
      duration_sec: 1450,
      watched_at: new Date(Date.now() - 60_000),
    });

    const saved = await service.upsert('u1', {
      bangumi_id: 10380,
      episode_sort: 2,
    });

    expect(saved.episode_sort).toBe(2);
    expect(saved.episode_name).toBeNull();
    expect(saved.position_sec).toBe(0);
    expect(saved.duration_sec).toBe(0);
  });

  it('syncBatch ignores stale entries older than existing row or 30d window', async () => {
    const now = Date.now();
    const newerExisting = {
      id: 'row-1',
      user_id: 'u1',
      bangumi_id: 10380,
      title: '命运石之门',
      cover: '',
      episode_sort: 3,
      episode_name: null,
      position_sec: 300,
      duration_sec: 1450,
      watched_at: new Date(now - 10_000),
    };
    repo.findOne.mockImplementation(async ({ where }) =>
      where.bangumi_id === 10380 ? newerExisting : null,
    );
    repo.find.mockResolvedValue([newerExisting]);

    const res = await service.syncBatch('u1', [
      {
        bangumi_id: 10380,
        title: '旧记录',
        episode_sort: 1,
        watched_at: now - 3_600_000,
      },
      {
        bangumi_id: 99999,
        title: '过期记录',
        watched_at: now - PLAY_HISTORY_TTL_MS - 10_000,
      },
      {
        bangumi_id: 20001,
        title: '新同步番剧',
        episode_sort: 2,
        watched_at: now - 5_000,
      },
    ]);

    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'u1',
        bangumi_id: 20001,
        title: '新同步番剧',
      }),
    );
    expect(res).toEqual([newerExisting]);
  });

  it('remove returns deleted status based on affected count', async () => {
    repo.delete.mockResolvedValue({ affected: 1 });
    await expect(service.remove('u1', 10380)).resolves.toEqual({
      deleted: true,
    });

    repo.delete.mockResolvedValue({ affected: 0 });
    await expect(service.remove('u1', 99999)).resolves.toEqual({
      deleted: false,
    });
  });
});
