---
name: ship-code
description: >
  AI_Teams 工作区提交流水线：CR → TS 校验 → build → 本地 commit（push 需用户确认）。
  每完成一个开发/修改步骤并验收通过后，或用户说「提交代码」「提交并 push」「前后端提交」时必须使用。
  默认仅本地 commit，仅当用户明确确认没问题或要求推送时再执行 git push。
  仓库：anime-chat 单仓（client/ + server/ + docs/）一次提交；anime-ai 独立仓单独提交；禁止 Claude commit 元数据。
---

# AI_Teams 提交流水线

本文件是本工作区的完整规范；验证细节见 `docs/COGNITION_SYNC.md` §8–§9。
技能库位置：`anime-chat/skills/`（与 `docs/` 同级）。

## 仓库路径

| 仓 | 路径 | lint | type-check / test | build |
|----|------|------|-------------------|-------|
| 前端 | `anime-chat/client/` | `pnpm exec lint-staged`（或 `pnpm lint`） | `pnpm type-check` | `pnpm build`（或 `pnpm build-only`） |
| 后端 | `anime-chat/server/` | `pnpm run lint` | `pnpm exec tsc --noEmit -p tsconfig.build.json && CI=true pnpm test` | `pnpm run build` |
| AI | `anime-ai/` | — | `mvn -q -B clean compile && mvn test` | `mvn -B package -DskipTests` |

## 顺序

1. **分支与工作区检查**：核对 `git branch --show-current`、`git status`、`git diff`
   - 严禁直接在 `main` / `master` 开发或提交未验证代码；确认按任务性质位于正确分支（`feature/*` 基于 `develop`，`hotfix/*` 基于 `main` / `master`；完整分支流转见 `docs/COGNITION_SYNC.md` §9）
   - 排除 `.env*`、密钥、用户有意删除项与无关未跟踪文件
2. **CR** 阻断项必须先修
3. **eslint / prettier**（前端优先 lint-staged；hook 不可靠时显式跑）
4. type-check（exit 0）
5. build（exit 0）
6. `git add <paths>`（显式指定路径，避免 `git add .` 误带无关改动或根目录空锁文件）→ `git commit -m "<emoji><type>(<scope>): <中文标题>" -m "<分模块详细变更正文>"`（无 Claude/AI trailer）
7. 合并与推送（**需等用户确认没问题后再执行**；`hotfix/*` 须同步回并 `main`/`master`、`develop`、`test`/`pre`，避免后续发布导致修复回退）
8. 汇报表格 + CR 摘要

## 本地约束

- 默认先本地 commit 并汇报改动与验收结果，等用户确认无误后再 push
- 不擅自 `git restore` 用户主动删除或修改的文件
- **anime-chat 是单仓**：`client/`、`server/`、`docs/` 一条 commit、一次 push；`anime-ai` 单独一条
- 前端 husky：`chmod +x .husky/pre-commit .husky/commit-msg`；lint-staged 只处理暂存文件（`eslint --fix` / `prettier --write`，勿写死整仓 glob）
