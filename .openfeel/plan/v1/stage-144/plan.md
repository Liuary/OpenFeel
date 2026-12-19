# v1.6.7-stage-144 计划：发布 v1.6.7（archive merge 批次）

## 目标

把 REQ-087 的 archive merge 能力（本地 `36c581f8` 中已完成、尚未随任何 npm 版本发布）作为 **v1.6.7（patch）** 一次发布批交付，两包 `openfeel` / `openfeel-dsh` lockstep：T1 发布材料（CHANGELOG / docs/releases/v1.6.7.md / docs/VERSIONS.md 中英各 +1 条）→ T2 **用户在外部终端**真实 bump（5 个版本字段：root / dsh / `requiresCli >=1.6.7` / lock 顶层 / `packages[""]`）→ T3 全门禁 G1–G8 → T4 独立复核 R1–R7 → T5 提交恰 6 个文件 + 用户推送 master → T6 CI 自动发布两包并核验 npm latest=1.6.7、gitHead=发布提交 → T7 Feel 侧归档 v1.6.7 分片收尾。只发 REQ-087 这一批，不夹带 backlog、不改功能代码。需求级细节见 `.openfeel/plan/reqs/REQ-088.plan.md`（同时参考 REQ-087 正文与计划）。

## 前置事实（锚点以实际为准）

- 需求：REQ-088（`in_progress`）为本阶段主需求，REQ-087 已 done 并关联本阶段；阶段 `v1.6.7-stage-144` 现处于 `scheme_passed`（本计划落盘后由 lead 推进 `exec_running`）。
- 已发布：npm `openfeel@1.6.6` / `openfeel-dsh@1.6.6`，gitHead `ab20eb1c`；本地 HEAD `36c581f8`（`chore: 阶段归档 v1.6.10-stage-143`，内含 REQ-087：`src/core/flow-archive/archive-merge.ts`、`src/commands/archive.ts`、`dsh/lib/tools` 的 `feel_archive action=merge`、`ARCHIVE_SHARD_CORRUPT` / `ARCHIVE_ID_CONFLICT` 新错误码、文档 / 测试 / i18n / .openfeel 归档状态），领先 origin/master 1 个提交、未推送。
- 本地版本字段实测：`package.json` 1.6.6、`dsh/package.json` 1.6.6、`openfeel.requiresCli` `>=1.6.6`、`package-lock.json` 两处 1.6.6。
- `flow-archive/` 实测最大分片为 `v1.6.6.json`（v1.6.7–v1.6.9 已并入；无 v1.6.7 / v1.6.10 分片），故 bump 基线 = v1.6.6 → 目标 1.6.7；**发布后必须归档出 `v1.6.7.json`**，否则下次 `--bump patch` 仍以 1.6.6 为基线而得 `no-op: already 1.6.7`。
- 工作区已有未提交运行态：`.openfeel/flow.json`、`flow.json.bak`、`metrics.json`、`dev/dispatch.jsonl`、未跟踪 checkpoints / `plan/v1/stage-144/` / `requirements/REQ-088.md` / plans —— **不属于发布提交**。
- git 身份 `Liuary <Liuary@163.com>`；远端 `origin https://github.com/Liuary/OpenFeel.git`；本地 `origin/master` 引用可能不存在，核验用 `git ls-remote origin refs/heads/master` 或 `git fetch origin master` 后的 `FETCH_HEAD`。
- 事实来源（材料只照这些写，不编造）：`docs/commands.md`:116–119、927–942；`docs/json-contract.md`:7、75–76、208、247、608–612；`dsh/ADAPTER.md`:330；`src/core/errors.ts`；REQ-087 正文。
- CI（`.github/workflows/ci.yml`）：push `master` → `build-and-test`（Node 20.x、22.x）→ `publish`（ubuntu-latest、Node 24.x、needs build-and-test、`if: github.ref == 'refs/heads/master'`、OIDC Trusted Publisher）：`changed = local openfeel.version ≠ npm view openfeel version`、`dsh_changed = local dsh.version ≠ npm view openfeel-dsh version`，各自 `npm publish --access public` / `npm publish ./dsh --access public`（dsh 发布前若远端已同版本则 skipping 幂等退出）。
- `docs/releases/v1.6.10.md` 是阶段 `v1.6.10-stage-143` 归档自动生成的草稿产物，不是版本，不修改、不当发布说明；归档官生成 `docs/releases/<version>.md` 缺省不覆盖已有文件（`--force` 才覆盖）。

