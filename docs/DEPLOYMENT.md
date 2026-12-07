# 生产部署与运维手册

> **读者**：在服务器上执行首次部署、日常发布或故障排查的 AI / 运维。
> 生产实网域名：**`https://www.rainmory.xyz`**（含 `anime.rainmory.xyz`，`http://8.130.120.172` 保留 80 排障）；当前线上版本化的 Nginx 与 Cloudflare Worker 配置在 [`../scripts/deploy/README.md`](../scripts/deploy/README.md)。
>
> 目录说明：首次全新安装示例使用 `/srv/anime-chat`；**当前线上宝塔环境路径为 `/www/wwwroot/anime-chat`**（见 §13 CI/CD）。

---

## 1. 部署拓扑与 2C2G 资源约束

```
  443 / 80  ──► Nginx
                 ├─ /            → client/dist（SPA）
                 ├─ /api/        → 127.0.0.1:3000（关闭 proxy_buffering，支持 SSE 与视频流）
                 ├─ /socket.io/  → 127.0.0.1:3000（WebSocket Upgrade）
                 └─ /api/bgm*    → https://bgmapi.rainmory.xyz（Cloudflare Worker 反代）

  127.0.0.1:3000  NestJS
                 ├─ MySQL 127.0.0.1:3306
                 ├─ MinIO 127.0.0.1:9000（头像）
                 ├─ qBittorrent Docker 127.0.0.1:8085（BT 下载）
                 ├─ ffmpeg（系统包，HLS 按需转码）
                 └─ anime-ai 127.0.0.1:8013（可选）
```

**只对外放行 80 / 443**（BT 需要时再放行 6881 TCP/UDP），其余组件全部监听 `127.0.0.1`。

### 2 核 / 2 GiB / 40 GiB 系统盘（宝塔）硬约束

| 资源 | 约束与对策 |
| --- | --- |
| CPU（2 核） | HEVC 软解转码很吃紧：优先 mp4/H.264 源，转码配 `PLAYBACK_VIDEO_ENCODER=libx264` + `MAX_BITRATE=3M` |
| 内存（2 GiB） | **必须加 4 GiB swap**（§2）；MySQL 限制 `innodb_buffer_pool_size=128M`（§3）；前端/后端构建统一放到 GitHub Actions（§13） |
| 磁盘（40 GiB） | BT 下载与 HLS 缓存最易打满：定期巡检（§13.5），`PLAYBACK_HLS_CACHE_TTL_HOURS` 建议 2–3，或将 `data/` 挂数据盘 |
| 宝塔面板 | 先用 `ss -lntp` 探测 80/443/3306，已有宝塔 Nginx/MySQL 直接复用，**不要**再 `apt install` 双装 |

---

## 2. 系统依赖、运行用户与 Swap

```bash
# 1) 探测是否已有宝塔 Nginx / MySQL
ss -lntp | grep -E ':(80|443|3306|8888)\b' || true

# 2) 安装基础依赖（Node 24 + pnpm 10 + ffmpeg + Docker；Nginx/MySQL 未装时再装）
apt-get update && apt-get install -y curl git ffmpeg unzip jq ca-certificates
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt-get install -y nodejs && npm i -g pnpm@latest
curl -fsSL https://get.docker.com | sh && systemctl enable --now docker

# 3) 运行用户与日志目录
export APP_DIR='/srv/anime-chat' RUN_USER='anime'
useradd -r -m -d /home/$RUN_USER -s /bin/bash $RUN_USER || true
mkdir -p /var/log/anime-chat /srv/minio
chown -R $RUN_USER:$RUN_USER /var/log/anime-chat

# 4) 4 GiB Swap + 降低 swap 倾向
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 4G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=4096
  chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
sysctl -w vm.swappiness=10
grep -q '^vm.swappiness' /etc/sysctl.conf || echo 'vm.swappiness=10' >> /etc/sysctl.conf
```

---

## 3. MySQL 初始化与 2G 调参

默认 `innodb_buffer_pool_size` 会吃光 2 GiB 内存导致 Node/ffmpeg 被 OOM Kill。在 `/etc/mysql/mysql.conf.d/zz-anime.cnf`（宝塔在面板「MySQL → 配置修改」）加入并重启：

```ini
[mysqld]
innodb_buffer_pool_size = 128M
max_connections = 50
performance_schema = OFF
```

建库并创建仅限 `127.0.0.1` 的应用账号：

