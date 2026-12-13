import { SourceHealthTracker } from './source-health.tracker';

describe('SourceHealthTracker', () => {
  it('sorts by health penalty then tier ascending while preserving original order on ties', () => {
    const tracker = new SourceHealthTracker(60_000);
    tracker.recordFailure('web-selector', '坏源A');
    tracker.recordFailure('web-selector', '坏源A');

    const entries = [
      { factoryId: 'web-selector', name: '普通源B', tier: 2 },
      { factoryId: 'web-selector', name: '坏源A', tier: 0 },
      { factoryId: 'json-api', name: '稀饭 Next', tier: 0 },
      { factoryId: 'web-selector', name: 'girigiri', tier: 1 },
    ];

    const sorted = tracker.sortEntries(entries);
    expect(sorted.map((e) => e.name)).toEqual([
      '稀饭 Next',
      'girigiri',
      '普通源B',
      '坏源A',
    ]);

    // Recovers immediately on success
    tracker.recordSuccess('web-selector', '坏源A');
    expect(tracker.getPenalty('web-selector', '坏源A')).toBe(0);
  });
});
