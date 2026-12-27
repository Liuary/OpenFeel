## [1.6.9] - 2026-12-27

> 修复空项目（未初始化工作区）在 DSH 默认 `enforce=always` 下运行 `openfeel init` 的自锁（REQ-095）：只开放一条极窄的 shell bootstrap 通道；同批记录向 awesome-dsh-plugin 社区列表提交的收录 PR #26838 已合并（MERGED，2026-12-26，REQ-094）。
> 需求 REQ-094（awesome-dsh-plugin 收录 PR #26838）+ REQ-095（空项目 init bootstrap 修复）+ REQ-096（发布 v1.6.9）；本批为 patch（1.6.8 → 1.6.9）。

### Fixed
- [stage-147] **空项目 `openfeel init` 自锁修复（REQ-095）**：v1.6.8 / REQ-079 把 `init` 归入 `OPENFEEL_BARE_WRITE_VERBS` 后，未初始化（空）工作区在默认 `enforce=always` 下 shell `openfeel init` 被 `shell-openfeel-write` 无条件拒绝，文件工具写 `.openfeel/**` 又被未初始化 bootstrap 例外排除，拒绝文案却提示「先运行 `openfeel init`」。修复：`dsh/lib/guard.js` 新增未导出纯 token helper `inspectOpenFeelInitCommand`；shell 分支在 `shell-openfeel-write` 拒绝前加唯一 allow —— helper 判定 `eligible` + `isProjectWorkspace(resolvedCwd) === false` + `baseDir === normalizedCwd` → `allowShell('shell-openfeel-init-bootstrap', [])`；审计 `guard_allow` / `decision:'allow'` / `reason:'shell-openfeel-init-bootstrap'` / `kind:'openfeel-write'`（kind 仍来自分类器）/ `paths:[]`，`lastDecision` 同步。
- [stage-147] **允许载体与参数（REQ-095）**：载体仅裸 `openfeel`（含大小写 / `.cmd` / `.exe`，不含路径）或 `npx [-y|--yes] openfeel` + `init`；`init` 后参数仅 `--workspace-only` / `--non-interactive` / `--lang zh-CN|en`（含 `--lang=` 的两种精确拼写），顺序不限、可重复。不依赖 `enforce` 档位（`always` / `project` 均走），也不依赖 `shellGate` 档位（`strict` 同样放行、`warn` 下为正常 allow 而非降级）。
- [stage-147] **仍拒清单（REQ-095）**：已初始化工作区的 `openfeel init`、非 init 写子命令、`--demo` / 位置参数 / 未知选项 / `--` / `--workspace-only=true` / `--non-interactive=true` / 非法或缺 `--lang` 值，以及复合 / 管道 / 重定向 / 替换 / 反引号 / 分组 / 换行 / 包装器 / 间接解释器 / env 前缀 / `node .../bin/openfeel.js` / `Start-Process` / `& openfeel` / 越界 `workdir`（子目录、`..`、别处）一律保持拒绝。拒绝文案首句保留并按 helper 三态追加后缀：已初始化 → 指向 `feel_*` 工具、无需再次运行 `openfeel init`；未初始化 `ineligible` → 说明允许形态并推荐 `openfeel init --workspace-only --non-interactive`；`not-init` → 保持既有通用文案。
- [stage-147] **4 个 class-4 越界 init 形态仅在未初始化工作区窄收紧（REQ-095）**：`npx -c "openfeel init"`、`npx --call "openfeel init"`、`npx openfeel@<version> init`、`(openfeel init)` 这 4 个原本只落到 `undecidable`、由 class-4 告警放行的形态，在未初始化工作区窄收紧为 deny（`shell-openfeel-write` / `openfeel-write`）；已初始化工作区里仍按原 class-4 告警放行。
- [stage-147] **文档同步（REQ-095）**：`dsh/ADAPTER.md` 新增「v1.6.9：未初始化工作区的 openfeel init bootstrap 通道（REQ-095）」节并在 REQ-079 节交叉引用；`dsh/README.md` 已知限制第 8 / 9 条更新；`dsh/lib/surface/prompt.js` 与 i18n 未改。
- [stage-147] **测试（REQ-095）**：`dsh/test/guard.js` 新增 A95.1–A95.11（放行 / 白名单 / 越界 / 复合形态 / 包装器 / 已初始化 / workdir / 其它写子命令 / 审计诚实性 / 临时空目录真实 CLI init 端到端 e2e）；实测 guard **245/245**、contract **58/58**。
- [stage-147] **已知残留（REQ-095）**：已初始化工作区里上述 4 个 class-4 init 形态仍按原 class-4 告警放行（`dsh/ADAPTER.md` 已标注，本轮不扩大改动面）；未闭合引号被误判为不可执行，属低危观察。修复需**重启 DSH 宿主（或重载插件）**才加载新 guard，对外需发布 `openfeel-dsh` 才生效（本次即发布）。

### Added
- [stage-147] **awesome-dsh-plugin 收录 PR #26838 已合并（REQ-094）**：向 awesome-dsh-plugin/awesome-dsh-plugin 提交的收录 PR **#26838** 已合并（MERGED，2026-12-26），新增条目文件 `data/plugins/Liuary__OpenFeel--dsh.yml`（url 指向 `dsh/` 子目录、name 为 `Liuary/OpenFeel#dsh`、category 为 `workflow`）；本项不涉及本仓运行时代码改动。

### Changed
- [stage-147] **两包 lockstep 1.6.9（REQ-096）**：`package.json` / `dsh/package.json` / `package-lock.json`（顶层与 `packages[""]`）= 1.6.9，`openfeel.requiresCli` = `>=1.6.9`（由 `scripts/release.mjs --bump` 写入）。

### Notes
- 本批为 **patch**（1.6.8 → 1.6.9），无破坏性既有契约变更；两包 lockstep 1.6.9、`openfeel.requiresCli >=1.6.9`；DSH 工具数仍 15，无新增 CLI 子命令 / 工具 / 审计 schema。
- 修复需**重启 DSH 宿主（或重载插件）**加载新 guard；对外发布 `openfeel-dsh` 才生效（本次即发布）。
- 验证基线：`node dsh/test/guard.js` **245/245**、`node dsh/test/contract.js` **58/58**（已实测）；全量 vitest / `npx tsc --noEmit` / `node bin/openfeel.js lint i18n` / `flow health --json` / `npm run build` 的最终数字以本次发布门禁实测为准（不预填未核实数字）。
- 发布走 CI（push master 后自动 `npm publish` 两个包），**不手动 publish、不打 tag**。

## [1.6.8] - 2026-12-20

> 发布闸回到「克制但可自动化」：活跃阶段处于发布窗口四相位之一时，agent 可经仓库自身 `scripts/release.mjs` 真实 bump 并留审计，窗口外与真实发布参数仍硬拒；同批并入测试超时余量 / flake 收口、guard 四项误判与口径收口、过期 v1.6.10 发布说明清理。
> 需求 REQ-089（发布窗口内的克制发布）+ REQ-090（发布 v1.6.8）+ REQ-091（测试稳定性）+ REQ-092（guard 四项收口）+ REQ-093（历史残留清理）；本批为 patch（1.6.7 → 1.6.8）。

### Added
- [stage-145] **发布窗口内允许仓库自身真实 bump（REQ-089 / e717d837）**：发布窗口 = 项目工作区且 `flow.json` 可读，且存在活跃阶段（`phase !== 'done'`）处于 `exec_running` / `review_passed` / `test_passed` / `archiving` 之一（闭集、`some`，多阶段任一命中即开窗）。窗口内 `node scripts/release.mjs --bump …` 或项目根 `npm|pnpm|yarn|bun run release -- --bump …` 的单条干净调用 → allow，审计 `guard_allow` / `decision:'allow'` / `reason:'shell-release-bump-window'` / `kind:'release-bump'`、`paths:[]`、无 `detail`，`lastDecision` 同步。
- [stage-145] **窗口外仍 deny（REQ-089 / e717d837）**：无活跃阶段、仅 `done`、`plan_*` / `scheme_*` / `review_pending` / `review_failed` / `test_pending` / `test_failed`、`flow.json` 缺失或损坏、非项目工作区 → 非窗口；`guard_deny` / `deny` / `reason:'shell-release-bump'` / `kind:'release-bump'`（文案区分非窗口与窗口内不合格）。`OPENFEEL_SHELL_GATE=warn` 按既有机制降级为 `guard_shell_downgraded` / `warn` / 同 reason。
- [stage-146] **测试超时余量 + 异步守护（REQ-091）**：`test/core/dsh-guard-suite.test.ts` 改为异步 `spawn` + Promise 包装（guard 运行期间不再同步阻塞事件循环，避免 Vitest worker `Timeout calling "onTaskUpdate"` RPC 超时）；子进程超时 110s → **240s**、用例超时 120s → **300s**，保留 32MB 输出上限与超时 kill 语义，旧断言（error undefined / `通过 X / Y` / `total>0` / `passed===total` / `status===0`）一律不改、不 skip，并新增「子进程 ≥180s 且用例 ≥ 子进程 + 30s」余量守护断言。

### Changed
- [stage-145] **窗口放行仅限单条干净调用 + 仓库自身 release 脚本（REQ-089 / e717d837）**：`node` 后直接接脚本（无 `-r` / `--require` / `--import` / `-e` 等间接参数），脚本 realpath 归一后必须等于 `<当前项目根>/scripts/release.mjs` 的字面期望路径（脚本或 `scripts` 目录是指向仓外的链接 / junction 不认），且最近含 `.openfeel/` 的祖先就是当前 cwd；包管理器载体要求 `workdir` 基准即项目根、`package.json.scripts.release` 去空白后恰为 `node scripts/release.mjs`（或 `./scripts/release.mjs`）、无 `prerelease` / `postrelease` 钩子（空串容忍）、release 之前零 flag、release 之后紧跟 `--`。嵌套包装（`bash -c` / `pwsh -Command` / 包装器脚本递归）、命令替换 / 反引号 / `@()`、分组 `( )` / `{ }` / `!`、带 `; | & < >` 或换行的复合命令、带管道 / 重定向的真实 bump（含只读管道尾）、仓外 / TEMP 同名脚本、`release.js` / `.cjs`、其它脚本与非 release 调用一律不享受窗口放行。
- [stage-145] **复审收紧（REQ-089 REV-001 / e717d837）**：带脚本前选项（joined `--require=` / `--import=` / `-r./` / `--eval=` / `--loader=` / `--%` / `--` / 空格等）、`NODE_OPTIONS` / 前导赋值 / `env` / `sudo` 等包装器前缀的真实 bump 一律 deny `shell-release-bump`，不写窗口 allow；带这些脚本前选项 / 前缀的 `--dry-run` 也不再拿 `release-dry-run-allowlisted` / `release-bump-allowlisted`（回落拒绝或既有第 4 类）。干净的 `--dry-run` / `--dry-run --bump …` 正例仍走既有白名单、与相位无关。
- [stage-145] **安全边界不变（REQ-089 / e717d837）**：`--publish` / `--tag` / `--commit-archive` / `--push` 仍**任何相位硬拒**（`guard_deny` / `reason:'shell-release-publish'` / `kind:'release-publish'`；分类器先判 publish，`--bump … --publish` 混用与 `npm run release -- --publish` 同落 publish）；放行后由 `scripts/release.mjs` 自判 `--confirm` / `--reason` / `<24h` 冷却 / 非法 `--bump` 值 —— 脚本机制克制不变（目标版本由上次发布基线推导、`--confirm`、`<24h` 连发 patch 硬拒 exit 1 零写盘、`minor` / `major` 必须 `--reason`、no-op 幂等、批次清单打印、`--dry-run` 零写盘、写 5 个版本字段）；普通 `git push origin master` 判定不变。guard 套件在 REQ-089 后为 230/230（新增 A89 系列断言），REQ-092 后为 234/234；vitest `guard-shell-gate` 增 REQ-089 用例。
- [stage-146] **`test/core/update.test.ts` 慢用例显式 30s timeout（REQ-091）**：24 条慢 / 多次写盘用例加 `SLOW_UPDATE_TEST_TIMEOUT_MS = 30_000` 显式 per-test timeout（仅追加第三参数）；其余用例仍走默认 5s；不改被测产品逻辑、不删 / 不放宽断言、不改 vitest 全局配置、不 mock 掉真实文件写入。

### Fixed
- [stage-146] **① node 内联 / 前置求值与 release 脚本同句的 dry-run → 硬拒（REQ-092）**：`node --eval…` / `-e…` / `--print…` / `-p…`（含 joined `--eval=1`、`-e"1"`、`--print=1`、`-p "1"`）与 `scripts/release.mjs` 同句出现（含 `node scripts/release.mjs --dry-run 2>&1 | node -e "1" --publish`）时，`classifyShellCommand` 内联分支返回 `kind:'indirect'` → `denyDecidable('shell-indirect-exec', …)`：审计 `guard_deny` / `deny` / `reason:'shell-indirect-exec'` / `kind:'indirect'`，不再落第 4 类 `guard_shell_unresolved` warn。仅限 node 内联 + `release.*js` 同句；真实 bump 仍先走 `release-bump`（REQ-089 不变），`--publish` 更先（不变）；单独只读内联 `node -e "console.log(1)"` 仍 `readonly-interpreter` 零审计；非 release 脚本的「内联 + 脚本同句」仍按既有 F1 第 4 类 warn（不扩面）；干净 `node scripts/release.mjs --dry-run` / `--dry-run --bump …` / 只读管道尾仍走既有白名单。
- [stage-146] **② `hasWriteHint` 解释器写特征只认命令位（REQ-092）**：按分隔段从段首跳过前导 `VAR=value` 赋值与包装器前缀（`sudo` / `env` / `nohup` / `time` / `command` / `exec` / `builtin` / `doas` 及其 flag / 赋值），只看第一个剩余非引号 token 是否解释器；`grep node README.md`、`Get-Content node`、`Select-String -Pattern node file`、`Get-Content a | Select-String node`、`echo node`、`ls node` 等参数位裸词不再算写特征（不再写 stderr）；`node scripts/x.js`、`node -e …`、`node --eval=1 x`、`python s.py`、`sudo node scripts/x.js`、`FOO=1 node x.js`、`Get-Content a | node scripts/x.js` 仍算。**只影响 stderr 打扰**：第 4 类审计 `guard_shell_unresolved` / `warn` / `shell-undecidable` 仍无条件落盘，allow / deny 与审计 schema 不变。
- [stage-146] **③ PowerShell `Out-File` 空设备目标不算写（REQ-092）**：双层过滤 —— `hasWriteHint` 把 `out-file` 改为目标感知（解析 `-FilePath` / `-Path` / `-LiteralPath` 与位置参数；`NUL` / `$null` / `/dev/null` / `con` 且无真实目标 → false；`Out-File out.txt`、`Out-File NUL out.txt`、无目标、未知 / 歧义参数 → true；`-OutFile` 下载参数不在放宽范围，仍 true）；`parsePowerShellWrite` 仅对 `out-file` 剔除空设备项（`$null` 在 `resolveShellToken` 前剔除）。`Get-Content a | Out-File NUL`、`Out-File -FilePath NUL`、`Out-File $null`、`Out-File -Append NUL`、`Out-File -FilePath:NUL` 等分类 `kind:'none'` → 审计 `guard_allow` / `allow` / `shell-no-write` / `none`；真实目标仍走相位 / 受保护路径判定；`Set-Content NUL` / `Tee-Object NUL` / `-OutFile NUL` 仍保守算写。
- [stage-146] **④ 整树 `git checkout` / `git restore` 任何相位 deny（REQ-092）**：`git checkout -- .`、`git checkout .`、`git checkout --`（无路径）、`git checkout -- :/` / `*` / `./*`、`git restore .`、`git restore`（无路径）、`git restore -- .`、`git restore :/`、`git checkout HEAD -- .` 等整树 checkout / restore → `destructiveRestore:true`，任何相位（含 `exec_running` / `archiving`）于 `allowsWholeTreeWrite` 之前直接 `denyDecidable('shell-git-restore-whole-tree', …)`：审计 `guard_deny` / `deny` / `reason:'shell-git-restore-whole-tree'` / `kind:'git-restore-whole-tree'` / `paths:[]`，`lastDecision` 同步。**保持既有语义**：`git status` 等只读、`git checkout -b x` 只读；`git checkout main`（分支切换）在 `exec_running` 仍按既有 whole-tree 放行 `git-worktree-write`；`git checkout -- src/a.ts` / `git checkout -- src/` / `git restore src/a.ts` 仍按 targets 判定；`git reset --hard` / `git stash` / `git clean` / `git commit` 与 `.openfeel/**` dirty 门不变。guard 套件 230/230 → **234/234**（新增 A92.1–A92.4），vitest `guard-shell-gate` 44 → **48**。
- [stage-146] **文档同步（REQ-089 / REQ-092）**：`dsh/ADAPTER.md` 新增 v1.6.8 的 REQ-089 与 REQ-092 现行口径节（并在旧 REQ-084 / v1.6.6 口径处标注已被取代）；`docs/commands.md` 的 release `--bump` / `--confirm` 与默认语义同步发布窗口口径；README 不再宣称真实 bump 只能由人在外部终端执行。

### Removed
- [stage-146] **删除过期发布说明（REQ-093）**：删除自动生成的 `docs/releases/v1.6.10.md`（其中的安装 / 构建指引会把历史阶段名误当成可安装版本）；无测试 / 脚本 / 文档路径依赖。

### Notes
- 历史说明（REQ-093）：`v1.6.10-stage-143` 是历史阶段名（原阶段目录名），不是发布版本；v1.6.10 从未发布到 npm。过期自动生成的 `docs/releases/v1.6.10.md` 已删除，`.openfeel/log/archive-v1.6.10-stage-143.md` 与归档分片保留不动。
- 验证基线：`node dsh/test/guard.js` **234/234**（REQ-089 后 230/230 → REQ-092 后 234/234，已实测两次）；全量 vitest 文件 / 用例数、`npx tsc --noEmit`、`node bin/openfeel.js lint i18n`（1399 键基线）、`flow health --json`、`npm run build` 以本次发布门禁实测为准（本条目不预填 vitest 总数）。
- 本批次是 **patch**（1.6.7 → 1.6.8），无破坏性既有契约变更（行为面变化：窗口内允许仓库自身真实 bump；收紧：node 内联求值与 release 同句硬拒、整树 checkout / restore 任何相位 deny）；两包 lockstep 1.6.8、`openfeel.requiresCli >=1.6.8`；DSH 工具数仍 15，无新增 CLI 子命令 / 工具 / 审计 schema。
- 发布走 CI（push master 后自动 `npm publish` 两个包），**不手动 publish、不打 tag**；guard 与适配器改动随适配器加载，**需重启宿主**生效。

## [1.6.7] - 2026-12-19

> 归档分片有了正规的合并入口：`openfeel archive merge` 把一个或多个未发布分片并入目标分片（stage / 需求 / 审查 / 日志一条不丢），拒绝与预演一律零写盘；并已用该能力把本仓三个本地中间版本分片并入 `v1.6.6`。
> 需求 REQ-087（archive merge：新 CLI 子命令、新 DSH `feel_archive action=merge`、新错误码与 JSON 出口 #55）；本批为 patch（1.6.6 → 1.6.7）。

### Added
- [stage-143] **`openfeel archive merge <from...> --into <version> [--dry-run] [--json]`（REQ-087 / 36c581f8）**：新增 `archive merge` 子命令（`src/commands/archive.ts` + 纯函数 `src/core/flow-archive/archive-merge.ts`），把一个或多个已归档版本分片并入目标版本分片 —— 合并 `stages` / `requirements` / `reviews` / `log`，更新 `meta.archived_versions`（去掉被并版本、保留目标版本），删除被并分片，`flow.json` 的 `log` 追加 `{action:'archive_merge', detail:{into,from,stages,reviews,log,requirements}}`。`stages` 目标键在前 + 源按 CLI 顺序追加（保留历史 stage 键名）；`requirements` / `reviews` / `log` 顺序拼接；需求的 `target_version` 等字段不改写。
- [stage-143] **`--dry-run` 零写盘（REQ-087 / 36c581f8）**：全部校验照常执行，成功输出 `dryRun:true, removed:[]` 与合并后预计 `counts`；不 `save()`、不 `appendLog`、不写 / 不删分片（测试以 `flow.json` 与全部分片 sha256 不变为证）。
- [stage-143] **`--json` 新出口 #55（REQ-087 / 36c581f8）**：固定 6 键 `schemaVersion,into,from,dryRun,counts,removed`；`from` 为归一后的源版本数组（去重保序）；`counts` 为合并后目标分片最终计数，键序固定 `stages,reviews,log,requirements`；`removed` 预演恒 `[]`、真实执行为 `from`。JSON 契约计数 54/55 → **55/56**（55 个成功出口 / 56 个注册 `--json` 选项）。
- [stage-143] **拒绝 / 错误契约与两个新错误码（REQ-087 / 36c581f8）**：新增 `ARCHIVE_SHARD_CORRUPT`（分片不可解析 / 形态非法 / `version` 字段不符，`detail={version,role,issue}`，issue ∈ `parse` / `not-object` / `version-mismatch` / `shape`）与 `ARCHIVE_ID_CONFLICT`（stage / requirement / review ID 与目标或已接受源分片冲突，`detail={kind,id,source,into}`）—— 均为 refusal / exit 1 / 零写盘；错误码表 26 → **28 行**。拒绝一律走 envelope（`schemaVersion,error`）+ exit 1 + 零写盘，判定顺序固定：`INVALID_ARGUMENT`（缺 `--into` / 版本非法 / `from==into`）→ `NO_INIT` → `ARCHIVE_NOT_FOUND`（分片缺失，`detail={version,role:'into'|'from'}`）→ `ARCHIVE_SHARD_CORRUPT` → `ARCHIVE_ID_CONFLICT`（按 `from` 传入顺序，逐源 stage → requirement → review）。
- [stage-143] **`feel_archive action=merge`（REQ-087 / 36c581f8）**：DSH 适配器只扩 `feel_archive` 的 action 枚举与参数透传（`from` 为非空字符串数组、`into` 必填、复用 `dry_run`），**工具数仍 15、不新增工具**；`dsh/test/contract.js` 增断言。改动随适配器加载，**需重启宿主**才出现在工具面。

### Changed
- [stage-143] **写序与失败恢复契约（REQ-087 / 36c581f8）**：`removeArchivedVersion`（逐个 from）+ `addArchivedVersion`（into）→ `appendLog({action:'archive_merge',detail:{into,from,stages,reviews,log,requirements}})` → `save()`（原子写 + `.bak`）→ 写合并后的目标分片 → 逐个删源分片。`save()` 并发冲突 → exit 2（分片零改、可重试）；目标写盘失败 → `ARCHIVE_WRITE_FAILED`/internal/exit 3（索引已收敛，直接重跑 merge 收敛）；删源失败 → `ARCHIVE_WRITE_FAILED`/exit 3（索引已收敛、目标已合并，用 `archive delete <v> --force --confirm <v>` 清理残留分片）。
- [stage-143] **文档同步（REQ-087 / 36c581f8）**：`docs/commands.md` 新增 `archive merge` 段并登记两个新错误码（错误码表 28 行）；`docs/json-contract.md` 新增出口 #55（§5 / §17.8，计数 55/56）；`dsh/ADAPTER.md` 新增 REQ-087 节；`dsh/test/contract.js` 增 merge 契约断言。

### Notes
- 本仓 dogfood（REQ-087 / 36c581f8）：已用该能力把 `v1.6.7` / `v1.6.8` / `v1.6.9` 三个未 push / 未发布的本地中间版本分片并入 `v1.6.6` 分片 —— `flow-archive` 不再有 `v1.6.7` / `v1.6.8` / `v1.6.9` 分片、`meta.archived_versions` 去掉 1.6.7–1.6.9、`feel_archive list` 不再显示它们、`flow health` 全 pass；**REQ-075..081 记录一条不丢**（合并后目标分片 `counts {stages:4,reviews:0,log:44,requirements:7}`，stages 保留历史名 `v1.6.6-stage-139` … `v1.6.9-stage-142`）。这是本仓数据迁移，**不代表 1.6.7 / 1.6.8 / 1.6.9 曾发布到 npm**。
- 本批次是 **patch**（1.6.6 → 1.6.7）：新增 CLI 子命令 `archive merge`、DSH `feel_archive action=merge`、错误码 +2 行（26 → 28）、JSON 契约 54/55 → 55/56（出口 #55），无破坏性既有行为变更；DSH 工具数仍 15。`archive merge` 真实执行会删除被并的源分片，建议先 `--dry-run` 预演。
- 验证基线以本次发布门禁实测为准（本条目不预填测试计数）。
- 发布走 CI（push master 后自动 `npm publish` 两个包），**不手动 publish、不打 tag**。

## [1.6.6] - 2026-12-15

> 一次发布收齐四个批次：流程税机制化（`fast` 真正生效、收口证据可重放、守卫降噪）、归档版本的正规删除入口 `archive delete`、guard 写路径口径统一与回归修复、release 白名单对重定向/管道的稳健与发布参数收口；并补上只读白名单漏项、`feel_req action=plan` 闭环与发布闸硬化（agent 不再能自行 bump，<24h 连发 patch 硬拒）。
> 需求 REQ-075 ~ REQ-083（原 1.6.6–1.6.9 四个未 push / 未发布的本地中间版本已收敛为本次唯一 1.6.6，版本分片保留）+ REQ-084（版本线收敛与发布闸硬化）。

