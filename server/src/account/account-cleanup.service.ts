import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/typeorm';
import { unlink } from 'fs/promises';
import { join } from 'path';
import { Connection } from 'typeorm';
import { minioConfig } from 'src/core/config/config';
import { Group } from 'src/group/entities/group.entity';
import { GroupUserMap } from 'src/group/entities/group_user_map.entity';
import { MediaSource } from 'src/media-source/entities/media-source.entity';
import { MinioService } from 'src/storage/minio.service';
import { UserAnime } from 'src/user-anime/entities/user-anime.entity';
import { PlayHistory } from 'src/play-history/entities/play-history.entity';
import { AiConversation } from 'src/ai/entities/ai-conversation.entity';
import { AiMessage } from 'src/ai/entities/ai-message.entity';
import { AiUsage } from 'src/ai/entities/ai-usage.entity';
import { RefreshToken } from 'src/auth/entities/refresh-token.entity';
import { PlaybackSession } from 'src/playback/entities/playback-session.entity';
import { RoomService } from 'src/room/room.service';
import { User } from 'src/user/entities/user.entity';
import { UserSticker } from 'src/chat/entities/user-sticker.entity';
import { STICKER_UPLOAD_DIR } from 'src/chat/user-sticker.service';

/** 头像 URL 前缀，与 `UserService.uploadAvatar` 写入时保持一致 */
const AVATAR_URL_MARKER = '/api/images/avatars/';

/**
 * 账号级联清理的唯一实现（用户自删与管理删号共用，避免双实现漂移留孤儿）。
 *
 * 明确保留的三类数据：
 * - `group` / `group_message`：多人共享房间上下文（先销毁该用户正主持的房间）；
 * - `track_event`：匿名/统计数据，已注销用户由 LEFT JOIN 展示；
 * - MinIO 头像：事务外 best-effort 删除，失败仅记日志不阻断删号。
 */
@Injectable()
export class AccountCleanupService {
  private readonly logger = new Logger(AccountCleanupService.name);

  constructor(
    @InjectConnection() private readonly conn: Connection,
    private readonly minioService: MinioService,
    private readonly roomService: RoomService,
  ) {}

  /**
   * 彻底清理一个账号的全部私有数据。
   *
   * 返回被删掉的各表行数，供管理员接口回显（也方便排查「到底删干净没有」）。
   */
  async purge(userId: string): Promise<Record<string, number>> {
    // 先把「该用户正主持的放映室」按放映室既有逻辑销毁：
    // destroyRoom 会连带清掉该房间的 group_message 与 group_user_map。
    const hosted = await this.conn.getRepository(Group).find({
      where: { host_user_id: userId },
    });
    for (const room of hosted) {
      await this.roomService.destroyRoom(room.group_id);
      this.logger.log(`删号清理：销毁其主持的放映室 ${room.group_id}`);
    }

    const avatar = await this.readAvatar(userId);
    const stickerFiles = (
      await this.conn.getRepository(UserSticker).find({
        where: { user_id: userId },
      })
    )
      .map((s) => s.file_name)
      .filter(Boolean);

    // 事务内按「叶子 → 主体」顺序硬删。
    // refresh_token 是**硬删**而不是置 revoked=1：账号都没了，留着行只会变成垃圾。
    const counts = await this.conn.transaction(async (m) => {
      const removed: Record<string, number> = {};
      const step = async (name: string, run: () => Promise<unknown>) => {
        const res = (await run()) as { affected?: number } | undefined;
        removed[name] = res?.affected ?? 0;
      };

      await step('ai_message', () => m.delete(AiMessage, { user_id: userId }));
      await step('ai_conversation', () =>
        m.delete(AiConversation, { user_id: userId }),
      );
      await step('ai_usage', () => m.delete(AiUsage, { user_id: userId }));
      await step('user_anime', () => m.delete(UserAnime, { user_id: userId }));
      await step('user_play_history', () =>
        m.delete(PlayHistory, { user_id: userId }),
      );
      await step('user_sticker', () =>
        m.delete(UserSticker, { user_id: userId }),
      );
      await step('media_source', () =>
        m.delete(MediaSource, { user_id: userId }),
      );
      await step('refresh_token', () =>
        m.delete(RefreshToken, { user_id: userId }),
      );
      await step('group_user_map', () =>
        m.delete(GroupUserMap, { user_id: userId }),
      );
      await step('playback_session', () =>
        m.delete(PlaybackSession, { user_id: userId }),
      );
      await step('user', () => m.delete(User, { user_id: userId }));
      return removed;
    });

    // 头像与收藏表情文件清理放在事务**之后**：对象存储/本地磁盘不参与数据库事务，
    // 放事务里失败会把已删的行回滚，反而更乱。
    if (avatar) {
      try {
        await this.minioService.removeObject(avatar);
      } catch (e) {
        this.logger.warn(
          `删号清理：删除头像对象失败（已忽略） ${avatar} ${
            e instanceof Error ? e.message : e
          }`,
        );
      }
    }
    for (const fileName of stickerFiles) {
      try {
        await unlink(join(STICKER_UPLOAD_DIR, fileName));
      } catch {
        /* best-effort */
      }
    }

    return counts;
  }

  /** 从用户的 avatar URL 反推出 MinIO 对象名；非本站头像（默认图/外链）返回空 */
  private async readAvatar(userId: string): Promise<string> {
    const user = await this.conn.getRepository(User).findOne({
      where: { user_id: userId },
    });
    const url = user?.avatar ?? '';
    if (!url.startsWith(AVATAR_URL_MARKER)) {
      return '';
    }
    const filename = url.slice(AVATAR_URL_MARKER.length).split('?')[0];
    return filename ? `${minioConfig.avatarPrefix}/${filename}` : '';
  }
}
