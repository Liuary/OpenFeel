# OpenFeel 交接文档（新会话必读）

这是给新会话的交接文档：新会话看不到此前会话历史，请先读本文件再动手。

## 1. 现状（2026-12-16）

| 项 | 状态 |
|---|---|
| 版本 | **1.6.6** 已发布：npm `openfeel@1.6.6` 与 `openfeel-dsh@1.6.6` |
| Git | `master == origin/master`，HEAD `ab20eb1c` |
| 本机 | 全局 openfeel 与 4 个 DSH profile（desktop/web/headless/acp）均为 1.6.6 |
| 宿主 | 已重启，adapter `loaded_hash` = `8ec3e7a2f73062fc49cf9c6e3ed721a57a044f45fa7a54b6a58478ca1d100d92`（与仓库 `dsh/lib/` 一致） |

测试基线：

| 命令 | 结果 |
|---|---|
| `node dsh/test/guard.js` | 220/220 |
| `npx vitest run --maxWorkers=4` | 115 文件 / 2877 用例；已知负载 flake：`test/core/update.test.ts` 两条 5s 超时（单跑 59/59 绿） |
| `node bin/openfeel.js lint i18n` | 1386 键 |

流程状态：

- 活跃阶段 `v1.6.10-stage-143`，相位 `exec_running`。
- 关联 REQ-082..086 全部 done（未归档）。
- **REQ-087 已创建**（draft，尚未认领、无 plan），同样关联该阶段。

`flow-archive` 分片现状（共 4 阶段 / 7 需求）：

| 分片 | 含阶段 | 含需求 |
|---|---|---|
| `v1.6.6.json` | `v1.6.6-stage-139` | REQ-075/076/077 |
| `v1.6.7.json` | `stage-140` | REQ-078 |
| `v1.6.8.json` | `stage-141` | REQ-079/080 |
| `v1.6.9.json` | `stage-142` | REQ-081 |

- `meta.archived_versions` 尾部仍是 `v1.6.6, v1.6.7, v1.6.8, v1.6.9`。
- v1.6.7–1.6.9 是**未 push、未发布**的本地中间版本；CHANGELOG/VERSIONS/npm 都已收敛为 1.6.6，只剩这些分片未清。
- 活跃阶段名 `v1.6.10-stage-143` 是收敛前留下的历史名字（版本线已是 1.6.6），**不算发布版本**。

## 2. 下一位接手要做的事

### REQ-087：`archive merge` 能力 + 清理分片

（需求正文 `.openfeel/requirements/REQ-087.md`，draft，无 plan）

- 新增 CLI：`openfeel archive merge <from...> --into <version>`（或等价）。
- 新增工具：`feel_archive action=merge`（工具数仍 15）。
- `--dry-run` 零写盘；`--json` 新出口。
- 合并 stages/requirements/reviews/log 进目标分片；更新 `meta.archived_versions`（去掉被并版本）；删除 from 分片；记 flow log `archive_merge`。
- 拒绝：into 不存在 / from 不存在 / from==into / 分片损坏 / stage 或 requirement ID 冲突。
- 实际执行：把本仓 v1.6.7/8/9 并入 v1.6.6（合并后 4 阶段 / 7 需求，REQ-075..081 记录不丢，step 名保留历史名）；`flow health` 全 pass。
- 另需处理：活跃阶段 `v1.6.10-stage-143` 的收口/归档（REQ-082..086）——见下。

### 流程提示

- 新会话先 `feel_status` / `feel_next`。
- 给 REQ-087 写 plan（`.openfeel/plan/reqs/REQ-087.plan.md`）→ `claim` → 派 executor → 独立 reviewer → `complete`。
- 之后按 Feel 流程收口阶段（review_passed → archiving → verify → done）与归档。

## 3. 硬约束 / 机制备忘

