# 前后端认知同步

> 单仓两端（`client/` 前端 / `server/` 后端）**必须共同遵守**的约定。
> 两端各自的 AI 助手工作规则与代码导览见 `../client/AGENTS.md` 与 `../server/AGENTS.md`；AI 服务见独立仓库 `../../anime-ai/AGENTS.md`。
> 本文只写「跨端」的部分——凡是两端要对齐的东西都在这里。
>
> 改任何一端前，先确认本文对应小节是否要一起改。

---

## 1. 拓扑

| | 目录 | 技术栈 | 地址 |
| --- | --- | --- | --- |
| 前端 | `client/` | Vue 3.5 + Vite 5.4 + Pinia + Element Plus + Artplayer/hls.js + socket.io-client | `localhost:8012` |
| 后端 | `server/` | NestJS 9 + TypeORM 0.2 + Socket.IO + MySQL + MinIO + qBittorrent | `localhost:3000` |

- 前端 dev 把 `/api` 代理到后端（`VITE_BASE_API=/api`），生产由网关转发
- 后端全局前缀 `api`，静态资源（头像）也挂在 `/api`
- 前端与后端在**同一个仓库**（`client/` + `server/`），`docs/` 也在同一仓库根目录；AI 服务 `anime-ai` 是独立仓库
- 验证环境的真实端口：**前端 8012、后端 3000**（文档/脚本里出现 5173、8080 一律是错的）

## 2. 统一响应信封（跨端后果）

字段与状态码的**权威定义**见 [`api-contract.md`](./api-contract.md) §0，这里只记两端必须一起遵守的后果：

- **错误同时带真实 HTTP 状态码**（不是 HTTP 200 + body.code）—— 前端的 401 静默刷新依赖它，**别改**。
- 前端响应拦截器成功时已解包成 `data` 本身，业务代码不要再 `.data`。
- `ValidationPipe` 开了 `whitelist + forbidNonWhitelisted`：**前端多传一个未声明字段就是 400**。
  新增可选参数时后端 DTO 必须同步声明。

## 3. 鉴权：双 token（跨仓契约）

### 3.1 职责划分

字段名、时效、落库与轮换规则的**权威定义**见 [`api-contract.md`](./api-contract.md) §1。两端只记职责：

- 后端签发/校验/轮换/吊销；refreshToken 只存 sha256。
- 前端：accessToken 随 `Authorization` 下发；refreshToken **只**发给 `/auth/refresh` 与 `/auth/logout`。
- 流接口例外：`?token=<accessToken>`（`video`/`hls` 无法带 Header）。

### 3.2 前端刷新时序

```
业务请求 → 401
   └─ 拦截器：renewAccessToken()
        ├─ 已有 refreshPromise？→ 复用（并发 401 合并为一次）
        └─ login store.refreshAction() → POST /auth/refresh
             ├─ 成功：setTokens() 同时更新 store ref + localStorage
             │        → 原请求带新 accessToken 重放一次（_authRetried 防死循环）
             └─ 失败：handleUnauthorized() 清态 + 提示重新登录（并发只提示一次）
```

- 刷新请求自身带 `skipAuthRefresh`，**不会**递归刷新
- 刷新失败后原请求的 `.catch` 也会调一次 `handleUnauthorized()`（幂等，提示有节流）

### 3.3 吊销责任在后端

各事件的吊销行为见 [`api-contract.md`](./api-contract.md) §1「吊销时机」。跨端唯一需要额外记住的配套：

> ⚠️ 改密会连本机一起吊销（有意踢掉其他设备），前端必须**用新密码静默重登**；
> 少任何一半都会造成「改完密码过一会儿莫名其妙被登出」。

### 3.4 泄露检测（有意为之的严格策略）

已作废的 refreshToken 被再次使用 → 判定为泄露，吊销该用户**全部**会话。

