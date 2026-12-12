import { extractClientIp, normalizeIp } from './ip';

describe('utils/ip', () => {
  describe('normalizeIp', () => {
    it('strips ::ffff: IPv4-mapped prefix and trims spaces', () => {
      expect(normalizeIp('  ::ffff:113.128.205.250  ')).toBe('113.128.205.250');
      expect(normalizeIp('::FFFF:127.0.0.1')).toBe('127.0.0.1');
    });

    it('takes the first address from a comma-separated list', () => {
      expect(normalizeIp('113.128.205.250, 10.0.0.1')).toBe('113.128.205.250');
      expect(normalizeIp(['203.0.113.9, 10.0.0.1', '10.0.0.2'])).toBe(
        '203.0.113.9',
      );
    });

    it('preserves IPv6 and clamps length to 64 chars', () => {
      expect(normalizeIp('2001:db8::1')).toBe('2001:db8::1');
      expect(normalizeIp('a'.repeat(100)).length).toBe(64);
    });

    it('returns empty string for empty or non-string values', () => {
      expect(normalizeIp('')).toBe('');
      expect(normalizeIp(undefined)).toBe('');
      expect(normalizeIp(null)).toBe('');
    });
  });

  describe('extractClientIp', () => {
    it('prefers X-Real-IP over X-Forwarded-For to resist spoofed headers', () => {
      expect(
        extractClientIp({
          headers: {
            'x-real-ip': '113.128.205.250',
            'x-forwarded-for': '1.2.3.4, 113.128.205.250',
          },
          ip: '::ffff:127.0.0.1',
        }),
      ).toBe('113.128.205.250');
    });

    it('falls back to X-Forwarded-For when X-Real-IP is absent', () => {
      expect(
        extractClientIp({
          headers: {
            'x-forwarded-for': '203.0.113.42, 10.0.0.1',
          },
          ip: '::ffff:127.0.0.1',
        }),
      ).toBe('203.0.113.42');
    });

    it('falls back to req.ip and socket.remoteAddress', () => {
      expect(extractClientIp({ ip: '::ffff:192.168.1.5' })).toBe('192.168.1.5');
      expect(
        extractClientIp({ socket: { remoteAddress: '::ffff:127.0.0.1' } }),
      ).toBe('127.0.0.1');
      expect(extractClientIp(null)).toBe('');
    });
  });
});