## 串行顺序（S0–S7，前置未过不进下一步）

- **S0 计划与相位**：`.openfeel/plan/reqs/REQ-088.plan.md` + 本计划落盘 → lead 走 `feel_flow advance` 从 `scheme_passed` → `exec_running`（STAGE_PLAN_GATE 满足）。owner：planner（写计划）/ lead（相位、feel_* 记账）。只写计划文件，不动代码 / 版本 / 状态文件。
- **S1 = T1 发布材料**（owner：executor）。**允许写仅 3 个文件**：`CHANGELOG.md`、`docs/releases/v1.6.7.md`（新建）、`docs/VERSIONS.md`；禁止改版本字段 / package*.json / src / tests / dsh/lib / i18n / 历史条目 / v1.6.10.md / `.openfeel/**`。
  - (a) `CHANGELOG.md` 顶部（`## [1.6.6] - 2026-12-15` 前）新增标题逐字 `## [1.6.7] - 2026-12-19` 的段落（Added / Changed / Notes，Keep a Changelog 风格，带真实阶段标签与经核实的短哈希，不预写发布提交哈希），旧条目一行不动。
  - (b) 新建 `docs/releases/v1.6.7.md`：来源 REQ-087、五个要点、契约变化、升级注意（真实 merge 会删源分片、先 `--dry-run`、需重启宿主、patch 无破坏性变更）、用法示例从 `docs/commands.md` 原样摘录；写明 1.6.7–1.6.9 只是本地历史分片、从未发布 npm，本次发布 openfeel@1.6.7 / openfeel-dsh@1.6.7。
  - (c) `docs/VERSIONS.md`：`## v1.6.6` 节前插入 `## v1.6.7 — archive merge：…`；`## English highlights` 的 `- **v1.6.6**` 前插入 `- **v1.6.7** — …`；各恰好 1 条，历史条目不动；不写测试计数 / 内部审查编号。
  - 必须覆盖的 5 个事实要点：① 新 CLI `openfeel archive merge <from...> --into <version> [--dry-run] --json`（合并 stages / requirements / reviews / log，更新 `meta.archived_versions`，删源分片，flow log 追加 `archive_merge`，写序 remove/addArchivedVersion → appendLog → save() → 写目标分片 → 删源分片）；② `--dry-run` 零写盘（`dryRun:true, removed:[]`）+ `--json` 出口 **#55**、6 键固定序 `schemaVersion,into,from,dryRun,counts,removed`、counts 键序 `stages,reviews,log,requirements`、JSON 契约 **54/55 → 55/56**；③ 拒绝 envelope + exit 1 + 零写盘：`INVALID_ARGUMENT` → `NO_INIT` → `ARCHIVE_NOT_FOUND` → `ARCHIVE_SHARD_CORRUPT` → `ARCHIVE_ID_CONFLICT`；新增错误码两行 `ARCHIVE_SHARD_CORRUPT` / `ARCHIVE_ID_CONFLICT`，错误码表 **26 → 28 行**；写盘失败：save 并发 exit 2、`ARCHIVE_WRITE_FAILED` exit 3（含恢复）；④ DSH `feel_archive action=merge`（参数 `from` / `into`、复用 `dry_run`），**工具数仍 15**，需重启宿主；⑤ 本仓已把 v1.6.7–v1.6.9 分片并入 v1.6.6：只剩 v1.6.6 分片、meta 去掉 1.6.7–1.6.9、REQ-075..081 一条不丢（stage 保留历史名）。
  - S1 自检：`git diff HEAD -- CHANGELOG.md docs/VERSIONS.md` 只有顶部新增；三份材料覆盖上述关键词与计数；注意 S1 完成到 S2 完成前 CHANGELOG 顶部 1.6.7 与 package 1.6.6 的不一致是预期短暂中间态，全量门禁只在 S2 后跑。
