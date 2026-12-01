import { randomBytes } from 'crypto';

/** 去混淆字符表（31 个小写字母+数字，排除 0/O/1/I/l） */
export const SAFE_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';

/**
 * 使用加密随机字节生成指定长度的短 ID（拒绝采样避免取模偏差）。
 */
export function generateShortId(length = 8): string {
  const len = Math.max(1, Math.floor(length));
  const alphabetLen = SAFE_ALPHABET.length; // 31
  const maxValidByte = Math.floor(256 / alphabetLen) * alphabetLen; // 248
  let out = '';

  while (out.length < len) {
    const bytes = randomBytes(Math.max(len - out.length, 16));
    for (let i = 0; i < bytes.length && out.length < len; i++) {
      const b = bytes[i];
      if (b < maxValidByte) {
        out += SAFE_ALPHABET[b % alphabetLen];
      }
    }
  }
  return out;
}

/** 新建用户主键：8 位去混淆短码（兼容既有 36 位 UUID） */
export function generateUserId(): string {
  return generateShortId(8);
}

/** 游客默认用户名 & 昵称：`用户_xxxxxx` */
export function generateGuestUsername(suffixLength = 6): string {
  return `用户_${generateShortId(suffixLength)}`;
}

/** 放映室业务 key，字段名固定 season_id */
export function generateSeasonId(length = 16): string {
  return randomBytes(Math.ceil(length / 2))
    .toString('hex')
    .slice(0, length);
}
