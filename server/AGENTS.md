# AGENTS.md（后端 `server/`）

本文件为 `anime-chat/server/` 的 AI 协作规则与后端专属踩坑清单。
跨端约定（响应信封、双 token、房间语义、联动清单）见 [`../docs/COGNITION_SYNC.md`](../docs/COGNITION_SYNC.md)，接口契约见 [`../docs/api-contract.md`](../docs/api-contract.md)，播放链路见 [`../docs/playback-architecture.md`](../docs/playback-architecture.md)，建表唯一来源为 [`../docs/schema.sql`](../docs/schema.sql)。

## 通用规则

- 改动前检查 Git 状态、相关实现与跨端契约；保留既有未提交改动。
- 沿用现有模块边界、守卫、DTO 白名单与异常处理；不提交任何 `.env*` 或密钥。
- **改任一 TypeORM 实体必须同步 `../docs/schema.sql`**（生产关闭 `synchronize`）。
- 注释、commit、API 文案一律中文；修改后运行静态检查、单元测试，涉及路由/DI 或鉴权/管理端时必须真实启动并跑对应 E2E 脚本。

## 命令

```bash
pnpm start:dev                                    # 开发模式 localhost:3000
pnpm exec tsc --noEmit -p tsconfig.build.json     # 类型检查
CI=true pnpm test                                 # Jest 单元测试（10 套 48 用例，离线零依赖）
pnpm run build                                    # nest build
pnpm run lint                                     # ESLint
pnpm exec prettier --check "src/**/*.ts"          # 格式检查
NODE_ENV=development node dist/main.js            # 真实启动，验证 DI 与路由映射
```

**真实 MySQL E2E 脚本**（需本地 MySQL 与已启动后端，测试数据自动清理）：

```bash
pnpm run e2e:auth    # 双 token 鉴权/轮换/吊销/复用检测（24 项断言）
pnpm run e2e:admin   # 管理端越权/封禁/自锁/级联删号/配置热改（59 项断言，直连 DB）
pnpm run e2e:core    # 放映大厅/追番闭环/聊天媒体/健康检查（20 项断言）
```

## 全局启动约定（`src/main.ts`）

- 全局前缀 `api`；`ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true })`（未声明字段直接 400）。
- `TransformInterceptor` 统一成功信封 `{ data, code: 200, message }`；`HttpExceptionFilter` 统一错误信封并保留真实 HTTP 状态码。使用 `@Res()` 直写 SSE/流/CSV 时不经过信封拦截器。
- 配置由 `src/core/config/config.ts` 按 `NODE_ENV` 加载 `.env.*`；新增环境变量须同步 [`./README.md`](./README.md)。

## 模块清单（`src/`）

| 模块 | 职责 |
| --- | --- |
| `auth` | 登录、双 token 轮换/吊销（`RefreshTokenService`）、Local/JWT 策略、`RootGuard` |
| `user` | 用户注册/资料/头像/弹幕偏好/在线状态（静态路由须声明在 `:id` 之前） |
| `account` | `AccountCleanupService.purge`：删号级联清理唯一实现（用户自删与管理删号共用） |
| `admin` | 用户管理、AI 会话审阅、埋点明细与 CSV 导出、系统配置白名单热改、`admin_audit_log` |
| `user-anime` | 追番状态与集数进度（自动流转 `wish → watching → done`，进度单调不回退） |
| `play-history` | 最近播放历史跨设备同步（`user_play_history`，30 天窗口、按番去重、秒级进度与批量合并） |
| `group` / `room` | 放映室与私人点播室 HTTP（共用 `group` 表；公开大厅过滤 `anime_id > 0 && is_public = 1`） |
| `chat` | Socket.IO 网关（进房/强同步/聊天/房主转让与解散）+ 聊天媒体本地存储与 TTL 清理 |
| `playback` | 流媒体 Range 代理、HLS 改写、BT 边下边播（qB）、mkv/HEVC HLS 转码、内嵌字幕、搜源 |
| `media-source` | 用户数据源订阅（仅存 URL，解析在浏览器） |
| `danmaku` | dandanplay 弹幕服务端签名代理与均匀抽样 |
| `bangumi` | 公开首页 Bangumi 聚合缓存（每日放送话数/时刻表 + 按小时轮换混合热榜） |
| `ai` | `anime-ai` SSE 透传网关、每日配额、会话落库与用量统计 |
| `track` | `@Global()` 通用埋点 `track_event` 写入（吞异常）与统计 |
| `storage` | `@Global()` MinIO 私有桶头像存取与代理 |
| `health` | `GET /api/health`（公开探活）与 `GET /api/admin/system/health`（root 资源监控） |