- 代价：客户端若对 `/auth/refresh` 做网络层重试，可能触发整户吊销
- 缓解：前端用 `refreshPromise` 合并并发、`_authRetried` 限制单次重试，正常路径不会重放旧 token
- 改动此策略需两端一起评估，不要只动后端

## 4. 跨仓字段命名（踩过的坑）

**同一个概念，两端字段名必须逐字一致。** 已经踩过一次：

- `joinRoom` 回包后端曾返回 `playback_episode_sort`，而 `playback:state` 广播与前端
  `PlaybackState` 用的是 `episode_sort` → 前端读不到集数，`currentEpisodeSort` 恒为 `null`，
  导致「第几话建房不自动播第几话」。后端已改为对齐（`episode_id` / `episode_sort` / `session_id`）。

规则：

- Socket 回包与广播**必须用同一套字段名**（`toPlaybackState` 是唯一来源）
- 改接口响应字段 = 前端 `src/api/types.ts` 一起改，且 `docs/api-contract.md` 同步
- 不要发明 `playback_` 前缀的平行命名

## 5. 关键领域概念

| 概念 | 含义 | 易混点 |
| --- | --- | --- |
| `season_id` | 放映室**房间业务 key**，随机 16 位 hex，全局 UNIQUE | **不是** `session_id`，也**不是**番剧分季 |
| `session_id` | 一次播放会话（`playback_session.id`） | 切集/换源会变，房间 key 永不变 |
| `group` | 旧聊天室 + 放映室**共用表** | 放映室不是独立表 |
| `anime_id` / `episode_id` / `episode_sort` | 房间的内容绑定 | 切集只改 `playback_episode_*`，**永不改 `season_id`** |
| `bangumi_id` | Bangumi subject id（前端番剧数据源） | 与本地 `anime` 表基本无关（已迁移） |

- 同一 `anime_id` 可以有**多间房**（不同 `season_id`）
- 进度同步是**强同步**：房主控制，观众强制跟随；心跳 8s，广播节流 1s，写库节流 2s

### 5.1 放映室 vs 点播室（别把两者混在一起）

| | 放映室 `/room/:seasonId` | 点播室 `/vod/:seasonId` |
| --- | --- | --- |
| 房间 | 绑定番剧，公开可列（按 `anime_id` 查），空房销毁 | 私人房间（`anime_id = 0`，不列），凭邀请链接进，空房销毁 |
| 播放 | 房主选源，`playback:state` 强同步给观众 | **相同**（房主选源、成员只读跟随） |
| 弹幕 | 按 `anime_id + episode_sort` 拉取，房主/观众都显示 | **不加载弹幕** |
| 聊天 | `ChatGateway.groupMessage` | 复用同一套，房间内的聊天 |
| 房主离开 | 转让给最早加入者 | **解散房间**（广播 `room:destroyed`） |
| 聊天数据 | `group_message` 随房间销毁 | 随房间销毁 |

实现上刻意分成两个 Pinia store（`room` / `vod`）：都是单例，混用会让「放映室的状态」被点播室覆盖。

### 5.2 播放会话字段（前端 `PlaybackSessionView`）

| 字段 | 含义 |
| --- | --- |
| `status` | `fetching`（等 metadata）→ `downloading` → `playable`/`ready`；`failed` 才代表不可恢复 |
| `playUrl` | `failed` 以外都给（下载中也要给，播放器靠重试推进）；前端也可以自己拼 |
| `remuxRequired` | true = mkv/HEVC：**不要用 `stream`**，改用 `GET /api/playback/sessions/:id/hls.m3u8`（静态 VOD playlist，有时长、可 seek） |
| 字幕 | `GET /api/playback/sessions/:id/subtitles` 列**内嵌**字幕轨；`.../subtitle/:track.vtt?token=` 取 WebVTT。外挂字幕文件不下载，PGS 图形字幕不可转 |
| `progress` / `downloadedBytes` / `sizeBytes` | 进度；`downloadedBytes` 才是「真实可读」的上限（qB 预分配） |

