import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('user_play_history')
@Index('IDX_play_history_user_bangumi', ['user_id', 'bangumi_id'], {
  unique: true,
})
@Index('IDX_play_history_user_watched', ['user_id', 'watched_at'])
export class PlayHistory {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 255 })
  user_id: string;

  @Column({ type: 'int' })
  bangumi_id: number;

  @Column({ type: 'varchar', length: 255 })
  title: string;

  @Column({ type: 'varchar', length: 512, default: '' })
  cover: string;

  /** 最近观看集号（Bangumi sort，可能带小数） */
  @Column({ type: 'float', nullable: true })
  episode_sort: number | null;

  /** 分集标题（可选） */
  @Column({ type: 'varchar', length: 255, nullable: true })
  episode_name: string | null;

  /** 当前集已观看位置（秒） */
  @Column({ type: 'int', default: 0 })
  position_sec: number;

  /** 当前集总时长（秒） */
  @Column({ type: 'int', default: 0 })
  duration_sec: number;

  /** 最近播放时间（用于按时间倒序与 30 天窗口过滤） */
  @Column({
    type: 'datetime',
    precision: 6,
    default: () => 'CURRENT_TIMESTAMP(6)',
  })
  watched_at: Date;

  @CreateDateColumn({ type: 'datetime', precision: 6 })
  create_time: Date;

  @UpdateDateColumn({ type: 'datetime', precision: 6 })
  update_time: Date;
}