```sql
CREATE DATABASE IF NOT EXISTS anime_chat DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'anime'@'127.0.0.1' IDENTIFIED BY '<DB_PASS>';
GRANT ALL PRIVILEGES ON anime_chat.* TO 'anime'@'127.0.0.1';
FLUSH PRIVILEGES;
```

拉代码后导入表结构（**生产关闭 `synchronize`，`server/src/app.module.ts` 已按 `NODE_ENV !== 'production'` 控制**）：

```bash
mysql -h127.0.0.1 -uanime -p'<DB_PASS>' anime_chat < $APP_DIR/docs/schema.sql
mysql -h127.0.0.1 -uanime -p'<DB_PASS>' -N -e \
  "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='anime_chat';"
# 预期：15
```

---

## 4. 环境配置

### 4.1 `server/.env.production`（仅存服务器，权限 `600`，永不入库）

完整环境变量说明见 [`../server/README.md`](../server/README.md)。生产必须关注的关键项：

```env
NODE_ENV=production
HOST=127.0.0.1
PORT=3000

DB_HOST=127.0.0.1
DB_PORT=3306
DB_USERNAME=anime
DB_PASSWORD=<DB_PASS>
DB_DATABASE=anime_chat

JWT_SECRET=<64-hex>
JWT_REFRESH_SECRET=<64-hex>
JWT_ACCESS_EXPIRES_IN=2h
JWT_REFRESH_EXPIRES_IN=30d

MINIO_ENDPOINT=127.0.0.1
MINIO_PORT=9000
MINIO_USE_SSL=false
MINIO_ACCESS_KEY=<MINIO_USER>
MINIO_SECRET_KEY=<MINIO_PASS>
MINIO_BUCKET=anime-chat
MINIO_AVATAR_PREFIX=avatars

QB_ENABLED=true
QB_URL=http://127.0.0.1:8085
QB_USERNAME=admin
QB_PASSWORD=<QB_PASS>
QB_DOWNLOAD_PATH=/www/wwwroot/anime-chat/server/data/bt-downloads   # 宿主机绝对路径，须与 compose 卷对齐

# 2 核机器无硬件编码器：支持端走 fMP4 零转码直出（~2.7s 整集封装），不支持端降级 720p 连续单进程转码 + 3GB LRU 共享缓存
PLAYBACK_VIDEO_ENCODER=libx264
PLAYBACK_TRANSCODE_MAX_BITRATE=3M
PLAYBACK_HLS_CACHE_TTL_HOURS=24
PLAYBACK_HLS_CACHE_MAX_MB=3072

AI_SERVICE_URL=http://127.0.0.1:8013
AI_INTERNAL_TOKEN=<48-hex>
AI_DAILY_QUOTA=50
```

### 4.2 `client/.env.production`（随仓库维护，不含密钥）

`client/.env.production` **刻意将 `VITE_SERVE_URL` 留空（`''`）**：Socket.IO 客户端自动走同源（`window.location.origin`），从而同时支持 `www.rainmory.xyz`、`anime.rainmory.xyz` 与 IP 访问，无需为多域名重复构建。

---

## 5. MinIO 与 qBittorrent

### MinIO（头像对象存储）

```bash
mkdir -p /srv/minio && chown -R 1000:1000 /srv/minio
docker run -d --name minio --restart unless-stopped \
  -p 127.0.0.1:9000:9000 -p 127.0.0.1:9001:9001 \
  -v /srv/minio:/data \
  -e MINIO_ROOT_USER=<MINIO_USER> -e MINIO_ROOT_PASSWORD=<MINIO_PASS> \
  quay.io/minio/minio server /data --console-address ":9001"

docker run --rm --network host \
  -e MC_HOST_local="http://<MINIO_USER>:<MINIO_PASS>@127.0.0.1:9000" \
  minio/mc mb --ignore-existing local/anime-chat
```

### qBittorrent（BT 边下边播）

使用仓库内置 `server/docker-compose.playback.yml`（详细初始化与改密步骤见 [`playback-architecture.md`](./playback-architecture.md)）：
- 将 `PUID`/`PGID` 设为运行用户的 uid/gid，确保 `server/data/bt-downloads` 可写；
- WebUI 端口仅绑 `127.0.0.1:8085:8085`，按需暴露 `6881` TCP/UDP；
- 首次启动从 `docker logs anime-chat-qbittorrent | grep "temporary password"` 取临时密码，改成与 `QB_PASSWORD` 一致。

