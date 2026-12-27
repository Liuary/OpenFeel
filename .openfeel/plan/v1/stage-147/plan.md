# v1.6.9-stage-147 阶段计划：向 awesome-dsh-plugin 提交 openfeel-dsh 收录 PR

## 目标

按 awesome-dsh-plugin/awesome-dsh-plugin 的 contributing.md，通过「Fork → 新增单个条目文件 → 提 PR」的方式提交 openfeel-dsh 收录申请：只新增 `data/plugins/Liuary__OpenFeel--dsh.yml`，不修改 README* 与既有条目，不向对方主仓库 push；最终产出可访问的 OPEN 状态 PR，并逐项记录变更文件与 CI 结论。

已调研确认的事实：
- 对方仓库默认分支 `main`，我们只有读权限，必须先 Fork 再提 PR。
- 条目文件为 `data/plugins/Liuary__OpenFeel--dsh.yml`（slug 由 url 推出），`data/plugins` 下暂无本条目。
- 本仓库默认分支 `master`，子包位于 `dsh/`；url 为 `https://github.com/Liuary/OpenFeel/tree/master/dsh`，name 为 `Liuary/OpenFeel#dsh`。
- `dsh/package.json` 已声明 `dsh.bundle.patch=./cordis.patch.yml`；`openfeel-dsh@1.6.8` 已发布 npm 且 repository 指回本仓库；仓库 topic 含 `dsh-plugin`。
- 本机 `gh` CLI 已登录 Liuary（scopes 含 repo/workflow），认证 API 可用。

## 任务拆解

1. Fork 对方仓库：`gh repo fork awesome-dsh-plugin/awesome-dsh-plugin --clone=false`（已存在则复用），并确认 fork 的 owner 为 Liuary、默认分支为 `main`。
2. 在临时目录（不在 OpenFeel 仓库内写文件）clone 自己的 fork，同步到对方 `main` 最新，新建分支 `add-openfeel-dsh`。
3. 仅新增 `data/plugins/Liuary__OpenFeel--dsh.yml`，字段严格如下：
   - `url: https://github.com/Liuary/OpenFeel/tree/master/dsh`
   - `name: Liuary/OpenFeel#dsh`
   - `category: workflow`
   - `description.en: Integrates OpenFeel with DeepSeek Harness so the AI can resume project progress across sessions and optionally enforce a requirement-based workflow.`
   - `description.zh: 将 OpenFeel 接入 DeepSeek Harness，让 AI 能跨会话读取项目进度，并可选择启用按需求推进的流程模式。`
   - 不写注释，不改 README*.md，不改既有条目；`git add` 后确认 `git diff --cached --name-only` 仅此一个文件。
4. commit 并 push 到自己的 fork 分支：`git push origin add-openfeel-dsh`。
5. 创建 PR：`gh pr create --repo awesome-dsh-plugin/awesome-dsh-plugin --base main --head Liuary:add-openfeel-dsh --title "Add Liuary/OpenFeel#dsh" --body "..."`（body 简短说明 openfeel-dsh 是什么、是 monorepo 子包 `dsh`、含 `dsh.bundle` manifest、npm 包为 `openfeel-dsh`），记录 PR 编号与 URL。
6. 验证变更：`gh pr view <PR> --repo awesome-dsh-plugin/awesome-dsh-plugin --json files,state,url` 确认 files 恰为新增的 1 个文件、state=OPEN；记录 CI：`gh pr checks <PR> --repo awesome-dsh-plugin/awesome-dsh-plugin` 与 `gh run list --repo awesome-dsh-plugin/awesome-dsh-plugin --branch <fork-branch>`，记录 Submission gate、awesome-lint、site build 各项结论。
7. 若对方 CI 失败且归因于本条目（字段/文件名校验不通过），在 fork 的同一分支修复并 push，重新记录 CI；若不归因，记录状态与原因并回报。
8. 不修改 OpenFeel 仓库、不合并 PR、不向对方主仓库 push、不提交生成的 README 改动。

## 验收判据