### Added
- [stage-139] **可重放的验证证据 `--command`（REQ-076 / c2a48732）**：`req verify` / `req complete --command <cmd>` 真跑命令、按退出码判定 `result`（非 0 → `VERIFY_COMMAND_FAILED` 拒绝记录且**零写盘**），`verification` 记录 `{command, exitCode, digest}` 三字段；`digest` = 命令输出**末 8KB 的 sha256**，只做同一证据的快速比对、**不是**全量防篡改指纹（`docs/json-contract.md` 已写明口径）。错误码表 20 → **22 行**（新增 `VERIFY_COMMAND_FAILED` / `REQ_ALREADY_DONE`）。
- [stage-139] **`req complete --json` 条件键 `changed`（REQ-076 / c2a48732）**：已 `done` 需求重放——载荷全字段相同 → 末位第 6 键 `changed:false` + exit 0；任一字段不同 → `REQ_ALREADY_DONE` + exit 1 + 零写盘。既有 5 键键集/键序不变。
- [stage-139] **`flow advance --dry-run`（REQ-076 / c2a48732）**：预演计划门 / done 门（人类输出两行），零写盘；`--json` 出口键集与键序不变。
- [stage-139] **`openfeel test plan [--json]`（REQ-077 / 5718212d）**：出口 **#53**，5 键固定序 `schemaVersion,changedFiles,commands,fallbackFull,source`；按 `.openfeel/impact.yaml` 的影响面映射给出应跑测试集（仓库自带一份 dogfood 映射，**不是**框架内置默认值）；无命中 / 缺映射 / YAML 非法 → `fallbackFull:true` + `commands:['npm test']`，空 diff → `commands:[]`；恒 exit 0、**不做 diff 哈希缓存**。JSON 契约计数 52/53 → **53/54**。
- [stage-139] **DSH 行为度量开关（REQ-077 / 0fd4dbae）**：`OPENFEEL_TOOL_METRICS=1` 时每次 `feel_*` 调用向 `.openfeel/log/tool-calls.jsonl` 追加一行 `{ts,argv,code,durationMs}`；**默认关闭**（零写盘），写失败静默、绝不阻断工具调用。
- [stage-139] **派发闭环「首行判定」契约（REQ-077 / 0fd4dbae）**：`feel_dispatch action=finish` 的 `closing.summary` 首行必须以 `done:` / `failed:` / `blocked:`（或中文「完成 / 失败 / 阻塞」）开头，不满足 → 新码 `summary_contract` 拒绝写入（零写盘）并给出可直接粘贴的修复提示；父级只读首行即知成败，不必整读自由文本。
- [stage-140] **`openfeel archive delete <version>`（REQ-078 / f8f792aa）**：删除误归档的版本分片并收敛索引 —— `src/core/flow-archive/archive-delete.ts` 新增判定与内存态删除，`archive-ops.ts` 抽出与 `flow archive` 共用的路径单点（`resolveArchivePaths`）、同归档锁 `flow-archive`、同 `save()` 原子写 + `.bak`；写序固定为 `raiseRequirementSeqFloor`（归档过的需求 ID 不复用）→ `removeArchivedVersion`（纯内存）→ `appendLog({action:'archive_delete'})` → `save()` → 归档锁内 `unlink` 分片，**先索引后分片**；删分片失败 → `ARCHIVE_WRITE_FAILED`/internal/3，此时索引已收敛，重跑幂等收尾。
- [stage-140] **四类硬拒绝 + 一条软门（REQ-078 / f8f792aa）**：`ARCHIVE_NOT_FOUND`（分片不存在**或不可解析**）→ `ARCHIVE_STAGE_ACTIVE`（该版本仍在活跃 `flow.json`）→ `ARCHIVE_STAGE_UNFINISHED`（分片内非 done 阶段）→ `ARCHIVE_BLOCKING_REVIEW`（分片内 blocking open REV），判定顺序固定、一律 exit 1 **零写盘**；软门 `requirements_present` 不占错误码（分片含已归档需求时缺省拒绝并报需求数，`--force` 才连需求数据一起删）。错误码表 22 → **26 行**（`CLI_ERROR_TABLE` 与 `src/core/errors.ts` 逐一对应）。
- [stage-140] **破坏性确认 `--confirm <version>`（REQ-078 / f8f792aa）**：必须原样复述目标版本号，**不是布尔开关**；缺失或不符 → `INVALID_ARGUMENT`/1 且零写盘。`--dry-run` 免确认且跑全部判定（输出 `removed:false`，无 `reason` 即「可删」），`--force` 只放行软门。Commander 14 下选项写在 `delete` 前后行为一致（命令层合并父子 opts）。
- [stage-140] **`archive delete --json`（REQ-078 / f8f792aa）**：出口 **#54**，成功 / 预演 4 键固定序 `schemaVersion,version,removed,path`；拒绝时末位追加 `reason` 并 exit 1。JSON 契约计数 53/54 → **54/55**（54 个成功出口 / 55 个注册 `--json` 选项）。
- [stage-140] **`feel_archive action=delete`（REQ-078 / f8f792aa）**：DSH 适配器只扩 action 枚举与参数透传（复用 `version` / `dry_run` / `force` / `confirm`），**工具数仍 15**；`dsh/test/contract.js` 增断言。**需重启宿主**才出现在工具面。
- [stage-141] **`openfeel` 写子命令按子命令判定（REQ-079 / 737961b4）**：`openfeel` 仍在 `READONLY_PROGRAMS` 里（只读子命令保持零成本放行），写类判定改由三张表收窄 —— 写类动词 `OPENFEEL_WRITE_CAPABLE_VERBS` + 每动词只读子命令 `OPENFEEL_READONLY_SUBCOMMANDS` + 裸命令即写 `OPENFEEL_BARE_WRITE_VERBS`。`openfeel archive delete` / `config set` / `update` / `setup` / `migrate` 不再被判 `kind:"none"` 静默放行：默认档 deny（`kind=openfeel-write` / `reason=shell-openfeel-write`），`OPENFEEL_SHELL_GATE=warn` 下降级为告警但 reason 仍真实，**绝不回写 `shell-no-write`**；三载体（裸 `openfeel` / `npx openfeel` / `node <...>/bin/openfeel.js`）同判定。**仍是 fail-open 边界**：未登记进写类动词表的动词照旧走 `READONLY_PROGRAMS` —— 新增写型 CLI 子命令必须同步改这三张表（`dsh/ADAPTER.md` 已写明）。
- [stage-141] **发布参数 8 相位硬拒（REQ-079 / 454e6e7f）**：`--publish` / `--tag` / `--push` / `--commit-archive` **无条件拒绝**（第 1 类 `shell-release-publish`，与相位无关），`npm run release -- --publish` 这条第 4 类「盲放」路径同样被挡（先解析透传 argv 再判）。发 npm 走 push master 后的 CI publish job。
- [stage-141] **`--bump` 进 guard 白名单（REQ-079 / 454e6e7f，REQ-084 收紧）**：`--bump <kind>` 值感知（`--bump=patch` 也算）、`--reason <文本>` 被消费，realpath 必须等于 `<项目根>/scripts/release.mjs`（TEMP / 仓外同名脚本照旧拒绝）→ class 4 warn + 审计 `release-bump-allowlisted`，**不经过 whole-tree 相位门**；1.6.6 收敛时按 REQ-084 收紧为**仅 `--dry-run` 预演放行**，真实 bump（含 `--confirm`）由 `release-bump` 硬拒。此前 `node scripts/release.mjs --bump` 被 class 1 拒、`npm run release -- --bump` 靠 class 4 盲放，两条路判定不一致，agent 只能人工等价 bump（已连续两次发版绕行）。
- [stage-141] **guard 套件纳入 vitest 守护（REQ-080 / eea13085）**：新增 `test/core/dsh-guard-suite.test.ts` 包住 `node dsh/test/guard.js`，断言 exit 0 且尾部「通过 X / Y」的 X===Y（实测 38.3s → `timeout: 120000`）。`dsh/test/guard.js` 不在 `npm test` 里，这正是 1.6.6 的 5 条回归连过两轮复核都没被发现的原因。
- [stage-142] **release 白名单容忍纯重定向与只读管道尾（REQ-081 / 2174287a）**：新增 `pureRedirectSpan(tokens, index)` 单一判据，容忍「零落点、零执行能力」的 token —— fd 复制/关闭（`2>&1` / `1>&2` / `>&2` / `2>&-`）、空设备重定向（`2>nul` / `>$null` / `>/dev/null` / `>>/dev/null` / `> /dev/null` / `&>/dev/null`）、以及 `|` 后的只读消费者（`Select-Object` / `Select-String` / `Measure-Object` / `Out-Null` / `Out-String` / `Out-Host` / `head` / `tail` / `cat` / `grep` / `wc` / `cut` / `more` / `less` / `uniq`）。`wrapperScriptArgv` / `parseReleaseArgv` / `releaseArgvHasPublish` / `matchReleasePublishInvocation` / `matchWrapperScriptTarget` 五处复用同一判据（不各写正则）；`node 2>&1 scripts/release.mjs --dry-run` 这类重定向前置形态也能正确取到载体与参数。`--dry-run --bump patch` 与追加 `2>&1 | Select-Object -First 2` 均为 `release-bump-allowlisted`，审计 `event` / `decision` / `kind` / `reason` / `detail.reason` 五字段全等。
- [stage-142] **guard 套件 A81.1—A81.7（9 条新用例）（REQ-081 / 2174287a + 27802759）**：覆盖同结论矩阵、发布参数在重定向/管道/npm 透传/分组符/命令替换下仍 deny、带非空目标的重定向与输入重定向与单 `&` 不享受白名单、非只读管道尾不被 allowlist 吞掉、strict 档不降档、非命令位 `node -e` 落 1 行 `guard_shell_unresolved`（warn / kind=undecidable）而单独只读内联仍零审计。`node dsh/test/guard.js` 203/203 → **212/212**（既有 203 条断言零改动）。
- **只读白名单补漏（REQ-082 / 816dd0de）**：`openfeel flow archive list` / `show <version>`（只读）、`lint fill`（无 `--fix-plan` 时只读）、`dashboard --json`、`flow health --fix --dry-run`（仅已登记的零写盘组合）不再被误判为写；写形态（`archive <stage>` / `archive delete` / `config set` / `lint fill --fix-plan` / `flow health --fix` 非 dry-run）照旧判写。
- **npx `-p`/`--package` 包名不再当程序位（REQ-082 / 1c607633）**：`npx -p openfeel node bin/openfeel.js …` 这类调用不再把包名当载体、不再走「只读特例」绕面；判定与直接调用同口径。
- **`req plan --text/--file` + `feel_req action=plan`（REQ-083 / f9053ec2）**：适配器补上 `plan` action（写 `.openfeel/plan/reqs/REQ-NNN.plan.md`，支持 text 或 file，写不实/失败 exit 非 0 且零写盘），**工具数仍 15**；agent 不再被 REQ_PLAN_GATE 卡死（此前文档让用 `openfeel req plan` 作替代路径，但它被 shell-openfeel-write 拒）。文档同步声明「人类终端 CLI 写命令 vs DSH agent 只用 `feel_*` 工具」通道，修掉 ADAPTER 的 v1.8.0 / guard 198 旧计数、`dev sync` 口径矛盾与 release 示例只写 PowerShell 尾的问题。

### Changed
- [stage-139] **模式裁决反转（REQ-075 / 1d01f8b3）**：`resolveStageWorkflowMode` 层序改为 `req.workflow_mode > status.md > config.yaml > profile.yaml > builtin`，`config effective` 的 `workflow_mode.source` 可为 `requirement`；无关联需求或关联需求无 mode 时 `status.md` 照旧生效（存量阶段行为逐字不变）。**这是行为变化**：此前 `status.md` 恒压需求级，标了 `fast` 的需求所在阶段永远走 full 表——CulaGo 实测 39 个 fast 需求 / 29 个 full 阶段，fast 转移表从未生效。
- [stage-139] **`req add` 模式播种（REQ-075 / 1d01f8b3）**：未显式给 `--workflow-mode` 时把**解析值**当场落盘（引擎单点 `seedNewRequirementWorkflowMode`，命令层不持层序）；目标阶段未注册 / 解析异常 → 不写字段，绝不让 `req add` 失败。
- [stage-139] **`req complete` 幂等（REQ-076 / c2a48732）**：同载荷重放返回 `changed:false` / exit 0（不再「重复收口即失败」），异载荷 `REQ_ALREADY_DONE` / exit 1 且零写盘；重放判定先于 preflight（重放是零写盘，不该被写前闸拦下）。
- [stage-139] **`STAGE_PLAN_GATE` 收窄（REQ-076 / c2a48732）**：扫描域从「全部 scheduled / in_progress 需求」收到**本阶段 `stageRequirementIds` 关联的在办需求**，多需求并行时不再为一个阶段进执行而向所有在办需求索要计划；已 link 其它阶段的需求仍存在「无本阶段计划进入执行」的残留面，docstring 如实标注、**不声称零绕过**。
- [stage-139] **guard 第 4 类降噪（REQ-077 / 0fd4dbae，REQ-080 纠正）**：`undecidable` 的**审计与判定无条件**——`guard_shell_unresolved`（`decision=warn` / `kind=undecidable`）一律落盘；`hasWriteHint` 职责收窄为「要不要写一行 stderr」。解释器执行脚本 / 内联代码（`python` / `node` / `bash` / `pwsh` / `npx`，`-e` / `-c` / `-m` / `--eval`）视为写特征，避免「脚本内容不可见 → 静默 allow → 零审计」的盲区；`node --check` 只解析不执行、`node bin/openfeel.js` 纯读诊断与 `npx openfeel` 的写动词均不算写特征。
- [stage-140] **幽灵版本 `v1.7.0` 清理（fd44148c）**：用 `archive delete` 删除此前误归档的 `v1.7.0` 分片（`.openfeel/flow-archive/v1.7.0.json`）并清理 `meta.archived_versions` 的 54 项索引 —— 该功能的首个真实使用场景，也验证了「索引与分片同事务收敛」在真实数据上成立。此前 v1.6.6 说明只能写「历史误归档，本次不追溯」，本版起该残留已消除。
- [stage-140] **`docs/commands.md` 的 JSON 出口标题更新（REQ-078 / f8f792aa）**：`## JSON 出口一览` 标题从停在 `v1.6.5 快照：#52` 的口径更新到 `v1.6.6 快照：#54`（`#53 test plan`、`#54 archive delete` 同属本次发布；正文计数早已跟上，只有标题陈旧）。
- [stage-141] **降噪口径改为 stderr（REQ-080 / eea13085）**：第 4 类「判不了」的**审计与判定无条件** —— 删掉 B3a（`0fd4dbae`）在 `undecidableShell` warn 前插的 `!hasWriteHint(command)` 提前 `return`，`guard_shell_unresolved`（`decision=warn` / `kind=undecidable`）无条件落盘；`hasWriteHint` 职责收窄为「要不要写一行 stderr」。**两个口径必须分开写**：① live 审计口径（真实写 `.openfeel/log/guard-audit.jsonl`）undecidable warn 占比回到 ~50%（2026-12-12 实测 2640/5003 = **52.8%**）——这是**预期**不是回退，被 B3a 静默的 1876 行本来就是「判不了」的证据；② 回放口径（对历史命令逐条重判，只描述 stderr 会打扰多少）~15%（同日 764/5003 = **15.3%**）。REQ-077 的「warn 占比 ≤15%」判据据此**作废**（已在 `REQ-077.plan.md` 改标「已被 REQ-080 取代」，历史记录保留）。
- [stage-141] **`node <脚本> --check` 语义对齐（REQ-079 / 737961b4）**：`--check` 只影响「是否执行」，**不再影响「是否读正文」** —— 带不带 `--check` 同结论（此前 `node scripts/release.mjs --check` 得 `undecidable`、不带得 `whole-tree`）。代价：零写盘的 `node scripts/build-market-index.mjs --check` 从 `undecidable` 翻成「读正文 → 写目标 `docs/market/index.json`」→ 按相位判定；CI 走 `npm run market:index:check`（npm 形式仍是第 4 类）不受影响。`node dsh/lib/guard.js` 仍是 `undecidable`（非 `scripts/**` 的 node 脚本默认不读正文）。
- [stage-141] **文档口径更新（REQ-079 / 454e6e7f，REQ-084 收敛）**：`docs/commands.md` 头部快照与 JSON 出口标题统一为本版 `v1.6.6`；`dsh/ADAPTER.md` 新增 v1.6.6「写路径口径统一」节（写子命令判定 / `--check` 语义 / 发布参数与 bump 的三条已知边界），并标注 v1.6.5 节里「`--bump` 不进白名单」已被推翻。
- [stage-142] **发布参数逐管道段扫描（REQ-081 / 2174287a）**：`--publish` / `--tag` / `--push` / `--commit-archive` 的检测改为逐管道段扫描，管道后半段的 `--publish` 不再被 `|` 截断吞掉（`node scripts/release.mjs --dry-run 2>&1 | node scripts/release.mjs --publish` 现为 `release-publish` deny）；重定向 token 不再盾住检测（`--publish 2>&1`、`2>&1 --publish`、`node 2>&1 scripts/release.mjs --publish`、`npm 2>&1 run release -- --push` 全部 deny）。
- [stage-142] **分组符 / 命令替换包装归一化后再判（REQ-081 / 27802759）**：判定前先去命令位前导 `(` / `{` / `!` / `$(` / `@(`（可叠多层）与 argv 尾随 `)` / `}` / `;` / 反引号，再按原规则匹配 —— `(node scripts/release.mjs --publish)`、`$(node scripts/release.mjs --publish)`、反引号包裹的 `node scripts/release.mjs --publish`、`{ node scripts/release.mjs --publish }` 全部 `shell-release-publish` deny（旧实现里它们都 allow）。归一化只作用在判定视角，不改写命令、不展开变量。
- [stage-142] **非命令位内联解释器不再零审计（REQ-081 / 27802759）**：同一语句已解析出 `node <脚本>` 载体时，`node scripts/release.mjs --dry-run 2>&1 | node -e "1" --publish` 这类非命令位 `node -e` 不再被当「只读内联」零审计放行，改落 1 行 `guard_shell_unresolved`（warn）；单独的 `node -e "console.log(1)"` 仍是 `readonly-interpreter`、零审计。
- [stage-142] **`dsh/ADAPTER.md` 新增 v1.6.6「release 白名单对输出重定向 / 管道稳健」节（REQ-081 / 2174287a + 27802759）**：写清正确调用形态（裸命令与 `2>&1 | 只读管道` 同 reason）与已知失效边界（非空目标重定向、输入重定向、单 `&`、非只读管道尾、`$(...)` / 反引号 / `@(...)` 包装、`bash -c` / `node -e` 间接执行）。
- **两包 lockstep → 1.6.6**（root / dsh / `package-lock.json` 顶层与 `packages[""]` 共 4 个版本字段；`openfeel.requiresCli` 同步抬到 `>=1.6.6`，`test/core/release-metadata.test.ts` 的 lockstep 断言要求）；单一 `docs/releases/v1.6.6.md`（原 1.6.6–1.6.9 四份发布说明合并）；`docs/VERSIONS.md` 中英各只保留一条 1.6.6 条目。
- **版本线收敛（REQ-084 / 0bf614f4）**：倒序 `git revert` 四个未 push / 未发布的本地发布提交（1.6.9 → 1.6.8 → 1.6.7 → 1.6.6），把 1.6.6–1.6.9 的版本字段、CHANGELOG、VERSIONS、release notes 改动收敛为一次 1.6.6 发布；四个 `flow-archive` 版本分片保留不动，后续功能提交全部原样保留。

### Fixed
- [stage-139] **`stage status --json` 字段映射（REQ-075 / 1d01f8b3）**：`fields.workflowMode` 改取「工作流模式」（阶段写路径与级联解析的权威键），缺失才回退旧键「工作模式」；修掉原文写 `工作流模式: fast` 却输出 `manual` 的错键值。
- [stage-139] **DSH 收口补齐（REQ-076 / c952728b）**：`req complete --json` 分支补回 `syncDevAfterWrite`（DSH 收口不再漏同步开发账本，失败只 warn、不改退出码）；`feel_req complete` 的 data 恢复 `output` 并保留 `changed`（与其余 action 同形）；`verify-run` / `docs/json-contract.md` 写明 `digest` 口径。
- [stage-139] **收口不得覆盖独立复核证据（REQ-077 / 8dd74adb）**：已有 `review.independent === true` 且未显式 `--independent` / `--self` → `review` **原样保留**（result / by / note / independent / at / session 全不动），只推进状态与门；显式 `--self` 允许降级并 warn 留痕；显式给 `--command` / `--kind` / `--evidence`（提供了新验证材料）时 `verification` 照写、不被静默丢弃。幂等重放按「**最终写入的载荷**」比较——被保留的块跳过比较，避免把「保留」误判成「载荷不同」的假拒绝。
- [stage-140] **误归档不再只能手改（REQ-078 / f8f792aa）**：此前 `flow-archive/<version>.json` 受 guard 保护、`meta.archived_versions` 只能靠人改 `flow.json`，误归档版本在工具面没有出口 —— 现在有判定、有预演、有确认、有审计行（`log` 记 `archive_delete`）。
- [stage-141] **第 4 类 5 条断言恢复 203/203（REQ-080 / eea13085）**：`node dsh/test/guard.js` 从 **198/203（5 红）** 拉回 **203/203**。5 条同源（都断言 `readAudit(cwd)`）：未知命令 → 第 4 类、`& $var` / `$()` 命令替换、`-c alias.*` 硬拒 + 未知 git 子命令不再当 readonly、OF-05 子串不命中仍按第 4 类 warn、A67.3 不可读/超限/编码不明 → warn + detail。**5 条断言一个字没改**：`classifyShellCommand` 对这 5 族命令一直返回 `undecidable`，是 B3a 把「不记录」写成了「改判 allow」。这是 1.6.6 带出去的**回归**（`eb318299` 上 198/198 全绿），上一轮复核误判「HEAD 上就红」是因为基线取了已含回归的 `039d0fc3`。
- [stage-141] **引号内 `$()` / 反引号 fail-closed（REQ-080 / 6aad1911）**：静默窄口原只看引号外，而 bash 与 PowerShell 的**双引号内**同样执行 `$()` / 反引号 —— `node bin/openfeel.js flow status "$(rm -rf x)"` 载体只读、外层却会真执行。现在引号内外一律按第 4 类 warn + 落审计。
- [stage-141] **PowerShell `@()` 子表达式 fail-closed（REQ-080 / 6f2093a8）**：PS 7.6.11 实测 `@(1+1)` → 2 会真执行，故 `@(` 进静默窄口的 fail-closed 判据；`$[1+1]` 在 PS7 是字面量，**不**加判据（不过度收紧）。
- [stage-141] **`--bump` 现在自己写 `requiresCli`（REQ-079 / 454e6e7f）**：版本字段 4 → **5**（新增 `dsh/package.json` 的 `openfeel.requiresCli = ">=<新版本>"`，展开保留既有键序 `adapter` 在前），`checkVersionConsistency` 对「缺失 / 旧值」都返回 `ok:false` 并点名该字段 —— 此前靠发版说明让人手补，漏补就是「装了新适配器却按旧 CLI 语义工作」，且 `test/core/release-metadata.test.ts` 的 lockstep 断言会红。
- [stage-142] **`2>&1 | Select-Object` 不再让白名单失效（REQ-081 / 2174287a）**：此前 `2>&1` 被 `wrapperScriptArgv` 当作普通 token，`parseReleaseArgv` 因此报错 → 白名单不匹配 → 回落正文分类（脚本正文含 `git commit` 命中第 1 类被拒），而 agent 为截断输出几乎总会加管道/重定向；现在与裸命令同结论、同审计 reason。
- [stage-142] **`|` 截断吞掉发布参数（REQ-081 / 2174287a）**：旧 `matchReleasePublishInvocation` 只看 `tokens[0]`，管道后半段的 `--publish` 静默通过；现在逐段扫描，任何段出现 `--publish` / `--tag` / `--push` / `--commit-archive` 都硬拒。
- [stage-142] **`(...)` / `$(...)` / 反引号包裹的 `--publish` 曾整体放行（REQ-081 / 27802759）**：旧实现匹配不到带分组符/命令替换的命令位 → allow；现在归一化后按 `shell-release-publish` 硬拒。
- **发布闸硬化（REQ-084）**：guard 的 `--bump … --confirm` 不再放行 —— 只有 `--dry-run` 预演可过；`--bump … --confirm` 与 `npm run release -- --bump … --confirm`（node / 包管理器两载体）一律 deny（新 kind `release-bump` / reason `shell-release-bump`，文案「版本 bump 只能由人在外部终端执行；agent 只能 `--dry-run` 预演」）。`scripts/release.mjs` 距上次发布 `< 24h` 再发 patch 改为硬拒绝 **exit 1 零写盘**，`--confirm-twice` 保留兼容但已废弃、不再能绕过。

### Notes
- 验证基线（2026-12-15 实测，收敛 + 硬化后）：`node dsh/test/guard.js` **220/220**（exit 0）、`npx vitest run --maxWorkers=4` **115 文件 / 2877 用例**（exit 0）、`openfeel lint i18n` **1384 键**（exit 0）、`npx tsc --noEmit` exit 0。
- 本批次是 **patch**（1.6.5 → 1.6.6）：合并 1.6.6–1.6.9 四个批次（新增 CLI 子命令 `archive delete`、`test plan`、`req plan` 文本入口，新增 `feel_req action=plan` / `feel_archive action=delete`，JSON 契约 52/53 → 54/55、错误码表 20 → 26 行），无破坏性变更；DSH 工具数仍 15。
- 原 1.6.7–1.6.9 是未 push / 未发布的本地中间版本（npm 上仍为 1.6.5），已全部收敛进本次 1.6.6；四个 `flow-archive` 版本分片保留，不 push、不 npm publish、不打 tag。
- 发布走 CI（push master 后自动 `npm publish` 两个包），**不手动 publish、不打 tag**。

## [1.6.5] - 2026-11-27

> 把「克制」做成机制：版本只在发布窗口动、一次发布一个批次、发布前看得见本批次清单；同时补齐配置删除入口、让发布预演不再被门禁拦死。
> 需求 REQ-072、REQ-073、REQ-074（**本批次一次性发布**）。

### Added
- [stage-138] **`config unset <key>`（REQ-073 / A73.1—A73.4）**：`src/core/config.ts` 新增 `unsetConfigValue`（紧邻 `setConfigValue`，同一 YAML Document `deleteIn` → `parseYaml` + `ConfigSchema.safeParse` 复验 → 原子写回），`src/commands/config.ts` 新增 `unset` 子命令。支持 `defaults.X`（不限 schema，`test_enabled` 这类退役键同样可删）、`defaults` 整段、无点号的**顶层段**（如 `models`）；注释 / 行内注释 / 其它键序与配置全部保留，空文档不删文件。
- [stage-138] **`config unset --json`（A73.2 / 出口 #52）**：`{schemaVersion,key,removed,path}` 4 键固定序；键不存在或配置缺失 → 同形末位追加 `reason`（`not_found` / `config-missing`）并 **exit 1**（置 `process.exitCode` 后 return，不 `process.exit`）；非法键路径（`defaults.` / `a..b` / `__proto__` / `constructor` / `prototype`）与 **`--global` 不支持** → `INVALID_ARGUMENT`/1 零写盘。`config set` 仍无 `--json`，unset 是**故意例外**（需要 `removed` 机读位）。
- [stage-138] **`feel_verify action=config_unset`（A73.5）**：DSH 适配器只扩 action 枚举（复用 `key`，走同一 `config unset --json`），**工具数仍 15**；`test/cli/json-contract.test.ts` 增契约用例（#52）、`dsh/test/contract.js` / `dsh/test/verify.js` 增断言。
- [stage-138] **本仓库首个清理样本（A73.4）**：`.openfeel/config.yaml` 的退役 `models:` 段经 `config unset models` 删除（`^models:` 零命中，`defaults` 五键与注释不动），`readConfig` / `lint` / `init` 不受影响。

### Changed
- [stage-138] **`npm run release -- --bump patch|minor|major`（REQ-074 / A74.2）**：版本**只在发布窗口**推进 —— 目标版本 = 上次发布基线（`flow-archive` 中 semver ≤ 当前版本的最新一版，不按 mtime）递增，不取当前 `package.json`；写 `package.json` / `dsh/package.json` / `package-lock.json` 的 **4 个版本字段**；当前版本已等于目标 → `no-op: already <v>`、exit 0、**零写盘**（1.6.5 后再跑 `--bump patch` 不会变 1.6.6）；与 `--publish` / `--push` / `--commit-archive` / `--tag` / `--notes-only` 互斥。`STEPS` 六步链、`steps[].id` 与既有 20 个 `it` **零改动**，新 `--json` 键追加在末位。
- [stage-138] **本批次清单（A74.2）**：真实动作前打印「REQ-(n) / 阶段(n) / 改动文件(n)」，只含 `status=done` 且（`target_version` = 目标版本 **或** 关联 `<目标版本>-stage-*` 阶段）的 REQ —— 仓库里 17 条旧 done（v1.2.2—v1.5.6）被过滤；改动文件数用 `git rev-list -1 HEAD -- .openfeel/flow-archive/<上次版本>.json` + `git diff --name-only` 再并 `git status --porcelain` 去重（不依赖 tag）；`--dry-run` 不跑 git → `files=null`；`flow.json` 不可读时降级不阻断。
- [stage-138] **确认与 24h warn（A74.2）**：**只有 `--bump` 要 `--confirm`**（`--publish` / `--push` 语义不变、`docs/VERSIONS.md` 的兜底命令不改）；`--bump minor|major` 必须 `--reason`；距上次发布 < 24h 再发 patch 打印明确 warn，真实 bump 额外要求 **`--confirm-twice`**（与 `--confirm` 各管各的）。本版只 warn，**`<24h` 硬门不实现**（登记后续需求）。
- [stage-138] **feel_mode 提示词新增「版本纪律」（A74.1）**：版本只在发布时动 / 一次发布=一个批次 / 新想法进 backlog / 同批不连发 patch / 结构性才 minor、破坏性才 major。四组渲染态全部在 ≤1200 字符 / ≤25 行内（zh 802 / 919，en 1070 / 1186，16/19/15/18 行），4 份 `feel.md` 镜像与 `template-loader.ts` 同批重生成（parity 5/5），budget 测试新增 `批次` / `backlog` / `连发`（`back-to-back`）关键词断言。
- [stage-138] **reviewer 模板「过度设计」5 判据 + 计划外改动（A74.4）**：4 份 `openfeel-reviewer.md`（claude/opencode × zh-CN/en）新增不必要抽象 / 新依赖 / 兼容层 / IO 分支 / REQ 外公开契约五条，以及「改动文件不在 `## 允许改动` 或 REQ 范围 → **必须落 blocking REV**（`feel_flow action=review_add` + `auto_fix` 处置建议），不得只口头」；4 份 `openfeel-planner.md` 与 `src/core/req/plan-file.ts` 骨架新增 `## 不做清单` / `## 允许改动` 两节。模板尺寸按预期上调（四份 reviewer `ceiling = baseline`：7168 / 6685 / 7317 / 6841）。
- [stage-138] **规则文本（A74.3 / A74.5 / A74.6）**：`.openfeel/dev/dev_core.md` 与 `DEV_CORE_TEMPLATE_ZH/EN` 新增「版本与范围纪律」；`docs/VERSIONS.md` 新增「发布节奏（批次）」机制化表述与「发布指标定义」五指标（`releasesLast7d` / `medianIntervalHours` / `reqsPerVersion` / `patchPerMinor` / `outOfBatchRatio`，**只定义口径、不实现采集**）；`docs/commands.md` 的 release 段同步 `--bump/--reason/--confirm/--confirm-twice/本批次清单/24h warn`。
- [stage-138] 两包 lockstep → **1.6.5**；`openfeel.requiresCli` 抬到 `>=1.6.5`；`package-lock.json` 根版本同步；`dsh/ADAPTER.md` 新增 `## v1.6.5` 小节；新建 `docs/releases/v1.6.5.md`。