---

## 6. systemd 服务（后端 & 可选 `anime-ai`）

> ⚠️ 不要使用 `/root/.nvm/...` 下的 node：服务以非 root 用户运行时无权访问 `/root`（700），应统一软链到 `/usr/local/bin/node`。

`/etc/systemd/system/anime-chat-server.service`：

```ini
[Unit]
Description=anime-chat server (NestJS)
After=network.target mysql.service docker.service

[Service]
Type=simple
User=anime
WorkingDirectory=/www/wwwroot/anime-chat/server
Environment=NODE_ENV=production
Environment=TZ=Asia/Shanghai
ExecStart=/usr/local/bin/node dist/main.js
Restart=always
RestartSec=3
StandardOutput=append:/var/log/anime-chat/server.log
StandardError=append:/var/log/anime-chat/server.err.log
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
```

启动并验证：

```bash
systemctl daemon-reload && systemctl enable --now anime-chat-server
curl -fsS http://127.0.0.1:3000/api/health   # 预期 200，status: "ok", database.ok: true
```

**可选部署 `anime-ai`**（端口 8013）：拉取 `anime-ai` 仓，配置 `.env`（`AI_CHAT_API_KEY` + 与后端一致的 `AI_INTERNAL_TOKEN` + `AI_BANGUMI_BASE_URL=https://bgmapi.rainmory.xyz`），`mvn -B -DskipTests clean package` 打包，配 systemd 运行 `java -jar target/anime-ai-0.0.1-SNAPSHOT.jar`（`WorkingDirectory` 指向含 `.env` 的目录），并用 `POST http://127.0.0.1:8013/internal/ai/ping` 校验 200。

---

## 7. Nginx、HTTPS 与 Bangumi 反代

线上真实配置（宝塔站点、HTTPS 证书、`/api/` 关闭缓冲、`/socket.io/` Upgrade、`/api/bgm*` 转发至 Cloudflare Worker `bgmapi.rainmory.xyz`）已版本化在仓库中，**直接参照 [`../scripts/deploy/README.md`](../scripts/deploy/README.md)**（`scripts/deploy/nginx/anime-chat.conf`、`anime-chat-locations.inc`、`bangumi-proxy/_worker.js`）：

- 宝塔下共享 location 片段**必须使用 `.inc` 后缀**（`.conf` 会被主配置 `include *.conf` 当顶层文件加载而报错）。
- `/api/` **必须显式配置 `proxy_cache off;`** + `proxy_buffering off; proxy_request_buffering off; proxy_read_timeout 300s;`：宝塔全局 `/www/server/nginx/conf/proxy.conf` 默认含 `proxy_cache cache_one;`，若未在 `/api/` 显式关闭，Nginx 会剥离客户端 `Range` 头导致 `/api/playback/sessions/:id/stream` 退化为全量 `200 OK`（非 `faststart` MP4 黑屏 + 流量放大数倍）。
- `/socket.io/` 必须配置 `Upgrade` / `Connection "upgrade"` 与长超时（3600s）。

---

## 8. 初始化管理员与全流程验收

在浏览器注册首个账号后手动提权并重新登录：

```bash
mysql -h127.0.0.1 -uanime -p'<DB_PASS>' anime_chat \
  -e "UPDATE user SET role='root' WHERE username='<你的用户名>';"
```

验收清单：
1. `curl -I https://www.rainmory.xyz/` → `200`；`curl -s http://127.0.0.1:3000/api/health` → `200`（`database.ok: true`）。
2. 登录注册、头像上传、追番状态切换正常。
3. `GET /api/playback/health/qb` → `{"ok":true}`；放映室与点播室能选源、播 mkv HLS、切字幕、多端进度与聊天同步。
4. `/ai` 流式问答与卡片「一起看 / +想看」正常；root 打开 `/admin` 各 Tab 与系统状态面板正常。

---

## 9. 手工升级、备份与安全清单

### 备份（建议每日 cron）

```bash
mysqldump -h127.0.0.1 -uanime -p'<DB_PASS>' --single-transaction --routines anime_chat \
  | gzip > /var/backups/anime_chat_$(date +%F).sql.gz
tar czf /var/backups/anime-env_$(date +%F).tar.gz \
  /www/wwwroot/anime-chat/server/.env.production /srv/anime-ai/.env
tar czf /var/backups/minio_$(date +%F).tar.gz /srv/minio
```

