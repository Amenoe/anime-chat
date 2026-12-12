import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  PASSWORD_HINT,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_NOT_BLANK_PATTERN,
} from 'src/user/credentials';

/** 角色取值，与 `user.role` 的 enum 一致 */
export const USER_ROLES = ['root', 'user'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export class ListUsersQueryDto {
  /** 同时匹配 username / nickname / last_ip / register_ip */
  @IsOptional()
  @IsString()
  @MaxLength(64, { message: '关键词过长' })
  keyword?: string;

  @IsOptional()
  @IsEnum(USER_ROLES)
  role?: UserRole;

  /**
   * 只看已封禁 / 未封禁。
   *
   * query string 里一切都是字符串，而 `@Type(() => Boolean)` 会把 `"false"` 变成 `true`
   * （`Boolean("false") === true`）—— 这是最经典的 query 布尔坑，所以这里显式判断字面量。
   */
  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  disabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  page?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100, { message: '每页最多 100 条' })
  @Type(() => Number)
  size?: number;
}

export class BanUserDto {
  /** true 封禁 / false 解封 */
  @IsBoolean()
  banned: boolean;

  /** 解封时忽略；展示给被封的人看 */
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}

export class ChangeUserRoleDto {
  @IsEnum(USER_ROLES)
  role: UserRole;
}

export class ResetPasswordDto {
  @IsNotEmpty({ message: '请输入新密码' })
  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH, { message: PASSWORD_HINT })
  @MaxLength(PASSWORD_MAX_LENGTH, { message: PASSWORD_HINT })
  @Matches(PASSWORD_NOT_BLANK_PATTERN, { message: '密码不能仅包含空格' })
  newPassword: string;
}