### Fixed
- [stage-138] **guard 放行仓库自身的发布预演（REQ-072 / A72.1—A72.2）**：`node scripts/release.mjs` + 纯预演参数（`argv ⊆ {--dry-run, --skip-build}` 且至少一个）→ class 4 warn 放行 + 审计 `detail.reason='release-dry-run-allowlisted'`；判定经 realpath **绑定「含 `.openfeel/` 的项目根」且相对路径恰为 `scripts/release.mjs`**，TEMP / 仓外同名脚本仍 class1 拒绝；含任一真实发布/提交参数（`--publish` / `--commit-archive` / `--tag` / `--push`）或未知参数仍走原 deny 路径，A67.5 断言零改动；`continue` 而非 `return`（防多语句后门）。`npm run release` 的 class4 既有分类不动。
- [stage-138] **migrate / update 全局配置测试隔离（A72.3）**：`test/core/migrate.test.ts` 的全局 `opencode.jsonc` 用例 `vi.mock('node:os')` 令 `homedir()` 指向每测试临时目录，并显式隔离 `HOME` / `USERPROFILE` / `CLAUDE_CONFIG_DIR`；断言**真实**全局文件 sha256 前后不变（4 个文件逐一对比，零真实写入）；根因**未复现**（只登记「未复现」，不写「已修复」；「保存原内容再写回」仍不作为隔离手段）。

### Notes
- 本批次**一次性**发布 REQ-072 / REQ-073 / REQ-074：1.6.0—1.6.4 曾是 5 个版本 / 17 个 REQ / 约 50 小时，其中两版归档相隔 32 秒且同属一个主题 —— 本版起用机制（`--bump` + 批次清单 + 24h warn + 提示词纪律）替代「完成即发布」的惯性；发布后本会话不再逐项升版。
- **未达 / 不实现（如实登记）**：`npm test` 连续 3 次 0 failed 未达（4 次中 1 次满绿，失败全在 runner 层并发 / 超时，根因未复现；不放宽超时、不禁并行掩盖）；dashboard/metrics 采集、批次锁 `BATCH_LOCKED`、`<24h` 硬门均登记为后续需求。
- 发布走 CI（push master 后自动 `npm publish` 两个包），**不手动 publish、不打 tag**。

## [1.6.4] - 2026-11-26

> 清理 1.6.3 遗留的文档/死代码债：model 死文案与死分支、ADAPTER 验证计数快照、config `models:` 迁移提示；零行为与 JSON 契约变更。
> 需求 REQ-071。

### Changed
- [stage-137] **model 死文案清零（REQ-071 / A71.1）**：`src/core/i18n-data/{zh-CN,en}.ts` 删除 `model.get.inconsistent` / `model.get.shadowed`（中英各 2 行）；`src/commands/model.ts` 删除三段不可达分支（`scope=default` 的 inconsistent、未指定 scope 的 inconsistent、shadowed）；`dsh/docs/compat/commands.md` 的 `model` 小节改为「两分支已在 v1.6.4 删除（`inconsistent` / `byScope` 字段保留以稳定 JSON）」。
- [stage-137] **JSON 契约不变（A71.2）**：`GetModelResult` 的 `inconsistent`（恒 `false`）与 `byScope.default`（恒 `null`）字段保留；`model get --json` 六键序、`model list --json` 顶层/条目键序、`get --scope default --json` 的 `model:null,source:null`（exit 0）均不变。
- [stage-137] **验证计数刷新（A71.3）**：`dsh/ADAPTER.md` 验证段改「五套」（contract 54 / verify 136 / guard 193 / preflight 10 / integration 跳过，2026-11-26 实测）；`dsh/README.md` 与 `dsh/ACTION-GUIDE.md` 的同源旧值（53/129/180/191/四套）同步修正。
- [stage-137] **旧项目 config 迁移提示（A71.4）**：`docs/GETTING_STARTED.md` 新增说明——旧项目 `.openfeel/config.yaml` 的 `models:` 段不生效，可整段手动删除（受 guard 保护、agent 不可写），删除后重启会话；`openfeel init` 新项目已无该段。
- [stage-137] 两包 lockstep → **1.6.4**；`openfeel.requiresCli` 抬到 `>=1.6.4`；`package-lock.json` 根版本同步；`dsh/ADAPTER.md` 新增 `## v1.6.4` 小节；新建 `docs/releases/v1.6.4.md`。

## [1.6.3] - 2026-11-25

> 彻底不预设模型：opencode agent 模板去 `model`、框架去 agent 模型注入、`default` 层移除（两层语义）、模板正文去厂商名。
> 需求 REQ-070。

### Changed
- [stage-136] **opencode agent 模板去 `model`（REQ-070 / A70.1）**：`templates-data/opencode/agents/{zh-CN,en}/openfeel-{executor,explorer,reviewer,utility,vision}.md` 删除 frontmatter `model: deepseek/deepseek-flash`（10 份）；注入副本（`template-loader.ts`）与部署副本同步零 `^model:`。
- [stage-136] **框架不再注入 agent 模型（A70.2）**：`buildGlobalOpencodeFrameworkObj()` 只剩 `$schema` / `default_agent`；用户 `opencode.jsonc` 既有 `agent.*.model` 仍由 `deepMergeJsonc` / `mergeAgentDefaults` 原样透传（不清理、不覆盖）。
- [stage-136] **`openfeel model` 两层语义（A70.3）**：`default` 层移除——`set --scope default` 明确拒绝（`model.set.defaultRemoved`，exit 1）；`get --scope default` 返回 `model:null,source:null`；生效链改 `project > global > 平台默认`；`byScope.default` 键与 `inconsistent` 字段保留（JSON 契约稳定）。i18n 新增中英 `model.set.defaultRemoved`。
- [stage-136] **skills 去预设（A70.4）**：`openfeel-model-check` / `openfeel-model-config` / `openfeel-agent-model-check` / `openfeel-cli-usage` 不再把 deepseek 系列描述为默认 / 主力 / 异种；`openfeel-cli-usage` 正文改两层叙述（frontmatter 定长 2766 不动）。
- [stage-136] **模板正文去厂商名（A70.7）**：`agents-md` ×2 与 `claude/constraint` ×2 的视觉行改「多模态模型（由平台提供）」/「Multimodal model (platform-provided)」；8 处 agent 正文「（如 DeepSeek V4 Pro）」→「（例如你选择的模型）」/`(e.g., the model you choose)`。
- [stage-136] **DSH 适配器（A70.5）**：`feel_model` 的 `scope` 枚举去掉 `default`（`['global','project']`），description / 示例改两层；`dsh/docs/compat/commands.md` 的 `model` 小节同步；`dsh/ADAPTER.md` 的 `requiresCli` 抬到 `≥1.6.3` 并新增 `## v1.6.3` 小节。
- [stage-136] 两包 lockstep → **1.6.3**；`openfeel.requiresCli` 抬到 `>=1.6.3`；`package-lock.json` 根版本同步；README×2 / `docs/commands.md` / `docs/json-contract.md` / `docs/VERSIONS.md` 的「三层级 / default > project > global」误述改为两层链。

### Fixed
- [stage-136] `test/core/update.test.ts` 的 stage-94 三条用例按「模板无 `model` ⇒ 部署不写；用户手工插入的 `model` 行仍保留」重定基线；`:842-849` 静态断言改为阴性（`writeFrontmatterModel` 等写 helper 已移除）。
- [stage-136] `test/core/model-config.test.ts` / `test/commands/model.test.ts` / `test/cli/json-contract.test.ts` / `test/core/opencode-config.test.ts` 按两层语义重定基线；`test/core/templates.test.ts` 新增「模板零 `model`」与 A70.7 锁定断言（`templates-migration.test.ts` 逐字节用例继续绿）。

## [1.6.2] - 2026-11-25

> 默认配置不预设模型：默认 config 模板移除硬编码 models 段，Agent 使用平台/会话所选模型。
> 需求 REQ-069。

### Changed
- [stage-135] **默认配置不预设模型（REQ-069）**：`writeDefaultConfig` 的 ZH/EN 模板删除 `models:` 段（原 `default`=deepseek-v4-pro、`roles.fast`=deepseek-flash、`roles.cross_model`=glm-5.1），改为「不预设模型」注释；`config.yaml` 的 `models` 段保持**可选**、仅 Awareness、**不生效**（`ModelsSchema` 与 `readConfig` 的 `models: null` 兼容逻辑零改动）。

### Fixed
- [stage-135] 模板不再写死 deepseek / glm 模型名；`openfeel init` 生成的新配置不含 `model_name:` / `provider:`。
- [stage-135] `README.zh-CN.md` / `README.en.md` / `docs/commands.md` / `docs/GETTING_STARTED.md` 更正旧「默认模型配置 / init 自动检测模型」误述为「不预设模型（由平台/会话选择）」。

## [1.6.1] - 2026-11-25

> 发布链路一条命令 + 文档写白名单 + 需求审查相位 + 需求级计划生成 + 流程债看板 + 派发闭环/遵守率 + guard wrapper 静态分类。
> 需求 REQ-061~067。

### Added
- [stage-133] **`npm run release` 一条命令（REQ-061）**：`scripts/release.mjs` 串起 version → build → publish → market → archive-commit → tag 六步；默认零真实 publish，唯一真实发布开关是 `--publish`（先 `npm whoami`，失败早停并提示 `npm login`，绝不打印 token）；`--dry-run` 预演、`--notes-only` 只出 CHANGELOG 草稿（人工确认后才 `--write-changelog`）、`--commit-archive` 只提交归档产物白名单、`--tag` 才打 tag。
- [stage-133] **文档 / 夹具写白名单（REQ-062）**：`review_passed` / `test_passed` 相位放行 `docs/**`、根级 `*.md`、`test/fixtures/**`、`dsh/test/fixtures/**`（审计 `reason:'doc-asset-phase'`），`src/**` 与 `test/core/**` 仍拒；`flow advance --force` / `flow stage reset --force` / 各门 `allowGateOverride` 收敛为同一 `GateOverride` 审计（`{gate_overrides,gate_missing,by,reason,from,to,at}`，含 `from`/`to`）。
- [stage-133] **需求审查相位（REQ-063）**：`REQ_STATUSES` 新增 `review_pending`（`in_progress → review_pending → done`，可回退；旧 `in_progress → done` 直连移除，`--force` 留痕 `gate_overrides=['req_review']`）；`req claim/advance/complete` 首次提供 `--json`（出口 #47~#49）与稳定错误码 `REQ_REVIEW_REQUIRED` / `REQ_VERIFY_REQUIRED`。
- [stage-133] **需求级计划一条命令（REQ-064）**：`req plan <id> [--force]`（出口 #50，固定路径 `.openfeel/plan/reqs/REQ-NNN.plan.md`，四节 + 变更记录）；`req body --from <md>` 按 `##` 一次导入多节（元信息小节受保护）；`lint fill --fix-plan` 只补缺失计划（`created[]` / `skipped[]`，仍恒 exit 0）；`--text` 多行 / CRLF / `###` 字节保真，适配器改走临时文件 `--file`。
- [stage-133] **测试夹具工厂 + 流程债看板（REQ-065）**：`test/fixtures/req-input.js` 为字段口径单点（`factories.ts` 与 `dsh/test/verify.js` 共用）；`dashboard --json.flowDebt` 四类债 `emptyBody` / `missingPlan` / `unstamped` / `devStale`（与 `lint fill` 同源）。
- [stage-133] **派发闭环 + 遵守率（REQ-066）**：`feel_dispatch action=finish` 按 `dispatchId` 原地补写 `closing{status,artifacts,durationMs,summary}` + 顶层 `closedAt`（幂等）；`feel_status.dispatch` 增 `open[]` / `closedRatio`，`missingRoles` 改按 `closing.status==='done'`；`feel_verify action=adherence`（数据源 `lint adherence --json`，出口 #51）输出四指标 `{value,definition}`，样本不足 → `null`。
- [stage-133] **guard wrapper 静态分类（REQ-067）**：`pwsh -File` / `cmd /c` / `bash <脚本>` 读脚本内容（≤64KB）按同一套 `classifyShellCommand` 递归分类；UTF-16LE+BOM 解码后命中 deny；GBK 不解码 → `undecidable`（warn，`strict` 仍拒）并写审计 `{wrapper,scriptPath,reason}`。

### Changed
- [stage-133] `flow advance` / `flow stage reset` 的 `--reason` 成为 `--force` 留痕原因（缺省 `manual`）；`--force` 文案统一为「留痕放行」，不绕过 done 门 / blocking REV / 归档判据。
- [stage-133] JSON 契约计数 46/47 → **51 成功出口 / 52 注册 `--json` 选项**（#47~#51；`release` 脚本的 `--json` 不进 CLI 出口表）；错误码表 15 → **20 行**。
- [stage-133] 两包 lockstep → **1.6.1**；`openfeel.requiresCli` 抬到 `>=1.6.1`。
- [stage-134] **版本号回落 1.6.1（REQ-068）**：上一版版本号定得过高（按 minor 级，实为补丁级改动），本次纠正为 **1.6.1** —— 两个 `package.json` lockstep、`requiresCli >=1.6.1`，全仓文档 / 注释 / 夹具的版本标注同步；历史阶段 ID（`v1.7.0-stage-133`）的归档与溯源引用**保留不改**。
- [stage-134] **发布改走 CI 自动发布（REQ-068）**：`npm run release` 默认只做版本校验 + build —— `publish` 步骤记 `skipped`（`publishMode='ci'`）、`market` / `archive-commit` / `tag` 各自缺省 `skipped`（需 `--with-market` / `--commit-archive` / `--tag`）；新增 **`--push`**（在 `archive-commit` / `tag` 之后 `git push`，推 commit 与 tag；`--dry-run` 下只标 `planned`）；`--publish` 降级为**人工兜底**。
- [stage-134] **CI 发布流程（唯一标准路径）**：**push 到 master 且 `package.json` 版本 ≠ npm 已发版本 → CI 的 publish job（`.github/workflows/ci.yml`）自动 `npm publish`**（`openfeel` + `openfeel-dsh`）；**tag / release 不触发**，**无需手动 `npm publish`**，也不必打 tag；CI 失败才用 `--publish` 兜底并记录原因。

### Fixed
- [stage-133] `req plan --json` 的 help 文案补齐覆盖路径条件键 `replaced`（6 键 → 覆盖时 7 键），与实测输出一致。

### Notes
- [stage-134] **版本号分级规则**：版本号**默认按补丁 `x.y.Z` 推进**；**只有结构性 / 行为性变更才升 minor**；**破坏性变更才升 major**；小改动不要升二级 / 一级（修 CI / 改文档 / 补测试 / 修 bug → 只 `Z+1`）。同一规则写入 Feel 提示词（`dsh/lib/surface/prompt.js` + 4 份 `feel.md` 副本，渲染态仍 ≤1200 字符 / ≤25 行）与 `.openfeel/dev/dev_core.md`；CI 发布规则同时写入 `DEV_CORE` 模板（新项目 `init` 自带）。
- 真实 `npm publish` 由 **CI** 在 push 到 master 且版本变化时执行；本地 `npm run release` 只做版本校验 + build（`--dry-run` 预检、`--push` 推送）；`--publish` 仅作人工兜底。

## [1.6.0] - 2026-11-24

> 流程可信度版本：需求正文与执行前计划从「约定」变成**可校验的门**（硬门 + `--force` 留痕 + 审计），
> 主会话「只调度」从提示升级为有台账的硬规则。需求 REQ-055~060。

### Added
- [stage-132] **`req body`（REQ-055）**：需求正文**唯一业务小节写入口**（`--section` + `--text`/`--file`，`--append`/`--replace`），元信息小节受保护，每次写入追加 `## 变更记录`；`--json` 出口 #45。配套 `lint req --json.fill` 与 `lint fill`（出口 #46）枚举空壳正文 / 缺需求级计划 / 空阶段文档（advisory，不改退出码）。
- [stage-132] **执行前计划门（REQ-056）**：进入 `exec_running` 前阶段 `plan.md` 与在办需求的 `.openfeel/plan/reqs/REQ-NNN.plan.md` 必须存在**且写实**，否则 `STAGE_PLAN_GATE` 零写盘拒绝；`flow stage reset --to exec_running` 同口径。`→done` 前若计划被改动且未写 `## 偏差与回写` → `REQ_PLAN_DEVIATION`。
- [stage-132] **`feel_dispatch`（REQ-057）**：派发即记账（`.openfeel/dev/dispatch.jsonl`，24h / 200 行清理，受 guard 保护），`feel_status` 返回 `dispatch{required,records,missingRoles}` 与动作型 `nextAction`；`feel_next.dispatch` 用真实 stage/phase/agent 填充。
- [stage-132] **`feel_dev`（REQ-059）**：`action=sync|status` 暴露开发账本同步；`stage set` / `req advance|complete|review|verify|body` 成功出口自动同步 `.openfeel/dev/` 与 `dev_last.md`；新增 `DEV_SYNC_STALE` 门（仅同步失败时拦，`--force` 留痕放行）。
- [stage-132] **每轮提醒（REQ-060）**：提示词压到 ≤1200 字符 / ≤25 行（实测 zh 700/817、en 1038/1154 含 Free Mode），并以 `ctx.systemPrompt.context` 注入降级档提醒（写类工具后 / 每 5 步）；五份调研结论落 `docs/research/*-2026-11-24.md`。

### Changed
- [stage-132] **需求生命周期强制链（REQ-058）**：`general` 需求与零关联阶段的 `fast`/`full` 需求在 `→in_progress` 前必须有写实计划（`REQ_PLAN_GATE`）；阶段级转移表**一字不改**（`general` 阶段级仍写不进去，属防御性拒绝）。
- [stage-132] `req advance` / `complete` 增加 `--force`：正文门 / 计划门 / 偏差门均**留痕放行**（写 `body_waiver` / `plan_waiver` / `plan.deviations+1` + `flow.json.log` 审计），文件仍须补写。`claim` **不校验正文**（认领≠开工，保证 `req add --claim` 原子成功），正文门在 `→scheduled`/`→in_progress`/`→done` 触发。
- [stage-132] `flow advance --force` 语义细化：只把 `allowGateOverride` 传给核心层做 `gate_overrides` / `gate_missing` 快照，**并不因此绕过 done 门、blocking REV 门与归档判据**。
- [stage-132] JSON 契约计数对齐 **46 个成功出口 / 47 个注册 `--json` 选项**；`dsh/` 工具面 13 → **15**（`feel_dispatch` / `feel_dev`），`openfeel.requiresCli` 抬到 `>=1.6.0`。

### Fixed
- [stage-132] **计数基线漂移**：`dev clean`（v1.5.23 / REQ-041 已实现）补登为出口 #44，文档与测试计数重新自洽（此前文档 43/44 与测试 45/44 各自为政）。
- [stage-132] `feel_prompt` 副本分叉风险：`dsh/lib/surface/prompt.js` 为单一源，`template-loader` 与 claude/opencode 四份 `feel.md` 以 parity 标记块镜像，新增 sha256 一致性测试。

### Notes
- 两包版本 lockstep（`openfeel` / `openfeel-dsh` → 1.6.0）。
- 存量 48 份空壳正文**不批量回填**：`lint fill` 列举、下一次状态流转由 `REQ_BODY_GATE` 拦（补正文或 `--force` 留痕）；归档通道不受影响。

## [1.5.25] - 2026-11-20

> 数据驱动的小版本：先用本地 DSH 历史会话量化「流程到底占多少时间」，再按实测结论做两件事——
> 合并需求记账、把等待从轮询改成事件。研究报告见 `docs/research/workflow-speed-2026-11-20.md`。

### Added
- [stage-13] **`req add --start`（REQ-053）**：开单后直接 `scheduled → in_progress`；配合 `--claim` / `--stage` 与 `req complete`，一个需求从创建到收口只需 2 条命令（原实测 7.9 次调用）。
- [stage-13] **`feel_next.waitStrategy` + 系统提示「效率」节（REQ-054）**：等待子 agent / 后台任务优先用完成通知或 `wait_agent`，避免 `job_output` / `list_agents` 轮询（实测 CulaHub `job_output` 335 次合计 421 分钟，占墙钟 29%）；同时提示批量优先与记账合并。

### Changed
- [stage-13] `feel_req action=add` 支持 `claim` / `stage` / `start` 参数（与 CLI 对齐）。

### Notes
- **研究结论（与直觉相反）**：`feel_*` 流程记账只占墙钟 **3.9%（CulaHub）/ 0.6%（本仓）**，砍流程换不来小时级提速；真正的靶子是后台等待、构建/测试粒度与每轮调用数。
- **明确不做**：写工具自带状态快照、去掉 preflight 显式读——实测只省约 1 分钟，却让跨会话恢复 / 子 agent 有盲写受保护文件的风险。
- 两包版本 lockstep（`openfeel` / `openfeel-dsh` → 1.5.25）。

## [1.5.24] - 2026-11-20

> 反馈与实测驱动的「状态可信 + 收口提速」版本：状态类文件自动维护、误导性提示修正、历史遗留清理、归档产物自动提交，
> 以及 `req complete` 一条命令走完收口链路。需求 REQ-046~051，门禁 97 文件 / 2451 例。

### Added
- [stage-12] **`flow archive` 自动提交归档产物（REQ-046）**：默认提交 `chore: 归档 <version>（版本分片）`，**只暂存** `.openfeel/flow.json` / `flow.json.bak` / `flow-archive/` / `requirements/`（不扫全树 WIP）；`--no-commit` 可关；非 git / 无变更 / 并发会话跳过并提示；`git commit` 失败时人读与 `--json` 都写 stderr（失败必须有信号）。
- [stage-12] **`dev clean --legacy [--include-archive] --yes`（REQ-050）**：清理旧模板残留（`task_claim.md` / `todo-current.md`）与陈旧 `current_archive/*.md`；破坏性删除需显式 `--yes`，`--include-archive` 必须配 `--legacy`。
- [stage-12] **`req complete` 支持从 `draft` / `scheduled` 起（REQ-051）**：自动补 `scheduled → in_progress`，再 review + verify + done，一条命令完成收口；`blocked` / 终态拒绝且零写盘。

### Changed
- [stage-12] **状态类文件自动维护（REQ-048）**：`dev/current.md` 与 `dev_last.md` 同吃受管 AUTO 块（不再停留在模板内容）；块内「关联需求」列出**全部**需求与完成度（多需求阶段不再少报）；`stage.status` 改为按相位投影（`plan_* → planned`、`scheme_*/exec_running/review_pending → coding`、`test_* → testing`），并新增 `coding` 到 `STAGE_STATUS_VALUES`；`flow health --fix` 会把存量 `stage.status` 按相位重算并落盘。
- [stage-12] **署名与回显（REQ-049）**：`--by` 缺省改为**项目用户**（`.info.json user` → `OPENFEEL_USER` → `openfeel`），不再用随进程变化的会话哈希；人机区分与回溯落到记录里的 `session` 字段；DSH 工具回显改为 `bySource: explicit / cli-default`，不再输出假一致的 `by`。
- [stage-12] **阶段收口 guard 措辞**：从「可考虑阶段收口 / 归档」改为「阶段是版本容器，可继续加需求；确认要发这一版才收口」，避免诱导提前归档。

### Fixed
- [stage-12] **AUTO 块写入健壮性**：加文件锁；插入锚点跳过代码围栏内的 `## `；标记残缺（只有 begin/end 之一）时拒绝改写并告警，不截断用户内容。
- [stage-12] **测试 flake**：`deployment-integration` 场景 F（双 harness setup+update）并行跑时常贴近默认 5s 超时 → 显式 30s。

### Notes
- 本版含破坏性删除入口（`dev clean --legacy`），但默认关闭且需 `--yes`；`dev_core.md` / `decisions.md` 不在清理范围（活功能）。
- 两包版本 lockstep（`openfeel` / `openfeel-dsh` → 1.5.24）。

## [1.5.23] - 2026-11-17

> 反馈驱动版本：CulaHub（UE 5.8 开放世界）连续 66 轮自动推进后的 13 条反馈逐条核实（`docs/phase-6/`），
> 本轮落地 12 条 + 4 个反馈未提及的缺陷；1 条（goal 上下文）因依赖宿主 API 未实现，1 条（criteria 升级门禁）
> 只做只读引用。

### Added
- [stage-11] **`openfeel dev clean`（REQ-041）**：运行态文件不入库——保证 `.gitignore` 覆盖 `.openfeel/dev/*` 与 `guard-audit.jsonl`，把已跟踪的运行态文件 `git rm --cached` 移出索引（不删工作区文件）；幂等，`--dry-run` 零写盘，`--json` 输出 `{schemaVersion, gitRepository, gitignore, removed, dryRun}`（注册 `--json` 选项 44 → 45）。
- [stage-11] **`req waive <id> --reason [--by] [--revoke]`（REQ-043）**：显式豁免——阶段 done 门不再计入该需求，记录谁/何时/为何放弃（与 `cancelled` 区分）；`requirement_waive` / `requirement_unwaive` 审计。
- [stage-11] **`req trivial <id> --reason [--revoke]`（REQ-043）**：trivial 显式标记——done 门跳过 review/verification 两项（阶段相位门与聚合门不变）；不做按路径自动豁免。
- [stage-11] **`req complete <id> --result --note [--kind] [--evidence] [--by]`（REQ-043）**：一次收口 = review + verify + advance(done)，复用既有判据单点；任一步失败零写盘。
- [stage-11] **`req add --claim --stage`（REQ-043）**：一次开单 + 认领 + 关联（收口序列 7 → 5 次调用的第一步）。
- [stage-11] **`stage status` 进度视图（REQ-042）**：新增 `progress`（关联需求 done/total、最老 in_progress、当前相位进入时间）；JSON 向后兼容新增键。
- [stage-11] **`stage verify --criteria <ids>`（REQ-044）**：验收判据 id 写入验证记录（只读引用，不参与 done 门）。
- [stage-11] **`feel_next.example`（REQ-044）**：按当前相位给一条最小可复制示例，替代维护一份会漂的 help 表。
- [stage-11] **失败指标（REQ-042 / 缺陷 A）**：新增 `recordPhaseWindowRun`；`flow advance` 异常路径记 `failure`，修复 `metrics.json` 的 `failedRuns` 恒 0 的静默误导。
- [stage-11] **op 失败原因（REQ-044）**：`flow attempt --reason` 落审计；`feel_status.recovery.failureHint` 在同一 op 失败 ≥2 次时提示 `feel_kb add`。

### Changed
- [stage-11] **`--by` 可省（REQ-042）**：`req review` / `req verify` / `stage verify` 缺省写 `session:xxxxxxxx`（会话标识短形式）；`feel_req` / `feel_stage` 同步放开门禁参数。
- [stage-11] **`recovery.handoffRef`（REQ-044）**：给出交接摘要的**位置**（`dev_last.md` 的 auto 块与 `## 交接摘要`），避免下游继续误把 `dev/current.md` 当自动交接文件。
- [stage-11] **`current.md` 模板措辞**：删掉「每次提交自动归档最旧一条」这条从未实现的承诺，改为指向 `dev_last.md`。

### Fixed
- [stage-11] **`.openfeel/dev/.sync.json` 未忽略（REQ-041 / 缺陷 C）**：此前每次 advance 都写且被归档的 `git add -A` 扫进提交；现进 `.gitignore`，`init` 也为新项目补运行态条目。
- [stage-11] **门禁误伤 `git rm --cached`（REQ-041）**：`--cached` 判为纯索引操作放行（不带 `--cached` 的 `git rm` 仍按目标写判定）；未 ignore 的目标会被下次自动提交加回索引（净效果白做一次，不丢数据）。
- [stage-11] **`feel_flow.result` 死字段（REQ-042）**：删除从未被消费的参数（Breaking：传了会报参数错误）。
- [stage-11] **`feel_req` done 门描述过时（REQ-042 / 缺陷 D）**：更正为「关联阶段已进入 `exec_running` 及之后即可完成」（实际判据一直如此，描述停留在 v1.5.7 之前）。
- [stage-11] **聚合写侧复检（REQ-042 / 缺陷 B）**：`syncRequirementStatus` 写 done 前复用 `canCompleteRequirement`；生产路径由阶段 done 门兜底，此处是防御性不变量。

### Notes
- **未实现（如实记录）**：`feel_next` 注入 `goal: {id, round, maxRounds}`——goal 属 DSH 宿主能力（`dsh-tool-goal`），插件侧无公开契约可读，留待宿主 API 明确后补。
- **只做只读引用**：`criteria` 升级为 done 门判据会拒绝所有存量阶段，按 `docs/phase-6/03-rollout-plan.md` 的「明确不做」留到后续版本。
- 两包版本 lockstep（`openfeel` / `openfeel-dsh` → 1.5.23）。

## [1.5.22] - 2026-11-14

> 文档：`openfeel-dsh`（DSH 适配器）的 npm 页面改为**以 OpenFeel 为主**介绍——先讲它是什么、解决什么问题、两个体系、两种模式、记录位置，再说明「这是 OpenFeel 在 DSH 上的适配版本」；适配器技术细节移到「适配细节」一节。

### Changed
- [stage-10] **`dsh/README.md` 重排（REQ-039）**：开头改为 OpenFeel 介绍 + 「本页面是 OpenFeel 在 DeepSeek Harness 上的适配版本」一句话；安装章节后移；工具面 / 命令面 / 系统提示 / 写入门禁 / 验证 / 目录结构 / 已知限制归入「适配细节」。
- [stage-10] 版本 1.5.22（两包 lockstep、`requiresCli >=1.5.22`）；市场索引随之更新。

