# OpenFeel CLI 命令参考

> 生成时间：2026-06-26（持续更新）| 适用版本：**v1.6.6 快照** | 更新日期：2026-12-15
>
> 📌 本文件为**版本快照**，命令与参数细节**以 `openfeel <cmd> --help` 实时输出为准**（防文档-实现发散；与 `openfeel-cli-usage` skill 同口径）。
>
> ⚠️ 本文示例命令 `openfeel <cmd>` 为**安装后的一般使用者用法**；若在**本仓库源码**中开发/执行，请改用 `node bin/openfeel.js <cmd>`（全局 `openfeel` 可能滞后于本仓——未随本仓库源码同步更新）。

> ⚠️ **通道声明（人类外部终端 vs DSH agent）**
> - **人类外部终端**：可直接执行本文的 `openfeel …` 写命令（`req add` / `req body` / `req plan` / `flow advance` / `stage verify` / `config set` …）以及 `init` / `setup` / `update` / `migrate`。
> - **DSH / Feel Mode 下的 agent**：写状态一律用 `feel_*` 工具（`feel_req` / `feel_flow` / `feel_stage` / `feel_dev` 等）；经 shell 跑 `openfeel` 写命令会被 guard 判 `shell-openfeel-write` 拒绝（shell 通道只读）。
> - `openfeel dev sync` 属**人类终端**入口；agent 用 `feel_dev action=sync`。

## 全局选项

| 选项 | 说明 |
|------|------|
| `-v, --version` | 输出版本号；`--version --json` / `-v --json` 输出 `{schemaVersion:1,version,node}`（三键，v1.2.2 起；纯文本逐字不变） |
| `-h, --help` | 显示命令帮助信息 |
| `--project <path>` | **v1.2.2 起**：以指定目录为项目上下文（语义等效 cwd；支持 `--project <path>` / `--project=<path>` 前置或后置；不传回退 `process.cwd()`） |
| `--no-color` | 禁用彩色输出（亦可通过 `NO_COLOR=1`；与编码解耦） |
| `--encoding <encoding>` | 输出编码（`utf8\|gbk\|auto`，默认 `auto`） |
| `--log-file <path>` | 运行日志文件路径（默认 `~/.openfeel/cli/logs/openfeel-YYYY-MM-DD.log`） |
| `--no-log` | 关闭运行日志（亦可通过 `OPENFEEL_LOG=0` / `OPENFEEL_NO_LOG=1`） |
| `--debug` | 记录 debug 级运行日志（默认仅 info/warn/error） |

**输出编码自适应（v1.1.3-stage-61）**：`auto` 在 Windows 非 TTY（管道/重定向）下**直通 UTF-8**（对齐 Node 默认与管道/CI 消费者）；TTY / POSIX 直通 UTF-8；**GBK 需显式** `--encoding gbk` / `OPENFEEL_ENCODING=gbk`；`--json` **恒 UTF-8**（覆盖显式 `--encoding` / `OPENFEEL_ENCODING` / auto）；不可编码字符降 `?` 且**不告警**；**仅支持 UTF-8 字符串语义**（非默认 encoding 的直接 write 不受支持）。

**运行日志（v1.1.2-stage-58）**：默认**开启**、恒 UTF-8、按日一文件（不自动清理）；`info`/`warn`/`error` 默认记录、`debug` 默认关；best-effort（写失败不阻塞 CLI）；与 `.openfeel/log/**`（工作区审计）、`flow.json.log[]`（状态审计）、`update_infos.md`（部署记录）四类日志**语义分离**；`error` 仅记「命令处理中抛出的异常」，commander 解析期错误（未知命令/选项/缺参）经 `program.error()` 直接退出、**不入日志**。

**全局 `--project` 边界（v1.2.2）**：`runCli` argv 预扫描后 `process.chdir` 单点注入；多值且不一致 → `INVALID_ARGUMENT`（exit 1），路径不存在或非目录 → `PROJECT_NOT_FOUND`（exit 1）；命令输出语言按**目标项目**解析，而 `--help` 语言按原始 cwd（`applyHelpI18n` 于 chdir 前执行）；`--log-file` 相对路径按**原始 cwd**；`knowledge dedup` 保留其本地 `--project <path>` 声明（语法零变化，经 `optsWithGlobals()` + 单点解析读取）；CLI 为单进程单命令，`chdir` 每进程至多一次。

**`--version --json`（v1.2.2）**：`--version --json` / `-v --json` 输出 `{schemaVersion:1,version,node}`（三键，exit 0）；纯文本 `--version` 逐字不变。该形态为顶层成功 JSON 形态，**单列，不计入 55 个成功出口、也不计入 56 个注册选项**。

## 错误封装（v1.2.2）

> 权威口径见 [json-contract.md](json-contract.md) §2~§4；源码单一来源 `src/core/errors.ts`。

### 新 envelope

```json
{
  "schemaVersion": 1,
  "error": {
    "code": "INVALID_ARGUMENT",
    "kind": "refusal",
    "message": "……",
    "detail": null
  }
}
```

- `code` 为语言无关常量（zh/en 一致），`message` 可本地化；`detail` 无值时恒 `null`（键恒在）。
- 适用：文本型失败路径迁移后的 JSON 模式输出。

### legacy 形态（零破坏保留）

```json
{
  "schemaVersion": 1,
  "error": "gate-rejected",
  "notDone": ["..."],
  "blockingOpen": ["..."],
  "errorKind": "refusal"
}
```

- `error` **恒为 `string`**，既有键序不变；仅允许在末尾追加顶层 `errorKind`（`refusal | internal`）。
- **判别唯一规则**：`typeof doc.error === 'string'` → legacy；否则（object）→ envelope。禁止以退出码 / 命令名 / 字段存在性做第二套判别。

### 并发退出机制（v1.2.3 起统一）

- JSON 模式：并发冲突输出单个 `FLOW_CONCURRENT_CONFLICT`（`kind=refusal`）envelope → 置 `process.exitCode = 2` → 返回（与 `failCli` 同机制，规避 Windows 管道 stdout 截断）；10 个调用点均在 handler 后显式 `return`，无通用错误分支二次输出。
- 非 JSON 模式：`console.error` 单行并发文案 + `process.exit(2)` 逐字不变。
- 退出码 0/1/2/3 语义与 envelope 形态零改动；`handleAddStageError` 的并发分流同样置码返回。

### 退出码

| 退出码 | 语义 | kind | 说明 |
|:--:|------|:--:|------|
| `0` | 成功 | — | 命令完成（含 `ok:false` 等成功文档 + 非 0 情形见契约 §5） |
| `1` | 预期拒绝 | `refusal` | 门禁拒绝、相位非法、非法参数 / 用法错误 |
| `2` | 并发写冲突 | `refusal` | 保留 `EXIT_CONCURRENT`；可重试 |
| `3` | 内部错误 | `internal` | **v1.2.2 新增**；既有 0/1/2 语义零改动 |

### `code → kind → exitCode`（28 行，与契约 §3 同源）

| code | kind | exitCode |
|------|------|:--:|
| `NO_INIT` | refusal | 1 |
| `INVALID_ARGUMENT` | refusal | 1 |
| `STAGE_NOT_FOUND` | refusal | 1 |
| `PHASE_TRANSITION_ILLEGAL` | refusal | 1 |
| `PHASE_PATH_NOT_FOUND` | refusal | 1 |
| `BLOCKING_REVIEWS` | refusal | 1 |
| `ARCHIVE_GATE_REJECTED` | refusal | 1 |
| `ARCHIVE_WRITE_FAILED` | internal | 3 |
| `PROJECT_NOT_FOUND` | refusal | 1 |
| `FLOW_CONCURRENT_CONFLICT` | refusal | 2 |
| `INTERNAL_ERROR` | internal | 3 |
| `ARCHIVE_FAILED` | refusal | 1 |
| `ARCHIVE_EXISTS` | refusal | 1（v1.2.4 A1：已有归档且未 `--force`；零写盘） |
| `STAGE_PLAN_GATE` | refusal | 1（v1.6.0 / REQ-056：进入 `exec_running` 前阶段计划/在办需求计划缺失或未写实；零写盘） |
| `DEV_SYNC_STALE` | refusal | 1（v1.6.0 / REQ-059：`archiving → done` 前账本同步失败；零写盘） |
| `REQ_BODY_GATE` | refusal | 1（v1.6.1 / REQ-063 A63.3：需求正文空壳；`req claim/advance/complete --json` 的 envelope 码） |
| `REQ_PLAN_GATE` | refusal | 1（v1.6.1 / REQ-063 A63.3：需求级计划缺失或未写实） |
| `REQ_PLAN_DEVIATION` | refusal | 1（v1.6.1 / REQ-063 A63.3：`→done` 前计划被改动且未写实 `## 偏差与回写`） |
| `REQ_REVIEW_REQUIRED` | refusal | 1（v1.6.1 / REQ-063 A63.2：`review_pending → done` 缺通过的审查记录） |
| `REQ_VERIFY_REQUIRED` | refusal | 1（v1.6.1 / REQ-063 A63.2：`review_pending → done` 缺通过的验证记录） |
| `VERIFY_COMMAND_FAILED` | refusal | 1（v1.6.6 / REQ-076 B2：`req verify/complete --command` 真跑后非 0 退出；拒绝记录 pass 且**零写盘**） |
| `REQ_ALREADY_DONE` | refusal | 1（v1.6.6 / REQ-076 B2：已 `done` 需求重放载荷不一致；**零写盘**） |
| `ARCHIVE_NOT_FOUND` | refusal | 1（v1.6.6 / REQ-078：`archive delete` 目标分片不存在**或不可解析**；零写盘） |
| `ARCHIVE_STAGE_ACTIVE` | refusal | 1（v1.6.6 / REQ-078：该版本在活跃 `flow.json` 里仍有阶段；零写盘） |
| `ARCHIVE_STAGE_UNFINISHED` | refusal | 1（v1.6.6 / REQ-078：分片内仍有非 done 阶段；零写盘） |
| `ARCHIVE_BLOCKING_REVIEW` | refusal | 1（v1.6.6 / REQ-078：分片内仍有 blocking open REV；零写盘） |
| `ARCHIVE_SHARD_CORRUPT` | refusal | 1（REQ-087：`archive merge` 分片存在但不可解析 / 形态非法 / version 字段不符；零写盘） |
| `ARCHIVE_ID_CONFLICT` | refusal | 1（REQ-087：`archive merge` stage / requirement / review ID 冲突；零写盘） |

> v1.6.1 / REQ-063 起，`REQ_BODY_GATE` / `REQ_PLAN_GATE` / `REQ_PLAN_DEVIATION` / `REQ_REVIEW_REQUIRED` / `REQ_VERIFY_REQUIRED` **已进本表**：`req claim` / `advance` / `complete` 的 `--json` 失败走 envelope（`error.code` 为稳定码），不再只能靠 i18n 文案取证；**无 `REQ_REVIEW_GATE`**（REV-P02）。v1.6.6 / REQ-076 补两码（`VERIFY_COMMAND_FAILED` / `REQ_ALREADY_DONE`），v1.6.6 / REQ-078 补 `archive delete` 四码，REQ-087 补 `archive merge` 两码（`ARCHIVE_SHARD_CORRUPT` / `ARCHIVE_ID_CONFLICT`；全表 **28 行**，与 `src/core/errors.ts` 的 `CLI_ERROR_TABLE` 逐一对应）。

### 迁移边界

`init` / `migrate` / `update` / `model` / `flow review` / `flow stage add` 等人类专用失败路径**不迁移**（保持人类文本与既有退出码）；`flow advance` 成功输出不 JSON 化，仅失败在 JSON 模式下输出 envelope；未注册 `--json` 的命令不接受该选项（Commander 报 unknown option）。

---

## preflight 写命令闸（v1.5.6）

> 源码单一来源：`src/commands/shared/preflight-gate.ts`（命令层薄封装）→ `src/core/preflight.ts`（判定）。**`src/core/preflight.ts` 本版零改动**；本版**零新增错误码、零 JSON 契约变更**。

**语义**：写状态前必须先读状态。`flow next` / `flow status` 把读取事实写入 `.openfeel/dev/.preflight.json`；写命令据此判定。

| 模式（`OPENFEEL_PREFLIGHT`） | 行为 |
|---|---|
| `off` | 永不拒绝、永不输出（**仍会读一次账本**再判模式，不是「不读盘」） |
| `warn`（默认） | 仅当 `stderr.isTTY` 时提示一行后放行；非 TTY（CI / 管道 / 测试）零输出 |
| `strict` | 账本缺失 / 过期（> 窗口）/ 非法 → 拒绝（退出码 1） |

**窗口（v1.5.14）**：缺省 10 分钟；`OPENFEEL_PREFLIGHT_MAX_AGE_MS` 可显式放宽（毫秒，仅正整数生效，非法值回退缺省）。CLI 判定、`flow health` 的「最近 preflight」与 DSH 适配器 `feel_status.preflight` 三处同源同语义（`src/core/preflight.ts:getPreflightMaxAgeMs`）。DSH 适配器在写命令前若发现本地账本缺失/过期，会先真实执行一次 `flow next --json` 自愈（仅一次，失败不阻断，CLI 的闸门仍是唯一权威）。

**拒绝形态（统一出口，调用方置码后 `return`）**

- **JSON envelope**（`flow advance` / `flow health --fix` 注册了 `--json`）：`INVALID_ARGUMENT` + `detail: { reason: 'preflight-required', hint: 'openfeel flow next --json' }`；退出码 1。
- **人类**：单行 stderr（`flow.preflightRequiredTmpl`）+ `process.exitCode = 1`；**不调用 `process.exit`**，由调用方 `return`（保持其后 catch / 回滚路径可收敛）。
- **legacy 三键**（`flow archive`、`req split`）：顶层键集恒 `['schemaVersion','error','errorKind']`，`error = 'preflight-required'`，**不带 `hint`**；提示只走人类 stderr。
- **`--json` 注册面**：44 个门位中 **4 个**所属命令注册了 `--json` —— `flow advance`（envelope）/ `flow archive`（legacy 三键）/ `req split`（legacy 三键）/ `flow health --fix`（envelope；`--json` 是既有只读视图选项，`--fix --json` 在 strict 下同样输出 envelope）。其余 **40 个门位**对外形态是「人类 stderr + exit 1」；向它们传 `--json` 仍被 Commander 判 unknown option（exit 1），**不产生** envelope。

**接入面：42 个命令 / 44 个门位**（`stage task` 与 `plan scheme create` 各 2 个门位；v1.6.0 补登 `req waive` / `trivial` / `complete` / `body` 四个受门命令）

| 文件 | 命令（门位数） |
|---|---|
| `flow` | `stage add` · `stage remove` · `stage set` · `stage reset` · `advance` · `attempt` · `review add` · `review resolve` · `review update` · `review remove` · `archive` · `repair` · `checkpoint restore` · `migrate` · `health --fix` · `wizard`（16） |
| `stage` | `set` · `task`（`--add` 分支 + 主路径 = 2）· `verify`（v1.5.8）· `create`（5） |
| `plan` | `stage add` · `scheme create`（常规 + `--from-tasks` = 2）· `scheme publish` · `scheme rename` · `scheme remove` · `scheme register`（7） |
| `req` | `add` · `claim` · `release` · `set` · `link` · `advance` · `review`（v1.5.8）· `verify`（v1.5.8）· `waive` / `trivial` / `complete`（v1.5.23）· `split` · `rollover`（v1.5.8 / REQ-030）· `body`（v1.6.0）（14） |
| `config` | `set --sync-stages`（仅同步分支）（1） |
| `view` | `accept`（1） |

**不在接入面（「全部状态写命令」的排除清单，与上表合计即全覆盖）**

| 排除项 | 理由 |
|---|---|
| `chore` | 写工作日志 / `chore.json`，不改 `flow.json.stages` 与阶段状态 |
| `dev sync` | 写 `dev_last*` / `.sync.json`（开发状态记录），不改阶段状态 |
| `config set` 的**非 `--sync-stages` 分支** | 只改 `config.yaml` 项目默认值，不写阶段状态 |
| `config set-lang` | 写全局语言配置（非项目状态） |
| 顶层 `archive <stage>` | 阶段摘要归档域（`core/archive/merge.ts` 写 flow.json），REQ-015 未列；与版本归档 `flow archive` 职责分离 |
| 顶层 `migrate` / `migrate rollback` | legacy 布局迁移逃生通道（另一域），`--dry-run` 已覆盖预览需求 |
| `init` / `update` / `setup` / `project` / `roadmap` / `knowledge` / `model` | 一次性引导 / 文档 / 全局部署类写面 |

**顺序约定**：`参数形状校验` → `NO_INIT / 存在性 / 值域` → **preflight 门** → `首个写盘`。即**非法参数先报错，preflight 后报**（如 `req claim REQ-XXX`、`stage set no-such-stage`、`flow review remove REV-999`、`flow archive bogus`、`plan scheme publish <stage> op-999`、`view accept REV-999`）。为消除遮蔽，`flow review update` / `view accept` / `plan scheme publish|rename|remove|register` 增加**门前只读预检**，且**真值源与判定序都与写函数逐条一致**：

| 命令 | 预检判定序（与写函数同源） |
|---|---|
| `flow review update` | `getReviewItems().some(id)` |
| `view accept` | `listReviews().some(id)` |
| `plan scheme publish` | ① 未注册 → not-found ② `state !== 'draft'` → not-draft ③ 模板不可读（`readOpTemplate`）→ not-found |
| `plan scheme rename` | ① 未注册 → not-found ② stageKey 不可归一（`parseStageId`，先于文件检查）→ not-found ③ 模板缺失 → file-missing |
| `plan scheme remove` | **只认 flow.json 注册键**（不读模板文件；文件存在但未注册 → not-found） |
| `plan scheme register` | 显式 `opId` 时：未注册 ∧ 模板不可读（`readOpTemplate`）→ not-found |

`flow stage reset` 采用「门后置到 `save()` 之前」（核心 `resetStagePhase` 的非法值判定全部在写盘前 `throw`）。

**`--dry-run` 免门（10 处）**：`flow stage remove` / `flow stage reset` / `flow advance` / `flow repair` / `flow migrate` / `flow checkpoint restore` / `flow health --fix` / `flow archive` / `plan scheme remove` / `plan scheme register`。理由：零写盘零收益，且须保住「`--dry-run` 试探 → `flow next` → 真执行」的正当路径。

**恢复通道豁免（2 处，禁止泛化）**：`flow repair` / `flow checkpoint restore` 在 `mgr.isLoaded() === false`（flow.json 损坏/不可读）时**静默放行**。理由：账本只在 `isLoaded()` 时写入 → 损坏态下 strict 会永久死锁，而这两个命令正是修复手段。状态可读时二者**仍受门**；其它命令一律不使用该豁免。

