/**
 * 密码规则（个人中心设置/修改密码 & 管理端重置密码共用）。
 * 放宽规范：1-64 位任意非空字符（不能仅为空白）。
 */
export const PASSWORD_MIN_LENGTH = 1
export const PASSWORD_MAX_LENGTH = 64
export const PASSWORD_HINT = '1-64 位任意非空字符'

export function isValidPassword(value: string): boolean {
  if (!value || value.length < PASSWORD_MIN_LENGTH || value.length > PASSWORD_MAX_LENGTH) {
    return false
  }
  return /\S/.test(value)
}

export const isStrongPassword = isValidPassword

/** Element Plus 表单校验器；optional=true 时允许留空（不修改密码） */
export function passwordRule(optional = false) {
  return {
    validator: (_rule: unknown, value: string, callback: (err?: Error) => void) => {
      const raw = typeof value === 'string' ? value : ''
      if (!raw) {
        if (optional) {
          callback()
          return
        }
        callback(new Error('请输入密码'))
        return
      }
      if (!/\S/.test(raw)) {
        callback(new Error('密码不能仅包含空格'))
        return
      }
      if (raw.length > PASSWORD_MAX_LENGTH) {
        callback(new Error(PASSWORD_HINT))
        return
      }
      callback()
    },
    trigger: 'blur' as const,
  }
}