### Notes
- 纯文案改动：行为、配置与门禁不变。

## [1.5.21] - 2026-11-14

> 文案：README 与 DSH 适配器页面（npm `openfeel-dsh` 的 README）改为面向非程序员的通俗介绍，先说清楚解决什么问题，再讲阶段、需求、两种模式和记录位置。无行为变更。

### Changed
- [stage-8] **README 重写（REQ-037）**：开头改为「它解决两个问题（聊久了会忘事 / 做事容易跳步骤）→ 版本与阶段 → 待办清单 → 两种使用方式 → 记录存在哪」；命令与适配器细节保留在后半部分。
- [stage-8] **`dsh/README.md` 重写**：开头同样是通俗说明（它做什么 / 它不做什么），安装二选一（`openfeel setup --tools dsh` 或 `dsh plugin add openfeel-dsh`）与后续技术章节保留。
- [stage-8] **`dsh/package.json` 描述**改为通俗说法，市场卡片/索引随之更新；版本 1.5.21。

### Notes
- 纯文案改动：配置值、解析层级与门禁行为不变。

## [1.5.20] - 2026-11-14

> 分发能力：适配器 `dsh/` 以独立 npm 包 **`openfeel-dsh`** 随 CLI 同步发布（社区市场需要 npm 身份），此后可直接 `dsh plugin add openfeel-dsh`；CLI 与门禁仍是必需组件。

### Added
- [stage-6] **适配器独立发 npm（REQ-035）**：`dsh/package.json` 移除 `private`、补 `publishConfig.access=public`、`files` 增 `LICENSE`；CI 的 `publish` job 在 CLI 发布后按「`dsh/package.json` 版本 ≠ `npm view openfeel-dsh version`」幂等执行 `npm publish ./dsh --access public`。两包版本 lockstep；`requiresCli` 声明所需 CLI 下限（安装工具/市场读取，适配器不做硬校验）。
- [stage-6] **README**：DSH 适配器一节新增「社区市场安装（v1.5.20 起）」，说明 `dsh plugin add openfeel-dsh` 之外仍需 `npm i -g openfeel` + `openfeel setup --tools dsh` + 重启宿主。
- [stage-6] **市场文档**：`docs/market/README.md` 渠道表更新（社区一键安装由 ❌ 改为 ✅）；`docs/research/dsh-plugin-market-landscape.md` 的「路径 C」更新为「npm 侧已完成，下一步 awesome-dsh-plugin PR」。

### Notes
- 单仓发布子目录包（`npm publish ./dsh`），**不需要镜像子仓库**；`repository.directory` 已指向 monorepo 的 `dsh/`。
- 配置值、解析层级与门禁行为不变。

## [1.5.19] - 2026-11-14

> 术语定名 + DSH 市场索引：`feel_mode` 两态正式称为 **Feel Mode（流程模式，`enabled`）** 与 **Free Mode（自由模式，`disabled`）**；README 新增「两种模式」对照；新增官方 format 1 市场索引。配置值与门禁行为不变。

### Added
- [stage-4] **术语定名（REQ-034）**：`enabled` = **Feel Mode（流程模式）**、`disabled` = **Free Mode（自由模式）**；DSH 提示词状态行与自由模式节标题同步（`Feel Mode（流程模式）已启用` / `Free Mode（自由模式）已启用`），`docs/commands.md` / `dsh/README.md` / `dsh/docs/compat/pipeline.md` 统一称呼。
- [stage-4] **README 重订**：新增「两种模式：Feel Mode 与 Free Mode」对照（行为 / 适合场景 / 默认 / 切换命令），并明确 `feel_mode` 与 `workflow_mode` 正交（是否强制流程 vs 走多少道关）。
- [stage-4] **DSH 市场索引**：`docs/market/index.json`（官方 format 1；`source = git + 固定 commit + path:/dsh`）由 `npm run market:index` 生成、`npm run market:index:check` 校验；插件标题统一为 `OpenFeel`，描述随 `dsh/package.json` 更新。
- [stage-4] **调研落地**：`docs/research/dsh-plugin-market-landscape.md` 增补「2026-11-14 落地状态与操作清单」（官方发现页 / dsh.market / 社区一键安装前置 = 独立 npm 包）；`docs/market/README.md` 补 Pages 前置与当前状态。

### Notes
- 本次仅称呼、文档与索引变化：配置值、解析层级、状态机与全部门禁行为不变。

## [1.5.18] - 2026-11-13

> 行为变更：`feel_mode` **默认值**从 `enabled` 改为 `disabled` —— 全新安装 / 全新用户开箱宽松；显式 `enabled` 仍可钉死严格。解析层级、门禁与归档逻辑不变。

### Changed
- [stage-3] **默认翻转（REQ-033）**：`DEFAULT_CONFIG.feel_mode` 与 `ConfigDefaultsSchema` 的默认值改为 `disabled`；`resolveFeelMode` 的 builtin 层随之改变。项目 `defaults.feel_mode` > 全局 `preferences.feel_mode` > `builtin` 的层级、显式声明语义与「即时生效」均不变。
- [stage-3] **init 模板**：`CONFIG_TEMPLATE_ZH/EN` 默认仍**不写键**，注释改为「缺省宽松；取消注释 `feel_mode: enabled` 可钉死严格」。
- [stage-3] **适配器镜像**：`dsh/lib/adapters/feel-mode.js` 的 builtin 回落改为 `disabled`；未显式声明时系统提示默认渲染「自由模式」节、`workflowGate` 默认 `feel-mode-off`（均为既有 `disabled` 语义，无新增分支）。
- [stage-3] **测试**：config / preflight / dsh verify 矩阵按新默认更新；strict 用例改为项目显式 `enabled` 钉死，并新增「默认 disabled 时 strict 降级 warn」用例。
- [stage-3] 文档与 skill 快照同步（README / docs/commands.md / docs/VERSIONS.md / dsh/README.md / dsh/docs/compat/pipeline.md / `openfeel-cli-usage` 三副本）；版本号 1.5.18。

### Notes
- 既有项目若已显式写 `feel_mode`（`enabled` 或 `disabled`），行为完全不变；只有**未显式声明**的项目/用户受默认值影响。

## [1.5.17] - 2026-11-11

> 新特性：`feel_mode` 流程开关（默认 `enabled` = 按门禁走流程；`disabled` = 软关闭流程强制）+ 配套修复「需求 ID 分配不感知归档」。

### Added
- [stage-1] **`feel_mode` 开关（REQ-031）**：项目 `.openfeel/config.yaml` 的 `defaults.feel_mode` 覆盖全局 `~/.config/openfeel/profile.yaml` 的 `preferences.feel_mode`，缺省 `builtin=enabled`。新增解析单点 `resolveFeelMode`（`src/core/config.ts`）；`config get --all` 四键→五键、`config get --global` 6 键→7 键，`config set` / `config set --global` / `config effective` 均支持；`feel_status` / `feel_next` 输出 `feelMode{value,source}`。
- [stage-1] **`disabled` 语义（软关闭）**：不强制创建需求/阶段（`workflowGate` 的 `no-active-stage` 分支换为 `feel-mode-off`，`required:false`、无标题文案）；CLI `preflight` 的 `strict` 降级为 `warn`（`checkPreflight().mode` 同步报 `warn`）；DSH 系统提示注入「自由模式」节（中/英）。**保留**：状态机合法性、`done` 门、阶段验证门、版本归档判据、blocking REV 门、写入门禁、`guard-*` 失活告警。
- [stage-1] **适配器镜像解析**：`dsh/lib/adapters/feel-mode.js`（同步读项目 config.yaml / 全局 profile.yaml，每轮现读、即时生效）；`dsh/test/verify.js` 增解析矩阵 / 提示词分支 / gate 优先级断言，`dsh/test/contract.js` 断言 compact 档保留 `feelMode`。

### Fixed
- [stage-1] **需求 ID 分配不感知归档（配套修复）**：`meta.last_req_seq` 在版本归档时不前进，导致归档过的 ID 被复用（本仓 v1.5.8 归档 REQ-025~030 后计数器仍为 24，新需求会分配出重复 ID）。写侧：`flow archive` 在移除需求前抬升计数器（`maxRequirementSeq` + `raiseRequirementSeqFloor`）；读侧：`req add` / `req split` 分配前把 `.openfeel/flow-archive/*.json` 的最大号并入下限（`archivedRequirementMaxSeq`）。

### Changed
- [stage-1] 文档与模板：`docs/commands.md` / `docs/json-contract.md` 更新五键 / 7 全局键与 `feel_mode` 语义；`dsh/README.md` / `dsh/docs/compat/pipeline.md` / `dsh/ACTION-GUIDE.md` 同步；`init` 生成的 `config.yaml` 模板新增 `feel_mode` 注释与默认值。

## [1.5.16] - 2026-11-08

> 小批次：1.5.15 复核中确认的两处不一致 + 文档缺口 —— `attempt` 不更新 `checkpoints.exec.attempts`、done op 仍报空模板告警；明确 `req claim` 不改状态、第 4 类 shell 判定为非阻断告警。

### Fixed
- [stage-131] **`checkpoints.exec.attempts` 同步（REQ-024）**：`recordAttempt` 在 `op.attempts += 1` 后同步写 `checkpoints.exec.attempts`（pass / fail-retry / fail-exhausted 三条路径共用），与顶层计数不再漂移；`exec.self` 语义不变（仍由 `advancePhase` 维护），脏数据缺 `checkpoints.exec` 时跳过不新建。
- [stage-131] **done / failed op 空模板告警降噪**：`flow ops list` 的 `warning` 仅在 `fill==='empty' && state∉{done,failed}` 时输出（human + `--json` 一致）；`fill` 仍为真实模板填充度，不伪装已填充。`flow health` 的「空模板」项保持**数据卫生**口径（仍统计 done op，提醒模板从未填充），与 ops list 的「可执行性」口径不同。
- [stage-131] 版本 1.5.16 收口：`package.json` / `dsh/package.json`（version + `requiresCli`）/ `package-lock.json` 根 version 两处 / CHANGELOG / VERSIONS / README 最新版本行 / `dsh/ADAPTER.md` requiresCli / `openfeel-cli-usage` skill 快照同步；`npm run build` 重生成 AUTO-GENERATED 段。

### Changed
- [stage-131] **`plan scheme remove` 的 checkpoint 保护生效**：此前 `hasCheckpointProgress` 的 `exec.attempts` 子句是死代码（该计数恒 0）；REQ-024 打通计数后，「尝试过一次」的 op 默认拒绝注销（`--force` 可越过）。这是有意的行为收紧，已补 remove 用例。
- [stage-131] 文档：`docs/commands.md` 明确 **`req claim` 只改 `owner`/`claimed_at`/`updated_at` 并留审计，不改 `status`**（状态流转用 `req advance`）；`docs/json-contract.md` 更新 `flow ops list[].warning` 语义；README / DSH 提示词补第 4 类 `warn` 为**非阻断告警放行**与 `OPENFEEL_SHELL_ALLOW`（`||` 分隔、整条全等）用法；`plan scheme remove` 补 done / 有 checkpoint 进展需 `--force` 的说明。

## [1.5.15] - 2026-11-08

> 小批次：修复外部项目反馈残留 —— `.openfeel/.info.json` 把 `unknown` 哨兵当真实用户名持久化后，`getUserName` 不再回落 `git config user.name`，导致 `feel_req claim` 仍必须显式传 `--owner`。

### Fixed
- [stage-130] **owner 缺省链（REQ-023）**：`getUserName` 现将空串与哨兵 `unknown`（trim + 大小写不敏感）视为**未解析**，继续回落 `git config user.name`；两源皆无时仍返回 `unknown`（`req claim` 保留「请显式传 --owner」的拒绝语义，不硬编码身份）。
- [stage-130] **`.info.json` 自愈**：`ensureInfoJson` 在文件已存在时除修 `lang` 外，还会在 `user` 为空/`unknown` 且 git 身份可用时写回真实用户名；git 不可用时不改写（不把 `unknown` 当结果落盘）。正常用户值一律不覆盖。**注意**：`ensureInfoJson` 只在 `init` 路径调用；升级后 `claim` 能立刻用 git 回落，但历史文件要等下一次 `init` 才会被改写，升级本身不等同于修文件。
- [stage-130] 已知取舍：真实用户名恰为 `unknown`（大小写不敏感）的用户会被当作未解析，仍需显式 `--owner`（哨兵与真实身份不可区分的既有语义；`.info.json` 带前后空格的旧用户名现会 trim 后使用）。
- [stage-130] 版本 1.5.15 收口：`package.json` / `dsh/package.json`（version + `requiresCli`）/ `package-lock.json` 根 version 两处 / CHANGELOG / VERSIONS / README 最新版本行 / `dsh/ADAPTER.md` requiresCli / `openfeel-cli-usage` skill 快照同步；`npm run build` 重生成 AUTO-GENERATED 段。

### Added
- [stage-130] **回归测试**：`test/core/workspace/identity.test.ts` 新增 `getUserName` 用例（`unknown` / `Unknown` / 空白回落、正常值不被覆盖、无 `.info.json` 走 git、无 git 保留哨兵）与 `ensureInfoJson` 自愈用例（有 git 修复、无 git 不改写）；`test/commands/req.test.ts` 的 `--owner` 缺省链补 `unknown` 哨兵 + git 命中的集成用例。

## [1.5.14] - 2026-11-07

> 反馈修复批次：外部项目（CultivationOpenRealm）两天长会话实录 `openfeel-feedback-2026-11-07` 中 **OF-02 ~ OF-08**。OF-01（DSH 宿主 auto-review fail-open）不在本仓实现范围（本仓库无 auto-review 代码）。

### Added
- [stage-129] **preflight 窗口可配（OF-03）**：`OPENFEEL_PREFLIGHT_MAX_AGE_MS`（毫秒，仅正整数生效，缺省 10 分钟）；CLI 闸门、`flow health` 的「最近 preflight」与 DSH 适配器 `feel_status.preflight` 三处同源（`getPreflightMaxAgeMs` 单点），长构建不再必然触发写命令拒绝。
- [stage-129] **适配器写前自愈（OF-03）**：DSH 适配器写命令前若本地 `.preflight.json` 缺失/过期，先真实执行一次 `flow next --json`（仅一次、失败不阻断），再由 CLI 闸门作唯一权威判定。
- [stage-129] **第 4 类 shell 白名单（OF-05）**：`OPENFEEL_SHELL_ALLOW`（`||` 分隔、折叠空白后**整条全等**；禁止子串），命中 `undecidable` 命令按 `shell-allowlisted` 放行（`strict` 档同样生效）；第 1/2 类 deny 永不接受白名单。
- [stage-129] **归档收尾提交（OF-04）**：`git commit` 新增 `git-commit-idle` 通道——无任何非 done 阶段且（`stages` 空集 或 `pipeline.phase === 'done'`）时，允许单条直连、无 `-C`/`-c`、仓库根=工作区的收尾提交（`docs` / 源码等）；纯 `.openfeel/**` 仍优先走 `git-commit-bookkeeping`。
- [stage-129] **`flow next` 新增两类守卫（OF-06/OF-07）**：`archiving` 提示先 `stage verify`（否则 done 门拒绝）；活跃阶段关联需求 ≥1 且全部终态时提示可收口/归档。

### Changed
- [stage-129] **建议命令通过路径优先（OF-06）**：`flow next.suggestedCommand` 在 `review_pending` / `test_pending` 优先选 `review_passed` / `test_passed`（`legalNextPhases` 数组顺序不变）；DSH 适配器 `planNextStep.toolCall` 跟随 CLI 权威 `suggestedCommand` 的 `--to`。
- [stage-129] **门禁诊断信息放宽（OF-08.1）**：guard 审计与 `lastDecision.command` 截断上限 200 → 500 字符。
- [stage-129] 版本 1.5.14 收口：`package.json` / `dsh/package.json`（version + `requiresCli`）/ `package-lock.json` 根 version 两处 / CHANGELOG / VERSIONS / README 最新版本行 / `dsh/ADAPTER.md` requiresCli / `openfeel-cli-usage` skill 快照与能力行同步；`npm run build` 重生成 AUTO-GENERATED 段。

### Fixed
- [stage-129] **op 短 ID 静默 no-op（OF-02）**：`flow attempt --op op-001` / `flow retry --op op-001` 现按「当前阶段优先 → 全 stages 唯一命中」解析；歧义/未命中列出候选并非 0 退出（不再打印成功却什么都没写）；`flow advance --op` 回显解析后的全名。短 ID 的 draft 守卫改用解析后的阶段/op。
- [stage-129] **归档前可见性（OF-02/OF-04）**：`flow archive` 人类模式在写盘前提示「候选阶段内未完成的 op」与「工作区未提交改动」；`--json` 三键/十键契约零变化。

## [1.5.13] - 2026-11-05

> 小批次：**`git commit` 的允许相位从 `exec_running|archiving` 扩到四相位**（`exec_running|review_passed|test_passed|archiving`），并修掉 `openfeel-cli-usage` skill frontmatter 被裸 `#` 截断、导致 v1.5.10~12 能力串丢失的问题。

### Changed
- [stage-128] **`git commit` 允许相位扩展**：由 `exec_running|archiving` 扩为 **`exec_running|review_passed|test_passed|archiving`**——审查通过 / 测试通过后即可提交，不必先 `advance` 到 `archiving`。**写侧未放宽**：只影响 commit 的相位判定，其余源码写与整树 git 写仍只认 `exec_running`。`review_pending` / `test_pending` / `*_failed` / `plan_*` / `scheme_*` / `done` 仍拒；拒绝文案按 commit 分叉并列出四个允许相位，非 commit 的拒绝文案不变。
- [stage-128] 版本 1.5.13 收口：`package.json` / `dsh/package.json`（version + `requiresCli`）/ `package-lock.json` 根 version 两处 / CHANGELOG / VERSIONS / README 最新版本行 / `dsh/ADAPTER.md` requiresCli / `openfeel-cli-usage` skill 快照与能力行同步；`npm run build` 重生成 AUTO-GENERATED 段。

### Fixed
- [stage-128] **`SKILL.md` frontmatter 被 `#` 截断**：`SKILL.md:3` 的未加引号 YAML 标量里 `出口 #43` 的裸 `#` 被当作注释起点，`description` 解析值停在 2455 字符——**v1.5.10 / v1.5.11 / v1.5.12 三段能力串与触发末句全部丢失**。修复为 `出口 No.43` 后解析长度 2455 → **2766**，缺失能力串全部回到 frontmatter。
- [stage-128] **新增 S6 回归测试**：用生产 `splitFrontmatter` 解析（不另写正则）、以 2766 为长度锚，并断言 `出口 No.43` 存在和注入副本（`update.ts` / `template-loader.ts`）同步；裸 `#` 的阴性断言**只判 frontmatter 段**，避免正文 `## 标题` 假红。

## [1.5.12] - 2026-11-05

> 门禁收尾批次：**修复外部项目报告的 `guard.stale` 重启后永不恢复问题**（此后不再需要删 `.openfeel/dev/guard-state.json`），补上受支持自愈与 dsh 测试隔离，并给 `git commit` 纯书账与 git 外部执行面划出可判定的边界。

### Added
- [stage-127] **受支持自愈**：`maybeSelfHealGuardState`（重启后首次任意 `feel_*` 触发，best-effort，异常绝不阻断）**只对「`pid` 缺失 / `pid` 已死（`ESRCH`）」的陈旧状态自动修**；活着的异 pid（含 `EPERM`）与同 pid 的 `loaded_hash` 失配**不自动修**——前者防多宿主共享工程互写，后者是「适配器已更新但宿主未重启」的信号，须完全重启或走显式入口。显式入口 `feel_verify action=health fix=true`（`dry_run` 零写盘，结果在 `data.health.guardRepair`）；marker 缺失 / 不完整 → `marker-missing` / `marker-incomplete` 且**零写盘**；身份只取 marker + 当前宿主 `process.pid`，不接受工具参数注入；`OPENFEEL_GUARD_SELF_HEAL=off` 关闭自动自愈（显式入口仍可用）。
- [stage-127] **dsh 测试隔离**：新增 `OPENFEEL_GUARD_DIR`（覆盖全局 guard 目录，状态 + 审计一起隔离；沿用 `OPENFEEL_ADAPTER_HOST_PATH`），四套 dsh 测试各自指向 `mkdtempSync` 临时目录，并逐文件校验真实宿主的 marker / `guard-state` 未被覆写。
- [stage-127] **`git commit` 纯书账放行**：七条件同时满足才放行——① 单语句；② 直连 `git`；③ 无重定向与进程替换；④ 无 `-c` / `-C` / `--git-dir` / `--work-tree`；⑤ 无改写仓库的 env；⑥ 无不可判定形态；⑦ 待提交路径全在 `.openfeel/**`。放行理由记为 `git-commit-bookkeeping`。
- [stage-127] **`setup --tools dsh` 多 profile 提示**：显式 `--dsh-profile` 且还存在其他 profile 时，stderr 提示「其余保持原样」；`SetupResult.dsh.profileScope` 记录 `deployed` / `skipped`。

### Changed
- [stage-127] **git 外部执行面白名单**：`-c` / `--config-env` 与 `GIT_*` 环境前缀从黑名单改为**白名单**——配置键只放 `user.name` / `user.email` / `color.*` / `core.quotepath` / `core.autocrlf` / `core.safecrlf` / `i18n.*`，env 只放 `GIT_AUTHOR_*` / `GIT_COMMITTER_*` 六项；其余一律归第 1 类硬拒（hooks / fsmonitor / alias 等外部执行面不再可借道）。
- [stage-127] 版本 1.5.12 收口：`package.json` / `dsh/package.json`（version + `requiresCli`）/ `package-lock.json` 根 version / CHANGELOG / VERSIONS / README 最新版本行 / `dsh/ADAPTER.md` requiresCli / `openfeel-cli-usage` skill 快照与能力行同步；`npm run build` 重生成 AUTO-GENERATED 段。

### Fixed
- [stage-127] **`guard.stale` 重启后永久为 true（外部项目报告）**：工作区 `guard-state.json` 的身份三键（`pid` / `hostStartedAt` / `loaded_hash`）**只来自当前运行时**（`setGuardRuntimeIdentity` 在 `apply()` 写完 marker 后登记）或显式 patch，不再从旧文件继承；`stale` 判定**只认 `pid` + `loaded_hash`**，删除 `host-started-at` 误报（多 profile / 多宿主下时间比较必然误报，`hostStartedAt` 降级为诊断字段）；HMAC 跨进程必然失配，故降级为 `hmacWarn` / `signature:'mismatch'` 可见信号，**不再判 stale**。
- [stage-127] **`feel_status` / `feel_next` 标题误报**：`guard-stale` / `guard-inactive` / `guard-cwd-unresolved` 等门禁原因不再统一显示「无活跃阶段」，只有 `no-active-stage` 一条保留该短句。

## [1.5.11] - 2026-11-04

> 写入门禁加固批次：shell（`bash` / `pwsh`）纳入守卫、受保护路径扩展、doc/asset 豁免收窄、Win32 路径归一化、cwd 六环 fail-closed + `guard-state` 自证、`chore` 收窄为纯人类通道。**与 v1.5.10 同批发布：npm 上线版本为 1.5.11，1.5.10 未单独发布。**

### Added
- [stage-126] **shell 写入门禁（REQ-019 / D-126-02）**：`bash` / `pwsh` 纳入 `DEFAULT_MUTATING_TOOLS`，四类判定——① 受保护路径与 `openfeel` 写命令**硬拒**；② 按目标判定源码写与 git 工作区写（`git checkout` / `restore` / `reset --hard|--merge` / `stash pop|apply` / `clean` / `apply` / `commit`）；③ 构建产物豁免（`dist/**`、`build/**`、`out/**`、`target/**`、`.next/**`、`*.tsbuildinfo`；`npx vitest` / `npm run build` / `cargo build` / `tsc -b` / `git status` 不误杀）；④ 不可判定告警。相对路径按 `workdir ?? guard cwd` 解析；编码 / 间接执行形态（`-EncodedCommand` / `iex` / `bash -c` / `node -e` / `python -c`）归第 1 类硬拒；`OPENFEEL_SHELL_GATE` 默认「1/2 类拒 + 4 类告警」。
- [stage-126] **受保护路径扩展（D-126-05）**：`chore.json`、`dev/.preflight.json`、`dev/sessions.json`、`dev/guard-state.json`、`pipeline.yaml`、`config.yaml`、`metrics.json`、`flow-archive/**`、`checkpoints/**`、`requirements/*.md`、`log/guard-audit.jsonl`、`dsh/cordis.patch.yml` 由 agent 工具写一律拒绝，消息指向对应 CLI；guard 只拦工具调用，适配器 / CLI 的 fs 直写不受影响。
- [stage-126] **门禁可观测（D-126-04）**：注册 guard 时写 `.openfeel/dev/guard-state.json`（`registered` / `enforce` / `shellGate` / `cwd` / `cwdSource` / `degraded` / `hostStartedAt` / `loaded_hash` / `pid` / `resolvedAt` / `lastDecision`），`feel_status` / `feel_next` 暴露 `guard` 段并比对 boot / 进程，不符即 `stale`；`registered=false` / cwd 解析失败 / `stale` → `workflowGate.required=true`；cwd 失败固定落 `os.tmpdir()/openfeel-guard/guard-state.json`（绝不用 `process.cwd()`），审计同落全局 + stderr，禁止静默丢弃。
- [stage-126] **Win32 路径归一化**：判定前归一并归一化尾点、ADS（`file.ts:stream`）与 8.3 短名，路径别名不再绕过受保护路径与代码目录判定。

### Changed
- [stage-126] **doc/asset 豁免收窄（D-126-06）**：先判代码目录（`src/**`、`test/**`、`scripts/**`、`dsh/**`、`bin/**`）再判扩展名——代码目录内 `.md` / `.css` / `assets/*` 不再豁免；豁免面只留 `docs/**`、`.openfeel/**`、根级 `README*` / `CHANGELOG*` / `LICENSE*`、显式 `assets/` / `public/`。
- [stage-126] **cwd 六环 + fail-closed（D-126-01）**：`OPENFEEL_GUARD_CWD` → `agent.session.header.cwd` → `config.cwd` → 按 sessionId 登记表 → `process.cwd()`（仅当含 `.openfeel/` 时采用）→ fail-closed；删除 `registry-last`（跨项目串味会把 fail-closed 偷换成「按别的项目放行」）。
- [stage-126] **`chore` 收窄（D-126-03）**：窗口上限 60 → **30 分钟**（`--ttl-min 1..30`，越界 / 非整数 / ≤0 → exit 1 且零写盘）；源码写入须显式 `--source` 并落 `detail.source_allowed=true`；与 D-126-05 / 02 协同后 `chore` 成为**纯人类通道**。
- [stage-126] 版本 1.5.11 收口：`package.json` / `dsh/package.json`（version + `requiresCli`）/ `package-lock.json` 根 version / CHANGELOG / VERSIONS / README 最新版本行 / `openfeel-cli-usage` skill 快照与计数同步（**43 成功出口 / 44 注册 `--json` 选项**）；`npm run build` 重生成 AUTO-GENERATED 段。

### Fixed
- [stage-126] v1.5.10 复盘暴露的三处绕过面（REQ-019）：`.txt` 探针命中 doc/asset 豁免造成假绿；`bash` / `pwsh` 零判定；agent 手写 `.openfeel/chore.json` / `dev/.preflight.json` 自提权。

## [1.5.10] - 2026-11-04

> 看板批次：新增 `openfeel dashboard [--json] [--out <file>] [--open]`，进程内聚合需求 / 阶段 / 发布门 / 归档 / 阻塞 REV / 健康 / 指标，产出**单文件自包含 HTML**（零外链、零网络、零可执行脚本）。**与 v1.5.11 同批发布：npm 上线版本为 1.5.11，1.5.10 未单独发布。**

### Added
- [stage-125] **`openfeel dashboard`（REQ-018）**：进程内聚合四块数据——需求看板（7 状态）/ 阶段流水线进度（phase + `opsDone`/`opsTotal`）/ 版本发布门与归档历史 / 阻塞 REV 与流程健康指标；默认输出 `<项目根>/.openfeel/tmp/dashboard.html`（`.gitignore` 已忽略）；`--out <file>` 指定路径、`--open` 打开（失败仅 warn、恒 exit 0）。
- [stage-125] **单文件 HTML 十条硬约束**：数据内嵌、零外链、零网络请求、零可执行脚本（CSP `default-src 'none'; script-src 'none'`）、禁 JS 仍可读、`escapeHtml` 全量转义、`</script>` 经 `\u003c` 转义、文本全量 i18n（28 个 `dashboard.html.*` 键）、剔除 `generatedAt` 后产物确定、双击 `file://` 即可打开。
- [stage-125] **`dashboard --json`（成功出口 #43）**：10 键固定序 `schemaVersion,generatedAt,generator,project,requirements,stages,releases,blockingReviews,health,metrics`；`generatedAt` 为成功出口中首个**非确定字段**（测试不断言其值）；`health.items[]` 复用 `{section,status,message}`；**快照命令**（非门禁）：`health.ok=false` 仍 exit 0；`--json` 与 `--out` / `--open` 互斥（`INVALID_ARGUMENT` / exit 1，零写盘）。

