# AGENTS.md（前端 `client/`）

本文件为 `anime-chat/client/` 的 AI 协作规则与前端专属踩坑清单。
跨端约定（信封、双 token、房间概念、联动清单、提交规范）统一见 [`../docs/COGNITION_SYNC.md`](../docs/COGNITION_SYNC.md)，接口契约见 [`../docs/api-contract.md`](../docs/api-contract.md)，播放链路见 [`../docs/playback-architecture.md`](../docs/playback-architecture.md)。

## 通用规则

- 改动前先检查 Git 状态、相关实现与跨端契约；保留既有未提交改动。
- 复用现有组件、Pinia store、CSS 主题令牌与 API 封装，不做无关重构。
- UI 改动除静态检查外，必须在真实浏览器（headless Chrome）验证导航、滚动、亮暗主题与 0 console error。
- 注释、commit、UI 文案一律中文；汇报验证结果时写明实际执行的命令。
- **UI 文案克制精简**：面向用户的文案不暴露内部机制（如配额、接口限制/前端排序、底层缓存或技术实现细节），已有直观界面或明确交互指引的功能不加多余解释，状态提示只呈现用户易懂的语义且避免重复展示同一信息。

## 命令

```bash
pnpm dev           # 开发服务器 localhost:8012（/api 代理到 3000）
pnpm build         # 顺序执行 type-check && build-only
pnpm type-check    # vue-tsc --noEmit
pnpm build-only    # vite build
pnpm lint          # ESLint 检查
pnpm prettier      # Prettier 格式化
```

> 前端无单元测试框架，改动后至少保证 `pnpm build && pnpm lint` 全绿，并按需做浏览器实测。

## 技术栈与路径别名

Vue 3.5（`<script setup lang="ts">`）+ TS 5.8 + Vite 5.4 + Pinia + Vue Router 4 + Element Plus + Artplayer / hls.js + socket.io-client + ECharts 6（仅 `/admin` 按需注册与独立分包）+ Less。

- 别名：`@` → `src/`，`@apis` → `src/api/`，`~styles` → `src/assets/css/`。

## 关键架构与前端专属踩坑

### 1. 自动导入（unplugin）与命令式 API 样式坑

- `unplugin-auto-import` 自动注入 Vue / Vue Router API（声明见 `src/plugin/auto-import.d.ts`）；`unplugin-vue-components` 自动按需引入 Element Plus 模板组件（`src/plugin/components.d.ts`），不要手动重复 import。
- ⚠️ **命令式 API 不会被扫描**：`ElMessageBox` / `ElMessage` / `ElNotification` 的样式须在 `src/main.ts` 手动按需引入对应组件 CSS；切勿全量引入 `element-plus/dist/index.css`。

### 2. API 层与双 Token 刷新

- `src/common/request/index.ts`：业务后端 `AxiosUtils` 实例（挂 Bearer token、解包 `data`、`axios-utils.ts` 处理 401 并发合并静默刷新、封禁原因优先透出）；⚠️ 其 `.get<T>({ url, params })` 接收**单个配置对象**，与原生 axios 实例 `bangumiRequest.get(url, config)` 签名不同。
- `src/common/request/bangumi.ts`：Bangumi API 实例（无信封直接返回 `response.data`，浏览器禁止设 `User-Agent`）。
- `src/api/`：`home.ts` / `search.ts` / `login.ts` / `room.ts` / `playback.ts` / `media-source.ts` / `user-anime.ts` / `danmaku.ts` / `user-settings.ts` / `chat.ts` / `ai.ts` / `admin.ts`。

### 3. Pinia Store（`src/stores/modules/`）

共 7 个 Composition API store（`stores/index.ts` 提供 `$reset` 插件）：`login`（含 `pendingRedirect` 邀请回跳）、`home`、`room`（放映室）、`vod`（点播室，与 `room` 刻意分离）、`userAnime`（含独立 `itemsById` 全局索引）、`ai`、`route`。

- ⚠️ **`route.routeList` 消费处必须包 `computed`**（如 `App.vue`）：直接解构或赋值拿到的是静态快照，登录/登出后侧边栏不会更新。
- ⚠️ **登出必须清状态**：`ai` store 须调 `reset()`、`userAnime` 须清 `itemsById`，否则同标签页切换账号会泄露前一位用户的会话与追番状态。

### 4. 路由、布局与样式红线