- **S2 = T2 用户外部终端真实 bump**（owner：**user**；lead 转达与验收；**禁止任何 agent 执行真实 bump 或手工等价改版本字段**）。用户在仓库根外部终端执行：
  - `npm run release -- --bump patch --confirm`（或 `node scripts/release.mjs --bump patch --confirm`）；patch 不需 `--reason`；不加 `--confirm-twice` / `--publish` / `--push` / `--tag` / `--commit-archive`。
  - 预演（agent 可跑，只读零写盘）：`node scripts/release.mjs --dry-run --bump patch` → exit 0，含 `版本：1.6.6 → 1.6.7（patch；基线 1.6.6）`、批次清单含 REQ-087、`改动文件null（dry-run）`。
  - 成功回显（exit 0）：`版本：1.6.6 → 1.6.7（patch；基线 1.6.6）` 与 `✓ bump 1.6.6 → 1.6.7（patch）：已写 package.json / dsh/package.json / package-lock.json`；脚本不提交、不 push、不发布、不打 tag。
  - 冷却门：1.6.6 发布于 2026-12-15，今天 2026-12-19 已 >24h；若仍报 `<24h` 硬拒 → 停，回报 lead，不绕过。
  - S2 验收（executor 只读核对）：5 字段 `1.6.7 / 1.6.7 / >=1.6.7 / 1.6.7 / 1.6.7`；`git diff -- package.json dsh/package.json package-lock.json` 仅这 5 处值变化（`adapter` 在 `requiresCli` 前、lock 依赖树不变）。
  - 失败：未写盘就停、回报；写到一半失败（脚本无事务回滚）由用户 `git checkout -- package.json dsh/package.json package-lock.json` 还原后重跑，不要只重跑（会 `no-op: already 1.6.7` 留下半成品）；agent 不代为还原 / 改版本字段。
- **S3 = T3 全门禁 G1–G8**（owner：executor 执行并留原始回显 / exit code；tester 独立复跑并出证据；均只读 + 构建自身产物，**不改源码 / 文档 / 版本字段 / `.openfeel/**`**）。在仓库根依次跑：
  - G1 `npx vitest run --maxWorkers=4` → exit 0，全部文件 / 用例通过，记录实测数字（`test/core/dsh-guard-suite.test.ts` 包 guard 套件 timeout 120s，耗时数分钟须等完）。
  - G2 `node dsh/test/guard.js` → exit 0，尾部「通过 X / Y」且 X === Y。
  - G3 `npx tsc --noEmit` → exit 0。
  - G4 `node bin/openfeel.js lint i18n` → exit 0（记录实测键数）。
  - G5 `node bin/openfeel.js flow health --json` → exit 0，健康检查全通过；流程类告警只回报 lead 经 feel 流程处置，不手改 flow.json / status.md。
  - G6 `npm run build` → exit 0。
  - G7 `node scripts/release.mjs --dry-run --bump patch` → exit 0，回显 `no-op: already 1.6.7（0 文件写入）`。
  - G8 `node scripts/release.mjs --dry-run`（完整六步链预演，零写盘零 git）→ exit 0：version 一致（root / dsh / `requiresCli >=1.6.7` / CHANGELOG 顶部 1.6.7）、build 成功、publish 为双包 `npm publish --dry-run` 无 failed（publishMode=dry-run）、market / archive-commit / tag / push 为 planned；若被 guard 误拒，回报 lead 裁决，不绕过（G7 仍是必须项）。
  - 附只读断言：`git diff --name-only HEAD -- ':!.openfeel'` 与未跟踪项核对发布相关改动恰为 6 文件；无 src / dsh/lib / test / i18n 改动。
  - 任一条红：不修、不提交、不推送，回报 lead 按需求计划 §5-F3 处置。
