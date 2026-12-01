# 管理员功能路线与设计依据

> 状态：**P0 / P1 / P2 主体与系统健康面板均已上线**（截至 2026-11-29）。
> 接口路径、字段、鉴权顺序、封禁拦截、级联删号与审计契约统一见 [`api-contract.md`](./api-contract.md) §5、§7，本文只保留**路线状态、设计依据、不做清单与待触发项**。

## 1. 实施状态

| 阶段 | 模块 | 状态 | 关键落点 |
| --- | --- | --- | --- |
| P0 | 公共底座（`RootGuard` + `admin_audit_log`） | ✅ | 统一 `@UseGuards(AuthGuard('jwt'), RootGuard)` 替代分散的 `assertRoot`；业务改写与审计同事务 |
| P0 | 封禁即时失效 & 删号级联清理 | ✅ | `user.disabled_at` 三处拦截（无黑名单）；`AccountCleanupService.purge` 统一用户自删与管理删号 |
| P0 | 安全收口（删 `GET /api/user` & 停用番剧接口） | ✅ | 删除无分页全表枚举与零守卫的 `AnimeController`/`AnimeService` 脚手架桩（保留 `Anime` 实体供 deprecated `addGroup` 兼容） |
| P1 | 用户管理 & 审计查看 | ✅ | 分页/搜索（`!` 转义 LIKE）/ 封禁 / 改角色 / 重置密码 / 级联删号 / 审计记录 |
| P1 | AI 会话审阅 | ✅ | 游标分页、列表不回标题原文、单会话读取写 `ai.read` 审计、只读无全文检索 |
| P1 | 埋点明细与 CSV 导出 | ✅ | 按 `id` 游标分页（不回 total）、补 `IDX_track_event_time`、流式导出（UTF-8 BOM + 公式注入防护 + ≤50000 行 / ≤31 天） |
| P2 | 系统配置白名单热改 | ✅ | `system_config` 表 + `/api/admin/config`，仅开放 `ai.enabled` / `ai.dailyQuota` / `ai.historyWindow` / `qb.enabled` |
| P2 | 系统健康与资源监控 | ✅ | `GET /api/health`（公开探活）+ `GET /api/admin/system/health`（磁盘/内存/目录/AI/qB/在线数）+ `/admin` 监控面板 |
| 待触发 | 物化汇总表 / 会话 TTL / RBAC 拆分 | ⏸️ | 见 §3 触发条件，未达条件前不提前优化 |

## 2. 关键设计依据与「不建议做什么」

> 核心原则：**权限判定只在后端**。`/admin` 路由刻意无前端守卫，隐藏入口只是体验；真实边界在后端 `AuthGuard('jwt'), RootGuard`（顺序不可反）。

| 不做 / 禁区 | 原因 |
| --- | --- |
| 把 `role` 加进 `UpdateUserDto` | `PATCH /api/user/:id` 允许「本人或 root」，加进去等于全员可自我提权（已有编译期类型断言守住） |
| 复用 `user.status` 当封禁位 | `status` 是登录/退出在线状态，混用会把「离线」显示成「被封」 |
| 为封禁引入 accessToken 黑名单 | `JwtStrategy.validate` 本就每请求查库，顺带校验 `disabled_at` 即可零成本即时失效 |
| 把管理审计写进 `track_event` | 埋点故意吞异常，审计必须失败即阻断（同事务）；保留期与检索维度也完全不同 |
| 给 `track_event` 加业务专用列 | 通用 JSON 表换扩展性；量级上来后另建物化汇总表，不污染明细表 |
| 明细用 `OFFSET` 深翻 / 导出全量读内存 | 大表深翻退化、全量 OOM；统一走 `id` 游标 + 流式写出 + 硬上限 |
| 导出默认带 `props` / 对 `ai_message` 全文检索 | 控制隐私暴露面并避免 `LIKE '%x%'` 全表扫；`includeProps=1` 需显式开启 |
| 把 `DB_PASSWORD`/`JWT_SECRET` 纳入热改白名单 | 改错直接自锁，且进程内多处缓存，热改语义不成立（另：本方案为单实例热改，多实例重启后一致） |
| 需求未证实就建本地番剧 CRUD 界面 | 前端番剧数据全走 Bangumi，本地 `anime` 表 0 行，已先做减法 |

## 3. 待触发项（达到条件再动）

1. **物化汇总表 `track_daily_stat`**：触发条件为**日增事件 > 50 万行**或 **`stats/*` P95 > 1s**。届时按 `(stat_date, event)` 凌晨定时聚合前一日，看板切读汇总表、保留明细表下钻。
2. **AI 会话自动清理 TTL**：为 `ai_conversation` / `ai_message` 增加如 180 天定期清理，降低隐私面与表膨胀。
3. **RBAC 权限位拆分（安全前置条件）**：当前仅有单一 `root` 角色，授予 `root` 即拥有查看所有用户私聊的权力。**向除站长外的其他人授权管理员之前，必须先拆分权限位**（如 `admin:user` / `admin:ai:read` / `admin:config`）。

## 4. 实际代码地图

- **后端（`server/src/`）**：
  - 守卫与清理：`auth/root.guard.ts`、`account/account-cleanup.service.ts`
  - 管理模块：`admin/admin.module.ts`、`admin/admin-audit.service.ts`、`admin/admin-user.{controller,service}.ts`、`admin/admin-review.{controller,service}.ts`、`admin/admin-config.{controller,service}.ts`、`admin/entities/{admin-audit-log,system-config}.entity.ts`、`admin/dto/*`
  - 健康监控：`health/health.{controller,service,module}.ts`
- **前端（`client/src/`）**：
  - `api/admin.ts`、`views/admin/Admin.vue`（5 个 Tab：数据看板 / 用户管理 / AI 会话审阅 / 埋点明细 / 系统状态与配置）、`stores/modules/route.ts`（`routeList` 消费处须包 `computed`）
- **自动化验证**：`server/scripts/admin-e2e.mjs`（59 项断言）与后端 Jest 单测（`root.guard.spec.ts`、`admin-config.service.spec.ts`、`health.service.spec.ts`），详见 [`COGNITION_SYNC.md`](./COGNITION_SYNC.md) §8。
