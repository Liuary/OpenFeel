# v1.6.9-stage-147

## 目标

为需求 REQ-094 完成阶段交付：向 awesome-dsh-plugin/awesome-dsh-plugin 提交一个只含单个条目文件 `data/plugins/Liuary__OpenFeel--dsh.yml` 的收录 PR（Fork 后提交，不改 README* 与既有条目，不向对方主仓库 push），并留下 OPEN 状态 PR URL、变更文件清单与逐项 CI 结论作为证据。

## 依赖

无

## 操作方案

1. Fork 对方仓库并确认 fork 归属 Liuary；在临时目录 clone fork、同步到对方 `main` 最新，新建分支 `add-openfeel-dsh`。
2. 仅新增 `data/plugins/Liuary__OpenFeel--dsh.yml`，内容为：`url: https://github.com/Liuary/OpenFeel/tree/master/dsh`、`name: Liuary/OpenFeel#dsh`、`category: workflow`，以及既定的 en/zh 两条 description；不改 README*、不改既有条目。
3. commit 并 push 到 fork 的 `add-openfeel-dsh` 分支，再用 `gh pr create --repo awesome-dsh-plugin/awesome-dsh-plugin --base main --head Liuary:add-openfeel-dsh` 创建 PR，记录 PR 编号与 URL。
4. 用 `gh pr view <PR> --json files,state,url` 核对变更恰为新增 1 个文件且 state=OPEN；用 `gh pr checks` / `gh run list` 记录 Submission gate、awesome-lint、site build 的结论。
5. CI 若因本条目失败，在同一分支修复后重新推送并复查；若不归因或仍未完成，记录状态与原因。全过程不修改 OpenFeel 仓库、不合并 PR、不向对方主仓库 push。
6. 阻塞处理：`gh` 凭证或权限失败、对方规则与调研不一致时停止并回报原始错误/差异，不以推测代替验证。

## 追加需求 REQ-095：未初始化工作区的 openfeel init bootstrap 通道

### 目标

修复 v1.6.8 / REQ-079 回归：未初始化（空）项目在 DSH 默认 `enforce=always` 下，shell 的 `openfeel init` 被 `shell-openfeel-write` 无条件拒绝，文件工具又写不了 `.openfeel/**`，而文案仍提示「先运行 `openfeel init`」，形成自锁。为未初始化工作区开一条极窄 bootstrap 通道，其余保持拒绝；不改分类器的 `kind`/`detail` 与导出面，不新增 `feel_init`，不依赖外部终端。

### 方案要点

- 新增未导出的纯 helper `inspectOpenFeelInitCommand`，仅按 token 判定：载体为裸 `openfeel`（大小写、`.cmd`/`.exe`，不含路径）或 `npx [-y|--yes] openfeel`，动词必须为 `init`，参数仅 `--workspace-only` / `--non-interactive` / `--lang zh-CN|en` / `--lang=zh-CN|en`。
- shell 分支唯一 allow 条件 = `eligible` + `isProjectWorkspace(resolvedCwd) === false` + `baseDir === normalizedCwd`；放行审计 reason 为 `shell-openfeel-init-bootstrap`，`kind` 仍为 `openfeel-write`。
- 保持拒绝：已初始化工作区的 init、非 init 写子命令、`--demo`/位置参数/未知选项、复合/管道/重定向/替换/包装器/env 前缀、`node .../bin/openfeel.js`、越界 workdir。
- 4 个 class-4 init 形态（`npx -c` / `--call`、`npx openfeel@version`、分组）仅在未初始化工作区窄收紧为 deny；拒绝文案追加已初始化/允许形态提示，首句保留。

### 交付与验证

- 仅改 `dsh/lib/guard.js`、`dsh/test/guard.js`、`dsh/ADAPTER.md`、`dsh/README.md`，新增 A95.1–A95.11 用例。
- 验证：`node --check dsh/lib/guard.js` exit 0、`node dsh/test/guard.js` 245/245、`node dsh/test/contract.js` 58/58、e2e 空目录真实 init 后 `.openfeel/flow.json` 存在；独立 review PASS、验证 pass、REQ-095 已 done。
- 未 bump/publish/commit；修复需重启 DSH 宿主（或重载插件）加载新 guard，对外发布 `openfeel-dsh` 另行流程。

### 已知残留

- 已初始化工作区里 4 个 class-4 init 形态仍按原 class-4 告警放行（已写入 `dsh/ADAPTER.md`）。
- 未闭合引号误判为不可执行，列为低危观察。
