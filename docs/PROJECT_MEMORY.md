# 动漫放映室 · 项目记忆与任务同步

> 本文件记录项目概览、当前进度、任务看板与关键修复/踩坑记录。
> 文档地图与阅读顺序见 [`README.md`](./README.md)；跨端约定、接口契约、播放架构、AI 系统与部署分别见
> [`COGNITION_SYNC.md`](./COGNITION_SYNC.md)、[`api-contract.md`](./api-contract.md)、
> [`playback-architecture.md`](./playback-architecture.md)、[`AI.md`](./AI.md)、[`DEPLOYMENT.md`](./DEPLOYMENT.md)。
> 仓级代码导览见 [`../client/AGENTS.md`](../client/AGENTS.md)、[`../server/AGENTS.md`](../server/AGENTS.md)、[`../../anime-ai/AGENTS.md`](../../anime-ai/AGENTS.md)。

---

## 1. 项目概览与命令速查

| 端 | 目录 / 仓库 | 技术栈 | 默认端口 |
| --- | --- | --- | --- |
| 前端 | `anime-chat/client/` | Vue 3 + TS + Vite + Pinia + Element Plus + Artplayer / hls.js + Socket.IO | `8012` |
| 后端 | `anime-chat/server/` | NestJS 9 + TypeORM 0.2 + Socket.IO + MySQL + MinIO + qBittorrent | `3000` |
| AI 服务 | `anime-ai/`（独立仓） | Spring Boot 4.0.8 + Java 21 + LangChain4j 1.20.0 + Qdrant | `8013` |

| 动作 | 前端（`client/`） | 后端（`server/`） | AI 服务（`anime-ai/`） |
| --- | --- | --- | --- |
| 启动 | `pnpm dev` | `pnpm start:dev` | `mvn spring-boot:run` |
| 类型检查 | `pnpm type-check` | `pnpm exec tsc --noEmit -p tsconfig.build.json` | `mvn -q -B clean compile` |
| 构建 | `pnpm build`（type-check + build-only） | `pnpm run build` | `mvn -B package -DskipTests` |
| 测试 | 无单测框架（UI 靠浏览器实测） | `CI=true pnpm test`（27 套 133 用例）；`pnpm run e2e:{auth,admin,core}` | `mvn test`（`BangumiClientTest` 联网） |

> 环境变量清单分别见 [`../server/README.md`](../server/README.md)、[`../../anime-ai/README.md`](../../anime-ai/README.md) 与 [`DEPLOYMENT.md`](./DEPLOYMENT.md) §6。
> 提交规范与验证流程见 [`COGNITION_SYNC.md`](./COGNITION_SYNC.md) §8–§9 及 [`../skills/ship-code/SKILL.md`](../skills/ship-code/SKILL.md)（注意 commitlint 禁止 `🔀merge` 且 `subject` 不得以大写词开头）。

---

## 2. 当前进度（截至 2026-12-16）

> 生产已上线：**`https://www.rainmory.xyz`**（含 `anime.rainmory.xyz`，`http://8.130.120.172` 保留 80 排障；2C2G + Nginx + systemd + GitHub Actions CI/CD + MySQL E2E 门禁），运维与反代配置见 [`DEPLOYMENT.md`](./DEPLOYMENT.md) 与 [`../scripts/deploy/README.md`](../scripts/deploy/README.md)。

### 已完成

- **账号与鉴权**：首屏自动游客建号（8 位去混淆短码 `user_id` + `用户_xxxxxx`，支持老 UUID 兼容；`has_password` 派生识别游客、IP 限流）、个人中心改用户名/密码（放宽密码规范、移除注册）、切换账号/退出重分配游客、JWT 双 token + 前端静默刷新（轮换 + 复用检测整户吊销）、头像裁剪上传（MinIO Private 桶）、昵称 1–20 码点（含 emoji）、邀请链接登录后自动回跳。
- **番剧与追番闭环**：首页/搜索/详情走 Bangumi（生产经 `bgmapi.rainmory.xyz` 反代）、首页骨架屏与「最近播放」、数据源订阅（按用户隔离缓存）、追番（想看/在看/看完，放映室看集自动流转 `wish → watching → done` 且不回退）。
- **放映室 & 放映大厅**：`/rooms` 公开大厅与首页「正在放映」、多厅、房主强同步、观众锁进度条/移动端横屏、房主离开转让、空房销毁、弹幕（dandanplay 代理）。
- **点播室（`/vod`）**：私人房间（`anime_id=0` 不进公开列表）、邀请链接、房主选源/成员跟随、房主离开解散、无弹幕；与放映室共用 `ChatPaneBase`。
- **播放与聊天**：流媒体 Range 代理、BT 磁力边下边播（qBittorrent）、mkv/HEVC 走 HLS 分片按需转码、内嵌字幕 ASS→VTT（双语合并、字号四档 `60/80/100/120%`）；聊天支持微信式内嵌图片与语音气泡（本地磁盘 + TTL 清理）。
- **AI 助手**：`/ai` 对话与全局悬浮球 `AiFab`（SSE）、5 个工具（Bangumi + Qdrant `hybrid` RAG + TMDB 分集）、推荐卡片「一起看 / +想看」、用户追番口味标签注入、每日配额、fail-open 话题守卫。
- **管理端与埋点**：统一 `track_event` 事件流（`v-track` + 后端 `ai.chat`）；`/admin` 五大 Tab（数据看板 / 用户管理 / AI 会话审阅 / 埋点明细与 CSV 导出 / 系统状态与配置白名单热改）；`GET /api/health` + `GET /api/admin/system/health` + 巡检脚本 `scripts/ops/health-check.mjs`。
- **工程门禁**：`schema.sql` 共 **17 张表**可空库幂等建表；后端 27 套 133 个 Jest 单元测试 + 3 套真实 MySQL E2E（`e2e:auth` 39 / `e2e:admin` 62 / `e2e:core` 20）全部接入 CI 门禁。

