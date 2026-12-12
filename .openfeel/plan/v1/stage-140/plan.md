# v1.6.7-stage-140 计划（REQ-078：archive delete）

> 来源：REQ-078（用户已定边界）。本阶段只做一件事：给误归档的版本分片一个正规删除入口。版本口径 v1.6.7，阶段内不改 `package.json`。

## 目标

让误归档的版本可以被一条命令删干净：`openfeel archive delete <version>` 删除 `.openfeel/flow-archive/<version>.json` 分片、从 `flow.json.meta.archived_versions` 移除该版本、并在 flow 日志记一条 `archive_delete`；配套 `feel_archive action=delete`。四类硬拒绝全部 exit 1 零写盘，`--dry-run` 只读预览，`--confirm <token>` 破坏性确认，`--json` 新增第 54 个成功出口。

## 任务拆解

1. 码表：`src/core/errors.ts` 增 `ARCHIVE_NOT_FOUND` / `ARCHIVE_STAGE_UNFINISHED` / `ARCHIVE_BLOCKING_REVIEW` / `ARCHIVE_STAGE_ACTIVE` 四码与四行表项（22 → 26），同步 `test/cli/error-envelope.test.ts`。
2. 引擎：`src/core/flow-archive/archive-ops.ts` 增 `deleteArchiveFile`（复用归档锁 `flow-archive` 与 `getArchiveFilePath` 路径单点）与 `removeArchivedVersion`（纯内存，持久化交 `FlowManager.save()` 的原子写 + `.bak`）；新增 `archive-delete.ts` 的 `evaluateArchiveDelete`；`grouping.ts` 抽出 `isBlockingOpenReview` 单点谓词。
3. 命令：`src/commands/archive.ts` 在 `archive` 命令下挂 `delete <version>`，写序「先 save 索引与日志、后删分片」；`zh-CN.ts` / `en.ts` 的 archive 域同步加键。
4. 契约与文档：`docs/json-contract.md` 新增出口 #54（4 键 + 末位条件键 `reason`）、错误码 +4、计数 54/55、新增 §17.7；`docs/commands.md` 同步命令表与出口一览。
5. 适配器：`dsh/lib/tools/index.js` 的 `feel_archive` 加 `delete` action 与 `confirm` 参数（工具数仍 15）；`dsh/test/contract.js` 补断言。
6. 测试：CLI 13 例（dry-run 哈希零写盘、四条拒绝、需求软门、孤儿分片、成功路径、选项位置）、引擎单测、JSON 契约 #54、error-envelope 行数。
7. 反证：四条拒绝判定各做一次「判定改恒假 → 用例必须红」的变异实验（实验代码不提交），恢复后全绿。
8. 回归：全量 `npm test`、`node bin/openfeel.js lint i18n`、build/tsc、`node dsh/test/contract.js`。

## 验收

- `npx vitest run test/commands/archive.test.ts test/cli/json-contract.test.ts` → exit 0。
- `npx vitest run` 全量 → exit 0。
- `node bin/openfeel.js lint i18n` → exit 0（zh/en 键集一致）。
- 副本项目上 `archive delete v1.7.0 --confirm v1.7.0 --dry-run --json` 前后 `flow.json` sha256 相等（零写盘证明）；去掉 `--dry-run` 后分片消失、`meta.archived_versions` 少一项、日志末条为 `archive_delete`。
- `node dsh/test/contract.js` → exit 0，且工具数仍 15。
- `docs/json-contract.md` 计数为 54 成功出口 / 55 注册选项、错误码表 26 行。

## 不做清单

- 不改 create（`flow archive <version>`）语义，不动已冻结出口 #8 / #9 / #10。
- 不给 `flow archive list --json` 加新键，不新增 DSH 工具。
- 不碰 `.openfeel/checkpoints/**`，不改 `flow.json` 结构（只改 `meta.archived_versions` 的值）。
- 不处理「分片不可解析（损坏）」的删除：与 `ARCHIVE_NOT_FOUND` 同码拒绝，损坏清理另立需求。
- 不加 preflight 门，不改相位机、REV 语义与需求状态机。
- 本阶段不改版本号，不写 README / VERSIONS / GETTING_STARTED 的发布叙事（发布批次统一）。

## 记录

为什么要这个功能：本仓存在一个幽灵版本 **v1.7.0**——`.openfeel/flow-archive/v1.7.0.json`（1 个 done 阶段 `v1.7.0-stage-133`、1 条 resolved REV、9 条日志、0 需求）、`flow.json.meta.archived_versions` 里的 `v1.7.0`、以及一条 `archive_flow_version` 日志都在，但 `package.json` 从未到过 1.7.0；CHANGELOG 明确写着「`v1.7.0` 在 `flow-archive` 有归档但 CHANGELOG 无对应条目，属历史误归档，本次不追溯」。

由来：stage-133 立项时版本号曾定到 `v1.7.0`（随后回落，历史阶段 ID `v1.7.0-stage-133` 保留），stage-139 又被误标 `v1.8.0-stage-139`，构成「版本预支」的连锁误判。后果：`v1.7.0` 会出现在 `flow archive list`、dashboard 的 `releases.archived` 与需求版本视图里，成为一个不存在的发布；而清理它只能手改受 guard 保护的 `flow.json`（`dsh/lib/guard.js:841` 明确 `flow-archive/**` 只能用 `feel_archive action=create / show`），agent 没有正规路径，只能绕过治理。

本阶段交付命令与测试后，同类误归档可用 `archive delete vX.Y.Z --confirm vX.Y.Z` 收口；`v1.7.0` 作为首个真实用例在副本上演练，是否真删由用户在清理批次决定，本阶段不代删。
