import {
  Body,
  ClassSerializerInterceptor,
  Controller,
  Headers,
  HttpCode,
  Post,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { LogoutDto } from './dto/logout.dto';
import { RefreshDto } from './dto/refresh.dto';
import { GuestRateLimiter } from './guest-rate-limit';
import { extractClientIp } from 'src/utils/ip';

@Controller('auth')
export class AuthController {
  private readonly guestRateLimiter = new GuestRateLimiter();

  constructor(private readonly authService: AuthService) {}

  /** 游客自动建号并登录：分配 8 位短 ID 与随机「用户_xxxxxx」，签发双 token */
  @UseInterceptors(ClassSerializerInterceptor)
  @HttpCode(200)
  @Post('guest')
  async guest(@Req() req, @Headers('user-agent') userAgent?: string) {
    const clientIp = extractClientIp(req);
    this.guestRateLimiter.consume(clientIp);
    return await this.authService.createGuestSession(userAgent || '', clientIp);
  }

  /** 登录：Local 策略校验账号密码，成功签发 accessToken + refreshToken */
  @UseGuards(AuthGuard('local'))
  @UseInterceptors(ClassSerializerInterceptor)
  @Post('login')
  async login(
    @Req() req,
    @Body() _body: LoginDto,
    @Headers('user-agent') userAgent?: string,
  ) {
    // req.user 来自 local.strategy；_body 走 ValidationPipe 约束字段
    return await this.authService.login(
      req.user,
      userAgent || '',
      extractClientIp(req),
    );
  }

  /** 刷新：用 refreshToken 换一对新 token（rotation，旧 refreshToken 立即作废） */
  @UseInterceptors(ClassSerializerInterceptor)
  @HttpCode(200)
  @Post('refresh')
  async refresh(
    @Req() req,
    @Body() body: RefreshDto,
    @Headers('user-agent') userAgent?: string,
  ) {
    return await this.authService.refresh(
      body.refreshToken,
      userAgent || '',
      extractClientIp(req),
    );
  }

  /** 登出：吊销 refreshToken，使其无法再刷新 */
  @HttpCode(200)
  @Post('logout')
  async logout(@Body() body: LogoutDto) {
    return await this.authService.logout(body?.refreshToken);
  }

  /** 销毁未设密游客账号：切号或退出时级联清理废弃游客 */
  @UseGuards(AuthGuard('jwt'))
  @HttpCode(200)
  @Post('guest/discard')
  async discardGuest(@Req() req) {
    return await this.authService.discardGuest(req.user);
  }
}