> HLS 分片缓存（`/tmp/anime-chat-hls`）和 BT 下载无需备份。表结构变更不会由 CI 自动执行，升级前务必先备份并对照 `docs/schema.sql` 手工执行建表 / `ALTER`。

### 安全清单

- 阿里云安全组仅放行 22（建议限来源）、80、443（按需 6881）；宝塔 8888 限制来源 IP。
- MySQL / MinIO / qBittorrent / `anime-ai` 均只监听 `127.0.0.1`；强制 HTTPS。
- `.env.production` 权限 `600` 且永不提交；所有密钥/密码使用强随机值；严格控制 `root` 账号数量。

---

## 10. 排错速查

| 现象 | 常见原因 | 排查方式 |
| --- | --- | --- |
| 页面 404 / 刷新白屏 | Nginx `root` 错或漏 `try_files` | 检查 `scripts/deploy/nginx/anime-chat-locations.inc` |
| `/api` 502 | 后端未启动或端口不一致 | `journalctl -u anime-chat-server -n 100` |
| 登录 500 | 未导 `schema.sql` 或 `DB_*` 错 | 校验 15 张表齐全、`server/.env.production` |
| 聊天连不上 / 在线人数不动 | Nginx `/socket.io/` 缺 Upgrade 或 `VITE_SERVE_URL` 写错主机 | 检查 `client/.env.production`（应留空走同源）与 Nginx |
| 磁力一直「获取种子信息」 | qB 不可达 / 密码错 / DHT 慢 | `curl http://127.0.0.1:8085`、核对 `QB_PASSWORD` |
| 磁力能下但播不了 | `QB_DOWNLOAD_PATH` 与 compose 卷不一致或目录无权限 | 对齐宿主机绝对路径与 `PUID/PGID` |
| mkv 黑屏 / 转码卡顿 | 未装 ffmpeg、磁盘满或 2 核软解超载 | `ffmpeg -version`、`df -h`、调低 `MAX_BITRATE=3M` |
| 字幕不显示 | 片源无内嵌字幕（外挂不下载）或为 PGS 图形字幕 | 换含内嵌 ASS/SRT 轨的片源 |
| AI 401 / 503 | 两端 `AI_INTERNAL_TOKEN` 不一致或 `anime-ai` 未起 | 核对两份 `.env` 与 `POST /internal/ai/ping` |
| 后端被 OOM Kill | 2 GiB 内存被 MySQL / 构建 / 转码打满 | 确认 4G swap（`free -h`）、MySQL `128M`、改走 CI 构建 |
| 时间差 8 小时 | 未设时区 | 检查 systemd 与 qB 容器 `TZ=Asia/Shanghai` |

---

## 11. CI/CD（GitHub Actions）与日常巡检

工作流：`.github/workflows/ci-cd.yml` · 脚本：`scripts/deploy/deploy.sh` + `scripts/deploy/remote-deploy.sh`。

### 11.1 流水线阶段

- **触发**：
  - push `test` → 构建（`client/.env.test`）+ E2E + **按需拉起测试环境**（`:8080` / `anime-chat-server-test`，默认 6h 后自动停机）；
  - push `main` → 构建（`client/.env.production`）+ E2E + 生产部署（成功后顺手停掉测试服释放内存）；
  - PR（`main` / `test`）→ 仅构建 + E2E；支持手动 `workflow_dispatch` 指定 `target` 与 `auto_stop_after`。
- **`build` job**（Node 24 + pnpm 10）：按目标环境选 `build-only:test` 或 `build-only`；前端 `type-check` / `lint` / 构建；后端 `tsc --noEmit` / `CI=true pnpm test` / `nest build`；检查产物不携带 `*.node` 原生二进制（防 glibc 2.32 不兼容）；上传 dist artifact。
- **`e2e` job**（`needs: build`，挂载 `mysql:8.0` 容器）：导入 `docs/schema.sql`，启服等 `GET /api/health` 200，依次运行 `auth-e2e.mjs`、`admin-e2e.mjs`、`core-e2e.mjs`；任一失败阻断部署。
- **`deploy_test` / `deploy` job**（`needs: [build, e2e]`）：`deploy.sh` 打包上传 → `remote-deploy.sh` 备份旧 dist → 仅当 `pnpm-lock.yaml` 变化或首次无 `node_modules` 时重装依赖 → 原子 `mv` 切换 dist → 重启对应 systemd 服务 → 45s 内探测 `/api/health` 返回 `200`，失败则自动回滚。

