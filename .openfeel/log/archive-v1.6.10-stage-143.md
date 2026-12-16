# 归档摘要 — v1.6.10-stage-143

- **归档时间**：2026-12-16T15:46:52.261Z
- **阶段名称**：v1.6.10-stage-143
- **版本**：v1.6.10
- **阶段状态**：archiving
- **依赖阶段**：无
- **关联需求**：REQ-082, REQ-083, REQ-084, REQ-085, REQ-086, REQ-087

## 已完成需求

| ID | 标题 | 优先级 | 更新时间 |
|----|------|--------|----------|
| REQ-082 | guard 只读白名单漏项：flow archive list/show、lint fill、dashboard --json、health --fix | P0 | 2026-12-15T01:18:30.472Z |
| REQ-083 | feel_req 补 plan 入口（agent 链路断点）+ 文档通道声明与陈旧口径 | P1 | 2026-12-15T01:18:32.742Z |
| REQ-084 | 收敛版本线为单次 1.6.6 发布 + 发布闸强化（agent 不可自行 bump） | P0 | 2026-12-15T01:46:02.602Z |
| REQ-085 | 文档旧版本归属标签收敛到 1.6.6（ADAPTER 9 处 + commands 7 处） | P2 | 2026-12-15T16:08:22.883Z |
| REQ-086 | CI Linux 兼容：guard 套件 A67.1/A67.6 + 干净环境 stderr identity 断言 | P0 | 2026-12-15T16:35:28.100Z |
| REQ-087 | archive merge：把未发布的 v1.6.7–v1.6.9 分片并入 v1.6.6 并清理 meta（新 CLI + feel_archive action） | P1 | 2026-12-16T15:42:00.834Z |

## 审查 / 验证

### 需求审查与验证

