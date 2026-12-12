import { Injectable } from '@nestjs/common';

export interface RoomMuteRecord {
  userId: string;
  /** 截止时间戳（毫秒）；null 表示本场永久禁言直到房间销毁或手动解禁 */
  mutedUntil: number | null;
  reason: string;
  byUserId: string;
  createdAt: number;
}

export interface RoomKickRecord {
  userId: string;
  reason: string;
  byUserId: string;
  createdAt: number;
}

/**
 * 房间级临时权控状态（禁言 / 踢出禁止重入）。
 *
 * 放映室与点播室均为「空房即销毁」的临时会话（单实例部署），
 * 内存 Map 随 `RoomService.destroyRoom` 自动回收，免去临时房间的 DB 迁移开销。
 * 全站封禁仍走 `AdminUserService.setBanned` 持久化至 `user.disabled_at`。
 */
@Injectable()
export class RoomModerationService {
  private readonly mutedByGroup = new Map<
    string,
    Map<string, RoomMuteRecord>
  >();
  private readonly kickedByGroup = new Map<
    string,
    Map<string, RoomKickRecord>
  >();

  mute(
    groupId: string,
    userId: string,
    durationSeconds: number | null,
    byUserId: string,
    reason = '',
  ): RoomMuteRecord {
    const now = Date.now();
    const record: RoomMuteRecord = {
      userId,
      mutedUntil:
        durationSeconds && durationSeconds > 0
          ? now + durationSeconds * 1000
          : null,
      reason: reason.trim().slice(0, 200),
      byUserId,
      createdAt: now,
    };
    let map = this.mutedByGroup.get(groupId);
    if (!map) {
      map = new Map();
      this.mutedByGroup.set(groupId, map);
    }
    map.set(userId, record);
    return record;
  }

  unmute(groupId: string, userId: string): boolean {
    const map = this.mutedByGroup.get(groupId);
    if (!map) return false;
    const removed = map.delete(userId);
    if (map.size === 0) this.mutedByGroup.delete(groupId);
    return removed;
  }

  getMute(
    groupId: string,
    userId: string,
    now = Date.now(),
  ): RoomMuteRecord | null {
    const map = this.mutedByGroup.get(groupId);
    if (!map) return null;
    const record = map.get(userId);
    if (!record) return null;
    if (record.mutedUntil != null && record.mutedUntil <= now) {
      map.delete(userId);
      if (map.size === 0) this.mutedByGroup.delete(groupId);
      return null;
    }
    return record;
  }

  kick(
    groupId: string,
    userId: string,
    byUserId: string,
    reason = '',
  ): RoomKickRecord {
    const record: RoomKickRecord = {
      userId,
      reason: reason.trim().slice(0, 200),
      byUserId,
      createdAt: Date.now(),
    };
    let map = this.kickedByGroup.get(groupId);
    if (!map) {
      map = new Map();
      this.kickedByGroup.set(groupId, map);
    }
    map.set(userId, record);
    return record;
  }

  getKick(groupId: string, userId: string): RoomKickRecord | null {
    return this.kickedByGroup.get(groupId)?.get(userId) ?? null;
  }

  isKicked(groupId: string, userId: string): boolean {
    return Boolean(this.getKick(groupId, userId));
  }

  clearRoom(groupId: string): void {
    this.mutedByGroup.delete(groupId);
    this.kickedByGroup.delete(groupId);
  }
}
