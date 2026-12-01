import { BadRequestException } from '@nestjs/common';
import { UserService } from './user.service';

describe('UserService', () => {
  const userRepo = {
    create: jest.fn(),
    save: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
  };
  const minioService = {
    putObject: jest.fn(),
    removeObject: jest.fn(),
  };
  const refreshTokenService = {
    revokeAllForUser: jest.fn(),
  };

  let service: UserService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new UserService(
      userRepo as any,
      minioService as any,
      refreshTokenService as any,
    );
  });

  describe('createGuest', () => {
    it('creates guest with 8-char user_id, 用户_xxxxxx username/nickname, and empty password', async () => {
      userRepo.create.mockImplementation((dto) => dto);
      userRepo.save.mockImplementation(async (entity) => entity);

      const user = await service.createGuest();

      expect(user.user_id).toHaveLength(8);
      expect(user.username).toMatch(/^用户_[2-9a-hjkmnpqrstuvwxyz]{6}$/);
      expect(user.nickname).toBe(user.username);
      expect(user.password).toBe('');
      expect(user.role).toBe('user');
      expect(user.status).toBe(1);
    });

    it('retries when duplicate entry error occurs', async () => {
      userRepo.create.mockImplementation((dto) => dto);
      userRepo.save
        .mockRejectedValueOnce({ code: 'ER_DUP_ENTRY', errno: 1062 })
        .mockImplementationOnce(async (entity) => entity);

      const user = await service.createGuest();

      expect(userRepo.save).toHaveBeenCalledTimes(2);
      expect(user.user_id).toHaveLength(8);
    });
  });

  describe('update', () => {
    it('updates username when unique and does not revoke refresh tokens without password change', async () => {
      const existing = {
        user_id: 'u1234567',
        username: '用户_abc234',
        nickname: '用户_abc234',
        password: '',
      };
      const updated = { ...existing, username: '新用户名_1' };

      userRepo.findOne
        .mockResolvedValueOnce(existing)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(updated);
      userRepo.update.mockResolvedValue({ affected: 1 });

      const res = await service.update('u1234567', { username: '新用户名_1' });

      expect(res.username).toBe('新用户名_1');
      expect(userRepo.update).toHaveBeenCalledWith('u1234567', {
        username: '新用户名_1',
      });
      expect(refreshTokenService.revokeAllForUser).not.toHaveBeenCalled();
    });

    it('rejects duplicate username with BadRequestException', async () => {
      userRepo.findOne
        .mockResolvedValueOnce({
          user_id: 'u1234567',
          username: '用户_abc234',
        })
        .mockResolvedValueOnce({
          user_id: 'other999',
          username: 'taken_name',
        });

      await expect(
        service.update('u1234567', { username: 'taken_name' }),
      ).rejects.toThrow(BadRequestException);
      expect(userRepo.update).not.toHaveBeenCalled();
    });

    it('accepts relaxed password (e.g. 1234), hashes it, and revokes all sessions', async () => {
      const existing = {
        user_id: 'u1234567',
        username: '用户_abc234',
        password: '',
      };
      userRepo.findOne
        .mockResolvedValueOnce(existing)
        .mockResolvedValueOnce({ ...existing, password: 'hashed-value' });
      userRepo.update.mockResolvedValue({ affected: 1 });

      await service.update('u1234567', { password: '123' });

      const patchArg = userRepo.update.mock.calls[0][1];
      expect(typeof patchArg.password).toBe('string');
      expect(patchArg.password).not.toBe('123');
      expect(refreshTokenService.revokeAllForUser).toHaveBeenCalledWith(
        'u1234567',
      );
    });
  });
});
