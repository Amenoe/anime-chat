# 2C2G 多人点播流畅度优化与零转码直出重构复盘（2026-12-02）

> 关联架构文档：[`playback-architecture.md`](./playback-architecture.md) · 部署配置：[`DEPLOYMENT.md`](./DEPLOYMENT.md) · 变更提交：`8408863` → `a30bad5` → `6921deb` → `838c2ed`

## 1. 问题背景

- **线上环境**：阿里云 `ecs.e-c1m1.large`（2 vCPU / 2 GiB 内存，无 GPU / 硬件编码器，4 GiB swap，ffmpeg 4.4.8，40G 系统盘）。
- **初始现象**：4 人在点播室同步观看已 100% 下载完成的 1080p HEVC-10bit MKV（`Horemajo - 06`，291 MB，23:40）时，前半段正常，播放约 8 分钟后持续严重卡顿，单个 6s 分片下载耗时长达 8~15s。
- **中途迭代暴露的二次问题**：
  1. 新增手动清晰度切换后，`720p / 480p` 因 ffmpeg 缩放滤镜 `,` 未转义全部 500，且兜底单分片未传 `-y` 导致残留 `0.ts.part` 永久阻断重试；
  2. 切换清晰度（`原画 → 720p`）后，旧画质后台预转码滞留队列，每 5 片抢占单核槽位 25~31s，触发前端 `10.ts` 30s TTFB 超时重试。

## 2. 线上日志取证与 2C2G 基准实测

### 2.1 根因定位

1. **瓶颈在 CPU 软解/转码而非带宽**：4 人卡顿期间总出站带宽仅 1.5~2.5 Mbps（缓存命中分片可达 25 Mbps）、零 HTTP 报错，所有观众均在同一秒收到刚转完的分片。
2. **HEVC-10bit 软解码是主要耗时源**：在 2C 共享型实例上持续满载约 8 分钟后，1080p 逐片冷启转码从 ~4s/片退化至 7.5~8.9s/片（峰值 14.8s，< 1.0x 实时）；且每 6s 冷启一次 `ffmpeg -ss` 额外浪费 ~30% CPU 重复回溯解码 HEVC 长 GOP。
3. **本机 2C2G 实测数据**（30 秒 1080p HEVC-10bit 片段，以及整集 24 分钟封装）：

| 方案 | 耗时 | 相对实时速度 | 体积 | 结论 |
| --- | --- | --- | --- | --- |
| 旧方案：1080p 逐片冷启 `veryfast` | ~20–24s（持续满载 40s+） | 1.3x → **0.7x** | ~4.0 MB/30s | 必然掏空缓冲卡顿 |
| 720p `veryfast`（批量/连续） | 12.3s/30s（实测稳态 ~1.9s/片） | **2.5x–3.1x** | ~2.0 MB/30s（整集 ~100 MB） | 降级档位画质与体积最优 |
| 720p `superfast` / `ultrafast` | 11.7s / 10.5s | 2.6x / 2.85x | 4.0 / 6.4 MB | 仅快 5~14%（60%~70% 耗在 HEVC 解码），体积翻 2~3 倍 |
| 1080p `ultrafast` / `superfast` | 13.5s/30s | **~2.2x** | ~11.3 MB/30s | 空间换时间，稳住 1080p 软转不掉帧 |
| **HEVC fMP4 零转码直出（`-c:v copy -tag:v hvc1`）** | **0.11s/30s；整集 24 分钟 2.67s** | **263x（~0 CPU）** | 292–356 MB（原画无损） | **根本解：支持端彻底免转码** |

4. **其它放大卡顿的叠加项**：`activeTranscodes=2` 无 `-threads` 争抢 CPU（load 4.84）；`ready` 会话每片仍查 qB + 写库；观众端 `Date.now() - server_time` 跨机时钟偏差每 8s 触发硬 seek；缓存按 `sessionId` 隔离无法跨房复用。

## 3. 最终改造方案（四层全链路）

### 3.1 零转码原画直出（`quality=remux`）

- 后端 `probe()` 补齐 `videoProfile / videoLevel / videoPixFmt / audioChannels`，通过 `GET /api/playback/sessions/:id` 下发。
- 文件 `ready` 且片源为 HEVC/H.264 时，首次请求 `hls.m3u8?quality=remux` 由 `remuxToFmp4Hls()` 单次 `-c:v copy`（HEVC 打 `-tag:v hvc1`、双声道 AAC/MP3 直拷、多声道/FLAC 极速转双声道 AAC）整集封装为 `init.mp4` + `.m4s` + `index.m3u8`；`hls/:file` 路由统一兼容 `.ts` / `init.mp4` / `.m4s`。
- 前端 `useHlsQuality` 按片源编码精确调用 `MediaSource.isTypeSupported`（区分 H.264 / HEVC 8-bit / 10-bit）与 Safari 原生检测：支持端默认选中 `原画直出（零转码）`，若播放期遇致命解码错误通过 `remux-failed` 自动无感降级 `720p` 并记录会话标记。

### 3.2 Jellyfin 式连续单进程转码 + 12s 有界退避（H.264 降级路径）

