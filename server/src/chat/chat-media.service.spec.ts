import { BadRequestException, NotFoundException } from '@nestjs/common';
import { mkdtemp, rm, utimes, writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { chatMediaConfig } from 'src/core/config/config';
import { CHAT_MEDIA_URL_RE, ChatMediaService } from './chat-media.service';

describe('ChatMediaService', () => {
  let tempDir: string;
  let service: ChatMediaService;
  const origTtl = chatMediaConfig.ttlDays;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'chat-media-spec-'));
    service = new ChatMediaService();
    (service as any).dir = tempDir;
    chatMediaConfig.ttlDays = 7;
  });

  afterEach(async () => {
    chatMediaConfig.ttlDays = origTtl;
    await rm(tempDir, { recursive: true, force: true });
  });

  it('saves allowed image and audio (with codecs suffix) and rejects unsupported MIME', async () => {
    const img = await service.save({
      mimetype: 'image/png',
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    });
    expect(img.type).toBe('image');
    expect(CHAT_MEDIA_URL_RE.test(img.url)).toBe(true);

    const gif = await service.save({
      mimetype: 'image/gif',
      buffer: Buffer.from('GIF89a'),
    });
    expect(gif.type).toBe('image');
    expect(gif.url.endsWith('.gif')).toBe(true);
    expect(CHAT_MEDIA_URL_RE.test(gif.url)).toBe(true);
    expect(
      CHAT_MEDIA_URL_RE.test(
        '/api/chat/stickers/11111111-1111-4111-8111-111111111111.webp',
      ),
    ).toBe(true);

    const audio = await service.save({
      mimetype: 'audio/webm;codecs=opus',
      buffer: Buffer.from('fake-webm'),
    });
    expect(audio.type).toBe('audio');
    expect(audio.url.endsWith('.webm')).toBe(true);

    await expect(
      service.save({
        mimetype: 'application/x-sh',
        buffer: Buffer.from('#!/bin/sh'),
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('open blocks path traversal and returns 404 for missing UUID files', () => {
    expect(() => service.open('../package.json')).toThrow(BadRequestException);
    expect(() => service.open('not-a-uuid.png')).toThrow(BadRequestException);
    expect(() =>
      service.open('00000000-0000-4000-8000-000000000000.png'),
    ).toThrow(NotFoundException);
  });

  it('cleanupExpired deletes only expired UUID media files and preserves fresh or non-matching files', async () => {
    const oldUuid = '11111111-1111-4111-8111-111111111111.png';
    const freshUuid = '22222222-2222-4222-8222-222222222222.png';
    const otherFile = 'readme.txt';

    const oldPath = join(tempDir, oldUuid);
    const freshPath = join(tempDir, freshUuid);
    const otherPath = join(tempDir, otherFile);

    await Promise.all([
      writeFile(oldPath, 'old'),
      writeFile(freshPath, 'fresh'),
      writeFile(otherPath, 'keep'),
    ]);

    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 3600 * 1000);
    await utimes(oldPath, tenDaysAgo, tenDaysAgo);
    await utimes(otherPath, tenDaysAgo, tenDaysAgo);

    const removed = await service.cleanupExpired();
    expect(removed).toBe(1);
    expect(existsSync(oldPath)).toBe(false);
    expect(existsSync(freshPath)).toBe(true);
    expect(existsSync(otherPath)).toBe(true);
  });
});
