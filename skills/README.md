# 技能库（skills/）

工作区可复用的 AI 工作流，随主仓一起版本管理，与 [`../docs/`](../docs/) 同级。
已通过工作区根目录 `.agents/skills.json` 与仓库根目录 [`.agents/skills.json`](../.agents/skills.json) 注册，新开对话时自动发现（渐进式加载，仅注入名称与简介）。

| 技能 | 何时用 | 关键约束 |
| --- | --- | --- |
| [`ship-code`](./ship-code/SKILL.md) | 提交代码 / push / 合入前 CR | 分支合规检查；先本地 commit、确认后 push；`.env*` 不提交 |
| [`docs-maintain`](./docs-maintain/SKILL.md) | 整理文档、更新进度、合并文档 | 同一事实只写一处；进度日期必须更新 |
| [`verify`](./verify/SKILL.md) | 改完代码验收 | 后端单测 + 真实启动 + E2E；UI 真实浏览器验证 |
| [`ai-service`](./ai-service/SKILL.md) | 改 `anime-ai` / SSE / 工具 / RAG | 无状态；`mvn clean test`；SSE 协议同步 |
| [`deploy`](./deploy/SKILL.md) | 发布 / 回滚 / 生产排错 | 生产关闭 `synchronize`；健康检查失败先回滚 |

## 使用方式

- AI 助手按任务自动触发或按需阅读对应 `SKILL.md`；技能只写执行流程与高频坑，具体规范链接到 `../docs/` 对应章节，不复制正文。
- 新增技能：在 `skills/` 下建一个目录一个 `SKILL.md`，frontmatter 的 `name` / `description` 写清触发条件，正文写执行步骤与禁区。
- 技能变更随主仓提交，commit 用 `📝docs(skills)`。
