import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomUUID } from 'crypto';
import { existsSync } from 'fs';
import { mkdir, unlink, writeFile } from 'fs/promises';
import { join } from 'path';
import { Repository } from 'typeorm';
import { UserSticker } from './entities/user-sticker.entity';

const STICKER_MIME_EXT: Record<string, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
};

const STICKER_EXT_MIME: Record<string, string> = {
  webp: 'image/webp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
};

const STICKER_FILE_RE = /^[a-f0-9-]{36}\.(webp|jpg|jpeg|png|gif)$/;

/** 单用户收藏表情上限（防止 2C2G 小鸡磁盘滥用） */
export const MAX_STICKERS_PER_USER = 60;
/** 静态表情最大 300KB（前端已压到 ≤120KB，后端留安全余量） */
export const MAX_STATIC_STICKER_BYTES = 300 * 1024;
/** GIF 动图表情最大 2MB */
export const MAX_GIF_STICKER_BYTES = 2 * 1024 * 1024;

export const STICKER_UPLOAD_DIR = join(
  __dirname,
  '..',
  '..',
  'uploads',
  'stickers',
);

export type StickerUploadFile = {
  mimetype: string;
  buffer: Buffer;
};

export interface UserStickerView {
  id: string;
  url: string;
  mime_type: string;
  size: number;
  create_time: Date;
  duplicated?: boolean;
}

@Injectable()
export class UserStickerService {
  private readonly logger = new Logger(UserStickerService.name);
  private dir = STICKER_UPLOAD_DIR;

  constructor(
    @InjectRepository(UserSticker)
    private readonly repo: Repository<UserSticker>,
  ) {}

  async list(userId: string): Promise<UserStickerView[]> {
    const rows = await this.repo.find({
      where: { user_id: userId },
      order: { create_time: 'DESC' },
    });
    return rows.map((row) => ({
      id: row.id,
      url: row.url,
      mime_type: row.mime_type,
      size: row.size,
      create_time: row.create_time,
    }));
  }

  async add(userId: string, file: StickerUploadFile): Promise<UserStickerView> {
    if (!file?.buffer?.length) {
      throw new BadRequestException('请选择表情图片');
    }
    const mime = (file.mimetype || '').split(';')[0].trim().toLowerCase();
    const ext = STICKER_MIME_EXT[mime];
    if (!ext) {
      throw new BadRequestException('表情仅支持 JPG / PNG / WebP / GIF 格式');
    }

    const maxBytes =
      mime === 'image/gif' ? MAX_GIF_STICKER_BYTES : MAX_STATIC_STICKER_BYTES;
    if (file.buffer.length > maxBytes) {
      throw new BadRequestException(
        mime === 'image/gif'
          ? 'GIF 表情不能超过 2MB'
          : '静态表情压缩后不能超过 300KB',
      );
    }

    const hash = createHash('sha256').update(file.buffer).digest('hex');
    const existing = await this.repo.findOne({
      where: { user_id: userId, content_hash: hash },
    });
    if (existing) {
      return {
        id: existing.id,
        url: existing.url,
        mime_type: existing.mime_type,
        size: existing.size,
        create_time: existing.create_time,
        duplicated: true,
      };
    }

    const count = await this.repo.count({ where: { user_id: userId } });
    if (count >= MAX_STICKERS_PER_USER) {
      throw new BadRequestException(
        `最多收藏 ${MAX_STICKERS_PER_USER} 个表情，请先清理部分旧表情`,
      );
    }

    const fileName = `${randomUUID()}.${ext}`;
    const url = `/api/chat/stickers/${fileName}`;
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, fileName), file.buffer);

    try {
      const entity = this.repo.create({
        user_id: userId,
        url,
        file_name: fileName,
        mime_type: mime,
        size: file.buffer.length,
        content_hash: hash,
      });
      const saved = await this.repo.save(entity);
      return {
        id: saved.id,
        url: saved.url,
        mime_type: saved.mime_type,
        size: saved.size,
        create_time: saved.create_time,
        duplicated: false,
      };
    } catch (err: any) {
      // 并发重复收藏命中唯一索引：清理新写入的冗余文件并返回已有记录
      await unlink(join(this.dir, fileName)).catch(() => undefined);
      if (err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062) {
        const dup = await this.repo.findOne({
          where: { user_id: userId, content_hash: hash },
        });
        if (dup) {
          return {
            id: dup.id,
            url: dup.url,
            mime_type: dup.mime_type,
            size: dup.size,
            create_time: dup.create_time,
            duplicated: true,
          };
        }
      }
      throw err;
    }
  }

  async remove(userId: string, id: string): Promise<{ deleted: true }> {
    const row = await this.repo.findOne({
      where: { id, user_id: userId },
    });
    if (!row) {
      throw new NotFoundException('表情不存在');
    }
    await this.repo.delete({ id: row.id, user_id: userId });

    if (row.file_name && STICKER_FILE_RE.test(row.file_name)) {
      try {
        await unlink(join(this.dir, row.file_name));
      } catch (e) {
        this.logger.warn(
          `删除表情文件失败（已忽略） ${row.file_name}: ${
            e instanceof Error ? e.message : e
          }`,
        );
      }
    }
    return { deleted: true };
  }

  open(fileName: string): { path: string; mime: string } {
    const match = STICKER_FILE_RE.exec(fileName);
    const mime = match ? STICKER_EXT_MIME[match[1]] : '';
    if (!match || !mime) {
      throw new BadRequestException('无效的表情文件名');
    }
    const filePath = join(this.dir, fileName);
    if (!existsSync(filePath)) {
      throw new NotFoundException('表情文件不存在');
    }
    return { path: filePath, mime };
  }
}
