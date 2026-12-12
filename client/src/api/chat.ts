import request from '@/common/request'

export type ChatMediaType = 'image' | 'audio'

export type ChatMediaUploadResult = {
  /** 站内路径：/api/chat/media/<uuid>.<ext> */
  url: string
  type: ChatMediaType
  size: number
}

export type UserSticker = {
  id: string
  url: string
  mime_type: string
  size: number
  create_time: string
  duplicated?: boolean
}

export type ModerationAction = 'mute' | 'unmute' | 'kick' | 'ban' | 'transfer_host'

export type ModerateRoomPayload = {
  targetUserId: string
  action: ModerationAction
  durationMinutes?: number
  reason?: string
}

export type ModerateRoomResult = {
  ok: true
  action: ModerationAction
  target_user_id: string
  muted_until?: number | null
}

/** 上传聊天图片/语音（multipart；axios 实例会自动去掉 Content-Type 让浏览器补 boundary） */
export function uploadChatMedia(file: Blob, filename: string) {
  const data = new FormData()
  data.append('file', file, filename)
  return request.post<ChatMediaUploadResult>({
    url: '/chat/media',
    data,
    timeout: 60000,
  })
}

/** 获取当前用户收藏的表情列表 */
export function listStickers() {
  return request.get<UserSticker[]>({
    url: '/chat/stickers',
  })
}

/** 上传并收藏压缩后的表情（静态图 ≤300KB，GIF ≤2MB） */
export function uploadSticker(file: Blob, filename: string) {
  const data = new FormData()
  data.append('file', file, filename)
  return request.post<UserSticker>({
    url: '/chat/stickers',
    data,
    timeout: 60000,
  })
}

/** 删除本人收藏的表情 */
export function deleteSticker(id: string) {
  return request.delete<{ deleted: true }>({
    url: `/chat/stickers/${id}`,
  })
}

/** 聊天室管理操作（禁言/解禁/踢出/转让房主/全站封禁，后端按 JWT 与角色鉴权） */
export function moderateRoomUser(groupId: string, payload: ModerateRoomPayload) {
  return request.post<ModerateRoomResult>({
    url: `/chat/rooms/${groupId}/moderate`,
    data: payload,
  })
}
