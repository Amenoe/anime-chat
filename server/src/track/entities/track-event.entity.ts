import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * 通用埋点事件表（前后端共用写入路径）。
 * `props` 存自由 JSON，`client_ts` 记录前端真实触发时间（延迟批量上报时区别于入库时间）。
 * 日后量级增长应另建物化汇总表，不给通用表加业务专用列。
 */
@Entity('track_event')
@Index(['event', 'create_time'])
@Index(['user_id', 'create_time'])
@Index(['create_time'])
export class TrackEvent {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: string;

  /** 事件名，如 ai.chat / ui.click / page.view */
  @Column({ type: 'varchar', length: 80 })
  event: string;

  /** 登录用户；匿名访问时为空 */
  @Column({ type: 'varchar', length: 255, nullable: true })
  user_id: string | null;

  /** 前端生成的匿名标识（localStorage 持久化），用于未登录时的行为串联 */
  @Column({ type: 'varchar', length: 64, nullable: true })
  anonymous_id: string | null;

  /** 来源页面/路由名 */
  @Column({ type: 'varchar', length: 80, nullable: true })
  page: string | null;

  /** 触发对象（元素标识） */
  @Column({ type: 'varchar', length: 120, nullable: true })
  target: string | null;

  /** 自定义属性 */
  @Column({ type: 'json', nullable: true })
  props: Record<string, unknown> | null;

  /** 事件在前端实际发生的时间 */
  @Column({ type: 'datetime', precision: 3, nullable: true })
  client_ts: Date | null;

  /** 入库时间 */
  @CreateDateColumn({ type: 'datetime' })
  create_time: Date;
}
