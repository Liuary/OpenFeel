# OpenFeel × DSH

这是 [OpenFeel](https://github.com/Liuary/OpenFeel) 在 DeepSeek Harness 上的适配版本。装好之后，DSH 里的 AI 能读到 OpenFeel 记录的项目进度，并按 OpenFeel 的流程做事。

OpenFeel 是一个给 AI 助手用的记录本和工作流程，主要解决两个问题：

- **聊久了会忘事**：对话有长度上限，聊多了前面的内容会丢；换新会话，AI 不记得项目做到哪、下一步该干什么。OpenFeel 把进度记在项目文件夹里，换会话读一下就能接着做。
- **做事容易跳步骤**：没有约束时，AI 常会跳过需求和检查直接改，改完也不验证。OpenFeel 要求按顺序来：先记下要做什么，写好计划再动手，做完必须检查；上一步没完成，就进不了下一步。

## 它怎么安排工作

### 版本与阶段

一个版本可以分成几个阶段，每个阶段内部按固定顺序走：计划 → 计划审查 → 方案 → 执行 → 代码审查 → 测试 → 归档。小改动可以走简化流程，跳过方案和测试，但计划审查和代码审查保留。

阶段是版本下面的一段工作容器，一个阶段可以放多个需求。做完一个需求不用关阶段；确认要发版时才统一推进归档，归档前要求该版本所有阶段完成、需求收尾、没有未解决的阻塞问题。

### 待办清单

需求会列在待办清单里，有七种状态：草稿、已排期、进行中、完成、阻塞、取消、驳回。需求可以认领，也可以关联到一个或多个阶段。

一条需求想标为「完成」，必须留下审查结论和验证证据；发布前会检查当前版本有没有没做完的需求，有就顺延到下一个版本。

## 两种使用方式

默认是自由模式（Free Mode）：OpenFeel 照样记录，但不强制先建需求或阶段，由 AI 判断这件事要不要走流程。

需要严格按步骤走时，切到流程模式（Feel Mode）：先建好阶段和需求，动手前先读状态，审查和验证不能跳过。

模式可以按项目切换，也可以改全局默认；直接让 AI 帮忙改就行。两种模式共用同一套记录和检查条件，区别只是要不要强制执行。

### 硬规则：主会话只调度（v1.6.0 起）

- **必须派发子 Agent**：写文件 / 改代码 / 跑测试一律交给子 agent；主会话只做「判断该谁做 + 派发 + 记账 + 裁决」。**主会话直接改仓库即违规**（台账无记录 = 未派发）。
- **每次派发都记账**：`feel_dispatch` 追加一行到 `.openfeel/dev/dispatch.jsonl`（`feel_status.dispatch.records` 可查；该文件受 guard 保护，手写会被拒）。示例：

  ```text
  feel_dispatch stage=v1.7.0-stage-133 phase=exec_running targetAgent=openfeel-executor role=executor
    goal="E13 文档对账：把 docs/json-contract.md 计数改为 51/52 并通过 npm run build"
    files=["docs/json-contract.md","CHANGELOG.md"]
    returnFormat="≤10 行：结论/改动文件/验证/阻塞"
  ```

- **需求正文必须写实**：正文只经 `feel_req action=body` 写（`section=摘要|目标与验收`，`text` 或 `file`）；空壳需求在**状态流转**（`→scheduled` / `→in_progress` / `→done`）时被 `REQ_BODY_GATE` 拦住（认领不校验正文；放行用 `advance` / `complete` 的 `--force` 留痕）。
- **执行前必须有需求级计划**：`.openfeel/plan/reqs/REQ-NNN.plan.md` 写实后才可 `→in_progress`；有关联阶段的需求同时受阶段 exec 门（`STAGE_PLAN_GATE`）约束。
- **全模式强制 plan → exec → review**：`general` / `fast` / `full` 都要求「需求级计划 → 执行 → 审查」，区别只在阶段级是否裁剪 scheme/test 相位；`--force` 只留痕放行，**不放宽** done 门（review + verify）/ blocking REV / 归档判据。
- **适用模式**：以上是 **Feel Mode（流程模式）** 的硬规则；**Free Mode**（`feel_mode=disabled`）下流程与检查点可选（写入门禁仍生效），但派发台账、正文写入口与需求级计划仍可用——记录照常，只是不强制。

## 记录存在哪

记录都在项目根目录的 `.openfeel/` 文件夹里，不在对话中，换会话或关软件都不会丢。内容包括当前进度、待办清单、检查记录、历史版本和项目设置，由 OpenFeel 自己维护，不需要手改。

## 安装

**方式 0（推荐，单包）**：适配器随 `openfeel` npm 包分发（`openfeel` ≥ 1.3.0），无需单独安装本目录：

```bash
npm i -g openfeel@latest     # 1. 安装/升级（包内已含 dsh/）
openfeel setup --tools dsh   # 2. 写入 DSH profile + 按需 pnpm install（可 --dsh-profile web）
# 3. 重启 DSH 宿主
```

`setup --tools dsh` 会写入 `<DSH_HOME>/profiles/<name>/package.json` 的
`dependencies["openfeel-dsh"] = "link:<openfeelRoot>/dsh"` 与 `dsh.profile.bundles`；
写前备份、幂等重跑、失败回滚。`openfeel update --tools dsh` 不适用（DSH 是全局部署）。

**方式 A（开发态）**：把本目录链接进 profile（改动重启即生效）：

```jsonc
// %USERPROFILE%\.dsh\profiles\web\package.json
"dependencies": { "openfeel-dsh": "link:<repo>/dsh" },
"dsh": { "profile": { "bundles": ["openfeel-dsh"] } }
```

```bash
pnpm install --prefer-offline
```

**方式 B（npm 包 / 社区市场，v1.5.20 起）**：适配器同时以独立 npm 包 **`openfeel-dsh`** 发布（与 CLI lockstep）：

```bash
npm i -g openfeel@latest        # CLI 仍需全局安装（门禁在 CLI 里）
dsh plugin add openfeel-dsh     # 从 npm / 社区市场安装适配器
# 重启 DSH 宿主
```

> ⚠️ 用方式 B 时**不要**再执行 `openfeel setup --tools dsh`：setup 会把 profile 依赖改写成
> 本地 `link:<openfeelRoot>/dsh`（覆盖市场安装版本）。两种方式二选一即可。

**方式 C（git 源，官方「发现」页索引）**：索引指向本仓 `dsh/` 的固定 commit：

```
# 1. 插件页 → 实验性插件 旁的「更多」→ 打开「自定义插件市场」
# 2. 已安装 旁的「发现」→「添加索引源」→ 填：
#      https://liuary.github.io/OpenFeel/market/index.json
# 3. 卡片上点「安装」，确认框会显示 git 仓库 + commit + 目录
```

DSH 装成的依赖形如 `git+https://github.com/Liuary/OpenFeel.git#<commit>&path:/dsh`。
索引生成/校验见 [`docs/market/README.md`](../docs/market/README.md)（`npm run market:index`）。

> **渠道说明**：git 源条目（方式 C）只进**官方发现页**；社区市场
> （awesome-dsh-plugin / dshmarket / 1024Store / dshbase / DSH Community Market）要求 npm 身份，
> 因此 v1.5.20 起同时发布独立包 `openfeel-dsh`（方式 B）。`openfeel.requiresCli` 是**声明字段**
> （供安装工具/市场读取所需 CLI 下限），适配器启动时不做硬校验——CLI 缺失或过旧时以门禁报错为准。
> 详见 [`docs/research/dsh-plugin-market-landscape.md`](../docs/research/dsh-plugin-market-landscape.md)。


**前置条件**：已安装 OpenFeel CLI（`npm install -g openfeel`，`openfeel --version` 可用）。
适配器会自动在 PATH、npm 全局 bin、`node` 同目录下探测可执行文件——包括
Windows 上的 `openfeel.cmd` 垫片。

> ⚠️ **改完插件代码需重启 DSH 宿主**。Loader 按 URL 缓存 ESM 模块，重新
> enable bundle 不会重新导入已加载的模块代码。
>
> **v1.3.4**：适配器在宿主启动时把「已加载适配器指纹」写入
> `~/.openfeel/adapter-host-dsh.json`；`openfeel setup --check` 据此区分
> **文件旧**（`mismatch`，重跑 `setup`）与**文件已新但宿主未重启**（`restart-required`，只需完全重启宿主）。
> 看到 `restart-required` 时**不要**再重复 `setup`（那会形成死循环）。

---

## 适配细节

以下内容面向需要深入了解适配器的人；普通使用不需要读。

### 配置

```yaml
- insert:
    - id: openfeel-feel
      name: 'openfeel-dsh'
      config:
        command: openfeel        # CLI 可执行文件；也可填绝对路径
        commandPrefix: []        # 从源码跑时：[node, <repo>/bin/openfeel.js]
        timeoutMs: 120000        # 单次调用超时
        log: false               # 是否写 ~/.openfeel/cli/logs/（默认关闭，只读沙箱更安全）
        autoPrompt: true         # 是否注入系统提示段
        language: zh-CN          # 提示段语言：zh-CN | en
        cwd: null                # 兜底工作目录（默认取会话工作区）
        activation: auto         # auto=项目→完整纪律/非项目→bootstrap；always=完整纪律；off=不注入
        enforce: always          # always=所有工作区守门禁；project=仅项目；off=完全不注册 guard
        allowGeneral: true       # general 需求 in_progress 且无阶段时放行源码写入
        # mutatingTools 默认 [edit, write, apply_patch, str_replace_editor, bash, pwsh, shell, execute_command, exec]
        # （bash / pwsh 默认受守；shell / execute_command / exec 本宿主不存在，仅作跨宿主防御）
        # shellGate 可选（只影响 shell 分支；env OPENFEEL_SHELL_GATE 优先）：strict | warn | off
        # shellGate: strict
```

`normalizeConfig` 对非法值做安全回落（如 `timeoutMs: -5` → `120000`）。

---

### 工具面（15 个）

适配器在 DSH 工具注册表上注册 15 个工具，全部经 `openfeel` CLI 执行（`feel_dispatch` 例外：它直接维护派发台账）。

| 工具 | 覆盖的 CLI | 能力域 |
|---|---|---|
| `feel_status` | `flow next --json`（权威）→ 失败回退 `flow status --json` + `flow mode --json`（+`req list --json`） | **状态快照**：宏观相位、每阶段相位、模式与来源、合法下一相位、负责 Agent、审查档位、守卫、阻塞审查、`dispatch{required,total,sincePhase,open,closedRatio,missingRoles,records}`、动作型 `nextAction`。默认 **compact**（去 `mode.transitionsByMode` / `recovery.handoff` / `observability`，按需用 `feel_flow action=phases|mode` 现取）；`detail: "full"` 返回完整快照（v1.5.7）；`dispatch` 的 `open[]` / `closedRatio` 与 `missingRoles` 口径见 v1.6.1（`dsh/ADAPTER.md`） |
| `feel_next` | 同上快照的派生决策（`flow next --json` 字段直出） | **该谁做**：负责 Agent、合法下一相位、建议命令、守卫、阻塞审查、工具化 `dispatch`（goal/context/boundaries/returnFormat）、`nextAction`、`[HANDOFF: agent]` 标记 |
| `feel_flow` | `flow advance/current/overview/phases/mode/log/metrics/retry/repair/migrate/review_*` | 流水线推进与审查条目（`review_add` 的 `op` / `stage` 二选一，v1.3.4） |
| `feel_stage` | `plan stage add/list`、`stage status/set/task`、`flow stage set/reset/remove` | 阶段与 `status.md` |
| `feel_op` | `flow ops list`、`plan scheme create/publish/rename/remove/register`、`flow attempt/retry` | 操作方案与执行结果 |
| `feel_req` | `req add/list/show/board/next/claim/release/set/link/advance/split/review/verify/complete/waive/trivial/release-check/rollover` + **`body`（v1.6.0）** + **`plan`（v1.6.6 / REQ-083）** | 需求分发（8 状态，v1.6.1 新增 `review_pending`）；`action=body` 是**正文唯一写入口**（`section/text/file/append/replace`；`text` 走临时文件，多行保真），元信息小节受保护；**`action=plan` 写入需求级计划内容**（`id` + `text`/`file` 二选一，`text` 走临时文件；`force` 覆盖，写实不过即拒且零写盘）。**已知缺口**：适配器仍无 `body --from` 透传，多节导入请用 CLI `openfeel req body <id> --from <md>`（见 `dsh/ADAPTER.md`） |
| `feel_dispatch` | 无 CLI（适配器直写 `.openfeel/dev/dispatch.jsonl`） | **派发台账（v1.6.0 / v1.6.1 闭环）**：`action=record` 写 `stage/phase/targetAgent/role/goal/files/returnFormat` → 一行 JSONL + `dispatchId`（5 分钟去重、24h / 200 行清理）；**`action=finish`** 按 `dispatchId` 原地补写 `closing{status,artifacts,durationMs,summary}` + 顶层 `closedAt`（幂等）；`action=list` 读最近 20 条；文件受 guard 保护 |
| `feel_dev` | `dev sync` / `dev status` | **开发账本（v1.6.0）**：`action=sync\|status`；写命令成功出口已自动同步，通常只需 `status` 核对 `due` |
| `feel_checkpoint` | `flow checkpoint list/restore` | 检查点快照与选择性回退 |
| `feel_archive` | `flow archive <version>/list/show`、`archive <stage>` | 版本分片归档（`allow_unfinished` 显式放行发布软门）+ 阶段摘要归档 |
| `feel_kb` | `knowledge list/add/search/index/dedup` | 知识库（4 个固定分类） |
| `feel_verify` | `flow health`、`lint i18n/kb/adherence`、`flow recover`、`project overview`、`config get/set/effective` | 健康检查与配置；**`action=adherence`（v1.6.1）** 输出遵守率四指标 `{value,definition}`（数据源 `lint adherence --json`，只读、样本不足 `null`） |
| `feel_review` | `view list/accept` | REV 条目视图 |
| `feel_plan` | `plan stage list`、`plan scheme list`、`roadmap create/show`、`instructions` | 计划与路线图 |
| `feel_model` | `model list/get/set` | Agent 模型意识配置 |

### 输出契约

所有工具返回统一封装：

```json
{
  "ok": true,
  "action": "advance",
  "summary": "v1.2.3-stage-99 已推进到 done。",
  "details": "{ …CLI 结构化数据的 JSON 文本… }",
  "next": { "tool": "feel_next", "arguments": "{}", "why": "…" }
}
```

**为什么结构化数据是字符串**：DSH 强制的 JSON Schema 子集不接受无类型节点，而
provider 桥接层会把「只有 description、没有 type」的节点转成 `type: null`，API 随即
以 `schema must be a JSON Schema of 'type: "object"', got 'type: null'` 拒绝整个工具。
把载荷序列化成 `details: string` 是跨 provider 稳定的唯一写法。

### 错误分类（v1.2.3 契约）

`--json` 失败时 CLI 输出单文档 envelope：

```json
{ "schemaVersion": 1, "error": { "code": "PHASE_TRANSITION_ILLEGAL", "kind": "refusal", "message": "…", "detail": { "from": "done", "to": "exec_running" } } }
```

`errorFromResult` 的判定顺序：

1. stdout 是可解析 JSON 且 `error` 为**对象** → 透传 `error.code` / `error.kind` / `error.message` / `error.detail`。
2. 退出码 `2` → `refusal`（flow.json 乐观并发冲突，唯一可重试信号）。
3. 退出码 `3` → `internal`。
4. 退出码 `1` 且无 envelope → 按 `kind`（若 legacy `errorKind` 存在）或「有无堆栈」启发式兜底。
5. legacy `{ "error": "..." }`（`error` 为字符串）与无 JSON 的人类输出保持兼容。

### 参数 schema

模拟器直连 `ctx.tools.register()`（不经 `defineTool`），而注册表**既不编译也不校验**
`parameters`，会原样投影给模型。因此作者侧沿用属性级 `required: true`，在交出前由
`compileParameters()` 统一转成裸 JSON Schema（根 `type: 'object'` + 对象级 `required` 数组）。

---

### 命令面 `/feel`

面向人的轻量入口，直接回显 OpenFeel 原生可读输出：

```
/feel                      帮助
/feel status               流水线状态
/feel next                 下一步该谁做
/feel overview             全状态视图
/feel board                需求看板（7 组）
/feel recover              跨会话上下文恢复
/feel health [--fix]       健康检查
/feel stage [<id>]         阶段状态
/feel req <REQ-NNN>        需求详情
/feel claim <REQ-NNN>      认领需求
/feel advance <stage> <phase>  推进相位
/feel archive list         已归档版本
/feel kb <query>           知识库检索
/feel config               有效配置与来源
```

写操作一律交给 CLI：门禁拒绝原因原样回显。

---

### 系统提示面

启用 `autoPrompt` 时注入 `<feel_mode>` 段落，教会 agent **OpenFeel 的纪律**而非重复工具说明。v1.6.0 起提示**只有三节**（角色 / 三个可判定检查点 / 兜底），预算 **≤1200 字符、≤25 行**（实测 zh 700/817、en 1038/1154，含 Free Mode 附录）：

- **角色**：调度者不是执行者——写文件 / 改代码 / 跑测试由子 agent 完成。
- **检查点一（入口）**：无开启阶段或没有需求 → 先 `feel_stage action=add` + `feel_req action=add`，并用 `feel_req action=body` 写实正文；否则写入被拒 / 流转被拒（`REQ_BODY_GATE`）。
- **检查点二（计划）**：需求没有 `.openfeel/plan/reqs/REQ-NNN.plan.md` 或仍是占位空壳 → 停止执行，先补正文与计划；否则 `REQ_PLAN_GATE` / `STAGE_PLAN_GATE`。
- **检查点三（派发）**：要执行任何一步 → 必须派发子 agent 并用 `feel_dispatch` 记账；主会话只收 ≤10 行回报，直接改仓库即违规。
- **兜底**：不确定时调 `feel_status` / `feel_next`，不凭记忆；禁止手改 `flow.json` / `status.md`。
- **每轮提醒（v1.6.0）**：经 `ctx.systemPrompt.context` 注入，写类工具之后或每 5 步一次（首选档 `post-execute.additionalContexts` 不可用，降级原因见 [ADAPTER.md](ADAPTER.md)）；行文形如 `阶段 X / 相位 Y｜下一步：subagent(goal=…)`。
- **状态与记录（v1.5.0；v1.6.0 收口）**：只有 Feel 写状态；子 agent 不读不写 `dev_last*` / `current.md` / `status.md` / `flow.json`；`feel_next` / `feel_status` 返回 `statusSync`（`due` / `lastSync` / `intervalMinutes`=30）。**同步用 `feel_dev action=sync`，不再用 shell 跑 `openfeel dev sync`**（写命令经 shell 会被门禁拒；且写成功出口已自动同步）。
- **命令执行工具（v1.3.5）**：Windows 优先 `bash`（Git Bash），其次 `pwsh`（PowerShell 7）；macOS / Linux 用 `bash`；默认不用 `cmd.exe`；同一任务保持同一 shell。
- 门禁拒绝是预期结果，`--force` 只留痕放行（**不能**绕过 done 门 / blocking REV / 归档判据）；退出码 `2` = 并发冲突可重试、`3` = 内部故障。
- **调度目标是活跃阶段**：`pipeline.phase` 只是宏观态，取 `phase != done` 的阶段；`auto_advance=disabled` 时推进前必须询问用户。
- **流程入口闸（v1.5.2）**：`feel_status` / `feel_next` 在无活跃阶段时返回 `workflowGate`；无阶段写 `docs/research/**` 被拒（chore 不能绕过，拒绝写 `guard-audit.jsonl`）；提示段要求先 `feel_status`、不得以「调研/只读」为由跳过阶段。
- **派发/恢复（v1.5.3）**：`feel_next.dispatch`（goal/context/boundaries/returnFormat；子 agent 禁读状态文件、返回 ≤10 行）；`feel_status.recovery`（lastTransition / handoff / nextAction）；提示段新增派发契约节。
- **快照与空转（v1.5.4）**：`feel_status`/`feel_next` 返回 `revision` / `snapshotAt` / `stale`；`plan_pending` 停留 >10 分钟时提示空转。
- **preflight（v1.5.5）**：适配器 CLI 调用默认 `OPENFEEL_PREFLIGHT=strict`；`feel_status`/`feel_next` 返回 `preflight`；写命令要求 10 分钟内读过状态。提示段禁止 shell 写状态命令。
- **观测摘要（v1.5.6）**：`feel_status`/`feel_next` 返回 `observability`（`stale` + `preflightAgeMs`/`preflightOk` 复制副本 + `statusSync` 三键 + 一句摘要）；健康账本**先于 snapshot** 读取（读取次数不变、零新增 I/O），年龄反映「上一次读状态 → 现在」。两者均只增字段，既有键不变。
- **多会话收束 P0（v1.5.8 / REQ-029）**：`feel_status`/`feel_next` 返回 `sessions`（`[{id, cwd, lastSeen, stage}]`，来自 `.openfeel/dev/sessions.json`，缺失 → `[]`）；每次 `feel_*` 执行 upsert 一条会话心跳（失败静默）。该文件为运行时状态（不入库），与 CLI `src/core/dev/sessions.ts` 同格式；CLI 自动提交在检测到并发会话时跳过。
- **feel_mode 开关（v1.5.17；v1.5.18 起默认 Free Mode）**：两种模式称呼——`enabled` = **Feel Mode（流程模式）**、`disabled` = **Free Mode（自由模式）**。`feel_status`/`feel_next` 返回 `feelMode`（`{value, source}`，`source ∈ config.yaml / profile.yaml / builtin`）。缺省（未显式声明）时 `value=disabled`（Free Mode，开箱不强制流程）：系统提示注入「Free Mode」节（不强制建需求/阶段、`preflight` 降级为提示），`workflowGate` 的 `no-active-stage` 分支替换为 `feel-mode-off`（`required:false`，**无标题文案**）；显式 `enabled` 则切回 Feel Mode（流程模式）的严格门禁。`guard-*` 自检、状态机 / `done` 门 / 归档判据 / 写入门禁保持不变。层级：项目 `.openfeel/config.yaml` 的 `defaults.feel_mode` > 全局 `~/.config/openfeel/profile.yaml` 的 `preferences.feel_mode` > `builtin=disabled`；适配器每轮现读（即时生效），解析实现是 CLI `src/core/config.ts:resolveFeelMode` 的镜像（`lib/adapters/feel-mode.js`，两侧同矩阵测试）。

段落正文每次装配时探测 `.openfeel/` 是否存在，因此提示会随工作区状态变化。

`activation`：

- `auto`（默认）：已初始化 → 完整 `<feel_mode>`；未初始化 → 短 bootstrap（只读可进行；写文件按 `enforce` 说明）。
- `always`：所有工作区都注入完整 `<feel_mode>`（未初始化时 `detected:false`，不会误报已初始化）。
- `off`：不注入任何提示（写入门禁仍可独立开启）。

---

### 写入门禁（v1.4.0）

适配器在 `apply()` 中用 DSH 的 `ctx.tools.guard()` 注册同步守卫（`dsh/lib/guard.js`）：

- **文件工具与 shell 都受守（v1.5.11）**：文件工具 `edit` / `write` / `apply_patch` / `str_replace_editor`；shell `bash` / `pwsh`（`shell` / `execute_command` / `exec` 在本宿主不存在，仅预置为跨宿主防御条目）。`feel_*`、`read`、`todo_write` 等不受影响。
- `.openfeel/**` 是**流程产物区**：plan / scheme / review 产物在任意阶段可写；但 `.openfeel/flow.json` 与 `.openfeel/**/status.md` **始终拒绝**（用 `feel_*`），`dev/dispatch.jsonl` 由 `feel_dispatch` 独占（手写 → deny）。受保护路径按**会话工作区 `<cwd>`** 判定；执行阶段仍可编辑其他项目的 `.openfeel/`（不做跨项目全局保护）。
- **风险分层（v1.3.3 / v1.4.0）**——源码（`src/**` 等）仍要求存在 `exec_running` 阶段；以下两类在无活跃阶段或非 `exec_running` 相位也放行，**混合目标从严**（任一源码 → 按源码规则）：
  - **doc/note**：`docs/**` 与 `.md/.mdx/.txt/.rst/.adoc`；
  - **静态展示资源（v1.4.0）**：`.css/.scss/.html/.svg/.png/.jpg/.jpeg/.webp`，以及路径含 `assets/` 或 `public/`（支持 `crates/cli/assets/index.html` 这类嵌套资产目录；**源码扩展名不因目录豁免**，如 `assets/gen.ts` 仍按源码门禁）。
- **审计（v1.4.0）**：doc/静态资源豁免放行与 chore 放行时，追加 JSONL 到 `.openfeel/log/guard-audit.jsonl`（`time/tool/reason/phase/paths`），best-effort 不影响放行。
- **shell 四类判定（v1.5.11 / D-126-02）**：`bash` / `pwsh` 默认受守，按命令文本分四类——
  1. **硬拒**：受保护路径（`flow.json` / `status.md` / `chore.json` / `config.yaml` / `.preflight.json` / `guard-state.json` / `pipeline.yaml` / `flow-archive/**` 等）、用 shell 跑 `openfeel` 写子命令（`flow` / `stage` / `req` / `chore` 等，应改用 `feel_*`），以及编码与间接执行形态（`-EncodedCommand` / `iex` / `bash -c` / `node -e` / `python -c`）。
  2. **按目标判定**：能静态解析出目标路径的源码写与 git 工作区写（`checkout` / `restore` / `reset --hard|--merge` / `stash pop|apply` / `clean` / `apply` / `commit`）→ 按相位拒（源码要求 `exec_running`；`git commit` 仅在 `exec_running|review_passed|test_passed|archiving` 放行，其它整树 git 写仍只认 `exec_running`，且 `.openfeel/**` 有未提交改动时拒）。
  3. **构建产物豁免**：`dist/**`、`build/**`、`out/**`、`target/**`、`.next/**`、`*.tsbuildinfo`；`npx vitest` / `npm run build` / `cargo build` / `tsc -b` / `git status` 等只读或产物命令不误杀。
  4. **不可判定 → 默认告警放行 + 审计留痕**（`kind=undecidable`）；要更严设 `OPENFEEL_SHELL_GATE=strict`。
  相对路径按 `workdir ?? guard cwd` 解析；档位见下方「shell 判定档位」。
- **wrapper 静态分类（v1.6.1 / REQ-067）**：`pwsh|powershell -File|-f <脚本>`、`cmd /c|/k <脚本>`、`bash|sh <脚本>` 会**读脚本内容**（≤64KB，超限不做部分读取）并按同一套 `classifyShellCommand` 递归分类（深度上限 4）。编码只接受 UTF-8（含 BOM）与 UTF-16（BOM / NUL 启发式）；**GBK 等双字节编码不解码**（解错会给出假安全）→ 一律 `undecidable`，默认 `warn` 并写审计（含 `wrapper` / `scriptPath`），`strict` 下拒绝；`node` 脚本不读内容 → `undecidable`。普通脚本（`readonly.ps1` / `build.ps1` / 只读 `node -e`）仍放行，不写 deny 审计。
- **审后文档 / 夹具白名单（v1.6.1 / REQ-062）**：`review_passed` / `test_passed` 相位放行 `docs/**`、根级 `*.md`、`test/fixtures/**`、`dsh/test/fixtures/**`（审计 `reason:'doc-asset-phase'`）；`src/**`（含其中 `*.md`/`*.svg`）与 `test/core/**` / `test/commands/**` **仍拒**——夹具 ≠ 测试代码，豁免只在相位层、不扩散到源码树。
- **chore 写窗口（v1.5.11 收窄）**：`openfeel chore "<说明>"` **只允许人类在外部终端**开启（agent 经 shell 跑 `openfeel chore` 属写子命令 → 硬拒；`.openfeel/chore.json` 也是受保护路径）。窗口上限 **30 分钟**（`--ttl-min 1..30` 只能改短，越界 / 非整数 exit 1 且零写盘）；**源码写入必须显式 `--source`**——缺省窗口只放行 doc / 静态资源，旧 `chore.json` 无 `source_allowed: true` 一律视为未授权。`openfeel chore --end` 收口；不写 `flow.json.stages`，只留 `chore_start` / `chore_end` 日志。存在活跃阶段时 chore 不生效（不绕过相位门）。
- **bootstrap 例外（v1.3.3）**：无 `.openfeel/` 时，全部目标为**新增文件**（`apply_patch` 须全部 `*** Add File:`）→ 放行并提示补账本；已存在文件、`.openfeel/**`、Update/Delete/Move 仍拒绝（`enforce=always` 下）。`project`/`off` 放行。
- `apply_patch` 解析所有 patch 头（`*** Update/Add/Delete File:`、`*** Move to:`、`---/+++`）；全部目标在 `.openfeel/**` 才内部放行，混合/无头保守拒绝。
- `enforce=off` **完全不注册 guard**（连 flow.json/status.md 也不拦）。
- `ctx.tools.guard` 缺失时记警告并降级；`ctx.effect` 负责 disposer，避免 HMR 累积。

**shell 判定档位（`OPENFEEL_SHELL_GATE`；只影响 shell 分支，文件工具不受影响）**：缺省 = 「第 1/2 类拒 + 第 4 类告警」；`strict` = 第 4 类也拒；`warn` = 第 1/2/4 类全部降级为告警放行（仍写审计）；`off` = shell 完全不解析（`edit` / `write` 等仍受守）。profile 的 `shellGate:` 同值，环境变量优先（排障逃生阀）。`enforce=always` 对非 OpenFeel 工作区较激进，可用 `project` / `off` opt-out。

---

### 验证

五套测试，全部本地可跑：

```powershell
cd plugin
node test/contract.js       # DSH 契约：schema 子集、无 type:null、参数契约（55 项）
node test/verify.js         # 行为：真实 CLI + 真实 .openfeel 副本（137 项）
node test/guard.js          # 写入门禁：fake ToolExecution + 临时工作区（198 项）
node test/preflight.js      # 写前自愈：账本窗口与写入前刷新（10 项）
node test/integration.js    # 真实注册表：真 cordis + 真 ToolRuntime 挂载（取不到 tools 服务时跳过，exit 0）
```

- `contract.js` 用宿主 asar 提取出的**真实** `assertSupportedJsonSchema`。
- `verify.js` 对真实 OpenFeel 项目做只读校验，**所有写操作只打在 `os.tmpdir()` 副本上**，并断言原项目 `revision` 未被改动。
  **前置条件**：当前项目必须至少有 1 个已注册阶段（`flow.json` 的 `stages` 非空）。版本归档（`flow archive <version>`）会把阶段从 `flow.json` 移出，归档后 `stages = 0` 时脚本会在 `[2] 只读工具 — 真实项目快照` 报「需要至少一个阶段用于适配器验证」并退出 1——这是**前置条件不满足**，不是适配器缺陷。此时先 `openfeel plan stage add <临时阶段>`（或切到有活跃阶段的工作区）再跑；CI 不执行本脚本（CI 只跑 `node --check dsh/lib/**` 与 `npm test`），不影响发布门禁。
- `guard.js` 覆盖 `off/project/always`、`.openfeel/**` 产物、`exec_running`、general 需求、apply_patch 混合/无头/Move 同块、受保护路径、bootstrap 文案、shell 四类判定与 `OPENFEEL_SHELL_GATE` 三档、v1.6.1 wrapper 静态分类（`-File` / `cmd /c` / 编码混淆）与审后文档白名单等（当前 **198** 条）。
- `integration.js` 构造真实 Cordis 上下文 + 真实 `ToolRuntime`，调用适配器 `apply()`，断言 **15** 个工具真的完成注册与投影。

依赖提取：`contract.js` / `integration.js` 默认读 `%TEMP%\dsh-asar\dsh\node_modules\@deepseek-ai`（从宿主
`app.asar` 解出的包）。缺失时 `contract.js` / `integration.js` 会跳过并说明。

---

### 目录结构

```
dsh/                               # OpenFeel 仓库内的一等适配器目录
├── ADAPTER.md             # 适配器说明（对齐 claude/ADAPTER.md、kilo/ADAPTER.md）
├── package.json           # dsh.bundle.patch 声明 → Loader 可挂载
├── cordis.patch.yml       # 一行 insert：id=openfeel-feel, name=openfeel-dsh
├── lib/
│   ├── index.js           # 插件入口：name / inject / apply / normalizeConfig
│   ├── guard.js           # 写入门禁：enforce / .openfeel 产物区 / exec_running
│   ├── adapters/
│   │   ├── cli.js         # CLI 执行器：可执行文件解析、UTF-8/无色/无日志、退出码语义
│   │   ├── workspace.js   # 会话工作区 = 项目根（与 CLI 一致，**不回溯**）
│   │   └── dashboard.js   # 状态快照 + 「下一步」决策（消费 flow next/status，无相位→Agent 本地镜像）
│   ├── tools/
│   │   ├── index.js       # 15 个工具定义与 CLI argv 翻译
│   │   └── shared.js      # 输出封装、参数编译、渲染
│   └── surface/
│       ├── command.js     # /feel 命令
│       └── prompt.js      # <feel_mode> 系统提示段
├── docs/compat/           # OpenFeel v1.2.1 逆向兼容性契约（6 份，仅供回归参照）
└── test/
    ├── contract.js        # DSH schema 契约
    ├── verify.js          # 行为验证（真实 CLI）
    ├── guard.js           # 写入门禁矩阵（fake ToolExecution）
    └── integration.js     # 真实注册表挂载
```

> `OpenFeel-DSH/` 是集成工作区：`plugin/` 与 `docs/compat/` 都是指向本目录的**目录联接**，
> 因此两处的相对路径引用同时有效，而真实文件只有一份。

---

### 已知限制

1. **改代码需重启宿主**：Loader 按 URL 缓存 ESM 模块；`set_bundle enable` 不会重新导入。
   用 `link:` 依赖可避免每次重装，但仍需重启。
2. **项目解析与 CLI 一致，不回溯**：会话工作区**本身**即项目根（`openfeel flow status`
   在深层子目录返回空态可证 CLI 从不回溯）。判定项目以 `.openfeel/flow.json` 或
   `config.yaml` 为标记；`~/.openfeel/`（`openfeel setup` 的**全局家目录**）不含这些标记，
   因此不会被误判为项目。未命中项目时工具返回 `refusal` 并提示 `openfeel init`，
   提示段注入**短 bootstrap**（`activation=auto`）而非完整 Feel 纪律；`enforce=always` 时写文件也会被门禁拒绝。
   > 若需要 monorepo（子目录里工作），那应作为 OpenFeel CLI 的能力
   > （如 `openfeel project resolve --json`）由各适配器共享，而不是每个 harness 各写一套回溯。
3. **CLI 契约（v1.3.0）**：`flow next --json` 提供调度决策；`flow status --json` 的
   `stages[]` 已含 `workflowMode` / `requirementId` / `reviewTier` / `effectiveReviewTier` /
   `opsSummary`；`--json` 失败输出 envelope（`error.code` / `kind` / `detail`）为分类权威；
   `flow advance --json` 仅用于失败 envelope。v1.6.5 起共 **52 个成功 `--json` 出口 / 53 个注册选项**；
   适配器按需消费其中一部分（具体调用点见各工具实现，不再按出口总数折算）。详见 [操作指南](https://github.com/Liuary/OpenFeel/blob/master/dsh/ACTION-GUIDE.md) 与
   [更新说明](https://github.com/Liuary/OpenFeel/blob/master/docs/dsh-cli-requirements-supplement-1.2.3.md)。
4. **读命令已全面结构化**：v1.2.4 补齐了 `plan stage list` / `model list|get` / `flow retry` /
   `lint` / `roadmap show` / `config get --all`；v1.6.0 补 `req body`（`feel_req action=body`）与
   `lint fill`。适配器仅剩 `dev status` 的**文本回显**（该子命令无 `--json`；`feel_dev` 另读
   `.sync.json` 补结构化字段）与 `instructions` 的 XML 默认形态（合理）。
5. **`stage_summary` 默认拒绝覆盖**：v1.2.4 起 `archive <stage>` 对已存在的归档文件返回
   `ARCHIVE_EXISTS`（refusal）且零写盘；确需覆盖须传 `force=true`，会冲掉人工整理的摘要。
6. **超时**：默认单次 120s。超大 `flow.json`（数百 KB）的 `flow status` 可能接近上限。
7. **不替代 agent 委派**：`feel_next` 给出负责 Agent 与 `[HANDOFF: agent]` 标记，实际派发
   由 DSH 的 `subagent` / `workflow` 完成——DSH 没有 OpenFeel 的 `Task` 语义。
8. **写入门禁覆盖文件工具 + shell（v1.5.11）**：`edit` / `write` / `apply_patch` / `str_replace_editor`
   与 `bash` / `pwsh` 都受守；shell 按四类判定（见 §6.5）——第 1/2 类拒、第 3 类构建产物豁免、
   第 4 类默认告警，可用 `OPENFEEL_SHELL_GATE=strict` 收紧、`=warn|off` 放宽（只影响 shell 分支）。
   未初始化工作区里，shell 现允许单条干净直接的 `openfeel init`（bootstrap 例外，见下第 9 条与
   [ADAPTER.md](ADAPTER.md) 的 REQ-095 节）；其余 openfeel 写子命令仍按第 1 类拒绝。
9. **默认 `enforce=always` 较激进**：所有工作区（含非 OpenFeel）都会拦截文件写入，直到
   `openfeel init` 或用户把 profile 的 `enforce` 改为 `project` / `off`。适合“OpenFeel 必须启用”
   的机器；普通试用建议 `project`。未初始化工作区里，DSH shell 现允许单条、干净、直接的
   `openfeel init`（仅可带 `--workspace-only` / `--non-interactive` / `--lang zh-CN|en`；载体仅裸
   `openfeel` 或 `npx openfeel`，推荐 `openfeel init --workspace-only --non-interactive`），审计
   reason `shell-openfeel-init-bootstrap`、kind 仍为 `openfeel-write`，不依赖 `enforce` /
   `shellGate` 档位且 `workdir` 必须等于会话工作区根；其余写子命令、复合/管道/重定向/替换/
   包装器/env 前缀形态、`node .../bin/openfeel.js` / `Start-Process` 等载体仍拒，已初始化工作区
   的 `openfeel init` 也仍拒——`openfeel init` 成功之后才进入正常流程。该修复需重启 DSH 宿主
   才加载新 guard，对外需另行发布 `openfeel-dsh`（本需求不 bump / 不 publish）。
- **需求导向（v1.5.7）**：阶段 = 版本容器，长期保持 `exec_running`、容纳多个需求；提示段 / `workflowGate` / 写入门禁文案统一为「无开启阶段才开阶段；不要每完成需求就推进/关闭阶段；归档/发布需用户确认」。需求完成门同步解耦（零关联可完成；关联阶段进入 `exec_running` 及之后即可完成）。