- **S4 = T4 独立复核 R1–R7**（owner：reviewer，**只读不写任何文件**；lead 记账 review / REV）。输入：三份材料 + S2 回显 + S3 证据。
  - R1 CHANGELOG 标题逐字 `## [1.6.7] - 2026-12-19`、紧邻 1.6.6、旧条目零改动、五要点与源码 / 文档事实一致、无编造。
  - R2 `docs/releases/v1.6.7.md` 完整、用法与 `docs/commands.md` 一致、未把 1.6.7–1.6.9 说成已发布、未动 v1.6.10.md。
  - R3 VERSIONS 中英各恰 +1 条 1.6.7、位于 1.6.6 之前、历史逐行未动、事实一致。
  - R4 5 字段实测正确、diff 仅 5 处、键序正确、G7 no-op。
  - R5 逐条核对 G1–G8 命令 / exit code / 判据；reviewer 亲自只读重跑至少 G2、G7、G8（建议另含 G3 / G4 / G5），与 executor / tester 一致；任一失败即 blocking。
  - R6 范围洁净：发布相关改动恰 6 文件，无源码 / 其它 docs 改动，`.openfeel/**` / dist / 临时日志未进暂存与提交；若已提交，`git show --stat --oneline HEAD` 恰 6 文件。
  - R7 反向验证：R7-1 每条发布说明断言映射到 `src` / `test` / `docs` / `dsh` 可核实证据，映射不到即 fail；R7-2 材料无把旧计数（#54 / 26 行 / 工具 16）当现状的残留；R7-3 核对 `checkVersionConsistency` 与 `test/core/release-metadata.test.ts` 确实覆盖 5 字段 + CHANGELOG 顶部（如需实证只在系统临时目录副本做，不改工作区）；R7-4 `node bin/openfeel.js archive merge --help` 含 `<from...>` / `--into` / `--dry-run` / `--json`，发布前 `npm view openfeel version` / `openfeel-dsh version` 仍为 1.6.6。
  - 结论 pass → 回报 lead；fail → 列 blocking 与归属，lead 决定退 executor 修（仅允许范围）后重跑 S3 相关门禁并重新复核，不得带病提交推送。
- **S5 = T5 提交与推送 master**（T5a owner：executor；T5b owner：**user 外部终端**，或用户明确授权 lead 代推并在派发记录注明）。
  - 策略：**单一发布提交**，恰含 6 文件：`CHANGELOG.md`、`docs/releases/v1.6.7.md`、`docs/VERSIONS.md`、`package.json`、`dsh/package.json`、`package-lock.json`（版本一致性要求 CHANGELOG 1.6.7 与版本字段同体；功能代码已在前一提交 `36c581f8`，不改写 / 不 squash / 不 amend）。
  - T5a（仅在 S3 全绿且 S4 pass 后，lead 放行）：`git add -- CHANGELOG.md docs/releases/v1.6.7.md docs/VERSIONS.md package.json dsh/package.json package-lock.json` → `git diff --cached --name-only` 恰 6 文件 → `git commit -m "chore: 发布 1.6.7（archive merge 批次）"`（作者 Liuary <Liuary@163.com>，不 `--no-verify`；被 guard / 相位拒则 lead 走流程不绕过）→ `git show --stat --oneline HEAD` 只列 6 文件。`.openfeel/**` 运行态、dist 不暂存不提交；不 `git add -A` / `git add .`。
  - T5b：用户确认 `git log --oneline -2` 为发布提交 + `36c581f8`、`git ls-remote origin refs/heads/master` 为 `ab20eb1c…`（fast-forward）后执行 `git push origin master`；推后 `git ls-remote origin refs/heads/master` == 本地 `git rev-parse HEAD`。禁止 force / `--tags` / 推其它分支 / 打 tag / 手动 publish。push 成功即触发 CI，**此点起不可逆**。
