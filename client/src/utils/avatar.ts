import defaultAvatar from '@/assets/images/default-avatar.jpg'

/** 未设置头像时的默认图（薄荷水手服看板娘，本地静态打包零外部依赖） */
export const DEFAULT_AVATAR = defaultAvatar

/**
 * 展示用头像地址。
 * 后端返回可访问路径（如 /api/images/avatars/xxx）；空值用默认图。
 */
export function resolveAvatarUrl(src?: string | null): string {
  const raw = (src || '').trim()
  return raw || DEFAULT_AVATAR
}
