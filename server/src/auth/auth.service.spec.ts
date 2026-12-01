import { AuthService } from './auth.service';

describe('AuthService', () => {
  const jwtService = { sign: jest.fn() };
  const userService = {
    updateStatus: jest.fn(),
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
});
