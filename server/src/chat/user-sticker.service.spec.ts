import { BadRequestException, NotFoundException } from '@nestjs/common';
import { existsSync } from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  MAX_GIF_STICKER_BYTES,
  MAX_STATIC_STICKER_BYTES,
  MAX_STICKERS_PER_USER,
  UserStickerService,
} from './user-sticker.service';

describe('UserStickerService', () => {
  let tempDir: string;
  let rows: any[];
  let repo: any;
  let service: UserStickerService;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'user-sticker-spec-'));
    rows = [];
    repo = {
      find: jest.fn(async ({ where }) =>
        rows
          .filter((r) => r.user_id === where.user_id)
          .sort((a, b) => b.create_time.getTime() - a.create_time.getTime()),
      ),
      findOne: jest.fn(async ({ where }) =>
        rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)),
      ),
      count: jest.fn(
        async ({ where }) =>
          rows.filter((r) => r.user_id === where.user_id).length,
      ),
      create: jest.fn((v) => ({
        id: `stk-${rows.length + 1}`,
        create_time: new Date(),
        ...v,
      })),
      save: jest.fn(async (v) => {
        rows.push(v);
        return v;
      }),
      delete: jest.fn(async ({ id, user_id }) => {
        rows = rows.filter((r) => !(r.id === id && r.user_id === user_id));
        return { affected: 1 };
      }),
    };
    service = new UserStickerService(repo);
    (service as any).dir = tempDir;
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('saves static webp and gif stickers, deduplicates identical content, and deletes file on remove', async () => {
    const buf = Buffer.from('fake-webp-bytes');
    const first = await service.add('u1', {
      mimetype: 'image/webp',
      buffer: buf,
    });
    expect(first.duplicated).toBe(false);
    expect(first.url).toMatch(/^\/api\/chat\/stickers\/[a-f0-9-]{36}\.webp$/);

    const fileName = first.url.split('/').pop()!;
    expect(existsSync(join(tempDir, fileName))).toBe(true);

    // Same user, same bytes → deduplicated without creating second file
    const second = await service.add('u1', {
      mimetype: 'image/webp',
      buffer: buf,
    });
    expect(second.duplicated).toBe(true);
    expect(second.id).toBe(first.id);
    expect(rows).toHaveLength(1);

    // GIF up to 2MB allowed
    const gif = await service.add('u1', {
      mimetype: 'image/gif',
      buffer: Buffer.from('GIF89a-animated'),
    });
    expect(gif.url.endsWith('.gif')).toBe(true);

    // Cross-user delete fails 404
    await expect(service.remove('u2', first.id)).rejects.toThrow(
      NotFoundException,
    );

    // Owner delete removes DB row and disk file
    await service.remove('u1', first.id);
    expect(existsSync(join(tempDir, fileName))).toBe(false);
  });

  it('enforces MIME whitelist, size limits, and per-user quota', async () => {
    await expect(
      service.add('u1', { mimetype: 'text/plain', buffer: Buffer.from('hi') }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.add('u1', {
        mimetype: 'image/jpeg',
        buffer: Buffer.alloc(MAX_STATIC_STICKER_BYTES + 1),
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.add('u1', {
        mimetype: 'image/gif',
        buffer: Buffer.alloc(MAX_GIF_STICKER_BYTES + 1),
      }),
    ).rejects.toThrow(BadRequestException);

    repo.count.mockResolvedValueOnce(MAX_STICKERS_PER_USER);
    await expect(
      service.add('u1', {
        mimetype: 'image/png',
        buffer: Buffer.from('over-quota'),
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('open blocks path traversal and rejects invalid extensions', () => {
    expect(() => service.open('../secret.png')).toThrow(BadRequestException);
    expect(() => service.open('bad-name.gif')).toThrow(BadRequestException);
    expect(() =>
      service.open('00000000-0000-4000-8000-000000000000.gif'),
    ).toThrow(NotFoundException);
  });
});
