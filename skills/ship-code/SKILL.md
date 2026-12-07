---
name: ship-code
description: >
  AI_Teams 工作区提交流水线：分支检查 → CR → 静态检查/单测 → build → 本地 commit（push 需用户确认）。
  每完成一个开发/修改步骤并验收通过后，或用户说「提交代码」「提交并 push」「前后端提交」时使用。
  默认仅本地 commit，待用户确认后再执行合并与 git push。
---

# AI_Teams 提交流水线

> 本文件只写**提交执行步骤与校验命令**；分支流转、提交格式与 AI 检查清单以唯一规范源 [`docs/COGNITION_SYNC.md`](../../docs/COGNITION_SYNC.md) §8–§9 为准。

## 校验命令

| 仓 | 路径 | lint | type-check / test | build |
| --- | --- | --- | --- | --- |
| 前端 | `anime-chat/client/` | `pnpm exec lint-staged`（或 `pnpm lint`） | `pnpm type-check` | `pnpm build`（或 `pnpm build-only`） |
| 后端 | `anime-chat/server/` | `pnpm run lint` | `pnpm exec tsc --noEmit -p tsconfig.build.json && CI=true pnpm test` | `pnpm run build` |
| AI | `anime-ai/` | — | `mvn -q -B clean compile && mvn test` | `mvn -B package -DskipTests` |

## 执行顺序

1. **分支与工作区检查**：跑 `git branch --show-current`、`git status`、`git diff`
   - 按 `docs/COGNITION_SYNC.md` §9 核对当前分支合规（严禁在 `main`/`master` 直接提交未验证改动）
   - 排除 `.env*`、密钥、用户有意删除项与无关未跟踪文件（如仓库根空 `pnpm-lock.yaml`）
2. **CR**：阻断项必须先修再进入下一步
3. **lint / prettier**：前端优先 `lint-staged`（hook 不可靠时显式跑）；后端跑 `pnpm run lint` 与 `prettier --check`
4. **type-check & 单元测试**（全部 exit 0）
5. **build**（exit 0）
6. **本地提交**：`git add <paths>`（显式指定路径，勿盲目 `git add .`）→ `git commit -m "<emoji><type>(<scope>): <中文标题>" -m "<分模块详细变更正文>"`（格式与正文要求见 `docs/COGNITION_SYNC.md` §9.3）
7. **合并与推送**：汇报验收结果与改动摘要，**待用户确认后再按 `docs/COGNITION_SYNC.md` §9.2 执行合并（含 `hotfix/*` 多分支同步回并）与 `git push`**

## 执行细节提醒

- 不擅自 `git restore` 用户主动删除或修改的文件
- `anime-chat` 单仓（`client/`、`server/`、`docs/`、`skills/`）一次提交；`anime-ai` 独立仓单独提交
- 前端 husky 若失效：`chmod +x .husky/pre-commit .husky/commit-msg`；`lint-staged` 仅处理暂存文件，勿改写为整仓 glob