**零写盘保证**：strict 拒绝时，目标文件（`flow.json` / `status.md` / `config.yaml` / `ops/*.md` / 归档与 `.bak`）全部零写盘；`flow repair --backup` 的门在 `.bak` 复制**之前**，且 `--backup` 复制有两个安全前提 —— **`--dry-run` 下一律跳过**（预览模式不写任何文件），**`flow.json` 不可解析时也跳过**（否则会用损坏内容覆盖原本可用的 `.bak`，而 `repair()` 正是靠 `.bak` 恢复）；`config set --sync-stages` 的门在 `setConfigValue` **之前**（config.yaml / status.md / `flow.json.stages[*].workflow_mode` 三处均不落盘）。

**「读命令副作用」白名单（非门拒绝路径的既有写盘，登记备查）**

- `.openfeel/dev/.preflight.json`：`flow next` / `flow status` 记录账本（门只读账本，不刷新它）。
- `.openfeel/tmp/session.json`：`flow stage reset` 在**门后置路径**上会先调 `resetStagePhase` → `getSessionId` → `writeProjectSession`，**仅当环境存在 `CLAUDE_CODE_SESSION_ID`** 时写该会话文件（与 `flow.json` 无关的旁路状态）；属既有会话痕迹，不属状态写盘，未纳入本批次改动。

**legacy 错误值**：`preflight-required`（仅 `flow archive` / `req split` 的 `--json` 形态；判别仍是 `typeof doc.error === 'string'`）。

---

## init — 初始化项目工作区

初始化 OpenFeel 项目工作区，创建 `.openfeel/` 目录结构、配置文件和流水线状态文件。

### 用法

```bash
openfeel init [path]
```

| 参数 | 说明 |
|------|------|
| `path` | 目标项目路径，默认为当前目录 |

### 示例

```bash
# 在当前目录初始化
openfeel init

# 在指定目录初始化
openfeel init ./my-agent-project
```

### 创建的目录和文件

```
.openfeel/
├── config.yaml          # 项目配置
├── flow.json            # 流水线状态核心
├── .info.json           # 用户身份信息
├── roadmap/             # 分期大纲目录
├── plan/                # 计划目录（plan/{series}/stage-{NN}/ 多级结构）
├── kb/                  # 知识库目录
├── dev/                 # 开发记录目录
├── log/                 # 日志目录
├── code_review/         # 代码审查目录
├── bugs/                # Bug 追踪目录
└── tmp/                 # 临时文件目录
```

---

## flow — 流水线状态管理

流水线状态是 OpenFeel 的核心，所有 Agent 通过 `flow.json` 协调工作。

### flow status

显示流水线状态摘要。

```bash
openfeel flow status [--verbose] [-n, --lines <n>] [--json]
```

**`--json`（v1.2.2）**：顶层 4 键固定序 `{schemaVersion,pipeline,stages,counts}`；`pipeline{phase,current{stage,op}}`；`counts{total,done,active}`；`stages[]` **10 键固定序** `id,phase,status,deps,ops,workflowMode,requirementId,reviewTier,effectiveReviewTier,opsSummary`——既有 5 键（`id,phase,status,deps,ops`）键序/类型/值逐字不变，新增 5 键仅追加于其后；`requirementId` 恒在、可空（`null`）；`opsSummary{total,byState}`（`total = ΣbyState`，`byState` 仅含观测到的状态）。人类输出不变。

### flow current

显示当前阶段和操作（phase + op + retry）。

```bash
openfeel flow current [--json]
```

`--json`（v1.2.2）：`{schemaVersion,stage,op,phase}`（均为 string，空态 `''`）。

### flow retry

查询指定操作的重试状态（只读）。

```bash
openfeel flow retry --op <stageId.opId> [--json]
```

`--json`（v1.2.4 A4）：`{schemaVersion,op,attempts,maxAttempts,exhausted,state}`；`attempts = getRetryCount(op)`、`exhausted = attempts >= maxAttempts`。未初始化 → `NO_INIT`；阶段不存在 → `STAGE_NOT_FOUND`；非法 opId / op 不存在 → `INVALID_ARGUMENT`（detail.reason）。

### flow phases

自描述全部合法 phase 与**运行时生效的**流转映射（数据源为 `.openfeel/pipeline.yaml`，缺省回退内置默认表）。

```bash
openfeel flow phases [--mode <full|fast|general>] [--stage <id>] [--json]
```

| 选项 | 说明 |
|------|------|
| `--json` | 以 JSON 输出 `{ schemaVersion, phases, transitions, advanceAccepted, transitionsDiff, workflowMode, reviewTier, displayReviewTier, effectiveReviewTier }`（**9 键**，v1.2.2-stage-96 末位追加 2 键、既有 7 键逐字保留；`phases` = 运行时**存在视图**；`advanceAccepted` = `flow advance` 的**推进白名单**，内置 15；`transitionsDiff` = 运行时转移表与内置默认转移表的**差异报告**，`missing` 列出内置默认有而运行时缺失的 source，使 `pipeline.yaml` 漂移**可见而非静默**；`workflowMode` = 本次展示所依据的工作流模式（v1.1.7 追加，**既有五键语义逐字不变**）；`reviewTier` = 展示档位兼容别名（**v1.2.1-stage-92 末位追加**）；`displayReviewTier` = 展示档位显式名（与 `reviewTier` 同值）；`effectiveReviewTier` = `flow advance` 缺省生效档位，**恒 `full`**） |
| `--mode <mode>` | 显式指定工作流模式（`full` / `fast` / `general`；缺省经 `--stage` / 当前阶段派生） |
| `--stage <id>` | 按指定阶段的模式展示转移表（缺省 = 当前阶段） |

示例：

```bash
openfeel flow phases
openfeel flow phases --json
```

### flow mode

显示当前阶段的工作流模式与来源（**只读**：不写盘、不推进）。

```bash
openfeel flow mode [--stage <id>] [--json]
```

| 选项 | 说明 |
|------|------|
| `--stage <id>` | 目标阶段（缺省 = 当前阶段） |
| `--json` | 以 JSON 输出 `{ schemaVersion, stage, mode, source, modes }`（`source` 五源枚举 `status.md` / `requirement` / `config.yaml` / `profile.yaml` / `builtin`；`modes` 含 `full` / `fast` / `general` 三表，供展示；`general` 为空表——无流水线） |

示例：

```bash
openfeel flow mode
openfeel flow mode --stage v1.1.7-stage-77 --json
```

### flow next

**v1.2.2-stage-96 新增（只读）**：输出当前阶段的调度决策（负责 Agent / 合法下一相位 / 建议命令 / 守卫 / 阻塞项），供适配器单点消费。

```bash
openfeel flow next [--json]
```

| 选项 | 说明 |
|------|------|
| `--json` | 12 键固定序 `{ schemaVersion, stage, phase, phaseLabel, responsibleAgent, workflowMode, reviewTier, effectiveReviewTier, legalNextPhases, suggestedCommand, guards, blockingReviews }` |

- **`responsibleAgent`**：与 `mapPhaseToAgent` 同源（`done → 'none'`）；无活跃阶段 → `'feel'`（显式约定）。
- **`legalNextPhases`**：`getAvailablePhases(stage)` 的**直接可达**目标（非多步 BFS）；顺序 = 转移表遍历序去重；每个元素均被 `flow advance` 接受。
- **`suggestedCommand`**：`openfeel flow advance --stage <stage> --to <target>`；`target` 缺省 `legalNextPhases[0]`，通过路径优先（v1.5.14 / OF-06：`review_pending`→`review_passed`、`test_pending`→`test_passed`）；空集 → `null`。
- **`guards`**：本地化字符串数组，顺序固定 ①无活跃阶段 ②`auto_advance=disabled` ③blocking open REV 非空 ④无合法目标 ⑤展示档位 ≠ 生效档位 ⑥配置组合不一致 ⑦派生阶段 ⑧`archiving` 的 verify 前置（v1.5.14 / OF-06） ⑨关联需求全部终态的阶段收口提示（v1.5.14 / OF-07；要求至少 1 条关联需求）；活跃且健康时 `[]`。
- **`blockingReviews`**：元素键序 `{id,title,priority,op}`；阶段域过滤（`r.op === stage || r.op.startsWith(stage + '.')` ∧ `blocking !== false` ∧ `open`）。
- **空态**：无活跃阶段 → 可空字段全 `null`、数组 `[]`、`responsibleAgent='feel'`；`phase`/`phaseLabel`/`workflowMode`/`reviewTier`/`effectiveReviewTier` 全 `null`。
- **只读**：不写盘、不改 phase、不 `save()`、不 `appendLog`；本版不支持 `--stage`。

### flow advance

推进流水线阶段。

```bash
openfeel flow advance --stage <stage-id> --to <phase> [--op <op-id>] [--review-tier <tier>] [--reason <text>] [--dry-run] [--force]
```

| 选项 | 说明 |
|------|------|
| `--stage <stage-id>` | 阶段 ID（**必填**，可用短名或完整名） |
| `--to <phase>` | 目标阶段（必填）。合法 phase 与转移表见 `openfeel flow phases` |
| `--op <op-id>` | 操作 ID（**可选**，仅用于日志/展示） |
| `--reason <text>` | 原因（v1.3.3 / v1.6.1）：① 本步为 `review_passed → exec_running` 时写入审计键 `rework_reason`；② `--force` 留痕放行时作为 `detail.reason`（缺省 `manual`，与 `gate_overrides` 平铺同层）；其它推进忽略并提示 |
| `--review-tier <tier>` | 审查档位（`full` / `lean` / `skip`；**缺省 `full`**——未显式传时生效档位恒 `full`，展示值按模式派生（见 `flow phases --json.reviewTier` / `displayReviewTier`）；仅显式声明时裁剪审查关，**不可绕过 REV 阻塞检查**）。三档语义：`full` 零裁剪 / `lean` 裁 `scheme_review` / `skip` 裁 `plan_review` + `scheme_review`（代码审查关 / 测试关 / 归档关恒保留）。**裁剪只作用于入边 / 目标侧**——阶段恰停于被裁剪相位时保留出边、可向该档位下游推进；「**进入**被裁剪关」仍不可达。显式 `lean` / `skip` 打印一行非阻断警告；值域非法 → exit 1 零写盘。**注**：源码 help 文案已于 v1.2.3 订正为「缺省=full（零裁剪）」，与本节 / 契约 §12.3 一致 |
| `--dry-run` | 仅验证不修改（预览输出）；**字节级不写盘**（`revision`/phase 不变） |
| `--force` | **留痕放行**（v1.6.0 起语义收敛，v1.6.1 统一 schema）：只跳过非法 phase / 阶段跳跃检查，并把 `allowGateOverride` 传给核心层写 `flow.json.log` 的 `gate_overrides` / `gate_missing` 快照。v1.6.1 起与 `flow stage reset --force` 共用**同一份 `GateOverride` 审计**（键集在 `detail` 上**平铺**）：`{gate_overrides, gate_missing?, by, reason, from, to, at}`（**`from`/`to` 必填**，`gate_missing` 仅计划门有结构化缺项时出现）。**不可绕过**：blocking open REV 门、`archiving → done` 的完成必验门（`stage verify` + 关联需求全 done）、版本归档判据 |
| `--json` | 错误封装开关（v1.2.2）：**仅失败时**在 JSON 模式下输出错误 envelope；成功仍输出人类文本，**不计入成功出口** |

支持的阶段（phase）：`plan_pending`、`plan_review`、`plan_passed`、`scheme_pending`、`scheme_review`、`scheme_passed`、`exec_running`、`review_pending`、`review_failed`、`review_passed`、`test_pending`、`test_failed`、`test_passed`、`archiving`、`done`（以运行时 `pipeline.yaml` 为准，用 `openfeel flow phases` 查看）

> **自动提交防污染（v1.5.8 / REQ-029 P0）**：`--to done` 之后的自动 git commit 先做并发决策——`.openfeel/dev/sessions.json` 中存在**其它 10 分钟内活跃的会话**时**跳过提交**（`git add -A` 一次都不执行），改打印警告并提示手动 scoped commit；工作树无改动（`git status --porcelain` 空）/ 非 git 仓库同样跳过。提交时排除快照目录 `:(exclude).openfeel/checkpoints/**`，消息仍为 `chore: 阶段归档 <stage>`（附注 `session=<id>`）。同时：被推进阶段是 `pipeline.current.stage` 且推进到 `done` 时，`current` 自动切到**插入序第一个非 done 阶段**（op 置空），done 阶段不再占据焦点。

> **完成必验门（v1.5.8 / REQ-027）**：**进入** `done`（`fromPhase !== 'done'`）额外要求 ① `stages[id].verification.result === 'pass'`（先 `openfeel stage verify <id> --result pass --kind test|manual|build --by <人> --note <结论>`，仅 `archiving` 相位可记录）；② 该阶段关联需求（`stageRequirementIds`）**全部 `done`**（`cancelled` / `rejected` 也算未完成——保守口径；零关联阶段空集放行）。任一不满足 → refusal（`INVALID_ARGUMENT`/1，`--json` 下为 envelope；`detail` 含 `verificationMissing` / `incompleteRequirements`），零写盘零审计。判据单点为 `FlowManager.describeStageDoneGate`（命令层门与 `advanceStagePhase` 核心门同源）；`--dry-run` 只预览相位路径、不预演证据门。

> **执行前计划门（v1.6.0 / REQ-056 / REV-014）**：本次推进的相位路径**跨越** `exec_running`（`crossesExecRunning`：`fromPhase` 严格早于 `exec_running` 且 `targetPhase` 等于或晚于 `exec_running`；因此 `--force` 单跳 `plan_passed → review_pending` 同样触发，已在 `exec_running` 及之后的阶段不重复触发）时，要求 ① 阶段 `plan.md` 存在**且写实**；② 每个「在办」需求（`scheduled` / `in_progress`，全局扫描，含零关联阶段与 `general` 需求）都有写实的 `.openfeel/plan/reqs/REQ-NNN.plan.md`。缺失/占位空壳 → `STAGE_PLAN_GATE`/refusal/1，`detail = {stagePlanMissing, stagePlanUnfilled, requirementsMissingPlan[], requirementsUnfilledPlan[]}`，**零写盘**（`--json` 下为 envelope）。`--force` → 放行并在 `flow.json.log` 的 `advance_stage_phase` 条目记 `detail.gate_overrides=['plan']` + `detail.gate_missing` 快照。判据单点在 `src/core/plan/filled.ts`（`isStagePlanFilled` / `isRequirementPlanFilled`）；命令层镜像（`src/commands/flow.ts:1259-1276`）只负责 envelope 形状，拦截在核心层 `advanceStagePhase`。

> **账本陈旧门（v1.6.0 / REQ-059）**：`targetPhase === 'done' && fromPhase !== 'done'` 且 `getDevStatus().due === true` → `DEV_SYNC_STALE`/refusal/1，零写盘。顺序保证：`advanceStagePhase` 入口先跑 `maybeSyncDevStatus()`（正常路径同步成功即 `due=false`，不会触发），只有**同步本身失败/落盘不可写**才拦；`--force` 同样留痕（`gate_overrides` 追加 `'dev_sync'`）。可构造性复现见 `test/core/dev-status.test.ts`（T059.4）。

> **general 强制链在需求级（v1.6.0 / REQ-058）**：`general` 的**阶段级转移表仍为空**（`flow phases --mode general` 不变；阶段级 `general` 在写入面即被拒），强制链落在**需求生命周期**——`general` 需求与零关联阶段的 `fast`/`full` 需求在 `→in_progress` 前必须有写实计划（`REQ_PLAN_GATE`），`→done` 前必须有计划回写证据（`REQ_PLAN_DEVIATION`）。有阶段的 `full`/`fast` 需求由本节计划门覆盖，不重复判。

### flow stage add

新增流水线阶段（**注册层**：仅注册 `flow.json`，不创建 `plan/` 目录；通常应使用 `openfeel plan stage add`）。

```bash
openfeel flow stage add <stageId>
```

### flow stage remove

移除流水线阶段（安全校验；默认仅注销 `flow.json` 注册，不删除 `plan/{series}/{stageDir}/` 目录）。

```bash
openfeel flow stage remove <stageId> [--force] [--dry-run] [--purge]
```

| 选项 | 说明 |
|------|------|
| `--force` | 越过安全校验（`ops` 非空 / 当前活跃阶段 / 被其它阶段 `deps` 引用） |
| `--dry-run` | 仅预览（复用安全校验，呈现引用者），不写盘 |
| `--purge` | 同时删除 `plan/{series}/{stageDir}/` 目录；TTY 下二次确认，非 TTY 须配 `--force` |

默认拒绝条件：阶段仍有未归档 `op`、为当前活跃阶段、被其它阶段 `deps` 引用。移除当前阶段后 `pipeline.current.stage` 自动回退首个非 `done` 阶段（无则清空），并写入 `remove_stage` 审计日志。

> 建议先 `--dry-run` 预览；`--force` 移除被依赖阶段**不会**清理引用方 `deps` 中的悬空项（保留 + 日志 `referencing`/`snapshot` 使失真可审计）。

### flow stage reset

**精准复位**阶段 phase（v1.1.4-stage-65）。允许**回退**（不受正向 `transitions` 限制），受**合法 phase 值域**与 `to=done` 的**阻塞 REV 检查**约束；写 `phase` 后按 `mapPhaseToStageStatus` 投影同步 `status`，审计 `reset_stage_phase`，不触发归档 commit、不写 checkpoint 快照。

```bash
openfeel flow stage reset <stageId> --to <phase> [--dry-run] [--force] [--reason <text>]
```

| 选项 | 说明 |
|------|------|
| `--to <phase>` | 目标 phase（**必填**，须为合法 phase，如 `review_pending` / `test_pending` / `done`；合法值见 `openfeel flow phases`） |
| `--dry-run` | 仅预览（零写盘），打印 `阶段: from → to`（含投影 `status`） |
| `--force` | **v1.6.0 / v1.6.1**：复位到 `exec_running` 时越过计划门——与 `flow advance` **同一份 `GateOverride` 审计**，放行并在 `flow.json.log` 的 `reset_stage_phase` 条目 `detail` 上**平铺**记 `{gate_overrides, gate_missing?, by, reason, from, to, at}`（含 `from`/`to`）；**不加则拒绝**（`STAGE_PLAN_GATE`，零写盘）并提示两条出路（补计划文件 / 加 `--force`） |
| `--reason <text>` | v1.6.1：`--force` 留痕原因（写入 `detail.reason`；缺省 `manual`）；无 `--force` 时忽略 |

> `flow advance` 是正向推进，`flow stage reset` 是其**对称复位**能力（可回退）；`to=done` 时同样受 blocking open REV 拦截。**复位不是绕过口**：`--to exec_running` 复检与 exec 门**同一谓词**（`describeStagePlanGate`），无隐式放行。

