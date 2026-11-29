import { UnauthorizedException } from '@nestjs/common';
import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy', () => {
  const userRepo = {
    findOne: jest.fn(),
  };
  let strategy: JwtStrategy;

  beforeEach(() => {
    jest.clearAllMocks();
    strategy = new JwtStrategy(userRepo as any);
  });

  it('rejects refresh tokens used against business endpoints', async () => {
    await expect(
      strategy.validate({
        user_id: 'u1',
        username: 'alice',
        typ: 'refresh',
      }),
    ).rejects.toThrow(UnauthorizedException);
    expect(userRepo.findOne).not.toHaveBeenCalled();
  });

  it('rejects when user no longer exists', async () => {
    userRepo.findOne.mockResolvedValue(null);
    await expect(
      strategy.validate({ user_id: 'missing', username: 'ghost' }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects banned users with reason when provided', async () => {
    userRepo.findOne.mockResolvedValue({
      user_id: 'u2',
      username: 'bob',
      disabled_at: new Date(),
      disabled_reason: '违规刷接口',
    });
    await expect(
      strategy.validate({ user_id: 'u2', username: 'bob' }),
    ).rejects.toThrow('账号已被禁用：违规刷接口');
  });

  it('rejects banned users with default message when reason is empty', async () => {
    userRepo.findOne.mockResolvedValue({
      user_id: 'u3',
      username: 'charlie',
      disabled_at: new Date(),
      disabled_reason: null,
    });
    await expect(
      strategy.validate({ user_id: 'u3', username: 'charlie' }),
    ).rejects.toThrow('账号已被禁用');
  });

  it('returns active user entity for valid access token', async () => {
    const activeUser = {
      user_id: 'u1',
      username: 'alice',
      role: 'user',
      disabled_at: null,
    };
    userRepo.findOne.mockResolvedValue(activeUser);
    await expect(
      strategy.validate({ user_id: 'u1', username: 'alice', typ: 'access' }),
    ).resolves.toBe(activeUser);
  });
});
