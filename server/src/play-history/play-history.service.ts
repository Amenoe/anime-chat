import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { UpsertPlayHistoryDto } from './dto/upsert-play-history.dto';
import { PlayHistory } from './entities/play-history.entity';

export const PLAY_HISTORY_MAX_ITEMS = 20;
export const PLAY_HISTORY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 60 * 1000;

@Injectable()
export class PlayHistoryService {
  constructor(
    @InjectRepository(PlayHistory)
    private readonly repo: Repository<PlayHistory>,
  ) {}

  /** 查询近 30 天最近播放记录（按最近播放倒序，最多 20 条） */
  async list(userId: string): Promise<PlayHistory[]> {
    const cutoff = new Date(Date.now() - PLAY_HISTORY_TTL_MS);
    return this.repo.find({
      where: {
        user_id: userId,
        watched_at: MoreThanOrEqual(cutoff),
      },
      order: { watched_at: 'DESC' },
      take: PLAY_HISTORY_MAX_ITEMS,
    });
  }

  /**
   * 写入或更新单条播放记录（按 user_id + bangumi_id 去重）：
   * - 同集更新时保留既有集名与进度（新字段未传时不清空）；
   * - 切换集数时重置旧集的集名与秒级进度，避免把第 1 话的进度带到第 2 话。
   */
  async upsert(
    userId: string,
    dto: UpsertPlayHistoryDto,
    options?: { mergeOnlyIfNewer?: boolean },
  ): Promise<PlayHistory> {
    const now = Date.now();
    const watchedAt = this.resolveWatchedAt(dto.watched_at, now);
    const existing = await this.repo.findOne({
      where: { user_id: userId, bangumi_id: dto.bangumi_id },
    });

    if (existing) {
      const existingTs = existing.watched_at?.getTime() ?? 0;
      const incomingTs = watchedAt.getTime();
      if (options?.mergeOnlyIfNewer && incomingTs < existingTs) {
        return existing;
      }

      const nextTitle = dto.title?.trim();
      if (nextTitle) existing.title = nextTitle;
      const nextCover = dto.cover?.trim();
      if (nextCover) existing.cover = nextCover;

      const hasEpisodeSort = dto.episode_sort !== undefined;
      const nextEpSort = hasEpisodeSort
        ? dto.episode_sort ?? null
        : existing.episode_sort;
      const switchedEpisode =
        hasEpisodeSort &&
        existing.episode_sort !== null &&
        nextEpSort !== null &&
        existing.episode_sort !== nextEpSort;

      if (switchedEpisode) {
        existing.episode_sort = nextEpSort;
        existing.episode_name = dto.episode_name?.trim() || null;
        existing.position_sec = dto.position_sec ?? 0;
        existing.duration_sec = dto.duration_sec ?? 0;
      } else {
        if (hasEpisodeSort) existing.episode_sort = nextEpSort;
        if (dto.episode_name !== undefined) {
          const cleanName = dto.episode_name.trim();
          if (cleanName) existing.episode_name = cleanName;
        }
        if (dto.position_sec !== undefined) {
          existing.position_sec = dto.position_sec;
        }
        if (dto.duration_sec !== undefined && dto.duration_sec > 0) {
          existing.duration_sec = dto.duration_sec;
        }
      }

      if (!options?.mergeOnlyIfNewer || incomingTs >= existingTs) {
        existing.watched_at = watchedAt;
      }
      return this.repo.save(existing);
    }

    const row = this.repo.create({
      user_id: userId,
      bangumi_id: dto.bangumi_id,
      title: dto.title?.trim() || `番剧 #${dto.bangumi_id}`,
      cover: dto.cover?.trim() || '',
      episode_sort: dto.episode_sort ?? null,
      episode_name: dto.episode_name?.trim() || null,
      position_sec: dto.position_sec ?? 0,
      duration_sec: dto.duration_sec ?? 0,
      watched_at: watchedAt,
    });
    return this.repo.save(row);
  }

  /** 批量合并客户端本地历史（首次同步/旧本地迁移用），返回合并后的权威列表 */
  async syncBatch(
    userId: string,
    items: UpsertPlayHistoryDto[],
  ): Promise<PlayHistory[]> {
    const cutoff = Date.now() - PLAY_HISTORY_TTL_MS;
    const seen = new Set<number>();
    for (const item of items) {
      if (!item || seen.has(item.bangumi_id)) continue;
      if (item.watched_at != null && item.watched_at < cutoff) continue;
      seen.add(item.bangumi_id);
      await this.upsert(userId, item, { mergeOnlyIfNewer: true });
    }
    return this.list(userId);
  }

  /** 删除单条播放历史 */
  async remove(
    userId: string,
    bangumiId: number,
  ): Promise<{ deleted: boolean }> {
    const res = await this.repo.delete({
      user_id: userId,
      bangumi_id: bangumiId,
    });
    return { deleted: (res.affected ?? 0) > 0 };
  }

  private resolveWatchedAt(clientMs: number | undefined, now: number): Date {
    if (clientMs == null || !Number.isFinite(clientMs) || clientMs <= 0) {
      return new Date(now);
    }
    const minTs = now - PLAY_HISTORY_TTL_MS;
    const maxTs = now + CLOCK_SKEW_MS;
    return new Date(Math.min(Math.max(clientMs, minTs), maxTs));
  }
}
