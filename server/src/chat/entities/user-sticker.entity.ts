import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

@Entity('user_sticker')
@Index('IDX_user_sticker_user_hash', ['user_id', 'content_hash'], {
  unique: true,
})
@Index('IDX_user_sticker_user_time', ['user_id', 'create_time'])
export class UserSticker {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  user_id: string;

  @Column({ type: 'varchar', length: 512 })
  url: string;

  @Column({ type: 'varchar', length: 128 })
  file_name: string;

  @Column({ type: 'varchar', length: 64 })
  mime_type: string;

  @Column({ type: 'int', default: 0 })
  size: number;

  @Column({ type: 'char', length: 64 })
  content_hash: string;

  @CreateDateColumn({ type: 'datetime', precision: 6 })
  create_time: Date;
}