⚠️ `status !== 'ready'` 不等于不能播；`playUrl === null` 只在 `failed` 时出现。

## 6. 数据与建表

表结构以 [`schema.sql`](./schema.sql) 为唯一事实来源；dev / 生产的差异见
[`api-contract.md`](./api-contract.md) §6。三条跨端硬约束：

- 改实体后**必须同步 `schema.sql`**，否则生产建库缺表（`refresh_token` 就曾漏过）。
- 生产必须关 `synchronize`。
- `refresh_token` 表必须存在，否则**登录直接失败**。

## 7. 改动联动清单（改一端必须同步另一端/文档）

| 你改了 | 必须同步 |
| --- | --- |
| 任一 TypeORM 实体 | `docs/schema.sql` |
| 接口路径 / 请求响应字段 | 另一端调用处 + `docs/api-contract.md` + 前端 `src/api/types.ts` |
| 鉴权行为（token 时效、吊销时机、字段名） | `docs/api-contract.md` + 前端 `axios-utils.ts` / `login` store |
| 新增环境变量 | 对应 README 的环境变量表 + 本机 `.env.*` |
| Socket 事件 / 回包字段 | `chat.gateway.ts` + 前端 `room`/`vod` store + 本文 §4 |
| 播放会话字段 / 出流参数 | 前端 `api/playback.ts` + `VodPlayer`/`AnimePlayer` + `playback-architecture.md` |
| AI 网关 / SSE / 工具 / 检索 | `docs/AI.md` + `anime-ai` 的 `SseEvent` / `AnimeTools` / `KnowledgeService` |
| 文档拆分或合并 | `docs/README.md` 的文档地图与阅读顺序 |
| 跨仓的概念命名 | 两端一起改，并更新本文 §5 |
| 任务状态 / 踩坑 | `docs/PROJECT_MEMORY.md` 看板与修复记录 |

## 8. 验证约定

后端已接入 Jest 单元测试（10 套 48 用例）与 3 套真实 MySQL E2E 脚本，并纳入 CI 门禁；前端无单元测试框架，UI 改动须真实浏览器验证。

**改动后基础检查：**

```bash
# 前端（client/）
pnpm build && pnpm lint
# 后端（server/）
pnpm exec tsc --noEmit -p tsconfig.build.json && CI=true pnpm test && pnpm run build && pnpm run lint
```

**后端真实启动**（`tsc` 查不出 DI 错误和路由缺失）：

```bash
NODE_ENV=development node dist/main.js   # 确认出现 "Nest application successfully started" 与预期路由
```

**端到端脚本**（`server/` 目录下，需连接本地 MySQL 与已启动后端，测试数据自动清理）：

```bash
pnpm run e2e:auth    # 双 token 鉴权与会话轮换/吊销（24 项断言）
pnpm run e2e:admin   # 管理端权限、封禁、级联删号、配置热改（59 项断言）
pnpm run e2e:core    # 放映大厅、追番闭环、聊天媒体、健康检查（20 项断言）
```

**UI 类改动**需用 headless Chrome 真实渲染验收（如样式滚动、主题切换、交互状态），不能只凭类型检查收工。验证服务请避开 3000/8012 上正在运行的开发进程。

## 9. Git 分支管理与提交规范

> 本节为工作区（`anime-chat` 单仓与 `anime-ai` 独立仓）分支流转与提交的**唯一权威规范**。
> 执行提交与发布检查时配合 [`../skills/ship-code/SKILL.md`](../skills/ship-code/SKILL.md)。

### 9.1 核心开发原则

- **严禁直接在主干开发**：所有新功能、Bug 修复、重构或实验性改动，必须从对应基准分支切出独立分支进行，禁止直接向 `main` / `master` 提交未验证代码（注：本仓推送 `main` 会触发 CI/CD 自动部署）。
- **环境与任务隔离**：多任务并行、不同上线排期或存在互斥逻辑的需求，必须拆分为独立分支隔离，保证各任务互不干扰、主线随时可发布。
- **单步闭环与推送把关**：每完成一个阶段并验收通过后，先在当前开发分支执行校验并本地 `git commit`；**推送远端（`git push`）与合入生产主干前须等待用户确认**。

