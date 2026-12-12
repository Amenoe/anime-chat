const MAX_IP_LENGTH = 64;

export interface RequestLike {
  ip?: string;
  headers?: Record<string, unknown>;
  socket?: { remoteAddress?: string };
}

/**
 * 归一化 IP 字符串：
 * - 多值列表（如 `X-Forwarded-For`）取首项并去空白；
 * - 剥离 Node/Express 常见的 IPv4 映射前缀 `::ffff:`；
 * - 截断至 64 字符（与 `user.last_ip` / `admin_audit_log.ip` 列宽一致）。
 */
export function normalizeIp(raw?: string | string[] | null): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return '';
  let ip = value.split(',')[0]?.trim() || '';
  if (ip.toLowerCase().startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  return ip.slice(0, MAX_IP_LENGTH);
}

/**
 * 从 Express/Nest 请求中提取客户端真实 IP。
 *
 * 优先级：
 * 1. `X-Real-IP`：由本机 Nginx 统一覆写为 `$remote_addr`，可防止客户端伪造 `X-Forwarded-For`；
 * 2. `X-Forwarded-For` 首项：兼容未设 `X-Real-IP` 的反代或本地测试；
 * 3. `req.ip` / `req.socket.remoteAddress`：直连兜底。
 */
export function extractClientIp(req?: RequestLike | null): string {
  if (!req) return '';
  const headers = req.headers;
  const realIp = normalizeIp(
    headers?.['x-real-ip'] as string | string[] | undefined,
  );
  if (realIp) return realIp;

  const forwarded = normalizeIp(
    headers?.['x-forwarded-for'] as string | string[] | undefined,
  );
  if (forwarded) return forwarded;

  return normalizeIp(req.ip || req.socket?.remoteAddress || '');
}
