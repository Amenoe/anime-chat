import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'crypto';
import { jwtConfig } from 'src/core/config/config';
import { User } from 'src/user/entities/user.entity';
import { RefreshTokenService } from './refresh-token.service';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

describe('RefreshTokenService', () => {
  const jwtService = new JwtService({});
  let repo: {
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
    findOne: jest.Mock;
    delete: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let service: RefreshTokenService;
  const qbExecute = jest.fn();

  beforeEach(() => {
    qbExecute.mockReset();
    const qb = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: qbExecute,
    };
    repo = {
      create: jest.fn((v) => v),
      save: jest.fn(async (v) => v),
      update: jest.fn(async () => ({ affected: 1 })),
      findOne: jest.fn(),
      delete: jest.fn(async () => ({ affected: 1 })),
      createQueryBuilder: jest.fn(() => qb),
    };
    service = new RefreshTokenService(jwtService, repo as any);
  });

  const mockUser = {
    user_id: 'user-1',
    username: 'alice',
  } as User;

  it('issues refresh token, stores only sha256 hash, and links replaced_by', async () => {
    const issued = await service.issue(mockUser, {
      replacesId: 'old-id',
      userAgent: 'jest-agent',
    });

    expect(issued.userId).toBe('user-1');
    expect(issued.token).toBeTruthy();
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        id: issued.recordId,
        user_id: 'user-1',
        token_hash: sha256(issued.token),
        revoked: 0,
      }),
    );
    expect(repo.update).toHaveBeenCalledWith('old-id', {
      replaced_by: issued.recordId,
    });
  });

  it('consumes a valid refresh token atomically', async () => {
    const issued = await service.issue(mockUser);
    repo.findOne.mockResolvedValue({
      id: issued.recordId,
      user_id: 'user-1',
      token_hash: sha256(issued.token),
      revoked: 0,
      expires_at: new Date(Date.now() + 60_000),
    });
    qbExecute.mockResolvedValue({ affected: 1 });

    const result = await service.consume(issued.token);
    expect(result).toEqual({ userId: 'user-1', recordId: issued.recordId });
  });

  it('revokes all sessions when a revoked refresh token is reused', async () => {
    const issued = await service.issue(mockUser);
    repo.update.mockClear();
    repo.findOne.mockResolvedValue({
      id: issued.recordId,
      user_id: 'user-1',
      token_hash: sha256(issued.token),
      revoked: 1,
      expires_at: new Date(Date.now() + 60_000),
    });

    await expect(service.consume(issued.token)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(repo.update).toHaveBeenCalledWith(
      { user_id: 'user-1', revoked: 0 },
      { revoked: 1 },
    );
  });

  it('revokes all sessions on concurrent consume race (affected=0)', async () => {
    const issued = await service.issue(mockUser);
    repo.update.mockClear();
    repo.findOne.mockResolvedValue({
      id: issued.recordId,
      user_id: 'user-1',
      token_hash: sha256(issued.token),
      revoked: 0,
      expires_at: new Date(Date.now() + 60_000),
    });
    qbExecute.mockResolvedValue({ affected: 0 });

    await expect(service.consume(issued.token)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(repo.update).toHaveBeenCalledWith(
      { user_id: 'user-1', revoked: 0 },
      { revoked: 1 },
    );
  });

  it('rejects access token passed to consume (wrong typ)', async () => {
    const accessToken = jwtService.sign(
      { sub: 'user-1', user_id: 'user-1', typ: 'access', jti: 'j1' },
      { secret: jwtConfig.refreshSecret, expiresIn: '1h' },
    );
    await expect(service.consume(accessToken)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('revokes by jti on logout and falls back to hash when token is malformed', async () => {
    const issued = await service.issue(mockUser);
    repo.update.mockClear();
    await service.revoke(issued.token);
    expect(repo.update).toHaveBeenCalledWith(
      { id: issued.recordId },
      { revoked: 1 },
    );

    repo.update.mockClear();
    await service.revoke('not-a-jwt');
    expect(repo.update).toHaveBeenCalledWith(
      { token_hash: sha256('not-a-jwt') },
      { revoked: 1 },
    );
  });
});
