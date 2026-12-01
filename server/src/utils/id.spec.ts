import {
  SAFE_ALPHABET,
  generateGuestUsername,
  generateShortId,
  generateUserId,
} from './id';

describe('id utils', () => {
  it('generateShortId generates requested length from SAFE_ALPHABET only', () => {
    const allowed = new Set(SAFE_ALPHABET.split(''));
    for (let i = 0; i < 30; i++) {
      const id = generateShortId(8);
      expect(id).toHaveLength(8);
      for (const ch of id) {
        expect(allowed.has(ch)).toBe(true);
      }
      expect(id).not.toMatch(/[0O1Il]/);
    }
  });

  it('generateUserId returns 8-char short IDs without collisions in small batch', () => {
    const ids = new Set(Array.from({ length: 50 }, () => generateUserId()));
    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(id).toHaveLength(8);
    }
  });

  it('generateGuestUsername formats as 用户_xxxxxx', () => {
    const pattern = new RegExp(`^用户_[${SAFE_ALPHABET}]{6}$`);
    for (let i = 0; i < 20; i++) {
      expect(generateGuestUsername(6)).toMatch(pattern);
    }
  });
});