### 待办 / 待触发

- **RAG 复测（#16）**：`AI_CORPUS_META_TAGS_WEIGHT`（默认 2）与 24 条 v2 golden set 已落代码，待连接 Qdrant 重导语料后跑 `eval/run_eval.py` 对比新旧 MRR；台词 RAG / 弹幕库 / M6 Workflow 仅规划（见 [`AI.md`](./AI.md) §6）。
- **管理端按需扩展（#20）**：物化汇总表 `track_daily_stat`、AI 会话 TTL、RBAC 权限拆分按 [`admin-roadmap.md`](./admin-roadmap.md) §3 触发条件推进。

---

## 3. 任务看板

> 状态：⬜ 待办 / 🔄 进行中 / ✅ 完成

| # | 优先级 | 任务 | 状态 | 备注 |
| --- | --- | --- | --- | --- |
| 1 | P0 | 观众拉流鉴权修复（`joinRoom` 维护 `GroupUserMap`） | ✅ 2026-08-16 | 修复前观众拉 host 流 404 |
| 2 | P0 | 用户接口越权修复（`PATCH/DELETE /user/:id` 等校验本人或 root） | ✅ 2026-08-16 | 修复前可改任意人密码/删号 |
| 3 | P1 | 联调验收与旧纯聊天 `/chat` 下线、前端分包优化 | ✅ 2026-08-17 | Element Plus 按需 + player 独立 chunk，index 1.2MB → 525KB |
| 4 | P1 | 放映室心跳节流、离开二次确认、选源抽屉缓存与字段对齐 | ✅ 2026-08-18 | `PlayerPane` 1209 → 375 行；修复 `playback_episode_*` 错位 |
| 5 | P1 | JWT 双 token + 前端静默刷新 + `COGNITION_SYNC` / `api-contract` | ✅ 2026-09-15 | 刷新轮换 + 复用整户吊销；`auth-e2e` 24/24 |
| 6 | P1 | AI 对话 MVP + 通用埋点 `track_event` + 看板 v1/v2 + 话题守卫 | ✅ 2026-09-22 | `anime-ai` + NestJS 网关 + `/ai` + `/admin` 亮暗主题 + fail-open 守卫 |
| 7 | P2 | RAG 知识库 + 系列级知识（TMDB）+ 评测集扩充 | 🔄 2026-11-28 | `hybrid` 100% / MRR 0.8056；`meta_tags` 加权与 24 条 v2 已落代码，待连 Qdrant 重测 |
| 8 | P1 | 播放拆分（点播室 `/vod`）+ BT 边下边播 + HLS 分片 + 内嵌字幕 | ✅ 2026-10-31 | 私人房间 + `-copyts` HLS + ASS→VTT + 字号四档 `60/80/100/120%` |
| 9 | P1 | 线上打磨：昵称 20 码点 / 观众锁进度条 / 复制链接降级 / 缓存按用户隔离 | ✅ 2026-11-05 | 同步修首页骨架屏、暗色表格条纹、搜源中文长标题截断 |
| 10 | P1 | 聊天图片与语音消息（微信式内嵌编辑器 + 语音气泡 + TTL 清理） | ✅ 2026-11-28 | 本地磁盘 `uploads/chat` + `CHAT_MEDIA_TTL_DAYS` |
| 11 | P1 | 管理端全量落地（用户管理 / 会话审阅 / 埋点导出 / 系统配置热改） | ✅ 2026-11-28 | `RootGuard` + 审计 + 级联删号 + `system_config` + `admin-e2e` 59/59 |
| 12 | P1 | AI + 放映室闭环（放映大厅 `/rooms` / AI 卡片一键看与追番 / 进度自动流转） | ✅ 2026-11-28 | 含邀请链接登录后自动回跳、`pnpm build` 修复 |
| 13 | P1 | 工程基建与可靠性（Jest 9 套单测 / CI MySQL E2E 门禁 / 健康与磁盘监控） | ✅ 2026-11-29 | 补齐 `GET /api/user/:id` JWT 守卫；`/api/health` + 巡检脚本 |
| 14 | P1 | 首屏自动游客账号 + 去除注册改为修改用户名密码 + 放宽密码规范 | ✅ 2026-12-01 | `POST /api/auth/guest`（8位短码 ID + `用户_xxxxxx` + 内存 IP 限流）；免改表 `has_password`；切换账号与后台游客标签 |
| 15 | P1 | 个人中心暮夜全景展厅改版（方案 C）+ 本地二次元默认头像（头像 A） | ✅ 2026-12-01 | 暮夜星空影院头图 + 毛玻璃上次续播卡 + 4 列海报展厅 + 双栏资料密码；薄荷水手服看板娘静态默认头像替代外部 URL |

