import { BadRequestException } from '@nestjs/common';
import { aiConfig, qbittorrentConfig } from 'src/core/config/config';
import { AdminConfigService } from './admin-config.service';

describe('AdminConfigService', () => {
  const initialAiEnabled = aiConfig.enabled;
  const initialDailyQuota = aiConfig.dailyQuota;
  const initialHistoryWindow = aiConfig.historyWindow;
  const initialQbEnabled = qbittorrentConfig.enabled;

  const actor = {
    userId: 'root-1',
    username: 'admin',
    ip: '127.0.0.1',
    userAgent: 'jest',
  };

  let repo: { find: jest.Mock };
  let audit: { record: jest.Mock };
  let connection: { transaction: jest.Mock };
  let service: AdminConfigService;

  beforeEach(() => {
    aiConfig.enabled = initialAiEnabled;
    aiConfig.dailyQuota = initialDailyQuota;
    aiConfig.historyWindow = initialHistoryWindow;
    qbittorrentConfig.enabled = initialQbEnabled;

    repo = { find: jest.fn().mockResolvedValue([]) };
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    connection = {
      transaction: jest.fn(async (cb) => {
        const manager = {
          getRepository: () => ({
            create: (v: any) => v,
            save: async (v: any) => ({ ...v, update_time: new Date() }),
          }),
        };
        return cb(manager);
      }),
    };
    service = new AdminConfigService(
      repo as any,
      connection as any,
      audit as any,
    );
  });

  afterAll(() => {
    aiConfig.enabled = initialAiEnabled;
    aiConfig.dailyQuota = initialDailyQuota;
    aiConfig.historyWindow = initialHistoryWindow;
    qbittorrentConfig.enabled = initialQbEnabled;
  });

  it('rejects non-whitelisted keys like DB_PASSWORD or JWT_SECRET', async () => {
    await expect(
      service.update(actor, 'DB_PASSWORD', 'hacked'),
    ).rejects.toThrow(BadRequestException);
    expect(connection.transaction).not.toHaveBeenCalled();
  });

  it('validates boolean and integer bounds strictly', async () => {
    await expect(service.update(actor, 'ai.enabled', 'maybe')).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.update(actor, 'ai.dailyQuota', -1)).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      service.update(actor, 'ai.historyWindow', 100),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.update(actor, 'ai.historyWindow', 3.5),
    ).rejects.toThrow(BadRequestException);
  });

  it('updates runtime config and records audit inside transaction', async () => {
    const updated = await service.update(actor, 'ai.dailyQuota', 88);
    expect(updated.value).toBe(88);
    expect(updated.overridden).toBe(true);
    expect(aiConfig.dailyQuota).toBe(88);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'config.update',
        targetId: 'ai.dailyQuota',
        detail: { from: initialDailyQuota, to: 88 },
      }),
      expect.anything(),
    );
  });

  it('does not mutate in-memory config if DB transaction rolls back', async () => {
    connection.transaction.mockRejectedValueOnce(new Error('db write failed'));
    await expect(service.update(actor, 'ai.enabled', false)).rejects.toThrow(
      'db write failed',
    );
    expect(aiConfig.enabled).toBe(initialAiEnabled);
  });

  it('onModuleInit loads valid persisted rows and skips invalid or unknown ones', async () => {
    repo.find.mockResolvedValue([
      { config_key: 'ai.dailyQuota', config_value: '120' },
      { config_key: 'ai.enabled', config_value: 'false' },
      { config_key: 'ai.historyWindow', config_value: 'not-a-number' },
      { config_key: 'unknown.key', config_value: '1' },
    ]);

    await service.onModuleInit();
    expect(aiConfig.dailyQuota).toBe(120);
    expect(aiConfig.enabled).toBe(false);
    expect(aiConfig.historyWindow).toBe(initialHistoryWindow);
  });
});
