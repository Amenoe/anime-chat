/** 加入 / 创建聊天室 */
export interface AddGroupDto {
  anime_id: number;
  /** 本地 anime 表可能无此番，前端可带 Bangumi 标题 */
  group_name?: string;
}

/** 群消息发送 */
export interface GroupMessageDto {
  group_id: string;
  user_id: string;
  message: string;
  message_type: string;
  reply_to_id?: string | null;
  time?: number;
}

/** 被引用/回复消息的摘要视图 */
export interface GroupMessageReplyView {
  id: string;
  user_id: string;
  nickname: string;
  message: string;
  message_type: string;
  deleted?: boolean;
}

/** 推送给前端的消息（含用户展示字段） */
export interface GroupMessageView {
  id: string;
  group_id: string;
  user_id: string;
  message: string;
  message_type: string;
  time: number;
  nickname: string;
  avatar?: string;
  role?: 'root' | 'user';
  reply_to_id?: string | null;
  reply_to?: GroupMessageReplyView | null;
}

export interface OnlineMemberView {
  user_id: string;
  nickname: string;
  avatar: string;
  role: 'root' | 'user';
  is_host: boolean;
  is_muted: boolean;
  muted_until: number | null;
}

/** joinRoom 进房 */
export interface JoinRoomDto {
  season_id?: string;
  create?: boolean;
  anime_id?: number;
  episode_id?: number;
  episode_sort?: number;
  group_name?: string;
}

/** playback:control 播放控制 */
export interface PlaybackControlDto {
  group_id: string;
  action:
    | 'play'
    | 'pause'
    | 'seek'
    | 'switch_episode'
    | 'set_source'
    | 'heartbeat';
  position?: number;
  episode_sort?: number;
  episode_id?: number;
  session_id?: string;
  stream_url?: string;
  title?: string;
  paused?: boolean;
}
