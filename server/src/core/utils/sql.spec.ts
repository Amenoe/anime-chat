import { clampDays, clampLimit, escapeLike, toNumbers } from './sql';

describe('core/utils/sql', () => {
  describe('clampDays', () => {
    it('clamps finite numbers into [1, 90] and falls back for NaN', () => {
      expect(clampDays(undefined, 14)).toBe(14);
      expect(clampDays('abc', 14)).toBe(14);
      expect(clampDays(0, 14)).toBe(1);
      expect(clampDays(-5, 14)).toBe(1);
      expect(clampDays(365, 14)).toBe(90);
      expect(clampDays('30.8', 14)).toBe(30);
    });
  });

  describe('clampLimit', () => {
    it('returns fallback for undefined/NaN and clamps finite numbers into [1, max]', () => {
      expect(clampLimit(undefined, 20, 50)).toBe(20);
      expect(clampLimit('abc', 20, 50)).toBe(20);
      expect(clampLimit(0, 20, 50)).toBe(1);
      expect(clampLimit(-5, 20, 50)).toBe(1);
      expect(clampLimit(12.9, 20, 50)).toBe(12);
      expect(clampLimit('35', 20, 50)).toBe(35);
      expect(clampLimit(200, 20, 50)).toBe(50);
    });
  });

  describe('toNumbers', () => {
    it('converts specified string numeric columns without mutating null/undefined', () => {
      const rows = toNumbers(
        [{ cnt: '42', total: '100', empty: null, name: 'x' }],
        ['cnt', 'total', 'empty'],
      );
      expect(rows).toEqual([{ cnt: 42, total: 100, empty: null, name: 'x' }]);
    });
  });

  describe('escapeLike', () => {
    it('escapes !, %, and _ with ! escape character', () => {
      expect(escapeLike('100%_!test')).toBe('100!%!_!!test');
      expect(escapeLike('%%%')).toBe('!%!%!%');
      expect(escapeLike('normal text')).toBe('normal text');
    });
  });
});
