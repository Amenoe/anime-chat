import { Transform } from 'class-transformer';
import {
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  normalizeUsername,
  PASSWORD_HINT,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_NOT_BLANK_PATTERN,
  USERNAME_HINT,
  USERNAME_PATTERN,
} from '../credentials';
import { IsNickname, normalizeNickname } from '../nickname';

/** 允许用户自改的字段（支持改 username/nickname/password/avatar，严禁改 role） */
export class UpdateUserDto {
  /** 登录用户名：支持中文、字母、数字、下划线/连字符 2-20 位，唯一校验 */
  @IsOptional()
  @Transform(({ value }) => normalizeUsername(value))
  @ValidateIf((_, v) => v !== undefined && v !== null && v !== '')
  @IsString({ message: '用户名格式不正确' })
  @Matches(USERNAME_PATTERN, { message: USERNAME_HINT })
  username?: string;

  /** 昵称只做长度与换行限制，空格/标点/emoji 都允许（规则见 `../nickname.ts`） */
  @IsOptional()
  @Transform(({ value }) => normalizeNickname(value))
  @IsString({ message: '昵称格式不正确' })
  @IsNickname()
  nickname?: string;

  /** 密码规则放宽：1-64 位非空白字符 */
  @IsOptional()
  @ValidateIf((_, v) => v !== undefined && v !== null && v !== '')
  @IsString({ message: '密码格式不正确' })
  @MinLength(PASSWORD_MIN_LENGTH, { message: PASSWORD_HINT })
  @MaxLength(PASSWORD_MAX_LENGTH, { message: PASSWORD_HINT })
  @Matches(PASSWORD_NOT_BLANK_PATTERN, { message: '密码不能仅包含空格' })
  password?: string;

  @IsOptional()
  @IsString()
  avatar?: string;

  /** 0 离线 / 1 在线 */
  @IsOptional()
  @IsNumber()
  @IsIn([0, 1], { message: 'status 必须是 0 或 1' })
  status?: number;
}

/*
 * ── 提权红线（编译期断言，不要删除）─────────────────────────────
 *
 * `PATCH /api/user/:id` 的判定是「**本人或 root**」（见 UserController）——
 * 也就是说普通用户能合法调用它改自己的资料。所以**一旦 `role` 变成可写字段，
 * 任何登录用户都能把自己改成 root**。这是本项目最致命的一处提权面。
 *
 * 光靠注释守不住（下一个人可能顺手加个 `@IsOptional() role?: string`），
 * 所以在这里做一次**编译期**断言：`UpdateUserDto` 上一旦出现 `role`，
 * 下面的类型就会变成 `never`，赋值 `true` 直接**编译失败**。
 *
 * 另外全局 `ValidationPipe` 开了 `forbidNonWhitelisted`，所以请求里多传 `role`
 * 会直接 400（而不是被静默忽略）—— 这条行为在 `scripts/admin-e2e.mjs` 里有断言。
 */
type PrivilegedUserField = 'role';
type LeakedField = Extract<keyof UpdateUserDto, PrivilegedUserField>;
export const _assertNoPrivilegedFieldInUpdateDto: LeakedField extends never
  ? true
  : never = true;
