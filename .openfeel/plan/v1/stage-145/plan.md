# v1.6.8-stage-145 计划：发布窗口内的克制发布（REQ-089 guard 发布闸）

## 目标

按用户纠正（「我只是要AI克制发布版本，不是必须我亲自发布」「这个虽然要限制，不应该限制到现在这么严苛」），把 guard 对真实版本 bump 的判定由「任何相位一律硬拒、只能人工终端」改为：**存在活跃阶段处于发布窗口相位（`exec_running` / `review_passed` / `test_passed` / `archiving`）时，agent 通过 shell 调用仓库自身的真实 bump 被 allow 并写可辨审计；无窗口时保持 deny**。保留 `scripts/release.mjs` 全部机制克制（基线推导、`--confirm`、`<24h` patch 硬拒 exit 1 零写盘、minor/major `--reason`、no-op、批次清单、`--dry-run` 零写盘）与 `--publish` / `--tag` / `--commit-archive` / `--push` 的全相位硬拒；`--dry-run` 预演一律照旧放行。只改 guard 判定、相关测试与失实文档，不做真实发布。需求级细节见 `.openfeel/plan/reqs/REQ-089.plan.md`。

## 前置事实（锚点以实际为准；2026-12-19 计划建立时实测）

- 需求/阶段：REQ-089（`in_progress`，`target_version=v1.6.8`）关联 `v1.6.8-stage-145`，阶段现为 `plan_pending`（本计划落盘后由 lead 推进）；发布期版本仍 **1.6.7**（v1.6.7 刚发布，`<24h` 冷却仍在；本轮不做真实 bump/发布，1.6.8 须等窗口）。
- `dsh/lib/guard.js`：`releaseArgvHasRealBump` 2492–2517；`releaseBumpSegmentHit` 2527–2557；`matchReleaseBumpInvocation` 2569–2593；`releaseAllowlistReason` 2669–2694（bump 白名单只放行带 `--dry-run` 的）；`classifyShellCommand` 4088 起，`release-publish` 判定 4139–4142 在 `release-bump` 4148–4151 **之前**；嵌套返回 4195 / 4259；白名单分支 4227–4241；`isPlainSingleStatement` 1578–1591、`hasCommandSubstitution` 1607–1609；hook shell 分支 5240 起，`baseDir = normalizeTarget(resolvedCwd, workdir ?? '.')` 5251，`classification` 5261，`allowShell` 5280–5284，`denyDecidable` 5286–5299；enforcement：`release-publish` 5371–5376、`release-bump` 5379–5384（现恒 deny，旧文案「版本 bump 只能由人在外部终端执行」）；`readFlow` 4424、`activeStages` 4457、`allowsWholeTreeWrite` 4651（四相位 `some` 先例）、`tryRealPath` 675、`normalizeForComparison` 182、`findEnclosingProjectRoot` 2241、`isProjectWorkspace` 自 `./adapters/workspace.js` 导入（line 63）。
- `package.json:15` 的 `scripts.release` 实测为 `"node scripts/release.mjs"`，无 `prerelease` / `postrelease` 钩子；`scripts/release.mjs` 的校验门在 1052–1070（缺 reason / 缺 confirm / `<24h` 冷却 → exit 1 零写盘），`--dry-run` 在 1047–1050 提前返回；**本阶段该文件零改动**。
- 测试基线（实测）：`node dsh/test/guard.js` → `通过 220 / 220`。夹具：`dsh/test/guard.js` 的 `project(name, flow)`（86–91，写 `.openfeel/flow.json`）、`planFlow`（`plan_review`）/`execFlow`（`exec_running`）/`noStageFlow`（单 done）等 102–112、`releaseFixture(name)`（3267–3276，`project(name, planFlow)` + 写 `scripts/release.mjs` 含 `npm publish` 正文）、`shellExec(tool, cwd, command, workdir?)`、`readAudit(cwd)`（423–427）。现有真实 bump 断言：A79.5/A84.1（3497–3540 node）、A84.2（3542–3578 npm）、vitest `test/core/guard-shell-gate.test.ts` 747–825（`makeWorkspace` 25–34 写空 stages，`shellExecution` 37–43，`auditLines` 46–53），全部在非窗口夹具（plan_review / 空 stages）下断言 deny 与旧文案。`test/core/dsh-guard-suite.test.ts` 只断言 `通过 X / Y` 且 X===Y、Y>0，不写死数字。
- 文档失实点（grep 实测）：`README.md` 11、127–128；`README.en.md` 92；`README.zh-CN.md` 92；`dsh/ADAPTER.md` 325、369–370（并可在 316 附近补指针）；`docs/commands.md` 1406、1408、1412；`docs/VERSIONS.md` 22（现行规则句，非历史条目）；`src/core/templates.ts` 31、59（init 模板的发布动作文案）。历史文件 `CHANGELOG.md`、`docs/releases/v1.6.6.md`、`docs/releases/v1.6.7.md`、`docs/VERSIONS.md` 历史版本条目只记录当时行为，**不改**；`.openfeel/**` 内模板不改。

