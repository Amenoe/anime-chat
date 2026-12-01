/**
 * 用户名规则（个人中心修改用户名共用，兼容默认游客名 `用户_xxxxxx`）。
 */
export const USERNAME_PATTERN = /^[\u4e00-\u9fa5A-Za-z0-9_-]{2,20}$/
export const USERNAME_HINT = '2-20 位，支持中文、字母、数字、下划线或连字符'

export function normalizeUsername<T>(value: T): T {
  return (typeof value === 'string' ? value.trim() : value) as T
}

export function usernameRule(optional = false) {
  return {
    validator: (_rule: unknown, value: string, callback: (err?: Error) => void) => {
      const name = typeof value === 'string' ? value.trim() : ''
      if (!name) {
        if (optional) {
          callback()
          return
        }
        callback(new Error('用户名不能为空'))
        return
      }
      if (!USERNAME_PATTERN.test(name)) {
        callback(new Error(USERNAME_HINT))
        return
      }
      callback()
    },
    trigger: 'blur' as const,
  }
}
