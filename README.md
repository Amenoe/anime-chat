<div align="center">

**动漫放映室（anime-chat）** — 番剧浏览、多人同步一起看、私人点播室、AI 找番与零转码原画直出

[![Release](https://img.shields.io/badge/release-v2.0.0-68C6BD)](https://github.com/Amenoe/anime-chat/releases/tag/v2.0.0)
[![Vue](https://img.shields.io/badge/Vue-3.5-4FC08D?logo=vuedotjs)](https://vuejs.org/)
[![NestJS](https://img.shields.io/badge/NestJS-9-E0234E?logo=nestjs)](https://nestjs.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript)](https://www.typescriptlang.org/)
[![MySQL](https://img.shields.io/badge/MySQL-8-4479A1?logo=mysql)](https://www.mysql.com/)
[![Socket.IO](https://img.shields.io/badge/Socket.IO-4-010101?logo=socket.io)](https://socket.io/)
[![qBittorrent](https://img.shields.io/badge/qBittorrent-5-2F67B2?logo=qbittorrent)](https://www.qbittorrent.org/)
[![FFmpeg](https://img.shields.io/badge/FFmpeg-4%2B-007808?logo=ffmpeg)](https://ffmpeg.org/)
[![CI/CD](https://github.com/Amenoe/anime-chat/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/Amenoe/anime-chat/actions/workflows/ci-cd.yml)

</div>

---

## 项目介绍

「动漫放映室」是一个面向小圈子的**一起看番**平台：进站即用（免注册自动分配游客账号，随时可设密绑定）、番剧数据经同源后端聚合自 Bangumi，内置追番管理、自定义数据源订阅、RAG AI 找番助手与管理后台，以及两种观影房间：

- **放映室（`/room/:seasonId`）**：按番剧公开列房与大厅浏览（`/rooms`），房主选源、全员平滑同步、弹幕（dandanplay）与图文/语音聊天；
- **点播室（`/vod/:seasonId`）**：私人房间，凭邀请链接进入、房主选源、成员只读跟随、房主离开即解散、无弹幕。

播放侧支持流媒体直链代理与 BT 磁力下载播放（qBittorrent）。在 **v2.0.0** 中，mkv / HEVC 播放链路全面重构为 **「fMP4 零转码原画直出优先 + Jellyfin 式连续单进程 H.264 降级 + 按文件哈希共享 LRU 磁盘缓存」**：支持 HEVC/H.264 的浏览器仅需约 3 秒整集封装即可全程 **0 CPU** 秒跳播放，不支持的端自动无感降级为连续单进程转码，2C2G 小服务器亦可稳定承载多人同步观影。

## v2.0.0 核心亮点

- **零转码原画直出（Direct Remux）**：后端 `ffprobe` 精确探测 `profile / level / pix_fmt / audioChannels`，前端按 `MediaSource.isTypeSupported` 识别 H.264 / HEVC 8-bit / 10-bit；支持端默认走 `-c:v copy -tag:v hvc1` fMP4 HLS 直出（2C2G 实测整集 24 分钟仅 2.7~3.9s，播时 ~0 CPU），解码异常时自动无感降级 720p。
- **连续单进程转码 + 12s 有界退避 + 哈希 LRU 缓存**：H.264 降级路径由单进程连续写盘替代逐片冷启，切清晰度或大幅拖动立刻抢占旧进程，单次 HTTP 最多等待 12s 即返回 `503 + Retry-After`（不中断后台转码），消除 30s 超时卡死；缓存按 `bt-<infoHash>-<fileIndex>` 跨房间共享，并配 24h TTL + 3GB LRU 自动淘汰。
- **手动清晰度切换与平滑同步**：提供 `原画直出（零转码） / 原画转码 / 高清 720p / 流畅 480p` 四档自由切换且自动保留进度；观众端采用本地单调时钟 + `1.08x / 0.92x` 倍速无感追平，告别跨端时钟偏差引发的高频硬 seek。
- **免注册即用 & 个人中心改版**：首屏自动分配短 ID 游客账号（支持随时设密绑定、切号与退出自动级联清理废弃游客）；个人中心焕新为「暮夜全景展厅」（全景星空头图、头像裁剪、上次续播浮卡、追番海报展厅与数据源订阅）。

## 效果展示

### 首页与番剧库

![首页：热门推荐与每日放送](docs/images/screenshots/home.jpg)

![番剧详情：评分、标签、演职表与剧集](docs/images/screenshots/detail.jpg)

### 放映室（一起看）

![放映室：左播放右聊天，房主身份、追番、弹幕与图文语音消息](docs/images/screenshots/room.jpg)

### 点播室（私人房间 & 零转码原画直出）

![点播室入口：创建房间或用邀请链接加入](docs/images/screenshots/vod-entry.jpg)

![点播室：原画直出 1080p（零转码）播放、四档清晰度与双语内嵌字幕](docs/images/screenshots/vod-room.jpg)

### 个人中心（暮夜全景展厅）

![个人中心：全景头图、游客状态与上次续播浮卡、追番展厅与数据源](docs/images/screenshots/user.jpg)

### AI 助手与管理后台

![AI 助手：自然语言找番与推荐卡片（支持一键一起看 / +想看）](docs/images/screenshots/ai.jpg)

![管理后台：访问量 / Tokens 消耗 / AI 使用率、用户管理与系统监控（仅 root）](docs/images/screenshots/admin.jpg)

## 技术栈

| 层 | 核心技术 | 说明 |
| --- | --- | --- |
| 前端（`client/`） | Vue 3.5 + TS 5.8 + Vite 5.4 + Pinia + Vue Router 4 + Element Plus + Artplayer / hls.js + Socket.IO + Less | 全路由懒加载、按需引入、亮暗主题、移动端横屏 |
| 后端（`server/`） | NestJS 9 + TypeORM 0.2 + MySQL 8 + Socket.IO 4 + JWT 双 token + MinIO + qBittorrent + FFmpeg | 全局 `/api` 前缀、15 套 83 个 Jest 单测 + 3 套真实 MySQL E2E（103 项断言）门禁 |
| AI 服务（`anime-ai` 独立仓） | Spring Boot 4 + Java 21 + LangChain4j + Qdrant（BGE-M3）+ TMDB | 独立仓库，经 HTTP + SSE 解耦 |
| 外部数据 | Bangumi（同源后端聚合缓存 + 三源兜底剧集，生产经 Cloudflare Worker 反代）、dandanplay（服务端签名弹幕） | 规避直连 502 / CORS |

**核心选型取舍**：
- **BT 用 qBittorrent 而非浏览器 WebTorrent**：番剧磁力多依赖 UDP tracker/DHT，浏览器 WebRTC 覆盖差；服务端统一管理下载与缓存。
- **零转码 fMP4 HLS 优先 + 连续单进程 H.264 降级**：2C2G 上 60%~70% 转码 CPU 耗在 HEVC-10bit 软解码，支持端走 `-c:v copy -tag:v hvc1` fMP4 直出直接消灭算力瓶颈；不支持端走 Jellyfin 式连续单进程转码并按文件哈希复用整集缓存（详见 [`docs/playback-optimization-2026-12.md`](docs/playback-optimization-2026-12.md)）。

## 功能特性

- **番剧库与追番闭环**：首页热门 / 每日放送 / 正在放映 / 最近播放（含分块骨架屏与看板娘空态）、搜索筛选、番剧详情；追番状态（想看 / 在看 / 看完）在放映室看集自动流转；Animeko 格式数据源订阅（按用户隔离缓存、支持中文长标题分句降级与关键词重搜）。
- **放映大厅 & 放映室**：`/rooms` 公开放映大厅；房主强同步（播放/暂停/seek/切集）、观众锁进度条 + 倍速平滑追平、移动端横屏、弹幕（dandanplay）、微信式内嵌图片与语音消息；房主离开转让、空房销毁。
- **点播室（`/vod`）**：私人房间（不进公开列表）、邀请链接一键复制与登录后自动回跳、磁力/直链/关键词搜源、房主离开即解散。
- **零转码直出 / 连续转码 / 内嵌字幕**：默认下载完成秒进原画直出（慢种可手动点「提前边下边播」）、四档清晰度手动切换、fMP4 直出异常自动降级、按文件哈希共享 + 3GB LRU 缓存、内嵌 ASS/SRT→VTT（双语合并、字号四档 `60/80/100/120%`）。
- **免注册游客 & 个人中心**：首屏自动游客账号、随时设密绑定、切号/退出自动级联清理废弃游客；个人中心「暮夜全景展厅」聚合追番海报、最近播放、资料密码与数据源。
- **AI 助手**：`/ai` 与全局悬浮球 `AiFab`（SSE 流式对话、5 个工具、RAG 语义检索、追番口味标签注入、推荐卡片「一起看 / +想看」、fail-open 话题守卫）。
- **管理后台（仅 `root`）**：数据看板、用户管理（封禁/改角色/重置密码/级联删号 + 审计）、AI 会话审阅、埋点明细与 CSV 导出、系统健康/磁盘监控与配置白名单热改。

## 快速开始

### 环境要求

Node.js ≥ 18（CI/生产 24）· pnpm ≥ 9 · MySQL 8（库名 `anime_chat`）· MinIO（头像，可选）· qBittorrent 5（BT 播放，Docker）· FFmpeg ≥ 4.4（fMP4 直出封装、H.264 转码与内嵌字幕）。

### 本地启动

```bash
git clone https://github.com/Amenoe/anime-chat.git
cd anime-chat

pnpm --dir client install
pnpm --dir server install

# 终端 1：后端（localhost:3000）
pnpm --dir server start:dev

# 终端 2：前端（localhost:8012，/api 代理到 3000）
pnpm --dir client dev
```

浏览器打开 <http://localhost:8012/dev/> 即可直接以游客身份体验；在「个人中心 → 设置用户名与密码」绑定凭证后，可在库内执行 `UPDATE user SET role='root' WHERE username='...';` 启用管理后台。

- **BT 播放（qBittorrent）**：在 `server/` 下执行 `docker compose -f docker-compose.playback.yml up -d` 并配置 `QB_*`，完整步骤见 [`docs/playback-architecture.md`](docs/playback-architecture.md)。
- **FFmpeg**：macOS `brew install ffmpeg` / Linux `apt install ffmpeg`（不需要转码时可设 `PLAYBACK_TRANSCODE=false`）。
- **环境变量清单**：后端见 [`server/README.md`](server/README.md)，前端见 `client/.env.development`。

## 项目结构

```
anime-chat/
├── client/                  # 前端（Vue 3 + Vite）
│   ├── src/api/             # Bangumi 与业务后端接口封装
│   ├── src/components/      # 播放器、放映室、点播室、聊天面板、AiFab
│   ├── src/composables/     # 清晰度探测/降级、平滑同步、搜源、弹幕偏好等
│   ├── src/stores/          # login / home / room / vod / userAnime / ai / route
│   └── src/views/           # 首页、搜索、详情、放映大厅、放映室、点播室、个人中心、AI、后台
├── server/                  # 后端（NestJS）
│   ├── src/                 # auth|user|user-anime|account|admin|room|chat|playback|media-source|storage|ai|track|danmaku|bangumi|health
│   ├── scripts/             # auth-e2e / admin-e2e / core-e2e 集成验收脚本
│   └── docker-compose.playback.yml
├── docs/                    # 工程文档唯一入口（见 docs/README.md）
│   └── images/screenshots/  # README 效果展示截图（1280×800）
├── scripts/                 # 部署脚本、生产 Nginx/Worker 配置与运维巡检脚本
└── skills/                  # AI 协作工作流技能库
```

## 文档

- **全部工程文档索引（含 AI 阅读顺序）**：[`docs/README.md`](docs/README.md)
- **播放架构与 2C2G 优化复盘**：[`docs/playback-architecture.md`](docs/playback-architecture.md) · [`docs/playback-optimization-2026-12.md`](docs/playback-optimization-2026-12.md)
- **生产部署、CI/CD 与运维排错**：[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)（线上 Nginx / Cloudflare Worker 配置见 [`scripts/deploy/README.md`](scripts/deploy/README.md)）
- **AI 工作流技能库**：[`skills/README.md`](skills/README.md)

## 致谢

[Bangumi](https://bgm.tv/) · [dandanplay](https://doc.dandanplay.com/open/) · [Artplayer](https://artplayer.org/) · [hls.js](https://github.com/video-dev/hls.js) · [qBittorrent](https://www.qbittorrent.org/) · [FFmpeg](https://ffmpeg.org/)
