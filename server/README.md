# 动漫放映室 · 后端（server）

基于 NestJS 9 + TypeORM 0.2 + MySQL 8 + Socket.IO 4 的业务后端。

## 启动与验证

```bash
pnpm install
pnpm start:dev                                  # 开发模式（加载 .env.development，端口 3000）
pnpm start:test                                 # 测试模式（加载 .env.test，仅测试服使用）
pnpm start:prod                                 # 生产模式（加载 .env.production，需先 build）
pnpm exec tsc --noEmit -p tsconfig.build.json   # 类型检查
CI=true pnpm test                               # Jest 单元测试（9 套 40 用例）
pnpm run build                                  # nest build
pnpm run e2e:auth                               # 另有 e2e:admin / e2e:core（需本地 MySQL）
```

## 环境变量（后端唯一权威表）

| 变量 | 说明 |
| --- | --- |
| `HOST` / `PORT` | 监听地址与端口（默认 `0.0.0.0` / `3000`；生产建议 `HOST=127.0.0.1`） |
| `DB_HOST` / `DB_PORT` / `DB_USERNAME` / `DB_PASSWORD` / `DB_DATABASE` | MySQL 连接（生产 `anime_chat`，测试 `anime_chat_test`） |
| `DB_SYNCHRONIZE` | 可选，显式开关 TypeORM 自动建表（默认仅 `NODE_ENV=development` 开启，`test`/`production` 关闭） |
| `JWT_SECRET` | accessToken 签名密钥 |
| `JWT_REFRESH_SECRET` | 可选，refreshToken 密钥（缺省为 `JWT_SECRET + ":refresh"`，生产建议显式设置） |
| `JWT_ACCESS_EXPIRES_IN` / `JWT_REFRESH_EXPIRES_IN` | 可选，默认 `2h` / `30d` |
| `MINIO_ENDPOINT` / `PORT` / `USE_SSL` / `ACCESS_KEY` / `SECRET_KEY` / `BUCKET` / `AVATAR_PREFIX` | 头像对象存储 |
| `QB_ENABLED` / `QB_URL` / `QB_USERNAME` / `QB_PASSWORD` | qBittorrent Web API 开关与凭据 |
| `QB_DOWNLOAD_PATH` | qB 下载宿主机绝对路径（须与 `docker-compose.playback.yml` 挂载卷一致） |
| `PLAYBACK_PLAYABLE_PROGRESS` / `PLAYBACK_PLAYABLE_MIN_BYTES` / `PLAYBACK_POLL_INTERVAL_MS` | 可选，BT 可播阈值与轮询间隔 |
| `PLAYBACK_SEARCH_BUDGET_MS` / `PLAYBACK_SEARCH_SOURCE_TIMEOUT_MS` / `PLAYBACK_SEARCH_MAX_WEB` | 可选，搜源总预算、单站超时与并发站点上限 |
| `FFMPEG_PATH` / `FFPROBE_PATH` | 可选，ffmpeg/ffprobe 路径（用于 mkv/HEVC 转 HLS 分片与内嵌字幕提取） |
| `PLAYBACK_TRANSCODE` / `PLAYBACK_VIDEO_ENCODER` / `PLAYBACK_TRANSCODE_PRESET` / `PLAYBACK_TRANSCODE_SOURCE_PRESET` / `PLAYBACK_TRANSCODE_CRF` / `PLAYBACK_TRANSCODE_MAX_BITRATE` / `PLAYBACK_TRANSCODE_MAX_HEIGHT` / `PLAYBACK_TRANSCODE_CONCURRENCY` | 可选，转码开关、编码器（`auto`/`libx264`）、preset（720p/480p 默认 `veryfast`，2 核下 1080p 软转默认 `superfast`）、CRF、码率上限、限高与并发上限（2 核默认 `1`） |
| `PLAYBACK_HLS_SEGMENT` / `PLAYBACK_HLS_SEGMENT_WAIT_MS` / `PLAYBACK_HLS_CACHE_DIR` / `PLAYBACK_HLS_CACHE_TTL_HOURS` / `PLAYBACK_HLS_CACHE_MAX_MB` | 可选，HLS 分片时长（默认 `6`s）、单次分片最长等待（默认 `12000`ms 超时 503 退避）、缓存目录、保留小时数（默认 `24`）与 LRU 磁盘上限（默认 `3072` MB） |
| `OUTBOUND_PROXY` | 可选，出站代理（搜源默认在浏览器端完成，通常无需配置） |
| `CHAT_MEDIA_TTL_DAYS` | 可选，聊天本地图片/语音保留天数（默认 `7`，每 6 小时清理） |
| `AI_ENABLED` | 可选，AI 开关（默认 `true`，也可在管理后台白名单热改） |
| `AI_SERVICE_URL` / `AI_INTERNAL_TOKEN` | `anime-ai` 地址（默认 `http://127.0.0.1:8013`）与共享令牌（须与 `anime-ai` 一致） |
| `AI_DAILY_QUOTA` / `AI_HISTORY_WINDOW` / `AI_MAX_MESSAGE_LENGTH` | 可选，每日配额（默认 `50`，`<=0` 不限）、历史窗口（默认 `20`）、单条消息上限（`2000`） |
| `AI_UPSTREAM_TIMEOUT_MS` / `AI_STREAM_TIMEOUT_MS` | 可选，建连/首字超时（默认 `30000`）与整条流式时限（默认 `180000`） |
| `DANDANPLAY_APP_ID` / `DANDANPLAY_APP_SECRET` / `DANDANPLAY_CALLBACK` | dandanplay 弹幕服务端签名凭证（Secret 仅服务端使用） |
| `DANMAKU_MAX_ITEMS` | 可选，单集弹幕上限（默认 `6000`，超限按时间均匀抽样） |
| `BANGUMI_BASE_URL` / `BANGUMI_DATA_URL` | 可选，Bangumi 上游基址（默认 `https://bgmapi.rainmory.xyz`）与 `bangumi-data` JSON 地址 |
| `BANGUMI_TIMEOUT_MS` / `BANGUMI_CALENDAR_TTL_MINUTES` / `BANGUMI_HOT_TTL_MINUTES` | 可选，Bangumi 请求超时（默认 `15000`）与每日放送 / 热门榜单缓存分钟数（默认 `60`） |

## 相关文档

- **接口契约（全量 REST / SSE / 管理端 / 健康检查）**：[`../docs/api-contract.md`](../docs/api-contract.md)
- **前后端认知同步 & 放映室/点播室约定**：[`../docs/COGNITION_SYNC.md`](../docs/COGNITION_SYNC.md)
- **播放架构（qBittorrent / 边下边播 / HLS / 字幕）**：[`../docs/playback-architecture.md`](../docs/playback-architecture.md)
- **建表语句（改实体必同步）**：[`../docs/schema.sql`](../docs/schema.sql)
- **后端开发规范与踩坑清单**：[`./AGENTS.md`](./AGENTS.md)
- **前端目录**：同仓 [`../client/`](../client/)