### Changed
- [stage-125] **JSON 契约升为 43 成功出口 / 44 注册 `--json` 选项**：`docs/json-contract.md` §5 冻结表新增 #43 并在 §6 第 19 项登记；`docs/commands.md` 新增 `## dashboard` 段并同步计数口径（43 成功出口 / 48 注册选项）；`dsh/ADAPTER.md` 契约行同步 43/44。
- [stage-125] 新增 12 个 i18n 键（4 help + 8 命令，产物语言跟随 `getCliLang`）；`json-output.ts` 的 `VALUE_OPTIONS` 加 `--out`；计数硬断言同步（`knowledge.test.ts` 44/43、`req.test.ts` 19 → 20、`lint-req.test.ts` 插入 `dashboard`）。

## [1.5.9] - 2026-11-01

> 收尾批次：文档/模板快照升到 v1.5.8、eslint 清零、补齐 v1.5.7 版本归档，并修掉版本迭代遗留坑。

### Added
- [stage-124] 文档债清零（REQ-018）：`.openfeel/manual/**` 升到 v1.5.8（9 改 + 新增 `core/preflight.md`）、`openfeel-cli-usage` skill 补 1.5.6 观测项与 1.5.7/1.5.8 能力节、计数 41/42→42/43；agents-md / claude constraint 版本快照升 v1.5.8（`npm run build` 重生成）。
- [stage-124] 补齐 v1.5.7 版本归档（阶段 3 / 审查 3 / 日志 32 / 需求 4）。

### Changed
- [stage-124] 版本 1.5.9 收口：package.json / dsh / config / README / CHANGELOG / VERSIONS 同步。
- [stage-124] 适配器 `sessions.stage` 语义修正：`''` 明确清空（无开启阶段），`undefined` 才保留旧值，避免已完成阶段滞留。

### Fixed
- [stage-124] eslint errors **35 → 0**（REQ-019，20 文件，未使用任何 disable；tsc 与全量测试通过）。
- [stage-124] README 最新版本描述与真实批次能力对齐；`.openfeel/chore.json` 加入 .gitignore 并移除已提交副本。
## [1.5.8] - 2026-11-01

> 需求导向批次（二）：归档官增强、stage 多需求编排、多会话收束 P0、完成必审验、需求随版本归档与发布门。全部需求完成后归档并发布。

### Added
- [stage-122] 归档官增强（REQ-024）：归档时汇总已完成需求、生成 `docs/releases/<version>.md` 草稿、按当前 harness 生成 `SKILL.md`（.dsh/.claude/.opencode）；`archive --skill <slug>`。
- [stage-122] stage 多需求编排（REQ-028）：`stages[*].requirements[]` 权威、旧单值兼容、`req link` 多值/单解绑/全清、聚合与归档单点派生。
- [stage-122] 多会话收束 P0（REQ-029）：`.openfeel/dev/sessions.json` 会话登记；并发会话时自动提交跳过（防 `git add -A` 污染）；`pipeline.current` done 后切非 done；`feel_status/feel_next` 增 `sessions`。
- [stage-122] 完成必审验（REQ-027）：需求 done 门 = 相位 + `review.pass` + `verification.pass`；阶段 `archiving→done` 需 `stage.verification.pass` + 关联需求全 done；新增 `req review` / `req verify` / `stage verify`。
- [stage-122] 需求随版本归档与发布门（REQ-030）：归档文件增 `requirements`（终态随版本搬走）；`meta.last_req_seq` 防 ID 复用；`req next` 数值排序；`req release-check`；`req rollover`（`carried_from`）；归档 `--allow-unfinished` 软门；`req list --include-archived`。

### Changed
- [stage-122] 版本 1.5.8 收口：package.json / dsh / config / README / CHANGELOG / VERSIONS 同步；`npm run build` 重生成模板。
- [stage-122] 适配器 `feel_req` 增 `release-check` / `rollover` / `include_archived`，`feel_archive` 增 `allow_unfinished`。

### Fixed
- [stage-122] `plan stage add` 复用已归档阶段目录（REQ-021，已在 1.5.7 发布）；`feel_status` 默认 compact（REQ-022，1.5.7）；需求完成与阶段关闭解耦（REQ-023，1.5.7）。
# Changelog

本项目的全部重要变更记录在本文档中，格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

> 面向用户的版本能力概览见 [docs/VERSIONS.md](docs/VERSIONS.md)；本文保留逐版本 Added / Changed / Fixed 明细。

## [1.5.7] - 2026-11-01

> 需求导向版本：阶段 = **版本容器**（长期保持 `exec_running`、容纳多个需求），需求是工作单元；需求完成与阶段关闭解耦；归档与发布只在用户确认后执行。

### Added
- [stage-121] **需求完成门解耦**：`req advance --to done` 现允许「零关联需求显式完成」，或「关联阶段已进入 `exec_running` 及之后相位」时完成；任一关联阶段仍在 `plan_*` / `scheme_*` 时仍拒绝。完成门判据（`canCompleteRequirement`）收敛为这一条；`aggregate` 零关联仍返回 `null`（聚合自动收口语义不变）。
- [stage-121] **适配器需求导向引导**：提示段、`workflowGate`、写入门禁文案统一改为「无开启阶段 → 默认按当前小版本开阶段并保持 `exec_running`；不要每完成一个需求就推进/关闭阶段；归档/发布需用户确认，AI 只能建议」。
- [stage-120] **`feel_status` 输出瘦身**：默认返回 compact 快照（去掉 `mode.transitionsByMode` / `recovery.handoff` 全文 / `observability` 副本）；新增 `detail: "full"` 取完整快照，转移表按需用 `feel_flow action=phases|mode` 现取。
- [stage-119] **阶段目录防复用**：`plan stage add` / `flow stage add` 在目标目录已被另一个「完整 stageId」占用、或该阶段已有归档日志时拒绝写入（零写盘），并提示占用目录、归属阶段与建议新编号；整版归档仅提示不阻断。

### Changed
- [stage-121] i18n `req.err.doneGateTmpl` 中英按新语义重写（占位符不变）；`req advance` help、`docs/commands.md` done 门段落同步。
- [stage-119] `plan stage add` 同目录冲突检查前置（已注册 stageId 的 `StageDirConflictError` 信息保持更精确）；`isArchivedVersionOf` 语义不变。
- [stage-120] `dsh/test/verify.js` 的完整快照断言改用 `detail:"full"`；新增 compact / detail 契约用例（`dsh/test/contract.js` 44 通过）。

### Fixed
- [stage-121] 旧行为「需求必须等阶段 done 才能完成」在长生命周期阶段模型下无法推进 → 已由完成门解耦修复（含新增 exec_running 成功 + plan_pending 拒绝的回归用例）。

## [1.5.6] - 2026-10-31

> 批次版本（Patch 批次）：**preflight 写命令全覆盖 + 需求正文命令名校验 + 流程健康观测**。把「先读状态再写状态」从 4 个命令扩到**全部状态写命令**：34 个命令 / 36 个门位统一收敛到单一 helper；dry-run 免门、恢复通道条件豁免、strict 拒绝零写盘。另新增 `openfeel lint req`（JSON 出口 #41），把「需求正文里的命令名是否存在」变成机器可校验事实。**无新增错误码**。

### Added
- [stage-116] **`flow metrics` 人类输出追加「流程健康」块**（`--json` 顶层键集/键序恒 `['schemaVersion','agents']`，**零变更**）：三项**零运行时开销**代理指标——① resumed 比例（窗口内 `advance_stage_phase` 中 `resumed` 为布尔者作分母，`resumed===true` 为分子；`reset_stage_phase` **显式排除**：返工 ≠ 推进恢复）；② `plan_pending → plan_review` 平均停留（逐 `plan_review` 事件配对，返工轮各自成样本）；③ 最近 preflight 年龄（只读 `.openfeel/dev/.preflight.json`，**绝不** `recordPreflight`）。窗口 = `MAX_LOG_ENTRIES`（全保留条目）；`labeled===0` / `samples===0` 输出「无数据 / 无样本」而**非 `0.0%`**（「没测到」≠「测到为零」）；resumed 行**恒**外显「另有 N 条不可判定」，dwell 行恒带 `(n=…)` 或「无样本」（`n=1` 标「样本不足」）。无新增 i18n 键（内联 zh/en），`lint i18n` 计数不变。
- [stage-116] **REV-023：dwell 锚点口径统一（唯一实现）**——`findPhaseEnteredAtMs` 从 `src/commands/flow.ts` 私有函数**下沉**到 `src/core/phase-entered.ts`；两个消费方走同一次回扫：`flow.ts`（T1 duration）用 `findPhaseEnteredAtMs`（只取时间戳的薄封装），`src/core/process-health.ts`（dwell）用同文件的 `findPhaseEntry`（额外返回 `anchor`）。`options.includeAddStage` **默认 false** 保住 T1 duration 与 `.openfeel/metrics.json` 既有契约（M4 语义冻结），仅 dwell 传 true，使 `flow stage add` / `stage create`（只写 `add_stage`、`detail.stageId`）产生的阶段也能配对；`add_stage.phase !== 'plan_pending'` 刻意排除。**理由（防回归）**：上一稿用「相邻 advance 时间差」，实测 `to: plan_pending` 的 advance 为 0 且该锚在合法日志中不可达（`end` 取首个 `plan_review`，而任何 `to: plan_pending` 必在其后），会整段漏采 + 返工轮永不入库；仓内已有权威口径，**不得**另造第二套。附冻结 legacy 参考实现的等价性测试（register / reset / 多周期 / 无基线 fixture）。
- [stage-116] **REV-022：适配器 `observability` 与「不许自测」的读取次序**——`feel_status` / `feel_next` 新增 `observability`：`{schemaVersion:1, stale, preflightAgeMs, preflightOk, statusSync:{due,lastSync,intervalMinutes}|null, summary}`。`preflightAgeMs` / `preflightOk` **只复制**顶层 `preflight` 的同名字段（**禁止重算** 10 分钟阈值；权威仍是顶层 `preflight`，含 `at`/`mode`），`statusSync` 三键原样；**无嵌套 `preflight`**；builder 为纯函数，异常时调用点给完整降级对象（顶层恒为对象）；`summary` 按**四态**输出（无记录 / `at` 不可解析 / 有效 / 已过期——`at` 非空而 `ageMs:null` 属「账本损坏」，**不合并**进「从未读过状态」，REV-024）。关键：`readPreflightInfo` 移到 `await readSnapshot(...)` **之前**——`readSnapshot` 会跑 `flow status --json` / `flow next --json`，二者在 `--json` 早返回前就 `recordPreflight`，读晚了会把本次调用刚写的账本当历史（`age≈0`、`ok=true`、摘要恒「0s 前（有效）」），即**指标在测自己**。读取次数不变（仍 1 次/工具），**零新增 I/O**。
- [stage-116] **测试**：新增 `test/core/phase-entered.test.ts`（冻结 legacy 参考实现的逐条等价性、`add_stage` 锚、`initialPhase` 排除）、`test/core/process-health.test.ts`（三项口径 + 文案逐字 + 阈值边界）、`test/commands/flow-metrics-health.test.ts`（人类输出 / `--json` 键序 / 账本字节不变 + `readPreflight` spy 计数 0 / 假时钟年龄文案）；`dsh/test/verify.js` 96 → **100**（observability 形状、复制不重算、**旧账本读取次序**、纯函数降级）。时间相关用例一律 `vi.useFakeTimers()` + `vi.setSystemTime()`。
- [stage-115] **`openfeel lint req [--json]`（JSON 出口 #41）**：扫描 `.openfeel/requirements/*.md` 的行内反引号命令路径，剥 `openfeel` 前缀后沿**真实 Commander 命令树**逐 token 解析。**A 类**（首 token 是根命令、解析断裂，**且断点父命令未声明位置参数**，如 `stage deps` / `flow review_add` / `flow stats --json`）进 `issues` → `ok:false` + exit 1；**B 类**（advisory，`suspects`）有两种来源：① 首 token 非根且尾 token 已注册（`op create`）；② **参数起点歧义**——父命令声明了位置参数而下一 token 命中命令名（`openfeel archive create` / `openfeel knowledge search lint`）；带位置参数的合法写法直接通过（`openfeel stage set stage-01 --workflow-mode full` / `config set-lang en` / `config get workflow_mode` / `model get openfeel-executor` / `req add lint-check`）。候选识别用**前导 token 串**（`^[a-z][a-z0-9_-]*$`，允许下划线），不做「整 span 跳过」；A 类文案为「无法解析为命令路径（断在 X）」。
- [stage-115] **抑制两档 + 未闭合不静默**：行内 `<!-- lint-req:ignore -->` / 区间 `ignore-start` … `ignore-end`；文件结束仍在区间 → **stderr 一行警告**（`lint.req.unclosedRegionWarn`，不改退出码、不新增 JSON 键），人类输出首行恒显示「抑制 {n} 行」。抑制标记只允许用于「正文按定义要引用错误命令名」的场景。
- [stage-115] **需求正文规范化**：`REQ-015.md` 五处接入清单按差异表改正为真实命令名（`flow review add|resolve|update|remove`、`flow stage set|reset|remove`、`plan scheme create|publish`、`flow archive`、`config set --sync-stages`），**零抑制标记**；`REQ-017.md` 两处 bug 例证/度量记录加行尾标记。差异表原文保留 ⇒ 正文改正 + 差异表留档 = 审计链。
- [stage-114] **统一 preflight 闸**：新增 `src/commands/shared/preflight-gate.ts`（`enforcePreflightOrFail`）。`src/core/preflight.ts` **零改动**（判定源不变）；拒绝出口统一为「JSON：`emitErrorEnvelope`；人类：单行 stderr + `process.exitCode`」+ 调用方 `return`（不即时 `process.exit`）。
- [stage-114] **34 个命令 / 36 个门位接入**：`flow` 16（`stage add|remove|set|reset` / `advance` / `attempt` / `review add|resolve|update|remove` / `archive` / `repair` / `checkpoint restore` / `migrate` / `health --fix` / `wizard`）、`stage` 3 命令 4 门位（`set` / `task`〔`--add` 分支 + 主路径〕/ `create`）、`plan` 6 命令 7 门位、`req` 7 命令 7 门位、`config set --sync-stages`、`view accept`。
- [stage-114] **门前只读预检**：`flow review update` / `view accept`（`getReviewItems` / `listReviews`）、`plan scheme publish|rename|remove|register`（`flow.json` 注册键 / `ops/*.md`）；`flow stage reset` 采用「门后置到 `save()` 之前」。使非法参数（`REV-999` / `op-999` / `no-such-stage` / `--to bogus`）先报参数错误、再报 preflight。
- [stage-114] **测试矩阵**：新增 `test/commands/preflight-gate.test.ts`（helper 10 条）与 `test/cli/preflight-cli.test.ts`（6 条真实进程冒烟）；命令级 A/B 组矩阵、dry-run 免门 10 条、恢复通道豁免 4 条；`vitest.config.ts` 默认 `OPENFEEL_PREFLIGHT=off`（防开发机 / CI 导出 strict 时既有用例集体失败）。

### Changed
- [stage-117] **版本 1.5.6 收口**：package.json / dsh/package.json lockstep（version + requiresCli）、package-lock.json 两处、.openfeel/config.yaml 的 meta.version、src/core/config.ts 双模板与 templates-data（agents-md / claude constraint）的「当前版本」快照同步；npm run build 重生成 template-loader.ts（生成物禁手改）；README 最新版本行升为 v1.5.6。无行为变更。
- [stage-116] **适配器只增不改**：`feel_status` / `feel_next` 尾部追加 `observability`（`schemaVersion` / `stale` / `preflightAgeMs` / `preflightOk` / `statusSync` / `summary`）；既有 `stale` / `preflight` / `statusSync` / `recovery` / `dispatch` / `revision` / `snapshotAt` 全部保留、键序不变。**无 JSON 契约变更**（`flow metrics --json` 键集恒 `schemaVersion,agents`；成功出口 41 / 注册 `--json` 选项 42 不变；`docs/json-contract.md` 与 `docs/commands.md` 契约表零改动）。`dsh/lib/adapters/dashboard.js` 零改动（组装点唯一在 `tools/index.js`，与 `recovery` 同范式）。文档：`docs/commands.md` 新增 `### flow metrics`、`docs/VERSIONS.md` v1.5.6 节、`dsh/ADAPTER.md` / `dsh/README.md` 各一行。
- [stage-116] **已评估、显式降级到 1.5.7**：REQ-016 摘要中的三项动机指标——`preflight` **拒绝次数**、`feel_next` **调用次数**、**主会话直写/自审占比**——均需新增埋点或写盘计数器（拒绝次数要写盘、调用次数要 hook 适配器入口、直写率要对比 shell 审计），**违反本阶段「零运行时开销 / 不新增写盘」边界**，故本阶段**不做**，不是漏做。
- [stage-115] **JSON 契约升为 41 成功出口 / 42 注册 `--json` 选项**：新增出口 #41 `lint req`（七键 `schemaVersion,target,ok,issues,suspects,unknownCount,suspectCount`；`target:'req'` 比其他 lint 出口多 3 键 = A/B 分级，`ok = issues.length === 0` 与 #38/#39 一致）；`docs/json-contract.md` §5/§6/§7 + 新 §16 登记，`docs/commands.md` 口径 44 个注册选项（=42 `--json` + `chore --end`/`--status`）。
- [stage-115] i18n：新增 **8 个**成对键（`help.lint.req` / `help.lint.req.json` / `lint.req.okTmpl` / `lint.req.failTitleTmpl` / `lint.req.issueTmpl` / `lint.req.suspectTmpl` / `lint.req.argAsCommandTmpl` / `lint.req.unclosedRegionWarn`；zh / en 各 1 条，`lint i18n` 1050→1058）。
- [stage-115] **抑制状态机与口径**：嵌套 `ignore-start` 不再覆盖外层起行；区间内同行 start+end 自闭合不再提前关闭外层；`suppressedLines` 口径 = 「标记行（起/止/行内）+ 区间内行」，孤 `ignore-end` 不计。
- [stage-115] `openfeel-cli-usage` skill 快照同步（命令表 `lint i18n|kb|req`、v1.5.6 能力节、契约口径 41/42）；`template-loader.ts` / `update.ts` 经 `npm run build` 重生成（禁手改）。
- [stage-114] `flow archive` / `req split` 的 legacy `--json` 拒绝新增 `error = 'preflight-required'`（顶层键集恒 `['schemaVersion','error','errorKind']`，**不携带 `hint`**；提示只走人类 stderr）。
- [stage-114] 写命令拒绝文案来源从各处裸 `console.error` 收敛到同一 i18n 串（`flow.preflightRequiredTmpl`，零新增键）；`flow advance` 非 JSON 拒绝由「即时 `process.exit(1)`」改为「置码 + `return`」（退出码 1 与 stderr 文案不变）。
- [stage-114] **`--dry-run` 免门 10 处**：`flow stage remove|reset` / `advance` / `repair` / `migrate` / `checkpoint restore` / `health --fix` / `archive` / `plan scheme remove|register`。
- [stage-114] **恢复通道条件豁免 2 处**：`flow repair` / `flow checkpoint restore` 在 `flow.json` 不可读（`isLoaded() === false`）时静默放行，避免 strict 死锁；状态可读时二者**仍受门**，其它命令禁止使用该豁免。
- [stage-114] 文档：`docs/commands.md` 新增「preflight 写命令闸（v1.5.6）」段与逐命令注记；`docs/VERSIONS.md`、`docs/GETTING_STARTED.md`、`openfeel-cli-usage` skill 同步（快照声明升至 v1.5.6）。
- [stage-114] i18n：新增 2 个成对键 `flow.repair.backupDryRunSkip` / `flow.repair.backupCorruptSkip`（zh / en 各 1 条，`lint i18n` 1048→1050）；其余拒绝文案零新增键。

### Fixed
- [stage-114] `view accept` 可把 blocking open REV 置 `closed`，从而绕过 `flow advance --to done` / `flow archive` 的阻塞门（strict 下无门）→ 已接入并补只读预检。
- [stage-114] `flow repair --backup` 在 strict 拒绝时仍会写出 `flow.json.bak`（门原在 `.bak` 之后）→ 门前移到 `--backup` 之前，strict 拒绝零写盘；并补两条备份安全前提：`--dry-run` 下一律跳过备份（预览零写盘）、`flow.json` 不可解析时跳过备份（不用损坏内容覆盖原本可用的 `.bak` —— 该覆盖会破坏 `repair()` 的唯一恢复来源）。
- [stage-114] `config set --sync-stages` 在 strict 拒绝时仍写 `config.yaml`（门原在 `setConfigValue` 之后）→ 门前移，三处（`config.yaml` / `status.md` / `flow.json.stages[*].workflow_mode`）零写盘。
- [stage-114] `stage task --add` 分支在门位之前写盘并返回（主路径门不可达）→ 补 `--add` 分支独立门。
- [stage-114] `--dry-run` 探查后被门拦（8 个零写盘命令却受门）→ 统一免门，保住「试探 → `flow next` → 真执行」路径。

## [1.5.5] - 2026-10-31

> 批次版本（Patch 批次）：**preflight 账本 + 适配器补闸 + 禁止 shell 写状态 + 审查独立性**。解决「阶段流程走了、调度流程没走」：先读状态再写状态成为可校验事实。

### Added
- [stage-113] **CLI preflight 账本**：`src/core/preflight.ts`；`flow next` / `flow status` 写 `.openfeel/dev/.preflight.json`（时间 / stage / phase / revision）；**核心写命令**（`flow advance`、`plan stage add`、`req add`、`req claim`）写前校验（10 分钟窗口；`OPENFEEL_PREFLIGHT=off|warn|strict`，默认 warn 仅 TTY 提示）。
- [stage-113] **适配器补闸**：CLI 执行器默认注入 `OPENFEEL_PREFLIGHT=strict`；`feel_status` / `feel_next` 返回 `preflight`（ok / at / ageMs / mode）；strict 下未 preflight 的写命令拒绝（`INVALID_ARGUMENT`，`detail.reason=preflight-required`）。
- [stage-113] **提示段**：状态写操作只能用 `feel_*`，禁止 shell 跑 `openfeel flow/stage/req` 写命令；fast 单轮审查也应由独立 reviewer，自审 REV 标 `self-review`。

### Changed
- [stage-113] `plan stage add` / `req add` / `req claim` 增加 preflight 检查（默认 warn 非 TTY 静默，不破坏脚本）。
- [stage-113] `dsh/package.json`：version `1.5.5`、`requiresCli: ">=1.5.5"`。

### Fixed
- [stage-113] 1.5.4 实测跳过 `feel_status/feel_next`、用 shell CLI 绕过适配器、自审代替独立审查。

## [1.5.4] - 2026-10-31

> 批次版本（Patch 批次）：**日志阶段摘要 + 快照 revision/stale + 观测指标 + 闸门滥用提示**。无 JSON 契约变更（`flow next` / `flow metrics` 键集不变）。

### Added
- [stage-112] **阶段日志摘要**：`FlowManager.getStageLogSummary(stageId)` 从最近 200 条日志派生 `lastTransition` / `lastError` / `resumeCount` / 条目与字节；`flow log` 人类输出追加当前阶段摘要（`--json` 契约不变）。
- [stage-112] **观测指标**：`flow metrics` 人类输出追加 `flow.log` 条目/字节与活跃阶段数（`--json` 键集不变）。
- [stage-112] **快照 revision/stale（adapter）**：`readSnapshot` 读取 `.openfeel/flow.json` 的 `revision` / mtime，返回 `revision` / `snapshotAt` / `stateUpdatedAt` / `stale`；`feel_status` / `feel_next` 暴露，stale 时 summary 提示以 `flow status` 为准。
- [stage-112] **闸门滥用提示**：`feel_next` 在 `plan_pending` 停留 >10 分钟时提示「有产物就推进，没有就合并/取消」。

### Changed
- [stage-112] `recovery` 增加 `lastError` / `resumeCount`（从日志派生，不新增存储）。
- [stage-112] `dsh/package.json`：version `1.5.4`、`requiresCli: ">=1.5.4"`。

### Fixed
- [stage-112] 跨会话恢复仍需扫描日志；`flow metrics` 无法观察日志体积与空转风险。

## [1.5.3] - 2026-10-31

> 批次版本（Patch 批次）：**派发/返回契约 + 恢复包 + 结构化交接 + 同步去重**。按新发布节奏，1.5.3 统一发布，不再为单项功能单独发版。

### Added
- [stage-111] **派发/返回契约（adapter）**：新增 `dsh/lib/adapters/dispatch.js`；`feel_next` 返回 `dispatch`（goal/context/boundaries/returnFormat/budget），boundaries 明确子 agent **禁读** `dev_last*` / `dev/current.md` / `status.md` / `flow.json`，返回 ≤10 行。
- [stage-111] **恢复包（adapter）**：新增 `dsh/lib/adapters/recovery.js`；`feel_status` 返回 `recovery`（active stage/phase/requirement、lastTransition、handoff ≤600 字、nextAction），新会话一次调用即可恢复，不必先读 `dev_last` 全文。
- [stage-111] **发布节奏（流程策略）**：`docs/VERSIONS.md` 新增「批次发布」规则——小功能合并批次、完成全门禁后统一 push + CI publish；禁止单功能即发版。

### Changed
- [stage-111] **结构化交接**：`openfeel-memory` 交接摘要采用固定键 `done: / next: / block:`；恢复包直接读取该段。
- [stage-111] **同步去重**：`syncDevStatus` 在 AUTO 内容未变时**不重写** `dev_last.md`（仅刷新 `.sync.json`），减少无意义写与审计噪音；返回值新增 `changed`。
- [stage-111] **DSH 提示段**：新增「派发契约」节；恢复指引改为优先 `feel_status.recovery`。
- [stage-111] `dsh/package.json`：version `1.5.3`、`requiresCli: ">=1.5.3"`。

### Fixed
- [stage-111] 派发无统一信封导致主会话被迫保留子任务细节/日志；恢复需扫多个文件。

## [1.5.2] - 2026-10-31

> 补丁版本（Patch）：**流程入口闸 + 调度/持久化调研**——修复「以调研/只读为由跳过阶段」的违规；无活跃阶段时研究/方案产物不可写；`feel_status` / `feel_next` 暴露 `workflowGate`。调研文档见 [docs/research/dispatch-persistence-2026-10-31.md](docs/research/dispatch-persistence-2026-10-31.md)。

### Added
- [stage-110] **DSH 入口闸**：新增 `dsh/lib/adapters/workflow-gate.js`；`feel_status` / `feel_next` 返回 `workflowGate={required,reason,message,actions}`，summary 前置「⚠ 无活跃阶段」提示。
- [stage-110] **研究产物守卫**：`dsh/lib/guard.js` 新增 `isResearchArtifactPath`——无活跃阶段时写 `docs/research/**` 拒绝（chore 也不能绕过），错误信息给出 `feel_req add → claim → feel_stage add`；拒绝事件写 `guard-audit.jsonl`（`event=guard_deny`）。
- [stage-110] **调研文档**：`docs/research/dispatch-persistence-2026-10-31.md`（当前拓扑、量化诊断、P0/P1/P2、1.5.2-1.5.4 顺序；含 Codex GPT-6.1-Sol 外部评审取舍）。

### Changed
- [stage-110] **DSH 提示段**：新增「流程入口」硬规则（先 `feel_status`；不得以调研/只读为由跳过阶段）；`docs/research/**` 无阶段会被拒。
- [stage-110] `dsh/package.json`：version `1.5.2`、`requiresCli: ">=1.5.2"`。

### Fixed
- [stage-110] 流程违规：研究/方案任务跳过 `feel_status` 与阶段创建（本次实测发生）。
- [stage-110] 研究产物此前无阶段也可写（doc 豁免），无摩擦、无审计。

## [1.5.1] - 2026-10-31

> 补丁版本（Patch）：**发布链路热修**——1.5.0 发版脚本把 `package-lock.json` 中所有 `1.4.0` 误替换为 `1.5.0`，导致 `natural-compare@1.5.0`（不存在）使 CI `npm ci` 失败、publish 未执行。仅回改锁文件三处；功能与 1.5.0 完全一致。

### Fixed
- [stage-109] `package-lock.json`：`natural-compare` 依赖范围 `^1.5.0 → ^1.4.0`（两处）+ `node_modules/natural-compare.version 1.5.0 → 1.4.0`；`npm ci` 恢复成功，CI publish 可重新执行。

### Changed
- [stage-109] `dsh/package.json`：version `1.5.1`、`requiresCli: ">=1.5.1"`。

## [1.5.0] - 2026-10-31

> 次版本（Minor）：**工作流瘦身**——只有 Feel 写状态；日志降级为简要记录；子 agent 不再读写 `dev_last`；状态记录改为「开始 / 转折 / 结束」节点 + CLI 每 30 分钟自动同步。不改相位机 / 审查 / 归档语义；无新增 JSON 出口。

