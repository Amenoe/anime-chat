import { Controller, Get, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { RootGuard } from 'src/auth/root.guard';
import { HealthService } from './health.service';

/**
 * 健康检查与系统监控端点：
 * - `GET /api/health`：公开轻量探活（校验进程 + MySQL SELECT 1，异常返 503）
 * - `GET /api/admin/system/health`：root 专属资源与外部依赖巡检（磁盘/内存/缓存目录/AI/qB）
 */
@Controller()
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get('health')
  publicHealth() {
    return this.healthService.checkPublic();
  }

  @Get('admin/system/health')
  @UseGuards(AuthGuard('jwt'), RootGuard)
  adminSystemHealth() {
    return this.healthService.getSystemHealth();
  }
}
