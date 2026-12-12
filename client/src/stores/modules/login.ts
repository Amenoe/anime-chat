import {
  discardGuest,
  getUserInfo,
  guestLogin,
  login,
  logout,
  refreshToken,
  updateUserInfo,
  uploadAvatar,
} from '@/api/login'
import { defineStore } from 'pinia'
import type { apiType } from '../types'
import localCache from '@/utils/cache'
import type { IUserInfo } from '@/api/types'

const REDIRECT_STORAGE_KEY = 'pending_login_redirect'

/** 只接受站内相对路径（单斜杠开头、排除 `//evil.com` 协议相对地址），防开放重定向 */
function sanitizeRedirect(path?: string | null): string {
  if (!path || typeof path !== 'string') return ''
  const trimmed = path.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return ''
  return trimmed
}

export const useLoginStore = defineStore('login', () => {
  const userInfo = ref<IUserInfo>()
  const token = ref('')
  const accessToken = ref('')
  const refreshTokenValue = ref('')
  const guestBootstrapping = ref(false)
  let guestInitPromise: Promise<boolean> | null = null
  let syncUserPromise: Promise<IUserInfo | null> | null = null
  let lastUserSyncAt = 0
  const USER_SYNC_MIN_INTERVAL = 60_000
  /** 登录后自动回跳目标（如未登录打开放映室/点播室邀请链接） */
  const pendingRedirect = ref(sanitizeRedirect(sessionStorage.getItem(REDIRECT_STORAGE_KEY)))
  /** 递增信号：通知顶栏/移动端宿主弹出登录/切换账号框 */
  const loginPromptSeq = ref(0)

  const hasPassword = computed(() => userInfo.value?.has_password !== false)

  function setPendingRedirect(path?: string | null) {
    const safe = sanitizeRedirect(path)
    pendingRedirect.value = safe
    if (safe) {
      sessionStorage.setItem(REDIRECT_STORAGE_KEY, safe)
    } else {
      sessionStorage.removeItem(REDIRECT_STORAGE_KEY)
    }
  }

  /** 消费并清空待回跳地址（仅在登录成功后调用一次） */
  function consumePendingRedirect(): string {
    const target = sanitizeRedirect(
      pendingRedirect.value || sessionStorage.getItem(REDIRECT_STORAGE_KEY),
    )
    setPendingRedirect('')
    return target
  }

  /** 记录待回跳路径并唤起全局登录/切换账号弹窗 */
  function requestLogin(redirect?: string) {
    if (redirect) setPendingRedirect(redirect)
    loginPromptSeq.value += 1
  }

  function setUserInfo(data: IUserInfo) {
    userInfo.value = data
    localCache.setCache('userInfo', data)
  }

  function setTokens(data: { token?: string; accessToken?: string; refreshToken?: string }) {
    const access = data.accessToken || data.token || ''
    token.value = access
    accessToken.value = access
    refreshTokenValue.value = data.refreshToken || ''
    localCache.setCache('token', access)
    if (data.refreshToken) localCache.setCache('refreshToken', data.refreshToken)
  }

  /** 本地无登录态时自动静默申请随机游客账号；并发调用复用同一请求 */
  async function ensureGuestLogin(): Promise<boolean> {
    if (token.value) return true
    if (guestInitPromise) return guestInitPromise

    guestBootstrapping.value = true
    guestInitPromise = (async () => {
      try {
        const data = await guestLogin()
        setTokens(data)
        if (data.user) {
          setUserInfo(data.user)
        } else {
          const userInfoData = await getUserInfo(data.user_id)
          setUserInfo(userInfoData)
        }
        return true
      } catch {
        return false
      } finally {
        guestBootstrapping.value = false
        guestInitPromise = null
      }
    })()

    return guestInitPromise
  }

  async function loginAction(data: apiType.ILogin) {
    const loginData = await login(data)
    setTokens(loginData)

    // 优先用登录响应里的 user，兼容旧后端再请求一次
    if (loginData.user) {
      setUserInfo(loginData.user)
    } else {
      const userInfoData = await getUserInfo(loginData.user_id)
      setUserInfo(userInfoData)
    }
  }

  /** 切换账号：先登录目标账号，再立即清理/吊销上一个账号 */
  async function switchAccountAction(data: apiType.ILogin) {
    const prevRefresh = refreshTokenValue.value || localCache.getCache('refreshToken')
    const prevAccess = accessToken.value || token.value || localCache.getCache('token')
    const prevUserId = userInfo.value?.user_id
    const prevIsGuest = userInfo.value?.has_password === false
    await loginAction(data)
    if (prevUserId && userInfo.value?.user_id !== prevUserId) {
      if (prevIsGuest && prevAccess) {
        // await 确保切换弹窗关闭前废弃游客已在库中彻底清除
        await discardGuest(prevAccess).catch(() => undefined)
      } else if (prevRefresh) {
        void logout(prevRefresh).catch(() => undefined)
      }
    }
  }

  async function refreshAction() {
    const value = refreshTokenValue.value || localCache.getCache('refreshToken')
    if (!value) throw new Error('缺少 refreshToken')
    const data = await refreshToken(value)
    setTokens(data)
    // 刷新 token 时同步落盘最新 user（含 role 等权限变更），避免管理员赋权后仍沿用旧缓存
    if (data.user) {
      setUserInfo(data.user)
      lastUserSyncAt = Date.now()
    } else if (data.user_id) {
      const latest = await getUserInfo(data.user_id, { silentError: true }).catch(() => null)
      if (latest) {
        setUserInfo(latest)
        lastUserSyncAt = Date.now()
      }
    }
    return data
  }

  /**
   * 静默向后端拉取当前用户的最新资料与角色权限。
   * - 首屏刷新或切回页面时调用，解决「后台设为管理员后不重登权限不更新」；
   * - 并发合并 + 60s 节流（`force = true` 可跳过节流）；失败静默不影响当前会话。
   */
  async function syncUserInfo(force = false): Promise<IUserInfo | null> {
    const uid = userInfo.value?.user_id
    if (!token.value || !uid) return null
    if (!force && Date.now() - lastUserSyncAt < USER_SYNC_MIN_INTERVAL) {
      return userInfo.value ?? null
    }
    if (syncUserPromise) return syncUserPromise
    syncUserPromise = getUserInfo(uid, { silentError: true })
      .then((latest) => {
        if (latest && latest.user_id === userInfo.value?.user_id) {
          setUserInfo(latest)
          lastUserSyncAt = Date.now()
          return latest
        }
        return userInfo.value ?? null
      })
      .catch(() => null)
      .finally(() => {
        syncUserPromise = null
      })
    return syncUserPromise
  }

  async function updateUserAction(id: string, data: Partial<IUserInfo> & { password?: string }) {
    const updateData = await updateUserInfo(id, data)
    setUserInfo(updateData)
  }

  async function uploadAvatarAction(file: File) {
    const data = await uploadAvatar(file)
    setUserInfo(data)
    return data
  }

  function loadLocalLogin() {
    const _token = localCache.getCache('token')
    if (_token) {
      token.value = _token
      accessToken.value = _token
    }
    refreshTokenValue.value = localCache.getCache('refreshToken') || ''
    const _userInfo = localCache.getCache('userInfo')
    if (_userInfo) {
      userInfo.value = _userInfo
    }
  }

  /** 仅清理本地登录态（401 失效、后端不可用时的兜底） */
  function logoutLocal() {
    token.value = ''
    accessToken.value = ''
    refreshTokenValue.value = ''
    userInfo.value = undefined
    localCache.delCache('token')
    localCache.delCache('refreshToken')
    localCache.delCache('userInfo')
  }

  /**
   * 主动登出：
   * - 未设密游客直接调 discardGuest 级联删号（避免废弃游客滞留库中）；
   * - 已设密账号吊销当前设备的 refreshToken；
   * 清理本地后默认自动分配新的随机游客账号继续浏览。
   */
  async function logoutAction(recreateGuest = true) {
    const refreshVal = refreshTokenValue.value || localCache.getCache('refreshToken')
    const accessVal = accessToken.value || token.value || localCache.getCache('token')
    const isGuest = userInfo.value?.has_password === false
    try {
      if (isGuest && accessVal) {
        await discardGuest(accessVal)
      } else if (refreshVal) {
        await logout(refreshVal)
      }
    } catch {
      // 忽略：本地登出优先
    } finally {
      logoutLocal()
    }
    if (recreateGuest) {
      await ensureGuestLogin()
    }
  }

  return {
    token,
    accessToken,
    refreshToken: refreshTokenValue,
    userInfo,
    hasPassword,
    guestBootstrapping,
    pendingRedirect,
    loginPromptSeq,
    setPendingRedirect,
    consumePendingRedirect,
    requestLogin,
    ensureGuestLogin,
    loginAction,
    switchAccountAction,
    loadLocalLogin,
    updateUserAction,
    uploadAvatarAction,
    setUserInfo,
    logoutLocal,
    logoutAction,
    refreshAction,
    syncUserInfo,
  }
})
