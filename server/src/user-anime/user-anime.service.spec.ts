import { BadRequestException, NotFoundException } from '@nestjs/common';
import { UserAnimeService } from './user-anime.service';

describe('UserAnimeService', () => {
  let repo: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    delete: jest.Mock;
    find: jest.Mock;
  };
  let service: UserAnimeService;

  beforeEach(() => {
    repo = {
      findOne: jest.fn(),
      create: jest.fn((v) => v),
      save: jest.fn(async (v) => v),
      delete: jest.fn(),
      find: jest.fn(),
    };
    service = new UserAnimeService(repo as any);
  });

  it('upsert creates new record with defaults', async () => {
    repo.findOne.mockResolvedValue(null);
    const saved = await service.upsert('u1', {
      bangumi_id: 10380,
      status: 'wish',
      title: 'Steins;Gate',
    });

    expect(saved).toMatchObject({
      user_id: 'u1',
      bangumi_id: 10380,
      status: 'wish',
      watched_episode: 0,
      total_episodes: 0,
    });
  });

  it('upsert preserves higher watched_episode and non-zero total_episodes', async () => {
    repo.findOne.mockResolvedValue({
      user_id: 'u1',
      bangumi_id: 10380,
      status: 'watching',
      watched_episode: 8,
      total_episodes: 24,
    });

    const saved = await service.upsert('u1', {
      bangumi_id: 10380,
      status: 'watching',
      watched_episode: 2,
      total_episodes: 0,
    });

    expect(saved.watched_episode).toBe(8);
    expect(saved.total_episodes).toBe(24);
  });

  it('update auto-promotes wish -> watching when watched_episode > 0', async () => {
    repo.findOne.mockResolvedValue({
      user_id: 'u1',
      bangumi_id: 10380,
      status: 'wish',
      watched_episode: 0,
      total_episodes: 12,
    });

    const saved = await service.update('u1', 10380, { watched_episode: 1 });
    expect(saved.watched_episode).toBe(1);
    expect(saved.status).toBe('watching');
  });

  it('update auto-promotes to done when reaching total_episodes and never regresses progress', async () => {
    repo.findOne.mockResolvedValue({
      user_id: 'u1',
      bangumi_id: 10380,
      status: 'watching',
      watched_episode: 10,
      total_episodes: 12,
    });

    const done = await service.update('u1', 10380, { watched_episode: 12 });
    expect(done.status).toBe('done');
    expect(done.watched_episode).toBe(12);

    // 重看第 3 集不会回退进度，也不会把 done 回退成 watching
    repo.findOne.mockResolvedValue({ ...done });
    const rewatch = await service.update('u1', 10380, { watched_episode: 3 });
    expect(rewatch.watched_episode).toBe(12);
    expect(rewatch.status).toBe('done');
  });

  it('update respects explicit status instead of auto-promoting', async () => {
    repo.findOne.mockResolvedValue({
      user_id: 'u1',
      bangumi_id: 10380,
      status: 'watching',
      watched_episode: 11,
      total_episodes: 12,
    });

    const saved = await service.update('u1', 10380, {
      status: 'wish',
      watched_episode: 12,
    });
    expect(saved.status).toBe('wish');
  });

  it('update rejects empty payload with 400 and missing row with 404', async () => {
    repo.findOne.mockResolvedValue(null);
    await expect(
      service.update('u1', 999, { watched_episode: 1 }),
    ).rejects.toThrow(NotFoundException);

    repo.findOne.mockResolvedValue({
      user_id: 'u1',
      bangumi_id: 10380,
      status: 'wish',
      watched_episode: 0,
      total_episodes: 12,
    });
    await expect(service.update('u1', 10380, {})).rejects.toThrow(
      BadRequestException,
    );
  });
});