### 11.2 Secrets 与密钥

GitHub Repository Secrets：`DEPLOY_SSH_KEY`（专用无口令 ed25519 私钥，必填）、`DEPLOY_HOST`（默认 `8.130.120.172`）、`DEPLOY_USER`（默认 `root`）。配置后可用本地执行验证：

```bash
DEPLOY_HOST=8.130.120.172 DEPLOY_USER=root DEPLOY_SSH_KEY=$HOME/.ssh/anime-chat-deploy \
  bash scripts/deploy/deploy.sh
```

### 11.3 手动发布与应急回滚

```bash
# 手动发布
pnpm --dir client build && pnpm --dir server build
DEPLOY_HOST=8.130.120.172 ./scripts/deploy/deploy.sh

# 服务器人工回滚（自动回滚失败时）
ssh root@8.130.120.172
ls -1 /www/wwwroot/.anime-chat-deploy/releases/
R=/www/wwwroot/.anime-chat-deploy/releases/<时间戳>-<commit>
rm -rf /www/wwwroot/anime-chat/client/dist && cp -a "$R/client-dist" /www/wwwroot/anime-chat/client/dist
rm -rf /www/wwwroot/anime-chat/server/dist && cp -a "$R/server-dist" /www/wwwroot/anime-chat/server/dist
systemctl restart anime-chat-server
curl -fsS http://127.0.0.1:3000/api/health   # 预期 200
```

### 11.4 注意事项

- 生产 `dist/` 全部由 CI 产出，服务器 `server/package.json` / `pnpm-lock.yaml` 会同步为 CI 版本。
- `server/.env.production` 不在产物里不会被覆盖；`client/.env.production` 随仓库构建生效。
- workflow 配置了 `concurrency`，本地手动发布请避开正在运行的流水线。

### 11.5 生产健康与磁盘定时巡检

零依赖巡检脚本 `scripts/ops/health-check.mjs` 同时检查 `GET /api/health` 与磁盘使用率（默认 ≥85% 告警），异常退出码 `1` 并支持推送 Webhook（飞书/钉钉/企微/通用 JSON）：

```bash
# 每 10 分钟巡检一次
*/10 * * * * HEALTH_URL=http://127.0.0.1:3000/api/health DISK_WARN_PCT=85 ALERT_WEBHOOK_URL="https://..." /usr/local/bin/node /www/wwwroot/anime-chat/scripts/ops/health-check.mjs >> /var/log/anime-chat/health-check.log 2>&1
```

也可直接在 `/admin` →「系统状态与配置」查看实时健康状态、MySQL 延迟与媒体目录占用。

---

## 12. 测试环境部署（`test` 分支，2C2G 按需轻量模式）

在单台 2C2G 机器上通过**重组件共享 + 数据逻辑隔离 + 按需启停**运行测试环境：验收期间仅新增 1 个受限的 NestJS 进程（~110 MB RSS），其余时间自动停机占 **0 MB 内存 / 0% CPU**。

| 项 | 生产环境（`main`） | 测试环境（`test`） |
| --- | --- | --- |
| 访问地址 | `https://www.rainmory.xyz` | `http://8.130.120.172:8080`（阿里云安全组放行 `8080`） |
| 代码目录 | `/www/wwwroot/anime-chat` | `/www/wwwroot/anime-chat-test` |
| 后端服务 / 端口 | `anime-chat-server`（`127.0.0.1:3000`） | `anime-chat-server-test`（`127.0.0.1:3001`，**不设开机自启**） |
| 数据库 | `anime_chat`（账号 `anime`） | `anime_chat_test`（同 MySQL 实例，独立账号 `anime_test`） |
| MinIO / `anime-ai` / qB | 独立运行 | 复用 MinIO（独立桶 `anime-chat-test`）与 `anime-ai:8013`；qB 默认 `QB_ENABLED=false` |
| HLS 缓存目录 | `/tmp/anime-chat-hls`（3 GB / 24h） | `/tmp/anime-chat-hls-test`（512 MB / 2h，避免清理误删生产缓存） |
| 备份目录 / 份数 | `/www/wwwroot/.anime-chat-deploy`（5 份） | `/www/wwwroot/.anime-chat-test-deploy`（2 份） |

### 12.1 首次服务器初始化（一次性）