- **agent 不能 bump 版本**：`node scripts/release.mjs --bump patch --confirm` 与 `npm run release -- --bump … --confirm` 都被 guard deny。agent 只能 `node scripts/release.mjs --dry-run --bump patch`。真实 bump 由**用户外部终端**执行；`<24h` 再发 patch 硬拒（`--confirm-twice` 已废弃）。
- 发版流程：改版本 → 人工跑 `node scripts/release.mjs --bump patch --confirm` → `git push` → CI（Node 20/22 build-and-test + publish，版本不同才 npm publish）。不要 push 前自己 bump。
- guard：`openfeel` 写子命令在 agent shell 一律 deny → 用 `feel_*`。
- `flow-archive/**` 是保护路径，只能通过 `feel_archive`（当前 action：list/show/create/delete/stage_summary；merge 需新增）。
- `archive <stage>` 阶段摘要判写（会写 log），改用 `feel_archive stage_summary`。
- 独立复核要求：每批要有独立 reviewer，并做反向验证（改坏→真红）。
- 关键命令：
  - `node dsh/test/guard.js`
  - `npx vitest run --maxWorkers=4`
  - `node bin/openfeel.js lint i18n`
  - `node bin/openfeel.js flow health --json`

## 4. 已完成工作（背景，勿重做）

1. 「流程税」改造 B1–B4（`fast` 真正生效 / 收口幂等与可重放证据 / 计划门收窄 / 守卫降噪 / 影响面回归 `test plan` / 收口不覆盖独立复核证据）——REQ-075..077。
2. `archive delete`（出口 #54 + `feel_archive action=delete`，并用它删了误归档的 v1.7.0）——REQ-078。
3. guard 与写路径口径统一：openfeel 写子命令判定、`--check` 语义、release 白名单、`--publish` 8 相位硬拒、`requiresCli` 写入与校验——REQ-079；修 B3 引入的第 4 类回归 + 两个静默洞（`$()`/反引号、PS `@()`）——REQ-080；release 白名单容忍重定向/只读管道、分组符归一化——REQ-081。
4. 只读白名单补漏（`flow archive list/show`、`lint fill`、`dashboard --json`、`flow health --fix`）+ `npx -p/--package` 绕面修复——REQ-082；`req plan --text/--file` + `feel_req action=plan` + 文档通道声明——REQ-083。
5. **版本线收敛**：4 天连发 4 个 patch（1.6.6–1.6.9）被用户叫停；倒序 revert 4 个发布提交、合并为单次 **1.6.6** 发布；**发布闸硬化**：agent 只能 `--dry-run`、真实 bump 由人在外部终端执行、`<24h` 再发 patch 硬拒（`--confirm-twice` 废弃）——REQ-084；文档旧版本标签收敛——REQ-085。
6. CI 首次失败（Linux/Node20 的 2 个跨平台测试 + 干净环境 identity stderr）→ 修复后 push，CI 绿，npm 发布 1.6.6——REQ-086。
7. 本机全局 `npm i -g openfeel@1.6.6` 更新到与 npm 一致，用户重启宿主并验证 loaded_hash。

## 5. 关键文件索引

- 需求正文：`.openfeel/requirements/REQ-075.md` … `REQ-087.md`；计划：`.openfeel/plan/reqs/REQ-*.plan.md`（REQ-087 还没有）。
- 发布：`CHANGELOG.md` 顶部 `## [1.6.6] - 2026-12-15`；`docs/releases/v1.6.6.md`；`docs/VERSIONS.md`。
- 设计与扫描：`.openfeel/tmp/fast-tax/01-思路.md`（V4-Pro 设计）、`02-方案.md`（planner 施工方案）、`.openfeel/tmp/scan/guard-write-paths.md`（写路径扫描报告）。
- 台账：`.openfeel/dev/dispatch.jsonl`（派发记录 d-00xx）、`.openfeel/dev/guard-state.json`。
- 操作注意事项：`git revert`/整树 git 写要求 `.openfeel/**` 干净（guard `shell-git-whole-tree-dirty`），可 `git add -A .openfeel && git commit` 书账后再做；`.openfeel` 运行态不要和代码混提交（除非是书账提交）。

## 6. 已登记 backlog（非阻塞，别顺手改）

- `test/core/update.test.ts` 的 2 条 5s 超时在并行负载下 flake（单跑绿）。
- `git checkout -- .` 在 exec_running 下仍 allow（既有）。
- `grep node …` 裸词误判写特征。
- `Get-Content a | Out-File NUL` 按写类。
- 阶段名 `v1.6.10-stage-143` 与版本线不一致（历史遗留）。
