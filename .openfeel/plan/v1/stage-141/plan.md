# v1.6.8-stage-141 计划（guard 写路径口径统一：REQ-079）

> 基点 HEAD `039d0fc3`（1.6.7）。本阶段是 v1.6.8 的容器，承担 REQ-079 一项需求；行号均为 HEAD 实测，执行时以实际为准。
> 需求级计划：`.openfeel/plan/reqs/REQ-079.plan.md`（判定表、改动清单、反向验证、风险止损、验收命令全在该文件，本文件不重复，只定阶段顺序、拆分与门）。

## 目标

把「官方写路径 × guard 判定」的口径收进一个判定单点，并关掉两个反向逃生口：`openfeel` 整体在 `READONLY_PROGRAMS`（`dsh/lib/guard.js:1246`）导致 `archive delete`（不可逆删分片）/ `config set` / `model set` / `update` / `setup` / `init` / `migrate` 被判 `kind:"none"` 静默放行、审计写成 `shell-no-write`（:4525）；`INTERPRETER_INLINE_FLAGS`（:1408）含 `--check` 导致 `node <脚本> --check` 的正文完全不读，与不带 `--check` 的结论相反（实测：不带 → `whole-tree`，带 → `undecidable`）。同时把 `node scripts/release.mjs --bump …` 从「靠相位门 / 靠 `npm run` 盲放」拉成一条被白名单承认的可执行路径（决策 a），补上 `dsh/package.json.openfeel.requiresCli` 的写入与校验，并收口 `docs/commands.md:3` 与 `dsh/ADAPTER.md` 的陈旧口径。范围冻结：不扩工具面、不改 shellGate 默认档、不动与 openfeel 无关的白名单条目。本阶段不改版本号（发布批次统一 bump），不写 `docs/releases/v1.6.8.md`。

## 批次顺序与门

1. 计划门：本文件 + 需求级计划非空即满足 `STAGE_PLAN_GATE`；`feel_req link` 把 REQ-079 关联到本阶段后再进 `exec_running`。
2. 批次 A（guard 两个逃生口）：`isOpenFeelWriteInvocation` 改为按子命令判定（新表 + 判定规则三条）、`--check` 从 `INTERPRETER_INLINE_FLAGS` 移除、`dsh/test/guard.js` 与 `test/core/guard-shell-gate.test.ts` 补矩阵用例。**门**：只读矩阵全绿（`kind:"none"` 的九条只读命令一条不变、审计仍 `shell-no-write`）+ `node dsh/test/guard.js` 退出码 0，才允许进批次 B。
3. 批次 B（release + 文档）：`isReleaseDryRunAllowlisted` 改值感知匹配并返回 reason（新增 `release-bump-allowlisted`）、`scripts/release.mjs` 补 `requiresCli` 写入与一致性校验、`test/scripts/release.test.ts` 补三例、`docs/commands.md:3`、`dsh/ADAPTER.md` 新节 + :288 旧边界标注推翻。**门**：`npx vitest run test/scripts/release.test.ts test/core/release-metadata.test.ts` 退出码 0。
4. 反向验证门（T8）：R1—R6 六条变异实验逐条「改坏 → 用例红 → 还原 → 绿」，实验代码不得进入提交；R5（把 `openfeel` 整体移出只读表）是误伤的最先报警阀。
5. 收口门：`npx vitest run` 全量 + `node bin/openfeel.js lint i18n` 退出码 0；两批各一个提交、互不依赖（A 的符号不被 B 引用），提交信息分别写「guard: 逃生口」与「release: bump 白名单 + requiresCli + 文档」。

## 提交与回滚

两批对应两个提交，各自可独立 `git revert`：批次 A 只碰 `dsh/lib/guard.js` 的 1205—2175 区间与 :1408，批次 B 只碰 :1987—2093 与 :3280—3305 加 `scripts/release.mjs` / 测试 / 文档。若执行中发现 hunk 交叉，先拆 A 再拆 B，不合并描述、不写成「一个提交两个主题」。

## 风险

改 guard 会同时影响所有 agent 的 shell 判定，最大风险是误伤只读命令与 `--dry-run` 类预演；止损以只读矩阵为第一道闸（批 A 的门），任何一条只读命令变拒即回滚批 A。次高风险是 `--check` 修复把 `node scripts/build-market-index.mjs --check` 从 `undecidable` 翻成 class2 拒绝（CI 走 `npm run market:index:check` 不受影响），此代价必须写进 ADAPTER 边界。「`--publish` 等参数虽被白名单拒绝但其后仍落 `whole-tree`、在四相位内放行」是需求边界外的残留缺口，写进需求计划风险节，由 lead 裁决是否单列需求。

## 不做清单

不改版本号、不写发布说明；不新增工具或 CLI 子命令（工具数仍 15）；不接 `npm run` 脚本解析（决策 b 被否）；不为发布参数增硬拒分支；不动 `cordis.patch.yml` / `pipeline.yaml` / 受保护路径名单；不改相位机与 REV 语义。
