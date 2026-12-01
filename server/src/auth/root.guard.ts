import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';

/**
 * 仅 `role === 'root'` 可通行。
 * 必须按顺序与 JWT 守卫叠加：`@UseGuards(AuthGuard('jwt'), RootGuard)`，
 * 否则 `req.user` 为 `undefined`，管理员也会被判 403。
 */
@Injectable()
export class RootGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context
      .switchToHttp()
      .getRequest<{ user?: { role?: string } }>();
    if (req.user?.role !== 'root') {
      throw new ForbiddenException('仅管理员可访问');
    }
    return true;
  }
}