| ID | 审查 | 审查者 | 验证 | 种类 | 验证者 | 验证说明 |
|----|------|--------|------|------|--------|----------|
| REQ-082 | pass | reviewer-readonly-gaps | pass | test | reviewer-readonly-gaps | REQ-082 交付：guard 只读白名单补漏（flow archive list/show、lint fill、dashboard --json、flow health --fix 归类）+ npx -p/--package 绕面修复。提交 816dd0de / 1c607633。（证据：node dsh/test/guard.js → 0（219/219）；npx vitest run --maxWorkers=4 → 0（115 files / 2873 tests）；node bin/openfeel.js lint i18n → 0（1386 键）；只读判定：openfeel flow archive list / flow archive show v1.6.9 --json / lint fill / dashboard --json / flow health --fix --dry-run → allow kind=none；写判定：lint fill --fix-plan / dashboard --out x / dashboard / flow archive v1.6.9 / flow health --fix / npx -p openfeel health --fix 等 4 条 → deny shell-openfeel-write；反向：删 dashboard 分支 / 删 isReadonlyOpenFeelCommand continue / 还原 npx -p 消费 → 各自真红（A82.1/4、A82.5/6、guard-shell-gate.test.ts:678/690）） |
| REQ-083 | pass | reviewer-req-plan | pass | test | reviewer-req-plan | REQ-083 交付：req plan --text/--file + feel_req action=plan（agent 链路补齐）+ 文档通道声明/陈旧口径修正。提交 f9053ec2。（证据：npx vitest run --maxWorkers=4 → 0（115 files / 2870 tests，复核在 f9053ec2 worktree）；node dsh/test/guard.js → 0（216/216）；node bin/openfeel.js lint i18n → 0（1386 键）；node dsh/test/verify.js → 0（138/138）；端到端夹具：req add → req plan --text → 计划文件存在且 isRequirementPlanFilled=true；互斥/缺文件/写不实/无 --force 覆盖均拒绝且零写盘；反向：去写实校验 7 红、去 ?? file 转发 verify 137/138） |
| REQ-084 | pass | reviewer-version-converge | pass | test | reviewer-version-converge | REQ-084 交付：版本线收敛为单次 1.6.6（revert 1.6.6–1.6.9 发布提交 + 合并 CHANGELOG/VERSIONS/release note）+ 发布闸强化（agent 只能 --dry-run；<24h 再 patch 硬拒）。提交 ef3f9f1b/679aa89a/4a71c482/cc1a6820（revert）、0bf614f4（书账）、4aa01787（收敛）、d974624c（硬化）。（证据：node dsh/test/guard.js → 0（220/220）；npx vitest run --maxWorkers=4 → 0（115 files / 2877 tests）；node bin/openfeel.js lint i18n → 0（1384 键）；npx tsc --noEmit → 0；分类实测：--bump patch --confirm → deny release-bump；npm run release -- --bump patch --confirm → deny；--bump patch --dry-run → allow release-bump-allowlisted；--publish 仍 deny；冷却探针：<24h 再 patch（含 --confirm-twice）exit 1 written=false 三文件字节不变；反向：短路 guard deny 分支 → A79.5/A84.1/A84.2 红；短路冷却硬拒 → release.test.ts:817-821 红） |
| REQ-085 | pass | reviewer-label-converge | pass | test | reviewer-label-converge | REQ-085 交付：文档旧版本归属标签收敛到 1.6.6（ADAPTER / commands / json-contract / CHANGELOG 条目 / dsh/README），保留收敛说明与真实历史版本。提交 f4f3e82d / 7ec73948。（证据：npx vitest run test/cli/json-contract.test.ts test/cli/error-envelope.test.ts test/commands/knowledge.test.ts → 0（104 passed）；node bin/openfeel.js lint i18n → 0（1386 键）；node dsh/test/guard.js → 0（220/220）；grep 残留：commands/json-contract/dsh/README/README* 0 命中，ADAPTER 仅 L361 收敛说明，CHANGELOG 仅 L4/L43/L44/L62/L63 收敛说明，VERSIONS/releases 保留说明） |
| REQ-086 | pass | reviewer-ci-linux | pass | test | reviewer-ci-linux | REQ-086 交付：修 CI（Linux/Node 20/22）3 个失败点 —— pwsh POSIX 位置参数识别、A67.6 跨平台 basename 断言、干净环境 guard identity 登记；本地 220/220 + 37/37 绿。提交 ab20eb1c。（证据：node dsh/test/guard.js → 0（220/220）；npx vitest run test/core/guard-shell-gate.test.ts test/core/dsh-guard-suite.test.ts → 0（37/37）；npx vitest run test/core/update.test.ts → 0（59/59，单跑）；node bin/openfeel.js lint i18n → 0（1386 键）；模拟 Linux 判定：`pwsh "/openfeel-ci-nonexistent/write-openfeel.ps1"` → undecidable/warn + wrapper.scriptPath；`pwsh /ExecutionPolicy Bypass <fixture>` → class1 wrapper-write + scriptPath；反向：旧判定 → 219/220 红；去 identity → stderr 用例 1 failed） |
| REQ-087 | pass | reviewer-archive-merge + reviewer-t8-merge | pass | test | reviewer-t8-merge | 全量 vitest 115 文件/2907 用例、guard 220/220、lint i18n 1399 键、flow health 9/9 pass；T8 合并取证 archive list/show、req show REQ-078/list --include-archived 均 exit 0。flow.json 的 updated/revision 变化与 log 裁剪至 200 条为 FlowManager appendLog+save 标准行为。（证据：reviewer-t8-merge 复跑：npx vitest run --maxWorkers=4 (115 files/2907 tests, exit 0)；node dsh/test/guard.js (220/220, exit 0)；node bin/openfeel.js lint i18n (1399 keys, exit 0)；node bin/openfeel.js flow health --json (ok:true, 9/9 pass, exit 0)；archive list/show + req show REQ-078 + req list --include-archived (exit 0)） |

### 阶段验证

- 阶段验证：无

## 操作产出

| ID | 标题 | 状态 | 尝试次数 |
|----|------|------|----------|
| (无) | - | - | - |

## 审查记录

| ID | 标题 | 状态 | 优先级 |
|----|------|------|--------|
| (无) | - | - | - |
