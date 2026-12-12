import { RoomModerationService } from './room-moderation.service';

describe('RoomModerationService', () => {
  let service: RoomModerationService;

  beforeEach(() => {
    service = new RoomModerationService();
  });

  it('tracks timed mutes and auto-expires them once deadline passes', () => {
    const rec = service.mute('g1', 'u1', 300, 'admin1', '刷屏');
    expect(rec.mutedUntil).toBeGreaterThan(Date.now());
    expect(service.getMute('g1', 'u1')?.reason).toBe('刷屏');

    // Simulate time past expiry
    expect(
      service.getMute('g1', 'u1', (rec.mutedUntil ?? 0) + 1000),
    ).toBeNull();
    // Subsequent call also returns null (evicted)
    expect(service.getMute('g1', 'u1')).toBeNull();
  });

  it('supports session-long mute (null duration) and manual unmute', () => {
    const rec = service.mute('g1', 'u2', null, 'host1', '剧透');
    expect(rec.mutedUntil).toBeNull();
    expect(service.getMute('g1', 'u2', Date.now() + 86400_000)).not.toBeNull();

    expect(service.unmute('g1', 'u2')).toBe(true);
    expect(service.getMute('g1', 'u2')).toBeNull();
    expect(service.unmute('g1', 'u2')).toBe(false);
  });

  it('records kicks and clears all room state on clearRoom', () => {
    service.mute('g1', 'u1', 600, 'host1');
    service.kick('g1', 'u2', 'host1', '干扰放映');
    expect(service.isKicked('g1', 'u2')).toBe(true);
    expect(service.getKick('g1', 'u2')?.reason).toBe('干扰放映');

    service.clearRoom('g1');
    expect(service.getMute('g1', 'u1')).toBeNull();
    expect(service.isKicked('g1', 'u2')).toBe(false);
  });
});
