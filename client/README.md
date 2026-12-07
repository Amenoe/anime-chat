# 动漫放映室 · 前端（client）

Vue 3 + TypeScript + Vite + Pinia + Element Plus + Artplayer / hls.js + Socket.IO 前端应用。

## 核心页面与能力

- **番剧库**：首页（热门 / 每日放送 / 正在放映 / 最近播放）、搜索筛选、番剧详情（数据源：Bangumi）
- **放映大厅 & 放映室（`/rooms`、`/room/:seasonId`）**：公开列房、房主选源强同步、弹幕、图文/语音聊天、追番进度自动流转
- **点播室（`/vod`、`/vod/:seasonId`）**：私人房间、邀请链接分享与登录后回跳、磁力边下边播 / mkv HLS 分片 / 内嵌字幕、房主离开解散
- **AI 助手（`/ai` & 全局悬浮球）**：SSE 流式对话、番剧卡片一键建房/追番
- **个人中心 & 管理后台（`/user`、`/admin`）**：双 token 静默刷新、头像裁剪上传、数据源订阅；root 专属 5-Tab 后台

## 本地开发

```bash
pnpm install
pnpm dev           # http://localhost:8012/dev/（/api 代理至 localhost:3000）
pnpm build         # type-check && build-only
pnpm lint          # ESLint 检查
```

环境变量见 `.env.development` / `.env.test` / `.env.production`（测试与生产 `VITE_SERVE_URL` 均留空走同源；测试构建 `pnpm build:test`）。

> 后端位于同仓 `../server/`；完整项目介绍见 [`../README.md`](../README.md)，工程文档索引见 [`../docs/README.md`](../docs/README.md)，前端开发约束见 [`./AGENTS.md`](./AGENTS.md)。
