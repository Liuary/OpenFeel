# v1.6.10-stage-143 计划：guard 只读白名单漏项 + feel_req 补 plan 入口与文档通道声明

## 目标

本阶段交付两条需求：REQ-082 修 guard 的四处只读误判（`flow archive list`/`flow archive show`、`lint fill`、`dashboard --json`、`flow health --fix` 的假目标与相位漂移），写形态与 `shellGate` 默认档零放宽；REQ-083 给 `dsh/lib/tools/index.js` 的 `feel_req` 补 `action=plan`（`id` + `text`/`file` 二选一 + 可选 `force`，工具数仍 15），并同批扩展 CLI `req plan --text|--file` 的内容写入与写实校验，同时修 README / docs/commands.md / dsh/ADAPTER.md 的通道声明与陈旧口径。版本只在发布窗口动，本阶段不改 `package.json` 版本号。

## 前置事实（锚点以实际为准）

- guard 判定单点：`dsh/lib/guard.js` `isOpenFeelWriteInvocation` 约 :2617-2660；`OPENFEEL_BARE_WRITE_VERBS` :1285；`OPENFEEL_READONLY_SUBCOMMANDS` :1292-1305；`parseFormatterWrite` :3077-3089 在 `analyzeShellStatement` :3689 被调用；语句级 `matchOpenFeelWrite` 在 `classifyShellCommand` :3830-3832 先返回。
- CLI 现状：`src/commands/req.ts:1977-2080` 的 `req plan <id>` 仅支持 `--force`/`--json`，只调用 `writeRequirementPlanSkeleton`（`src/core/req/plan-file.ts:285-311`）生成骨架，无 `text`/`file` 入口；REQ-083 验收要求支持 text/file，故 T3 必须新增内容写入原语与 CLI 选项。
- 适配器现状：`dsh/lib/tools/index.js` 的 `feel_req` 在 :1124 定义、动作枚举 :1129，无 `plan` action；工具数组 :2294-2312 保持 15 项。
- 文档现状：`dsh/ADAPTER.md:241` 写「暂无 action=plan」；:94、:185 出现错误的 `v1.8.0`；:382 的 guard 计数为 198（实测基线 212）；`docs/commands.md:1208` 的 `dev sync` 未区分通道；`dsh/README.md:165`、`dsh/ACTION-GUIDE.md:46` 同样写着「暂无 action=plan」。

## 串行顺序

- S0 计划：三份计划文件落盘（stage-143 plan + REQ-082 + REQ-083），阶段 plan 相位通过后进入执行。
- S1 REQ-082：改 `dsh/lib/guard.js` + 更新/新增 `dsh/test/guard.js` A79.1 与 A82.1—A82.4 + `test/core/guard-shell-gate.test.ts` 镜像用例；跑 `node dsh/test/guard.js` 得到最终总数（基线 212 加 4 = 预期 216）。
- S2 REQ-083 CLI：改 `src/core/req/plan-file.ts`、`src/commands/req.ts`、相关测试与 docs/commands.md 的 req plan 段；`npx tsc --noEmit` 与相关 vitest 绿。
- S3 REQ-083 适配器：改 `dsh/lib/tools/index.js`，补 `dsh/test/contract.js` 与 `dsh/test/verify.js` 用例；确认 `tools.length===15`。
- S4 REQ-083 文档收尾（必须在 S1 之后）：README.md、docs/commands.md 顶部通道声明、dev sync 注记、release 示例 PowerShell 尾、ADAPTER:241/:94/:185/:382 与 dsh/README.md:165、dsh/ACTION-GUIDE.md:46；ADAPTER:382 填 S1 实测总数。
- S5 集成验证：`npx tsc --noEmit` → `node dsh/test/guard.js` → `node dsh/test/contract.js` → `node dsh/test/verify.js` → `npm test`（含 dsh-guard-suite 与 guard-shell-gate 等 vitest 文件）→ `node bin/openfeel.js lint i18n`（若新增 i18n 键才需要，本阶段预期零新增）。

## 并行性

- 两需求主源文件与测试文件零重叠：REQ-082 只碰 `dsh/lib/guard.js`、`dsh/test/guard.js`、`test/core/guard-shell-gate.test.ts`；REQ-083 只碰 `src/commands/req.ts`、`src/core/req/plan-file.ts`、`dsh/lib/tools/index.js`、`dsh/test/contract.js`、`dsh/test/verify.js`、CLI 测试与文档。S1 与 S2/S3 可由两个 executor 并行开发与各自单测。
- 唯一串行约束是 S4：ADAPTER:382 的 guard 计数取决于 S1 新增用例后的实测总数，且 ADAPTER 文档只由 REQ-083 改；因此文档收尾与全量验证必须在 S1 完成后串行执行，不得在并行分支里写死 212。

## 验收命令与退出码

- `node dsh/test/guard.js`：期望 exit 0，通过数 216 / 216（以 S1 实测为准，不得低于 212 且 A79.1 之外旧断言不变）。
- `node dsh/test/contract.js`：期望 exit 0（含 `feel_req.action` 含 `plan`、`force` 为 boolean、工具数 15）。
- `node dsh/test/verify.js`：期望 exit 0（含 feel_req plan 成功/失败零写盘用例）。
- `npx vitest run`：期望 exit 0；`npx tsc --noEmit`：期望 exit 0；`node dsh/test/preflight.js`：期望 exit 0。
- 负例：`node bin/openfeel.js req plan <id> --text <不实计划> --json` 期望 exit 1 且计划文件字节不变；`openfeel flow health --fix` 在 plan_review/exec_running 下 guard 均 deny（shell-openfeel-write），期望 exit 0 的测试断言全部成立。

## 风险与止损

- 只读误判与写形态漏放：写矩阵 + 反向真红（见两份需求计划 T6/T7），任何写形态被放行即回滚对应分支。
- 文档计数竞态：并行时 S4 必须等 S1 最终计数；若来不及等，先不写死数字并以 REV 记录，禁止臆填。
- CLI 范围风险：REQ-083 新增 `writeRequirementPlanContent` 与 `req plan --text|--file` 属于验收必需件（现有 CLI 无内容通道），若评审否决需登记 blocking REV，不能以「只加适配器」交差。
- 版本纪律：本阶段不 bump 版本、不发版、不连发补丁；发布由后续归档/发布窗口收口。

## 不做清单

- 不改 `shellGate` 默认档（`dsh/cordis.patch.yml` 保持注释）、不放宽发布参数硬拒、不动 `chore` 人类通道。
- 不新增工具、不新增 CLI 子命令出口、不改 `req plan` 无内容时的骨架行为、不改出口 #50 既有成功/失败 JSON 契约。
- 不修与本次直接证伪无关的历史文档计数（`dsh/README.md:312/320`、`dsh/ACTION-GUIDE.md:79` 留作日期快照）。

## 偏差与回写

- 2026-12-15 · 计划建立（REQ-082 / REQ-083）
- REQ-083 的 CLI 内容写入扩展已按需求验收「支持 text 或 file」与现有 `req plan` 仅生成骨架的事实在计划中登记为必要件；执行时若发现另有等价既有入口，须先回报再改计划。
- 若 S1 新增用例数不是 4 或测试计数不同，以 `node dsh/test/guard.js` 实测输出回写 ADAPTER:382 与本计划验收数值。
