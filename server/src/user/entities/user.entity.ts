import {
  BeforeInsert,
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
} from 'typeorm';
import { Exclude, Expose } from 'class-transformer';
import * as bcrypt from 'bcryptjs';

@Entity('user')
export class User {
  @PrimaryColumn({ length: 36 })
  user_id: string;

  @Column({ unique: true })
  username: string;

  @Exclude()
  @Column()
  password: string;

  @Column()
  nickname: string;

  @Column({ default: '' })
  avatar: string;

  // 管理员可以删除聊天室和用户数据
  @Column('enum', { enum: ['root', 'user'], default: 'user' })
  role: string;

  /** 在线状态（0 离线 / 1 在线）：登录置 1，退出登录置 0；非封禁位（封禁看 disabled_at） */
  @Column({ type: 'tinyint', default: 0 })
  status: number;

  /** 封禁时间（NULL = 正常）；判定统一用 `disabled_at != null` */
  @Column({ type: 'datetime', nullable: true })
  disabled_at: Date | null;

  /** 播放器弹幕展示偏好（JSON 存储，不参与查询，随前端字段演进免迁移） */
  @Column({ type: 'json', nullable: true })
  danmaku_settings: Record<string, unknown> | null;

  /** 封禁原因，展示给被封用户 */
  @Column({ type: 'varchar', length: 255, default: '' })
  disabled_reason: string;

  @CreateDateColumn({ type: 'datetime' })
  create_time: Date;

  /** 注册/建号时的客户端 IP（老用户未采集时为空串） */
  @Column({ type: 'varchar', length: 64, default: '' })
  register_ip: string;

  /** 最近一次登录或刷新会话的客户端 IP（老用户未采集时为空串） */
  @Column({ type: 'varchar', length: 64, default: '' })
  last_ip: string;

  /** 是否已设置密码（免 DB 改表：游客落库空串，序列化自动带出） */
  @Expose()
  get has_password(): boolean {
    return Boolean(this.password);
  }

  /** 仅插入时加密；更新密码在 service 中显式 hash，避免 BeforeUpdate 二次加密 */
  @BeforeInsert()
  encryptPwd() {
    if (this.password) {
      this.password = bcrypt.hashSync(this.password, 10);
    }
  }
}
