import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { RootGuard } from './root.guard';

function mockContext(user?: { role?: string }): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
  } as unknown as ExecutionContext;
}

describe('RootGuard', () => {
  const guard = new RootGuard();

  it('allows root users', () => {
    expect(guard.canActivate(mockContext({ role: 'root' }))).toBe(true);
  });

  it('rejects non-root users with 403', () => {
    expect(() => guard.canActivate(mockContext({ role: 'user' }))).toThrow(
      ForbiddenException,
    );
  });

  it('rejects unauthenticated requests (missing req.user) with 403', () => {
    expect(() => guard.canActivate(mockContext(undefined))).toThrow(
      ForbiddenException,
    );
  });
});