---

## 4. 关键修复与踩坑记录（按时间倒序）

> 保留**根因、解决方案与可复用教训**；已被后续迭代取代的中间过程已合并精简。

### 2026-12-13 · 对齐 Animeko 重构流媒体源解析引擎（模块化拆分 + JSON-API + JSONPath + Schema v2）
- **根因定位**：对比 [open-ani/animeko](https://github.com/open-ani/animeko) 并实测 `css1.json` 全部 25 个流媒体源，发现原实现存在 4 类核心断层：① `MediaSourceService.fetchAndParse` 优先读了旧版 `exportedMediaSourceDataList`（18 条过期源）而非顶层 schemaVersion 2 `mediaSources`（25 条含 `json-api` 与 `json-path-indexed`）；② 完全不支持 `factoryId: 'json-api'`（忽略了 Tier 0 `稀饭动漫 Next` 与 `AniWatch`）；③ 不支持 `subjectFormatId: 'json-path-indexed'` + `linkTemplate` + MacCMS `player_aaaa` `encrypt=1/2` 解码；④ `createFromStream` 调 `resolvePlayUrl` 时传 `undefined` 丢弃 `searchConfig`，且将显式空 `"referer": ""` 错覆写为站点 origin（导致字节/抖音 CDN 403）、`new RegExp("(?i)...")` 抛错回退。
- **模块化拆分（`server/src/playback/sources/`）**：按数据源类型与职责拆分为独立文件——`json-api.engine.ts`（三阶段 REST + JSONPath + 源级 `requestInterval` 节流与 429 单次退避 + 60s 同集播放缓存 + API/视频请求头严格隔离）、`web-selector.engine.ts`（`a`/`indexed`/`json-path-indexed` + `linkTemplate` + `PageEvaluator` 解析优先 + `preferShorterName` 前 3 条目回退 + `encrypt=0/1/2` & `playerconfig.js` 解析）、`rss-source.engine.ts`、`json-path.util.ts`、`source-helpers.ts`、`source-health.tracker.ts`（连续失败熔断降权 + 冷却恢复），`SourceSearchService` 收敛为薄编排层；`PlaybackService` 补齐按 `factoryId + sourceName` 回查服务端订阅配置（防 SSRF）、无后缀 HLS 首字节探测与中文路径 URL 百分号编码保护。
- **前端联动**：`media-catalog-cache.ts` 升级 `media_catalog_entries_v2` 与 `room-source-cache:v3:`，默认按流媒体优先 + `tier` 升序排列站点；`useSourceSearch.ts` 与 `VodPlayer.vue` 透传 `factoryId`/`sourceName`/`apiParams` 与 `tier` 排序。新增 5 套单测（后端共 25 套 121 个通过），真实编译产物直连 `css1.json` 实测 `girigiri愛動漫`、`2k动漫`、`次元方舟`、`叽哔动漫`、`番茄动漫`、`AniWatch` 与 `稀饭动漫 Next` 全链路可解析。

### 2026-12-12 · 聊天室消息右键回复与引用跳转
- **后端持久与防跨房引用**：`group_message` 新增可空列 `reply_to_id`（`varchar(36)` + 索引，生产升级需 `ALTER TABLE group_message ADD COLUMN reply_to_id varchar(36) DEFAULT NULL, ADD KEY IDX_group_message_reply_to (reply_to_id)`）；`ChatGateway.sendGroupMessage` 严格校验被回复消息与当前房间同 `group_id`（防跨房引用泄漏），历史拉取（`chatData` / `joinRoom`）通过 `buildMessageViews` 批量组装 `reply_to` 摘要（避免 N+1，目标缺失时兜底 `deleted: true`）。
- **前端右键回复与定位高亮**：`ChatPaneBase` 统一消息气泡右键菜单（回复 / 复制文字 / 图片收藏为表情），选择回复后在输入框上方展示被引用条（支持文字/图片缩略图/语音预览与 `Esc`/关闭取消，发送文字/图片/语音/表情包时携带 `reply_to_id` 并清空引用态）；气泡内渲染引用卡片，点击可平滑滚动定位到原消息并闪烁高亮。

### 2026-12-12 · 聊天室 GIF 动图、预览按钮修复、管理员权控与 QQ 风格表情包收藏
- **GIF 动图与拖拽发送**：`compressImage` 识别 `image/gif` 时直通保留动画帧（上限 5MB）不再经 Canvas 静态化，`ChatPaneBase` 按 `blob.type` 推导扩展名上传并补齐输入框拖拽发图。
- **修复图片放大预览按钮不可见**：Element Plus `el-image-viewer` 用 `--el-text-color-regular`（暗色主题为 `#fff`）做按钮底色导致白底白字；在 `app.less` 统一覆写为深色毛玻璃底 + 清晰白色图标。
- **聊天室管理员权控（右键头像）**：新增 `RoomModerationService`（随 `destroyRoom` 回收房间级禁言/踢出状态）与 JWT 鉴权接口 `POST /api/chat/rooms/:groupId/moderate`；`root` 拥有全站封禁（复用 `AdminUserService.setBanned` 写审计并全房踢出）与任意房间禁言/踢出/转让房主权，房主拥有本房禁言/踢出/转让房主权；`ChatGateway` 补齐进房与发言的封禁/禁言/防重入拦截；前端消息头像与在线头像右键弹出 `ChatUserContextMenu`，支持禁言倒计时锁输入与被踢出跳转提示。
- **图片压缩收藏为表情包（`user_sticker`）**：新增 `user_sticker` 表与永久目录 `server/uploads/stickers`（按 SHA-256 去重、单用户上限 60 个，删号/清游客由 `AccountCleanupService.purge` 级联清理）；`CHAT_MEDIA_URL_RE` 允许直接发送 `/api/chat/stickers/...` 零二次上传；前端输入框图片按钮替换为 QQ 风格 `StickerPopover`（收藏表情网格 + `+` 本地添加 + 管理删除 + 常用 Emoji），聊天图片气泡支持悬停角标与右键「收藏为表情」（经 `compressSticker` 压缩，静图 ≤360px/120KB WebP、GIF 保留动图 ≤2MB）。

### 2026-12-02 · 2C2G 多人点播卡顿深度优化：HEVC fMP4 零转码直出 + Jellyfin 式连续单进程转码 + 哈希共享 LRU 缓存
- **两轮线上根因定位（`ecs.e-c1m1.large`）**：① 初版逐片冷启 1080p HEVC-10bit 软转在 2C 持续满载 ~8 分钟后退化至 7.5–8.9s/片；② 切画质时旧 `source` 后台预转码滞留 `prefetchQueue`，每 5 片抢占单核槽位 25–31s，触发前端 `10.ts` 30s TTFB 超时；本机实测 2C2G 上 60%~70% CPU 耗在 HEVC-10bit 软解码，`ultrafast` 仅提速 ~15%，而 `-c:v copy -tag:v hvc1` 整集 24 分钟 fMP4 HLS 封装仅需 **2.67 秒**（0 CPU）。
- **零转码直出 + 连续单进程 + 12s 退避**：`MediaTranscodeService` 补齐 `videoProfile / videoLevel / videoPixFmt / audioChannels` 探测与 `remuxToFmp4Hls`；`PlaybackService` 以 Jellyfin 式 `ContinuousJob` 替代 5 片分批与 `prefetchQueue`（单进程一路转至片尾/已缓存边界，切画质或远跳立刻中止无关旧进程，彻底消除 30s 优先级反转；单次 HTTP 最长等待 `12s` 即返回 `503 Retry-After: 2` 且不杀后台进程）；缓存按 `bt-<infoHash>-<fileIndex>` 跨房间共享并增加 TTL（24h）+ LRU（3GB）双保险；2 核下 1080p 软转自动走 `superfast`，720p/480p 维持 `veryfast`。
- **⚠️ ffmpeg 滤镜逗号转义与 `.part` 残留坑**：`-vf scale=-2:min(720,ih)` 未转义 `,` 会被拆成两个滤镜导致 720p/480p 全部 500，且单分片兜底缺 `-y` 与异常清理会残留 `0.ts.part` 持续阻断重试；改为 `scale=-2:trunc(min(${maxH}\,ih)/2)*2:flags=fast_bilinear`、补 `-y` 与异常删 `.part`，并在单测加入真实 ffmpeg 滤镜回归校验。
- **前端端侧探测、自动降级、下载等待与轻量缓冲**：`useHlsQuality` 按编码精确调 `MediaSource.isTypeSupported`（区分 H.264 / HEVC 8-bit / 10-bit），支持端默认推荐 `原画直出（零转码）`，`AnimePlayer` 遇解码失败自动无感降级 `720p` 并记录会话标记；前端缓冲回调至轻量 `36s / 60s`（大缓冲交由服务端整集落盘缓存）；`VodPlayer` / `PlayerPane` 默认等 BT 下载完成再直出起播，并提供「不等待，提前边下边播（转码）」按钮；`usePlaybackSync` 负责本地单调时钟 + `1.08x/0.92x` 倍速无感同步。

### 2026-12-01 · 搜源中文长标题分句降级与抽屉脏缓存修复
- **中文长标题搜源失配与 `shortCore` 降级**：原 `buildSearchKeyword` 把中文标点清洗成空格后又 `replace(/\s+/g, '')` 拼回无标点整串（如 `你好，我是…` → `你好我是…`），导致带 `，` / `、` 的 MacCMS 站点 `LIKE '%...%'` 0 命中。改为按标点/季标记拆分后取最长中文分句；可达站点 0 命中且分句 ≥ 10 字时再以 `extractShortCoreKeyword`（末尾 5–6 字核心词）降级检索并用完整原标题过滤排序，防止混入无关番剧。
- **前端抽屉脏缓存与改词重搜**：升级 `room-source-cache:v2:`，禁止将含 `error` 或 0 结果的搜索结果写入/读取 `sessionStorage` 与内存死缓存；`searchOneSource` 开启 `silentError` 并在行内给出友好错误提示，顶部新增关键词输入框支持「重搜 / 恢复默认」，修复 `openSearchDrawer` 残留「自动选源中…」状态；`vite.config.ts` 将 `localhost` 代理目标规范为 `127.0.0.1` 规避 macOS IPv6 `::1` 代理 500 风险。

### 2026-12-01 · 个人中心暮夜全景展厅改版（方案 C）与本地二次元默认头像
- **视觉与资产**：新增本地静态压缩资产 `client/src/assets/images/default-avatar.jpg`（薄荷水手服看板娘，替代 [avatar.ts](file:///Users/rain/MyProject/AI_Teams/anime-chat/client/src/utils/avatar.ts) / `AppHeader.vue` / `App.vue` 的外部默认图 URL）与 `user-hero-banner.jpg`（暮夜星空放映室头图）。
- **个人中心信息架构（`User.vue`）**：升级为「全景头图 Hero（头像点击裁剪 + 角色/游客标签 + 在看/想看/看完快捷统计 + 毛玻璃近 30 天上次续播浮卡）+ 全宽胶囊工具条 + 四大分区（我的追番 4 列海报展厅含过滤排序 / 最近播放 / 双栏资料与密码 / 数据源订阅）」；保留 `?tab=userinfo` 兼容映射至 `collection`。
- **真实浏览器两轮验收精修**：第 1 轮在 `http://localhost:8012/dev/user` 实测发现空态网格 `min-height: 160px` 占位留白、`el-alert` 与 `plain` 按钮在暗色模式下发亮白、以及窄屏统计胶囊折行与按钮 `margin-left` 缩进问题；精修后经第 2 轮桌面（1440×900）与移动端（390×844）截图确认全部收敛且零控制台/网络错误。

### 2026-12-01 · 首屏自动游客账号 + 去除注册 + 宽松凭证校验
- **免改表短 ID 与游客标记**：`User` 实体将 `@PrimaryGeneratedColumn('uuid')` 改为 `@PrimaryColumn({ length: 36 })`，新游客生成 8 位去混淆短码 `user_id` 与 `用户_xxxxxx` 用户名/昵称（碰撞自动重试），空密码落库并经 `@Expose() get has_password()` / 管理后台显式白名单映射 `has_password`，既兼容老用户 36 位 UUID 与已有账号，又避免生产停掉 `synchronize` 时做线上 DDL 迁移。
- **废弃游客即时清理**：新增 `POST /api/auth/guest/discard`（JWT + 仅限空密码且非 `root` 的双护栏），前端在未设密游客「切换账号」或「退出登录」时先同步级联清理该废弃游客再切入目标账号或重分配新游客，避免管理后台残留大量无效游客。
- **前端初始化与切号联动坑**：① `AppForm.vue` 仅初始化拷贝 `modelValue`，个人中心「修改信息」改用原生 `<el-form>` 并 watch `userInfo.user_id`；② `AppHeader.vue` 与 `App.vue` 监听 `loginPromptSeq` 时取消 `!isLogin.value` 限制，否则已登录游客点击「切换账号」无法弹窗；③ `useUserAnimeStore` / `Ai.vue` / `AiFab.vue` / `Home.vue` 额外监听 `user_id` 变化，避免切换账号或退出重分配游客时残留上一个人的会话/追番缓存。

### 2026-12-01 · 详情页 Bangumi `/v0/episodes` 502 + 热门推荐 304 与空状态修复
- **详情页 502/CORS**：Bangumi 上游 `/v0/episodes` 持续返回 Cloudflare `502 Bad Gateway` 且错误响应不带 `Access-Control-Allow-Origin` 头，本地开发跨域直连 `api.bgm.tv` 时触发 CORS 拦截与双次重试报错；且 `detailDataAction` 使用 `Promise.all` 未隔离剧集失败。后端 `BangumiModule` 新增 `GET /api/bangumi/subjects/:id`（15m 缓存）与 `GET /api/bangumi/subjects/:id/episodes`（30m 缓存，依次兜底 `/subject/:id/ep` → `/p1/subjects/:id/episodes` → `/v0/episodes`，并同步覆盖每日放送话数补全）；前端优先走同源后端接口并保留静态回退，`detailDataAction` 改用 `Promise.allSettled`，`Detail.vue` 增加失败重试兜底卡。
- **⚠️ 踩坑**：旧版 `/subject/:id/ep` 对不存在条目会返回 **HTTP 200 + `{"code":404,"error":"Not Found"}`**，必须用 `isLegacyBangumiError` 拦截并转为 404，避免误当作空剧集列表缓存。
- **热门推荐 304 与空状态占位符**：Express 默认弱 `ETag` 使切回首页重复请求 `/api/bangumi/hot` 返回 `304 Not Modified`，且 `HomeList.vue` 无数据时直接留白。后端 `main.ts` 禁用 `etag`、`BangumiController` 统一返回 `Cache-Control: no-store`、冷启动空热榜改抛 502；前端 `getHotAnime` 空数组时触发兜底，`HomeList.vue` 新增看板娘插画空状态占位符与「重新加载」入口。

### 2026-11-29 · 工程基建与可靠性（单测 / CI MySQL E2E / 健康监控）
- **健康与磁盘监控**：新增 `HealthModule`（公开 `GET /api/health` 查进程+MySQL，异常 503；root `GET /api/admin/system/health` 查内存/磁盘 ≥85% 告警/三类媒体目录/AI & qB/在线数）、巡检脚本 `scripts/ops/health-check.mjs` 与 `/admin` 状态面板；`remote-deploy.sh` 判活切换为 `GET /api/health` 严格 200。
- **修复 `GET /api/user/:id` 漏挂 JWT 守卫**：补齐 `@UseGuards(AuthGuard('jwt'))`，`e2e:auth` 恢复 24/24。
- **单测与 CI 门禁**：后端补齐 9 套 40 个离线 Jest 单测；`.github/workflows/ci-cd.yml` 接入前端 `lint`、后端单测与真实 `mysql:8.0` 三套 E2E（`auth` 24 / `admin` 59 / `core` 20），任一失败阻断生产发布。

### 2026-12-16 · 自动选源跨站并发轻探针、429 冷却与假片拦截
- **根因**：线上日志显示自动选源刚搜完即对 `稀饭动漫 Next` 同集 3 线路连轰 6 次打爆 429，随后落到 `2k动漫`（`encrypt: 3` 整页兜底误抓 665 KB / 6 秒假 MP4），触发 `onPlay` 误关 `autoMode` 导致未切到可用源。
- **方案与量化效果**：新增 `POST /api/playback/probe` 轻量探针（不建会话不广播、读头即毁流、60s 解析短缓存）+ `JsonApiSourceEngine` 20s 429 冷却 + `WebSelectorSourceEngine` 假片拦截 + 前端 3 站并发赛马（同站串行、上次可用源优先、800ms 高优宽限、`<60s` 不停换源）。实测 3 站并发 **2.46s** 命中正片、探针后建会话 **11ms**、429 冲击减少 **83.3%**、假片与无效会话广播降至 **0**，详表见 [`playback-optimization-2026-12.md`](./playback-optimization-2026-12.md) §6。

### 2026-11-28 · AI + 放映室闭环 & 管理端收口 & `pnpm build` 修复
- **放映大厅与追番闭环**：`group` 新增 `cover` 列（**生产升级需 `ALTER TABLE \`group\` ADD COLUMN \`cover\` varchar(512) DEFAULT NULL;`**）；新增公开 `GET /api/rooms/public`（仅暴露 `anime_id > 0 && is_public = 1`）、`/rooms` 大厅与首页「正在放映」；AI 卡片支持「一起看」与「+想看」；`UserAnimeService.update` 按 `watched_episode` 自动流转 `wish → watching → done` 且不回退。
- **邀请回跳与系统配置热改**：`login` store 新增 `pendingRedirect`（限站内相对路径防开放重定向）；新增 `system_config` 表与 `/api/admin/config` 白名单热改（写库+审计同事务，提交后刷内存）。
- **媒体清理与构建修复**：`ChatMediaService` 增加每 6 小时 TTL 清理（默认 7 天）；`client/package.json` 的 `build` 改用 `pnpm run type-check && pnpm run build-only`，彻底解决 pnpm 10 下 `run-p` + `commitizen` 报错。
- **RAG 增量改进（`anime-ai`）**：新增 `AI_CORPUS_META_TAGS_WEIGHT`（1–3 默认 2，仅加权检索文本不污染 payload）并扩充 golden set 至 24 条 v2（待连 Qdrant 重导复测）。

### 2026-11-16 · 放映室同步磁力 HLS & 搜源中文长标题截断
- **放映室磁力时长与进度**：`PlayerPane` 原本只信 `playbackState.stream_url` 缺失时回退 fMP4，补齐与 `VodPlayer` 一致的 2.5s 会话轮询、`remuxRequired → HLS`、进度条与 `auto-retry`。
- **中文长标题搜源截成前缀**：`buildSearchKeyword` 先把中文标点换空格再走 `searchUseOnlyFirstWord`，把《你好，我是…》截成「你好」返回无关番剧。改为仅在原始标题自带空白且首词非 1–5 纯中文时截断，并补充 `isSubjectNameMatch` 公共子串过滤兜底。

### 2026-11-06 · 聊天图片与语音消息（及样式坑）
- **实现**：新增 `POST /api/chat/media`（JWT，≤10MB，落盘 `server/uploads/chat`）与公开 `GET /api/chat/media/:filename`；`groupMessage` 校验类型白名单（`text|image|audio`）与媒体路径正则。前端 `ChatPaneBase` 使用 `contenteditable` 微信式内嵌图片（canvas 压至 ≤1280px/400KB）+ 微信式语音气泡（MediaRecorder 最长 60s，支持取消与播放声波），工具按钮内嵌输入框左下角。
- **⚠️ 踩坑**：动态 `createElement` 插入编辑器的图片节点不带 Vue scoped `data-v`，规则必须写 `.chat-pane :deep(...)`，否则按原图撑爆输入框。

### 2026-11-05 · 缓存按用户隔离、暗色表格条纹、详情返回与点播室离开守卫
- **站点与搜源缓存串账号**：`media_catalog_entries` 与 `room-source-cache` 原先均无用户维度，且忽略 `listCatalog` 的 `errors` 导致部分拉取失败结果被固化 12h。修复为 key 带 `user_id`、`errors` 非空不写缓存、命中搜源缓存先校验站点集合一致。
- **暗色表格斑马纹白底白字**：Element Plus stripe 读 `--el-fill-color-lighter`（未被覆盖仍为 `#fafafa`）。补齐暗/亮两套 `--el-fill-color*` 变量并提升到 `.admin-table`。
- **导航拦截坑**：移动端导航原用 `<router-link>`，默认跳转早于 `@click` 导致 `preventDefault()` 失效；改为 `<a :href>` 统一走 `useLeaveRoomGuard`（点播室房主离开强调「立即解散」）。另首页新增分块骨架屏。

### 2026-11-04 · 复制链接非安全上下文与双斜杠修复
- **根因**：非 HTTPS/localhost 下 `navigator.clipboard` 为 `undefined` 直接同步抛 `TypeError`；且 `base=/` 字符串拼接产生 `//room/xxx`。
- **修复**：新增 `client/src/utils/share.ts`（`router.resolve` + `new URL` 归一路径；Clipboard 不可用或被拒时自动降级 `textarea + execCommand('copy')`）。

### 2026-11-03 · 昵称放开、观众锁进度条、移动端横屏
- **昵称**：放开为 1–20 码点 + 禁控制字符 + 去首尾空白（前后端统一 `nickname.ts`），无需改表。
- **观众锁进度条坑**：给外层容器加 `pointer-events: none` 会连带冻住全屏按钮，且 Artplayer 网页全屏会把节点搬到 `document.body`（`FULLSCREEN_WEB_IN_BODY`）导致祖先规则失效。改为直接给 `.art-progress` 设行内 `pointer-events: none` 并关 `hotkey` / `gesture`。移动端开启 `autoOrientation`（但仅当视频已有宽高时触发）。

### 2026-10-30 ~ 10-31 · 点播室拆分、磁力边下边播、HLS 分片与内嵌字幕
- **三个边下边播根因**：① `create()` 同步等 metadata 超时误判 400 → 改为立即落库 `fetching` 后台补选；② 多文件种子 `content_path` 是**目录**而非文件，写入 `local_path` 导致 `statSync` 仅 160B 永远缓冲不足 → 严格校验普通文件；③ 按 `min(fileSize, qB downloaded)` 裁剪 Range，不足返回 503 由前端重试。
- **⚠️ HLS `-copyts` 必开**：fMP4 无 moov 索引导致时长停在 ~20s 不可 seek，改静态 VOD `hls.m3u8` + 按需 6s `.ts` 分片转码；每片必须保留原始时间戳（`-copyts`），否则第二片时间戳归零导致 hls.js 无报错卡死在 6.0s。
- **点播室同房拉流坑**：房主只广播 `session_id`（不泄 token），建会话必须传 `groupId` 否则观众 `findUserMap` 鉴权 404；房主离开 `anime_id=0` 房间直接销毁。
- **内嵌字幕**：ASS→VTT 合并同刻双语 cue；前端同一时刻仅挂一个 `<track>` 防多轨叠字；动态 `<style>` 控 `::cue` 字号四档（`60/80/100/120%`）。

### 2026-10-14 ~ 10-23 · RAG M2/M3 评估、反直觉负结果与 `anime-ai` 工程坑
- **检索评估结论**：`hybrid`（3× 召回 + 标签字面加分 ≤0.08）将 12 条基线从 91.7%/0.6285 提升至 **100%/0.8056**；**两个负结果**值得保留——纯 RRF（降到 75%）和语料 `meta_tags` 去重（MRR 掉到 0.6974）均被数据否掉，详见 [`AI.md`](./AI.md) §3.6。
- **⚠️ `mvn` 必须带 `clean`**：JDK 25 + source 21 下误配 `--enable-preview` 时，因 `target/` 有旧 class，不带 `clean` 的 `mvn package/test` 会假绿。
- **⚠️ Spring Boot 4 静默失效配置**：`server.error.*` 已迁至 `spring.web.error.*`，旧名写了静默不生效。
- **⚠️ MySQL Connector/J 9.x 字符集**：`AI_CORPUS_JDBC_URL` 的 `characterEncoding` 必须写 Java 名 `UTF-8`（写 `utf8mb4` 直接抛 `UnsupportedEncodingException`）；且语料源返回 0 条必须报 400，避免伪装成 `upserted=0` 幂等跳过。
- **内部令牌拦截器**：将分散的令牌校验收口为 `InternalTokenInterceptor` 统一拦截 `/internal/**`。

### 2026-09-22 ~ 09-23 · 管理端落地、看板 v2、统计与前端隐蔽坑
- **管理端架构教训**：① 抽 `RootGuard` 替代两份 `assertRoot`（均需挂在 `AuthGuard('jwt')` 后）；② 删掉 `UserService.delete` 裸删方法，避免与 `AccountCleanupService.purge` 漂移产生 8 表孤儿；③ 防自锁只在 `target.disabled_at == null`（真减少可用 root）时拦截；④ 共享库测试断言必须按运行前后增量归因，不能断言全局零孤儿。
- **⚠️ 统计 SQL 三连坑**：① 零行时 `SUM` 返回 `NULL` 必须包 `COALESCE(...,0)`；② mysql 驱动 `bigNumberStrings` 使 `COUNT/SUM` 恒为字符串，SQL 外层 `CAST` 无效，须应用层 `toNumbers()` 收敛，且 `DATE()` 转 JSON 会因 UTC 偏移差一天，须用 `DATE_FORMAT`；③ `ai.chat` 的 `props.toolNames` 为 JSON 数组，读侧剥离语法保留写侧数组以便 `JSON_CONTAINS`。
- **⚠️ 前端四连坑**：① `@click="onSearch"` 会把事件对象当作首个参数，导致 `onSearch(fromSortChange=false)` 恒真并静默跳过 `search.submit` 埋点 → 拆成独立入口函数；② `v-track` 须在**捕获阶段**监听，否则点击触发微任务重渲染卸载节点后冒泡监听丢失；③ ECharts 跟随主题需 `MutationObserver` 监听 `[data-theme]` 读 CSS 变量；④ 视图组件漏 `@import '~styles/page'` 会导致页面被父级 `overflow:hidden` 裁掉且滚不动（路由过渡动画包裹 renderless `el-config-provider` 也会导致切页白屏，已移除动画）。

### 2026-09-21 · AI 记忆窗口槽位坑与 SSE 透传
- **⚠️ 记忆窗口槽位不足**：窗口曾写成 `history.size() + 2`，单轮请求调用工具后 `toolResult` 把本轮 `user` 挤出上下文，导致模型答非所问。改为 `history.size() + 1 + 2 * MAX_TOOL_ROUNDS` 并与 `maxToolCallingRoundTrips` 成对维护（此坑仅在真实 API key 下暴露）。
- **SSE 原样透传**：网关不再重新拼装 `event:` 行，避免同一协议出现两种线格式；前端工具卡片默认折成 6 张 + 展开，不砍模型候选数。

### 2026-08-16 ~ 09-15 · 放映室与双 Token 基础闭环
- **双 token 收口**：登出补调 `POST /auth/logout` 吊销、清理 store 内存 ref、accessToken 加 `jti` 避免同秒重复、刷新统一走 `refreshAction()` 合并并发。
- **放映室字段与缓存**：`joinRoom` 回包对齐 `episode_sort`/`episode_id`/`session_id`；内存与 `sessionStorage` 持久缓存命中分支行为须一致（均需喂给自动选源队列）；`multer` 须显式声明进 `server/package.json`（pnpm 严格布局下传递依赖运行时不可见）。

---

## 5. 备注

- **文档随代码同仓**：`client/` + `server/` + `docs/` + `skills/` 同在 `anime-chat` 仓，杜绝跨仓文档漂移。
- **被实测推翻的早期假设**：Bangumi `POST /v0/search/subjects` 的 `keyword` 仅为标题字面匹配，无法按题材发现，因此推荐主力走 `browse_anime`，模糊语义召回走 Qdrant RAG（见 [`AI.md`](./AI.md) §2.3）。
- **Git Ship 与验证流程**：统一遵循 [`COGNITION_SYNC.md`](./COGNITION_SYNC.md) §8–§9 及 [`../skills/ship-code/SKILL.md`](../skills/ship-code/SKILL.md)。
