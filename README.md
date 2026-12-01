<div align="center">

**动漫放映室（anime-chat）** — 番剧浏览、一起看、私人点播室与磁力边下边播

[![Vue](https://img.shields.io/badge/Vue-3.5-4FC08D?logo=vuedotjs)](https://vuejs.org/)
[![NestJS](https://img.shields.io/badge/NestJS-9-E0234E?logo=nestjs)](https://nestjs.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript)](https://www.typescriptlang.org/)
[![MySQL](https://img.shields.io/badge/MySQL-8-4479A1?logo=mysql)](https://www.mysql.com/)
[![Socket.IO](https://img.shields.io/badge/Socket.IO-4-010101?logo=socket.io)](https://socket.io/)
[![qBittorrent](https://img.shields.io/badge/qBittorrent-5-2F67B2?logo=qbittorrent)](https://www.qbittorrent.org/)
[![ffmpeg](https://img.shields.io/badge/ffmpeg-8-007808?logo=ffmpeg)](https://ffmpeg.org/)
[![CI/CD](https://github.com/Amenoe/anime-chat/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/Amenoe/anime-chat/actions/workflows/ci-cd.yml)

</div>

---

## 项目介绍

「动漫放映室」是一个面向小圈子的**一起看番**平台：番剧数据来自 Bangumi，支持追番、数据源订阅、AI 助手找番与管理后台，以及两种观影房间：
- **放映室（`/room/:seasonId`）**：按番剧公开列房与大厅浏览（`/rooms`），房主选源、全员强同步、带弹幕与图文/语音聊天；
- **点播室（`/vod/:seasonId`）**：私人房间，凭邀请链接进入、房主选源、成员只读跟随、房主离开即解散、无弹幕。

播放侧支持流媒体直链代理、BT 磁力**边下边播**（qBittorrent），以及 mkv / HEVC 经 ffmpeg 按需转成 **HLS 分片**（有真实时长、可拖进度）与内嵌字幕 WebVTT 转换。

## 效果展示

### 首页与番剧库

![首页：热门推荐与每日放送](docs/images/screenshots/home.jpg)

![番剧详情：评分、简介与剧集（点击进入放映室）](docs/images/screenshots/detail.jpg)

### 放映室（一起看）

![放映室：左播放右聊天，房主身份，字幕与弹幕入口](docs/images/screenshots/room.jpg)

### 点播室（私人房间）

![点播室入口：创建房间或用邀请链接加入](docs/images/screenshots/vod-entry.jpg)

![点播室：磁力边下边播，内嵌字幕可切换、可调字号](docs/images/screenshots/vod-room.jpg)

### AI 助手与管理后台

![AI 助手：自然语言找番与推荐](docs/images/screenshots/ai.jpg)

![管理后台：访问量 / Tokens 消耗 / AI 使用率与埋点明细（仅 root）](docs/images/screenshots/admin.jpg)

## 技术栈

| 层 | 核心技术 | 说明 |
| --- | --- | --- |
| 前端（`client/`） | Vue 3.5 + TS 5.8 + Vite 5.4 + Pinia + Vue Router 4 + Element Plus + Artplayer / hls.js + Socket.IO + Less | 全路由懒加载、按需引入、亮暗主题 |
| 后端（`server/`） | NestJS 9 + TypeORM 0.2 + MySQL 8 + Socket.IO 4 + JWT 双 token + MinIO + qBittorrent + FFmpeg | 全局 `/api` 前缀、Jest 单测 + MySQL E2E 门禁 |
| AI 服务（`anime-ai` 独立仓） | Spring Boot 4 + Java 21 + LangChain4j + Qdrant（BGE-M3）+ TMDB | 独立仓库，经 HTTP + SSE 解耦 |
| 外部数据 | Bangumi（开发直连，生产经 Cloudflare Worker 反代）、dandanplay（服务端签名弹幕） | — |

**核心选型取舍**：
- **BT 用 qBittorrent 而非浏览器 WebTorrent**：番剧磁力多依赖 UDP tracker/DHT，浏览器 WebRTC 覆盖差；服务端只按已下载字节裁剪出流。
- **mkv/HEVC 用 HLS 分片而非单条 fMP4**：fMP4 无索引导致拿不到总时长与无法 seek；静态 `hls.m3u8` + 按需转码分片兼顾时长、拖动与缓存。

## 功能特性

- **番剧库与追番闭环**：首页热门 / 每日放送 / 正在放映 / 最近播放、搜索筛选、番剧详情；追番状态（想看 / 在看 / 看完）在放映室看集自动流转；Animeko 格式数据源订阅（按用户隔离缓存）。
- **放映大厅 & 放映室**：`/rooms` 公开放映大厅；房主强同步（播放/暂停/seek/切集）、观众锁进度条、移动端横屏、弹幕（dandanplay）、微信式内嵌图片与语音消息；房主离开转让、空房销毁。
- **点播室（`/vod`）**：私人房间（不进公开列表）、邀请链接一键复制与登录后自动回跳、磁力/直链/关键词搜源、房主离开即解散。
- **边下边播 / HLS / 内嵌字幕**：会话异步补齐 metadata、qB 顺序下载、503 缓冲自动重试、mkv/HEVC `-copyts` HLS 分片、内嵌 ASS/SRT→VTT（双语合并、字号四档 `60/80/100/120%`）。
- **AI 助手**：`/ai` 与全局悬浮球 `AiFab`（SSE 流式对话、5 个工具、RAG 语义检索、追番口味标签注入、推荐卡片「一起看 / +想看」、fail-open 话题守卫）。
- **管理后台（仅 `root`）**：数据看板、用户管理（封禁/改角色/重置密码/级联删号 + 审计）、AI 会话审阅、埋点明细与 CSV 导出、系统状态监控与配置白名单热改。

## 快速开始

### 环境要求

Node.js ≥ 18（CI/生产 24）· pnpm ≥ 9 · MySQL 8（库名 `anime_chat`）· MinIO（头像，可选）· qBittorrent 5（BT 播放，Docker）· FFmpeg（mkv/HEVC 与内嵌字幕）。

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

浏览器打开 <http://localhost:8012/dev/>；注册后可在库内执行 `UPDATE user SET role='root' WHERE username='...';` 启用管理后台。

- **BT 播放（qBittorrent）**：在 `server/` 下执行 `docker compose -f docker-compose.playback.yml up -d` 并配置 `QB_*`，完整步骤见 [`docs/playback-architecture.md`](docs/playback-architecture.md)。
- **FFmpeg**：macOS `brew install ffmpeg` / Linux `apt install ffmpeg`（不需要转码时可设 `PLAYBACK_TRANSCODE=false`）。
- **环境变量清单**：后端见 [`server/README.md`](server/README.md)，前端见 `client/.env.development`。

## 项目结构

```
anime-chat/
├── client/                  # 前端（Vue 3 + Vite）
│   ├── src/api/             # Bangumi 与业务后端接口封装
│   ├── src/components/      # 播放器、放映室、点播室、聊天面板、AiFab
│   ├── src/stores/          # login / home / room / vod / userAnime / ai / route
│   └── src/views/           # 首页、搜索、详情、放映大厅、放映室、点播室、AI、后台
├── server/                  # 后端（NestJS）
│   ├── src/                 # auth|user|user-anime|account|admin|room|chat|playback|media-source|storage|ai|track|danmaku|health
│   ├── scripts/             # auth-e2e / admin-e2e / core-e2e 集成验收脚本
│   └── docker-compose.playback.yml
├── docs/                    # 工程文档唯一入口（见 docs/README.md）
├── scripts/                 # 部署脚本、生产 Nginx/Worker 配置与运维巡检脚本
└── skills/                  # AI 协作工作流技能库
```

## 文档

- **全部工程文档索引（含 AI 阅读顺序）**：[`docs/README.md`](docs/README.md)
- **生产部署、CI/CD 与运维排错**：[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)（线上 Nginx / Cloudflare Worker 配置见 [`scripts/deploy/README.md`](scripts/deploy/README.md)）
- **AI 工作流技能库**：[`skills/README.md`](skills/README.md)

## 致谢

[Bangumi](https://bgm.tv/) · [dandanplay](https://doc.dandanplay.com/open/) · [Artplayer](https://artplayer.org/) · [hls.js](https://github.com/video-dev/hls.js) · [qBittorrent](https://www.qbittorrent.org/) · [FFmpeg](https://ffmpeg.org/)