### 9.2 分支类型与流转规范

| 分支名称 | 派生来源 | 合并目标 | 职责与使用场景 |
| --- | --- | --- | --- |
| **`main` / `master`** | - | - | **生产分支**：仅存放已上线、稳定可发布的代码（本仓主干为 `main`）。严禁直接开发。 |
| **`develop`** | `main` / `master` | `main` / `master` | **主开发分支**：日常阶段性开发集成分支。验证通过后合并至 `main` / `master` 准备发布。 |
| **`feature/*`** | `develop` | `develop` | **功能分支**：并行开发新需求、常规修复或不同排期功能（如 `feature/promo-newyear`）。可多条并存，合并后删除。 |
| **`hotfix/*`** | `main` / `master` | `main` / `master`、`develop`、`test` / `pre` | **紧急修复分支**：修复线上生产紧急 Bug（如 `hotfix/auth-token-leak`）。修复后**必须同步回并**主干与各开发/测试分支，防止下次发布导致修复回退。 |
| **`test` / `pre`** | `develop` | - | **测试 / 预发分支**：用于提测、联调与上线前预演验证（不反向合回开发主线）。 |

流转关系：

```text
feature/*  ──(merge --no-ff)──► develop ──(merge --no-ff)──► main / master（生产）
                                   │                               │
                                   └──► test / pre（提测/预演）     ▼
                                                          hotfix/*（紧急修复）
                                                                   │
                                       同步回并 ◄──────────────────┴──► main / master、develop、test / pre
```

### 9.3 提交与合并约定

- **仓库边界**：`anime-chat` 单仓一次提交（`client/` + `server/` + `docs/` + `skills/` 可合并）；`anime-ai` 独立仓单独提交。
- **提交信息格式**：emoji 前缀 Angular 风格中文，`subject` 不得以大写词开头（commitlint 强制）：
  `🌟feat` `🐛fix` `📝docs` `💎style` `🌠refactor` `🚀perf` `🚨test` `📦build` `👷ci` `🔂revert`
- **详细提交正文**：首行之后空一行，附分模块/分条目的中文正文（写明核心改动、影响范围与联动文档），严禁附带任何 AI/Claude 元数据 trailer。
- **安全与暂存**：显式按路径 `git add <paths>`（勿盲目 `git add .` 误带无关文件）；**`.env*` 永不提交**。
- **标准流转**：切独立分支 → 验证（§8）与 CR → 小步本地 `git commit` → `--no-ff` 合并至目标分支 → 待用户确认后 `git push` → 清理已合并临时分支。

### 9.4 AI 执行检查清单

在协助开发、规划流程或生成 Git 命令前，必须逐项确认：

1. **核对当前分支与工作区**：先检查 `git branch --show-current` 与 `git status`，禁止在 `main` / `master` 上直接开发或提交；若仓库尚未初始化 `develop` 分支，先提示用户确认建分支策略。
2. **识别任务性质与基准分支**：新功能/常规改动从 `develop` 切 `feature/<功能名>`；线上紧急故障从 `main` / `master` 切 `hotfix/<问题描述>`。
3. **处理排期与模块冲突**：同一模块存在不同上线时间或互斥需求（如活动 A 先上线、活动 B 后上线且需下线 A）时，主动拆分独立 `feature/*` 分支管理，避免代码相互覆盖。
4. **提醒 `hotfix` 多分支同步**：涉及线上紧急修复时，主动提示并给出同步合并回 `main` / `master`、`develop` 与 `test` / `pre` 的完整步骤，防止代码回退。
5. **先本地提交、后确认推送**：验收通过后显式暂存并完成本地提交（附详细中文正文），明确向用户汇报后再等待确认推送。