## 串行顺序 S0–S6（前置未过不进下一步）

- **S0 计划与相位**（owner：planner 写计划；lead 走 `feel_*` 记账与 `feel_flow advance`）。写范围：仅 `.openfeel/plan/reqs/REQ-089.plan.md` + 本文件。产出：两份计划落盘；lead 将阶段推进至 `exec_running` 并派发。本步 done 判据：两文件存在且非占位；`plan_pending → plan_review → … → exec_running` 的每个门禁由 lead 依 `feel_status`/`feel_next` 处理。
- **S1 guard 核心实现**（owner：executor；写范围：**仅** `dsh/lib/guard.js`）。内容（详见 REQ 计划 §3）：① `releaseBumpSegmentHit` 内部抽 `releaseBumpSegmentMatch`（返回 `carrier:'node'|'pkg'`、`exact` 形态、node 的 `scriptPath=resolve(baseDir, scriptToken)`；pkg 的 `packageManager`），保留旧函数布尔语义；新增 `matchReleaseBumpInvocations(statement)` 收集所有管道段命中，`matchReleaseBumpInvocation` 仍返回首个 detail 串；② `classifyShellCommand` 的 `release-bump` 结果新增 `releaseBumps` 数组（不改变 kind/detail/undecidable），`4195`/`4259` 嵌套返回标 `releaseBumpNested:true`；③ 新增纯 helper `releaseBumpWindowOpen(resolvedCwd)`（`isProjectWorkspace` + `readFlow().ok` + `activeStages().some(s => W.has(s.phase))`，`W` 四相位闭集）与 `releaseBumpHitEligible(hit, {resolvedCwd, baseDir})` + 共用「仓库自身 release 脚本」realpath 校验（node 与 npm 共用：`realRoot=tryRealPath(resolvedCwd)`，`real=tryRealPath(...)` 归一后必须等于 `join(realRoot,'scripts','release.mjs')` 的字面归一，且 `findEnclosingProjectRoot(dirname(real))` 归一 === `realRoot`；pkg 另要求 `baseDir` 归一 === `resolvedCwd` 归一、`package.json.scripts.release` 恰为 `node scripts/release.mjs`（或 `./scripts/release.mjs`）、无 `prerelease`/`postrelease`）；④ hook 在 `release-bump` deny 分支前：`window && !nested && releaseBumps.length>0 && every(eligible) && isPlainSingleStatement(command) && !hasCommandSubstitution(command)` → `return allowShell('shell-release-bump-window', [])`；否则 `denyDecidable('shell-release-bump', 非窗口/不合格两支新文案, [])`；⑤ 更新相关注释与旧「只能由人在外部终端执行」注释/JSDoc；`release-publish` 分支判定与 reason 不动（可改其文案括注）。不改 `releaseAllowlistReason` 的真实 bump 返回 null、不改 `--dry-run` 路径、不改 `recordGuardAudit`/其它门。自测：`node --check dsh/lib/guard.js`（语法）。
- **S2 测试增改 + 定向自测**（owner：executor；写范围：**仅** `dsh/test/guard.js`、`test/core/guard-shell-gate.test.ts`）。内容（详见 REQ 计划 §5）：
  - `dsh/test/guard.js`：`releaseFixture(name, flow = planFlow)` 支持自定义 flow；新增 `releaseWindowFixture(name, {phases, packageJson})`；更新 A79.5/A84.1、A84.2 的拒绝文案断言（仍是 plan_review 非窗口，deny 结论不变）；新增 A89.1（四窗口相位 node allow + 审计 + 混合阶段）、A89.2（npm/pnpm/yarn/bun allow + 同形审计）、A89.3（非窗口全相位矩阵 + 空/单 done）、A89.4（窗口内安全负例：other/TEMP/`release.js`/链接/`node -r`/`bash -c`/复合语句 `&&`、`;`、`|`、`>`、`&`/其它脚本/npm workdir 子目录或他项目/package.json 不合规/`--prefix`/`-C`/`--silent`）、A89.5（窗口内 `--bump … --publish|--tag|--push|--commit-archive` 与 npm 透传 → `release-publish`/`shell-release-publish` 优先；普通 `npm run release -- --publish` 仍拒）。
  - `test/core/guard-shell-gate.test.ts`：`makeReleaseWorkspace(stages?)` 支持写活跃阶段；把 REQ-084 describe（747–825）改写为窗口语义（非窗口 deny + 新文案、窗口 allow + 审计、四相位、npm 正负例、窗口内 publish 优先、dry-run 仍 allow）；保留 389–400 与 410–536 不动。
  - 自测并回报原始回显/exit code：`node dsh/test/guard.js`（exit 0，尾部 `通过 X / Y` 且 X===Y；记录 220 + 新增数）、`npx vitest run test/core/guard-shell-gate.test.ts test/scripts/release.test.ts`（exit 0；release.test 预期零改动零红）、`npx vitest run test/core/dsh-guard-suite.test.ts`（exit 0）。任一新断言意外红/旧断言需超范围改动：停，回报 lead 裁决，不自行放宽。
