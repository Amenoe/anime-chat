import type { ParsedMediaSourceEntry } from '../../media-source/media-source.service';
import { DEFAULT_SOURCE_TIER } from './source-helpers';

type HealthRecord = {
  consecutiveFailures: number;
  lastFailureAt: number;
  lastSuccessAt: number;
};

/**
 * 内存级数据源健康度与熔断降权跟踪器：
 * - 连续网络超时/拒绝连接/CF 拦截的源自动降权到搜索队尾（避免每次进房白等 8~10s）
 * - 冷却窗口（默认 5 分钟）到期后自动恢复试探，站点恢复即可自愈
 */
export class SourceHealthTracker {
  private readonly records = new Map<string, HealthRecord>();
  private readonly cooldownMs: number;

  constructor(cooldownMs = 5 * 60 * 1000) {
    this.cooldownMs = cooldownMs;
  }

  private keyOf(factoryId: string, name: string): string {
    return `${factoryId}::${name}`;
  }

  recordSuccess(factoryId: string, name: string): void {
    const key = this.keyOf(factoryId, name);
    this.records.set(key, {
      consecutiveFailures: 0,
      lastFailureAt: 0,
      lastSuccessAt: Date.now(),
    });
  }

  recordFailure(factoryId: string, name: string): void {
    const key = this.keyOf(factoryId, name);
    const prev = this.records.get(key);
    this.records.set(key, {
      consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
      lastFailureAt: Date.now(),
      lastSuccessAt: prev?.lastSuccessAt ?? 0,
    });
  }

  /** 返回降权等级：0 = 健康，1 = 偶发失败，2 = 连续失败且在冷却期内 */
  getPenalty(factoryId: string, name: string, now = Date.now()): number {
    const rec = this.records.get(this.keyOf(factoryId, name));
    if (!rec || rec.consecutiveFailures <= 0) return 0;
    if (now - rec.lastFailureAt > this.cooldownMs) return 0;
    return rec.consecutiveFailures >= 2 ? 2 : 1;
  }

  /** 按（健康惩罚 → tier 阶级 → 原始订阅顺序）稳定排序 */
  sortEntries<
    T extends Pick<ParsedMediaSourceEntry, 'factoryId' | 'name' | 'tier'>,
  >(entries: T[]): T[] {
    const now = Date.now();
    return entries
      .map((entry, idx) => ({
        entry,
        idx,
        penalty: this.getPenalty(entry.factoryId, entry.name, now),
        tier:
          typeof entry.tier === 'number' && Number.isFinite(entry.tier)
            ? entry.tier
            : DEFAULT_SOURCE_TIER,
      }))
      .sort((a, b) => {
        if (a.penalty !== b.penalty) return a.penalty - b.penalty;
        if (a.tier !== b.tier) return a.tier - b.tier;
        return a.idx - b.idx;
      })
      .map((x) => x.entry);
  }
}
