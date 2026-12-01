import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * 管理员操作审计日志（独立于 `track_event`）：
 * 须与业务改写同事务且失败阻断（埋点故意吞异常），且保留期与索引维度不同。
 */
@Entity('admin_audit_log')
@Index(['actor_user_id', 'create_time'])
@Index(['action', 'create_time'])
@Index(['target_type', 'target_id'])
export class AdminAuditLog {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: string;

  /** 操作者 id */
  @Column({ type: 'char', length: 36 })
  actor_user_id: string;

  /**
   * 操作者用户名**快照**。
   * 不靠 JOIN 现查：操作者本人被删号后，审计记录仍要能读出「是谁干的」。
   */
  @Column({ type: 'varchar', length: 255 })
  actor_username: string;

  /** 动作，取值固定：user.ban / user.role / user.password / user.delete / ai.read / track.export / config.update */
  @Column({ type: 'varchar', length: 64 })
  action: string;

  /** 目标类型，如 user / conversation */
  @Column({ type: 'varchar', length: 32 })
  target_type: string;

  @Column({ type: 'varchar', length: 64, default: '' })
  target_id: string;

  /** 变更细节。**绝不写密码/令牌明文** —— 只记「改了哪个字段、从什么变成什么」 */
  @Column({ type: 'json', nullable: true })
  detail: Record<string, unknown> | null;

  @Column({ type: 'varchar', length: 64, default: '' })
  ip: string;

  @Column({ type: 'varchar', length: 255, default: '' })
  user_agent: string;

  @CreateDateColumn({ type: 'datetime' })
  create_time: Date;
}