- **S6 = T6 CI / npm 核验**（owner：tester 只读执行并回报；lead 汇总并裁决异常）。
  - 远端：`git ls-remote origin refs/heads/master` == `git rev-parse HEAD` == 发布提交完整 SHA。
  - CI：`gh run list --workflow=ci.yml --branch master --limit 3 --json databaseId,headSha,status,conclusion,url,displayTitle` → 发布提交 SHA 的运行 `completed / success`；`gh run view <id> --json jobs,conclusion,url` → build-and-test（20.x、22.x）与 publish 均 success；记录 run URL `https://github.com/Liuary/OpenFeel/actions/runs/<id>`；publish 日志 `changed=true`、`dsh_changed=true` 且发布步骤实际执行。`gh` 不可用则用 GitHub API / 页面并注明来源。
  - npm（可稍候重试，不重复推送）：`npm view openfeel version dist-tags.latest` → `1.6.7` / `1.6.7`；`npm view openfeel@1.6.7 gitHead` → 发布提交完整 40 位 SHA；`npm view openfeel-dsh version dist-tags.latest` → `1.6.7` / `1.6.7`；`npm view openfeel-dsh@1.6.7 gitHead openfeel.requiresCli` → 发布提交 SHA、`>=1.6.7`；两包 `versions --json` 含 1.6.7 且 1.6.6 仍在。
  - 烟测（可选推荐，不写仓库不全局安装）：`npx -y openfeel@1.6.7 --version` → 1.6.7；`npx -y openfeel@1.6.7 archive merge --help` 含 `--into` / `--dry-run` / `--json`；或系统临时目录 `npm pack openfeel@1.6.7` / `openfeel-dsh@1.6.7` 核对版本与内容。
  - 异常排查（tester 只读定位，处置 lead / user 决定）：publish skipped → 查推送分支是否 master、远端两 package.json 是否 1.6.7、npm 是否已 1.6.7；build-and-test Linux 差异失败 → publish 不执行、npm 仍 1.6.6，lead 开修复任务（新提交不改版本）→ 重跑 G1–G8 → 用户 push 修复提交；OIDC / Trusted Publisher 失败 → 查仓库 / npm 配置，**不手动 publish**（人工兜底只由用户在外部终端执行并记录原因）；openfeel 已发 / dsh 失败 → GitHub Re-run failed jobs（`gh run rerun <id> --failed`），openfeel 重跑 `changed=false` 自动跳过，不需新提交；`EPUBLISHCONFLICT` / 1.6.7 已存在 → 先核对已存在版本 gitHead 是否等于发布提交，不 unpublish、不擅自 bump 下一版本，停并回报 lead / user 决策。
- **S7 = T7 发布后收尾**（owner：**lead**，Feel 侧只经 `feel_*` / 官方归档流程；不手改 flow.json / status.md / flow-archive）。
  - Feel 记账：记录 REQ-088（及 REQ-087）的独立 review 与 verification 证据（T3 门禁 + T6 CI URL、npm view 输出）；`done` 门要求 review.result=pass 且 verification.result=pass；`feel_stage verify`（archiving 相位，result=pass 且关联需求全部 done）；`feel_dispatch action=finish` 闭合各派发（summary 首行 `done:` / `failed:` / `blocked:`）。
  - **归档 v1.6.7 分片（必须）**：走官方归档流程把 `v1.6.7-stage-144`（及关联已完成需求 REQ-087、REQ-088）归档为 `.openfeel/flow-archive/v1.6.7.json`，`meta.archived_versions` 含 v1.6.7（仍含 v1.6.6）；归档官对已存在的 `docs/releases/v1.6.7.md` 缺省不覆盖，**不得 `--force`**；若回显显示将覆盖，停并回报。归档产生的运行态 / 归档文件 / 可能新增 docs 变更由 lead 另行按仓库惯例提交（`chore: 阶段归档 …` / `chore: 提交运行态账本`），**不混入发布提交**；后续提交若被推送，因版本等于 npm 版本 CI publish 会跳过（预期）。
  - dev 账本：`feel_dev action=status` → 需要时 `feel_dev action=sync`（只由 lead，不进发布提交）。
  - S7 完成判据：REQ-088 / REQ-087 证据齐、阶段 done；`flow-archive/v1.6.7.json` 存在且 meta 含 v1.6.7；`feel_archive list` 显示 v1.6.7；`node bin/openfeel.js flow health --json` 全 pass；`feel_dev action=status` 无需 sync；`node scripts/release.mjs --dry-run --bump patch` 零写盘预演基线为 v1.6.7、目标 1.6.8（归档生效旁证）。

