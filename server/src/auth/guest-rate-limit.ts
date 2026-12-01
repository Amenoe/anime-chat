import { HttpException, HttpStatus } from '@nestjs/common';

interface RateRule {
  windowMs: number;
  max: number;
}

const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', '']);
const MAX_TRACKED_IPS = 5000;

/**
 * 游客建号接口的轻量内存滑动窗口限流器。
 *
 * - 公网 IP：默认 1 分钟最多 10 次、1 小时最多 30 次，防止匿名刷库。
 * - 本机回环与 CI/E2E（或 `GUEST_RATE_LIMIT_MAX` 显式配置）：大幅放宽，避免本地调试与测试误伤。
 */
export class GuestRateLimiter {
  private readonly hits = new Map<string, number[]>();

  consume(rawIp: string): void {
    const ip = normalizeIp(rawIp);
    const rules = resolveRules(ip);
    const now = Date.now();
    const maxWindow = Math.max(...rules.map((r) => r.windowMs));

    const prev = this.hits.get(ip) ?? [];
    const active = prev.filter((ts) => now - ts < maxWindow);

    for (const rule of rules) {
      const count = active.filter((ts) => now - ts < rule.windowMs).length;
      if (count >= rule.max) {
        this.hits.set(ip, active);
        throw new HttpException(
          '游客账号分配过于频繁，请稍后再试',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    active.push(now);
    // 重新写入以保持 LRU 插入顺序
    this.hits.delete(ip);
    this.hits.set(ip, active);
    this.evictIfNeeded(now, maxWindow);
  }

  private evictIfNeeded(now: number, maxWindow: number): void {
    if (this.hits.size <= MAX_TRACKED_IPS) return;
    for (const [key, list] of this.hits.entries()) {
      const fresh = list.filter((ts) => now - ts < maxWindow);
      if (fresh.length === 0) {
        this.hits.delete(key);
      }
      if (this.hits.size <= MAX_TRACKED_IPS) return;
    }
    while (this.hits.size > MAX_TRACKED_IPS) {
      const oldestKey = this.hits.keys().next().value;
      if (oldestKey === undefined) break;
      this.hits.delete(oldestKey);
    }
  }
}

function normalizeIp(raw: string): string {
  const first = (raw || '').split(',')[0]?.trim() || '';
  if (first.startsWith('::ffff:')) {
    return first.slice(7);
  }
  return first;
}

function resolveRules(ip: string): RateRule[] {
  const envMax = Number(process.env.GUEST_RATE_LIMIT_MAX);
  if (Number.isFinite(envMax) && envMax > 0) {
    return [{ windowMs: 60_000, max: Math.floor(envMax) }];
  }
  if (LOOPBACK_IPS.has(ip) || process.env.NODE_ENV === 'test') {
    return [
      { windowMs: 60_000, max: 300 },
      { windowMs: 3_600_000, max: 2000 },
    ];
  }
  return [
    { windowMs: 60_000, max: 10 },
    { windowMs: 3_600_000, max: 30 },
  ];
}
