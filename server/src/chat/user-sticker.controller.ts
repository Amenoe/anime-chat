import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { createReadStream } from 'fs';
import { UserStickerService } from './user-sticker.service';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { memoryStorage } = require('multer') as {
  memoryStorage: () => unknown;
};

/**
 * 用户收藏表情包：
 * - GET    /api/chat/stickers            当前用户收藏列表（JWT）
 * - POST   /api/chat/stickers            上传并收藏压缩后的表情（JWT）
 * - DELETE /api/chat/stickers/:id        删除本人收藏的表情（JWT）
 * - GET    /api/chat/stickers/:filename  公开只读访问（img 标签无法带 JWT）
 */
@Controller('chat/stickers')
export class UserStickerController {
  constructor(private readonly stickers: UserStickerService) {}

  @UseGuards(AuthGuard('jwt'))
  @Get()
  list(@Req() req) {
    return this.stickers.list(req.user.user_id);
  }

  @UseGuards(AuthGuard('jwt'))
  @Post()
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 3 * 1024 * 1024 },
    }),
  )
  add(@Req() req, @UploadedFile() file) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('请选择表情图片');
    }
    return this.stickers.add(req.user.user_id, file);
  }

  @UseGuards(AuthGuard('jwt'))
  @Delete(':id')
  remove(@Req() req, @Param('id') id: string) {
    return this.stickers.remove(req.user.user_id, id);
  }

  @Get(':filename')
  get(@Param('filename') filename: string, @Res() res: Response) {
    const { path, mime } = this.stickers.open(filename);
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    createReadStream(path).pipe(res);
  }
}