- `gh pr view <PR> --repo awesome-dsh-plugin/awesome-dsh-plugin --json url,state` 退出码 0，输出 `state` 为 `OPEN`，URL 可访问。
- `gh pr view <PR> --repo awesome-dsh-plugin/awesome-dsh-plugin --json files` 退出码 0，文件列表恰为 `data/plugins/Liuary__OpenFeel--dsh.yml`（1 个新增文件，无其它改动）。
- 条目文件四个字段与阶段 plan 中列出的值逐字一致，文件名与 url 推出的 slug 一致；若对方脚本可用，`npm ci && node scripts/generate-readme.mjs` 退出码 0 且不提交 README 改动。
- CI 各 check（Submission gate、awesome-lint、site build）的当前结论被逐项记录（pass/fail/pending 及原因）；失败若归因于本条目则已在同分支修复后推送，否则说明不归因原因。
- 阶段结束时给出 PR URL、变更文件清单、CI 结论三项证据；未执行时（如凭证失败）明确记录原始错误与阻塞状态，不以推测代替验证。

## 阻塞处理

- `gh` 凭据或 Fork/PR 权限失败 → 停止并回报原始错误（含退出码与 stderr）。
- 对方 `main` 的 contributing 规则/脚本与调研不一致 → 以仓库当前内容为准调整条目格式并回报差异。
- CI 长时间处于 pending → 记录当前状态与检查项，说明稍后复查，不阻塞于等待。

## 追加需求 REQ-095：未初始化工作区的 openfeel init bootstrap 通道

### 目标

修复 v1.6.8 / REQ-079 回归：未初始化（空）项目在 DSH 默认 `enforce=always` 下，shell 的 `openfeel init` 被 `shell-openfeel-write` 无条件拒绝，文件工具又写不了 `.openfeel/**`，而文案仍提示「先运行 `openfeel init`」，形成自锁。为未初始化工作区开一条极窄 bootstrap 通道，其余保持拒绝；不改分类器的 `kind`/`detail` 与导出面，不新增 `feel_init`，不依赖外部终端。

### 方案要点

- 新增未导出的纯 helper `inspectOpenFeelInitCommand`，仅按 token 判定（不读 `classification.detail`、不对整串做正则）：载体为裸 `openfeel`（大小写、`.cmd`/`.exe`，不含路径）或 `npx [-y|--yes] openfeel`，动词必须为 `init`，参数仅 `--workspace-only` / `--non-interactive` / `--lang zh-CN|en` / `--lang=zh-CN|en`。
- 不改分类器 `kind`/`detail` 与导出面；shell 分支唯一 allow 条件 = `eligible` + `isProjectWorkspace(resolvedCwd) === false` + `baseDir === normalizedCwd`，满足时 `allowShell('shell-openfeel-init-bootstrap', [])`，审计 reason 为 `shell-openfeel-init-bootstrap`、`kind` 仍为 `openfeel-write`。
- 保持拒绝：已初始化工作区的 init、非 init 写子命令、`--demo`/位置参数/未知选项、复合/管道/重定向/替换/包装器/env 前缀、`node .../bin/openfeel.js`、越界 workdir。
- 4 个 class-4 init 形态（`npx -c` / `--call`、`npx openfeel@version`、分组）仅在未初始化工作区窄收紧为 deny；拒绝文案追加已初始化/允许形态提示，首句保留。

### 交付与验证

- 仅改 `dsh/lib/guard.js`、`dsh/test/guard.js`、`dsh/ADAPTER.md`、`dsh/README.md`；`dsh/test/guard.js` 新增 A95.1–A95.11 用例（含临时空目录真实执行 init 的端到端）。
- 验证：`node --check dsh/lib/guard.js` exit 0、`node dsh/test/guard.js` 245/245、`node dsh/test/contract.js` 58/58、e2e 空目录真实 init 后 `.openfeel/flow.json` 存在；独立 review PASS、验证 pass、REQ-095 已 done。
- 未 bump/publish/commit；修复需重启 DSH 宿主（或重载插件）加载新 guard，对外发布 `openfeel-dsh` 另行流程。

### 已知残留

- 已初始化工作区里 4 个 class-4 init 形态仍按原 class-4 告警放行（已写入 `dsh/ADAPTER.md`）。
- 未闭合引号误判为不可执行，列为低危观察。