**preflight（v1.5.6）**：`flow stage add` / `stage remove` / `stage set` / `stage reset` 全部受门；`stage remove` / `stage reset` 的 `--dry-run` 免门。`stage reset` 的门**后置到 `save()` 之前**（`resetStagePhase` 的阶段存在 / `--to` 值域 / REV 阻塞判定全部在写盘前 throw），故 `--to bogus` 仍先报非法值。详见 [preflight 写命令闸](#preflight-写命令闸v156)。

### flow attempt

记录执行结果。

```bash
openfeel flow attempt --op <op-id> --result <pass|fail> [--reason <text>]
```

| 选项 | 说明 |
|------|------|
| `--op <op-id>` | 操作 ID（必填） |
| `--result <pass\|fail>` | 执行结果（pass 通过 / fail 失败） |

### flow review

审查条目管理。

```bash
# 添加审查条目（op 级）
openfeel flow review add --op <op-id> --title <title> [--auto-fix] [--blocking <bool>]
# 添加审查条目（阶段级；v1.3.3，fast 无 op 场景）
openfeel flow review add --stage <stage-id> --title <title> [--blocking <bool>]

# 解决审查条目
openfeel flow review resolve <rev-id>
```

| 选项 | 说明 |
|------|------|
| `--op <op-id>` | 操作 ID（与 `--stage` 二选一，如 `stage-01.op-001`） |
| `--stage <stage-id>` | 阶段 ID（v1.3.3）：未提供 `--op` 时挂**阶段级 REV**（`op = stageId`，参与 blocking 门与归档摘要；不参与 `flow attempt` / `flow retry`） |
| `--title <title>` | 审查标题（可选；缺省为「说明: <op/stage>」） |
| `--auto-fix` | 标记为可自动修复（**必须同时提供 `--op`**） |
| `--blocking <bool>` | 是否为阻塞项（**默认 `true`**，REV 阻塞闭环核心语义） |

> `--op` 与 `--stage` 均未提供 → exit 1；`--auto-fix` 无 `--op` → exit 1。含点 stageId（如 `v0.0.1-stage-01`）在 `--stage` 路径下**不**走 `lastIndexOf('.')` 的 op 解析（v1.3.3 P0-2）。

### flow recover

**v1.2.2 新增 `--json`**：跨会话上下文恢复（流水线状态、阻塞原因、待处理任务）。

```bash
openfeel flow recover [--json]
```

`--json`：`{schemaVersion,initialized,phase,currentOp,stageStatus,blockedBy,pendingTasks,stageStats}`；未初始化 → `initialized:false` + `phase/currentOp/stageStatus/blockedBy:null` + `pendingTasks:[]` + `stageStats:{}`（exit 0，镜像人类）。

### flow checkpoint list

**v1.2.2 新增 `--json`**：列出所有（或指定阶段的）Checkpoint 快照。

```bash
openfeel flow checkpoint list [stage] [--json]
```

`--json`：`{schemaVersion,stage,checkpoints,count}`；`stage` 可空（`null` = 全部）；未初始化与空集合同形 `checkpoints:[]` + `count:0`（exit 0）。

### flow log

查看操作日志。

```bash
openfeel flow log [--last <n>] [--json]
```

| 选项 | 说明 |
|------|------|
| `--last <n>` | 显示最近 n 条日志（默认 10） |
| `--json` | v1.2.2：`{schemaVersion,count,entries[]{time,agent,action,detail}}`；`time` 原始 ISO（不截断）；空日志与未初始化同形 `entries:[]` + exit 0 |

### flow metrics

展示 Agent 性能指标；v1.5.6 起人类输出追加「流程健康」块（**代理指标**，`--json` 契约不变）。

```bash
openfeel flow metrics [--json]
```

| 选项 | 说明 |
|------|------|
| `--json` | `{schemaVersion,agents}`（顶层键集/键序**冻结**，v1.5.6 零变更） |

**流程健康（v1.5.6-stage-116，仅人类输出）**：不加监控、不告警、不写指标文件，只从已存在的两份账本（`flow.json.log` + `.openfeel/dev/.preflight.json`）推导三项：

```text
── 流程健康 ──
  resumed 比例: 0/17 (0.0%) · 另有 3 条不可判定
  plan_pending → plan_review 平均停留: 10m 35s (n=3)
  最近 preflight: 2026-10-31T12:13:31 @ 8h 19m 前（已过期）
```

> 上面三行是**构造输入算出的样例**（固定假时钟 + fixture），不是对某个真实仓库的断言。

| # | 指标 | 口径 |
|---|---|---|
| 1 | resumed 比例 | 窗口内 `action === 'advance_stage_phase'` 且 `detail.resumed` 为**布尔**的条目（分母）；分子为 `resumed === true`。`reset_stage_phase` **不计入**（返工 ≠ 推进恢复）。`labeled === 0` → 「无数据」，**不输出 `0.0%`**；**恒**外显「另有 N 条不可判定」 |
| 2 | `plan_pending → plan_review` 平均停留 | 逐 `plan_review` 事件配对：锚点复用 `src/core/phase-entered.ts` 的**唯一实现**（`advance` / `reset` / `register_stage` / `add_stage`）；`add_stage` 仅当 `detail.phase` 缺失或为 `plan_pending` 时算锚。行内**恒**带 `(n=…)` 或「无样本」，`n=1` 标「样本不足」 |
| 3 | 最近 preflight | 只读 `.openfeel/dev/.preflight.json`（1× `existsSync` + ≤1× `readFileSync`；**不调用** `recordPreflight`，绝不刷新账本）；超过窗口（缺省 10 分钟，`OPENFEEL_PREFLIGHT_MAX_AGE_MS` 可配）标「已过期」；无记录 / 时间戳不可解析各有专门文案 |

**窗口**：`PROCESS_HEALTH_WINDOW = MAX_LOG_ENTRIES`（=200，全保留条目）。不设「最近 50 条」：那会让 n≈1，把「无样本」误当结论。

**局限（必读）**

- **token 无法直接测**：OpenFeel 不持有模型用量（无 API 账单、无 tokenizer 回调）⇒ 三项全是**代理指标**，只回答「流程行为是否变化」，**不回答「省了多少 token」**。
- **resumed 有结构性偏倚**：阶段出生即 `plan_pending`（写 `phase` 而非 `to`）⇒ 每个阶段第一条 advance 恒不可判定 ⇒ `unlabeled ≥ 阶段数`，故必须外显「另有 N 条不可判定」；`unlabeled` **不进口径**。
- **低 resumed 比例不能证明闸门有效**：单会话长跑里 `resumed=false` 是常态；`session_id` 为 `proc:` 前缀时整体省略（不可判定）。
- **dwell 是「入口摩擦」proxy**：只测「建阶段 → 计划过闸」的等待，不含方案/执行/审查耗时。
- **preflight 年龄只证明「读过状态」**：年龄小 ≠ 读的是当前 revision，也 ≠ 写命令必然合规（`warn` 模式仅提示）。
- **三项不能单点判「形式主义」**：需与 `flow log` 失败回环、REV 数量、`attempt_fail_*` 频次合看。
- **已评估、显式降级到 1.5.7**：`preflight` 拒绝次数 / `feel_next` 调用次数 / 主会话直写+自审占比——均需新增埋点或写盘计数器，违反本阶段「零运行时开销 / 不新增写盘」边界。

**零运行时开销**：`--json` 分支在健康块之前早返回 ⇒ **零新增 I/O**（不读账本、不写账本）；人类分支最多 1 次约 120B 的账本读取；单次 O(n)（n ≤ 200），无缓存 / 定时器 / 监听。

### flow health

流水线健康检查（`flow.json` / 跨文件一致性 / 僵尸状态 / `config.yaml` 等）。

```bash
openfeel flow health [--quick] [--json] [--fix] [--dry-run]
```

| 选项 | 说明 |
|------|------|
| `--quick` | 仅检查关键项（phase/current 合法性），跳过其余检查 |
| `--json` | JSON 单文档输出（`schemaVersion,ok,items,reconciled`；`items[]{name,status,detail}`；`reconciled` **恒在**，非 `--fix` 时为 `null`；`ok:false` 仍为成功文档 + exit 1） |
| `--fix` | 状态对账：以 phase 投影为权威，仅回写 `status.md` 的「状态」字段 |
| `--dry-run` | 与 `--fix` 组合，仅预览不写盘 |

**`--fix` 权威口径（v1.1.4-stage-62）**：权威值 = `mapPhaseToStageStatus(phase)`（`phase` 为单一事实源，`status` 是其**粗粒度投影**）；**仅回写 `status.md` 的「状态」行**（执行模式/自动推进/当前任务/状态记录等独立字段绝不触碰），**批量遍历全部阶段**；`--fix --dry-run` 零写盘；幂等（已一致不写）。`flow advance` **不回写** `status.md`，故 `--fix` 为**唯一批量对账/回写入口**（D3）。

- **preflight（v1.5.6）**：仅 `--fix` 真写路径受门；`--fix --dry-run` 免门。strict 拒绝时 `status.md` 零写盘。详见 [preflight 写命令闸](#preflight-写命令闸v156)。

### flow checkpoint restore

从 Checkpoint 快照恢复 `flow.json`（v1.1.4-stage-65）。**无 `--stage` 为全量覆盖**（需 `--force`，**最后手段**）；**`--stage <id>` 仅回退该阶段子树**（其它阶段与 `pipeline` 其余字段不动）；**`--dry-run` 只读差异预览**（零写盘）。

```bash
openfeel flow checkpoint restore <checkpoint-file> [--force] [--stage <id>] [--dry-run]
```

| 选项 | 说明 |
|------|------|
| `--force` | 确认恢复（覆盖 `flow.json`）；执行恢复时必填，`--dry-run` 不需要 |
| `--stage <id>` | 仅回退指定阶段子树（选择性恢复；缺省=全量覆盖） |
| `--dry-run` | 仅预览差异（列出 `阶段: fromPhase(fromStatus) → toPhase(toStatus)`），**零写盘**，不要求 `--force` |

- 快照文件名仅允许纯文件名（**拒绝路径分隔符 / `..`**，防路径穿越）；恢复前将当前 `flow.json` 备份为 `.bak`；乐观并发 `revision` 校验（磁盘被并发修改时拒绝）。
- 选择性恢复时子树 `status` 按 `phase` 投影（单一事实源），且**仅当 `pipeline.current.stage` 指向该阶段时**同步 `current.op`。
- **preflight（v1.5.6）**：受门；`--dry-run` 免门；**`flow.json` 不可读（`isLoaded() === false`）时豁免放行**（恢复通道，否则 strict 死锁）。详见 [preflight 写命令闸](#preflight-写命令闸v156)。

### flow repair / flow migrate / flow wizard

```bash
openfeel flow repair [--dry-run] [--backup] [--prune-orphans]
openfeel flow migrate [--dry-run] [--no-backup]
openfeel flow wizard
```

- `flow repair`：检测并修复 `flow.json` 常见问题（解析失败可从 `.bak` 恢复 / 重建）。
- `flow migrate`：把旧版（v4.0 全局 `phase`）迁移到新版（v4.1 阶段级 `phase`）。
- `flow wizard`：交互式推进（**非 TTY 直接拒绝**并给出指引，不渲染 ANSI）。
- **preflight（v1.5.6）**：三者均受门。`repair` / `migrate` 的 `--dry-run` 免门；`repair` 在 `flow.json` 不可读时**豁免放行**（恢复通道），且门在 `--backup` 复制 `.bak` **之前**（strict 拒绝时零写盘）；`wizard` 在交互循环前**一次**判定。详见 [preflight 写命令闸](#preflight-写命令闸v156)。

### 故障恢复路径

> **顺序即优先级**。`flow stage reset` / `checkpoint restore` 改写 `flow.json`；`flow health --fix` 仅回写 `status.md` 的「状态」字段。

```
① flow health（诊断，只报告）
② flow stage reset <id> --to <phase>（精准复位单阶段）       ← 首选
③ checkpoint restore <file> --stage <id> --dry-run（预览）→ 去 --dry-run 执行（按阶段回退）
④ checkpoint restore <file>（无 --stage，全量覆盖）          ← 最后手段
⑤ flow health --fix（对账 status.md「状态」，仅该字段）
```

### flow archive &lt;version&gt;

执行 flow.json 版本分片归档（v1.2.0-stage-78）。**判据门**：该版本**全部阶段 done** 且**无 blocking open REV**（不满足即拒绝，exit ≠ 0，**零写盘**；**不设 `--force`**）。归档落点 `.openfeel/flow-archive/{version}.json`；采用两步事务顺序保证一致性。**发布软门（v1.5.8 / REQ-030）**：该版本仍有未完成需求（非 done/cancelled/rejected）时缺省拒绝（exit 1，零写盘），须显式 `--allow-unfinished` 才继续（仍会保留未完成需求在 flow.json）；该版本**终态**需求随归档移入归档文件并从 flow.json 删除。

```bash
openfeel flow archive <version> [--dry-run] [--allow-unfinished] [--no-commit] [--json]
```

| 选项 | 说明 |
|------|------|
| `--dry-run` | 仅预览（判据门 / 软门照常校验；零写盘） |
| `--allow-unfinished` | **发布软门**：显式放行「该版本仍有未完成需求」；缺省拒绝且零写盘。人类模式给 stderr 警告；JSON 模式不输出警告（保持 stderr 零输出） |
| `--no-commit` | **v1.5.24 / REQ-046**：归档后**不自动提交**。缺省会自动提交归档产物（`chore: 归档 <version>（版本分片）`），且**只暂存 `.openfeel/flow.json` / `flow.json.bak` / `flow-archive/` / `requirements/`**——不会把源码或文档的 WIP 混进发布提交；非 git / 无变更 / 有并发会话时跳过并提示，`git commit` 失败时给人读模式与 `--json` 模式都写一行 stderr（失败必须有信号） |
| `--json` | 结构化输出。**成功（10 键）**：`{schemaVersion,version,stages,reviews,log,dryRun,eligible,unfinishedStages,blockingReviews,requirements}`（`eligible` 成功恒 `true`，两数组恒 `[]`，`requirements` = 随版本归档的终态需求数，**末位追加键**）；**gate-rejected（9 键）**：`{schemaVersion,error(string),version,notDone,blockingOpen,eligible,unfinishedStages,blockingReviews,errorKind}`；**发布软门拒绝**：`{schemaVersion,error:'unfinished-requirements',version,unfinished,counts,errorKind}`（legacy 形态，`unfinished:string[]`、`counts{done,unfinished,other,total}`）。判据与门禁同源；`--dry-run` 零写盘。**自动提交在 JSON 模式下静默执行**（不污染单文档输出，10 键不变） |

**与顶层 `openfeel archive <stage>` 区分**：顶层命令是**阶段摘要归档**，`flow archive` 是 **flow.json 版本分片归档**，二者职责不同；常规命令不读 `.openfeel/flow-archive/**`（`flow health` 仅目录清单级对账；`req list --include-archived` / `req show` 是显式只读例外）。

- **preflight（v1.5.6）**：受门（判定在**判据门 / 软门之后** → 夹具须本身 eligible）；`--dry-run` 免门；拒绝形态为 **legacy 三键** `{schemaVersion, error:'preflight-required', errorKind:'refusal'}`（无 `hint`）。详见 [preflight 写命令闸](#preflight-写命令闸v156)。

### flow archive list

列出已归档版本及计数（只读；引擎字典序）。`counts` 为 `{stages,reviews,log,requirements}`——`requirements` 为 **v1.5.8 追加键**；老归档文件无该键（读侧不注入，视同 0）。

```bash
openfeel flow archive list
```

### flow archive show &lt;version&gt; [--json]

查看指定归档版本（只读；人类输出 = counts + 阶段概览）。

```bash
openfeel flow archive show <version> [--json]
```

---

## roadmap — 分期大纲管理

### roadmap create

创建分期大纲（版本号如 1.0、2.0）。

```bash
openfeel roadmap create <version>
```

### roadmap show

显示分期大纲内容。

```bash
openfeel roadmap show [version] [--json]
```

不传版本号时列出所有分期大纲。

**`roadmap show --json`（v1.2.4 A4）**：`{schemaVersion,version,milestones}`；`milestones[]{title,theme,stage,deliverable}` 由 `## 里程碑` 表格**表头驱动**解析（兼容 3/4 列历史格式，缺列 `null`）；不传版本 → `version:null,milestones:[]`（exit 0）；版本不存在 → `INVALID_ARGUMENT`/refusal/1；人类输出逐字不变。

### 示例

```bash
openfeel roadmap create v1.0
openfeel roadmap show v1.0
```

---

## plan — 工作阶段与操作方案管理

Plan 命令管理三层计划体系中的工作阶段（Stage）和操作方案（Op/Scheme）。

### plan stage add

添加工作阶段（**完整入口（推荐）**：创建目录 + `overview.md`/`status.md` + 注册 `flow.json`；仅需注册请用 `openfeel flow stage add`）。

```bash
openfeel plan stage add <name> [--deps <ids...>] [--tasks <items...>] [--exec-mode <manual|auto>] [--auto-advance <enabled|disabled>] [--workflow-mode <full|fast|general>]
```

| 参数/选项 | 说明 |
|------|------|
| `name` | 阶段 ID（如 `stage-01`、`v1.1.2-stage-41`） |
| `--deps <ids...>` | 依赖阶段 ID 列表（空格或逗号分隔，如 `--deps a b` 或 `--deps a,b`） |
| `--tasks <items...>` | 初始任务列表（生成到 `status.md`；不传保持 `> 待补充`） |
| `--exec-mode <manual\|auto>` | 执行模式，**显式覆盖 config 默认**（值域非法 → exit 1 且不建阶段） |
| `--auto-advance <enabled\|disabled>` | 自动推进，**显式覆盖 config 默认**（值域非法 → exit 1 且不建阶段） |
| `--workflow-mode <full\|fast>` | 工作流模式，**显式覆盖 config 默认**（值域非法 → exit 1 且不建阶段；骨架 `status.md` 在「自动推进」行后增「工作流模式」行，v1.1.7-stage-75） |

示例：

```bash
openfeel plan stage add stage-01
openfeel plan stage add v1.1.2-stage-41 --deps v1.1.2-stage-40
openfeel plan stage add v1.1.4-stage-63 --exec-mode auto --auto-advance enabled
openfeel plan stage add v1.1.7-stage-78 --workflow-mode full
```

创建 `plan/{series}/{stage-NN}/` 目录，包含 `overview.md`（含「## 依赖」）和 `status.md`，并写入 `flow.json.stages[fullStageId].deps`。非法 stageId 会报错并给出建议名。**阶段初值继承**：未显式传 `--exec-mode`/`--auto-advance` 时，新 `status.md` 的 `执行模式`/`自动推进` 取 `.openfeel/config.yaml` 的 `defaults`（缺失/非法逐键回退内置默认）；显式选项优先于 config 默认（v1.1.4-stage-63）。**工作流模式初值继承（v1.1.7-stage-75）**：同上口径——未显式传 `--workflow-mode` 时取 `config.yaml` 的 `defaults.workflow_mode`（缺失/非法回退内置默认 `fast`；本仓自举显式 `full`）；`flow.json` 同步写冗余字段（不参与级联，读取权威恒为 `status.md`）。

### 阶段创建入口关系

| 入口 | 层级 | 行为 | 定位 |
|------|------|------|------|
| `openfeel plan stage add <name>` | **完整层（推荐）** | 建目录（`overview.md` + `status.md`）+ 注册 `flow.json` | 唯一建目录入口 |
| `openfeel flow stage add <stageId>` | **注册层** | 仅注册 `flow.json`，不建目录 | 轻量注册 / 特殊场景 |
| `openfeel stage create <stageId>` | **注册层（已弃用）** | 与 `flow stage add` 等价（均走 `FlowManager.addStage`） | 兼容保留，建议迁移 |

- 三个入口均对非法 stageId 报错并给出建议名（`stage-NN` 或 `vX.Y.Z-stage-NN`）。
- `stage create` 已弃用：功能保留，TTY 下输出 `[deprecated]` 提示（非 TTY 静默），正式移除不早于 v1.2。

### 阶段 ID 归一化与 plan 目录映射（v1.3.3）

`flow.json` 的 stageId 是**权威键**，`plan/` 目录是**派生组织单位**。三个入口共享同一归一化（`parseStageId` / `normalizeStageId`），`plan stage add` 成功时会回显实际目录（可对账）。

**归一化规则**（输入 → `fullStageId`）：

| 输入形态 | 示例 | 归一化结果 | 说明 |
|------|------|------|------|
| 短名 | `stage-99` | `v1.0.0-stage-99` | 默认系列 `v1` + 默认版本 `v1.0.0` |
| 完整四级 | `v1.3.3-stage-104` | `v1.3.3-stage-104` | 原样保留 |
| 历史主版本 | `v4-stage-04` | `v4-stage-04` | 原样保留 |
| 非法 | `foo` / `v1` | 拒绝（exit 1） | 报错并给出建议名 |

**目录映射规则**（`stageId` → `.openfeel/plan/{series}/{stageDir}/`）：

| stageId | series | stageDir | 实际目录 |
|------|------|------|------|
| `v0.0.1-stage-1` | `v0` | `stage-1` | `.openfeel/plan/v0/stage-1/` |
| `v1.3.3-stage-104` | `v1` | `stage-104` | `.openfeel/plan/v1/stage-104/` |
| `stage-05`（短名） | `v1` | `stage-05` | `.openfeel/plan/v1/stage-05/` |

- `series` = 版本段首段（`MAJOR`）；`stageDir` = `stage-{NN}`（保留原始数字，含前导零）。
- 同一 `(series, stageDir)` 被两个不同 stageId 命中 → 阶段目录冲突（拒绝写入）。
- **目录占用（v1.5.7）**：目录按 `(series, stageDir)` 组织、版本前缀不进路径，归档阶段的残留目录会被同号的其它版本 stageId 命中。若 `status.md` 标题声明的**完整 stageId** 与请求不同，或该阶段已有归档日志（`.openfeel/log/archive-<stage>.md`）→ 拒绝（exit 1），提示占用目录、归属阶段与建议新编号。整版归档（`meta.archived_versions` 命中）只提示、不阻断；目录无 `status.md` 时按无法判定归属放行（兼容「先落目录、后注册」）。
- `plan stage add` 输出示例：`已创建阶段: v1.3.3-stage-104` + `已创建阶段: v1.3.3-stage-104（目录：.openfeel/plan/v1/stage-104/）`。
- **聚焦**（v1.3.3）：三个入口创建/注册成功后**原子设置** `pipeline.current.stage`，`flow next` 无需额外 `advance` 即可给出活跃阶段；`flow next` 在 current 为空时也会从 `stages` 只读派生（插入序首个非 done，不写盘）。

### plan stage list

列出所有工作阶段。

```bash
openfeel plan stage list [--json]
```

输出示例：

```
- stage-01  .openfeel/plan/v1/stage-01/
- stage-02  .openfeel/plan/v1/stage-02/
```

**`plan stage list --json`（v1.2.4 A2）**：`{schemaVersion,stages,count}`；`stages[]` 七键 `id,phase,status,deps,workflowMode,opsTotal,opsDone`，数据源为 **flow.json 注册阶段**（声明序）；空态 `stages:[]` + `count:0` + exit 0。JSON 为调度视图，人类输出保持计划目录清单（两种视图）。

### plan scheme create

创建操作方案。

```bash
openfeel plan scheme create <stage> [title] [--draft] [--from-tasks]
```

| 参数/选项 | 说明 |
|------|------|
| `stage` | 阶段名（如 stage-01） |
| `title` | 方案标题（**可选**；使用 `--from-tasks` 时省略——标题由任务行派生，二者互斥） |
| `--draft` | 创建为 draft（未发布态），须经 `plan scheme publish <stage> <opId>` 发布为执行态 |
| `--from-tasks` | 从阶段任务表**机械生成** `ops/op-NNN.md` 骨架 + `ops/deps.yaml` 占位（**不调用任何 Agent**；幂等前缀锚定——已铺任务跳过、`deps.yaml` 占位不覆盖；无待铺任务输出「无待铺任务」，v1.1.7-stage-75） |

示例：

```bash
openfeel plan scheme create stage-01 "实现核心功能"
```

在 `plan/v1/stage-01/ops/` 下创建 `op-001_实现核心功能.md`，按固定模板生成内容（目标、实施步骤、产出文件、自测清单、修正记录），并同步到 `flow.json`。

**序号与告警（v1.1.4-stage-64）**：新 op 序号取**「ops/ 目录文件 ∪ flow.json 注册键」的最小未用正整数**（空位回填——若注册键存在空洞则复用最小空洞，防止注册键与文件序列脱节导致的跳号）；创建后若目标阶段存在**未注册的 op 文件**（fileOrphans），向 stderr 输出告警并提示 `openfeel plan scheme register <stage>` 补注册（**告警不阻断创建**，正解为补注册而非覆盖既有文件）。

### plan scheme register

补注册 `ops/` 中**未注册的 op 文件**（fileOrphans：有 op 文件、`flow.json` 无对应注册键）。

```bash
openfeel plan scheme register <stage> [opId] [--dry-run]
```

| 参数/选项 | 说明 |
|------|------|
| `stage` | 阶段名（如 stage-01） |
| `opId` | 操作方案 ID（可选）；省略则补注册该阶段**全部** fileOrphans |
| `--dry-run` | 仅预览将注册的条目，**零写盘** |

示例：

```bash
# 预览该阶段全部待补注册项
openfeel plan scheme register stage-01 --dry-run

# 补注册指定 op
openfeel plan scheme register stage-01 op-002

# 补注册全部
openfeel plan scheme register stage-01
```

- **注册默认**：`state=pending`、`assignee=openfeel-executor`、`attempts=0`、`max_attempts=3`，`title` 取自文件内容首行（回退文件名），审计动作 `register_op`。
- **对称关系**：`plan scheme remove` 从 `flow.json` 删除注册键（不删文件）；`plan scheme register` 反向补全（不新写文件），两者构成对账闭环。与 `flow repair --prune-orphans`（仅清**键孤儿**）方向相反——文件孤儿的补注册出口为 `plan scheme register`。
- **删除保护（v1.5.16 明确）**：`plan scheme remove` 默认拒绝删除 `state=done` 或存在 checkpoint 进展的 op（需 `--force`）——保护审计链与快照引用。临时 / 复核用 op 建议保持 `draft`，或删模板文件后用 `flow repair --prune-orphans` 清键孤儿。
- `opId` 已注册时报 no-op；`opId` 对应文件不存在时报错。

**preflight（v1.5.6）**：`plan stage add` / `plan scheme create`（常规 + `--from-tasks`）/ `publish` / `rename` / `remove` / `register` 全部受门；`scheme remove` / `scheme register` 的 `--dry-run` 免门。`publish` / `rename` / `remove` 与显式 `opId` 的 `register` 在门前做**只读存在性预检**（`flow.json` 注册键 / `ops/*.md`，与写函数同一真值源）→ `op-999` 报「未找到」而非 preflight；`plan scheme remove` 的「孤儿（无模板文件）可直接注销」能力保持不变。详见 [preflight 写命令闸](#preflight-写命令闸v156)。

### plan scheme list

列出操作方案。

```bash
openfeel plan scheme list [stage] [--json]
```

| 参数 | 说明 |
|------|------|
| `stage` | 阶段名（可选，不传则列出所有） |
| `--json` | v1.2.2：`{schemaVersion,stage,count,schemes[]{stage,opId,title,filePath,draft,fill}}`；`filePath` 为项目根相对路径；`draft` 为既有 opId 全局匹配口径（flow.json 全阶段 `state:'draft'`）；`fill` 经 `detectFillState`；`stage` 可空（`null` = 全部） |

---

## instructions — 生成结构化指令

为指定 artifact 生成结构化 XML/JSON 指令。

```bash
openfeel instructions <artifactId> --change <name> [--json] [--schema <name>]
```

| 参数/选项 | 说明 |
|-----------|------|
| `artifactId` | 目标 artifact ID（如 proposal、implementation） |
| `--change <name>` | 变更名称（必填，如 feat-login） |
| `--json` | 输出 JSON 格式（默认 XML） |
| `--schema <name>` | Schema 名称（默认 spec-driven） |

示例：

```bash
# 生成 XML 指令
openfeel instructions proposal --change feat-auth

# 生成 JSON 指令
openfeel instructions implementation --change feat-auth --json
```

---

## view — 审查条目管理

Reviewer Agent 使用此命令管理审查条目。

### view list

列出审查条目。

```bash
openfeel view list [--op <id>] [--json]
```

| 选项 | 说明 |
|------|------|
| `--op <id>` | 按操作 ID 过滤 |
| `--json` | v1.2.2：`{schemaVersion,count,reviews[]}`；`reviews[]` 10 键 `id,op,status,priority,title,filed_by,filed_at,blocking,canAutoFix,autoFixDetail`；`blocking` 缺省 `true`（`!== false`）；`canAutoFix` 缺省 `false`；`autoFixDetail` 可空；空态 `reviews:[]`；内部异常 JSON `INTERNAL_ERROR`/3（人类 1） |

### view accept

验收审查条目。

```bash
openfeel view accept <rev-id>
```

| 参数 | 说明 |
|------|------|
| `rev-id` | 审查条目 ID（如 REV-001） |

- **preflight（v1.5.6，REV-007）**：受门。该命令把 REV 置 `closed`，可清掉 **blocking open REV** 从而绕过 `flow advance --to done` / `flow archive` 的阻塞门，故必须受门。门前做 REV 存在性**只读预检**（`listReviews()`）→ `REV-999` 报「未找到」而非 preflight；strict 拒绝时 `flow.json` 零写盘。详见 [preflight 写命令闸](#preflight-写命令闸v156)。

---

## archive — 阶段归档

Archiver Agent 使用此命令归档已完成阶段。

```bash
openfeel archive <stage> [--json] [--force] [--skill <slug>]
```

| 参数/选项 | 说明 |
|------|------|
| `stage` | 阶段名称（如 stage-01） |
| `--json` | v1.2.2：`{schemaVersion,stage,archivePath,opsCount,reviewsCount,knowledgeExtracts}`；**v1.5.8 追加** `generated{releaseNotes,skills,requirements}`（既有 6 键键序不变；`releaseNotes`/`skills` 为项目根相对路径）；`archivePath` 为绝对路径；失败（阶段不存在 / 未初始化 / 写盘拒绝）→ `ARCHIVE_FAILED`/refusal/1；内部异常 → `INTERNAL_ERROR`/internal/3（人类保持 1） |
| `--force` | **v1.2.4 A1**：显式覆盖已存在的归档文件；缺省时目标文件已存在 → `ARCHIVE_EXISTS`/refusal/1，**零写盘**（归档内容哈希、`flow.json` revision、`log[]` 长度、KB 条目数均不变）。保护为**归档文件级**：短名/全名别名派生不同文件、互不触发。**v1.5.8**：同一 `--force` 也覆盖已存在的发布说明与 skill 文件（缺省不覆盖） |
| `--skill <slug>` | **v1.5.8**：按探测到的 harness 生成开发 skill（`<skillDir>/<slug>/SKILL.md`）。slug 须匹配 `/^[a-z0-9][a-z0-9-]*$/`；非法 → `INVALID_ARGUMENT`/refusal/1，**零写盘**（守护项在任何写盘之前） |

**v1.5.8 归档生成物**（除既有归档摘要 `.openfeel/log/archive-<stage>.md`）：

| 生成物 | 落点 | 语义 |
|--------|------|------|
| 已完成需求 | 归档摘要新增 `## 已完成需求`（ID / 标题 / 优先级 / 更新时间） | 汇总 `status === 'done'` 且 `target_version` = 阶段版本前缀的需求，并并入阶段 `requirement_id` 指向的 done 需求（去重保序）；无则写「无」 |
| 发布说明草稿 | `docs/releases/<version>.md` | 结构：`# <version> 发布说明` / 生成信息 / `## 已完成需求` / `## 变更摘要` / `## 升级与验证`；版本由 `parseStageId(stage)` 派生（短名 → `v1.0.0`）。**已存在不覆盖**（`--force` 时覆盖）；阶段名无法解析出版本时跳过 |
| 开发 skill | `<skillDir>/<slug>/SKILL.md` | 仅 `--skill` 提供时生成；harness 探测顺序：项目标记 `.dsh/` → `.claude/` → `.opencode/`（按此序收集），项目无标记时用全局标记（`~/.openfeel/adapter-host-dsh.json` / `~/.claude/` / `~/.config/opencode/`），仍无则回退 `opencode`。同名 skill 已存在不覆盖（`--force` 时覆盖） |

归档操作会汇总阶段产出、生成摘要、提取知识条目。（**阶段摘要归档**——与 `flow archive` 的 flow.json 版本分片归档职责不同。）

### archive delete &lt;version&gt;

删除误归档的版本分片并清理索引（**v1.6.6 / REQ-078**；出口 #54）。与 `flow archive <version>` 创建对称：同路径单点、同归档锁 `flow-archive`、同 `save()` 原子写 + `.bak`。

```bash
openfeel archive delete <version> [--dry-run] [--force] [--confirm <version>] [--json]
```

| 参数/选项 | 说明 |
|------|------|
| `version` | 版本号（如 `v1.1.7`；前缀 `v` 可省略，内部经 `normalizeArchiveVersion` 归一） |
| `--confirm <version>` | **破坏性确认**：必须原样复述目标版本号（`--confirm v1.1.7`），**不是布尔开关**；缺失或不符 → `INVALID_ARGUMENT`/refusal/1 且**零写盘**。`--dry-run` 免确认 |
| `--dry-run` | 仅预览：四类判定照常执行，输出 `removed:false`（无 `reason` = 可删），**零写盘** |
| `--force` | 放行软门 `requirements_present`：分片含已归档需求时缺省拒绝并报告需求数，加 `--force` 才连需求数据一并删除 |
| `--json` | 出口 #54：成功/预演 4 键 `schemaVersion,version,removed,path`；拒绝时末位追加 `reason` 并 exit 1 |
| `--json` / `--force` 位置 | Commander 14 下写在 `delete` 之后会被**父命令**消费，命令层已合并父子 opts —— 写在 `delete` 前后行为一致 |

**四类硬拒绝（一律 exit 1、零写盘）**：`ARCHIVE_NOT_FOUND`（分片不存在**或不可解析**）→ `ARCHIVE_STAGE_ACTIVE`（该版本仍在活跃 `flow.json`）→ `ARCHIVE_STAGE_UNFINISHED`（分片内非 done 阶段）→ `ARCHIVE_BLOCKING_REVIEW`（分片内 blocking open REV）；判定顺序固定。软门 `requirements_present` 不属四码。

**写序（事务不变量）**：`raiseRequirementSeqFloor` → `removeArchivedVersion`（纯内存）→ `appendLog({action:'archive_delete'})` → `save()`（原子写 + `.bak`）→ `deleteArchiveFile`（归档锁内 unlink）。**先索引后分片**；删分片失败 → `ARCHIVE_WRITE_FAILED`/internal/3 并提示重跑收尾（索引已收敛，幂等）。

**典型用法**：清理幽灵版本 `openfeel archive delete v1.7.0 --confirm v1.7.0`（先 `--dry-run` 预演）。

### archive merge &lt;from...&gt; --into &lt;version&gt;

把一个或多个已归档版本分片并入目标版本分片（**REQ-087**；出口 #55）。合并 `stages` / `requirements` / `reviews` / `log`，更新 `meta.archived_versions`（去掉被并版本、保留目标版本），删除被并分片，`flow.json.log` 追加 `archive_merge`。

```bash
openfeel archive merge <from...> --into <version> [--dry-run] [--json]
```

| 参数/选项 | 说明 |
|------|------|
| `from...` | 被并入的归档版本号（可多个；前缀 `v` 可省略，经 `normalizeArchiveVersion` 归一；按首次出现去重保序） |
| `--into <version>` | 目标归档版本号（必填；缺失/空 → `INVALID_ARGUMENT`，`detail={field:'into'}`，零写盘） |
| `--dry-run` | 仅预览：全部校验照常执行，输出合并后预计 `counts`，**零写盘**（不 `save()` / 不写分片 / 不删分片 / 不记日志） |
| `--json` | 出口 #55：固定 6 键 `schemaVersion,into,from,dryRun,counts,removed`（`counts` 键序 `stages,reviews,log,requirements`） |

**拒绝（一律 envelope / exit 1、零写盘）**：`INVALID_ARGUMENT`（缺 `--into` / 版本非法 / `from==into`）→ `NO_INIT` → `ARCHIVE_NOT_FOUND`（分片缺失，`detail={version,role:'into'\|'from'}`）→ `ARCHIVE_SHARD_CORRUPT`（分片不可解析 / 形态非法 / version 字段不符，`detail={version,role,issue}`）→ `ARCHIVE_ID_CONFLICT`（stage / requirement / review ID 与目标或已接受源分片冲突，`detail={kind,id,source,into}`）。ID 冲突检测顺序固定：按 `from` 传入顺序，逐源检查 stage → requirement → review。

**写序（事务不变量）**：`removeArchivedVersion`（逐个 from）+ `addArchivedVersion`（into）→ `appendLog({action:'archive_merge',detail:{into,from,stages,reviews,log,requirements}})` → `save()`（原子写 + `.bak`）→ `writeArchiveFile`（合并后的目标分片）→ 逐个 `deleteArchiveFile`（源分片）。`save()` 并发冲突 → exit 2（分片零改，可重试）；目标写盘失败 → `ARCHIVE_WRITE_FAILED`/internal/3（索引已收敛，直接重跑 merge 收敛）；删源失败 → `ARCHIVE_WRITE_FAILED`/internal/3（索引已收敛、目标已合并，用 `archive delete <v> --force --confirm <v>` 清理残留分片）。

**典型用法**：合并未发布分片 `openfeel archive merge v1.6.7 v1.6.8 v1.6.9 --into v1.6.6 --dry-run`（先预演）。

---

## req — 需求流转

需求管理命令组（v1.2.0-stage-81~83；**v1.2.1-stage-87 增 `split` / stage-90 增 `--workflow-mode` / v1.5.7 / REQ-023 需求完成与阶段关闭解耦——done 门重定义，supersede stage-93**）。需求是**排期与调度层**（需求 ≠ 计划）；需求进度由关联阶段 phase 聚合，实现仍走流水线。

| 子命令 | 用途 | 关键参数 |
|--------|------|----------|
| `req add <title>` | 创建需求（ID 自动分配；**单调计数器** `meta.last_req_seq`，归档后不复用） | `--target-version <version>`、`--priority <P0\|P1\|P2>`、`--workflow-mode <full\|fast\|general>`、**`--claim` / `--stage <stageId>` / `--start`（v1.5.23/v1.5.25：一次开单+认领+关联+进入 in_progress）** |
| `req list` | 列出需求 | `--status <status>`、`--target-version <version>`、`--owner <owner>`、`--include-archived`、`--json` |
| `req show <id>` | 查看需求详情（已归档需求回退读归档文件，标注 `archived`） | `--json` |
| `req claim <id>` | 认领需求（占用校验；**不校验正文**——认领 ≠ 开工，正文门只在 `→scheduled` / `→in_progress` / `→done` 流转时触发） | `--owner <owner>`、`--force`（**兼容保留、当前无实际作用**；正文门放行请用 `req advance` / `req complete --force`）、`--json`（v1.6.1 / 出口 #47） |
| `req release <id>` | 释放认领（未认领为 no-op 成功） | — |
| `req set <id>` | 更新需求字段（白名单） | `--status` / `--title` / `--target-version` / `--priority` / `--workflow-mode` |
| `req link` | 关联需求到阶段（**一个阶段可挂多个需求**） / 解绑（单个或全部） | `--stage <stageId>`、`--requirement <id>`、`--unlink` |
| `req advance <id>` | 显式推进需求状态（**v1.6.0 起受正文门 / 计划门 / 偏差门**；**v1.6.1 起经 `review_pending`**——合法链 `in_progress → review_pending → done`，旧 `in_progress → done` 直连移除） | `--to <status>`、`--force`（写 waiver / `plan.deviations+1` + `--reason` 留痕审计；文件仍须补写）、`--json`（v1.6.1 / 出口 #48） |
| **`req body <id>`** | **正文唯一业务小节写入口（v1.6.0 / REQ-055）**：替换 / 追加指定小节，元信息小节受保护，每次写入追加 `## 变更记录`；**v1.6.1 / REQ-064 新增 `--from <md>`**：按 `##` 一次导入多节（元信息小节跳过并在 stderr 报告） | `--section <name>`（与 `--from` 二选一）、`--from <path>`（v1.6.1：一次导入多节）、`--text <md>` \| `--file <path>`（恰一）、`--append` \| `--replace`（互斥，缺省替换；`--from` 恒整节替换、禁与二者同用）、`--json`（出口 #45；`--from` 时为 `{schemaVersion,id,sections}`） |
| **`req plan <id>`** | **需求级计划生成，或写入计划内容（v1.6.1 / REQ-064 A64.1；REQ-083 增 `--text`/`--file`，出口 #50）**：无内容时生成四节骨架 + `## 变更记录`；有内容时逐字写入前先经 `isRequirementPlanFilled` 校验（不实拒绝且零写盘）；固定路径 `.openfeel/plan/reqs/REQ-NNN.plan.md`；已存在默认拒绝（零写盘），`--force` 才覆盖并返回 `replaced:true` | `--text <md>` \| `--file <path>`（恰一；缺省生成骨架）、`--force`、`--json` |
| `req review <id>` | 记录需求审查（**v1.5.8 完成必审**：done 门要求 `review.result=pass`） | `--result <pass\|fail>`、**`--by <who>`（v1.5.23 可省；v1.5.24 起缺省 = 项目用户 `.info.json user`）**、`--note <text>`、`--independent` / `--self` |
| `req verify <id>` | 记录需求验证（**v1.5.8 完成必验**：done 门要求 `verification.result=pass`） | `--result <pass\|fail>`、`--kind <test\|manual\|build>`、`--by <who>`（同上可省）、`--note <text>`、`--evidence <path>` |
| **`req complete <id>`** | **一次收口（v1.5.23 / REQ-043；v1.5.24 / REQ-051 支持从 draft/scheduled 起）**：必要时自动补 `scheduled → in_progress`，再 review + verify + advance(done)；**v1.6.1 起收口链经 `review_pending`**；复用既有判据单点，任一步失败**零写盘**。**v1.8.0 / REQ-077 B4：已存在的独立复核证据不会被无 flag 收口覆盖**——需求已有 `review.independent=true` 且未显式传 `--independent` / `--self` 时，review / verification 原样保留（by / note / independent / kind / evidence / command / exitCode / digest 全不动），只推进状态与门；显式 `--self` 才降级为自审（并打一行 warn），显式 `--independent` 按传入覆盖；显式 `--command` / `--kind` / `--evidence` 视为新验证材料，仍照写 verification | `--result`、`--note`、`--kind`（缺省 manual）、`--evidence`、`--by`、`--independent` / `--self`、`--command`（v1.8.0）、`--force`（v1.6.0 门留痕放行）、`--json`（v1.6.1 / 出口 #49） |
| **`req waive <id>`** | **显式豁免（v1.5.23 / REQ-043）**：阶段 done 门不再计入该需求，记录谁/何时/为何放弃（与 `cancelled` 区分） | `--reason <text>`、`--by`、`--revoke` |
| **`req trivial <id>`** | **免审验标记（v1.5.23 / REQ-043）**：done 门跳过 review/verification（docs/文案/测试注释类；相位门与聚合门不变） | `--reason <text>`、`--by`、`--revoke` |
| `req split <id>` | 拆分需求为若干子需求（**拆分即发布**：子需求入 `scheduled`） | `--into <title>`（**可重复**，至少一项）、`--json` |
| `req board` | 需求看板（**v1.6.1 起 8 组**固定顺序：新增 `review_pending` 一档，插在 `in_progress` 与 `done` 之间，旧 7 键一个不删） | `--target-version <version>`、`--json` |
| `req next` | 推荐下一个可接取需求 | `--owner <owner>`、`--json` |
| `req release-check <version>` | **发布门（软，只读）**：列出该版本 已完成 / 未完成 / 其它需求；退出码恒 0 | `--json` |
| `req rollover` | **顺延**未完成需求到新版本（改写 `target_version` + 追加 `carried_from`） | `--from <version>`、`--to <version>`、`--id <REQ>` \| `--all`（互斥且必选其一） |

- **需求随版本归档（v1.5.8 / REQ-030）**：`flow archive <version>` 会把 `target_version === version` **且终态**（done/cancelled/rejected）的需求移入归档文件的 `requirements[]` 并从 `flow.json` 删除；活跃 / 无版本 / 非终态需求保留。需求 ID 单调性由 `flow.json.meta.last_req_seq` 维持（分配时同批写回；旧数据无该键 → 0 兜底），归档移走条目后**不复用**旧号。
- **`req list --include-archived`**（只读）：合并 `.openfeel/flow-archive/*.json` 的终态需求与活跃需求；过滤参数同样作用于归档需求；活跃需求优先且不重复。`--json` 既有键序不变，归档需求元素**末位**追加可选 `archived: true`；人类输出追加「（已归档）」。
- **`req show <id>` 已归档回退**：活跃集未命中时扫描归档文件，命中则只读输出并在 JSON 追加末位 `archived: true`（人类输出标注所属版本）；未命中仍报 `not_found`。
- **`req release-check <version>`**（v1.5.8 / REQ-030）：三桶 = `done` / 未完成（非终态）/ 其它（cancelled+rejected）；版本比较去单个前导 `v`（`v1.5.8` ≡ `1.5.8`）。`--json` = `{schemaVersion,version,done,unfinished,counts{done,unfinished,other,total}}`（`done`/`unfinished` 为需求 ID 数组）；**只读零写盘、退出码恒 0**（软门，仅报告）。
- **`req rollover`**（v1.5.8 / REQ-030）：`--from` 来源版本、`--to` 目标版本（归一后必须不同）；`--id`（只顺延该需求，须属于 `--from` 且非终态）与 `--all`（顺延该版本全部未完成需求）**互斥且必选其一**。写语义：`target_version = to`、`carried_from` 去重保序追加来源版本、刷新 `updated_at`，审计一条 `requirement_rollover`（detail `{from,to,ids,count}`）；无候选 → no-op 成功（不写盘）。

- **正文门（v1.6.0 / REQ-055）**：`→scheduled` / `→in_progress` / `→done` 前，要求正文 `## 摘要` 与 `## 目标与验收` **写实**（`isRequirementBodyFilled`，单点 `src/core/plan/filled.ts`）。空壳 → exit 1 专用文案（提示用 `req body <id> --section 摘要 --text "…"` 补写），**零写盘**；`--force` 由 `req advance` / `req complete` 写 `body_waiver={at,by,reason}` + `flow.json.log` 审计 `requirement_body_forced`（`gate: advance|complete`），**再次流转不再拦**。**`req claim` 不在此门内**（认领 ≠ 开工；其 `--force` 无实际作用）。`draft` / `blocked` / `cancelled` / `rejected` 不受此门；对 `general` 与零关联阶段的需求**同样生效**；**不进** `requirementDoneBlocker`，因此阶段 done 门与版本归档判据不受影响（存量 48 份空壳可经 `--force` 留痕放行）。
- **需求级计划门 / 偏差门（v1.6.0 / REQ-056 / REQ-058）**：无阶段兜底的需求（`general`，或 `fast`/`full` 且关联阶段数 **0**）在 `→in_progress` 前必须有**写实**的 `.openfeel/plan/reqs/REQ-NNN.plan.md`（全局固定路径，`REQ_PLAN_GATE`）；`→done` 前计划文件 sha256 须与执行前盖章一致，否则须写实 `## 偏差与回写`（`REQ_PLAN_DEVIATION`）。有阶段的 `full`/`fast` 需求由阶段 exec 门覆盖，本门**不重复判**。判定顺序：正文门 → 计划门 → done 门（review + verify）→ 偏差门；**v1.6.1 / REQ-063 起**五类拒绝经 `req claim/advance/complete --json` 输出稳定 envelope 码（`REQ_BODY_GATE` / `REQ_PLAN_GATE` / `REQ_PLAN_DEVIATION` / `REQ_REVIEW_REQUIRED` / `REQ_VERIFY_REQUIRED`），不再只能靠 i18n 文案取证。
- **需求审查相位（v1.6.1 / REQ-063 A63.1）**：`REQ_STATUSES` 新增 `review_pending`（`in_progress` 之后、`done` 之前）；合法链 `in_progress → review_pending → done`，回退 `review_pending → in_progress` 合法；**旧 `in_progress → done` 直连移除**（exit 1 且文案含 `review_pending`），只能 `--force` 跳链并留痕 `detail.gate_override.gate_overrides=['req_review']`；`review_pending → done` 缺通过审查 → `REQ_REVIEW_REQUIRED`、缺通过验证 → `REQ_VERIFY_REQUIRED`（均 exit 1、零写盘）。`req board` / `dashboard` 的分组键只增 `review_pending` 一档，旧 7 键零改动。
- **`req plan <id>`（v1.6.1 / REQ-064 A64.1）**：需求级计划的唯一生成器——固定路径 `.openfeel/plan/reqs/REQ-NNN.plan.md`，四节（`## 目标` / `## 任务拆解` / `## 验收判据` / `## 偏差与回写`）+ `## 变更记录`，内容从需求正文派生；写后复用 `isRequirementPlanFilled` 自检（未过只 stderr 提示，不改退出码）。已存在默认拒绝且**字节不变**，`--force` 覆盖并在 `--json` 末位追加 `replaced:true`。与 `lint fill --fix-plan` 同源（都只生成骨架，不覆盖手写内容）。**REQ-083：`--text <md>` / `--file <path>` 恰一可写计划内容**——文件相对项目根解析（不可读 `invalid_field`、零写盘）；内容先经 `isRequirementPlanFilled` 校验，不实 → `plan_not_filled`（JSON）/ exit 1 且**零写盘**；`--text` 与 `--file` 互斥；缺省无内容时仍只生成骨架。
- **`req body` 写实判据**：`## 摘要` / `## 目标与验收` 各需 ≥40 个非空白字符（`MIN_FILLED_CHARS`），且 `## 目标与验收` 至少一行判据（以 `-` / `*` / `A1` / `验收` 开头）；占位行（`- [ ] 待补充` / `（待补充）` / `TODO` 等）整行剔除后计数。元信息小节（`状态` / `变更记录` 等）**不可写**（legacy `protected_section`）。

- **`req link` 多值语义（v1.5.8 / REQ-028）**：`flow.json` 的 `stages[*].requirements[]` 是**权威**关联面（元素 `{id, role?, order?}`），一个阶段可挂多个需求，一个需求也可被多个阶段引用；同一需求重复链接为**幂等 no-op**。写路径**不再写**旧单值键 `stage.requirement_id`（旧数据读取仍兼容：`requirements` 缺省 / 空集时回落到 `requirement_id`；首次追加链接时把旧单值迁移进 `requirements[]` 并清空旧键，防双真源）。解绑三分支：`--requirement <id>` 关联 ｜ `--unlink --requirement <id>` **只解绑该需求** ｜ `--unlink`（无 requirement）**清空该阶段全部关联**；两者都不给 → 参数错误 exit 1。`req show` / `req list --json` 的 `linkedStages`、`flow status` 的 `requirementId`（取首个关联需求）与归档摘要的「已完成需求 / 关联需求」均经单点 `stageRequirementIds` 派生。
- **退出码**：`0` 成功 ｜ `1` 校验 / 占用 / 存在性失败（经 `process.exitCode`；错误码分流 `not_found` / `stage_not_found` / `already_claimed` / `invalid_field` / `invalid_status` / `general_mode_conflict`，v1.6.0 另有门禁拒绝 `body_empty` / `plan_missing` / `plan_deviation`，v1.6.1 另有两码 `review_required` / `verification_required`——`--json` 下分别为 `REQ_*` envelope 码）｜ `2` 并发写冲突（共享单点）。
- **`--json` 契约**：**9 命令（5 读 + `split` + `body` + `plan` + 三个写命令 `claim` / `advance` / `complete`）**——五读命令（`list` / `show` / `board` / `next` / `release-check`）成功 = stdout 纯 JSON 单文档（含 `schemaVersion`）；`split` 成功 `{ schemaVersion, parent, children }`；**`body`（v1.6.0，出口 #45）** 成功 `{ schemaVersion, id, section, path, lines, created }`（`--from` 时 `{schemaVersion,id,sections}`）；**`plan`（v1.6.1，出口 #50）** 成功 `{schemaVersion,id,path,created,overwritten,lines}`（`--text`/`--file` 内容路径同形；`--force` 覆盖时末位 `replaced:true`；已存在 legacy `plan_exists`、写实不过 legacy `plan_not_filled`）；**`claim` / `advance` / `complete`（v1.6.1，出口 #47~#49）** 成功 5 键固定序 `{schemaVersion,id,from,to,status}`，`gates` 为末位条件键（仅 `--force` 实际放行过门时出现）。失败 = 纯 JSON 单文档含 `error` 码 + exit 1；stderr 零输出。**`req list`（v1.2.2）**：`requirements[]` 元素**末位**追加 `linkedStages[]{id,phase}` / `progress{done,total}`（零关联 `[]` + `{0,0}`；既有字段顺序/值不变）；`--include-archived` 时归档需求再末位追加 `archived`。失败 envelope / legacy `errorKind` 判别见上「错误封装（v1.2.2）」。
- **`--workflow-mode`（v1.2.1-stage-90 起）**：值域 `full` / `fast` / `general`；**`general`（无流水线）仅需求级合法**——阶段级 / 部署级写入面拒绝（`general_mode_conflict` 亦在需求与阶段关联时触发：`general` 需求不接受阶段关联）。**done 门（v1.5.7 / REQ-023 重定义）**：**阶段 = 版本容器**（长期保持在 `exec_running`），**需求 = 工作单元**，可在阶段仍开启时完成。① **零关联阶段**的需求可直接显式完成；② **有关联阶段**时，每个关联阶段只需已进入 `exec_running` 及之后相位（`exec_running` / `review_*` / `test_*` / `archiving` / `done`）即可完成；仍有阶段处于 `plan_pending` / `plan_review` / `plan_passed` / `scheme_pending` / `scheme_review` / `scheme_passed` 时拒绝并输出专用文案（`req.err.doneGateTmpl`）。**注意**：聚合**自动收口**仍要求全部关联阶段 done（`aggregate.ts` 空集守卫不变）；显式完成不等于自动收口。
- **完成必审验（v1.5.8 / REQ-027；v1.6.1 / REQ-063 码化）**：需求 `done` 门在上述相位判据之上**追加**两条硬门——`review.result === 'pass'` 且 `verification.result === 'pass'`（缺任一即拒绝，**无 force 逃生口**）。命令层按判据分流：未审 → `REQ_REVIEW_REQUIRED`（json）/ `req.err.reviewRequiredTmpl`（human）、未验 → `REQ_VERIFY_REQUIRED` / `req.err.verificationRequiredTmpl`、阶段相位 → 既有 `req.err.doneGateTmpl`。记录写路径：`req review <id>`（`--independent` 独立审查 / `--self` 自我审查，自我审查在归档摘要标注 `self-review`）与 `req verify <id>`（`--kind test|manual|build`，`--evidence` 可选）。两者写 `flow.json` 的 `requirements[*].review` / `.verification` 并各留一条审计（`requirement_review` / `requirement_verification`）；终态需求拒绝补记（`invalid_status`）。
- **预检受门命令（v1.5.8 起）**：10 个写命令（`add` / `claim` / `release` / `set` / `link` / `advance` / `split` / `review` / `verify` / `rollover`）全部受 preflight 门。
- **`--owner` 三级链**：`--owner` 参数 → `.openfeel/.info.json` 的 `user` → `git config user.name`（`user` 为空/`unknown` 时回落 git；v1.5.15）。
- **`req claim` 只改身份字段、不改 `status`、也不校验正文**（v1.5.16 明确；v1.6.0 / REV-013 定义正文门边界）：写入 `owner` / `claimed_at` / `updated_at` + 一条 `requirement_claim` 审计；状态流转用 `req advance <id> --to <status>`（`scheduled → in_progress → done`）。历史需求若显示 `in_progress`，是当时显式 `advance` 的结果，不是 claim 的副作用。
- **preflight（v1.5.6；v1.5.8 起 10 个写命令）**：10 个写命令（`add` / `claim` / `release` / `set` / `link` / `advance` / `split` / `review` / `verify` / `rollover`）全部受门。顺序约定：**ID 格式校验先于门**（`req claim REQ-XXX` 报非法 ID，不报 preflight）；`req split --json` 的拒绝形态为 legacy 三键 `{schemaVersion, error:'preflight-required', errorKind:'refusal'}`（无 `hint`）。详见 [preflight 写命令闸](#preflight-写命令闸v156)。
- 分工：引擎面 / 状态机语义（校验 / 流转 / 占用 / 关联（多值 `requirements[]`，旧单值兼容） / done 门）见 [`core/req.md`](../.openfeel/manual/core/req.md)；命令面深入参考见 [`cli/req.md`](../.openfeel/manual/cli/req.md)。

---

## config — 配置管理

项目/全局配置读写与有效值查询。

### config effective

输出受管配置键的**有效值 + 生效来源**。

```bash
openfeel config effective [key] [--json]
```

| 参数 | 说明 |
|------|------|
| `key`（可选） | 单个受管键；省略时输出五键（`execution_mode` / `auto_advance` / `merge_mode` / `workflow_mode` / `feel_mode`） |
| `--json` | v1.2.2：无 key → `{schemaVersion,effective}`（`effective` 为受管键映射，键序 = `EFFECTIVE_CONFIG_KEYS`）；有 key → `{schemaVersion,key,value,source}`；未知 key → envelope `INVALID_ARGUMENT`（refusal/1） |

**来源优先级**：`status.md` > `config.yaml` > `profile.yaml` > `builtin`；未知 key → stderr + exit 1。

**`feel_mode`（v1.5.17 引入；v1.5.18 起默认 `disabled`）**：两种模式的正式称呼——`enabled` = **Feel Mode（流程模式）**，`disabled` = **Free Mode（自由模式）**。`config effective feel_mode` 的来源只会是 `config.yaml` / `profile.yaml` / `builtin`（**无阶段字段**，永不来自 `status.md`）。层级为**项目级覆盖全局**：`defaults.feel_mode`（项目）> `preferences.feel_mode`（`--global` 的 profile）> `builtin=disabled`（缺省 Free Mode）。切换到 Feel Mode：`openfeel config set feel_mode enabled`。`disabled` 时：不强制创建需求/阶段、`preflight` 由 `strict` 降级为 `warn`；状态机 / `done` 门 / 阶段验证门 / 归档判据 / blocking REV / 写入门禁**全部保留**。

### config get / set

读取/写入项目 `config.yaml`（`--global` 时操作全局 `profile.yaml`）。

```bash
openfeel config get [key] [--global] [--all] [--json]
openfeel config set <key> <value> [--global] [--sync-stages] [--stage <ids...>]
```

**`config get --json`（v1.2.2 / v1.2.4 A5 / v1.5.17 增键）**：项目 → `{schemaVersion,scope,key,value}`；项目 `--all` → `{schemaVersion,scope:"project",defaults}`（`defaults` 五键固定序 `execution_mode,auto_advance,merge_mode,workflow_mode,feel_mode`，取自 `resolveConfigDefaults`，**不再报 `key-required`**）；全局无 key → `{schemaVersion,scope,values}`（7 全局键固定序）；全局有 key → 同项目形态；项目无 key 且无 `--all` → envelope `INVALID_ARGUMENT`（refusal/1）；`--all`+`--global` → `all-global-conflict`；`--all`+key → `all-with-key`。`config set` 无 `--json`（写命令保持人类文本）。

- **支持全量 `defaults.*` 键**（schema 驱动）：`execution_mode` / `auto_advance` / `merge_mode` / `workflow_mode` 等受管配置键均可通过 `config set`/`get` 读写（与 `config effective` 覆盖范围一致）。**注意**：原布尔测试门禁键已于 v1.1.4-stage-62 移除，`config set` 该键将被判定为**无效键**（报错、不写盘）。
- **`defaults.X ≡ X`（v1.1.4-stage-63）**：项目模式下 `defaults.` 前缀与 bare key 等价（键归一，单一来源）；`--global` 的 profile 键域不同，不受影响。
- **`--sync-stages`（v1.1.4-stage-63）**：仅项目模式（与 `--global` 组合 → exit 1）；将值批量写入**所有已注册阶段** `status.md` 对应字段（适用键 `auto_advance` → `自动推进`、`execution_mode` → `执行模式`、`workflow_mode` → `工作流模式`）；**同值 no-op**；其它键（无阶段字段）跳过并报告。
- **`--stage <ids...>` 作用域限定（v1.1.7-stage-75）**：缺省 = 全量；空格/逗号分隔；**前置全量校验**（未注册 exit 1 零写盘）；单独 `--stage` 或与 `--global` 组合 → exit 1；`workflow_mode` 字段缺失走**插入**（锚点链「自动推进」→「执行模式」；锚点皆缺 = `skipped-no-anchor`，**退出码恒 0**）；done 阶段不过滤、正常处理。
- **值类型归一**：写入前按字段 Schema 归一值类型（枚举键按枚举校验；Schema 中若存在布尔键则 `true`/`false` 归一为布尔值），避免以字符串落盘破坏配置校验。当前受管五键均为枚举型。`feel_mode`（v1.5.17）**无阶段字段** → `config set feel_mode --sync-stages` 对每个阶段报 `skipped-no-field`（不改任何 status.md，退出码 0）。
- **枚举校验 + 不写盘**：非法取值（如 `execution_mode bogus`）以非 0 退出并报错，**不修改目标文件**（文件 hash 与 mtime 不变）。
- **preflight（v1.5.6，REV-004）**：仅 `--sync-stages` 同步分支受门（非同步分支只改 `config.yaml` 的项目默认值，不改阶段状态）。门插在 `setConfigValue` **之前** → strict 拒绝时 `config.yaml` / `status.md` / `flow.json`（`stages[*].workflow_mode`）**三处零写盘**。详见 [preflight 写命令闸](#preflight-写命令闸v156)。

### config unset

删除项目 `config.yaml` 中的一个键（`defaults.` 前缀或**顶层段**）。**v1.6.5 / REQ-073 新增**：`config set` 长期没有删除入口，`models:` 这类退役段只能手改（而 `.openfeel/config.yaml` 受 guard 保护、agent 不可写），本命令是**唯一的删除入口**。

```bash
openfeel config unset <key> [--json]
```

| 参数 | 说明 |
|------|------|
| `key` | 要删的键：`defaults.X` → 删 `defaults` 下的单段键（如 `defaults.feel_mode`；**不限 schema**，`test_enabled` 这类退役键同样可删）；`defaults` → 整段；**无点号** → 顶层段（如 `models` / `meta`）。命中与否以 YAML Document 的 `hasIn` 为准 |
| `--json` | `{schemaVersion,key,removed,path}`（**4 键固定序**，出口 #52）；键不存在时同形末位追加条件键 `reason`（`not_found` / `config-missing`）并 **exit 1**。`config set` 仍无 `--json`，unset 是**故意例外**（A73.2 需要 `removed` 机读位） |

- **保留原貌**：同一个 YAML Document 上 `deleteIn` 后原子写回 —— 文件注释、行内注释、其它键序与其它配置全部保留；文档删空时不删文件。
- **退出码**：成功 `0`；键不存在 / 配置文件不存在 → `1`（`removed:false` + `reason`，置 `process.exitCode` 后 return，**不** `process.exit`，防 Windows 管道截断）；非法键路径（`defaults.` / `a..b` / `__proto__` / `constructor` / `prototype`）与 **`--global` 不支持**（不覆盖 profile 键域）→ envelope `INVALID_ARGUMENT`（refusal/1、**零写盘**）。
- **删除后复验**：`parseYaml` + `ConfigSchema.safeParse` 复验（`ConfigSchema` 三层全 `optional`，删空不破 schema）；复验失败 → 抛错、**零写盘**（`INTERNAL_ERROR`/3）。
- **回落语义**：删掉 `defaults.X` 后 `config effective X` 按 `status.md` > `config.yaml` > `profile.yaml` > `builtin` 回落并打印来源；受管五键 schema 不受影响。
- **DSH 侧**：`feel_verify action=config_unset`（参数 `key`）走同一 CLI，summary 回 `removed`；**不新增工具**（仍 15），只扩 action 枚举。
- 示例：`openfeel config unset models`（清理旧项目的退役段）、`openfeel config unset defaults.feel_mode`（回落内置默认）。

### config get-lang / set-lang

读取/修改全局默认语言。

```bash
openfeel config get-lang
openfeel config set-lang <zh-CN|en>
```

### config list-projects

列出所有已记录的项目路径→语言映射。

```bash
openfeel config list-projects
```

---

## knowledge — 知识库管理

### knowledge list

列出知识条目。

```bash
openfeel knowledge list [--type <category>] [--json]
```

| 选项 | 说明 |
|------|------|
| `--type <category>` | 按分类过滤（architecture/patterns/troubleshooting/setup） |
| `--json` | v1.2.2：`{schemaVersion,entries[]{title,category,date,enabled},count}`（不含正文）；空态 `entries:[]` + exit 0 |

### knowledge add

添加知识条目。

```bash
openfeel knowledge add <category> <title> [--content <text>]
```

| 参数/选项 | 说明 |
|-----------|------|
| `category` | 分类（architecture/patterns/troubleshooting/setup） |
| `title` | 条目标题 |
| `--content <text>` | 条目内容（也可通过管道 stdin 传入） |

### knowledge search

搜索知识库。

```bash
openfeel knowledge search <query> [--limit <n>] [--offset <n>] [--json]
```

`--json`（v1.2.2）：`{schemaVersion,query,limit,offset,results[]{title,category,date,enabled,content,summary}}`；`summary` 为内容前 100 字（超出加 `…`）；空态 `results:[]` + exit 0。

### knowledge index

显示知识库索引概览。

```bash
openfeel knowledge index [--json]
```

`--json`（v1.2.2）：`{schemaVersion,categories[]{name,description},recentUpdates[]{date,category,title}}`；`index.md` 缺失时为 4 分类缺省 + `recentUpdates:[]`。

### knowledge dedup

检索相似知识条目（**只读建议，不修改 kb**）。

```bash
openfeel knowledge dedup [content] [--project <path>] [--category <name>] [--threshold <n>] [--json]
```

| 选项 | 说明 |
|------|------|
| `content` | 待归档内容（省略时从标准输入读取） |
| `--project <path>` | 目标项目根路径（默认当前目录）；**保留本地声明**（v1.2.2 起与全局 `--project` 并行，语法不变） |
| `--category <name>` | 仅检查指定分类（architecture/patterns/troubleshooting/setup） |
| `--threshold <n>` | 相似度阈值 0~1（默认 0.8） |
| `--json` | v1.2.2：`{schemaVersion,threshold,categories,found,readOnly,matches[]{category,title,date,enabled,similarity,flagged}}`；恒 `readOnly:true`；无匹配 `found:false` + `matches:[]`；非法阈值 / 分类 → envelope refusal/1 |

---

## lint — 质量门禁检查

```bash
openfeel lint i18n [--json]   # i18n 键对称性校验（zh/en 三向比对 + 空值检测）
openfeel lint kb [--json]     # kb 过期引用检测（扫描 kb 文件中的路径引用是否存在）
openfeel lint req [--json]    # 需求正文命令名存在性（真实命令树 + 剥 openfeel 前缀）
openfeel lint fill [--fix-plan] [--json]   # 空壳需求正文 / 缺需求级计划 / 空阶段文档（v1.6.0，advisory）
openfeel lint adherence [--json]           # 遵守率四指标（v1.6.1，只读观测；feel_verify action=adherence 的数据源）
```

**`lint i18n|kb --json`（v1.2.4 A4）**：`{schemaVersion,target,ok,issues}`；`target ∈ {i18n,kb}`；`issues[]{path,message}`（i18n = 语言源文件相对路径；kb = `.openfeel/kb/<file>`）；`ok = issues.length === 0`。`ok:false` 仍输出成功文档并保持既有 exit 1 门禁语义；结构化 issues 与人类行同源（人类输出逐字不变）。`lint kb` 无 KB 目录 → `ok:true,issues:[]`。

**`lint req --json`（v1.5.6 #41；v1.6.0 末位加 `fill`）**：`{schemaVersion,target,ok,issues,suspects,unknownCount,suspectCount,fill}`（**恒 8 键**，`target:'req'`）；比其它 lint 出口多 `suspects` / `unknownCount` / `suspectCount` / `fill` 四键——**A 类**（首 token 是根命令、解析在某处断裂，**且断点父命令未声明位置参数**，`unknown-command`）进 `issues`，驱动 `ok:false` + **exit 1**；**B 类**（`suspect-command-group`）进 `suspects`，`ok` 不受影响、**exit 0**（advisory），来源有两种：① 首 token 非根且尾 token 已注册（`op create`）；② **参数起点歧义**——父命令声明了位置参数而下一 token 又命中命令名（`archive create` / `knowledge search lint`）。反过来，带位置参数的合法写法直接通过（`stage set stage-01` / `config get workflow_mode` / `archive v1.2.0`）。`ok = issues.length === 0`（与 #38/#39 一致）。`fill{emptyBody[],emptyPlan[]}` 与 `lint fill` 同源、**advisory**（不参与 `ok` / 退出码）；人类输出在全绿时多一行 `fill: OK`。只扫 `.openfeel/requirements/*.md`（一层、不跟随符号链接）；抑制标记两档（`<!-- lint-req:ignore -->` 行内 / `ignore-start` … `ignore-end` 区间），**只用于正文按定义要引用错误命令名的场景**；未闭合区间只走 **stderr 警告**（不改退出码、不进 JSON），抑制行数只进人类输出。**不给近似纠错建议**（A 类只报「无法解析为命令路径 + 断点位置」）。详见 [json-contract.md](json-contract.md) §16 / §17.2。

**`lint fill --json`（v1.6.0 #46；v1.6.1 增 `--fix-plan`）**：`{schemaVersion,target,ok,checked,empty,missingPlan,stageDocs}`（**恒 7 键**，`target:'fill'`）；`empty[]{id,emptySections}`（空壳正文）、`missingPlan[]{id}`（缺需求级计划）、`stageDocs{overviewEmpty[]{stageId},planEmpty[]{stageId}}`（存在但未写实的阶段文档）；`checked` = 扫描的需求正文文件数；`ok` = 四组清单全空。**`--fix-plan`（v1.6.1 / REQ-064 A64.3）**：只为「计划文件不存在」的需求生成四节骨架（复用 `req plan` 同一 `plan-file.ts`，不覆盖、不编内容）；`--json` **末位追加**条件键 `created[]`（本次新建的 ID）与 `skipped[]{id,reason}`（`reason:'exists'` 含空壳计划 → 字节不变）；重复执行 `created:[]`（幂等）。**退出码口径与 i18n/kb/req 刻意不同：恒 exit 0**（advisory 清单，`--fix-plan` 亦不改变；`ok:false` 只在 JSON 里供 CI 消费）。人类输出：全绿一行 `fill: OK（已检查 N 个需求文件；阶段文档无空壳）`，否则四组逐条列出（每组最多 20 条 + 其余计数）；`--fix-plan` 额外一行 `plan-fix: 新建 N 个需求计划 / 跳过 M 个`。判据单点 `src/core/plan/body-lint.ts` + `src/core/plan/filled.ts`。

**`lint adherence --json`（v1.6.1 #51 / REQ-066 A66.3）**：`{schemaVersion,target,ok,main_write_ratio,subagent_per_req,sync_gap,violation_rate}`（**恒 7 键**，`target:'adherence'`、`ok` 恒 `true`）；四个指标各为 `{value,definition}`（恰 2 键）——`value` 为 number 或 `null`（**分母为 0 / 数据缺失 → null**，绝不 NaN），`definition` 非空且复述分子/分母 + 样本窗口。口径（单点 `src/core/adherence.ts`）：`main_write_ratio` = `origin=root` 写调用 /（root + 子 Agent 派生 + origin 缺失计 unknown），窗口 = `.openfeel/log/guard-audit.jsonl` 全量；`subagent_per_req` = `role=executor` 且 `closing.status='done'` 的派发数 / `status='in_progress'` 需求数，窗口 = 台账 24h/200 行 + 当前 `flow.json`；`sync_gap` = 现在 − `.sync.json` 的 `last_sync`（毫秒 ÷ 60000，取整分钟，缺失 → null）；`violation_rate` = `decision='deny'` / 全部 guard 决策（`allow|deny|warn`）。**只读观测：恒 exit 0**（低遵守率不是门禁、不产生 deny）；DSH 侧只经 `feel_verify action=adherence` 暴露，不新增工具。

**退出码（门禁语义，v1.1.2）**：发现问题时**非 0 退出**（对齐 `flow health`），使 CI/脚本可直接以其作为门禁；无问题 `exit 0`。`lint req` 仅 **A 类**（命令路径无法解析）非 0，**B 类**（疑似命令组 / 参数写成命令名）不改退出码，**未闭合区间**仅 stderr 警告、不改退出码；`lint fill` 与 `lint adherence` **恒 exit 0**（advisory / 只读观测，不是门禁）。**未提供** `--warn-only`/`--no-fail` 逃生阀——若需忽略结果，请由调用方显式表达（如 `openfeel lint kb || true`）。

## stage — 阶段状态

```bash
openfeel stage status [stageId] [--json]  # 查看阶段状态
openfeel stage set <id> --status <v>    # 更新阶段状态（写入 status.md 字段；另支持 --exec-mode / --auto-advance / --workflow-mode / --review-agent）
openfeel stage verify <id> --result <pass|fail> --kind <test|manual|build> --by <who> --note <text> [--evidence <path>] [--criteria <ids>]  # 记录阶段验证（v1.5.8 完成必验；--criteria 为 v1.5.23 只读引用）
openfeel stage create <stageId>         # 已弃用（注册层，与 `flow stage add` 等价；建议用 `plan stage add`）
```

**`stage verify`（v1.5.8 / REQ-027 完成必验）**：把阶段验证证据写入 `flow.json` 的 `stages[id].verification`（`{result, kind, by, at, note, evidence?}`）并留审计 `stage_verification`。**仅 `archiving` 相位可记录**（阶段验证是归档前证据；`done` 之后不接受补记）；阶段不存在 → `STAGE_NOT_FOUND`/refusal/1，相位不符或值域非法 → `INVALID_ARGUMENT`/refusal/1，均零写盘。人类输出、无 `--json`。消费点：`flow advance --to done` 的**完成必验硬门**（`archiving → done` 要求 `verification.result === 'pass'` **且**关联需求全部 `done`；`--force` 不绕过，详见 [`flow advance`](#flow-advance)）。

**`stage status --json`（v1.2.2）**：有参 → `{schemaVersion,stageId,statusPath,fields,tasks,blockedBy}`（`fields` = 7 规范键 `execMode,autoAdvance,status,reviewAgent,previousReviewAgent,updatedAt,workflowMode` + `raw`；`tasks[]{number,done,description}`；`statusPath` 绝对路径；`blockedBy` 可空）；无参 → `{schemaVersion,stages[]{stageId,status,statusPath},count}`（空态 `stages:[]` + `count:0`，exit 0）；阶段未找到 → envelope `STAGE_NOT_FOUND`/refusal/1。

**`stage set --status` 值域（v1.1.4-stage-62；v1.5.24 / REQ-048 增 `coding`）**：仅接受**粗粒度状态枚举** `planned` / `coding` / `review_failed` / `review_passed` / `testing` / `archiving` / `done`（单一来源 `STAGE_STATUS_VALUES`，与 `status = phase` 投影的取值域一致）。相位 → 状态的投影：`plan_*` → `planned`，`scheme_*` / `exec_running` → `coding`，其余按相位名。传入**相位值**（如 `review_pending`）或**任意值** → **exit 1 且不写盘**（不生成 `.bak`）。

**`stage set --workflow-mode` 插入语义（v1.1.7-stage-75）**：目标 `status.md` 无「工作流模式」行时走**插入**（锚点链「自动推进」→「执行模式」；`.bak` + 原子写，其余内容逐字保留）；**锚点皆缺 → exit 1 不写盘、无 `.bak`**；`flow.json` 冗余字段仅在实际写入时同步（不参与级联）。

**preflight（v1.5.6）**：`stage set` / `stage task`（`--add` 分支与主路径**各一处**）/ `stage create` 全部受门。顺序约定：**阶段存在性 / 枚举值域 / general 载体制 / `--add` 互斥先于门** → `stage set no-such-stage` 报「阶段未找到」而非 preflight；strict 拒绝时 `status.md` 零写盘且不生成 `.bak`。详见 [preflight 写命令闸](#preflight-写命令闸v156)。

## model — 模型配置

两层级 agent 模型读写（`global` / `project`）；`default` 层已在 v1.6.3 移除——`set --scope default` 明确拒绝（exit 1），`get --scope default` 返回未显式设置（`null`）。

> **OpenFeel 不预设模型**（v1.6.2 / REQ-069）：`openfeel init` 生成的 `config.yaml` 不含 `models` 段，Agent 使用打开平台（DSH / Claude 等）时选择的模型；`config.yaml` 的 `models` 段可选、仅 Awareness 记录、不生效（只读兼容保留）。`openfeel model` 仅用于适配器（如 opencode）的按需配置，不是框架的模型约定。
>
> **v1.6.3 / REQ-070 进一步移除全部框架级默认**：opencode agent 模板 frontmatter 不再带 `model`，框架也不再向用户 `opencode.jsonc` 注入 agent 模型；约束层与 agent 正文不再点名厂商模型。

```bash
openfeel model set <agent> <model> [--scope global|project] [--build] [--force]
openfeel model get <agent> [--scope ...] [--json]
openfeel model list [--scope ...] [--json]
```

**`model list|get --json`（v1.2.4 A3）**：list `{schemaVersion,scope,agents:[{agent,provider,model,source}]}`；get `{schemaVersion,scope,agent,provider,model,source}`；`scope` 回显 `--scope`（未指定 `null`）；`provider`/`model` 按生效值首个 `/` 切分（无 `/` → `provider:null`）；`source` = 生效层（v1.6.3 起 `project > global > 平台默认`，`default` 层已移除），无值 `null`；非法 scope → `INVALID_ARGUMENT`/refusal/1。人类输出不变。

## setup — 全局部署

纯全局部署（全局 `AGENTS.md` + agent + skill + 全局平台适配器配置），不建立项目 `.openfeel/`，幂等。

```bash
openfeel setup [--lang <zh-CN|en>] [--tools <list>] [--dsh-profile <name>]   # 部署全局框架配置（幂等）
openfeel setup --check [--json]                       # 只读诊断：一致退出 0，否则退出 1
```

`--check` 只读，不执行部署；`--json` 输出 `{schemaVersion,status,cliVersion,deployedVersion}`。`status`（v1.3.4 起五态）：

| status | 含义 | 建议动作 |
|---|---|---|
| `ok` | 一致（有 DSH 部署时还要求宿主已加载同一适配器指纹） | 无 |
| `mismatch` | 磁盘部署版本 ≠ CLI 版本 | `openfeel setup`（+ 重启） |
| `restart-required` | **文件已新，但运行中的宿主仍加载旧适配器** | **完全退出并重启宿主**（重载后端无效），不要再跑 setup |
| `missing` | 未检测到全局部署 | `openfeel setup` |
| `unknown` | `update_state.json` 缺失/损坏，无法判定 | 重跑 `openfeel setup` |

`--tools claude` → 部署 `~/.claude/`（CLAUDE.md + 10 agents + 22 skills + `settings.json` 注入 `agent:"feel"` 与 `permissions.defaultMode:"auto"`，用户键逐字保留；用户主权键 `model` **无则创建、有则不覆盖**）；默认仅 opencode，`~/.claude` 零触。

`--tools dsh`（v1.3.0 起）→ 把 `openfeel` 包内的 `dsh/` 部署到 DSH profile：

- `DSH_HOME`（env）或 `~/.dsh` 下的 `profiles/<name>/package.json`；缺省部署**全部**已检测 profile，`--dsh-profile web` 可窄化。
- 写入 `dependencies["openfeel-dsh"] = "link:<openfeelRoot>/dsh"` + `dsh.profile.bundles += "openfeel-dsh"`；仅在依赖变化或链接无效时执行 `pnpm install --prefer-offline --no-frozen-lockfile`（允许更新过期 lockfile；写前备份、失败回滚 package.json、幂等重跑零备份/零 pnpm；失败时 lockfile/node_modules 可能保留部分更新，下次 setup 收敛）。
- DSH profile **不进入**全局 `update_state.json` 的 `files` 资产 hash；但 **v1.3.4 起**部署成功会刷新 `openfeel_version` 并写入 `adapters.dsh = { version, hash, deployed_at }`（`hash` = 适配器 `lib/**` 指纹），修复「dsh-only setup 后 `--check` 永远 mismatch」。
- **宿主加载指纹（v1.3.4）**：DSH 适配器在宿主启动时把自身 `lib/**` 指纹写入 `~/.openfeel/adapter-host-dsh.json`；`setup --check` 比对部署指纹与加载指纹，输出 `restart-required`（文件已新但宿主未重启）。
- 错误：预检 / 用法 / profile 类 → `INVALID_ARGUMENT` / exit 1（`detail.reason=dsh-*`）；备份 / pnpm install → `INTERNAL_ERROR` / exit 3。均零写盘或已回滚。
- 完成后重启 DSH 宿主（host module 不热加载）。`openfeel update --tools dsh` 不适用，会 exit 1 并指引本命令。

## dev — 开发状态记录（v1.5.0）

工作流瘦身后，`dev_last.md` 的简要状态由 CLI 维护；只有 Feel 写手写交接内容。

```bash
openfeel dev sync      # 立即写入简要状态块（dev_last AUTO 块 + .sync.json）；人类终端入口，DSH agent 用 feel_dev action=sync
openfeel dev status    # 只读：是否到期（默认 30 分钟窗口）
openfeel dev clean     # v1.5.23：运行态文件不入库（补 .gitignore + 移出 git 索引）
```

- **受管块**：替换 `dev_last.md` 与 `dev/current.md` 内的 `<!-- openfeel:auto:begin/end -->`，不触碰手写内容；`sync` / `status` 无 `--json`（零 JSON 契约变更）。**v1.5.24 / REQ-048**：`current.md` 也吃同一受管块（不再停留在模板/陈旧内容），块内「关联需求」列出全部需求与完成度，避免多需求阶段少报。**v1.5.24 审查修订**：写入加文件锁；插入锚点跳过代码围栏内的 `## `；标记残缺（只有 begin 或只有 end）时**拒绝改写**并告警，宁可本次不更新也不截断内容。记录里的 `session` 字段承担人机区分（署名用项目用户）。
- **块内「状态更新于」（v1.5.24 / REQ-047）**：该行只在**状态变化**时刷新（状态未变时整块不重写，避免噪音），所以它表示「状态上次变化的时间」；真正的同步时刻看 `.openfeel/dev/.sync.json` 的 `last_sync`。
- **自动同步**：`flow advance` 成功后，首次 / 超过 30 分钟 / 节点相位（`exec_running` / `review_passed` / `archiving` / `done`）自动同步（best-effort）。
- **状态归属**：`dev_last*` / `dev/current.md` / `status.md` / `flow.json` 只由 Feel 写；子 agent 不读不写。
- **日志**：不强制写日志；`flow.json.log` 由 CLI 维护，仅保留最近 200 条。

### dev clean（v1.5.23 / REQ-041）

运行态文件（`.openfeel/dev/.preflight.json` / `sessions.json` / `guard-state.json` / `.sync.json`、`.openfeel/log/guard-audit.jsonl`）逐次变更，不应入库：

- 保证 `.gitignore` 覆盖以上条目（缺哪条补哪条，不重排既有规则）；
- 把**已被跟踪**的条目 `git rm --cached` 移出索引（**不删工作区文件**）；
- 幂等；`--dry-run` 零写盘零索引改动；`--json` 输出 `{ schemaVersion, gitRepository, gitignore: {file, added}, removed, dryRun, legacy }`。
- **`--legacy`（v1.5.24 / REQ-050）**：清理历史遗留文件（`.openfeel/dev/task_claim.md` / `todo-current.md`，旧模板残留、代码零引用）；`--include-archive` 再清理 `current_archive/*.md` 陈旧轮换归档。**破坏性**：非 `--dry-run` 时必须显式 `--yes` 才执行删除（否则只列清单并 exit 1）；`--include-archive` 必须与 `--legacy` 同用。已提交过的文件在 git 历史中仍可追溯。`dev_core.md` / `decisions.md` **不在清理范围**（活功能）。
- 非 git 目录：只保证 `.gitignore`，索引步骤跳过并提示。
- 配套：`openfeel init` 现在会为新项目补这些 ignore 条目；门禁（v1.5.23）放行 `git rm --cached` 这类纯索引操作。

## chore — 微变更通道（v1.4.0；v1.5.11 收窄）

给「单文件、无接口变化、可肉眼验证」的微变更一条 1 步通道（UI 微调 / 文案 / 静态资源）：

```bash
openfeel chore "<说明>"                       # 开启写窗口（默认 30 分钟；要求无活跃阶段）
openfeel chore --source "<说明>"              # 开启并显式允许写源码（默认只放行 doc/asset）
openfeel chore --ttl-min 10 "<说明>"          # 只把窗口改短（1..30 的整数；>30/0/-1/1.5/abc 直接 exit 1 且零写盘）
openfeel chore --end                          # 收口（幂等）
openfeel chore --status                       # 只读状态（active / expired / none；标注是否允许源码与剩余分钟）
```

- **不创建阶段**：不写 `flow.json.stages`，只追加 `chore_start` / `chore_end` 日志与 `.openfeel/chore.json`（ephemeral，到期自动失效）。
- **TTL 上限硬定 30 分钟**：`--ttl-min` 只允许 **1..30 的整数**且只能改短；越界/非整数/≤0 → `console.error` + exit 1 + **零写盘**，不接受 env/config 绕过。
- **写入效果（DSH 适配器）**：无活跃阶段时，chore 有效期内**默认只放行 doc/静态资源**；源码（`src/**` 等）**必须**用 `--source` 开启（`chore.json` 写 `source_allowed: true`，旧记录缺该字段视为未授权）。受保护路径（`.openfeel/flow.json`、`**/status.md`、`.openfeel/chore.json` 等）仍硬拒。存在活跃阶段时 chore **不生效**（不绕过相位门）。
- **纯人类通道**：shell 门禁拒 agent 用 `bash`/`pwsh` 开启 chore（`--status` / `--end` 放行），`chore.json` 又在受保护名单 ⇒ 窗口只能由人类在外部终端开启。这是设计意图：写权限只能由人授予。
- **审计**：guard 放行写 `.openfeel/log/guard-audit.jsonl`（`reason=chore`）；`chore_start` 日志 `detail.source_allowed` 显式记录是否允许源码。
- **静态资源无需 chore**：`.css/.scss/.html/.svg/.png/.jpg/.jpeg/.webp` 与 `assets/**`、`public/**` 在任意相位/无阶段时直接可写（混合目标从严）；**v1.5.11 起代码目录（`src` / `test` / `scripts` / `dsh` / `bin`）内不再享受该豁免**。

## migrate — 存量迁移

存量旧布局项目迁移（检测 / 备份 / 迁移 / 回滚）；`--dry-run` 预览不写盘。

```bash
openfeel migrate [path] [--dry-run] [--remap-assignee] [--clean-global-core-md]
openfeel migrate rollback [--dry-run]     # 回滚最近一次迁移（读 manifest.json）
```

## project — 项目管理

```bash
openfeel project overview --json            # 实时扫描项目结构，输出结构化概览
```

**`project overview --json`（v1.2.2）**：`{schemaVersion,project,dirs,stats,entries,techStack}`；`project{name,version,description}`；`dirs.*` 子项目录不存在时 `null`（`bugs` 为 boolean）；恒 exit 0（无 `initialized` 键）。

> 注：`project` 组当前仅 `overview` 一个子命令（`list` / `info` 已不存在，v1.1.2-stage-56 由 `cli/BUG-007` 更正）。

## dashboard — 项目看板（v1.5.10）

> **命名消歧**：本节的 `openfeel dashboard` 是 **CLI 顶层命令**；它与 DSH 适配器内部模块 `dsh/lib/adapters/dashboard.js` **同名不同层**（后者是适配器内部的快照/决策模块，不是 CLI 命令），二者无运行时冲突。

生成**单文件、零外链、零网络、零可执行脚本**的 HTML 项目看板（双击即开）；`--json` 输出同一份聚合数据的单文档（`schemaVersion` 首键）。

```bash
openfeel dashboard                    # 生成 HTML 到默认路径 + 3 行人类摘要
openfeel dashboard --out <file>       # 写到指定路径（相对 cwd；父目录不存在则递归创建）
openfeel dashboard --open             # 写默认路径并用系统默认浏览器打开
openfeel dashboard --json             # stdout 恰好一个 JSON 文档（不写文件、不拉起进程）
```

| 参数 | 说明 |
|------|------|
| `--out <file>` | 输出路径（相对 cwd）。缺省 `<项目根>/.openfeel/tmp/dashboard.html`（`.gitignore` 已整目录忽略）；指向**已存在目录** → `INVALID_ARGUMENT` / exit 1，零写盘 |
| `--open` | 写盘后用系统默认浏览器打开；**拉起失败只告警、不改退出码**（无浏览器是常态） |
| `--json` | 单 JSON 文档 `schemaVersion,generatedAt,generator,project,requirements,stages,releases,blockingReviews,health,metrics`；**与 `--out` / `--open` 互斥**（`INVALID_ARGUMENT` / exit 1） |

- **数据口径**：需求看板 / 阶段流水线 / 版本发布门与归档历史 / 阻塞 REV / 流程健康 / metrics 六块；`health.items[]` 与 `flow health --json` 的合并项**同源、仅键名不同**（`section/message` ↔ `name/detail`）；`releases.gates` **只含未归档版本**（已归档版本只出现在 `archived[]`）；`metrics` 不含 `processHealth`。
- **退出码**：`0` 成功（含空数据、含 `health.ok=false`、含 `--open` 拉起失败）；`1` 参数拒绝（`INVALID_ARGUMENT`）/ 未初始化（`NO_INIT`）；`3` 建目录或写盘失败（`INTERNAL_ERROR`）。**无 2**（零 `flow.json` 写、不加锁）。
- 完整 JSON 契约见 [json-contract.md](json-contract.md) §5 #43。

## JSON 出口一览（#55 `archive merge`；此前 #53 `test plan` / #54 `archive delete`、v1.6.5 #52 `config unset`、v1.6.1 #47~#49 `req claim/advance/complete`、#50 `req plan`、#51 `lint adherence`）

> 计数口径：**55 个成功出口 / 56 个注册 `--json` 选项**（55 + `flow advance --json` 错误模式开关 1 个；v1.5.6 新增 #41 `lint req`；v1.5.8 / REQ-030 新增 #42 `req release-check`；v1.5.10 新增 #43 `dashboard`；v1.6.0 补登 #44 `dev clean`、新增 #45 `req body` / #46 `lint fill`；v1.6.1 新增 #47 `req claim` / #48 `req advance` / #49 `req complete` / #50 `req plan` / #51 `lint adherence`；v1.6.5 / REQ-073 新增 #52 `config unset`；v1.6.6 / REQ-077 新增 #53 `test plan`；v1.6.6 / REQ-078 新增 #54 `archive delete`；REQ-087 新增 #55 `archive merge`）。`--version --json` **单列，不计入**（既非 Commander 选项、也非出口）；**`npm run release --json` 也不计入**（`scripts/release.mjs` 的脚本自有输出，不是 CLI 子命令）。权威表见 [json-contract.md](json-contract.md) §5；`flow advance --json` 为错误模式开关（成功仍人类文本）。

| # | 出口 | 命令面 | 顶层键序 |
|:-:|------|--------|----------|
| 1 | `flow status` | `flow status --json` | `schemaVersion,pipeline,stages,counts` |
| 2 | `flow overview` | `flow overview --json` | `schemaVersion,phase,current,summary,stages,reviews,health,logs`（未初始化：`schemaVersion,initialized`） |
| 3 | `flow current` | `flow current --json` | `schemaVersion,stage,op,phase` |
| 4 | `flow metrics` | `flow metrics --json` | `schemaVersion,agents` |
| 5 | `flow phases` | `flow phases --json` | `schemaVersion,phases,transitions,advanceAccepted,transitionsDiff,workflowMode,reviewTier,displayReviewTier,effectiveReviewTier` |
| 6 | `flow mode` | `flow mode --json` | `schemaVersion,stage,mode,source,modes` |
| 7 | `flow ops list` | `flow ops list --json` | `schemaVersion,ops` |
| 8 | `flow archive` | `flow archive <version> --json [--allow-unfinished]` | `schemaVersion,version,stages,reviews,log,dryRun,eligible,unfinishedStages,blockingReviews,requirements` |
| 9 | `flow archive list` | `flow archive list --json` | `schemaVersion,versions` |
| 10 | `flow archive show` | `flow archive show <version> --json` | `schemaVersion,version,stages,reviews,log,requirements,counts,archived_at` |
| 11 | `flow health` | `flow health --json` | `schemaVersion,ok,items,reconciled` |
| 12 | `req list` | `req list [--include-archived] --json` | `schemaVersion,requirements`（元素末位 `linkedStages,progress`；归档需求再末位 `archived`） |
| 13 | `req show` | `req show <id> --json` | `schemaVersion,requirement,stages,parent,children`（已归档回退末位 `archived`） |
| 14 | `req split` | `req split <id> --into ... --json` | `schemaVersion,parent,children` |
| 15 | `req board` | `req board --json` | `schemaVersion,groups` |
| 16 | `req next` | `req next --json` | `schemaVersion,requirement`（`candidates` 条件出现） |
| 17 | `instructions` | `instructions <artifactId> --json` | `schemaVersion,artifact,task,project_context,rules,dependencies,output,instruction,template,unlocks` |
| 18 | `setup --check` | `setup --check --json` | `schemaVersion,status,cliVersion,deployedVersion`（status 五态，v1.3.4 增 `restart-required`） |
| 19 | `flow next` | `flow next --json` | `schemaVersion,stage,phase,phaseLabel,responsibleAgent,workflowMode,reviewTier,effectiveReviewTier,legalNextPhases,suggestedCommand,guards,blockingReviews` |
| 20 | `stage status` | `stage status [<stageId>] --json` | `schemaVersion,stageId,statusPath,fields,tasks,blockedBy`；无参 `schemaVersion,stages,count` |
| 21 | `flow recover` | `flow recover --json` | `schemaVersion,initialized,phase,currentOp,stageStatus,blockedBy,pendingTasks,stageStats` |
| 22 | `flow checkpoint list` | `flow checkpoint list [stage] --json` | `schemaVersion,stage,checkpoints,count` |
| 23 | `knowledge search` | `knowledge search <query> --json` | `schemaVersion,query,limit,offset,results` |
| 24 | `knowledge list` | `knowledge list --json` | `schemaVersion,entries,count` |
| 25 | `knowledge index` | `knowledge index --json` | `schemaVersion,categories,recentUpdates` |
| 26 | `knowledge dedup` | `knowledge dedup [content] --json` | `schemaVersion,threshold,categories,found,readOnly,matches` |
| 27 | `config get` | `config get [key] [--global] [--all] --json` | `schemaVersion,scope,key,value`；项目 `--all`：`schemaVersion,scope,defaults`；全局无 key `schemaVersion,scope,values` |
| 28 | `config effective` | `config effective [key] --json` | `schemaVersion,effective`；有 key `schemaVersion,key,value,source` |
| 29 | `view list` | `view list --json` | `schemaVersion,count,reviews` |
| 30 | `plan scheme list` | `plan scheme list [stage] --json` | `schemaVersion,stage,count,schemes` |
| 31 | `flow log` | `flow log --json` | `schemaVersion,count,entries` |
| 32 | `project overview` | `project overview --json` | `schemaVersion,project,dirs,stats,entries,techStack` |
| 33 | `archive <stage>` | `archive <stage> --json [--force] [--skill <slug>]` | `schemaVersion,stage,archivePath,opsCount,reviewsCount,knowledgeExtracts,generated` |
| 34 | `plan stage list` | `plan stage list --json` | `schemaVersion,stages,count` |
| 35 | `model list` | `model list [--scope] --json` | `schemaVersion,scope,agents` |
| 36 | `model get` | `model get <agent> [--scope] --json` | `schemaVersion,scope,agent,provider,model,source` |
| 37 | `flow retry` | `flow retry --op <id> --json` | `schemaVersion,op,attempts,maxAttempts,exhausted,state` |
| 38 | `lint i18n` | `lint i18n --json` | `schemaVersion,target,ok,issues` |
| 39 | `lint kb` | `lint kb --json` | `schemaVersion,target,ok,issues` |
| 40 | `roadmap show` | `roadmap show [version] --json` | `schemaVersion,version,milestones` |
| 41 | `lint req` | `lint req --json` | `schemaVersion,target,ok,issues,suspects,unknownCount,suspectCount,fill` |
| 42 | `req release-check` | `req release-check <version> --json` | `schemaVersion,version,done,unfinished,counts` |
| 43 | `dashboard` | `dashboard [--out <file>] [--open] [--json]` | `schemaVersion,generatedAt,generator,project,requirements,stages,releases,blockingReviews,health,metrics` |
| 44 | `dev clean` | `dev clean [--legacy] [--include-archive] [--yes] [--dry-run] --json` | `schemaVersion,gitRepository,gitignore,removed,dryRun,legacy` |
| 45 | `req body` | `req body <id> --section <name> (--text <md> \| --file <path>) [--append\|--replace] --json` | `schemaVersion,id,section,path,lines,created` |
| 46 | `lint fill` | `lint fill [--fix-plan] --json` | `schemaVersion,target,ok,checked,empty,missingPlan,stageDocs`（`--fix-plan` 末位追加 `created,skipped`） |
| 47 | `req claim` | `req claim <id> --json` | `schemaVersion,id,from,to,status`（`gates` 末位条件键） |
| 48 | `req advance` | `req advance <id> --to <status> --json` | `schemaVersion,id,from,to,status`（`gates` 末位条件键） |
| 49 | `req complete` | `req complete <id> --json` | `schemaVersion,id,from,to,status`（`gates` 末位条件键） |
| 50 | `req plan` | `req plan <id> [--text <md> \| --file <path>] [--force] --json` | `schemaVersion,id,path,created,overwritten,lines`（`--force` 覆盖时末位追加 `replaced`） |
| 51 | `lint adherence` | `lint adherence --json` | `schemaVersion,target,ok,main_write_ratio,subagent_per_req,sync_gap,violation_rate` |
| 52 | `config unset` | `config unset <key> --json` | `schemaVersion,key,removed,path`（键不存在时末位追加 `reason`） |
| 53 | `test plan` | `test plan [--since <ref>] [--files a,b] --json` | `schemaVersion,changedFiles,commands,fallbackFull,source` |
| 54 | `archive delete` | `archive delete <version> [--dry-run] [--force] [--confirm <version>] --json` | `schemaVersion,version,removed,path`（拒绝时末位追加 `reason`） |
| 55 | `archive merge` | `archive merge <from...> --into <version> [--dry-run] --json` | `schemaVersion,into,from,dryRun,counts,removed` |
| 单列 | `--version --json` | `--version --json` / `-v --json` | `schemaVersion,version,node`（**不计入 55 / 56**） |

> 说明：以上为命令面概览（55 个成功出口；v1.5.6 #41 → v1.5.8 #42 → v1.5.10 #43 → v1.6.0 #44 补登 + #45/#46 → v1.6.1 #47~#51 → v1.6.5 #52 `config unset` → v1.6.6 #53 `test plan` / #54 `archive delete` → REQ-087 #55 `archive merge`）；完整子命令 / 选项以 `openfeel <cmd> --help` 为准。

## release — 发布链路（v1.6.1 / REQ-061；v1.6.5 / REQ-074 增 `--bump`；`npm run release`，非 CLI 子命令）

`scripts/release.mjs` 把发版收成**一条命令**，六步固定序：`version` → `build` → `publish` → `market` → `archive-commit` → `tag`（`--json` 的 `steps[].id` 逐字等于该数组）。它是 `package.json` 启动的独立脚本，**不是 `openfeel` CLI 子命令**，因此其 `--json` **不计入** CLI JSON 出口表（形状锁在 `test/scripts/release.test.ts`）。

```bash
npm run release -- [<version>] [--dry-run | --publish] [--skip-build] [--with-market]
                   [--notes-only [--write-notes]] [--commit-archive] [--tag] [--push] [--json]
                   [--bump patch|minor|major [--reason <text>] [--confirm] [--confirm-twice]]
```

| 开关 | 语义 |
|------|------|
| `<version>`（位置参数） | 目标版本（缺省 = `package.json.version`，可带 `v` 前缀）；非 `--notes-only` 时必须与两个 `package.json` + `CHANGELOG.md` 顶部 `## [x.y.z]` 一致，否则 `version` 步骤 `failed` / exit 1 且后续步骤全 `skipped`（差异逐条打印，无独立错误码）。`--notes-only` 只校验两个 `package.json` 的 lockstep（草稿本就写给尚未发布的版本） |
| `--dry-run` | 安全预演**整条六步链**：publish 子步执行 `npm publish --dry-run --access public`（双包各一次，`publishMode='dry-run'`，不查 `npm whoami`），**不真发**；`market` / `archive-commit` / `tag` 记 `planned`（不是 `skipped`），分别给出将执行的 `cmd`、`archive-commit` 的归档产物 `paths`、`tag` 的 tag 名；不真提交、不打 tag。与 `--publish` **互斥**（同给 → exit 1） |
| `--publish` | **人工兜底**（常规路径不用它）：先 `npm whoami`，失败 → exit 1 早停（后续全 `skipped`）、提示 `npm login`、**绝不打印 token**；成功才 `npm publish --access public` 两个包（根包 + `dsh/`）。标准发布路径是 push 到 master 后由 CI 自动发布，见下「发布流程」 |
| `--skip-build` | 跳过 `npm run build`（`build` 步骤记 `skipped`） |
| `--with-market` | 即使安全预演也执行 `npm run market:index`（真实发布时本就执行）；缺省预演下 `market` 记 `planned` |
| `--notes-only` | 只从 `.openfeel/flow-archive/<version>.json` 的需求标题 + stage 摘要（`.openfeel/log/archive-<stage>.md`）的 REV 结论生成 CHANGELOG 草稿并打印到 stdout；**默认零写盘**——`CHANGELOG.md` 字节不变、不写 `docs/releases/`，其余五步全 `skipped` |
| `--write-notes` | 必须与 `--notes-only` 同用（单独给 → 参数非法 exit 1）：把草稿写入 `docs/releases/<version>.md`；**已存在不覆盖**（`docs/releases/v<version>.md` 也算已存在，草稿仍打印）；`--dry-run` 下仍不写盘。人工确认后手工合并进 `CHANGELOG.md` |
| `--commit-archive` | 只 `git add` 归档产物白名单（单点常量 `ARCHIVE_ARTIFACTS`，**7 项**：`.openfeel/log/archive-*.md`、`docs/releases/*.md`、`.openfeel/checkpoints/*.json`、`.openfeel/flow-archive/*.json`、`CHANGELOG.md`、`docs/VERSIONS.md`、`docs/market/index.json`）后 `git commit -m "chore(release): <版本>"`；**不 push、不打 tag**；无匹配产物 → `skipped`（不空提交） |
| `--tag` | 打 `v<version>` tag（不 push）；缺省不打记 `skipped`，`--dry-run` 下记 `planned` 并给出 tag 名 |
| `--push` | **收尾推送**（六步之外，不占 `steps[].id`）：在 `archive-commit` / `tag` 之后执行 `git push`（打了 tag 时再 `git push origin v<版本>`）；`--dry-run` 下只标 `planned`、**不真推**；缺省记 `skipped`、零 git 推送。推到 master 且版本与 npm 不同 → CI 自动 `npm publish` |
| `--bump <patch\|minor\|major>` | **版本只在发布窗口动**（v1.6.5 / REQ-074；独立模式，不进六步链）：目标版本 = 上次发布基线递增（**不取当前 `package.json`**）；当前版本已等于目标 → 打印 `no-op: already <v>`、exit 0、**零写盘**；写 `package.json` / `dsh/package.json` / `package-lock.json` 的 **5 个版本字段**（root / dsh 版本 + `dsh/package.json` 的 `requiresCli = ">=<新版本>"` + lock 顶层与 `packages[""]`），不写 CHANGELOG / VERSIONS（归发布批次人工）。与 `--publish` / `--push` / `--commit-archive` / `--tag` / `--notes-only` **互斥**（同给 → exit 1）。**guard 口径（v1.6.8 / REQ-089 起）**：`--dry-run` 预演一律可用；真实 bump 只在**发布窗口内**放行 —— 存在活跃阶段处于 `exec_running` / `review_passed` / `test_passed` / `archiving` 之一，且调用是单条干净、仓库自身的 `node scripts/release.mjs --bump …` 或项目根 `npm\|pnpm\|yarn\|bun run release -- --bump …`（`package.json.scripts.release` 恰为 `node scripts/release.mjs`、无 pre/postrelease 钩子、release 前零 flag）→ guard allow 并落审计 `reason=shell-release-bump-window` / `kind=release-bump`，随后由本脚本执行并自判；窗口外或载体/形状不合格仍以 `kind=release-bump` / `reason=shell-release-bump` 拒绝。`--publish` / `--tag` / `--commit-archive` / `--push` 任何相位都硬拒 |
| `--reason <text>` | `--bump minor` / `--bump major` 必须给出理由（缺 → exit 1 零写盘） |
| `--confirm` | **只约束 `--bump`**：真实 bump 必须显式确认（缺 → exit 1 零写盘、三文件哈希不变）；`--publish` / `--push` 语义不变、**不需要**它。带 `--confirm` 的真实 bump 只在发布窗口内由 guard 放行仓库自身的单条干净调用（见上），窗口外仍被拒；窗口内缺 `--confirm` 由 guard 放行调用后仍由本脚本 exit 1 零写盘 |
| `--confirm-twice` | **v1.6.6 / REQ-084 起已废弃**（保留解析以兼容旧脚本，不再能绕过）：距上次发布 < 24h 再发 patch 现在是**硬门**（exit 1 零写盘），与是否带此旗标无关。数据源 `.openfeel/release/last.json` 的 `at` → 回退 `flow-archive` 的 `archived_at`；都拿不到则不触发冷却门 |
| `--json` | 脚本自有机器可读输出 `{ok, exitCode, version, mode, steps[{id,status,cmd,substeps,…}], push, draft, draftPath, draftWritten}`；`steps[].status` ∈ {`pending`, `ok`, `failed`, `skipped`, `planned`}（`planned`/`ok` 可带 `paths`/`tag`/`substeps`/`reason`/`note`）；`push` 是六步之外的收尾动作（`{status,cmd,reason?,note?}`）；**不进 CLI 出口表** |

> **默认语义**：既无 `--publish` 也无 `--dry-run` → `publish` 步骤 `skipped`（`publishMode='ci'`，`reason` 含 `publish skipped`；`cmd` 仅作说明书，**零真实 `npm publish`**）；`market` / `archive-commit` / `tag` 各自缺省也 `skipped`，分别需 `--with-market` / `--commit-archive` / `--tag`；`push` 缺省 `skipped`，需 `--push`。任何前序步骤失败 → exit 1 且后续步骤全 `skipped`。发版提交发生在 `done` 相位，脚本**由人类在外部终端执行**；agent 只交付脚本与 `--dry-run` / `--notes-only` 取证。**v1.6.8 / REQ-089**：真实 bump 在**发布窗口内**（活跃阶段处于 `exec_running` / `review_passed` / `test_passed` / `archiving` 之一）可由 agent 经仓库自身 `node scripts/release.mjs --bump …` 或项目根 `npm run release -- --bump …` 执行（guard allow，审计 `reason=shell-release-bump-window`），窗口外仍以 `shell-release-bump` 拒绝；`--dry-run` 预演一律可用；`--publish` / `--tag` / `--commit-archive` / `--push` 仍任何相位硬拒。
>
> **本批次清单（`--bump` 输出）**：只列 `status=done` 且（`target_version` = 目标版本 **或** 关联 `<目标版本>-stage-*` 阶段）的 REQ，**旧的 done 会被过滤**；真实模式下改动文件数用 `git rev-list -1 HEAD -- .openfeel/flow-archive/<上次版本>.json` + `git diff --name-only`，再并上 `git status --porcelain` 去重（不依赖 tag）；`--dry-run` 不跑 git → `files=null`。距上次发布 < 24h 再发 patch 打印明确 warn，且**真实 bump 现在硬拒 exit 1 零写盘**（v1.6.6 / REQ-084；`--confirm-twice` 已废弃、不再能绕过；`--dry-run` 预演仍可看清单）。`--json` 在末位追加 `batch{version,reqs,stages,files,warn}` 与 `bump{from,to,kind,reason,files,written,dryRun,baseline}`（既有键序不变）。
>
> **发布流程（CI 自动发布）**：**push 到 master** 且 `package.json` 版本与 npm 已发版本不同 → CI 的 publish job（`.github/workflows/ci.yml`，`if: github.ref == 'refs/heads/master'`）自动 `npm publish` 两个包；**tag / release 不触发**，**不需要手动 `npm publish`**（也不必打 tag）。本地用 `npm run release -- --push` 推送 commit；只有 CI 失败时才用 `--publish` 兜底，并在提交信息 / 日志记录原因。
>
> **版本号分级**：版本号**默认按补丁 `x.y.Z` 推进**（修 CI / 改文档 / 补测试 / 修 bug → 只 `Z+1`）；**只有结构性 / 行为性变更才升 minor**；**破坏性变更才升 major**；小改动不要升二级 / 一级。
>
> **PowerShell 尾说明**：`dsh/ADAPTER.md` 的 release 示例里 `Select-Object -First 2` / `Out-Null` 是 PowerShell 管道尾（白名单容忍的只读消费者）；bash 等价写法为 `head -n 2` / `>/dev/null`。

## update — 更新适配文件

更新平台适配文件（当前：OpenCode 适配器）——Agent 定义、Skill 文件、`AGENTS.md`，以及**全局 `opencode.jsonc` 的深度合并**（`instructions` 拼接去重 / `agent` 补缺 / 其他对象递归 / 标量覆盖；用户未知字段 passthrough）。部署覆盖既有框架资产前自动备份（`~/.openfeel/backup/{ts}/`）。

```bash
openfeel update [path] [--lang <zh-CN|en>] [--force] [--tools <list>]
```

| 参数 | 说明 |
|------|------|
| `path` | 目标项目路径，默认为当前目录 |
| `--tools <list>` | 部署目标工具（逗号分隔，如 `opencode,claude`）；与 `setup` 共用 `parseToolList`，非法值 exit 1；默认仅默认启用工具（不带 `--tools` 时 `~/.claude/` 零触）。**`dsh` 不适用于 update**：`--tools dsh` → exit 1（在 auto-init / 写盘前），请改用 `openfeel setup --tools dsh` |