- HTML5 History 模式、全量懒加载、**无全局路由守卫**（`/ai`、`/admin` 等在页面内做门禁；权限真边界在后端）。`AppRouter` 仅对 `Search` 使用 `<keep-alive>`，**无**路由过渡动画（避免 renderless 根节点切换卡白屏）。
- ⚠️ **`.page` 不是全局样式**：每个视图组件必须在 `<style scoped>` 中 `@import '~styles/page';`，否则 `height: 100%; overflow-y: auto` 不生效，页面被父级 `overflow: hidden` 裁掉且无法滚动（`type-check` 查不出）。
- ⚠️ **滚动条 Chromium 兼容**：`scrollbar-color` / `scrollbar-width` 只能写在 `@supports (-moz-appearance: none)` 内，否则 Chromium 会忽略所有 `::-webkit-scrollbar` 自定义样式。
- ⚠️ **全局 `#app img { object-fit: cover }`**：ID 选择器权重高，需要完整展示的图片（如 `AiFab` 透明立绘）须加 `object-fit: contain !important`。
- ⚠️ **动态 DOM 样式**：通过 `createElement` 动态插入的图片等节点不带 Vue scoped `data-v`，规则须用 `:deep(...)`。
- ⚠️ **Element Plus 暗黑空状态与图标色覆写**：`.el-empty` 在自身类上声明了 `--el-empty-fill-color-0..9` / `--el-svg-monochrome-grey`，写在 `:root` 会被遮蔽，须直接覆写在 `html[data-theme='dark'] .el-empty`；`.el-icon` 内部读 `var(--color)`，改色须同时设置 `--color` 与 `color`。
- ⚠️ **Less 嵌套 `&` 与 `ResizeObserver`**：组合状态切勿写 `&.collapsed &__icon`（两个 `&` 会重复展开完整父路径）；`ResizeObserver` 触发布局列数/状态更新时包一层 `requestAnimationFrame` 防 Chromium `ResizeObserver loop` 告警。
- ⚠️ **跨平台样式兼容（Windows / macOS）**：
  - 鼠标点击焦点边框：Windows Chrome/Edge 在点击 `a`/`button`/Element Plus 触发器时容易误亮 `:focus` / `:focus-visible` 边框；禁止直接给普通按钮或链接写无条件 `:focus` 轮廓，自定义焦点环统一挂在 `html[data-focus-mode='keyboard']` 下（由 `utils/focus-modality.ts` 在按下键盘导航键时开启、指针交互立即清除）。
  - 层叠上下文与抽屉：`App.vue` 的 `.app-container__main` 含 `opacity` 动画会建立独立 stacking context，所有 `<el-drawer>` 必须带 `append-to-body`（并用响应式 `:size` 适配移动端），否则会被顶层 `fixed` 的 `AppHeader`（头像与主题按钮）遮挡重叠。
  - 桌面端一屏适配：播放页（`VodRoom` / `Room`）须以 `flex: 1; min-height: 0` 约束播放器高度，避免 1920×1080 等常见桌面视口下底部控制栏被裁切需要滚动。

### 5. 播放、管理端与全局悬浮球（`AiFab`）

- **播放**：`VodPlayer` 与 `PlayerPane` 均走会话轮询（拿到 `fileName` 才挂 `AnimePlayer`，`remuxRequired` 走 HLS，两处均开启 `autoRetry`）；`AnimePlayer` 同一时刻只挂一个 `<track>` 防多轨叠字，字号通过动态 `<style>` 规则控 `video::cue`（`60/80/100/120%`）。
- **管理后台 `/admin`**：5 个 Tab（数据看板 / 用户管理 / AI 会话审阅 / 埋点明细 / 系统状态与配置）。用户状态列看 `disabled_at` 而非在线位 `status`；对自己行禁用封禁/改角色/删除；删号确认框保持纯文本，不启用 `dangerouslyUseHTMLString`。
- **图表（ECharts）**：只在 `src/utils/echarts.ts` 注册组件；配色统一走 `composables/useChartTheme.ts`（`MutationObserver` 监听 `<html data-theme>` 读 CSS 变量）；`AppChart.vue` 使用 `notMerge: true` + `ResizeObserver`。
- **`AiFab`**：仅在非 `/ai`、非 `/room`、非 `/vod/:seasonId` 页面显示；与 `/ai` 共享 `ai` store，关闭抽屉**不**调用 `stop()`；位移/缩放拆为独立 `translate`/`scale` 属性；音效播放失败静默吞掉。

### 6. 埋点（`utils/track.ts` + `v-track` + `constants/track-events.ts`）

- 点击 `v-track`、曝光 `v-track.view`、单次 `.once`、非 DOM 调 `track()`；攒批 20 条/5s + `fetch(keepalive)`，独立于业务 axios 且吞异常。新增事件须同步 `constants/track-events.ts` 中文映射。
- ⚠️ **`v-track` 必须注册在捕获阶段（`capture: true`）**：冒泡阶段若 Vue `@click` 微任务重渲染卸载节点，监听会被摘除导致埋点静默丢失。
- ⚠️ **勿将业务开关做成 `@click` 回调参数**：`@click="onSearch"` 会把 `MouseEvent` 传入首参导致默认 `false` 变真值并跳过埋点（如 `search.submit`），应拆成独立函数。

## 环境变量

定义于 `.env.development` / `.env.production`：`VITE_SERVE_URL`（dev 为 `http://localhost:3000`，**prod 刻意留空走同源**）、`VITE_BASE_URL`、`VITE_BASE_API`（`/api`）、`VITE_TIME_OUT`（`10000`）。