> 原 `anime` HTTP 子系统已删除（零守卫且表空），仅保留 `Anime` 实体供 deprecated `addGroup` 兼容。

## 后端专属踩坑红线

1. **守卫与权限**：
   - 无全局 JWT 守卫，新 Controller 须显式挂 `@UseGuards(AuthGuard('jwt'))`。
   - 管理端/统计端点必须挂 `@UseGuards(AuthGuard('jwt'), RootGuard)` 且**顺序不可反**（反了 `req.user` 为 `undefined`，管理员也 403）。
   - 严禁将 `role` 加入 `UpdateUserDto`（已有编译期断言）；封禁看 `disabled_at` 并在 `JwtStrategy` / `login` / `refresh` 三处拦截；重置密码须显式 `bcrypt.hashSync` 并 `revokeAllForUser`。
   - 审计写库须与业务改写**同事务**且失败阻断（与 `TrackService` 吞异常相反）。
2. **MySQL / TypeORM 统计 SQL**：
   - `props->>'$.x'` 返回字符串，参与算术须 `CAST(... AS UNSIGNED)`；外层 `CAST` 无效（驱动 `bigNumberStrings`），统一用 `core/utils/sql.ts` 的 `toNumbers()` / `rowToNumbers()` 收敛。
   - 每个 `SUM` 必须包 `COALESCE(..., 0)`（零行返回 `NULL` 且 `toNumbers()` 刻意跳过 `null`）；日期分组用 `DATE_FORMAT` 避免 `DATE()` UTC 偏移；关联 `user` 必须用 `LEFT JOIN` 防吞匿名行；`LIKE` 关键词走 `escapeLike`（`!` 转义）。
3. **播放与房间**：
   - 进房须 upsert `GroupUserMap`，建会话须传 `groupId`，否则观众拉流 404。
   - `local_path` 必须校验为普通文件（多文件种子 `content_path` 是目录）；Range 裁剪到 `min(fileSize, qB downloaded)`；HLS 分片必须保留连续时间戳（连续路径 `-output_ts_offset`，单分片兜底 `-copyts`）；双语字幕同刻 cue 须合并。
   - `ffmpeg` 滤镜内逗号必须转义并保证偶数宽高（如 `scale=-2:trunc(min(720\,ih)/2)*2`），且单测须跑真实 `ffmpeg` 滤镜语法校验；写 `.part` 临时文件必须传 `-y` 并在 `catch` 中清理残留，防止阻塞重试。
   - 2C2G 下严禁多任务排队阻塞实时分片：HEVC/H.264 优先走整集 fMP4 零转码直出（`-c:v copy -tag:v hvc1`），降级 H.264 走连续单进程并在切画质/远跳时立即抢占中止无关旧进程；单次 HTTP 等待必须有界（默认 12s 返回 `503 + Retry-After` 且不杀后台进程），缓存按媒体哈希共享并受 TTL+LRU 容量上限约束。
   - 详情见 [`../docs/playback-architecture.md`](../docs/playback-architecture.md) 与 [`../docs/playback-optimization-2026-12.md`](../docs/playback-optimization-2026-12.md)。
4. **Bangumi 外部聚合（`bangumi` 模块）**：
   - 本机/国内环境直连 `https://api.bgm.tv` 易超时，默认反代走 `https://bgmapi.rainmory.xyz`（旧 `bgmapi-anime.pages.dev` 已 404）；出站请求统一走 `core/http/outbound.ts`。
   - `POST /v0/search/subjects` 的 `limit` 与 `offset` 必须走 **URL query**（放进 JSON body 会被静默忽略并回落到默认 10 条）。