## 并行性

- 本阶段为**单一发布流水线**，S0 → S1 → S2 → S3 → S4 → S5 → S6 → S7 基本串行：S2 用户 bump 依赖 S1 材料落盘；S3 全门禁依赖 S2 后版本与 CHANGELOG 一致；S4 复核依赖 S1–S3 证据；S5 提交依赖 S3 全绿 + S4 pass；S6 依赖 S5 推送；S7 依赖 S6 两包发布核验通过。
- 可并行的只读工作：S3 的 tester 独立复跑 / 证据采集可与 executor 全量门禁并行（互不写文件；均不改工作区受控文件，构建产物除外——建议 `npm run build` 等写产物命令仍只由一方执行，避免同时写 dist）；S4 reviewer 的只读抽检可与 tester 核验准备并行，但结论必须在 S5 提交前给出。
- 串行约束（禁止并行）：不得在 S2 bump 前跑全量门禁并当作发布门禁结论（中间态版本不一致）；不得在 S3 全绿 + S4 pass 前提交；不得在提交前 push；T1 材料、T2 bump、T5a 提交、T5b push 为单一写者，不拆给多方并行写。

## 允许写范围与硬边界

| 项 | owner | 允许写 | 禁止 |
|---|---|---|---|
| S1 材料 | executor | 仅 `CHANGELOG.md`、`docs/releases/v1.6.7.md`（新建）、`docs/VERSIONS.md` | 版本字段 / package*.json / src / dsh/lib / tests / i18n / 历史条目 / v1.6.10.md / `.openfeel/**` |
| S2 bump | **user（外部终端）** | 仅由 `release.mjs --bump patch --confirm` 写 `package.json`、`dsh/package.json`、`package-lock.json` 的 5 个版本字段 | 任何 agent 执行真实 bump 或手工 / 脚本等价改版本字段；`--confirm-twice` / `--publish` / `--push` / `--tag` / `--commit-archive` |
| S3 门禁 | executor / tester | 只读验证 + 构建 / 测试自身产物（`npm run build`、vitest 输出） | 改源码 / 文档 / 版本字段 / `.openfeel/**`；失败后自行修 |
| S4 复核 | reviewer | **只读，不写任何文件** | 自行修文件 / 改状态；自我审查 |
| S5a 提交 | executor | `git add` 恰 6 文件 + commit（index / git objects） | `git add -A` / `git add .`；把 `.openfeel/**`、dist、临时文件混入；amend `36c581f8`；`--no-verify` |
| S5b 推送 | **user（外部终端）**（或明确授权 lead） | `git push origin master` | 任何 agent 未经授权 push；force / `--tags` / 打 tag / 推其它分支 |
| S6 核验 | tester | 只读命令（`npm view`、`gh run view`、`ls-remote` / `fetch`、临时目录 `npm pack` 可选） | 手动 publish / unpublish / 打 tag / 推提交 / 改版本 |
| S7 收尾 | lead | `.openfeel/**` 只经 `feel_*` / 官方归档流程；dev 账本经 `feel_dev`；另行提交运行态 | 手改 flow.json / status.md / flow-archive；把收尾运行态混进发布提交；`--force` 覆盖手写发布说明 |

- **agent 不能真实 bump / push / publish**：真实 bump 与 push master 只能由用户在外部终端执行（push 仅在用户明确授权时由 lead 代执行并记账）；agent 只允许 `node scripts/release.mjs --dry-run --bump patch` 预演与只读核验；不打 tag、不手动 `npm publish`、不 force push。
- **只发 REQ-087 批次**：不夹带 backlog、不新增代码 / 测试 / 文档（发布材料只描述 `36c581f8` 里已有事实）；新想法进 backlog。
- **版本字段只在 S2 由用户真实 bump 改动**；S1 只写文档；T1→T2 间的 CHANGELOG / package 版本短暂不一致为预期，不据此误判红灯。
- 不修改历史已发布条目；`docs/releases/v1.6.10.md` 是阶段自动生成物、不是版本、不修改。

## 验收命令与退出码