```bash
# 1) 创建测试目录与日志目录权限
mkdir -p /www/wwwroot/anime-chat-test/{client,server} /var/log/anime-chat
chown -R anime:anime /var/log/anime-chat

# 2) MySQL 新建隔离测试库与专属账号（仅授权 anime_chat_test，绝不影响生产库）
mysql -h127.0.0.1 -uroot -p -e "
CREATE DATABASE IF NOT EXISTS anime_chat_test DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'anime_test'@'127.0.0.1' IDENTIFIED BY '<TEST_DB_PASS>';
GRANT ALL PRIVILEGES ON anime_chat_test.* TO 'anime_test'@'127.0.0.1';
FLUSH PRIVILEGES;
"
mysql -h127.0.0.1 -uanime_test -p'<TEST_DB_PASS>' anime_chat_test < /www/wwwroot/anime-chat/docs/schema.sql

# 3) MinIO 创建测试独立桶（复用现有 MinIO 容器）
docker run --rm --network host \
  -e MC_HOST_local="http://<MINIO_USER>:<MINIO_PASS>@127.0.0.1:9000" \
  minio/mc mb --ignore-existing local/anime-chat-test

# 4) 放置 Nginx 与 systemd 配置（均已版本化在 scripts/deploy/）
#   - scripts/deploy/nginx/anime-chat.test.conf  → /www/server/panel/vhost/nginx/anime-chat.test.conf
#   - scripts/deploy/systemd/anime-chat-server-test.service → /etc/systemd/system/anime-chat-server-test.service
nginx -t && nginx -s reload
systemctl daemon-reload
# 注意：不要执行 systemctl enable anime-chat-server-test，保持按需拉起
```

在服务器创建 `/www/wwwroot/anime-chat-test/server/.env.test`（`chmod 600`，`chown anime:anime`，永不入库）：

```env
NODE_ENV=test
HOST=127.0.0.1
PORT=3001

DB_HOST=127.0.0.1
DB_PORT=3306
DB_USERNAME=anime_test
DB_PASSWORD=<TEST_DB_PASS>
DB_DATABASE=anime_chat_test

JWT_SECRET=<独立64位hex>
JWT_REFRESH_SECRET=<独立64位hex>
JWT_ACCESS_EXPIRES_IN=2h
JWT_REFRESH_EXPIRES_IN=30d

MINIO_ENDPOINT=127.0.0.1
MINIO_PORT=9000
MINIO_USE_SSL=false
MINIO_ACCESS_KEY=<MINIO_USER>
MINIO_SECRET_KEY=<MINIO_PASS>
MINIO_BUCKET=anime-chat-test
MINIO_AVATAR_PREFIX=avatars

QB_ENABLED=false
PLAYBACK_VIDEO_ENCODER=libx264
PLAYBACK_TRANSCODE_MAX_BITRATE=2M
PLAYBACK_TRANSCODE_MAX_HEIGHT=720
PLAYBACK_HLS_CACHE_DIR=/tmp/anime-chat-hls-test
PLAYBACK_HLS_CACHE_TTL_HOURS=2
PLAYBACK_HLS_CACHE_MAX_MB=512
CHAT_MEDIA_TTL_DAYS=1

AI_ENABLED=true
AI_SERVICE_URL=http://127.0.0.1:8013
AI_INTERNAL_TOKEN=<与anime-ai一致>
AI_DAILY_QUOTA=0
```

> 阿里云安全组放行 `8080/TCP`（建议限制来源 IP）。`DB_SYNCHRONIZE` 默认在 `test` 下关闭，与生产一致走 `docs/schema.sql`；如测试库需要同步新表/列，先在 `anime_chat_test` 执行增量 ALTER。

### 12.2 日常按需启停与验收流转

- **自动拉起**：`git push origin test` 触发 CI 构建（`client/.env.test`）+ E2E + 部署并拉起 `anime-chat-server-test`，同时注册 `anime-chat-server-test-autostop.timer`（默认 **6 小时后自动停机**）。
- **自动释放**：验证通过合入 `main` 并成功发布生产后，`remote-deploy.sh` 会自动停止 `anime-chat-server-test` 并取消定时器。
- **手工控制**：

```bash
systemctl start anime-chat-server-test                 # 临时拉起测试服
systemctl stop anime-chat-server-test                  # 验收完毕立即停机释放内存
systemctl stop anime-chat-server-test-autostop.timer   # 取消本次自动休眠定时
DEPLOY_ENV=test DEPLOY_HOST=8.130.120.172 bash scripts/deploy/deploy.sh  # 本地手工发布测试服
```