### Added
- [stage-108] **`openfeel dev sync` / `dev status`**：CLI 维护 `dev_last.md` 的 `<!-- openfeel:auto:begin/end -->` 简要状态块（活跃阶段 / 需求 / 最近操作 / 同步时间）与 `.openfeel/dev/.sync.json`（`interval_minutes: 30`）；只替换受管块，不触碰手写内容；无 `--json`（零契约变更）。
- [stage-108] **节点 + 30 分钟自动同步**：`flow advance` 成功后，首次 / 超过 30 分钟 / 节点相位（`exec_running` / `review_passed` / `archiving` / `done`）自动调用同步（best-effort，不影响推进）。
- [stage-108] **适配器 `statusSync`**：`feel_next` / `feel_status` 返回 `{due,lastSync,intervalMinutes}`；`due=true` 时只提示「更新交接摘要 + `dev sync`」，不阻塞。
- [stage-108] **日志上限**：`flow.json.log` 仅保留最近 **200** 条（`MAX_LOG_ENTRIES`）。

### Changed
- [stage-108] **Only-Feel 状态归属**：`dev_last*` / `dev/current.md` / `status.md` / `flow.json` 只由 Feel（主会话）写；**子 agent 不读不写**（上下文由派发 prompt / 交接文档提供）——落点：agents-md、Claude constraint、4 份 `feel.md`、DSH 提示段。
- [stage-108] **日志不再强制**：`openfeel-logging` 从「必录事件清单 / 逐阶段实时写入」降级为「默认不写；跨会话/公共事件 ≤3 行」；`openfeel-memory` 从「会话结束必写 + 阶段清单」降级为「默认不加载不写；recover/用户要求时按需」；`openfeel-workspace` 标注 `dev/current.md` 可选。
- [stage-108] **`dsh/package.json`**：version `1.5.0`、`requiresCli: ">=1.5.0"`。

### Fixed
- [stage-108] 日志/写状态消耗过多 token 与时间、经常空转（记录责任分散、逐操作写日志、子 agent 读写状态文件）。
- [stage-108] `dev_last.md` 长期停滞（本仓最后更新 2026-10-15）；改由 CLI 按节点/30 分钟自动刷新简要状态。

## [1.4.0] - 2026-10-30

> 次版本（Minor）：**写入门禁分层 + chore 微变更通道**——依据 `OpenFeelHarness/docs/feedback/openfeel-write-gate-friction-2026-10-30.md`（UI 微调被拦 3 次，改 1 行 CSS 需 7 步编排）。源码门禁、受保护路径、混合目标三条底线不变；不新增 JSON 出口（`chore` 无 `--json`）。

### Added
- [stage-107] **静态展示资源豁免（`dsh/lib/guard.js`）**：新增 `isPresentationalAssetPath()` + `PRESENTATIONAL_EXTENSIONS`——`.css/.scss/.html/.svg/.png/.jpg/.jpeg/.webp`，以及路径含 `assets/` 或 `public/`（支持 `crates/cli/assets/index.html` 嵌套资产目录）。与 doc/note 同层：任意相位可写、不要求活跃阶段；**混合目标从严**（任一源码 → 按源码规则）。
- [stage-107] **guard 审计**：doc/静态资源豁免与 chore 放行时，追加 JSONL 到 `.openfeel/log/guard-audit.jsonl`（`time/event/tool/reason/phase/paths`），best-effort 不阻塞放行。
- [stage-107] **`openfeel chore "<说明>"`（微变更通道）**：无活跃阶段时开启 60 分钟写窗口（源码也可写），`--end` 收口、`--status` 只读状态；不写 `flow.json.stages`，只留 `chore_start` / `chore_end` 日志与 ephemeral `.openfeel/chore.json`。存在活跃阶段时拒绝开启，guard 也不生效（不绕过相位门）。

### Changed
- [stage-107] 注册选项 `41 → 43`（`chore --end` / `chore --status`）；成功出口仍 40（无新增 JSON 出口）。
- [stage-107] `dsh/package.json`：version `1.4.0`、`requiresCli: ">=1.4.0"`。

### Fixed
- [stage-107] 全阶段 done 后修改 `.html` / `.css` / 图片 / `assets/**` 被误判为源码而拒绝（反馈验收 1）。
- [stage-107] 改一行 UI 样式需 7 次编排操作（新增 1 步 chore 通道）。

## [1.3.5] - 2026-10-30

> 补丁版本（Patch）：**统一 shell 工具推荐**——Windows 下优先 `bash`（Git Bash），其次 `pwsh`（PowerShell 7）；macOS/Linux 用 `bash`；默认不用 `cmd.exe`。仅提示/文档层变更，不改任何 CLI 命令、相位机、写入门禁、审查/归档语义。

### Added
- [stage-106] **DSH Feel 系统提示**（`dsh/lib/surface/prompt.js`）：新增「命令执行 / Command Execution」节（zh/en），明确 Windows 优先 Git Bash、其次 PowerShell 7，同一任务保持同一 shell。
- [stage-106] **OpenFeel 全局约束模板**：`agents-md/{zh-CN,en}.md` 与 `claude/constraint/{zh-CN,en}.md` 的「跨 Agent 工具使用约束 / Cross-Agent Tool Usage Constraints」新增第 5 条（同一文案）；`openfeel-tool-usage` skill 的工具名映射表后新增 Windows shell 选择注记。

### Changed
- [stage-106] **`dsh/package.json`**：version `1.3.5`、`requiresCli: ">=1.3.5"`。
- [stage-106] **文档**：`dsh/README.md` / `ADAPTER.md` 记录提示段新增推荐；README / GETTING_STARTED / VERSIONS / cli-usage skill 快照同步。

### Fixed
- [stage-106] 无（本版为提示口径统一，不修复缺陷）。

## [1.3.4] - 2026-10-30

> 补丁版本（Patch）：**修复分发链路断点**——依据 `OpenFeelHarness/docs/feedback/openfeel-1.3.3-retest.md`（1.3.3 复测）。1.3.3 的代码修复已存在，但适配器透传、部署版本标记与「宿主未重启」检测三处断点导致用户无法闭环。CLI 相位机 / REV 语义 / 写入门禁不变。

### Added
- [stage-105] **`setup --check` 三态化（restart-required）**：`update_state.json` 追加可选 `adapters: { dsh: { version, hash, deployed_at } }`；DSH 适配器在宿主启动时把自身 `lib/**` 指纹写入 `~/.openfeel/adapter-host-dsh.json`；`checkGlobalDeployment` 在版本一致时比对部署指纹与宿主加载指纹——不一致或缺失 → `restart-required`（明确提示「完全退出并重启宿主」，不再指引重跑 setup）。`--json.status` 取值扩展，键集/键序不变。
- [stage-105] **适配器指纹（新增 `src/core/adapter-hash.ts` + `dsh/lib/adapters/host-state.js`）**：同算法（`lib/**` 相对路径排序 + CRLF→LF + 逐文件 sha256 后拼接再 sha256）；根仓测试直接比较两侧对真实 `dsh/` 目录的输出，锁定 parity。
- [stage-105] **适配器 `review_add` 透传 `--stage`**：`op` / `stage` 二选一（皆缺 → `FEEL_BAD_USAGE`）；fast 无 op 场景 `feel_flow action=review_add --stage <id>` 可直接建阶段级 REV。

### Changed
- [stage-105] **`setup` 刷新部署版本事实源**：`--tools dsh`（含「已是最新、跳过」分支）部署成功后也刷新 `update_state.openfeel_version` / `last_update`，并写入 `adapters.dsh`；修复「dsh-only setup 后 `--check` 永远 mismatch」的死循环。
- [stage-105] **被动部署提示**：`restart-required` 也会在 TTY 下向 stderr 提示（每进程一次），文案区分「重启宿主」与「重跑 setup」。
- [stage-105] **`dsh/package.json`**：version `1.3.4`、`requiresCli: ">=1.3.4"`。

### Fixed
- [stage-105] `feel_flow review_add --stage` 报「请提供 --op 或 --stage（二选一）」（适配器未透传）。
- [stage-105] `setup --check` 无法区分「适配器文件旧」与「文件已新但宿主未重启」，升级后形成 setup → check → setup 死循环。
- [stage-105] `setup` 在「已是最新 / 跳过」分支不更新 `update_state.json` 版本标记。

## [1.3.3] - 2026-10-30

> 补丁版本（Patch）：**fast 模式结构性修复**——依据 `OpenFeelHarness/docs/feedback/openfeel-feedback-2026-10-30.md` 的 13 项非预期拒绝（P0×4 / P1×5 / P2×4）逐条修复。合法相位枚举仍 15 项，full 转移表不变；CLI JSON 契约只增不改（无新增成功出口 / 注册选项）。

### Added
- [stage-104] **阶段级 REV（P0-2）**：`flow review add` 的 `--op` 改为可选并新增 `--stage <id>`；fast 无 op 阶段挂阶段级审查条目（`op = stageId` + 新增可选字段 `ReviewItem.stage`）。新增单点 `reviewStageOf()`，`listStageBlockingOpenReviews` / `archive <stage>` 摘要统一消费（修复 `lastIndexOf('.')` 误切含点 stageId）。`--auto-fix` 仍要求 `--op`。
- [stage-104] **fast 返工边（P0-3）**：`FAST_TRANSITIONS.review_passed = ['archiving', 'exec_running']`；`flow advance --reason <text>` 将整改原因写入审计键 `rework_reason`（仅 `review_passed → exec_running` 一步）。`findPhasePath` 对 `review_pending → exec_running` 的同深度双路径显式 tie-break（优先经 `review_failed`，修复前行为不变）。
- [stage-104] **写入门禁风险分层（P0-1 / P0-4）**：`dsh/lib/guard.js` 新增 bootstrap 例外（无 `.openfeel/` 且全部为新增文件、`apply_patch` 全部为 `*** Add File:` → 放行并提示补账本；`.openfeel/**` / 已存在文件 / Update / Delete / Move 仍拒绝）与 doc-note 分层（`docs/**` 与 `.md/.mdx/.txt/.rst/.adoc` 不绑相位；混合目标从严）。`parsePatchTargets` 追加 `entries[{path,kind}]`（`paths` 形状不变）。
- [stage-104] **归档 git 告警（P2-1）**：`autoCommitOnDone` 先判 `git rev-parse --is-inside-work-tree`；非 git 仓库显式 `[WARN]`「无版本兜底」，无变更仍仅跳过提示。
- [stage-104] **阶段映射文档（P2-2 / P2-3）**：`docs/commands.md` 新增「阶段 ID 归一化与 plan 目录映射」；`plan stage add` 输出回显 `.openfeel/plan/{series}/{stageDir}/`；`openfeel-cli-usage` skill / README 同步。

### Changed
- [stage-104] **聚焦（P1-1）**：`plan stage add` 注册后原子设置 `pipeline.current.stage`；`flow next` 在 current 为空时从 `stages` 只读派生（插入序首个非 done，不写盘；guards 末位提示）。
- [stage-104] **单一真源（P1-2）**：`advanceStagePhase` 将受管字段（状态 / 当前责任 Agent / 上一责任 Agent / 更新时间）派生写入 `status.md`（一次读一次写、按阶段锁、缺失跳过）；骨架责任 Agent 初值改为 `mapPhaseToAgent(plan_pending)`。DSH `stringifySafe` 改为**祖先栈**判环（DAG 重复引用不再显示 `[循环引用]`）。
- [stage-104] **模板（P1-3）**：`resolveSchema` 增包根 `schemas/` 回退（源码检出与单包安装均可用）；`instructions --change` 可选，缺省 `default`。
- [stage-104] **配置（P1-4）**：新增 `readExplicitConfigDefaults()`；仅当项目 `config.yaml` **显式**声明 `execution_mode=auto` 且 `auto_advance=disabled`（静默无效组合）时，`flow advance` 告警、`flow next` guards 提示；builtin / 模板默认 `manual+enabled` 不告警。
- [stage-104] **档位（P1-5）**：`flow advance` 成功输出回显生效审查档位与来源（显式声明 / 缺省 full）；`--quiet` 时静默。
- [stage-104] **init（P2-4）**：`.openfeel/` 目录惰性化——init 只建 `plan` / `kb` / `dev` / `log`（+ dev `note` / `current_archive`）；`code_review` / `bugs` / `users` / `tmp` / `manual` / `update_conflicts` 首次使用时按需创建（`ensureLazyDir`）。文件集不变。
- [stage-104] **dsh/package.json**：version `1.3.3`、`requiresCli: ">=1.3.3"`。

### Fixed
- [stage-104] 空白工作区首次写入被整体拒绝（bootstrap 例外）。
- [stage-104] 阶段收口 / 非 exec 相位写文档被拒（doc-note 分层）。
- [stage-104] `review_passed` 下无返工路径、只能 `reset` / `--force`（fast 返工边）。
- [stage-104] `plan stage add` 后 `flow next` 误报「无活跃阶段」（原子聚焦 + 只读派生）。
- [stage-104] `flow next` 与 `status.md` 责任 Agent 不一致（派生写）。
- [stage-104] `stages[].deps` 误显示 `[循环引用]`（祖先栈判环）。
- [stage-104] 空白项目 `instructions` 报「找不到 Schema」（包内置回退）。
- [stage-104] 双开关依赖只写在注释、静默无效（显式组合告警）。
- [stage-104] 展示档位 ≠ 生效档位且缺省无回显（advance 回显）。
- [stage-104] 归档时 git 未初始化静默跳过（显式告警）。

## [1.3.2] - 2026-10-24

> 补丁版本（Patch）：**DSH 适配器激活与写入门禁**。新增 `ctx.tools.guard()` 同步拒绝文件修改工具，非 OpenFeel 工作区注入 bootstrap；CLI JSON 契约保持 **13 错误码 / 40 成功出口 / 41 注册选项**。

### Added
- [stage-103] **DSH 写入门禁（`dsh/lib/guard.js`）**：用 `ctx.tools.guard()` 同步拒绝 `edit` / `write` / `apply_patch` / `str_replace_editor`。`.openfeel/**` 流程产物任意阶段可写（`.openfeel/flow.json` / `.openfeel/**/status.md` 除外）；`.openfeel/` 外源码要求存在 `exec_running` 阶段；无活跃阶段时拒绝，general 需求 `in_progress` 例外。
- [stage-103] **非项目 bootstrap**：`activation: auto` 时未初始化工作区注入短提示（只读可进行；写文件按 `enforce` 说明），不再静默；`always` 注入完整纪律，`off` 不注入。
- [stage-103] **配置**：`enforce: always|project|off`（默认 `always`）、`activation: auto|always|off`、`mutatingTools`、`allowGeneral`；`ctx.effect()` 管理 guard disposer，`ctx.tools.guard` 缺失时降级警告。
- [stage-103] **apply_patch 目标解析**：解析全部 `*** Update/Add/Delete File:`、`*** Move to:`、`---/+++` 头；全部内部才放行，混合/无头保守拒绝；忽略 `/dev/null`、去引号、Move 源校验。
- [stage-103] **测试**：`dsh/test/guard.js` 36 条门禁矩阵；`dsh/test/verify.js` 增至 83 条；contract 42 / integration 10 不变。

### Changed
- [stage-103] **默认 `enforce=always`**：无 `.openfeel` 的工作区也会拒绝文件写入，防止绕过 `openfeel init` 创建项目产物；`project` / `off` 可 opt-out。
- [stage-103] **`dsh/package.json`**：version `1.3.2`，`requiresCli: ">=1.3.2"`；仍 `private: true`，不单独发布 `openfeel-dsh`。
- [stage-103] **文档**：`dsh/README.md` / `ADAPTER.md` 增写入门禁与边界；`docs/VERSIONS.md` / `CHANGELOG.md` / README 版本快照同步。

### Fixed
- [stage-103] **新工作区静默绕过**：`dsh/lib/index.js` 原先在 `resolved.initialized === false` 时直接返回空提示；现按 `activation` 注入 bootstrap，并可用 `enforce=always` 在工具层拒绝写入。

## [1.3.1] - 2026-10-17

> 补丁版本（Patch）：修复 `setup --tools dsh` 在 DSH profile lockfile 过期时因 pnpm frozen-lockfile 部署失败。

### Fixed
- [stage-102] **`setup --tools dsh` 的 pnpm frozen-lockfile 失败**：profile 的 `openfeel-dsh` `link:` 目标变化会使 `pnpm-lock.yaml` 的 specifier 过期；内部以 `CI=1` 执行 `pnpm install` 时默认 frozen-lockfile，直接 `ERR_PNPM_OUTDATED_LOCKFILE` 并回滚。现改为 `pnpm install --prefer-offline --no-frozen-lockfile`，允许更新 profile lockfile；保留 180s 超时、非交互、失败回滚 `package.json`、`DSH_PNPM_INSTALL_FAILED` / `INTERNAL_ERROR` 映射。`pnpm-lock.yaml` / `node_modules` 在失败时可能保留部分更新，下一次 `setup` 收敛。
- [stage-102] **测试**：`test/core/dsh-profile.test.ts` 断言第二次 `spawnSync` 的 argv 为 `install --prefer-offline --no-frozen-lockfile`（`cwd` 为 profile 目录）。
- [stage-102] **文档**：`docs/commands.md` setup 节与 `manual/core/dsh-profile.md` 记录原因与 lockfile 更新语义。

## [1.3.0] - 2026-10-17

> 次版本（Minor）：**DSH 适配器单包分发 + `setup --tools dsh` + README 重构**。`openfeel` npm 包内置 `dsh/` 运行文件；`update --tools dsh` 明确拒绝；修复适配器 6 处位置参数空值；JSON 契约保持 **40 成功出口 / 41 注册选项 / 13 错误码**，退出码语义不变。

### Added
- [stage-101] **`openfeel setup --tools dsh [--dsh-profile <name>]`**：把 `<openfeelRoot>/dsh` 以 `link:` 依赖写入 DSH profile 的 `package.json`、追加 `dsh.profile.bundles`、按需执行 `pnpm install`，并提示重启 DSH 宿主。默认部署全部已检测 profile；`--dsh-profile` 可窄化；写前备份、幂等重跑、失败回滚。
- [stage-101] **单包分发**：根 `package.json.files` 纳入 `dsh/lib`、`dsh/cordis.patch.yml`、`dsh/package.json`、`dsh/README.md`、`dsh/ADAPTER.md`、`dsh/docs`；不发布独立 `openfeel-dsh` 包。
- [stage-101] **README 推荐用法**：新增「需求驱动 + 快速迭代（fast）」章节（`req add/claim` → fast 阶段 → `flow next`），三语 README 同步。
- [stage-101] **`docs/VERSIONS.md`**：面向用户的版本能力概览（中文主文件 + English highlights），README 仅保留索引。

### Changed
- [stage-101] **README 瘦身**：v1.1.2~v1.2.4 版本能力章节迁出至 `docs/VERSIONS.md`；三份 README 顶部新增 VERSIONS / CHANGELOG 索引行与 DSH harness 标识。
- [stage-101] **`openfeel update --tools dsh` 拒绝**：DSH 是全局部署，命令层在 auto-init / 写盘前 exit 1 并指引 `setup`；`supportedTools` 增加 `dsh` 条目（`enabled=false`、`projectDeployable=false`）。
- [stage-101] **`dsh/package.json`**：version 与根包 lockstep（1.3.0），`requiresCli: ">=1.3.0"`；仍 `private: true`。
- [stage-101] **DSH 适配器既有修复纳入本版**：工作区解析不回溯、提示段经 `agents.currentInitiator()` 取会话 cwd、7 处文本回显改 `--json`、`ARCHIVE_EXISTS` 语义适配、`config get --all` 调用面。

### Fixed
- [stage-101] **适配器位置参数空值（6 处）**：`pushOption(argv, '', value)` 会把空字符串当作 flag 推入 argv，导致 Commander 多收一个空位置参数（实测 `feel_op create` 报 `too many arguments`）。新增 `pushPositional` 并替换 `feel_op create/register`、`feel_checkpoint list`、`feel_verify config_effective`、`feel_plan scheme_list/roadmap_show`；补真实 CLI 断言与 CI 语法检查。

## [1.2.4] - 2026-10-17

> 补丁版本（Patch）：**DSH ACTION-GUIDE A1~A5 收口**。完成 1 项数据安全修复（A1）+ 7 个新增 `--json` 命令面（A2~A4）+ 1 项既有出口扩展（A5）；JSON 契约升级为 **40 成功出口 / 41 注册选项**；退出码 0/1/2/3 语义与 phase 枚举/转移表不变；**不修改 `dsh/`**。

### Added
- [stage-100] **A2 `plan stage list --json`（#34）**：`{schemaVersion,stages,count}`；`stages[]` 七键 `id,phase,status,deps,workflowMode,opsTotal,opsDone`，数据源为 flow.json 注册阶段（声明序），`workflowMode` 经 `resolveStageWorkflowMode` 单点；空态 `[]/0` + exit 0；人类输出（计划目录清单）逐字不变。
- [stage-100] **A3 `model list|get --json`（#35/#36）**：list `{schemaVersion,scope,agents:[{agent,provider,model,source}]}`；get `{schemaVersion,scope,agent,provider,model,source}`；`provider`/`model` 按生效值首个 `/` 切分（无 `/` → `provider:null`），`source` 取生效层（default > project > global）；非法 scope → `INVALID_ARGUMENT`；人类输出不变。
- [stage-100] **A4 三命令面（#37~#40）**：`flow retry --op <id> --json`（六键 `op,attempts,maxAttempts,exhausted,state`）；`lint i18n|kb --json`（`{target,ok,issues:[{path,message}]}`，`ok:false` 仍为成功文档并保持 exit 1 门禁语义；人类行与结构化 issues 同源）；`roadmap show [version] --json`（`version` + 表头驱动的 `milestones[{title,theme,stage,deliverable}]`，兼容 3/4 列历史格式，无版本 `null/[]`）。
- [stage-100] **A5 `config get --all --json`（#27 扩展）**：项目模式一次取全量 `{schemaVersion,scope:"project",defaults:{execution_mode,auto_advance,merge_mode,workflow_mode}}`（`resolveConfigDefaults` 四键固定序）；不再报 `key-required`；`--all` + `--global` / `--all` + key → `INVALID_ARGUMENT`（`all-global-conflict` / `all-with-key`）。

### Fixed
- [stage-100] **A1 `archive <stage>` 覆盖保护（数据安全）**：目标归档文件已存在且未显式 `--force` → `ARCHIVE_EXISTS` / `kind=refusal` / exit 1，且**零写盘**（存在性检查位于 `mkdirSync` / 归档写入 / `appendLog` / `save()` / KB 同步之前；主判据 = 归档内容 SHA-256 + `flow.json` revision + `log[]` 长度 + KB 条目数）。人类模式与 `--json` 模式行为一致；`--force` 仅绕过归档文件覆盖保护。保护为**归档文件级**（`archive v1.2.0-stage-78` 与 `archive stage-78` 派生不同目标文件、互不触发）。

### Changed
- [stage-100] **错误码表 12 → 13 行**：新增 `ARCHIVE_EXISTS`（refusal/1，追加于 `ARCHIVE_FAILED` 之后）。
- [stage-100] **JSON 契约计数 33/34 → 40/41**：新增 #34~#40；`lint kb` 与 `lint i18n` 为两个独立 Commander 子命令，各计 1 个注册选项；`flow advance --json` 仍为错误模式开关（不计成功出口）。
- [stage-100] 版本全链路 **1.2.3 → 1.2.4**（A 类 6 载体 / 8 文件 / 10 处 + B 类生成物 + C 类文档多载体）。

### Compatibility
- **退出码**：0 成功 / 1 预期拒绝 / 2 并发冲突 / 3 内部错误，语义全部不变。
- **JSON 契约**：既有 33 个成功出口字段键集、键序与类型零改动；新增出口只增不改；单一 `schemaVersion` 首键；人类输出逐字不变。
- **行为**：A1 检查先于任何写盘；未归档阶段回归不变；`config get` 既有 key 路径不变；`lint` 人类输出与退出码不变。
- **边界**：`dsh/` 零 diff；未纳入 lint/build/发布扫描；无新增第三方依赖；phase 枚举 15 项 / 转移表不变；存量 `flow.json` 零迁移零注入。

## [1.2.3] - 2026-10-17

> 补丁版本（Patch）：**v1.2.2 转出项收口**。不新增功能 / 字段 / 配置键 / 第三方依赖；33 成功出口 / 34 注册选项契约不变。

### Fixed
- [stage-99] **并发 JSON 退出机制统一（REV-95-009）**：`handleConcurrentConflict` 的 JSON 分支由 `process.exit(2)` 改为「输出 `FLOW_CONCURRENT_CONFLICT` envelope → 置 `process.exitCode=2` → return」，与 `failCli` 同机制（规避 Windows 管道 stdout 截断）；非 JSON 分支 `console.error + process.exit(2)` 逐字不变；`handleAddStageError` 返回类型 `never → void` 并显式 return；10 个调用点（直接 8 + `handleAddStageError` 调用方 2）逐点核对无 fallthrough。
- [stage-99] **`flow advance --help --review-tier` 文案订正（REV-98-003 第 6 项）**：源码 help 与 i18n zh/en 由「缺省=按模式派生」订正为「缺省=full（零裁剪）」；按模式派生的是 `flow phases --json.reviewTier` 展示值；`flow advance` 缺省行为零改动。
- [stage-99] **`req` 内联过滤单点化（REV-97-006）**：`req show` 与 `req set --workflow-mode` 的 `requirement_id` 内联过滤改为复用 `listLinkedStages`（命令层输出面 + 聚合投影唯一实现）；`req split` 与 core 引擎层 `allLinkedStagesDone` / `hasLinked` 保留；纯等价重构、行为零变化。

### Changed
- [stage-99] **锁等待超时 E2E 测试钩子（REV-98-006①，test-only）**：`withFileLock` 增 `OPENFEEL_TEST_MODE=1` 门控的 `OPENFEEL_TEST_LOCK_TIMEOUT_MS` / `OPENFEEL_TEST_LOCK_STALE_MS` 注入面（函数体内读取、显式 options 优先、非法值回落）；生产默认 `timeoutMs=5000` / `staleMs=3000` 与算法零改动；非公开 CLI 契约。新增 `test/cli/lock-timeout.test.ts` 稳定断言锁超时归 `INTERNAL_ERROR/internal/3`。
- [stage-99] 版本全链路 **1.2.2 → 1.2.3**（A 类 6 载体 / 8 文件 / 10 处 + B 类双生成物 + C 类文档多载体）。

### Compatibility
- **退出码**：0 成功 / 1 预期拒绝 / 2 并发冲突 / 3 内部错误，语义全部不变；并发 JSON envelope 内容与 exit 2 不变。
- **JSON 契约**：33 个成功出口 / 34 个注册选项键集与键序不变；非 JSON 并发 stderr 文案逐字不变。
- **行为**：`req show` / `req set` / `req split`、`flow advance` 缺省档位输出不变；存量 `flow.json` 零迁移零注入。

## [1.2.2] - 2026-10-17

> 契约型功能主题版（Z 级）：**CLI 机器可读契约与调度决策下沉**（DSH 适配器需求 11 项 P0×3 / P1×4 / P2×4 一次交付）。
> 口径：**33 个成功 JSON 出口**（19 既有 + 14 本版新增）+ **34 个注册 `--json` 选项**（含 `flow advance --json` 错误模式开关）；`--version --json` 单列，不计入 33/34。权威说明见 `docs/json-contract.md`。

