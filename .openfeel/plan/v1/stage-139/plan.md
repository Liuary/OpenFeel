# v1.6.6-stage-139 计划（v1.6.6 批次：B1—B4 流程税改造）

> 来源：REQ-075（B1）、REQ-076（B2）、REQ-077（B3），以及未立需求的 B4。四批代码已全部落地并合并，本阶段不承担新的功能实现，只作为版本容器与归档载体。
> 角色：本阶段不再派发执行相位；planner 只交付本文件，归档由 openfeel-archiver 完成。

## 目标

本阶段承载 v1.6.6 批次的流程税改造，主题是让 fast 真正生效、让收口证据可重放、让守卫与回报降噪：模式裁决顺序反转（需求级优先于 status.md）、`req complete` 幂等且验证证据必须是真跑过的命令、`STAGE_PLAN_GATE` 只看本阶段关联需求、guard 的 `undecidable` 默认静默、影响面回归选择与派发回报首行判定。代码已于原阶段完成后合并，因此本阶段不存在待实现的功能，作用是把这四批变更收进一个版本文档容器，按 v1.6.6 走完剩余相位并归档；版本号只在发布时提升，阶段内不改 `package.json`。

## 操作方案

- B1（REQ-075）：把 `src/core/flow-manager.ts` 的 `resolveStageWorkflowMode` 裁决顺序反转为 `req.workflow_mode > status.md > config.yaml > builtin`，修掉 status.md 恒压需求级模式的缺陷，使 fast 转移表真正可达；`req add` 缺省时播种解析值。附带修 `stage status --json` 的键映射（`工作流模式` 优先，缺失才回退 `工作模式`）。提交 `1d01f8b3`、`087566b6`。
- B2（REQ-076）：`req complete` 幂等——同载荷重放返回 `changed:false` 且 exit 0，异载荷返回 `REQ_ALREADY_DONE` 且零写盘；`req verify/complete --command <cmd>` 真跑命令并落 `{command, exitCode, digest}`，失败拒绝记录 pass；`STAGE_PLAN_GATE` 扫描域收窄到本阶段关联需求；新增 `flow advance --dry-run` 预演门禁。提交 `c2a48732`、`c952728b`。
- B3（REQ-077）：B3a 让 guard 的 `undecidable` 默认静默（不落审计、不写 stderr），只保留 deny/写类 mutation 与计数汇总；派发台账 `closing.summary` 强制首行判定词；提供工具计数开关。B3b 新增 `openfeel test plan --json`，按影响面映射给出应跑测试集，未命中时 `fallbackFull:true` 兜底。独立复核发现解释器脚本写操作漏审计（`d-0029` 判 FAIL），由 `e27387f8` 补写特征表与用例后收口。提交 `0fd4dbae`、`5718212d`、`e27387f8`。
- B4（未立需求）：`req complete` 不再覆盖既有的 `review` / `verification` 条件记录，独立复核证据在收口后仍可读。提交 `8dd74adb`。

验证口径（本批次执行记录）：`npx vitest run --maxWorkers=4` 全绿，114 个文件 / 2806 个用例；`node bin/openfeel.js lint i18n` 退出码 0，1366 键一致（本次已复跑确认）；`src/core/pipeline-schema.ts` 的 15 相位枚举未增删；`package.json` 版本仍为 1.6.5，未被本批次提前改动。

## 批次顺序与门

B1 → B2 → B3a → B3b → B4 只能串行：B1 与 B2 都改 `src/core/flow-manager.ts` 的模式解析与计划门调用面，同一函数族并行必然冲突；B2 的命令级证据与 `STAGE_PLAN_GATE` 收窄都建立在 B1 落定的需求级 `workflow_mode` 之上，度量口径依赖 B1 先成形；B3b 的 `test plan --json` 影响面映射要引用 B1/B2 新增的测试文件，需等文件定名；B4 的 `complete` 保留逻辑压在 B2 已改写的收口路径上，必须最后收尾，否则会被 B2 的幂等分支绕过。

本阶段不再有新的执行相位：四批 diff 已在原阶段跑完 exec/review/test 并合并，这里只剩计划门与归档门。进入 `exec_running` 前仍受 `STAGE_PLAN_GATE` 约束（本文件非空壳即满足）；`archiving → done` 由 `feel_stage action=verify` 的 pass 结论加上关联需求全部 done 共同把关，由于本阶段没有关联需求，done 门按空集合处理，归档时以 `target_version=v1.6.6` 归入 v1.6.6 分片。

## 记录与偏差

1. 原阶段误标为 `v1.8.0-stage-139`（版本号预支），已按用户裁定删除并重建为 `v1.6.6-stage-139`。本文件是重建后的计划，版本口径一律以 v1.6.6 为准，原阶段的空白计划不保留。
2. REQ-075 / REQ-076 / REQ-077 已是终态 `done`，按引擎规则无法 `link` 到重建后的新阶段，`flow.json` 中 `stages['v1.6.6-stage-139'].requirements` 因此为空数组，三条需求与阶段的关联**事实上不存在**，本计划不把它写成已关联。三条需求的 `target_version` 均为 `v1.6.6`，版本归档时按该字段归入 v1.6.6 分片，归档判据不依赖阶段关联。
3. 三条需求的 `review` / `verification` 记录在旧 `complete` 实现下被覆盖成了自审结论（B4 已修此行为，后续收口不再覆盖独立复核证据）。原始独立复核结论可从 `.openfeel/dev/dispatch.jsonl` 复读：`d-0023`（REQ-075，PASS）、`d-0026`（REQ-076，PASS）、`d-0029`（REQ-077，FAIL→整改，由 `e27387f8` 收口）。