| 命令 | 期望退出码 / 判据 |
|---|---|
| `node scripts/release.mjs --dry-run --bump patch`（S2 前预演） | exit 0；`版本：1.6.6 → 1.6.7（patch；基线 1.6.6）`、批次含 REQ-087、`改动文件null（dry-run）`；零写盘 |
| `npm run release -- --bump patch --confirm`（**user 外部终端**，S2） | exit 0；`✓ bump 1.6.6 → 1.6.7（patch）：已写 package.json / dsh/package.json / package-lock.json`；5 字段 = `1.6.7 / 1.6.7 / >=1.6.7 / 1.6.7 / 1.6.7` |
| `npx vitest run --maxWorkers=4`（G1） | exit 0；全部通过，记录实测文件 / 用例数 |
| `node dsh/test/guard.js`（G2） | exit 0；尾部通过 X / Y 且 X === Y |
| `npx tsc --noEmit`（G3） | exit 0 |
| `node bin/openfeel.js lint i18n`（G4） | exit 0；记录实测键数 |
| `node bin/openfeel.js flow health --json`（G5） | exit 0；健康检查全通过 |
| `npm run build`（G6） | exit 0 |
| `node scripts/release.mjs --dry-run --bump patch`（G7，bump 后） | exit 0；`no-op: already 1.6.7（0 文件写入）` |
| `node scripts/release.mjs --dry-run`（G8） | exit 0；version 一致、build 成功、publish dry-run 双包无 failed、其余 planned、零写盘零 git |
| `git diff --cached --name-only` / `git show --stat --oneline HEAD`（S5a） | 恰 6 文件：CHANGELOG.md、docs/releases/v1.6.7.md、docs/VERSIONS.md、package.json、dsh/package.json、package-lock.json |
| `git ls-remote origin refs/heads/master`（S5b 后） | 等于本地 `git rev-parse HEAD`（发布提交完整 SHA）；`git tag --points-at HEAD` 为空 |
| `gh run list --workflow=ci.yml --branch master --limit 3 --json …` / `gh run view <id> --json jobs` | exit 0；发布提交 SHA 的 run `completed / success`，build-and-test（20.x、22.x）与 publish 均 success |
| `npm view openfeel version dist-tags.latest` / `npm view openfeel-dsh version dist-tags.latest` | exit 0；均为 `1.6.7` / `1.6.7` |
| `npm view openfeel@1.6.7 gitHead` / `npm view openfeel-dsh@1.6.7 gitHead openfeel.requiresCli` | exit 0；gitHead 均等于发布提交完整 SHA；`openfeel.requiresCli` = `>=1.6.7` |
| `npx -y openfeel@1.6.7 --version` / `npx -y openfeel@1.6.7 archive merge --help`（烟测） | exit 0；`1.6.7`；帮助含 `<from...>`、`--into`、`--dry-run`、`--json` |
| `feel_archive list` / `flow health --json` / `feel_dev action=status` / `node scripts/release.mjs --dry-run --bump patch`（S7 后） | v1.6.7 分片存在且 meta 含 v1.6.7；health 全 pass；dev 无需 sync；预演基线 v1.6.7 → 目标 1.6.8（零写盘） |
| 材料静态核对（S1 / R1–R3） | `CHANGELOG.md` 首个版本标题为 `## [1.6.7] - 2026-12-19`；三份材料含 `archive merge`、`--into`、`--dry-run`、`--json`、`#55`、`schemaVersion,into,from,dryRun,counts,removed`、`ARCHIVE_SHARD_CORRUPT`、`ARCHIVE_ID_CONFLICT`、28 行、55/56、工具数 15 |

## 风险与止损