### Added
- [stage-96] **`flow next [--json]`（P0-1 调度决策权威）**：CLI 单点输出「当前阶段 + 相位 → 负责 Agent → 合法下一相位 → 建议命令 → 守卫 → 阻塞 REV」共 **12 键**；`responsibleAgent` 与 `mapPhaseToAgent`、`legalNextPhases` 与 `getAvailablePhases`、`blockingReviews` 与 `assertNoBlockingOpenRev` **同源**（无第二份映射）；只读零写盘。
- [stage-95] **全局 `--project <path>`（P1-2）**：根命令注册，`runCli` 唯一注入点预扫描并 `process.chdir`（语义等价「以该路径为 cwd」）；语言解析按目标项目、`--log-file` 保留原始 cwd；`knowledge dedup` 保留本地声明并以 `optsWithGlobals()` 单点解析（C2 扩展路径）。
- [stage-97] **13 个读命令面 `--json`（P0-2）**：`stage status`（单阶段 / 无参）、`flow recover`、`flow checkpoint list`、`flow log`、`project overview`、`knowledge search|list|index|dedup`、`config get|effective`、`view list`、`plan scheme list`，共新增 **#20~#33** 中 13 个成功出口。
- [stage-95] **`--version --json`（P2-3）**：`{schemaVersion, version, node}` 三键；`-v --json` 同形；`--version` 人类输出逐字不变。
- [stage-97] **`archive <stage> --json`（P2-4）**：`{schemaVersion, stage, archivePath, opsCount, reviewsCount, knowledgeExtracts}`；失败路径 `ARCHIVE_FAILED`/refusal/1、异常 `INTERNAL_ERROR`/internal/3。
- [stage-97] **`flow archive --dry-run --json` 判据明细（P1-4）**：暴露 `eligible` / `unfinishedStages` / `blockingReviews`；判据复用既有单点，`--dry-run` 零写盘。
- [stage-96] **`flow status --json.stages[]` 5 个调度属性（P1-1）**：`workflowMode` / `requirementId` / `reviewTier` / `effectiveReviewTier` / `opsSummary`（`opsSummary.total = Σ byState`）。
- [stage-96] **`flow phases --json` 档位消歧字段（P2-2）**：保留既有 `reviewTier`（展示值），追加 `displayReviewTier`（同值显式名）与 `effectiveReviewTier`（`flow advance` 缺省生效档位 = `full`）；`flow status --json.stages[]` 与 `flow next --json` 同口径给出两者。
- [stage-97] **`req list --json` 关联阶段 / 进度（P1-3）**：末位追加 `linkedStages`（阶段 ID 数组）与 `progress`（`{done,total}` 对象）；零关联需求为 `[]` + `{done:0,total:0}`。
- [stage-95~97] **机器可读错误封装（P0-3）**：新增统一错误层（`src/core/errors.ts` + `src/commands/shared/errors.ts` + JSON 模式单点）；文本型失败改为 `{error:{code,kind,message,detail}}`，`kind ∈ {refusal,internal}`；**退出码 0 成功 / 1 预期拒绝或用法错误 / 2 并发写冲突（语义零改动）/ 3 内部错误（新增）**；legacy 载荷（`flow archive*` / `req *` 的 `error` 字符串）保留类型与键序、仅末尾追加 `errorKind`；`docs/json-contract.md` 载 **12 行 code→kind→exitCode 映射表**。

### Changed
- [stage-95] **JSON 输出契约冻结（P2-1）**：`--json` 模式 stdout 恰好 **一个** JSON 文档；`schemaVersion` 恒为首键；可选字段一律 `null`、数组 `[]`、映射 `{}`；冻结键序稳定。`docs/json-contract.md` 为**单一权威**（33 成功出口全表 + 注册选项 34 + legacy 双形态 + 迁移边界）。
- [stage-95] **`instructions --json` 追加 `schemaVersion` 首键**（既有键与键序顺延保留）。
- [stage-95] **`flow archive show --json` 首键重定位**（`schemaVersion` 前置，其余键序不变）。
- [stage-92/96] **`flow advance --review-tier` 生效缺省 = `full`**：`flow phases --json.reviewTier` 为**展示值**（按工作流模式派生），**生效值**见 `effectiveReviewTier`；`docs/commands.md` / `.openfeel/manual/cli/commands.md` 登记该口径勘误；**源码 help 字符串订正转 v1.2.3 首个规划阶段**（收口期冻结零代码改动）。

### Fixed
- 无（本版为契约增量，不修改既有行为语义）。

### Security
- 无。

### Compatibility / Migration
- **既有 19 个成功出口字段零破坏**：只增不改、键序保留；人类输出逐字不变。
- **退出码**：0/1/2 语义不变，**3 仅新增**（internal）；并发冲突仍为 2 且 `kind=refusal`。
- **legacy `error` 恒 `string`**、键序不变、仅末尾追加 `errorKind`。
- **phase 枚举 15 项 / `advanceAccepted` / full-fast 转移行为不变**；存量 `flow.json` **零迁移、零注入**。
- **`--project`**：不改变既有命令语义；未传时行为与 1.2.1 完全一致。
- **REQ-001 L80 勘误留痕**：需求原文括注「2 = 内部错误或用法错误」与实现不符，权威口径为 **2 = 并发写冲突、3 = 内部错误、1 = 预期拒绝 / 用法错误**；该括注登记为**需求文本勘误**，**不修改 REQ-001 机读数据**（同口径见 `docs/json-contract.md` 与 stage-95 计划）。

### Documentation
- [stage-98] 文档多载体同步：README×3 / `docs/GETTING_STARTED.md` / `docs/commands.md` / `docs/json-contract.md`（定稿）/ `.openfeel/manual/{index,cli/commands,core/flow-manager,core/json-contract,core/req}.md` / `openfeel-cli-usage` skill 快照。
- [stage-98] 版本全链路 **1.2.1 → 1.2.2**（`package.json` / `package-lock.json` / `.openfeel/config.yaml` / 配置模板 / 部署模板 / 双生成物）。
- [stage-98] 本仓收口基线：**74 测试文件 / 1894 用例**、`lint i18n` **983**、**33 成功出口 / 34 注册选项**、**21 阶段**。

## [1.2.1] - 2026-10-15

### Added
- [stage-86~93 + 94] **三模式架构（`full` / `fast` / `general`）**：`workflow_mode` 值域 2 值 → **3 值**（默认仍 `fast`）；`general`（无流水线）**仅需求级合法**（阶段级 / 部署级写入面显式拒绝 + wizard 不提供选项）；模式解析链插入**需求级层**（`status.md > 需求级 > config.yaml > profile.yaml〔不承载〕> builtin`，`ConfigSource` 第 5 值 `'requirement'`）；**升级不降级**（`general → fast / full` 显式可用，反向无隐式动作）
- [stage-87] **需求接取与拆分（`req split`）**：**拆分即发布**（子需求一次入 `scheduled`）+ 顺序 ID 单源派生 + 父终态门 + 恰 1 条 `requirement_split` 审计 + 父零副作用；`parent_id?` **仅溯源**（不入聚合 / 不入 done 门 / 不参与 `PATCH_WHITELIST`）；**并行接取**（`req claim` 互不阻塞）；**需求与版本解绑**（`target_version` 为纯展示 / 过滤 / 排序维度，非门）；`req` 命令组 **10 → 11 子命令**（`split` = 首个 repeatable option + 首个带 `--json` 的写命令）
- [stage-88] **通用工作者直接调度（双口径）**：opencode 侧 = 嵌套 `task` 工具；Claude Code 侧 = Handoff 直发；统一语义「调度请求直发，不经多级转介」+ 能力探测 go/no-go；**并行编排契约**（独立子任务并行〔无依赖链 ∧ 无文件冲突域〕+ 合并顺序 + 留痕纪律）
- [stage-89] **新 agent `openfeel-explorer`（只读）**：承接「调研 / 探索」路由；工具集下限恰 4 项（Read / Glob / Grep / Bash），无写、无派发；Agent 数 **9 → 10**；权限模型「**10 agent**」白名单键集
- [stage-86] **可观测性**：`metrics.json` 经 `recordRun` 接线（`MetricsStore` + `PHASE_AGENT_MAP` 归属单点）；CLI 运行日志行**向后兼容扩展**（`[project=…] [session=…]` + `duration_ms`，前缀不变）；op 级时间戳（`attempted_at?` / `completed_at?`）；跨会话恢复标注 `resumed`；会话标识三级链（env → project 续接文件 → proc 兜底）
- [stage-92] **审查档位（`full` / `lean` / `skip`）**：与工作流模式**正交的第二轴**——模式定基表，档位裁审查关（`full` 零裁剪 / `lean` 裁 `scheme_review` / `skip` 裁 `plan_review` + `scheme_review`；**恒保留**代码审查关 / 测试关 / 归档关）；单源常量 `REVIEW_TIERS` + `TIER_PRUNED_PHASES`；`flow advance --review-tier <tier>`（缺省按模式派生）+ `flow phases --json` 末位追加 `reviewTier`（既有 6 键逐字保留，**7 键**）；归档轻量化
- [stage-91] **提示词瘦身收编点**：40 份 agent 模板重写为「**skill 索引壳 + 最小约束**」+ skill 下沉（skills **18 → 22**：delegation / logging / memory / context-hygiene 新建 + workspace / get-stage-status / tool-usage / wizard / recover 增补）；骨架模板 4 组单一归属 `openfeel-workspace`
- [stage-94] **模型默认值统一 + 部署非破坏性（用户主权键 `model`）**：opencode 侧显式默认收敛为 `deepseek/deepseek-flash`；部署（`setup` / `update`）对用户既有 `model` 键**无则创建、有则不覆盖**（不与用户既有值双写漂移）
- 版本全链路收口 1.2.0 → 1.2.1；i18n 基线 **939 → 945**（stage-91~93 汇总：+1 键 `req.err.doneGateTmpl` 与既有修订键；逐键列名见阶段报告）

### Fixed
- [stage-93] **`req/BUG-002`：`general` 需求完成路径（死锁）**——`general` 恒零关联阶段（载体制双向门）而 done 门要求全部关联阶段 done，两者交叉使 `general` 需求**永远无法 `done`**。修复：新增导出谓词 `canCompleteRequirement`（**载体制对偶完成路径**，判据 = 需求自身 `workflow_mode` **字段直判**，与载体制门**同源**；禁解析级联）+ `applyStatusChange` done 门**单点消费**；`general` 且有链接（数据损坏态）**从严回落**路 1；非 `general` 判定单源 `allLinkedStagesDone` **不变**；done 门拒绝**文案专用化**（`req.err.doneGateTmpl`，错误码恒 `invalid_status`）
- [stage-93] **`cli/BUG-011`：档位裁剪致当前相位无跳转目标**——阶段**恰停于被裁剪相位**（如 `plan_review` + `skip`）时该档位无可达目标（仅 `--force` 可绕行）。修复：裁剪**只作用于入边 / 目标侧**——被裁剪相位**保留出边**（可正常向该档位下游推进，零 `--force`）；「**进入**被裁剪关」仍不可达；`full` 档零裁剪逐字不变
- [stage-93] **`templates/BUG-007`：en 归档官指针悬空**——`§Archive Mechanical Checklist` 指向的节标题仅中文（目标节 `openfeel-logging` §7）。修复：改中文节名 `§归档机械核对清单`（源 ×2 + 生成物同批重生成），并补「**具名 § 指针字面命中**」断言（正控 ≥ 4 + 负控）防再犯
- [stage-93] `REV-92-006` 处置：`flow.advance.depthExceededTmpl` **追加**「目标可能不可达」提示（BFS / exit code / 零写盘**逐字不变**）

### Changed
- **无默认行为变更**（除上述**有意变更且登记**项）；既有命令接受集 / 输出契约逐字保留。
- **有意变更清单（已登记；禁静默）**：① `general` 需求 done 门放行（`req/BUG-002` 修复本体）② 档位表结构差异（被裁剪相位源键保留，`lean` / `skip` 键集 15/14 → **16/16**；`fast`+`skip` 8 → 9）③ `flow advance` 失败提示行的可达目标在「阶段处于被裁剪相位」场景由「(无)」转**非空**（修复本体语义的一部分）④ en 归档官指针文本 ⑤ depth-exceeded 文案 ⑥ 文档面（快照 / 计数家族订正，内容级）⑦ i18n 944 → 945。
- **兼容说明（向后兼容）**：旧 `flow.json`（不含 `requirements` / `archived_versions` / 模式字段）在全部命令下**零报错零注入**；升级**无需迁移**；`--json` 既有键**逐字保留**（`flow phases` 6 → 7 键为**末位追加**，既有键顺序不变）。
- **验收口径（修复后的新增可达路径，旧行为 = 拒绝）**：`req advance --to done`（零关联 `general` 需求）与 `flow advance --to <下游> --review-tier skip`（自被裁剪相位）**均为修复后的新增可达路径**。

### Documentation
- `README.md`（横幅 **v1.2.1** + 新「v1.2.1 新增能力」节）/ `README.zh-CN.md` / `README.en.md`（同构新节 + 部署资产 **10 agents / 22 skills** + 测试基线 **1719 用例 / 71 文件**）
- `docs/GETTING_STARTED.md`（快照 v1.2.1 + 「v1.2.1 能力速览」+ 升级指引）/ `docs/commands.md`（快照 v1.2.1 + `flow advance --review-tier` + `req` 节补 `split` / `--workflow-mode` / `general_mode_conflict`）
- manual 9 文件（已知缺口 → 修复记录〔追加式〕/ 档位边界 → 修复记录 / 变更历史追加 v1.2.1-stage-93 行 / 陈旧计数家族订正）
- `openfeel-cli-usage` skill 快照 **v1.2.1**（新节「v1.2.1 新增能力（stage-86~93 + 94）」）；`openfeel-req` skill done 语义精确化

## [1.2.0] - 2026-10-13

### Added
- [stage-78~80] **flow.json 版本分片归档（`flow archive`）**：子命令组三入口——`flow archive <version>`（执行归档；**判据门** = 该版本全部阶段 done 且无 blocking open REV，**不设 `--force`**；两步事务顺序）、`flow archive list`、`flow archive show <version> [--json]`；归档落点 `.openfeel/flow-archive/{version}.json`；字段 `meta.archived_versions`（轻量索引）；跨版本 deps 判定适配（已归档版本视为已满足）+ `flow health` 归档一致性（a/b/c，warn-only）
- [stage-81~83] **需求流转（`openfeel req`）**：需求层命令组 10 子命令（`add` / `list` / `show` / `claim` / `release` / `set` / `link` / `advance` / `board` / `next`）+ 需求 7 状态；字段 `requirements` / `requirement_id`；聚合投影与对称回写（全部关联阶段 done 时需求自动收口，`reset` 对称回退）
- [stage-84~85] Agent/skill 契约（`feel.md`×4 需求/归档纪律 + planner 需求感知）+ 新 skill `openfeel-req`（总量 17 → **18**）+ 文档多载体收口（README×3 / GETTING_STARTED / commands / manual `cli/req.md` 新建）
- 版本全链路收口 1.1.7 → 1.2.0

### Changed
- **无默认行为变更**：既有命令的接受集/输出契约逐字不变；阶段枚举视图随活跃集收缩（归档后活跃阶段减少）属**设计预期**（已在文档明示），**非回归**。

### Compatibility（向后兼容）
- 旧 `flow.json`（不含 `requirements` / `archived_versions`）在全部命令下**零报错**（缺失字段按回落语义处理，读侧不注入）；升级**无需迁移**。

### Documentation
- `README.md`（版本横幅 v1.2.0）/ `README.zh-CN.md` / `README.en.md`（v1.2.0 能力节 + 测试基线 **1557**）/ `docs/GETTING_STARTED.md` / `docs/commands.md`（快照 v1.2.0 + `flow archive` 三子命令节 + `## req` 节）
- manual：**新建 `cli/req.md`**；`core/{req,flow-archive,setup,update,template-loader,init,build}.md` / `cli/{commands,setup}.md` / `index.md` 同步
- `openfeel-cli-usage` skill 快照 v1.2.0（`req` / `flow archive` 节 + 节序降序）

## [1.1.7] - 2026-10-11

### Added
- [stage-74] 快速迭代模式（fast workflow mode）：新增 `workflow_mode` 配置键（`full|fast`，默认 **fast**，`status.md > config.yaml > profile.yaml〔不承载〕> builtin` 四层级联）+ full/fast 双转移表（`FAST_TRANSITIONS` 内置快线表，可选 `pipeline.yaml fast_transitions` 覆盖）+ `getValidTargets(fromPhase, mode)` 唯一取表点（展示/校验/推进/BFS 同源）
- [stage-75] 模式命令面与交互：`plan stage add --workflow-mode`、`stage set --workflow-mode`（缺失字段**插入**语义）、`flow mode [--stage] [--json]`（只读，四源 `source`）、`flow phases [--mode] [--stage]`（模式分节；`--json` 追加 `workflowMode` 键，既有五键语义逐字不变）、`config set --sync-stages --stage <ids...>`（作用域限定）、wizard 首次模式选型与项目级记忆、`plan scheme create --from-tasks`（op 骨架机械铺，零 Agent 调用）
- 版本全链路收口 1.1.6 → 1.1.7
- i18n 基线 **774 → 796**（v1.1.7 汇总：stage-74 +1 / stage-75 +21；stage-76 不变）[REV-77-015 订正]

### Changed
- **默认行为变更（部署级，请阅读 Migration 小节）**：`auto_advance` 默认值由 `disabled` 翻转为 **`enabled`**（`DEFAULT_CONFIG` 与 schema 逐键默认同键值，单一权威）；新增 `workflow_mode` 默认 **`fast`**（`DEFAULT_PROFILE` 有意保持 `disabled`——用户偏好层与部署级默认二分）
- [stage-76] fast 快线链**必经计划审查**：`FAST_TRANSITIONS` 修订为 **9 条目**（8 流转键 + `done`；`plan_pending → plan_review` 必经、`plan_review` 双出口；`review_failed` 回环保留）；跳过 6 项（`scheme_*` / `test_*`），保留 9 节点
- [stage-76] 模板与 skill 模式感知（37 份：`feel.md`×4 / subagent×24 / 全局约束层×4 / skills×5）+ build 重生成双生成物（`template-loader.ts` + `update.ts`）；i18n 基线 **796 不变**（本阶段无 i18n 键增删）[REV-77-015 订正]
- Agent 配色整体调冷（部署侧视觉）：Claude 侧 `openfeel-planner` → `blue` / `openfeel-executor` → `green` / `openfeel-reviewer` → `pink` / `openfeel-feel-tester` → `cyan`（模板 ×8，zh-CN/en 各 4）；opencode 侧 `openfeel-executor` → `#4CAF50` / `openfeel-reviewer` → `#EC4899` / `openfeel-feel-tester` → `#22D3EE`（模板 ×6，zh-CN/en 各 3）；`npm run build` 传播双生成段（`template-loader.ts`）

### Fixed
- [BUG-006] `openfeel-model-check` skill 的 `### opencode 适配器` 小节 2 条平台专有原句**逐字迁入**（对齐「原文搬家」口径，`v1.1.6-stage-70` 遗留）：`读取 opencode.jsonc…` 与 `扫描 .opencode/agents/…` 恢复为基线原文，正文中性化叙述保留不变；`npm run build` 传播生成段（`update.ts` / `template-loader.ts`）

### Migration（存量项目升级迁移）
- **未设置 `defaults.workflow_mode` 的存量项目**：升级后**新建阶段的骨架初值回落内置默认 `fast`**；既有阶段 `status.md` 若无「工作流模式」字段，其模式解析同样按级联回落 `fast`（无感行为变更）
- 希望保持完整流程（full）的存量项目，建议执行：`openfeel config set defaults.workflow_mode full`（项目级默认；新建与无字段阶段一并回落 full）
- `auto_advance` 默认翻转仅影响**新建阶段初值与未显式设置处的回退值**；既有 `status.md` / `config.yaml` 中的显式值不变。如需关闭：`openfeel config set auto_advance disabled`

### Documentation
- README×3 / GETTING_STARTED / commands：快速迭代模式小节、`--workflow-mode` / `flow mode` / `flow phases --mode` / `create --from-tasks`、`flow phases --json` 六键口径、测试基线 **1306**、快照 v1.1.7
- manual（`core/config.md` / `core/flow-manager.md` / `cli/commands.md` / `index.md`）与 `openfeel-cli-usage` skill 快照 v1.1.7

## [1.1.6] - 2026-10-11

### Added
- Claude Code 适配器（多 harness 并存）：`openfeel setup/update --tools <list>` 显式启用（默认仅 opencode，`~/.claude` 零触）；部署 `~/.claude/CLAUDE.md` + 9 agents（含 `feel`）+ 17 skills
- [stage-73] `~/.claude/settings.json` 注入（严格 JSON 读-深合并-写回）：`agent:"feel"` + `permissions.defaultMode:"auto"`；用户既有键逐字保留；备份/幂等/卸载语义
- [stage-71] 5 个 Claude 全局路径函数（尊重 `CLAUDE_CONFIG_DIR`）+ D-CFG 备份 HOME 外 `global-external/<sha8>/…` fallback
- [stage-68] 17 skills 权威源迁中立共享源 `templates-data/skills/`（opencode/Claude 两 harness 共用）
- 版本全链路收口 1.1.5 → 1.1.6

### Changed
- [stage-70] 共享 skills 中立化（能力名叙述 + `### opencode 适配器` / `### Claude Code 适配器` 双平台分节）
- [stage-71] 重启提醒按 harness 组合参数化；i18n 基线 761 → 774

### Documentation
- README×3 / GETTING_STARTED / commands / manual / `openfeel-cli-usage` skill 六载体补 Claude Code 适配器（`--tools`、`~/.claude/` 资产、settings 注入、升级/重启）
- CI 环境守卫快照路径新增 `$HOME/.claude`（5 路径，判定语义不变）

## [1.1.5] - 2026-10-03

### Added
- 升级后全局部署一致性检测：任意命令与 REPL 在 TTY 下检测到全局部署漂移或缺失时向 stderr 提示（每进程一次；`--json`/`--quiet`/CI/部署类命令静默）
- `openfeel setup --check [--json]`：只读诊断全局部署版本与 CLI 版本一致性（一致退出 0，否则退出 1）
- 版本全链路收口 1.1.4 → 1.1.5

### Documentation
- README（zh/en）、GETTING_STARTED、commands、manual/core/setup、`openfeel-cli-usage` skill 五载体统一「升级流程：`npm i -g` → `openfeel setup` → 重启 harness」

## [1.1.4] - 2026-10-03

### Added
- [stage-65] `openfeel flow checkpoint restore <file> --stage <id>`：按阶段选择性恢复（仅回退目标阶段子树，其它阶段与 pipeline 其余字段不动）
- [stage-65] `openfeel flow checkpoint restore <file> --dry-run`：恢复差异预览（列出 `阶段: fromPhase → toPhase`），**零写盘**
- [stage-65] `openfeel flow stage reset <stageId> --to <phase> [--dry-run]`：精准阶段复位（允许回退；受合法 phase 值域与 `to=done` 阻塞 REV 检查约束；status 按 phase 投影同步）
- [stage-64] `openfeel plan scheme create` 序号改为「注册 ∪ 文件」最小未用（空位回填）；新增 `openfeel plan scheme register <stage> [opId] [--dry-run]` 补注册；`create` 对未注册文件告警
- [stage-63] `openfeel plan stage add --exec-mode/--auto-advance` 显式初值；`openfeel config set/get` 支持 `defaults.X ≡ X`；新增 `openfeel config set --sync-stages`
- [stage-62] `openfeel flow status` 语义收敛：`status` 为 `phase` 的粗粒度投影（消除 `test_enabled=false` 触发 `phase` 锁 `done` 的确定性缺陷）

### Changed
- [stage-62] `test_enabled` 移除（15 相位模型下 phase 图不再依赖）；`flow advance` 的 auto-repair 仅 `phase→status` 单向

### Fixed
- [stage-65] checkpoint 恢复新增选择性/预览；新增 `flow stage reset` 作为 `flow advance` 的对称复位能力，将全量 restore 降为最后手段
- [stage-62] 修复第四轮反馈问题 4/5/7（`phase` 单向锁 `done`，6/6 复发）
- [stage-63] 修复问题 1/6（新阶段初值硬编码、`config set defaults.*` 被拒）
- [stage-64] 修复问题 2（op 序号与注册脱节、无法补注册）

## [1.1.3] - 2026-10-02

### Fixed
- [stage-61] `auto` 输出编码对 UTF-8 管道消费者是回归——Windows 非 TTY 改为**直通 UTF-8**（对齐 Node 默认与管道/CI）；GBK 仅经 `--encoding gbk` / `OPENFEEL_ENCODING=gbk` 显式生效
- [stage-61] 删除 `chcp` 探测与代码页映射死代码（`detectConsoleCodepage` / `codepageToIconv` / `cachedCodepage` / `spawnSync` 导入 / `codepage?` 字段）

## [1.1.2] - 2026-09-29

### Added
- `openfeel flow phases [--json]`：自描述全部合法 phase 与运行时转移表（`--json` 含 `schemaVersion`/`phases`/`transitions`/`advanceAccepted`/`transitionsDiff`）
- `openfeel flow stage remove <stageId>`：安全移除阶段（ops 非空 / 当前活跃 / 被依赖时默认拒绝；`--force` 越过、`--dry-run` 预览、`--purge` 删目录）
- `openfeel plan stage add <name> --deps <ids...>`：CLI 暴露依赖声明（写入 `flow.json.stages[].deps` + `overview.md`）
- `openfeel config effective [key]`：输出配置有效值 + 生效来源（`status.md > config.yaml > profile.yaml > builtin`）
- stageId 校验与冲突检测：`validateStageId` / `suggestStageId` / `findStageDirConflict`（`(series, stageDir)` 冲突阻止 + 建议名）
- 部署覆盖前自动备份：全局根 `~/.openfeel/backup/{ts}/` + `update_infos.md` 新增「备份」类条目 + `feel.md` 检查规则
- 新增 skill `openfeel-cli-usage`（CLI 命令/参数/phase/stageId 用法按需加载参考；skill 总数 16 → 17）
- [stage-50] CI 环境守卫与版本门禁（stage-48）：测试前后对全局目录 + 仓库项目配置做 sha256 快照比对（守卫窗口前移），`--version` 与 `package.json.version` 一致性门禁
- [stage-50] **Added（R3）**：`openfeel config set`/`get` 支持**全量 `defaults.*`** 键（`execution_mode` / `test_enabled` / `merge_mode` 等），含枚举值校验与布尔类型归一
- [stage-50] **Added（R6）**：`npm run test:coverage` 与 CI 覆盖率**报告**（仅观测基线，不阻断）
- [stage-58] **Added**：输出编码自适应——`--encoding <utf8|gbk|auto>` / `OPENFEEL_ENCODING`；Windows 非 TTY（管道/重定向）按控制台 `chcp` 转码；`--json` **恒 UTF-8**（第 1 步最高优先）；不可编码字符降 `?` 不告警
- [stage-58] **Added**：CLI 运行日志——`~/.openfeel/cli/logs/openfeel-YYYY-MM-DD.log`（**恒 UTF-8、默认开启**）；`--log-file <path>` / `--no-log` / `--debug`；与 `.openfeel/log/**`、`flow.json.log[]`、`update_infos.md` 四类日志**语义分离**；`error` 仅记命令处理中抛出的异常（解析期错误不入日志）
- [stage-58] **Added**：直接依赖 `iconv-lite@^0.7.2`（MIT；原已经由 `@inquirer` 间接在 prod 依赖树中，本阶段提升为直接依赖）

### Changed
- `auto_advance` 口径统一为「项目 `config.yaml` 优先、全局画像兜底」三级有效链
- `pipeline.phase` 改为全量 done 判定（所有阶段均 done 时置 `done`）
- 命令职责分层：`plan stage add`（完整入口）> `flow stage add`（仅注册）> `stage create`（弃用，运行时提示）
- 成功注册阶段 / 操作补审计日志（`register_stage` / `register_op`）
- 9 个 agent 模板补 `external_directory: "allow"`（opencode 适配器）；`openfeel-utility` 的 `write` 改回 `edit`
- 平台强限定描述泛化（去「唯一 harness」表述，零行为变更）
- 文档/手册与 CLI 同步（`docs/commands.md` 新增 `## config` 节等）
- 版本号 1.1.0 → 1.1.2 全链路同步（`package.json` / `config.yaml` / `config.ts` 模板 / agents-md 模板 / `AGENTS.md` / `package-lock.json` / `CHANGELOG`）
- [stage-50] CI 加固（stage-49，commit `afe93dd`）：环境守卫覆盖仓库项目配置、coverage 报告步骤、`fetch-depth` 清理
- [stage-50] **Changed（行为变更，R1）**：`openfeel lint i18n` / `lint kb` 发现问题改为**非 0 退出**（门禁语义，对齐 `flow health`；外部脚本若忽略退出码将受影响）
- [stage-50] **Changed（行为变更）**：`openfeel migrate` 备份目录名改为**本地时区 + 毫秒 + 撞名后缀**（T49，防同秒两次备份互相覆盖）
- [stage-50] `openfeel flow phases --json` 追加 `transitionsDiff` 字段（T19，运行时与内置默认转移表差异可见；既有 `phases`/`transitions`/`advanceAccepted` 保留）

### Deprecated
- [stage-50] **Deprecated（R4）**：`openfeel view add` 已弃用，**将于下一版本移除**；请迁移至 `openfeel flow review add`（本版本仅弃用 + 运行时提示）

### Removed
- **`openfeel view add` 子命令已移除**（v1.1.2-stage-52，A4，**破坏性变更**）。迁移：改用 `openfeel flow review add`（同一单点实现 `addReviewEntry`，行为等价，支持 `--priority` / `--blocking` / `--auto-fix`）。保留 `openfeel view list` 与 `openfeel view accept`（列出与验收，与 `flow review` 无重叠语义）。