- 用单进程连续转码 `ContinuousJob`（`-f hls -hls_flags temp_file -output_ts_offset` 一路写至片尾或已缓存边界）替换逐片冷启和 5 片分批 + `prefetchQueue`。
- 切清晰度、大幅拖动（超出前沿 3 片）或切新剧集时，立即抢占中止无关旧进程（已落盘分片全部保留），彻底根治 30s 优先级反转。
- 单次分片 HTTP 增加 `PLAYBACK_HLS_SEGMENT_WAIT_MS`（默认 12s）有界等待：超时立刻返回 `503 + Retry-After: 2`（不杀后台连续进程），前端 `fragLoadPolicy` 按 `20s TTFB / 1.5s 重试` 平滑接续。
- 编码预设：`720p / 480p` 保持 `veryfast`，2 核下 `1080p` 原画软转走 `superfast`（`PLAYBACK_TRANSCODE_SOURCE_PRESET`）；`scale` 滤镜修复为 `scale=-2:trunc(min(H\,ih)/2)*2:flags=fast_bilinear`，单分片兜底与字幕提取补齐 `-y` 及异常删 `.part`。

### 3.3 按文件哈希共享磁盘缓存 + TTL/LRU 配额（空间换时间）

- 缓存目录由 `<sessionId>/<quality>/` 改为 `bt-<infoHash>-<fileIndex>/<quality>/`（字幕放媒体根目录共享），跨房间/重复点播零开销直接命中。
- `cleanupSegmentCache()` 实施 `24h` TTL + `3072 MB`（`PLAYBACK_HLS_CACHE_MAX_MB`）LRU 自动淘汰，保护 60s 内活跃播放目录。

### 3.4 前端同步、缓冲与下载等待体验

- 多端同步抽离 `usePlaybackSync`：用本地接收时间戳消除跨端时钟偏差，`1.0s~3.5s` 偏差通过 `1.08x/0.92x` 倍速无感追平，超 `3.5s` 或暂停对齐才硬 seek。
- 服务端整集落盘后前端回调至轻量缓冲（`maxBufferLength: 36s / maxMaxBufferLength: 60s / backBufferLength: 30s`），减少拖动/切画质时的冗余请求。
- 点播室（`VodPlayer`）与放映室（`PlayerPane`）对 BT 会话默认展示下载进度页（下完秒进原画直出，无 503 转圈），同时提供「不等待，提前边下边播（转码）」按钮；支持清晰度手动切换（同会话无缝保留进度且不向房间误广播 `pause/seek`）。

## 4. 线上验收结果（`20261202-043609-838c2ed`）

使用已下载磁力 `Horemajo - 01 [WebRip 1080p HEVC-10bit AAC ASSx2].mkv`（`btih:b244f4f110a4e83311ed72e726265b167084f3fe`）在 `https://www.rainmory.xyz` 执行 API + 真实浏览器双端实测：

| 指标 | 优化前 | 优化后实测 |
| --- | --- | --- |
| 原画播放 CPU 占用（支持 HEVC 端） | 100% 持续满载，8 分钟后 <1x 卡顿 | **整集封装 3.92s，播时 ~0% CPU** |
| 原画任意进度拖动（如 `100.m4s`） | 需冷启转码 8~15s | **405 ms**（`init.mp4` 106ms，`0.m4s` 160ms） |
| 切清晰度（`source → 720p`）连续拉 `0..6.ts` | 每 5 片被旧任务阻塞 25~31s，触发 30s 超时 | **旧进程秒中止，单片 0.97s~3.05s，零超时** |
| 跨房间 / 二次点播同集 | 按 `sessionId` 隔离，全部重转 | **直接命中 `bt-<hash>-0` 磁盘缓存（0ms 转码）** |
| 真实浏览器点播室验收 | 默认 720p 曾 500；切流偶发卡死 | 默认 `原画直出 1080p（零转码）（推荐）` 秒播、双语字幕正常、切 `720p` 无缝续播、**0 控制台错误 / 0 个 4xx/5xx** |
| 自动化回归 | 无播放转码单测 | 后端 **15 套件 / 83 用例** 全通过（含真实 ffmpeg 滤镜语法校验、切画质抢占与 12s 有界 503 单测） |

## 5. 可复用经验与防错红线

1. **2C2G 上「降转码开销」优先于「调快 preset」**：HEVC-10bit 软解码占大头，能走 `fMP4 -c:v copy` 直出就直接消灭 CPU 瓶颈。
2. **`ffmpeg -vf` 逗号必转义 + 偶数高**：`min(720,ih)` 必须写 `trunc(min(720\,ih)/2)*2`，且必须有调用真实 `ffmpeg` 的回归测试。
3. **临时 `.part` 必配 `-y` 与异常清理**：避免首次失败残留文件阻塞后续全部重试。
4. **连续单进程优于固定分批 + 双队列**：固定分批在边界处易与后台预转码发生优先级反转；改为单活跃作业 + 立即抢占 + 12s 有界 `503` 更简单稳定。
5. **空间换时间必须带共享键与 LRU 上限**：按文件哈希复用才能真正省 CPU，按磁盘配额 LRU 淘汰才能防小盘爆满。
