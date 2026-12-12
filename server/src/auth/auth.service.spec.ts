import { AuthService } from './auth.service';

describe('AuthService', () => {
  const jwtService = { sign: jest.fn() };
  const userService = {
    updateStatus: jest.fn(),
    updateLastIp: jest.fn(),
    findOne: jest.fn(),
    createGuest: jest.fn(),
  };
  const refreshTokenService = {
    issue: jest.fn(),
    consume: jest.fn(),
    revoke: jest.fn(),
    revokeAllForUser: jest.fn(),
    purgeExpired: jest.fn(),
  };
  const accountCleanup = {
    purge: jest.fn(),
  };

  let service: AuthService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new AuthService(
      jwtService as any,
      userService as any,
      refreshTokenService as any,
      accountCleanup as any,
    );
  });

  describe('discardGuest', () => {
    it('purges unpassworded regular guest user and revokes sessions', async () => {
      accountCleanup.purge.mockResolvedValue({ user: 1 });
      refreshTokenService.revokeAllForUser.mockResolvedValue(undefined);

      const res = await service.discardGuest({
        user_id: 'guest123',
        username: '用户_guest1',
        password: '',
        role: 'user',
      } as any);

      expect(res).toEqual({ discarded: true });
      expect(accountCleanup.purge).toHaveBeenCalledWith('guest123');
      expect(refreshTokenService.revokeAllForUser).toHaveBeenCalledWith(
        'guest123',
      );
    });

    it('refuses to delete a user that already has a password', async () => {
      const res = await service.discardGuest({
        user_id: 'reg12345',
        username: 'alice',
        password: '$2b$10$hashedpassword',
        role: 'user',
      } as any);

      expect(res).toEqual({ discarded: false });
      expect(accountCleanup.purge).not.toHaveBeenCalled();
    });

    it('refuses to delete a root user even if password is empty', async () => {
      const res = await service.discardGuest({
        user_id: 'root1234',
        username: 'admin',
        password: '',
        role: 'root',
      } as any);

      expect(res).toEqual({ discarded: false });
      expect(accountCleanup.purge).not.toHaveBeenCalled();
    });
  });

  describe('client IP tracking', () => {
    it('passes client ip into createGuestSession', async () => {
      const guest = {
        user_id: 'g1234567',
        username: '用户_abcdef',
        nickname: '用户_abcdef',
        avatar: '',
        role: 'user',
        status: 1,
        password: '',
        create_time: new Date(),
        register_ip: '113.128.205.250',
        last_ip: '113.128.205.250',
      };
      userService.createGuest.mockResolvedValue(guest);
      refreshTokenService.issue.mockResolvedValue({
        token: 'rt-1',
        recordId: 'rec-1',
      });
      jwtService.sign.mockReturnValue('at-1');

      await service.createGuestSession('Mozilla/5.0', '113.128.205.250');

      expect(userService.createGuest).toHaveBeenCalledWith('113.128.205.250');
    });

    it('updates last_ip on login when ip is present', async () => {
      const user = {
        user_id: 'u1234567',
        username: 'alice',
        nickname: 'Alice',
        avatar: '',
        role: 'user',
        status: 0,
        password: 'hash',
        disabled_at: null,
        create_time: new Date(),
      };
      userService.updateStatus.mockResolvedValue({});
      userService.updateLastIp.mockResolvedValue(undefined);
      userService.findOne.mockResolvedValue({ ...user, status: 1 });
      refreshTokenService.issue.mockResolvedValue({
        token: 'rt-2',
        recordId: 'rec-2',
      });
      jwtService.sign.mockReturnValue('at-2');

      await service.login(user as any, 'Mozilla/5.0', '203.0.113.8');

      expect(userService.updateLastIp).toHaveBeenCalledWith(
        'u1234567',
        '203.0.113.8',
      );
    });

    it('updates last_ip on refresh only when ip changed', async () => {
      const user = {
        user_id: 'u1234567',
        username: 'alice',
        nickname: 'Alice',
        avatar: '',
        role: 'user',
        status: 1,
        password: 'hash',
        disabled_at: null,
        last_ip: '113.128.205.250',
        create_time: new Date(),
      };
      refreshTokenService.consume.mockResolvedValue({
        userId: 'u1234567',
        recordId: 'rec-old',
      });
      userService.findOne.mockResolvedValue(user);
      refreshTokenService.issue.mockResolvedValue({
        token: 'rt-3',
        recordId: 'rec-new',
      });
      jwtService.sign.mockReturnValue('at-3');

      await service.refresh('rt-old', 'Mozilla/5.0', '113.128.205.250');
      expect(userService.updateLastIp).not.toHaveBeenCalled();

      await service.refresh('rt-old', 'Mozilla/5.0', '203.0.113.9');
      expect(userService.updateLastIp).toHaveBeenCalledWith(
        'u1234567',
        '203.0.113.9',
      );
    });
  });
});
