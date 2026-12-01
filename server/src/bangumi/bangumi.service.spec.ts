import {
  buildHourlyHotList,
  computeEpisodeState,
  extractAirTimeMap,
  getShanghaiHourSeed,
} from './bangumi.helpers';

describe('bangumi.helpers', () => {
  describe('extractAirTimeMap', () => {
    it('extracts HH:MM in Asia/Shanghai from broadcast/begin and ignores date-only strings', () => {
      const map = extractAirTimeMap({
        items: [
          {
            begin: '2026-10-04T15:30:00.000Z', // 23:30 UTC+8
            sites: [{ site: 'bangumi', id: '1001' }],
          },
          {
            broadcast: 'R/2026-10-05T18:00:00+08:00/P7D',
            sites: [{ site: 'bangumi', id: '1002' }],
          },
          {
            begin: '2026-10-01', // 无时间部分应忽略，避免伪造 08:00
            sites: [{ site: 'bangumi', id: '1003' }],
          },
          {
            begin: '2026-10-01',
            sites: [
              { site: 'bangumi', id: '1004' },
              {
                site: 'bilibili',
                id: '999',
                broadcast: 'R/2026-10-02T21:15:00+08:00/P7D',
              },
            ],
          },
        ],
      });

      expect(map.get(1001)).toBe('23:30');
      expect(map.get(1002)).toBe('18:00');
      expect(map.has(1003)).toBe(false);
      expect(map.get(1004)).toBe('21:15');
    });
  });

  describe('computeEpisodeState', () => {
    // 2026-12-01 是星期二（本周区间 2026-11-30 ~ 2026-12-06）
    const now = new Date('2026-12-01T12:00:00+08:00');

    it('returns this week episode when an episode airs in current Mon-Sun window', () => {
      const state = computeEpisodeState(
        [
          { sort: 8, airdate: '2026-11-24', type: 0 },
          { sort: 9, airdate: '2026-12-01', type: 0 },
          { sort: 10, airdate: '2026-12-08', type: 0 },
        ],
        now,
      );
      expect(state).toEqual({
        latest_episode: 9,
        episode_text: '第09话',
        is_paused: false,
      });
    });

    it('marks is_paused when aired earlier and next ep is after this week', () => {
      const state = computeEpisodeState(
        [
          { sort: 8, airdate: '2026-11-24', type: 0 },
          { sort: 9, airdate: '2026-12-08', type: 0 },
        ],
        now,
      );
      expect(state).toEqual({
        latest_episode: 8,
        episode_text: '本周停更',
        is_paused: true,
      });
    });

    it('returns last aired episode when season already finished', () => {
      const state = computeEpisodeState(
        [
          { sort: 11, airdate: '2026-11-17', type: 0 },
          { sort: 12, airdate: '2026-11-24', type: 0 },
        ],
        now,
      );
      expect(state).toEqual({
        latest_episode: 12,
        episode_text: '第12话',
        is_paused: false,
      });
    });

    it('returns upcoming label when only future episodes exist', () => {
      const state = computeEpisodeState(
        [{ sort: 1, airdate: '2026-12-10', type: 0 }],
        now,
      );
      expect(state).toEqual({
        latest_episode: null,
        episode_text: '即将开播',
        is_paused: false,
      });
    });

    it('falls back to totalEps when episode dates are missing', () => {
      expect(computeEpisodeState([], now, 12)).toEqual({
        latest_episode: null,
        episode_text: '全12话',
        is_paused: false,
      });
    });
  });

  describe('buildHourlyHotList', () => {
    const mk = (start: number, count: number) =>
      Array.from({ length: count }, (_, i) => ({ id: start + i }));

    const buckets = {
      seasonal: mk(1, 25),
      recentHigh: mk(101, 25),
      classic: mk(201, 25),
    };

    it('is deterministic within the same hour and rotates across hours without duplicates', () => {
      const seedA = getShanghaiHourSeed(new Date('2026-12-01T10:15:00+08:00'));
      const seedB = getShanghaiHourSeed(new Date('2026-12-01T10:55:00+08:00'));
      const seedC = getShanghaiHourSeed(new Date('2026-12-01T11:00:00+08:00'));

      expect(seedA).toBe(seedB);
      expect(seedA).not.toBe(seedC);

      const listA = buildHourlyHotList(buckets, 24, seedA);
      const listB = buildHourlyHotList(buckets, 24, seedB);
      const listC = buildHourlyHotList(buckets, 24, seedC);

      expect(listA).toHaveLength(24);
      expect(listA).toEqual(listB);
      expect(listA.map((x) => x.id)).not.toEqual(listC.map((x) => x.id));
      expect(new Set(listA.map((x) => x.id)).size).toBe(24);
    });

    it('deduplicates items appearing in multiple buckets and tops up cleanly', () => {
      const overlap = {
        seasonal: [{ id: 1 }, { id: 2 }, { id: 3 }],
        recentHigh: [{ id: 2 }, { id: 4 }, { id: 5 }],
        classic: [{ id: 1 }, { id: 6 }],
      };
      const result = buildHourlyHotList(overlap, 6, '2026-12-01-03');
      expect(result).toHaveLength(6);
      expect(new Set(result.map((x) => x.id)).size).toBe(6);
    });
  });
});
