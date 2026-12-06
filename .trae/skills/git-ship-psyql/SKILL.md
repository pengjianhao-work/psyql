---
name: git-ship-psyql
description: 把 psyql 仓库改动安全送到 main，固化本仓库的代理确认、弹窗超时回退与运行时数据排除规则。用户要求提交、推送、合并代码或说按此执行时使用。仅适用于本工作区，不要用于纯本地修改或 force push。
---

# Git Ship Workflow（psyql）

把改动从工作区提交到分支、快进合并到 main 并推送，全程可回滚、每步可观测。本仓库（github.com/pengjianhao-work/psyql）有特定环境约束，务必遵守。

## 0. 铁律

- 提交或合并到 main 前，先展示 diff 与候选提交信息，拿到用户显式确认才执行。
- 只 `git add` 明确指定的文件，禁止 `git add -A`、`git add .`。
- 禁止 `git push --force`、`git reset --hard`、`git clean -f` 等破坏性操作，除非用户明确要求。
- git 命令永远加 `--no-pager`（或先 `$env:GIT_PAGER = "cat"`），防分页挂起。
- PowerShell 5 不支持 `&&` 或 `||`；顺序执行用 `;`，条件执行用 `if ($LASTEXITCODE -eq 0) { ... }`。
- 不把运行时数据提交进 git，见第 6 节排除清单。

## 1. 环境定位（每会话先确认）

- 仓库克隆根：`d:\Users\Administrator\Documents\GitHub\psyql\psyql\psyql`，所有 git 命令在此目录执行（用工具的 `cwd` 参数，不要 cd）。
- 后端代码在 `PsyQA/` 子目录；单测/类型检查在 `PsyQA/` 下执行，git 命令仍在仓库根执行。
- 推送代理：仓库本地已配 `git config http.proxy http://127.0.0.1:7890` 和 `https.proxy`。若 push 报连接失败，先 `git config --local --get http.proxy` 确认，缺失则设置后重试。
- 演示账号、API Key 等敏感信息不要写进提交信息或新文档。

## 2. 提交到分支

1. `git branch --show-current` 与 `git --no-pager status --short` 确认起点和未提交改动。
2. 从 main 切新分支：`git switch -c <branch>`（改动会随分支带走，不需先 stash）。**用 `git switch`，不要用 `git checkout`**——后者常触发工具确认弹窗超时被拒。
3. 精确暂存：`git add <file1> <file2> ...`。
4. 展示 `git --no-pager diff --cached` 和候选提交信息给用户确认。
5. 提交：`git commit -m "type(scope): 摘要" -m "正文行1" -m "正文行2"`（中文 message，多行用多个 `-m`）。
6. 推送：`git push -u origin <branch>`。

## 3. 合并到 main（需用户再次确认）

1. `git fetch origin` 刷新远端引用（`2>&1 | Out-Null` 吞掉噪声）。
2. 验证干净快进：`git --no-pager rev-list --left-right --count origin/main...<branch>`，输出应为 `0\t<N>`（main 落后 N、领先 0）。若领先数非 0，停下报告分叉原因，不要强合。
3. 本地 main 落后 origin/main 时，先 `git switch main; git merge --ff-only origin/main` 更新本地 main，再回功能分支 `git merge main` 解决冲突（**不要用 rebase**，rebase 弹窗会超时被拒且易丢改动；`git merge main` 效果等价，main 仍可快进）。
4. `git switch main`。
5. `git merge --ff-only <branch>`（非破坏，无法快进会拒绝）。
6. `if ($LASTEXITCODE -eq 0) { git push origin main }`。
7. 验证：`git fetch origin; git rev-parse origin/main` 应等于新提交 SHA；`git --no-pager log --oneline -N origin/main` 确认历史。

## 4. 弹窗超时回退

TRAE 的工具确认弹窗对 git 命令常超时自动拒绝：

- 命令报 `tool confirmation timed out, auto rejected` 时，不要假设未执行。先查实际状态：`git status --short`、`git branch --show-current`、`git --no-pager log -1`（fetch 可能已跑完，switch 可能已切分支）。
- 确认缺失的步骤后，分步重试；一次 Shell 调用只放依赖链短的几步，降低超时概率。
- 若连续重试仍被拒，给用户一段可直接粘贴的 PowerShell 命令块手动执行，并提示在弹窗点「允许」。

### 已验证的经验（2026-12-06，提交 eb1e7385 时踩到）

- 把 `git switch -c <branch>; git commit -m ... ; git log -1` 串在**一条** Shell 调用里 → 弹窗超时被整条拒绝，三件事一件都没做。
- 拆成「单独 `git switch -c <branch>`」+「单独 `git commit ...`」两次调用 → 均一次通过。
- 结论：`switch -c` 与 `commit` 这类各自需要一次确认的操作**不要合并到同一调用**；合并操作（`switch main`、`merge --ff-only`、`push`）同理，能拆就拆。
- 回退后务必先查状态再重试，避免重复提交或重复建分支（分支已存在时 `switch -c` 会报错，改用 `switch <branch>`）。

## 5. PowerShell 噪声判定

- 用 `npm.cmd` 不用 `npm`（`npm.ps1` 会被执行策略拦截）。
- git 的远端 stderr 会被 PowerShell 渲染成 `CLIXML` / `RemoteException` 红色错误块，**不是真正失败**。看其中的实质行判断：出现 `[new branch]`、`main -> main`、`Updating <old>..<new>`、`Fast-forward` 即为成功。
- 中文或 JSON 乱码时用 `npm.cmd` 或 `[System.Text.Encoding]::UTF8.GetBytes(...)`。

## 6. 绝不提交的文件（保持未跟踪/未暂存）

改完先让人看 diff；以下文件即使出现在 `git status` 里也不 `git add`：

- `*.db*`、`chroma_data`、`qdrant_data`、`user_history`（运行时数据）
- 账号文件、含真实密码的配置
- `PsyQA/server/data/campus_wall/campus_posts.csv`（爬取的真实学生投稿，隐私）
- `PsyQA/vector_db/documents.json`（生成的向量索引）
- `training_data/eval_counsel_*_report.json`（评测产物）
- `training_data/.hf_cache/`（缓存目录）

## 7. 完成报告

给用户：新提交 SHA、当前 main 指向、改动文件清单、关键验证结果（如单测套件/用例数、`tsc --noEmit` 是否通过）。未验证远端 `origin/main` SHA 前不要宣称成功。

## 8. 提交前自检（可选但推荐）

改动后端代码后、提交前可在 `PsyQA/` 下跑：

- 类型检查：`npx tsc --noEmit -p server/tsconfig.json`
- 单测：`npm.cmd run test:server`

改了回答提示词、检索或重排参数后，项目规则要求跑 `npm run eval:ragas`（需 bge-m3:8091 + Qdrant:6333），本机未起服务时注明无法验证。