### Fixed
- `config/BUG-004`：`identity.test.ts` 直写真实 `~/.openfeel/config.json` 的测试隔离缺口——改为 N4 单点 mock + 新增隔离守护用例（真实文件 mtime/SHA-256 前后不变）
- 已登记缺陷集中清理：`cli/BUG-001`、`cli/BUG-002`（stageId 冲突 i18n）、`archive/BUG-001`、`config/BUG-002`（`config.yaml` 覆盖语义）、`config/BUG-003`、`templates/BUG-002`
- 移除随包 `postinstall` 补丁（`scripts/patch-inquirer.js`）：该补丁在用户端 `node_modules` 布局下必然静默失效（`util.styleText` 自 Node 20.12 起已内置，允许区间内无需补丁）
- `engines.node` 由 `>=20.0.0` 收窄为 `>=20.17.0`，与 `@inquirer/core` 要求一致，避免 Node 20.0~20.16 下交互命令崩溃
- 移除 `src/index.ts` 中从未生效的死导出 `VERSION`（值恒为 `0.1.0`、全仓零引用；`exports["."]` 不再暴露错误版本号；CLI 版本仍取自 `package.json`）
- [stage-50] **内部模式一致性（批次 A，T1~T16）**：`pipeline.current.op` 改由 `FlowManager.syncCurrentOp` **单点同步**（修复推进无 pending op 的阶段时 `current.op` 跨阶段悬空）；`load()` 一处收口补 `ops={}`/`deps=[]`（存量缺字段不再 `TypeError`）；`fuzzyCorrectPhase` 后缀补唯一命中检查；`logMilestone` 保留 `MilestoneEvent` 全字段；`checkpoint_mapping` 补 `archiving` 键；`autoCommitOnDone` 改 `execFileSync('git', [...])`；`roadmap` core 层改抛 `Error`；`PublicLogger`/`MetricsStore` 单例键含路径；REV ID 取既有最大序号 +1；僵尸检测锚定 `stageId + '.'`；`metrics.summary` 走 i18n
- [stage-50] **门禁与 CI 失效面（批次 B，T17~T21）**：`lint i18n`/`lint kb` 非 0 退出（**R1**，见 Changed）；`flow phases --json` 增 `transitionsDiff`（T19）；CI 守卫窗口前移 + 覆盖仓库 `.openfeel/config.yaml`；`.gitignore` 补 `.openfeel/tmp/`；`.gitattributes` 补生成物宿主 `template-loader.ts`/`update.ts` `eol=lf`
- [stage-50] **死代码与配置面（批次 C，T22~T37）**：删除死模块 `src/utils/path.ts`（T22，全仓零 import/引用）；`atomicWriteJson` 加「预留」注释；`setup` 补 `skipped` 输出；`update_infos` **保守默认**（**R2**，T25）；`computeBackupRel` 越界抛 `BackupError`；`backup.ts` 委托 `getHomedir()`；`readProfile` 缺失分支改深拷贝（防 `DEFAULT_PROFILE` 被污染）；`buildCascadeConfig` 逐键 Zod 校验；`config set --global` 原型链防护（`Object.hasOwn` + `getNestedValue` 跳过 `__proto__`/`constructor`）；`config set/get` 支持**全量 `defaults.*`**（**R3**，T36，见 Added）；`view add` **弃用**（**R4**，T37，见 Deprecated）；`recent_projects` 去重大小写不敏感；`config get --global` 非法画像 stderr 提示；knowledge 标题写入前转义 `|` 与折叠换行
- [stage-50] **i18n 与命令体验（批次 D，T38~T42）**：`applyHelpI18n` 遍历 `arguments`（en 下位置参数描述走 i18n）；并发冲突文案收敛至 `handleCliError` 单点；`flow wizard` 非 TTY 输出等价提示 + `exit 1`；REPL 不因命令错误退出 + help 动态生成；`init`/`roadmap` 补 try-catch（无堆栈外泄）；`model set --build` 的 `execSync` 加超时并捕获 `ETIMEDOUT`；`stage create`/`flow stage add` 错误处理抽 `handleAddStageError` helper
- [stage-50] **测试质量与覆盖（批次 E，T43~T52）**：`i18n.test` 隔离（不再依赖真实 home/仓库 `.info.json`）；静默 `console.warn` 跳过改 `it.skipIf`（skipped 可见）；`model.test` get 强断言；补 anomaly 去重 / migrate 失败语义 / `update-state` 全局函数断言；`backupLegacy` 改本地时区 + 毫秒 + 撞名后缀（见 Changed）；jsonc 降级安全读取；`saveUpdateState` 加锁 + 原子写；`migrate rollback` 非项目根明确报错；补 `stage`/`update`/`setup` + `repl` smoke **4 项覆盖**（**R5**，其余 7 族登记归后续）
- [stage-50] **模板与文档口径（批次 F，T53~T57）**：5 个部署型 skill 模板改**双口径**（用户环境主口径 `openfeel <cmd>` + 本仓自举加注 `node bin/openfeel.js <cmd>`；`templates/BUG-003` **关闭**）；`agents-md/en.md` 图注改中英并列；`openfeel-cli-usage` skill 枚举补 `phases`/`stage` 与 5 命令族；`build.js` 注释计数修正（「两对」「9/17 带前缀」）

- [stage-51] **纠正/清理侧 CLI 补齐（反馈 08，N1~N11）**：
  - **Added**：`openfeel knowledge dedup [content] [--project <path>] [--category <name>] [--threshold <n>]`（检索相似知识条目，**只读建议**，随包分发）；`openfeel plan scheme remove <stage> <opId>`（注销 op 注册键，done/checkpoint 保护 + `--force`/`--dry-run`）；`openfeel flow stage set <stageId> --deps <ids...>`（悬空校验 exit 1）；`openfeel flow review update <revId>` / `flow review remove <revId>`；`openfeel stage task <id> --add "<描述>"`；`openfeel plan stage add <name> --tasks "<t1>" "<t2>"`；`openfeel flow advance --quiet`；`stage set` 字段扩展 `--exec-mode`/`--auto-advance`/`--review-agent`；`flow repair --prune-orphans`（仅清理键孤儿）
  - **Changed（行为变更）**：op 文件名固定 `op-NNN.md`（标题写入内容首行；历史 `op-NNN_标题.md` **不迁移**，读取端 `extractTitle` 兼容回退）；公共日志未来写入统一为嵌套 `log/{yyyy}/{MM}/{dd}/`（**不迁移历史**，根索引同时反映两套布局 + 布局标注）；`flow advance` 默认仅在 `--to done` 提示 git 脏区（非 done 不再调用 `git status`）；`stage set` 同值由「报错」改为「**no-op 成功 exit 0**」且 `.bak` 仅在确认变更后生成；`flow repair` 输出新增孤儿 op 对账（默认只报告，零写盘）；`plan scheme create` 隐式注册时补建 `overview.md`/`status.md` 骨架（消除「半注册」）；`knowledge index`/`add` 放宽段头/表头/列数解析（标准格式输出不变）
  - **Fixed**：`cli/BUG-004`（en 模式 `--help` 的 Arguments 描述仍为中文）——补齐 20 处（+1 新增）`help.<path>.arg<name>` 双语键 + 运行时全量枚举门禁；`REV-004`（`help.view.add` 未同步弃用文案）——单键合并（删 `view.add.desc`）；op 标题含 `/` 时创建失败（ENOENT）已修复；`flow health` 新增孤儿 op `warn`（**非 `fail`，不改变退出码**）

- [stage-52] **反馈 09（可编排性/可观测性）+ 遗留清账 + 约束体系精简**：
  - **Added**：`openfeel flow status|current|health|metrics|overview --json`（顶层对象 + `schemaVersion:1`，纯 JSON 单文档，与人类可读互斥）；`openfeel flow health --fix`（以 `flow.json` 为权威**仅回写 `status.md`「状态」字段**，`--dry-run` 预览）；`openfeel flow ops list [--stage] [--json]`（state + 模板填充度 + 空模板 warning）；`openfeel plan scheme create --draft` + `openfeel plan scheme publish <stage> <opId>`；`openfeel plan scheme rename <stage> <opId> --title "<title>"`；`openfeel advance --to` **自动逐步**（`--dry-run` 打印完整路径）；全局 `--no-color` 选项
  - **Changed（行为变更）**：`flow advance --to` 在存在唯一路径时**自动逐步推进**（未提供 `--to` 的单步行为不变；多义/非法目标仍 exit 1 + 列可达目标；每步复检 blocking REV）；`flow phases --json` 追加 `schemaVersion`（既有 `phases`/`transitions`/`advanceAccepted`/`transitionsDiff` 不变）；`op.state` 取值域新增 `draft`（health 不报 draft 空模板、advance/统计/归档不计入、`flow attempt` 对 draft op 拒绝）；`flow current` 无 op 时回退显示 `current.stage` +「(无 op)」；尊重 `NO_COLOR`/`--no-color`
  - **Removed**：`openfeel view add`（**破坏性**，见上；改用 `openfeel flow review add`，保留 `view list`/`accept`）
  - **Fixed**：`kb-dedup` CRLF 去重失效（`parseKbFile` 读取处行尾归一化——`patterns.md` / `troubleshooting.md` 解析量 **2→105 / 0→31**）；**stage 解析归一化闭包 10 处**（`flow advance` / `flow stage remove` / `flow attempt` / `flow review add --auto-fix` / `archive` / `checkpoint list` 等的**短名 stage / 短名 opId 前缀不再失效**，统一 `normalizeStageId(x) ?? x` + 双键回退）；`console.warn` 硬编码中文全量 i18n 化（en 模式零泄漏）
  - **Changed（约束体系精简，C1~C4）**：全局约束「简洁设计」改为去硬编码的定性表述（zh/en 语义对等，删除「文件数 > 3」等阈值）；agent 模板（`feel.md`/`openfeel-planner.md`/`openfeel-tool-usage`）B 组规模阈值**定性化**（**保留 D 组工程阈值**）；仓库根 `AGENTS.md` 与模板权威源逐字对齐；「14 个 Skill」计数漂移修正为 **17** 处。**注**：`~/.config/opencode/AGENTS.md` 须运行 `openfeel setup` 方生效
  - **登记（非阻塞）**：`cli/BUG-005`（medium，空模板检测纯子串匹配误报）/ `cli/BUG-006`（low，en 模式 blocking REV 拒绝文案硬编码中文）
- [stage-53] **记忆/状态文件职能与格式重构（current.md / dev_last.md）**：
  - **Changed**：全局约束写入**两条设计目的**（保存核心信息便于恢复 / 避免无关信息污染上下文）+ 索引层/主题层/详情层**三层分层**；**`current.md` 改团队文件格式**——仅个人提交时更新、只描述整体信息、**无 agent 细节、无 `## @成员` 段**、仅留近期 **5** 条记录，旧记录自动归档 `.openfeel/dev/current_archive/`（`openfeel init` 自动创建该目录，`DEV_SUB_DIRS` 新增 `current_archive`）；**`dev_last.md` 改为索引 + 同名主题目录**（活跃主题 ≤5、索引摘要 ≤5 条 ×≤100 字、主题文件 ≤10 条 ×≤300 字、超量详情转 `users/{username}/tmp/` 并记地址、**超期记录不归档**；主题数 >5 时**就地收敛**不迁移文件；主题文件名一律英文 kebab-case）；`feel.md` 记忆加载与会话写入同步改写；`openfeel-sync-status` skill 改读各用户 `dev_last` 主题索引 + `flow.json` 聚合（skill 总数仍 17）
  - **Fixed**：`templates/BUG-004`（迁移后本仓 `current.md` 统计行沿用「执行中」快照、用例数陈旧）——归档时就地修正（942→949 + kb 计数刷新 + stage-53 记录措辞改为「归档完成」）
- [stage-54] **收尾：遗留缺陷清理（发布前清账）**：
  - **Fixed**：`cli/BUG-005`（medium，空模板检测**纯子串**误报——正文行内引用占位标记即被误判未填充，导致 `plan scheme publish` 误拒 / `flow ops list` 误报 `(empty)` / `flow health` 误报）——`isTemplateEmpty` 改**整行锚定**（`EMPTY_TEMPLATE_LINE_RE`，容错缩进/CRLF/行尾空白）+ `detectFillState` 的 `partial` 分支同口径收紧 + `plan/scheme.ts` 复用 `isTemplateEmpty`（**单一来源**）；`cli/BUG-006`（low，en 模式 `flow advance --to done` 的 blocking REV 拒绝文案硬编码中文）——迁 i18n（`flow.advance.blockingRevRefused` / `blockingRevHint`，zh 逐字不变 / en 对称）；`cli/BUG-003`（low **复发**，`flow phases --help` 文案缺 `transitionsDiff`）——仅补 i18n help 文案（**JSON 输出契约未变**）
  - **登记（非阻塞）**：`templates/BUG-005`（low，部署型 skill 模板 `openfeel-cli-usage/SKILL.md` 的 `flow phases --json` 输出说明记 3 键、实测 5 键，**新增输出键的同步面遗漏 skill 模板**）
  - **内部（非随包行为）**：全仓 REV pending **分层统计**（清账层 38 / 历史层 88 / 无法判定 3）+ 清账层收口（**closed 31 / 维持 pending 7**）；`bugs/index.md` 统计修正（open 3 / closed 13）；门禁 `lint i18n` 724 → **726 键**（E2 新增 2 键）

- [stage-55] **清掉项目级约束与 Agent（发布前最后阶段）**：
  - **Removed（仓库自身，非随包行为）**：不再保留**项目级部署资产**——删除根 `AGENTS.md`、根 `opencode.jsonc`、`.opencode/agents/**`（9）、`.opencode/skills/**`（17）、`.opencode/ADAPTER.md`（opencode 适配器构建产物），并删除 `build.js` **自举步骤 8**（`.opencode/` 自举重生成，含 `regenerateOpencodeInstance` / `insertGeneratedMark` 与失效 import，**防 `npm run build` 复活**）；`.opencode/` 仅保留 opencode 运行时目录。框架资产（9 agent / 17 skill / 全局 `AGENTS.md` / 全局 `opencode.jsonc`）统一由 `openfeel setup` 部署到全局 `~/.config/opencode/`。
  - **Changed**：全局约束模板新增「**模块手册 / Module Manuals**」节（`templates-data/agents-md/{zh-CN,en}.md`，双语）——原仓库根 `AGENTS.md` 独有内容迁入全局模板，删除根文件后该约束仍随全局生效；`kb/architecture.md` 原「全局部署架构 N1（仓库自身 `.opencode/` 不动）」决策**追加式 supersede**（原行保留 + 注记块），`dev/decisions.md` 补 ADR-002；`docs/GETTING_STARTED.md` 死链处置；`.openfeel/manual/{core/build,agents/feel,cli/commands,index}.md` 引用同步。
  - **Changed（内部/非随包）**：测试迁移——删除 `test/core/opencode-instance.test.ts`（4 it 随对象消失 / 3 组断言迁至模板源 / 3 it 发布元数据整体迁至**新文件** `test/core/release-metadata.test.ts`）+ 新增「仓库无项目级受管资产」「`build.js` 源码无自举函数」防回归断言；用例 987 → **985**；`npm run build` 不再生成 `.opencode/**` 受管文件。
  - **Fixed（内部）**：`REV-003`（low，覆盖回归）补齐 reviewer 纪律节的**模板源断言**（zh/en 各 1 it，经 `loadOpencodeAgentTemplate`）；`REV-002`（low，it 计数表述）登记更正。
  - **生效**：全局刷新（`openfeel setup`）**须重启 opencode 会话**方生效（本仓不再提供项目级 `.opencode/**`；项目级约束/配置改由全局提供）。

- [stage-56] **发布前最后一轮收尾（发布就绪）**：
  - **Changed（部署产物）**：`openfeel-cli-usage` skill 权威源全量对齐 v1.1.2——补齐 **16 项**命令/参数（`flow ops list`、`plan scheme remove`/`rename`/`publish` + `create --draft`、`flow review update`/`remove`、`flow stage set --deps`、`stage set --exec-mode`/`--auto-advance`/`--review-agent`、`stage task --add`/`--done`/`--undone`、`plan stage add --tasks`、`flow health --fix`、`flow advance --quiet` + `--to` 自动逐步、`flow status`/`current`/`health`/`metrics`/`overview --json`、`knowledge dedup`、`lint` 非 0 退出、`config set`/`get` 全量 `defaults.*`、flow 子命令补 `ops`/`migrate`、`view add` 已移除），修正 `advanceAccepted` 误称（**内置 15 phase 推进白名单**，非组合条件路径）+ 补 `transitionsDiff` 注记；`npm run build` 传播生成段 + `openfeel setup` 刷新全局副本（**须重启 harness 会话生效**）。
  - **Fixed（文档口径）**：`flow phases --json` **5 键**（`schemaVersion`/`phases`/`transitions`/`advanceAccepted`/`transitionsDiff`）全链路同步（`docs/commands.md` / `.openfeel/manual/cli/commands.md` / `CHANGELOG` / 生成段）；`templates/BUG-005`（low，部署型 skill 模板 `flow phases --json` 输出说明缺 `transitionsDiff`）**关闭**；`cli/BUG-007`（low，`docs/commands.md` 的 `project list`/`info` 子命令已不存在）——归档官就地修正为 `openfeel project overview` 并**关闭**。
  - **内部（非随包行为）**：`agents-md/en.md` 图注 CJK 归零（`acceptance rejected`）；`managed-region.ts:182` 注释校准（incoming 全字段覆盖 + existing 独有 passthrough）；`manual/core/backup.md` 措辞（每进程（通常即每命令））；公域 Bug 索引补齐至 **17**（新建 `bugs/kb.md`）。**v1.1.2 累计 18 条 Bug 全部关闭（open 0 / closed 18）。**

- [stage-57] **发布收尾（CI 修复 + CI 可观测性 + README 更新）**：
  - **Fixed（CI）**：`test/core/config.test.ts` 的 T32 盘符用例平台化——拆为「跨平台用例」（前置断言 `expect(preset).not.toBe(target)` 防假绿）与「Windows 专属用例」（`it.skipIf(process.platform !== 'win32')`，Linux skip 不计 failure）。根因（POSIX 下 `C:\Proj\X` 非绝对路径）在**测试侧**，`src/core/config.ts` 无改动；修复后 CI 两个 matrix job 恢复通过（此前 run #51 在 `npm test` 步骤失败、`publish` 被 skip）。
  - **Added（CI 可观测性）**：`.github/workflows/ci.yml` 测试步骤改 `set -o pipefail` + `npm test -- --reporter=verbose --no-color 2>&1 | tee "$RUNNER_TEMP/test.log"`；新增 `if: failure()` 注解步骤（`sed` 剥 ANSI 色码 → `grep` 提取失败用例 → `echo "::error::"`，上限 20、`exit 0`、零写盘、不改 job 判定），失败用例名可经 GitHub `check-runs/{id}/annotations` API 自助读取。
  - **Fixed（文档）**：三份 README 与 `docs/commands.md` 版本快照对齐（测试数 **986 用例 / 59 文件** + Linux 跳过说明、`v1.1.2 新增能力` 节、命令表修正、全局部署架构图注与分层小节、zh/en 逐节对等、旧版本号零残留）；归档官就地修正 README 架构图 Core 层 `backup/` → **`backup.ts`**（REV-005，粒度与真实单文件一致）并清理 `docs/GETTING_STARTED.md` 旧版本号残留。
  - **内部（非随包行为）**：本轮无新登记 Bug（公域 18 全 closed）；知识沉淀 3 条（patterns）。

> 说明：本仓库 `.openfeel/dev/current.md` / `.openfeel/users/{username}/dev_last.md` 为工作区数据（非随包分发产物），格式约定经 `openfeel setup` 部署到全局约束层后生效。


> 完整逐条处置与验证证据见 `.openfeel/code_review/v1.1.2-stage-50.md` 与 `.openfeel/users/Liuary/log/op-v1.1.2-stage-50-report-2026-09-30.md`（T1~T57 覆盖表）。

## [1.1.1] - 2026-09-26

### Added
- `openfeel setup` 命令：纯全局部署（全局 AGENTS.md + 9 agent + 16 skill + 全局 opencode.jsonc），不建立项目 `.openfeel/`，幂等可重跑
- `openfeel init --workspace-only --non-interactive`：非交互轻量子命令，仅创建 `.openfeel/` 工作区（不建 AGENTS.md/opencode.jsonc），供 Feel 空白项目自动搭建
- 新增 skill：`openfeel-workspace`（会话启动自检操作步骤）、`openfeel-tool-usage`（Agent 工具使用规范）；skill 总数 14 → 16
- `openfeel migrate --clean-global-core-md`：显式删除已废弃的全局 core.md（默认仅提示不删）
- `detectDeprecatedCompat`：检测全局旧 core.md / 存量项目 AGENTS.md 并提示

### Changed
- 全局化彻底化：所有约束统一到全局 `~/.config/opencode/AGENTS.md`（移除 core.md）；op-000 实测全局 AGENTS.md 自动加载 = YES，故全局 opencode.jsonc 移除 `instructions` 字段
- 约束/操作分离：core.md 约束类并入全局 AGENTS.md，操作类拆为按需加载 skill（`openfeel-workspace` / `openfeel-tool-usage`）
- AGENTS.md 模板改为「全局行为约束」（移除 `{项目名称}` 占位符；新增「项目特有约束（可选化）」声明节 + 「.openfeel 工作区结构（约束）」节）
- init 收敛：拆除全局 agent/skill/core.md 部署与项目 AGENTS.md 骨架，仅做项目初始化（.openfeel/ 工作区 + 项目 opencode.jsonc）
- update 收敛：拆除项目 AGENTS.md 部署；全局资产部署目标由 core.md 改为全局 AGENTS.md；存量全局 state 的 core.md key 一次性重映射
- migrate：`remapLegacyKey` 目标与全局部署路径改全局 AGENTS.md
- 版本号 1.1.0 → 1.1.1 全链路同步（package.json / agents-md 模板 / CHANGELOG）

## [1.1.0] - 2026-09-25

### Added
- 并发保护基础设施：统一原子写（唯一名 temp + fsync + rename）、跨进程文件锁（O_EXCL + 指数退避 + 陈旧锁抢占）、序号分配原子化，覆盖 flow.json/公共日志/status.md/update_state.json 等高风险写入点
- 全局部署架构：框架资产（9 agent / 14 skill / core.md / opencode.jsonc）从项目内嵌升级为全局安装 `~/.config/opencode/` + 项目精简（项目仅 .openfeel/ + AGENTS.md + opencode.jsonc）；全局/项目双 update_state
- 控制区标记增量更新：`<!-- openfeel:begin/end -->` 受管区 + 部署三态（不存在写 / 无标记追加 + 记录 update_infos.md / 含标记覆盖区内）
- `openfeel migrate` 命令：存量旧布局项目一键迁移（检测/备份/迁移/回滚 + --dry-run + --remap-assignee），项目自定义资产保留

### Changed
- 模板单源收敛：templates-data/ 为唯一权威源，仓库 .opencode/ 降级为构建产物
- 命名前缀统一：8 agent + 14 skill 加 `openfeel-` 前缀（feel 保留）；`/opfx:` 混合命名空间按真实类型引用并清零
- 版本号 1.0.9 → 1.1.0 全链路同步（package.json / config.yaml / config.ts / agents-md 模板 / AGENTS.md / CHANGELOG）

## [1.0.9] - 2026-08-15

### Added
- 路径映射权威工具：新增 `src/core/plan/path.ts`（stageId ↔ plan 目录双向映射唯一权威，含历史格式与短名兼容，findStatusPath 三级回退），init 示例阶段多级化部署到 `plan/v1/stage-01/`

### Changed
- plan 目录多级化与路径统一：阶段工作目录统一为 `plan/{series}/{stage}/`（series = v{MAJOR}），`plan stage add` / `plan scheme create` 从 `.openfeel/stages/` 迁移写入；findStatusPath 三级回退（plan 精确 → plan 递归 → stages 只读兜底）；命令层 stageId 映射修正、模板与 skill 文案同步、docs 文档路径引用统一
- 版本号 1.0.8 → 1.0.9 全链路同步（package.json / config.yaml / config.ts / CHANGELOG）

## [1.0.8] - 2026-08-15

### Added
- 任务类型路由：AGENTS.md 新增「任务类型路由」节，非编码任务（调研/探索、选型讨论）成为一等公民，flow.json 不必为所有任务空转
- decisions.md 纳入框架标准：新增 `.openfeel/dev/decisions.md`（ADR 轻量格式，决策+理由+日期+状态），init 自动生成，core.md 会话自检纳入

### Changed
- Feel 日志纪律解耦：「必须记录的事件」改为「委托任意下游 Agent（含 general / explore / utility 等调研类）都须落公域日志」，删除「委托 Executor / 事务官」的排他性表述，明确不受任务类型豁免
- 轻量决策边界：Feel / Planner / AGENTS 三层统一定义——对话式选型（产出结论不产出 plan.md）由 Feel 直接处理，仅产出正式计划文档或达规模阈值才委托 Planner
- 版本号 1.0.7 → 1.0.8 全链路同步（package.json / config.yaml / config.ts / AGENTS 版本声明）

## [1.0.0] - 2026-08-07

### Added
- GitHub Actions CI/CD 工作流（`.github/workflows/ci.yml`）：push/PR 触发，Node.js 20.x/22.x 双版本矩阵，`npm ci` → `npm run build` → `npm test`
- `CHANGELOG.md` 项目变更日志（本文档）与 `docs/GETTING_STARTED.md` 用户入门指南
- `openfeel lint` 质量门禁落地（i18n 422 键对称性校验 + kb 过期引用检测），为 CI 集成提供前置检查

### Changed
- 版本号统一为 v1.0.0：flow.json 25 个 stageId 从 v0.x.x 体系重映射为 v1.0.0-stage-04 ~ v1.0.0-stage-28，同步更新 plan/index.md 对照表、kb/index.md、dev/current.md
- npm 发布工程准备：package.json 元数据完善（bin/exports 入口、files 白名单、publishConfig）

## [0.5.0] - 2026-08-07

### Added
- 框架级记忆体系：全局用户画像 `~/.config/openfeel/profile.yaml` + `dev_last.md` 生命周期模板 + `openfeel config --global` 标志
- 跨 Agent Handoff 委派原语（`[HANDOFF: agent_name]` 标记）、Checkpoint 快照自动保存与组合终止条件（transitions `|` 运算符）
- `openfeel lint` 质量门禁命令组（i18n 键对称性 + kb 引用检测）与 4 个新 skill 落地（roadmap/health/recover/wizard）

### Changed
- 版本管理规范（主.次.修订语义）与计划目录按大版本系列分组重构（v4/、v5/）；规范迁移 dev_core.md → core.md

### Fixed
- 缺陷修复系列：autoCommitOnDone 时序修正、AGENTS.md 模板补齐版本管理节、init 创建 manual/ 目录、部署传播内容哈希比对

## [0.4.0] - 2026-07-15

### Changed
- 15→7 Agent 精简体系（删除/合并/替代/划归四类操作）；废弃自动闭环，改为 Feel 总统领调度 + CLI 推进模型

### Added
- 知识库自动化体系：检索→去重→沉淀三环闭环，check-kb 技能自包含语义检索
- i18n 基础设施（12 功能域，206 entries × 2 语言）、多语言模板数据管线与双语 CLI 交互（init 选择 → .info.json 持久化 → update 读取）
- Vision 视觉官（8→9 Agent 扩展，qwen-vl-plus 多模态模型）与分级模块文档系统 `.openfeel/manual/`

### Fixed
- 流水线安全增强：REV 闭环双路兜底（flow-manager + 命令层，--force 不可绕过）、公域日志批量聚合降噪 85%+、git 钩子 + 日志骨架

## [0.3.0] - 2026-06-28

### Added
- 流水线 Agent 体系 v3 架构：Feel/Schemer/Executor/Reviewer/Tester/Archiver 六角色 + flow.json + FlowManager + 模型分工（推理/快速/异种）
- 交互式 wizard、demo、知识库与边界处理等体验增强（v3.0 四阶段 21 项任务闭环，测试 217/219 通过）
- Schemer 自动生成 deps.yaml 依赖声明（hard/soft/mutual_exclusion 三档）

### Changed
- Flow CLI 严格校验（非法 phase 拒绝推进，新增 --force/--verbose）、文档路径绝对化与知识库搜索增强（--limit/--offset）

### Fixed
- v3.1/v3.2 补丁系列 + 生产加固验证（5 项目全流水线测试，DateKit 终验零 Bug）

## [0.2.0] - 2026-06-27

### Added
- v2 架构：feel Agent 链 + 三层计划体系（大计划/小计划/操作方案）
- 统一工作区结构（.openfeel/ 命名）+ 核心+适配器分层 + 交互式 CLI

### Changed
- v2.0 七阶段 28 项改进全部闭环（59 文件变更，217/219 测试通过）
- 计划扩展：新增 stage-07 可扩展性重构（pipeline 数据化 / config 通用化 / 指令参数化 / CLI 自动发现）

### Fixed
- 一期部署复盘：deploy-review 对比分析与 blueprint-test-project 蓝图归档至 .openfeel/docs/

## [0.1.0] - 2026-06-24

### Added
- OpenFeel 项目创立，制定 v1.0 开发计划（9 阶段）
- 一期核心流水线搭建（Agent 工作区目录结构 + 状态文件体系）

### Changed
- 工作区命名全局替换为 `.openfeel/`，确立公共域 + 私域分区原则

### Fixed
- 一期部署验证：首个测试项目端到端跑通，产出部署对比分析报告
