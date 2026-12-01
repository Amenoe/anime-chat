/**
 * 用户名与密码共享校验规则（用户自改、管理端重置密码共用）。
 *
 * 1. 用户名放开中文支持（兼容默认游客名 `用户_xxxxxx`），限制 2-20 位常见字符。
 * 2. 密码仅要求 1-64 位非空字符，取消字符组合与长度≥6限制。
 */
export const USERNAME_PATTERN = /^[\u4e00-\u9fa5A-Za-z0-9_-]{2,20}$/;
export const USERNAME_HINT =
  '用户名需为 2-20 位，支持中文、字母、数字、下划线或连字符';

export const PASSWORD_MIN_LENGTH = 1;
export const PASSWORD_MAX_LENGTH = 64;
export const PASSWORD_HINT = '密码需为 1-64 位非空字符';
export const PASSWORD_NOT_BLANK_PATTERN = /\S/;

export function normalizeUsername<T>(value: T): T {
  return (typeof value === 'string' ? value.trim() : value) as T;
}

export function isValidPassword(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  if (
    value.length < PASSWORD_MIN_LENGTH ||
    value.length > PASSWORD_MAX_LENGTH
  ) {
    return false;
  }
  return PASSWORD_NOT_BLANK_PATTERN.test(value);
}
