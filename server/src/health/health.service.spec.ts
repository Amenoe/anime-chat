import { ServiceUnavailableException } from '@nestjs/common';
import { aiConfig, qbittorrentConfig } from 'src/core/config/config';
import { HealthService } from './health.service';

describe('HealthService', () => {
  const origAiEnabled = aiConfig.enabled;
  const origQbEnabled = qbittorrentConfig.enabled;

  let connection: { query: jest.Mock };
  let service: HealthService;

  beforeEach(() => {
    aiConfig.enabled = false;
    qbittorrentConfig.enabled = false;
    connection = {
      query: jest.fn(),
    };
    service = new HealthService(connection as any);
  });

  afterAll(() => {
    aiConfig.enabled = origAiEnabled;
    qbittorrentConfig.enabled = origQbEnabled;
  });

  it('checkPublic returns ok with database latency when SELECT 1 succeeds', async () => {
    connection.query.mockResolvedValue([{ '1': 1 }]);
    const res = await service.checkPublic();

    expect(res.status).toBe('ok');
    expect(res.checks.database.ok).toBe(true);
    expect(typeof res.uptimeSec).toBe('number');
  });

  it('checkPublic throws 503 ServiceUnavailableException when database is unreachable', async () => {
    connection.query.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(service.checkPublic()).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it('getSystemHealth reports degraded with warning when database check fails', async () => {
    connection.query.mockRejectedValue(new Error('ETIMEDOUT'));
    const res = await service.getSystemHealth();

    expect(res.status).toBe('degraded');
    expect(res.database.ok).toBe(false);
    expect(res.warnings.some((w) => w.includes('数据库连接异常'))).toBe(true);
    expect(res.directories).toHaveLength(3);
  });

  it('getSystemHealth reports runtime counts when database is healthy', async () => {
    connection.query
      .mockResolvedValueOnce([{ '1': 1 }]) // SELECT 1
      .mockResolvedValueOnce([{ cnt: '3' }]) // public rooms
      .mockResolvedValueOnce([{ cnt: '12' }]); // online users

    const res = await service.getSystemHealth();
    expect(res.database.ok).toBe(true);
    expect(res.runtime).toEqual({ publicRooms: 3, onlineUsers: 12 });
    expect(res.memory.rssBytes).toBeGreaterThan(0);
  });
});