- **越权发布风险（最高）**：agent 真实 bump / 手工改版本字段 / 自行 push / 手动 publish / 打 tag 一律违规；guard 硬拒即停，不绕过；push 前所有门禁与独立复核必须完成（push 是唯一且不可逆的公开触发器；push 后 npm 同版本不可覆盖，缺陷只能另起新版本，由用户决策）。
- **材料失实风险**：参数 / 键序 / 计数 / 错误码 / 哈希必须以 `docs/commands.md`、`docs/json-contract.md`、`dsh/ADAPTER.md`、`src/core/errors.ts`、`git log` 实测为准；任何断言须在 R7-1 映射到源码 / 测试 / 文档证据，否则 blocking；禁止编造测试计数（S3 后才填实测数）。
- **版本字段 / 一致性**：只由 S2 脚本写 5 字段；若 bump 写一半失败由用户还原三文件后重跑（不要只重跑致 no-op 半成品）；S3 任一条红不提交不推送，按需求计划 §5-F3 处置（材料错退修；代码缺陷走新修复提交并重跑门禁与复核；放弃发布则用户还原版本字段、不推送即零公开影响）。
- **24h 冷却 / 基线**：1.6.6 发布于 2026-12-15，预期已超 24h；若脚本仍拒，查 baseline / marker，不绕过；同批不连发 patch。
- **CI 环境差异**：本地 Windows vs ubuntu-latest（Node 20/22；publish Node 24）可能在路径 / 换行 / shell 假设上失败；S3 全门禁是唯一防线。build-and-test 失败则 publish 不执行、npm 仍 1.6.6 → 新提交修复（不改版本）→ 重跑 G1–G8 → 用户 push；OIDC / Trusted Publisher 失败交 user 查配置，人工兜底 publish 只由用户执行并记录原因。
- **部分发布 / 版本已存在**：openfeel 已发、dsh 失败 → Re-run failed jobs（openfeel `changed=false` 自动跳过，dsh 继续），不推新提交不改版本；`EPUBLISHCONFLICT` 或发布前发现 1.6.7 已存在 → 先只读核对已存在版本 `gitHead`，是本次发布提交且另一包缺失则补发，否则停并回报 lead / user 决策；不 unpublish、不擅自 bump 下一版本。
- **运行态混提交风险**：发布提交精确 6 文件，不 `git add -A`；`.openfeel/**` 运行态留待 S7 后另行提交；归档后的后续提交因版本相等 CI publish 跳过（预期，不重发）。
- **收尾漏归档风险**：不归档 `v1.6.7.json` 则下次 `--bump patch` no-op（目标仍 1.6.7）；S7 必须完成官方归档并满足验收；归档缺省不覆盖手写 `docs/releases/v1.6.7.md`，禁止 `--force`。
- **gitHead 比对时点**：1.6.7 的 npm gitHead 取 publish 时 CI checkout 的 HEAD = **发布提交完整 SHA**；若之后又推归档 / 运行态提交使远端 master 前进，仍用发布提交 SHA 比对，不用最新 HEAD。

## 不做清单

- 不夹带 backlog / 新功能 / 额外修复；不改 `src/**`、`dsh/lib/**`、`test/**`、`dsh/test/**`、i18n 或其它 docs（发布材料三件除外）。
- 不重写 / 删除历史 CHANGELOG、VERSIONS、docs/releases/v1.6.6.md 及更早条目；不修改或引用 `docs/releases/v1.6.10.md` 作为版本。
- 不手改 `flow.json` / `status.md` / `flow-archive/**`；不打 git tag；不手动 `npm publish`；不 force push；不 amend / rebase `36c581f8`。
- 不改 REQ-088 / REQ-087 需求级计划正文（如需回写实测值，仅在需求计划末尾「执行记录」追加，由 lead 或授权者做）。

## 偏差与回写

- 2026-12-19 · 阶段级计划建立（REQ-088-STAGE-PLAN / d-0080；依据 REQ-088.plan.md，发布 v1.6.7）。
- 实际回显数值（G1 文件 / 用例数、G2 X / Y、G4 键数、CI run id、发布提交 SHA、npm gitHead、`flow health` 结论）由 executor / tester 回报 lead，lead（或授权者）在本节追加「执行记录」回写，不修改上文计划正文。
- 若实际与前置事实不符（基线不是 1.6.6、目标不是 1.6.7、npm 已是 1.6.7、`36c581f8` 不在 HEAD、`release.mjs` 回显与预期不符）：停，回报 lead，由 lead 裁决更新计划，不自行变更版本或范围。