- **S3 文档与模板文案同步**（owner：executor；写范围：**仅** `README.md`、`README.en.md`、`README.zh-CN.md`、`dsh/ADAPTER.md`、`docs/commands.md`、`docs/VERSIONS.md`（仅第 22 行现行句）、`src/core/templates.ts`（仅 31/59 行文本））。新口径统一表述：发布窗口 = 活跃阶段 ∈ {exec_running, review_passed, test_passed, archiving}；窗口内 agent 可执行仓库自身的 `node scripts/release.mjs --bump patch|minor|major … --confirm` 或项目根 `npm run release -- --bump …`（guard 写入审计 `reason=shell-release-bump-window`）；非窗口仍 deny `shell-release-bump`；`--dry-run` 预演一律可用；`--publish` / `--tag` / `--commit-archive` / `--push` 任何相位硬拒（发布走 push master → CI）；`scripts/release.mjs` 的 `<24h`、`--confirm`、`--reason` 等机制不变。`dsh/ADAPTER.md` 末尾目录前新增「v1.6.8：发布窗口内的克制发布（REQ-089）」现行口径节，并在 325、369–370 旁标「已被 REQ-089 取代」指针（历史记录保留）。**不写 1.6.8 发布条目、不改 CHANGELOG / docs/releases/** / 历史版本条目 / .openfeel 模板 / 版本字段**。自检：修改后的当前口径段 grep `只能由人在外部终端执行|真实 bump 由人|human in an external terminal|agents may only run` 零命中（历史文件除外）；`git diff --name-only` 范围核对。
- **S4 独立复核 + 反向验证**（owner：reviewer；**工作区只读，不写任何仓库文件**）。输入：S1–S3 的 diff、executor 自测回显。内容：① 逐条核对 REQ 计划 §2 行为矩阵与 §3 四项裁决（窗口闭集/`some`、publish 先判、node realpath 对字面期望、npm 项目根 + package.json + 无 pre/post、单条干净命令、嵌套标记、审计 reason/kind、两载体 dry-run 不变）；② 独立只读重跑 `node dsh/test/guard.js`、`npx vitest run test/core/guard-shell-gate.test.ts test/scripts/release.test.ts`；③ **反向验证在系统临时目录副本**（复制 `dsh/`，或在临时目录复制整仓并排除 `node_modules` / `.git` / `dist`；不得改工作区原文件；记录原文件 SHA-256 前后一致）逐个施加变异并跑副本的 `node <copy>/dsh/test/guard.js`，要求对应新增断言真红：R89-1 窗口判定恒 false（或删 exec_running）→ allow 用例红；R89-2 node 退化为 basename-only（去 realpath/cwd 比较）→ other/TEMP 用例红；R89-3 去掉 npm `baseDir===resolvedCwd` 或 `scripts.release` 校验 → npm 负例红；R89-4 去 `isPlainSingleStatement`/嵌套限制 → `&& rm`、`bash -c` 用例红；R89-5 把窗口放行提前到 publish 判定之前 → `--bump … --publish` 用例红；R89-6 恢复旧人物终端文案 → 文案断言红；R89-7 文档当前口径残留旧句 → 复核 fail；④ 范围与洁净核对：恰 REQ 计划 §4 的 10 个文件被改（加 `.openfeel/**` 运行态）；`scripts/release.mjs`、版本三文件、CHANGELOG、docs/releases/**、test/scripts/release.test.ts 零 diff。结论 pass/fail + blocking 清单回报 lead；fail 由 lead 决定退 executor 修复后重跑 S2/S3 相应门禁并重新复核。
- **S5 全门禁独立复跑**（owner：tester；只读工作区，仅允许测试自身临时产物/构建产物）。依次执行并记录 exit code 与关键回显（见「验收命令与退出码」）：`node dsh/test/guard.js`、`npx vitest run --maxWorkers=4`、`npx tsc --noEmit`、`node bin/openfeel.js lint i18n`、`node bin/openfeel.js flow health --json`。另只读执行 `git diff --name-only` / `git status --short` 核对范围、grep 旧文案残留。任一红不自行修，回报 lead；流程类告警只回报 lead 经 feel 流程处置，不手改 flow.json / status.md。
- **S6 收口**（owner：lead）。汇总 S1–S5 证据；如需同步 guard 对宿主生效说明（改动在 `dsh/lib/guard.js`，重启宿主后生效）写入 ADAPTER（S3 已含）；按流程记录 `feel_flow action=review_add`（rev）与 `feel_req action=review` / `verify`（REQ-089 `done` 需 review.result=pass 且 verification.result=pass）、`feel_stage verify`、`feel_dispatch action=finish`（d-0089 及各派发，summary 首行 `done:`/`failed:`/`blocked:`）；确认未真实发布、未改版本（1.6.7 仍在）、`<24h` 冷却未绕过；是否提交/归档由 lead 另行按流程处理。**1.6.8 的发布材料、真实 bump（窗口内由仓库 release 脚本执行）与 push/CI 发布属于后续发布阶段，不在本阶段。**

## 测试夹具与审计形态（钉死给 executor / reviewer）

- **活跃阶段夹具**：guard 只读 `<resolvedCwd>/.openfeel/flow.json` 的 `stages[*].phase`（`activeStages` = phase !== 'done'）。最小 flow：`{ "stages": { "v1-stage-1": { "phase": "exec_running" } }, "requirements": [] }`（guard 不要求 schemaVersion/log 等字段；vitest `makeWorkspace` 的 `{schemaVersion:1, stages:{}, requirements:[], log:[]}` 也可用）。多阶段：`stages: { 'v1-stage-1': {phase:'plan_pending'}, 'v1-stage-2': {phase:'exec_running'} }`。每个用例新建独立 mkdtemp 夹具目录，避免 `readFlow` 的 mtime+size 缓存与审计追加串行；`dsh/test/guard.js` 的 `project(name, flow)` 写 flow.json，`releaseFixture(name, flow = planFlow)` 扩展后可直接传 phase flow；vitest 的 `makeReleaseWorkspace(stages: string[] = [])` 用 `Object.fromEntries(stages.map((phase,i)=>['v1-stage-'+(i+1),{phase}]))`。npm 载体夹具须在项目根写 `package.json`：`{ "name": "fixture", "version": "1.0.0", "scripts": { "release": "node scripts/release.mjs" } }`；负例分别删 package.json / 改 `scripts.release`（`node other/release.mjs`、`node scripts/release.mjs --publish`、带额外参数）/ 加 `"prerelease": "node evil.mjs"` 或 `"postrelease"`。TEMP 负例：`mkdtempSync(join(tmpdir(),'openfeel-a89-'))` 写同名 `release.mjs`，用其绝对路径调用。链接负例用 `symlinkSync`（Windows 无权限则 `junction`），创建失败时该子断言条件跳过并在注释说明，不替代 (a)(b)(c) 恒可跑负例。`shellExec('bash', cwd, cmd, workdir)` 第 4 参可传子目录/另一项目根测试 npm 上下文。无 `--dry-run` 的真实 bump 测试**只调 guard 判定**，不要真的执行 `node scripts/release.mjs`（夹具脚本正文本身是假的 publish 文本）。
- **allow 审计（窗口内，node 与 npm 同形）**：`event:'guard_allow'`、`decision:'allow'`、`reason:'shell-release-bump-window'`、`kind:'release-bump'`、`phase:'v1-stage-1=exec_running'`（或混合阶段全串）、`paths:[]`、`command` 为截断原命令、`cwdSource`、`time`；**无 `detail`**。`lastDecision` 也为 allow / `shell-release-bump-window`。断言 `row.detail?.reason` 不是 `release-bump-allowlisted` / `release-dry-run-allowlisted`。
- **deny 审计（非窗口或窗口内不合格）**：`event:'guard_deny'`、`decision:'deny'`、`reason:'shell-release-bump'`、`kind:'release-bump'`、同上 `phase`/`paths:[]`/`command`。非窗口文案含「当前不在发布窗口」与四相位串 `exec_running / review_passed / test_passed / archiving`；窗口内不合格文案含「发布窗口内只允许」与「仓库自身」。守卫 `OPENFEEL_SHELL_GATE=warn` 下降级时仍 `event:'guard_shell_downgraded'`/`decision:'warn'`/同 reason（既有机制不变）。审计与 lastDecision 由 `allowShell` / `denyDecidable` 既有闭包写入，不新增事件名或 schema 字段。
- **publish 拒绝**：任何相位 `event:'guard_deny'`/`decision:'deny'`/`kind:'release-publish'`/`reason:'shell-release-publish'`（即使同句含 `--bump … --confirm`）。
- **预演（node）**：`event:'guard_shell_unresolved'`/`decision:'warn'`/`kind:'undecidable'`/`detail.reason:'release-bump-allowlisted'|'release-dry-run-allowlisted'`（与窗口无关）；npm 预演仍既有 class4 路径（`reason` 非 `shell-release-bump`，不出现窗口 reason）。

## 允许写范围（owner 矩阵）

| 步骤 | owner | 允许写 | 禁止 |
|---|---|---|---|
| S0 计划 | planner | `.openfeel/plan/reqs/REQ-089.plan.md`、`.openfeel/plan/v1/stage-145/plan.md` | 任何源码/测试/文档/状态文件；git 操作 |
| S1 guard | executor | 仅 `dsh/lib/guard.js` | 其它任何文件（测试、文档、release.mjs、版本文件、`.openfeel/**`） |
| S2 测试 | executor | 仅 `dsh/test/guard.js`、`test/core/guard-shell-gate.test.ts` | 源码、文档、`test/scripts/release.test.ts`、`.openfeel/**`；执行真实 bump / git 操作 |
| S3 文档 | executor | 仅 `README.md`、`README.en.md`、`README.zh-CN.md`、`dsh/ADAPTER.md`、`docs/commands.md`、`docs/VERSIONS.md`（22 行）、`src/core/templates.ts`（31/59 行） | CHANGELOG、`docs/releases/**`、VERSIONS 历史条目、`.openfeel/**`、版本三文件、其它 src/test |
| S4 复核 | reviewer | 工作区只读；仅系统临时目录副本内变异 | 改工作区任何文件；自我审查当独立证据；以跳过/放宽断言换绿 |
| S5 门禁 | tester | 只读复跑（测试自身临时产物除外） | 改源码/测试/文档/版本/`.openfeel/**`；失败后自行修 |
| S6 收口 | lead | `.openfeel/**` 仅经 `feel_*`/官方流程；另定是否提交 | 手改 flow.json/status.md；真实 bump/publish/push；把 1.6.8 发布条目写进本阶段 |

- 合计允许改动的受控文件 **10 个**（guard.js、2 个测试文件、6 个现有文档/说明文件、templates.ts 文案）；`scripts/release.mjs`、`package.json`、`dsh/package.json`、`package-lock.json`、`CHANGELOG.md`、`docs/releases/**`、`test/scripts/release.test.ts` 零改动。若某文件在实施中证明无需改动（如 templates.ts 被 lead 否决），以更小集合为准并记录偏差。

## 验收命令与退出码

| 命令 | 期望退出码 / 判据 |
|---|---|
| `node --check dsh/lib/guard.js` | exit 0（S1 语法自检） |
| `node dsh/test/guard.js` | exit 0；尾部 `通过 X / Y` 且 X === Y；X = 220 + 新增 A89 条数（实测记录） |
| `npx vitest run --maxWorkers=4` | exit 0；全部文件/用例通过，记录实测文件/用例数；含 `dsh-guard-suite`（子进程跑 guard.js，timeout 110s，须等完） |
| `npx tsc --noEmit` | exit 0（`src/core/templates.ts` 仅改字符串字面量，仍应通过） |
| `node bin/openfeel.js lint i18n` | exit 0（记录实测键数） |
| `node bin/openfeel.js flow health --json` | exit 0；健康项全 pass；流程告警回报 lead |
| 定向：`npx vitest run test/core/guard-shell-gate.test.ts test/scripts/release.test.ts test/core/dsh-guard-suite.test.ts` | exit 0 |
| 只读范围：`git diff --name-only` + `git status --short` | 受控文件恰 §允许清单的 10 个（±已记录偏差）；版本三文件 / `scripts/release.mjs` / `CHANGELOG.md` / `docs/releases/**` / `test/scripts/release.test.ts` 零 diff；`.openfeel/**` 运行态不入受控改动 |
| 只读残留 grep（README*、ADAPTER、commands、VERSIONS 第 22 行、templates.ts） | `只能由人在外部终端执行|真实 bump 由人|human in an external terminal|agents may only run` 在现行口径段零命中（历史 CHANGELOG / 旧 release notes / VERSIONS 历史条目不算） |
| 反向变异（reviewer 临时副本） | R89-1…R89-7 逐条真红（见 S4）；工作区文件哈希前后一致 |
| 环境注意 | 沙箱 EPERM / Windows 链接权限只影响该环境子用例，不降断言标准、不绕过；`<24h` 冷却仍在，**不执行**真实 bump / 发布（只读预演 `node scripts/release.mjs --dry-run --bump patch` 可用于核对基线，不是本阶段验收必需） |

## 风险与止损

- **放行面过宽（最高）**：窗口判定被写成「有任意阶段」、npm 不校验项目根/`package.json`、复合语句后半段写命令被顺带放行、publish flag 被 bump 分支吞掉、`node -r` 预加载/`bash -c` 间接执行进入窗口。止损：四相位闭集 + `some`；`isPlainSingleStatement && !hasCommandSubstitution`；全部命中段 `every` 合格；嵌套标记；node 对字面期望路径 realpath 比较；npm 要求 baseDir=项目根 + `scripts.release` 恰为仓库自身 + 无 pre/post；publish 在分类器先判。A89.4/A89.5 负例矩阵与 vitest 用例钉死，任一反例红即停。
- **真实 bump 被放行后仍被脚本拒**（缺 `--confirm`/`--reason`、`<24h` 冷却、no-op）：属预期克制，guard 不重复判；agent 不得绕过脚本手改版本字段；窗口内测试只调 guard，不实跑夹具脚本。1.6.8 发布要等 `<24h` 窗口。
- **旧断言/文案失配**：只允许更新与真实 bump 直接相关的旧断言（A79.5/A84.1、A84.2、vitest REQ-084 describe）及旧人物终端文案；其它既有断言（A72.x、A81.x、发布参数、白名单）零改动；`test/scripts/release.test.ts` 预期零改动，若红灯先判环境/回归并回报 lead。
- **范围蔓延**：`src/core/templates.ts` 是源码内模板文案，若 lead 认为超出「文档」范围则不改并在 S6 记录；不顺手改 history / 版本 / release.mjs / 其它门。
- **回滚**：改动集中、可整体 revert；release.mjs 与版本字段未动、未发布，回滚零数据影响。guard 改动需重启宿主生效。
- **停止条件**：实际基线与「前置事实」不符（guard 套件非 220/220、release.mjs 已变、阶段/需求状态与预期不符）、出现计划外文件需改、reviewer 判 blocking 且归属/范围不清、任一全门禁红 → 停，回报 lead 裁决，不自行变更范围或版本。

## 不做清单

- 不改 `scripts/release.mjs`；不执行真实 bump、`git push`、`npm publish`、打 tag、写 1.6.8 发布条目；不动版本字段与 lock。
- 不改 `CHANGELOG.md`、`docs/releases/**`、`docs/VERSIONS.md` 历史条目、`docs/commands.md` 中与 bump 窗口无关的 release/发布参数/六步链语义、`.openfeel/**` 内模板与状态。
- 不放宽 `--publish` / `--tag` / `--commit-archive` / `--push` 的任何相位拒绝；不改普通 `git push origin master`、git 整树、chore、openfeel-write、版本号手改、受保护路径等其它门禁；不新增工具/CLI 子命令/事件名/审计 schema 字段；不改 `test/scripts/release.test.ts` 与其它不相关测试。
- 不手改 `flow.json` / `status.md` / 台账；不做 git 提交/归档（由 lead 决定）；不把本阶段写成 1.6.8 已发布。

## 偏差与回写

- 2026-12-19 · 阶段级计划建立（REQ-089-STAGE-PLAN / d-0089；依据 `.openfeel/plan/reqs/REQ-089.plan.md`）。
- 实际回显（guard 套件 X/Y、vitest 文件/用例数、i18n 键数、flow health 结论、reviewer 反向变异逐条结果、发现并确认的偏差）由 executor / reviewer / tester 回报 lead，lead 或授权者在本节追加「执行记录」，不修改上文计划正文。
- 若实施中发现某条矩阵场景或夹具细节与本计划不符（如某形态实际被归为它类、链接权限不可用），以「不降低安全边界」为原则由 lead 裁决更新计划并留痕，不静默跳过。
