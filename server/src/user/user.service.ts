import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { extname } from 'path';
import { DanmakuSettingsDto } from './dto/danmaku-settings.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { User } from './entities/user.entity';
import { MinioService } from '../storage/minio.service';
import { minioConfig } from '../core/config/config';
import { RefreshTokenService } from '../auth/refresh-token.service';
import { generateGuestUsername, generateUserId } from '../utils/id';
import { normalizeIp } from '../utils/ip';

/** multer 内存存储的文件形状（避免强依赖 @types/multer） */
export type UploadedAvatarFile = {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
};

const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
const AVATAR_MIME = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/webp',
]);
const AVATAR_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp']);

const GUEST_CREATE_MAX_ATTEMPTS = 8;

function isDuplicateEntryError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as {
    code?: unknown;
    errno?: unknown;
    driverError?: { code?: unknown; errno?: unknown };
  };
  return (
    e.code === 'ER_DUP_ENTRY' ||
    e.errno === 1062 ||
    e.driverError?.code === 'ER_DUP_ENTRY' ||
    e.driverError?.errno === 1062
  );
}

@Injectable()
export class UserService {
  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
    private readonly minioService: MinioService,
    private readonly refreshTokenService: RefreshTokenService,
  ) {}

  /**
   * 创建随机游客账号（8 位短 ID + `用户_xxxxxx`，空密码落库）。
   * 若随机 ID 或随机用户名碰撞唯一键，自动重试。
   */
  async createGuest(ip = ''): Promise<User> {
    const clientIp = normalizeIp(ip);
    for (let i = 0; i < GUEST_CREATE_MAX_ATTEMPTS; i++) {
      const userId = generateUserId();
      const username = generateGuestUsername(6);
      const guest = this.userRepository.create({
        user_id: userId,
        username,
        nickname: username,
        password: '',
        avatar: '',
        role: 'user',
        status: 1,
        register_ip: clientIp,
        last_ip: clientIp,
      });

      try {
        return await this.userRepository.save(guest);
      } catch (error) {
        if (isDuplicateEntryError(error) && i < GUEST_CREATE_MAX_ATTEMPTS - 1) {
          continue;
        }
        throw new HttpException(
          '创建游客账号失败',
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
    }
    throw new HttpException(
      '创建游客账号失败',
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
  }

  /** 读取弹幕偏好；未设置时返回 `{}` 方便前端直接补默认值 */
  async getDanmakuSettings(userId: string) {
    const user = await this.userRepository.findOne({
      where: { user_id: userId },
    });
    if (!user) {
      throw new HttpException('该用户不存在', HttpStatus.BAD_REQUEST);
    }
    return user.danmaku_settings ?? {};
  }

  /**
   * 合并保存弹幕偏好 —— **只覆盖 dto 里出现的字段**。
   *
   * 不用整体替换：用户在 A 设备只调了速度，B 设备调过字号，
   * 整体替换会让后一次把前一次的设置抹掉。
   */
  async updateDanmakuSettings(userId: string, dto: DanmakuSettingsDto) {
    const user = await this.userRepository.findOne({
      where: { user_id: userId },
    });
    if (!user) {
      throw new HttpException('该用户不存在', HttpStatus.BAD_REQUEST);
    }
    user.danmaku_settings = { ...(user.danmaku_settings ?? {}), ...dto };
    await this.userRepository.save(user);
    return user.danmaku_settings;
  }

  async findOne(id: string) {
    const data = await this.userRepository.findOne({
      where: { user_id: id },
    });
    if (!data) {
      throw new HttpException('该用户不存在', HttpStatus.BAD_REQUEST);
    }
    return data;
  }

  async update(id: string, update: UpdateUserDto) {
    const exist = await this.userRepository.findOne({ where: { user_id: id } });
    if (!exist) {
      throw new BadRequestException('用户不存在');
    }

    const patch: Partial<User> = {};
    if (update.username !== undefined && update.username !== exist.username) {
      const conflict = await this.userRepository.findOne({
        where: { username: update.username },
      });
      if (conflict && conflict.user_id !== id) {
        throw new BadRequestException('用户名已存在');
      }
      patch.username = update.username;
    }
    if (update.nickname !== undefined) patch.nickname = update.nickname;
    if (update.avatar !== undefined) patch.avatar = update.avatar;
    if (update.status !== undefined) patch.status = update.status;
    // 仅在显式传 password 时 hash，避免二次加密
    if (update.password) {
      patch.password = bcrypt.hashSync(update.password, 10);
    }

    if (Object.keys(patch).length === 0) {
      throw new BadRequestException('没有可更新的字段');
    }

    try {
      const result = await this.userRepository.update(id, patch);
      if (result.affected === 0) {
        throw new BadRequestException('更新失败');
      }
    } catch (error) {
      if (isDuplicateEntryError(error)) {
        throw new BadRequestException('用户名已存在');
      }
      throw error;
    }
    // 改密后吊销全部 refreshToken：其他设备的会话无法再静默续期
    if (patch.password) {
      await this.refreshTokenService.revokeAllForUser(id);
    }
    return await this.findOne(id);
  }

  async updateStatus(id: string, update: UpdateUserDto) {
    if (update.status === undefined) {
      throw new BadRequestException('status 不能为空');
    }
    const result = await this.userRepository.update(id, {
      status: update.status,
    });
    if (result.affected === 0) {
      throw new BadRequestException('更新失败');
    }
    return result;
  }

  /**
   * 记录用户最近一次登录/刷新会话的客户端 IP。
   * 仅在拿到非空 IP 时写入，避免本地任务或空请求头覆盖已有记录。
   */
  async updateLastIp(id: string, ip?: string): Promise<void> {
    const clientIp = normalizeIp(ip);
    if (!clientIp) return;
    await this.userRepository.update(id, { last_ip: clientIp });
  }

  /**
   * 上传头像到 MinIO Private 桶。
   * DB 中存后端代理路径 /api/images/avatars/xxx，前端无需直连 MinIO。
   */
  async uploadAvatar(userId: string, file?: UploadedAvatarFile) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('请选择头像文件');
    }
    if (file.size > AVATAR_MAX_BYTES) {
      throw new BadRequestException('头像不能超过 2MB');
    }
    if (!AVATAR_MIME.has(file.mimetype)) {
      throw new BadRequestException('仅支持 jpg/png/gif/webp 图片');
    }

    let ext = extname(file.originalname || '').toLowerCase();
    if (!AVATAR_EXT.has(ext)) {
      const map: Record<string, string> = {
        'image/jpeg': '.jpg',
        'image/jpg': '.jpg',
        'image/png': '.png',
        'image/gif': '.gif',
        'image/webp': '.webp',
      };
      ext = map[file.mimetype] || '.png';
    }

    const exist = await this.userRepository.findOne({
      where: { user_id: userId },
    });
    if (!exist) {
      throw new BadRequestException('用户不存在');
    }

    const filename = `${userId.slice(0, 8)}-${Date.now()}${ext}`;
    const objectName = `${minioConfig.avatarPrefix}/${filename}`;

    await this.minioService.putObject({
      objectName,
      buffer: file.buffer,
      contentType: file.mimetype,
    });

    // 尽量清理旧的 MinIO 头像（本地静态默认图不删）
    const old = exist.avatar || '';
    const marker = '/api/images/avatars/';
    if (old.startsWith(marker)) {
      const oldName = old.slice(marker.length).split('?')[0];
      if (oldName && oldName !== filename) {
        await this.minioService.removeObject(
          `${minioConfig.avatarPrefix}/${oldName}`,
        );
      }
    }

    const avatar = `/api/images/avatars/${filename}`;
    await this.userRepository.update(userId, { avatar });
    return await this.findOne(userId);
  }
}
