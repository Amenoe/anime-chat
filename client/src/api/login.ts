import request from '@/common/request'
import type { ILogin, ILoginData, IUserInfo } from './types'

/** 游客自动建号：静默创建随机账号并签发双 token */
export function guestLogin() {
  return request.post<ILoginData>({
    url: '/auth/guest',
    skipAuthRefresh: true,
    silentError: true,
  })
}

export function login(data: ILogin) {
  return request.post<ILoginData>({
    url: '/auth/login',
    data,
  })
}

export function refreshToken(refreshToken: string) {
  return request.post<ILoginData>({
    url: '/auth/refresh',
    data: { refreshToken },
    skipAuthRefresh: true,
  })
}

/** 登出并吊销当前设备的 refreshToken */
export function logout(refreshToken: string) {
  return request.post<{ revoked: boolean }>({
    url: '/auth/logout',
    data: { refreshToken },
    skipAuthRefresh: true,
  })
}

/** 销毁废弃的未设密游客账号（切号或退出时立即级联清理） */
export function discardGuest(accessToken?: string) {
  return request.post<{ discarded: boolean }>({
    url: '/auth/guest/discard',
    skipAuthRefresh: true,
    silentError: true,
    ...(accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {}),
  })
}

export function getUserInfo(userid: string, opts?: { silentError?: boolean }) {
  return request.get<IUserInfo>({
    url: `/user/${userid}`,
    ...(opts?.silentError ? { silentError: true } : {}),
  })
}

export function updateUserInfo(id: string, user: Partial<IUserInfo> & { password?: string }) {
  return request.patch<IUserInfo>({
    url: `/user/${id}`,
    data: user,
  })
}

export function updateUserStatus(id: string, status: number) {
  return request.patch({
    url: `/user/status/${id}`,
    data: { status },
  })
}

/**
 * 上传用户头像到后端（后端再写入 MinIO Private 桶）
 * multipart 字段名：file
 * 不要手动写死 Content-Type，浏览器/axios 会自动带 boundary
 * 成功返回用户信息，avatar 形如 /api/images/avatars/xxx.png（经后端代理读取 Private 桶）
 */
export function uploadAvatar(file: File) {
  const formData = new FormData()
  formData.append('file', file)
  return request.post<IUserInfo>({
    url: '/user/avatar',
    data: formData,
  })
}
