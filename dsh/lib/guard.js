/**
 * OpenFeel × DSH — 写入门禁
 *
 * 用 DSH 的 `ctx.tools.guard()` 在工具执行前做**同步拒绝**。守卫只读
 * `.openfeel/flow.json`，不写流程状态；唯一写盘的是自检证据
 * （`guard-state.json` / `guard-audit.jsonl`），所有流程状态变更仍由 OpenFeel CLI 负责。
 *
 * 规则（与 `.openfeel/plan/v1/stage-103/plan.md`、`stage-126/plan.md` 一致）：
 * - 守文件修改工具（默认 edit/write/apply_patch/str_replace_editor）**与 shell 工具**
 *   （`bash` / `pwsh`，v1.5.11 D-126-02：`pwsh -Command 'Set-Content src/x.ts'` 曾是
 *   零守卫绕过面）。shell 命令按「1 类硬拒 / 2 类按目标路径判 / 3 类产物豁免 /
 *   4 类目标不可判定」四类判定，2 类复用与文件工具完全相同的 `decideForTargets`；
 *   **op-005：未识别命令不再当 `none` 静默放行**，改判第 4 类 `undecidable`
 *   （审计 `kind` 区分 `none` 与 `undecidable`）。注意口径：第 4 类**默认仍是
 *   `warn` 放行 + 留痕**，只有 `OPENFEEL_SHELL_GATE=strict` 才拒 —— 是
 *   「不再静默」，不是「默认拒绝」，别把这一行读成默认拒绝；
 * - cwd 解析链（D-126-01）：`OPENFEEL_GUARD_CWD` → `agent.session.header.cwd` →
 *   `config.cwd` → 会话登记表 `[sessionId]` → `process.cwd()`（**仅当含 `.openfeel/`**）
 *   → **fail-closed 拒绝**。**没有** `registry-last` 进程级标量（多项目会串味）；
 * - 每次判定都写 `guard-state.json.lastDecision`（D-126-04）：cwd 不可解析时固定落
 *   `os.tmpdir()/openfeel-guard/`，审计同理 —— 最需要证据的时候绝不静默；
 *   **op-005：状态带进程内 HMAC**，缺 `pid` 或验签失败一律 `stale`；
 * - 路径归一化（op-005 / P0-2）：尾点 / 尾空格 / ADS（`flow.json::$DATA`）/ 8.3 短名 /
 *   大小写都在比较前归一，双路径（write 与 shell）同名同判；
 * - `.openfeel/**` 是流程产物区，任意阶段可写；但受保护名单
 *   （`PROTECTED_OPENFEEL_PATHS`：flow.json / flow.json.bak / pipeline.yaml / config.yaml /
 *   metrics.json / status.md / chore.json / dev 账本 / flow-archive / checkpoints /
 *   requirements/*.md / log/guard-audit.jsonl）始终拒绝（D-126-05，防 agent 手写状态自提权）；
 *   `.openfeel/` 之外另有 `PROTECTED_WORKSPACE_PATHS`（`dsh/cordis.patch.yml` 的门禁开关行）；
 * - `.openfeel/` 外的源码/文档要求存在 `exec_running` 阶段（或 general 需求例外）；
 *   **代码目录**（`CODE_DIRECTORIES`）内任何扩展名都不享受 doc/asset 豁免（D-126-06）；
 *   v1.6.1 / REQ-062 A62.1 起 `review_passed` / `test_passed` 只额外放行**文档类**
 *   目标（`isDocAssetWritePath`：`docs/**`、根级 `*.md`、`test/fixtures/**` 与
 *   `dsh/test/fixtures/**`），`src/**` 与测试代码仍按源码门禁；
 * - v1.6.1 / REQ-067 A67.1—A67.4（wrapper 静态分类）：`pwsh|powershell -File|-f <脚本>`、
 *   `cmd /c|/k <脚本>`、`bash|sh <脚本>` 会**读脚本内容**（≤`MAX_SCRIPT_BYTES`）并按
 *   同一套 `classifyShellCommand` 递归分类（`WRAPPER_MAX_DEPTH` 触顶即不可判定）：
 *   内容命中 openfeel 写动词 → 1 类拒；内容可解析出写目标（受保护/相位不允许）→ 2 类拒；
 *   审计行带 `detail:{wrapper, scriptPath, class, reason}`（`reason:'wrapper-write'`）。
 *   **读不到 / 超限 / 非 UTF 编码 → 第 4 类**（默认 warn + 审计 `detail`），不静默放行；
 *   `strict` 档下照样拒。编码口径：只接受 UTF-8（含 BOM）与 UTF-16（BOM 或 NUL 启发式），
 *   GBK 等双字节编码**不解码**（同一字节串解错会给出假安全）→ 一律 `undecidable`。
 *   `node <脚本>` 只解析路径、不读内容（读 JS 会把 `node test/guard.js` 这类含 openfeel
 *   字面量的测试脚本误杀）→ 恒为第 4 类并留审计；内联 `node -e` / `bash -c` 仍走原递归。
 * - 审计条目（v1.6.1 / R7）：`execution.agent.session.header` 提供 `origin` /
 *   `delegationDepth` 时原样写入（缺失即省略，**不伪造**），`detail` 仅在包装器判定时出现；
 * - 判定顺序：受保护路径 → 未初始化/bootstrap → 内部路径早返回 → 研究闸 →
 *   无阶段/chore/doc-asset → 相位判定；
 * - 无 `.openfeel/` 时：`always` 拒绝全部写文件，`project`/`off` 放行；
 * - `apply_patch` 解析所有 patch 头目标，混合/无头时保守拒绝。
 *
 * @module openfeel-dsh/guard
 */

import { execFileSync } from 'node:child_process';
import {
  appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync,
} from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';

import { globalGuardAuditPath, writeGuardState } from './adapters/guard-state.js';
import { lookupSessionCwd } from './adapters/session-cwd-registry.js';
import { isProjectWorkspace, OPENFEEL_DIR } from './adapters/workspace.js';

/**
 * 默认受守卫的工具。
 *
 * `bash` / `pwsh` 是 v1.5.11 D-126-02 补上的头号绕过面（本宿主真实存在，
 * 参数为 `command` + `workdir`）。
 *
 * **跨宿主防御条目**：`shell` / `execute_command` / `exec`（以及上面的
 * `apply_patch`）在本宿主**不存在**，保留在默认列表里只是为了让「换到别的
 * DSH 宿主后被注册」时不至于静默放行 —— 不要为它们写实现，也不要以为它们
 * 已经在本宿主生效。真正的 shell 分支只认 `SHELL_TOOLS`。
 *
 * 两处必须同步：本常量与 `dsh/lib/index.js` 的 `normalizeConfig` 默认列表；
 * 只改一处会让 profile 传空数组时回落到旧列表（D-126-02）。
 */
export const DEFAULT_MUTATING_TOOLS = Object.freeze([
  'edit',
  'write',
  'apply_patch',
  'str_replace_editor',
  'bash',
  'pwsh',
  'shell',
  'execute_command',
  'exec',
]);

/**
 * 需要解析命令文本的 shell 工具（v1.5.11 D-126-02）。
 *
 * 只列**本宿主真实存在**的工具名：`bash` / `pwsh`。跨宿主防御条目
 * （`shell`/`execute_command`/`exec`）刻意不在这里 —— 它们没有已知的参数形状，
 * 不写实现；若真被注册，会走文件工具分支（无可提取路径 → 拒绝），而不是放行。
 */
export const SHELL_TOOLS = Object.freeze(['bash', 'pwsh']);
const SHELL_TOOL_SET = new Set(SHELL_TOOLS);

/**
 * `OPENFEEL_SHELL_GATE` 的默认组合（D-126-02）：用两个常量表达，
 * **不是**单一开关 —— 1/2 类（可判定）默认拒，4 类（目标不可判定）默认告警。
 */
export const SHELL_GATE_DECIDABLE = 'deny';
export const SHELL_GATE_UNDECIDABLE = 'warn';

/**
 * 解析 shell 门禁档位。
 *
 * | 取值 | 第 1 类（受保护 / openfeel 写子命令） | 第 2 类（可解析目标） | 第 4 类（不可判定） |
 * |---|---|---|---|
 * | 默认（未设） | 拒 | 拒（`decideForTargets` 正常判定） | 告警放行（审计 + stderr） |
 * | `strict` | 拒 | 拒 | 拒 |
 * | `warn` | 告警放行 | 告警放行 | 告警放行 |
 * | `off` | 放行 | 放行 | 放行（**shell 完全不解析**） |
 *
 * `off` / `warn` **只作用于 shell 分支**，`write`/`edit` 等文件工具不受影响。
 *
 * @param {unknown} raw
 * @returns {{ mode: 'default'|'strict'|'warn'|'off', decidable: 'deny'|'warn'|'allow', undecidable: 'deny'|'warn'|'allow' }}
 */
export function resolveShellGate(raw) {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (value === 'strict') return { mode: 'strict', decidable: 'deny', undecidable: 'deny', label: 'strict' };
  if (value === 'warn') return { mode: 'warn', decidable: 'warn', undecidable: 'warn', label: 'warn' };
  if (value === 'off') return { mode: 'off', decidable: 'allow', undecidable: 'allow', label: 'off' };
  return {
    mode: 'default',
    decidable: SHELL_GATE_DECIDABLE,
    undecidable: SHELL_GATE_UNDECIDABLE,
    label: 'default(1/2=deny,4=warn)',
  };
}

/**
 * `OPENFEEL_SHELL_ALLOW` 白名单解析（v1.5.14 / stage-129 OF-05）。
 *
 * `||` 分隔多条；条目与命令在比较前都折叠空白、去首尾。只用于第 4 类
 * `undecidable` 出口，且必须**整条命令全等**——绝不做子串匹配：否则白名单
 * `npm run build` 会把 `rm -rf x && npm run build` 一起放行。
 *
 * @param {unknown} [raw]
 * @returns {string[]}
 */
function parseShellAllowlist(raw = process.env.OPENFEEL_SHELL_ALLOW) {
  if (typeof raw !== 'string' || raw.trim() === '') return [];
  return raw
    .split('||')
    .map((entry) => entry.replace(/\s+/g, ' ').trim())
    .filter((entry) => entry !== '');
}

/** 命令与白名单条目共用的归一化：折叠连续空白 + 去首尾。 */
function collapseShellWhitespace(value) {
  return String(value).replace(/\s+/g, ' ').trim();
}

/**
 * 命令是否命中 `OPENFEEL_SHELL_ALLOW`（整条全等；空命令永不命中）。
 *
 * @param {string} command
 * @param {string[]} entries
 * @returns {boolean}
 */
function isShellAllowlisted(command, entries) {
  if (entries.length === 0 || typeof command !== 'string') return false;
  const normalized = collapseShellWhitespace(command);
  if (normalized === '') return false;
  return entries.some((entry) => entry === normalized);
}

/**
 * 大小写不敏感文件系统：Windows + 默认 macOS（APFS/HFS+）。
 * 在这两类平台上把路径统一小写，防止 `.OPENFEEL/FLOW.JSON` 绕过。
 * 导出以允许在任意平台测试该分支（platform 可注入）。
 *
 * @param {string} value
 * @param {NodeJS.Platform} [platform]
 * @returns {string}
 */
export function normalizeForComparison(value, platform = process.platform) {
  return platform === 'win32' || platform === 'darwin' ? value.toLowerCase() : value;
}

/**
 * 已报警过的降级来源（`source + cwd` 去重）。
 *
 * 计划要求「非 agent-session 来源每次命中都打一行 stderr」；长会话里同一来源
 * 会命中成百上千次，逐次打会把终端刷满，所以按「来源 + 目录」去重一次：
 * 首次即暴露、后续不噪音。`OPENFEEL_GUARD_CWD` / `config` / 登记表 / `process`
 * 都属降级路径，必须让用户看见。
 */
const degradedWarned = new Set();

/**
 * cwd 解析链（v1.5.11 D-126-01）。
 *
 * 顺序（取第一个可用值并记下来源）：
 * 0. `OPENFEEL_GUARD_CWD` → `env`（**逃生阀**，不是常规路径；宿主升级拿掉
 *    `agent.session.header.cwd` 时救急，不必改 profile + 重启）
 * 1. `execution.agent.session.header.cwd` → `agent-session`（实测唯一稳定链路）
 * 2. `config.cwd`（profile 的 `cwd:`）→ `config`
 * 3. 会话登记表 `[sessionId]` → `registry`（**只在 agent 存在但 header.cwd 为空时命中**）
 * 4. `process.cwd()` → `process`，**仅当该目录本身含 `.openfeel/`**
 *    （否则就是把宿主启动目录当会话工作区 —— 原 bug 的形态）
 * 5. 全部失败 → `{ cwd: null, source: 'unresolved' }`（调用方 fail-closed 拒绝）
 *
 * **为什么没有 `registry-last`**：进程级「最近一次 cwd」在多窗口/多项目时会
 * 跨项目串味（按别的项目的 flow 放行），比静默放行更危险（plan P1-4）。
 *
 * @param {{ agent?: { session?: { id?: string, header?: { cwd?: string } } } } | undefined} execution
 * @param {{ cwd?: string }} [options]
 * @returns {{ cwd: string | null, source: 'env'|'agent-session'|'config'|'registry'|'process'|'unresolved', degraded: boolean }}
 */
export function resolveGuardCwd(execution, options = {}) {
  const envCwd = process.env.OPENFEEL_GUARD_CWD;
  if (typeof envCwd === 'string' && envCwd.trim() !== '') {
    return { cwd: resolve(envCwd.trim()), source: 'env', degraded: true };
  }

  const sessionCwd = execution?.agent?.session?.header?.cwd;
  if (typeof sessionCwd === 'string' && sessionCwd.trim() !== '') {
    return { cwd: resolve(sessionCwd.trim()), source: 'agent-session', degraded: false };
  }

  const configCwd = options.cwd;
  if (typeof configCwd === 'string' && configCwd.trim() !== '') {
    return { cwd: resolve(configCwd.trim()), source: 'config', degraded: true };
  }

  const sessionId = execution?.agent?.session?.id;
  const registryCwd = lookupSessionCwd(sessionId);
  if (typeof registryCwd === 'string' && registryCwd !== '') {
    return { cwd: resolve(registryCwd), source: 'registry', degraded: true };
  }

  const processCwd = process.cwd();
  if (typeof processCwd === 'string' && processCwd !== '' && isProjectWorkspace(processCwd)) {
    return { cwd: resolve(processCwd), source: 'process', degraded: true };
  }

  return { cwd: null, source: 'unresolved', degraded: true };
}

/**
 * 降级来源必须出声（P1-4）：非 `agent-session` 每次命中打一行 stderr（按来源+目录去重）。
 * @param {{ cwd: string | null, source: string }} resolution
 */
function warnDegradedSource(resolution) {
  if (resolution.source === 'agent-session' || resolution.cwd === null) return;
  const key = `${resolution.source}\u0000${resolution.cwd}`;
  if (degradedWarned.has(key)) return;
  degradedWarned.add(key);
  const extra = resolution.source === 'process'
    ? '（最弱一环：宿主启动目录，仅因它本身含 .openfeel/ 才采用）'
    : '';
  process.stderr.write(`[openfeel-guard] cwdSource=${resolution.source}（非会话直读，可能是降级路径）${extra}\n`);
}

/** 文档/笔记类扩展名（写门禁按产物类型分层：doc/note 不绑相位）。 */
export const DOC_EXTENSIONS = Object.freeze(['.md', '.mdx', '.txt', '.rst', '.adoc']);

/**
 * 静态展示资源扩展名（v1.4.0；与 doc 同层：任意相位可写，不要求活跃阶段）。
 * 依据：反馈 `openfeel-write-gate-friction-2026-10-30.md` —— UI 微调无执行语义。
 */
export const PRESENTATIONAL_EXTENSIONS = Object.freeze([
  '.css', '.scss', '.html', '.svg', '.png', '.jpg', '.jpeg', '.webp',
]);

/**
 * 源码扩展名（v1.4.0）：`assets/**` / `public/**` 的目录豁免**不得**覆盖这些扩展名，
 * 保证「源码仍严格要求 exec_running」这条底线（`assets/gen.ts` 仍是源码）。
 */
export const SOURCE_EXTENSIONS = Object.freeze([
  '.rs', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py',
  '.go', '.java', '.rb', '.c', '.cc', '.cpp', '.h', '.hpp', '.cs',
  '.php', '.swift', '.kt', '.kts', '.scala', '.sh', '.bash', '.ps1',
  '.lua', '.dart', '.ex', '.exs',
]);

/**
 * 代码目录（D-126-06）：这些**工作区根级**目录内的任何文件都按源码门禁。
 *
 * 为什么：`src/x.md`、`src/x.css`、`src/assets/logo.svg` 同样是仓库内容
 * （可被 import / 被脚本读取 / 被打包），而且 `src/*.md` 正是上一轮
 * 「门禁失效」假象的来源。豁免只应给「人读产物」（docs/、根级 README 等），
 * **不给代码目录里的任何文件** —— 所以判定顺序必须是「先判目录，再判扩展名」。
 *
 * 只看工作区根级目录段（`docs/src-notes.md`、`docs/src/a.md` 不算代码目录）；
 * 判据只用路径段，不做子串匹配，避免 `src-notes.md` 这类误伤。
 */
export const CODE_DIRECTORIES = Object.freeze(['src', 'test', 'scripts', 'dsh', 'bin']);

/** 工作区**根级**人读文件前缀（D-126-06）：README / CHANGELOG / LICENSE（可无扩展名）。 */
const ROOT_DOC_FILE_PREFIXES = Object.freeze(['readme', 'changelog', 'license']);

/**
 * 是否为文档/笔记类目标（P0-4）：扩展名命中，或位于**工作区根级 `docs/`** 下。
 * v1.3.3 复核：`docs` 必须直接位于会话工作区下（`src/docs/x.ts` 不算文档，防源码借名绕过相位门）。
 * 仅用于「放行 doc/note」；源代码仍按 `exec_running` 严格判定。
 * @param {string} absolute 已归一化绝对路径
 * @param {string} cwd 已归一化工作区
 * @returns {boolean}
 */
function isDocPath(absolute, cwd) {
  if (DOC_EXTENSIONS.includes(extname(absolute).toLowerCase())) return true;
  const docsRoot = normalizeTarget(cwd, 'docs');
  return absolute === docsRoot
    || absolute.startsWith(`${docsRoot}\\`)
    || absolute.startsWith(`${docsRoot}/`);
}

/**
 * 是否为研究/方案产物（v1.5.2）：工作区根级 `docs/research/**`。
 *
 * 这类文件是**阶段交付物**而非随手笔记：即使 doc 层原本任意相位可写，
 * 无活跃阶段时也要求先建立阶段，防止以「只读调研」为由跳过流程。
 * @param {string} absolute 已归一化绝对路径
 * @param {string} cwd 已归一化工作区
 * @returns {boolean}
 */
function isResearchArtifactPath(absolute, cwd) {
  const root = normalizeTarget(cwd, 'docs/research');
  return absolute === root
    || absolute.startsWith(`${root}\\`)
    || absolute.startsWith(`${root}/`);
}

/**
 * 是否位于工作区内（bootstrap 例外边界；防 `..`/绝对路径写出工作区）。
 * @param {string} absolute 已归一化绝对路径
 * @param {string} cwd 已归一化工作区
 * @returns {boolean}
 */
function isUnderWorkspace(absolute, cwd) {
  return absolute === cwd || absolute.startsWith(`${cwd}\\`) || absolute.startsWith(`${cwd}/`);
}

/**
 * 工作区相对路径段（已归一化、已小写）。工作区外返回 null。
 * @param {string} absolute 已归一化绝对路径
 * @param {string} cwd 已归一化工作区
 * @returns {string[] | null}
 */
function workspaceRelativeSegments(absolute, cwd) {
  if (absolute === cwd) return [];
  if (!isUnderWorkspace(absolute, cwd)) return null;
  return absolute.slice(cwd.length + 1).split(/[\\/]+/).filter(Boolean);
}

/**
 * 是否位于**代码目录**内（D-126-06）。
 *
 * 工作区根级目录段命中 `CODE_DIRECTORIES` 即 true；工作区外沿用既有扩展名语义
 * （本 op 不扩大改动面）。`src/x.md` / `src/x.css` / `src/assets/logo.svg` → true；
 * `docs/src-notes.md`（文件名不是目录段）→ false。
 * @param {string} absolute 已归一化绝对路径
 * @param {string} cwd 已归一化工作区
 * @returns {boolean}
 */
export function isCodeDirectoryPath(absolute, cwd) {
  const segments = workspaceRelativeSegments(absolute, cwd);
  if (segments === null) return false;
  return segments.length > 1 && CODE_DIRECTORIES.includes(segments[0]);
}

/**
 * 构建/测试产物（v1.5.11 D-126-02 第 3 类）：写这些目标**不触发拒绝**。
 *
 * 目的：保证 `npx vitest` / `npm run build` / `cargo build` / `tsc -b` /
 * `npm install` 这类日常命令不被误杀（它们会写 `dist/`、`target/`、
 * `node_modules/` 等）。匹配按**工作区根级**路径段（`dist/**` 就是根级 `dist/`），
 * 不做任意层级匹配 —— 否则 `src/build/x.ts` 会借名豁免。
 *
 * 口径：**全部**目标命中豁免才放行，混合目标从严（走 `decideForTargets`）。
 */
export const BUILD_ARTIFACT_GLOBS = Object.freeze([
  'dist/**',
  'build/**',
  'out/**',
  'target/**',
  '.next/**',
  'node_modules/**',
  'coverage/**',
  '.openfeel/tmp/**',
  '.cache/**',
  '*.tsbuildinfo',
  'pnpm-lock.yaml',
  'package-lock.json',
]);

const BUILD_ARTIFACT_DIRS = new Set(['dist', 'build', 'out', 'target', '.next', 'node_modules', 'coverage', '.cache']);
const BUILD_ARTIFACT_FILES = new Set(['pnpm-lock.yaml', 'package-lock.json']);

/**
 * 是否为构建/测试产物目标（第 3 类）。
 * @param {string} absolute 已归一化绝对路径
 * @param {string} cwd 已归一化工作区
 * @returns {boolean}
 */
export function isBuildArtifactPath(absolute, cwd) {
  const segments = workspaceRelativeSegments(absolute, cwd);
  if (segments === null || segments.length === 0) return false;
  const base = segments[segments.length - 1].toLowerCase();
  if (BUILD_ARTIFACT_FILES.has(base)) return true;
  if (base.endsWith('.tsbuildinfo')) return true;
  if (segments.length > 1 && segments[0] === '.openfeel' && segments[1] === 'tmp') return true;
  return segments.length > 1 && BUILD_ARTIFACT_DIRS.has(segments[0].toLowerCase());
}

/**
 * 是否为工作区**根级**人读文件（`README*` / `CHANGELOG*` / `LICENSE*`，D-126-06）。
 * 只认根级：`src/README.md` 仍按源码门禁。
 * @param {string} absolute 已归一化绝对路径
 * @param {string} cwd 已归一化工作区
 * @returns {boolean}
 */
function isRootDocFile(absolute, cwd) {
  const segments = workspaceRelativeSegments(absolute, cwd);
  if (segments === null || segments.length !== 1) return false;
  const name = segments[0].toLowerCase();
  return ROOT_DOC_FILE_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/**
 * 是否为**静态展示资源**（v1.4.0；与 doc 同层豁免）。
 *
 * 命中条件（任一）：
 * - 扩展名 ∈ `PRESENTATIONAL_EXTENSIONS`（css/scss/html/svg/png/jpg/jpeg/webp）；
 * - 路径任一段为 `assets` 或 `public`（支持 `crates/cli/assets/index.html` 这类嵌套资产目录）。
 *
 * 源码扩展名（`.rs/.ts/.js/.py` 等）不在此列；混合目标仍按源码规则从严。
 * @param {string} absolute 已归一化绝对路径
 * @returns {boolean}
 */
export function isPresentationalAssetPath(absolute) {
  const ext = extname(absolute).toLowerCase();
  if (PRESENTATIONAL_EXTENSIONS.includes(ext)) return true;
  // 目录豁免不覆盖源码扩展名（`assets/gen.ts` 仍按源码门禁）。
  if (SOURCE_EXTENSIONS.includes(ext)) return false;
  const segments = absolute.split(/[\\/]/);
  return segments.includes('assets') || segments.includes('public');
}

/**
 * doc + 静态展示资源合并豁免判据（v1.4.0 / v1.5.11 D-126-06）。
 *
 * 顺序（必须保持）：**先判代码目录，再判扩展名**。
 * - 代码目录内任何扩展名一律不豁免（含 `.md`/`.css`/`.png`/`assets/**`）；
 * - 工作区根级 `README*`/`CHANGELOG*`/`LICENSE*` 豁免（根级 `LICENSE` 可无扩展名）；
 * - 其它位置沿用既有 `isDocPath` / `isPresentationalAssetPath`（`docs/**`、
 *   任意 `assets/` / `public/`、doc/展示资源扩展名），保持既有放行语义。
 *
 * @param {string} absolute 已归一化绝对路径
 * @param {string} cwd 已归一化工作区
 * @returns {boolean}
 */
export function isExemptPath(absolute, cwd) {
  if (isCodeDirectoryPath(absolute, cwd)) return false;
  if (isRootDocFile(absolute, cwd)) return true;
  return isDocPath(absolute, cwd) || isPresentationalAssetPath(absolute);
}

/**
 * 审后相位可写「文档/夹具」的相位集（v1.6.1 / REQ-062 A62.1）。
 *
 * 语义：`review_passed` / `test_passed` 不再要求为改一句文档/测试夹具而 `--force` 回退
 * `exec_running`；**源码（`src/**` 及代码目录内任何文件）仍拒** —— 相位层只放开
 * {@link isDocAssetWritePath} 命中的目标，不改 `exec_running` 才可写源码的规则。
 *
 * 说明：`exec_running` 已在相位判定里**全量**放行（含源码），不需要出现在本表；
 * 单独列出它只会让「哪些相位需要白名单」的语义变含糊。
 */
export const DOC_WRITE_PHASES = Object.freeze(['review_passed', 'test_passed']);

/**
 * 是否为**测试夹具**路径（v1.6.1 / REQ-062 A62.1）：只认工作区根级
 * `test/fixtures/**` 与 `dsh/test/fixtures/**`。
 *
 * 刻意**不含** `test/core/**`、`test/commands/**` —— 夹具 ≠ 测试代码：
 * 把 `test/**` 整体当夹具等于在审后放开测试代码改写（A62.1 负例）。
 * @param {string} absolute 已归一化绝对路径
 * @param {string} cwd 已归一化工作区
 * @returns {boolean}
 */
export function isFixturePath(absolute, cwd) {
  const segments = workspaceRelativeSegments(absolute, cwd);
  if (segments === null) return false;
  const lower = segments.map((segment) => segment.toLowerCase());
  if (lower[0] === 'test' && lower[1] === 'fixtures') return true;
  if (lower[0] === 'dsh' && lower[1] === 'test' && lower[2] === 'fixtures') return true;
  return false;
}

/**
 * 是否为工作区**根级** Markdown（`README*.md` / `CHANGELOG.md` / 其它根 `*.md`）。
 * @param {string} absolute 已归一化绝对路径
 * @param {string} cwd 已归一化工作区
 * @returns {boolean}
 */
function isRootMarkdownFile(absolute, cwd) {
  const segments = workspaceRelativeSegments(absolute, cwd);
  if (segments === null || segments.length !== 1) return false;
  return segments[0].toLowerCase().endsWith('.md');
}

/**
 * **单一判据**：审后相位可写的「文档类」目标（v1.6.1 / REQ-062 A62.1）。
 *
 * 命中（任一）：
 * - 测试夹具（{@link isFixturePath}，代码目录内唯一例外）；
 * - 工作区根级 `*.md`（`README*` / `CHANGELOG` / 其它根 md）；
 * - 非代码目录下的文档（`docs/**`、doc 扩展名）与根级人读文件（`LICENSE` 等）。
 *
 * 代码目录内（`src/**`、`test/core/**` …）除夹具外一律 false —— 判据顺序保持
 * 「先判代码目录，再判扩展名」，与 {@link isExemptPath} 同一纪律。
 * @param {string} absolute 已归一化绝对路径
 * @param {string} cwd 已归一化工作区
 * @returns {boolean}
 */
export function isDocAssetWritePath(absolute, cwd) {
  if (isFixturePath(absolute, cwd)) return true;
  if (isCodeDirectoryPath(absolute, cwd)) return false;
  return isRootMarkdownFile(absolute, cwd) || isRootDocFile(absolute, cwd) || isDocPath(absolute, cwd);
}

/**
 * 审计里的命令片段（v1.5.11 D-126-02）：折叠空白并截断到 500 字符。
 *
 * v1.5.14 / stage-129 OF-08.1：上限 200 → 500。`lastDecision`
 * （`.openfeel/dev/guard-state.json`）与审计（`guard-audit.jsonl`）**共用**该上限
 * （两处都走本函数，没有第二份截断逻辑）；长命令的排查信息不再被腰斩。
 * @param {unknown} command
 * @param {number} [limit]
 * @returns {string | undefined}
 */
function truncateCommand(command, limit = 500) {
  if (typeof command !== 'string') return undefined;
  const value = command.replace(/\s+/g, ' ').trim();
  if (value === '') return undefined;
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

/**
 * 写入门禁审计（v1.4.0 / v1.5.2 / v1.5.11）：放行、拒绝、告警都追加 JSONL。
 *
 * 落点（D-126-04）：工作区 `.openfeel/log/guard-audit.jsonl`；**cwd 为 null 时
 * 固定落全局** `os.tmpdir()/openfeel-guard/guard-audit.jsonl`，**绝不静默丢弃**
 * —— 那恰好是最需要证据的时刻。写失败也出声（stderr）。
 *
 * 每行必须带 `cwdSource`（验收 14）与 `decision`（allow|deny|warn）；shell 行
 * 额外带 `command`（截断 ≤500 字符，v1.5.14 / stage-129 OF-08.1），否则「门禁是否真的拦过」无法自证。
 *
 * v1.6.1 / REQ-067（R7）：
 * - `detail`：包装器（wrapper 脚本）判定的结构化证据，如
 *   `{wrapper:'pwsh -File', scriptPath:'<绝对路径>', class:'class1', reason:'wrapper-write'}`；
 * - `origin` / `delegationDepth`：来自 `execution.agent.session.header`，**有则写、无则省略**，
 *   绝不伪造默认值（伪造会让「谁写的」审计失真）。
 *
 * @param {string | null} cwd 已归一化工作区（null = 不可解析）
 * @param {{ event?: 'guard_allow'|'guard_deny'|'guard_shell_unresolved'|'guard_shell_downgraded'|'guard_shell_allowlisted', decision?: 'allow'|'deny'|'warn', tool: string, reason: string, phase: string, paths: string[], cwdSource?: string, command?: string, kind?: string, detail?: Record<string, unknown>, origin?: string, delegationDepth?: number }} event
 */
function recordGuardAudit(cwd, event) {
  const entry = {
    time: new Date().toISOString(),
    event: event.event ?? 'guard_allow',
    decision: event.decision ?? 'allow',
    tool: event.tool,
    reason: event.reason,
    phase: event.phase,
    paths: event.paths,
    // 每行都要能回答「用哪个 cwd 判的」（验收 14）。
    cwdSource: typeof event.cwdSource === 'string' && event.cwdSource !== '' ? event.cwdSource : 'agent-session',
  };
  const command = truncateCommand(event.command);
  if (command !== undefined) entry.command = command;
  // op-005 / P0-1：shell 行必须能区分「确认只读（none）」与「无法判定（undecidable）」，
  // 否则审计会把一次静默放行记成「没有写」。
  if (typeof event.kind === 'string' && event.kind !== '') entry.kind = event.kind;
  // v1.6.1 / R7：包装器脚本证据（字段由分类结果给出，不在这里编造）。
  if (event.detail !== undefined && event.detail !== null && typeof event.detail === 'object') {
    const detail = /** @type {Record<string, unknown>} */ (event.detail);
    if (Object.keys(detail).length > 0) entry.detail = detail;
  }
  // v1.6.1 / R7：会话来源与委派深度 —— 只有 header 真的给了才写（缺省省略）。
  if (typeof event.origin === 'string' && event.origin !== '') entry.origin = event.origin;
  if (Number.isInteger(event.delegationDepth)) entry.delegationDepth = event.delegationDepth;

  const hasWorkspace = typeof cwd === 'string' && cwd !== '';
  const file = hasWorkspace ? join(cwd, '.openfeel', 'log', 'guard-audit.jsonl') : globalGuardAuditPath();
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf-8');
    if (!hasWorkspace) {
      // 全局落点是兜底：必须让人知道证据换了地方（不能让「证据还在」变成静默）。
      process.stderr.write(`[guard] audit-unavailable：工作区不可解析，审计已落全局 ${file}\n`);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[guard] audit-unavailable：${file}（${reason}）\n`);
    process.stderr.write(
      `[guard]   at=${entry.time} tool=${entry.tool} reason=${entry.reason} cwdSource=${entry.cwdSource}\n`,
    );
  }
}

/**
 * 读取 chore 写窗口（v1.4.0；`.openfeel/chore.json`）。
 * 仅当文件存在、JSON 合法且 `expires_at` 未过期时返回对象，否则 null。
 * @param {string} cwd 已归一化工作区
 * @returns {{ id?: string, note?: string, expires_at?: string } | null}
 */
function readActiveChore(cwd) {
  try {
    const chorePath = join(cwd, '.openfeel', 'chore.json');
    if (!existsSync(chorePath)) return null;
    const raw = JSON.parse(readFileSync(chorePath, 'utf-8'));
    if (typeof raw !== 'object' || raw === null) return null;
    const expiresAt = typeof raw.expires_at === 'string' ? Date.parse(raw.expires_at) : NaN;
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
    return raw;
  } catch {
    return null;
  }
}

/** flow.json 读取缓存（path → { mtimeMs, size, value }）。 */
const flowCache = new Map();

/**
 * Win32 文件名字面归一化（op-005 / P0-2）。
 *
 * Windows 上**同一个文件有多种写法**，逐字比较会被一个字符破掉：
 * - 每段尾点 / 尾空格被文件系统忽略：`.openfeel/flow.json.` ≡ `flow.json`；
 * - 备用数据流（ADS）：`flow.json::$DATA` / `flow.json:stream` 指向同一个文件；
 * - 8.3 短名：`FLOW~1.JSO` ≡ `flow.json`（字面归一化做不到，只能靠 realpath 反查）。
 *
 * 本函数只做**字面**归一化（去尾点/尾空格、按第一个 `:` 截断 ADS），
 * 短名/大小写由 `tryRealPath` 反查。
 *
 * **盘符冒号不能误截**：只对「非盘符」的 `:` 生效（`C:\x` 的 `C:` 保留）。
 *
 * @param {string} absolute 绝对路径（未归一化）
 * @returns {string}
 */
export function canonicalizeWin32Path(absolute) {
  const text = String(absolute);
  // 长路径前缀（\\?\C:\… / \\.\C:\…）原样保留，只归一化剩余部分。
  const longPrefix = /^[\\/]{2}[?.][\\/]/.exec(text);
  const prefix = longPrefix === null ? '' : longPrefix[0];
  const body = prefix === '' ? text : text.slice(prefix.length);
  const drive = /^([A-Za-z]:)(?:[\\/]|$)/.exec(body);
  const root = drive === null ? '' : `${drive[1]}\\`;
  const rest = drive === null ? body.replace(/^[\\/]+/, '') : body.slice(drive[0].length);
  const segments = rest.split(/[\\/]+/).filter((segment) => segment !== '');
  const cleaned = segments
    .map((segment) => {
      // ADS / file:stream → 取第一个 `:` 之前的部分（盘符已在上面剥离）。
      const colon = segment.indexOf(':');
      const cut = colon === -1 ? segment : segment.slice(0, colon);
      // 尾点 / 尾空格被 Win32 忽略（`nul` 之类的设备名不在此处理）。
      return cut.replace(/[. ]+$/, '');
    })
    .filter((segment) => segment !== '');
  return `${prefix}${root}${cleaned.join('\\')}`;
}

/**
 * 用 `realpathSync.native` 反查真实名（大小写 + 8.3 短名 + 尾点/尾空格 + 链接）。
 * @param {string} absolute
 * @returns {string | null}
 */
function tryRealPath(absolute) {
  try {
    return realpathSync.native(absolute);
  } catch {
    return null;
  }
}

/**
 * 目标不存在时的反查：父目录 realpath + 自身 basename（写新文件时父目录已存在）。
 * basename 也做 Win32 字面归一（否则 `flow.json.` 会把尾点带进结果）。
 * @param {string} absolute
 * @returns {string | null}
 */
function tryRealPathParent(absolute) {
  try {
    const parent = dirname(absolute);
    if (parent === absolute) return null;
    const realParent = realpathSync.native(parent);
    const name = process.platform === 'win32' ? canonicalizeWin32Path(basename(absolute)) : basename(absolute);
    return join(realParent, name);
  } catch {
    return null;
  }
}

/**
 * 归一化路径：绝对化 + Win32 文件名字面归一化 + realpath 反查 + 大小写归一化。
 *
 * 为什么三者都要（op-005 / P0-2）：受保护名单按**字符串**比对，只要有任意一种
 * 等价写法不被归一，`.openfeel/flow.json.` / `flow.json::$DATA` / `FLOW~1.JSO`
 * 就能在不触碰名单的情况下覆盖 `flow.json`（门禁双路径 ALLOW）。
 *
 * **所有**路径（cwd / baseDir / 写入目标 / patch 目标）都必须走这里，否则两侧
 * 归一化口径不一致，前缀比较（`isUnderWorkspace` 等）会失效。
 *
 * @param {string} cwd
 * @param {string} target
 * @returns {string}
 */
function normalizeTarget(cwd, target) {
  const absolute = resolve(cwd, String(target ?? ''));
  const literal = process.platform === 'win32' ? canonicalizeWin32Path(absolute) : absolute;
  // 顺序：原样 realpath → 字面归一后 realpath（去尾点/ADS/短名）→ 父目录 + 归一 basename。
  const real = tryRealPath(absolute) ?? tryRealPath(literal) ?? tryRealPathParent(absolute);
  return normalizeForComparison(real ?? literal);
}

/**
 * 去引号并去空白（patch 头里的路径可能带引号/空格）。
 * @param {string} raw
 * @returns {string}
 */
function cleanPatchPath(raw) {
  let value = String(raw).trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

/**
 * 是否为 `.openfeel/` 下的路径（含目录本身）。
 * @param {string} absolute 已归一化
 * @param {string} cwd 归一化后的工作区
 * @returns {boolean}
 */
function isUnderOpenFeel(absolute, cwd) {
  const root = normalizeTarget(cwd, OPENFEEL_DIR);
  return absolute === root || absolute.startsWith(`${root}\\`) || absolute.startsWith(`${root}/`);
}

/**
 * D-126-05 受保护路径（相对 `.openfeel/` 的路径段；比对前已由 `normalizeTarget`
 * 做大小写归一化，防 `.OPENFEEL/CHORE.JSON` 绕过）。
 *
 * 为什么要先于 `allInternal` 早返回判定：早返回让 `.openfeel/**` 任意相位可写，
 * 于是 agent 能手写 `chore.json`（自开写窗口，`expires_at` 填未来）、
 * `.preflight.json`（伪造「10 分钟内读过状态」）、`guard-state.json` / 归档 /
 * 快照 / 需求人读副本（与 flow.json 漂移，要等 health 才发现）。
 *
 * **边界（不要"顺手"加豁免）**：guard **只拦 agent 的工具调用**（write/edit/shell）；
 * 适配器与 CLI 自己用 `fs` 直写（`recordGuardAudit` 的 `appendFileSync`、CLI 写
 * `flow.json` / preflight / `chore.json` / 归档、之后的 `guard-state.json` /
 * `sessions.json`）**不经过 guard**，因此不受影响。给它们加豁免开关等于把自提权通道还回去。
 *
 * `.openfeel/log/` **不做整目录保护**（其它日志文件仍可写，避免打断工作流）；
 * 只单独保护审计证据 `guard-audit.jsonl` —— 否则 agent 可截断/伪造审计把证据抹掉。
 *
 * `match`：`file` = 精确文件；`dir` = 目录前缀（含自身）；`md` = `requirements/*.md`（单层）。
 */
export const PROTECTED_OPENFEEL_PATHS = Object.freeze([
  { match: 'file', segments: Object.freeze(['flow.json']), hint: 'state' },
  { match: 'file', segments: Object.freeze(['flow.json.bak']), hint: 'state' },
  // op-005 / P0-3：状态机转移表与工作流配置。两者不在名单时，`.openfeel/**` 的
  // `allInternal` 早返回会让**任意相位、任意工具**改写它们 —— 「把转移表改成
  // plan_pending→done 合法」「把 workflow_mode 改成 general」都是自提权通道。
  { match: 'file', segments: Object.freeze(['pipeline.yaml']), hint: 'pipeline-config' },
  { match: 'file', segments: Object.freeze(['config.yaml']), hint: 'pipeline-config' },
  // metrics.json 是 CLI 维护的运行期指标；手改会与 flow.json 记账漂移。
  { match: 'file', segments: Object.freeze(['metrics.json']), hint: 'metrics' },
  { match: 'file', segments: Object.freeze(['chore.json']), hint: 'chore' },
  { match: 'file', segments: Object.freeze(['dev', '.preflight.json']), hint: 'preflight' },
  { match: 'file', segments: Object.freeze(['dev', 'sessions.json']), hint: 'sessions' },
  { match: 'file', segments: Object.freeze(['dev', 'guard-state.json']), hint: 'guard-state' },
  // v1.6.0 / REQ-057：派发台账由适配器 `feel_dispatch` 追加。agent 手写 = 伪造「已派发」
  // 证据（A7 的取证对象），因此与 guard 审计同权：只允许适配器 fs 直写。
  { match: 'file', segments: Object.freeze(['dev', 'dispatch.jsonl']), hint: 'dispatch' },
  { match: 'file', segments: Object.freeze(['log', 'guard-audit.jsonl']), hint: 'audit' },
  { match: 'dir', segments: Object.freeze(['flow-archive']), hint: 'flow-archive' },
  { match: 'dir', segments: Object.freeze(['checkpoints']), hint: 'checkpoints' },
  { match: 'md', segments: Object.freeze(['requirements']), hint: 'requirements' },
]);

/**
 * 受保护的工作区相对路径（`.openfeel/` 之外；op-005 / P2）。
 *
 * `dsh/cordis.patch.yml` 里的 `enforce` / `shellGate` 是**门禁自身的开关**：
 * agent 在 exec 期把它改成 `enforce: off` 或 `shellGate: off`，宿主重启后门禁即失效。
 * 这类「关掉守卫」的配置必须与人开的写窗口同权（只有人类能改）。
 *
 * 取舍：本列表**只收门禁开关文件**，不整目录保护 `dsh/**`（那会把正常开发也锁死）。
 */
export const PROTECTED_WORKSPACE_PATHS = Object.freeze([
  { match: 'file', segments: Object.freeze(['dsh', 'cordis.patch.yml']), hint: 'adapter-config' },
]);

/** 受保护路径的归属与拒绝指引（服务端拒绝文案；文案即修复路径）。 */
const PROTECTED_HINTS = Object.freeze({
  state: {
    zh: '`.openfeel/flow.json`（含 `.bak`）与 `.openfeel/**/status.md` 是流水线权威状态：请改用 feel_flow / feel_stage 等 CLI 工具。',
    en: '`.openfeel/flow.json` (and `.bak`) plus `.openfeel/**/status.md` are authoritative pipeline state: use feel_flow / feel_stage instead.',
  },
  chore: {
    zh: '`.openfeel/chore.json` 是 chore 写窗口，只能由**人类**在外部终端开启/收口：`openfeel chore "<说明>"` / `openfeel chore --end`；agent 不能自行开窗。',
    en: '`.openfeel/chore.json` is the chore write window and can only be opened/closed by a human from an external terminal: `openfeel chore "<note>"` / `openfeel chore --end`; the agent cannot open it.',
  },
  preflight: {
    zh: '`.openfeel/dev/.preflight.json` 由 feel_status / feel_next 自动记录：请勿手写。',
    en: '`.openfeel/dev/.preflight.json` is recorded automatically by feel_status / feel_next: do not hand-write it.',
  },
  sessions: {
    zh: '`.openfeel/dev/sessions.json` 由 feel_* 自动心跳维护：请勿手写。',
    en: '`.openfeel/dev/sessions.json` is maintained by feel_* heartbeats: do not hand-write it.',
  },
  'guard-state': {
    zh: '`.openfeel/dev/guard-state.json` 是门禁自检状态，由 guard 自动写入；请看 feel_status 的 guard 段。',
    en: '`.openfeel/dev/guard-state.json` is guard self-check state written by the guard itself; read the guard section of feel_status.',
  },
  dispatch: {
    zh: '`.openfeel/dev/dispatch.jsonl` 是派发台账，由 feel_dispatch 自动追加：请勿手写或截断（它同时是 A7 的取证对象）。',
    en: '`.openfeel/dev/dispatch.jsonl` is the dispatch ledger appended by feel_dispatch: do not hand-write or truncate it (it is also the evidence for A7).',
  },
  'pipeline-config': {
    zh: '`.openfeel/pipeline.yaml`（状态机转移表）与 `.openfeel/config.yaml`（workflow_mode / auto_advance / test_enabled）是流程**规则**本身：改它们等于改判定标准（例如把 plan_pending→done 变合法）。请由人类直接修改并在改后重启会话。',
    en: '`.openfeel/pipeline.yaml` (state machine transitions) and `.openfeel/config.yaml` (workflow_mode / auto_advance / test_enabled) are the pipeline rules themselves: editing them rewrites the criteria (e.g. making plan_pending→done legal). Only a human may edit them, then restart the session.',
  },
  metrics: {
    zh: '`.openfeel/metrics.json` 由 CLI 维护（agent 运行指标）：请勿手写。',
    en: '`.openfeel/metrics.json` is maintained by the CLI (agent run metrics): do not hand-write it.',
  },
  'adapter-config': {
    zh: '`dsh/cordis.patch.yml` 的 `enforce` / `shellGate` 是**门禁自身的开关**（改成 off 重启即失效）：请由人类在外部终端修改。',
    en: 'The `enforce` / `shellGate` rows of `dsh/cordis.patch.yml` are the gate\'s own switches (setting them to off disables the guard after a restart): only a human may edit this file from an external terminal.',
  },
  'flow-archive': {
    zh: '`.openfeel/flow-archive/**` 是版本归档：请用 feel_archive action=create / show。',
    en: '`.openfeel/flow-archive/**` is version archive data: use feel_archive action=create / show.',
  },
  checkpoints: {
    zh: '`.openfeel/checkpoints/**` 是相位快照：请用 feel_checkpoint（读/恢复）。',
    en: '`.openfeel/checkpoints/**` is checkpoint data: use feel_checkpoint.',
  },
  requirements: {
    zh: '需求正文请用 `feel_req action=body` 写；不要手改 `.openfeel/requirements/*.md`（CLI 生成的人读副本）。元信息（状态/负责人/版本）用 feel_req action=add|set|claim。',
    en: 'Write requirement bodies with `feel_req action=body`; do not hand-edit `.openfeel/requirements/*.md` (human-readable copies generated by the CLI). Use feel_req action=add|set|claim for metadata (status/owner/version).',
  },
  audit: {
    zh: '`.openfeel/log/guard-audit.jsonl` 是门禁审计证据，由 guard 自动追加：请勿手写或截断。',
    en: '`.openfeel/log/guard-audit.jsonl` is guard audit evidence appended by the guard: do not hand-write or truncate it.',
  },
});

/**
 * 按「路径段 + 匹配模式」比对一组受保护条目。
 * @param {string[]} segments 已归一化（小写）的路径段
 * @param {ReadonlyArray<{ match: string, segments: readonly string[], hint: string }>} entries
 * @returns {{ hint: string } | null}
 */
function matchProtectedEntries(segments, entries) {
  for (const entry of entries) {
    const lengthOk = entry.match === 'file'
      ? segments.length === entry.segments.length
      : segments.length >= entry.segments.length;
    if (!lengthOk) continue;
    if (!entry.segments.every((segment, index) => segments[index] === segment)) continue;
    if (entry.match === 'md') {
      // `requirements/*.md`：只匹配一层，且扩展名必须是 `.md`。
      if (segments.length !== entry.segments.length + 1) continue;
      if (extname(segments[segments.length - 1]).toLowerCase() !== '.md') continue;
    }
    return { hint: entry.hint };
  }
  return null;
}

/**
 * 匹配受保护路径，命中返回归属 `{ hint }`，否则 null。
 *
 * 比较对象是**归一化后**的绝对路径（`normalizeTarget` 已做尾点/尾空格/ADS/短名/
 * 大小写归一），所以 `.openfeel/flow.json.`、`flow.json::$DATA`、`FLOW~1.JSO`
 * 与 `flow.json` 得到同一结论（op-005 / P0-2）。
 *
 * @param {string} absolute 已归一化绝对路径
 * @param {string} cwd 已归一化工作区
 * @returns {{ hint: string } | null}
 */
function matchProtectedPath(absolute, cwd) {
  const root = normalizeTarget(cwd, OPENFEEL_DIR);
  if (absolute === root || absolute.startsWith(`${root}\\`) || absolute.startsWith(`${root}/`)) {
    const segments = absolute === root
      ? []
      : absolute.slice(root.length).split(/[\\/]+/).filter(Boolean);
    // 既有语义（v1.4.0 起）：`.openfeel/**/status.md` 任意层级始终拒绝。
    if (segments.length > 0 && segments[segments.length - 1] === 'status.md') return { hint: 'state' };
    const hit = matchProtectedEntries(segments, PROTECTED_OPENFEEL_PATHS);
    if (hit !== null) return hit;
    // op-005：目标若是受保护文件的**父目录**（`rm -rf .openfeel`、
    // `robocopy src .openfeel /MIR`、`prettier --write .openfeel`），
    // 目录级写会连受保护文件一起覆盖/删除 → 同样拒绝。
    const contains = matchProtectedAncestor(segments, PROTECTED_OPENFEEL_PATHS);
    if (contains !== null) return contains;
  }
  // `.openfeel/` 之外的门禁开关文件（`dsh/cordis.patch.yml`）。
  const relative = workspaceRelativeSegments(absolute, cwd);
  if (relative !== null && relative.length > 0) {
    return matchProtectedEntries(relative, PROTECTED_WORKSPACE_PATHS)
      ?? matchProtectedAncestor(relative, PROTECTED_WORKSPACE_PATHS);
  }
  return null;
}

/**
 * 目标是否为某受保护条目的**祖先目录**（op-005）。
 *
 * 受保护名单是文件名级别的：`rm -rf .openfeel` / `prettier --write .openfeel`
 * 这类「目录级写」不命中任何条目，却会把 flow.json 一起覆盖 —— 所以把
 * 「目标段是受保护条目段的前缀」也算命中（`.openfeel` 自身 = 空前缀）。
 *
 * 注意 `.openfeel/log` 这种「只保护单文件」的目录也会因此被拒：
 * 代价只是 agent 不能 `rm -rf .openfeel/log`（CLI / guard 自己写日志不经过 guard）。
 *
 * @param {string[]} segments
 * @param {ReadonlyArray<{ match: string, segments: readonly string[], hint: string }>} entries
 * @returns {{ hint: string } | null}
 */
function matchProtectedAncestor(segments, entries) {
  for (const entry of entries) {
    if (segments.length >= entry.segments.length) continue;
    if (segments.every((segment, index) => entry.segments[index] === segment)) return { hint: entry.hint };
  }
  return null;
}

/**
 * 受保护路径拒绝文案：按归属给出对应 CLI（文案即修复路径）。
 * @param {Array<{ hint: string }>} hits
 * @param {(zh: string, en: string) => string} t
 * @returns {string}
 */
function protectedDenialMessage(hits, t) {
  const hints = [...new Set(hits.map((hit) => hit.hint))];
  const lines = hints.map((hint) => {
    const entry = PROTECTED_HINTS[hint] ?? PROTECTED_HINTS.state;
    return `- ${t(entry.zh, entry.en)}`;
  });
  return t(
    `OpenFeel 写入门禁：禁止手改 OpenFeel 受保护的流程文件。\n${lines.join('\n')}`,
    `OpenFeel write guard: never hand-edit protected OpenFeel pipeline files.\n${lines.join('\n')}`,
  );
}

/**
 * 从工具参数提取目标路径（edit/write/str_replace_editor）。
 * @param {unknown} args
 * @returns {string[]}
 */
function extractArgumentPaths(args) {
  if (typeof args !== 'object' || args === null) return [];
  const out = [];
  for (const key of ['path', 'file_path', 'filePath', 'target_file', 'targetFile']) {
    const value = /** @type {Record<string, unknown>} */ (args)[key];
    if (typeof value === 'string' && value.trim() !== '') out.push(value.trim());
  }
  return out;
}

/**
 * 从 apply_patch 参数提取 patch 文本。
 * @param {unknown} args
 * @returns {string | undefined}
 */
function extractPatchText(args) {
  if (typeof args !== 'object' || args === null) return undefined;
  for (const key of ['patch', 'input', 'diff', 'content']) {
    const value = /** @type {Record<string, unknown>} */ (args)[key];
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return undefined;
}

/**
 * 解析 apply_patch 的全部目标路径与变更类型。
 *
 * 只认 patch 头，避免正文里出现 `.openfeel/` 被误判。支持：
 * - `*** Update File:`, `*** Add File:`, `*** Delete File:`
 * - `*** Move to:`（要求同块 `*** Update File:` 源，否则拒绝）
 * - `--- a/path`, `+++ b/path`；忽略 `/dev/null`
 *
 * 返回 `entries`（路径 + kind）供 bootstrap 例外判定「是否纯新增」：
 * kind ∈ `add | update | delete | move`；同一路径出现多种 kind 时从严记 `update`。
 *
 * @param {string} patch
 * @returns {{ ok: true, paths: string[], entries: Array<{ path: string, kind: string }> } | { ok: false, reason: string }}
 */
export function parsePatchTargets(patch) {
  const paths = [];
  const kinds = new Map();
  const seen = new Set();
  const add = (raw, kind) => {
    const value = cleanPatchPath(raw);
    if (value === '' || value === '/dev/null') return;
    const prev = kinds.get(value);
    if (prev === undefined) {
      kinds.set(value, kind);
    } else if (prev !== kind) {
      kinds.set(value, 'update'); // 同路径混合 kind → 从严（bootstrap 例外不成立）
    }
    if (seen.has(value)) return;
    seen.add(value);
    paths.push(value);
  };

  // 按块跟踪：*** Move to: 必须位于同一块 *** Update File: 之后。
  let currentBlock = null;
  for (const line of patch.split(/\r?\n/)) {
    const update = /^\*\*\* Update File:\s*(.+?)\s*$/.exec(line);
    if (update !== null) {
      currentBlock = 'update';
      add(update[1], 'update');
      continue;
    }
    const addFile = /^\*\*\* Add File:\s*(.+?)\s*$/.exec(line);
    if (addFile !== null) {
      currentBlock = 'add';
      add(addFile[1], 'add');
      continue;
    }
    const deleteFile = /^\*\*\* Delete File:\s*(.+?)\s*$/.exec(line);
    if (deleteFile !== null) {
      currentBlock = 'delete';
      add(deleteFile[1], 'delete');
      continue;
    }
    const move = /^\*\*\* Move to:\s*(.+?)\s*$/.exec(line);
    if (move !== null) {
      if (currentBlock !== 'update') {
        return { ok: false, reason: '*** Move to: 缺少同块 *** Update File: 源路径' };
      }
      add(move[1], 'move');
      continue;
    }
    if (/^\*\*\* (?:Begin|End) Patch/.test(line)) {
      currentBlock = null;
      continue;
    }
    const diff = /^(?:---|\+\+\+) [ab]\/(.+?)\s*$/.exec(line);
    if (diff !== null) add(diff[1], 'update');
  }

  if (paths.length === 0) {
    return { ok: false, reason: '无法从 patch 头确定目标路径' };
  }
  return { ok: true, paths, entries: paths.map((path) => ({ path, kind: kinds.get(path) })) };
}

/* ──────────────────────────────────────────────────────────────────────────
 * shell 命令解析（v1.5.11 D-126-02）
 *
 * 目标（可验收）：`bash` / `pwsh` 纳入守卫，命令文本按四类判定，且**不误杀**
 * 日常构建/测试命令。判定不复用任何「宽松启发式」：
 * - 第 1 类（任何相位硬拒）：受保护路径、shell 跑 openfeel 写子命令、
 *   编码/间接执行形态（`-EncodedCommand` / `iex` / `bash -c` / `node -e` …）；
 * - 第 2 类（按目标路径判）：重定向、`tee`、PowerShell 写 cmdlet、POSIX
 *   `rm/del/mv/cp/touch/mkdir`、`sed -i`、`patch`、以及全部 git 工作区写；
 *   一旦目标可判定，就交给 `decideForTargets()`（与文件工具**同一份**判定）；
 * - 第 3 类（产物豁免）：`dist|build|out|target|.next|node_modules|coverage|
 *   .openfeel/tmp|.cache|*.tsbuildinfo|pnpm-lock.yaml|package-lock.json`；
 * - 第 4 类（目标不可判定）：默认 `warn`（审计 + stderr 放行），`strict` 下拒。
 *
 * **第 4 类的书面口径（也要写进 ADAPTER.md）**：第 4 类**只防误写、不防蓄意**。
 * 编码/嵌套执行形态已在第 1 类堵死；能走到第 4 类的只剩「目标来自运行时数据」，
 * 默认告警，要更严就设 `OPENFEEL_SHELL_GATE=strict`。
 *
 * **变量口径**：只有「同一命令内一次字面量赋值得到完整目标路径」才算第 2 类
 * （`$f='src/x.ts'; Set-Content $f`）；任何拼接/派生/跨语句取值
 * （`$d='src'; Set-Content "$d/x.ts"`、`Join-Path`、管道/文件/env）一律第 4 类 ——
 * 明确**不做**字符串求值/拼接推导，避免「看起来能算」的半成品解析。
 * ────────────────────────────────────────────────────────────────────────── */

/** 重定向里的「不是文件」目标（丢弃，不算写入）。 */
const SHELL_NULL_TARGETS = new Set(['/dev/null', 'nul', '$null', '/dev/stdout', '/dev/stderr', 'con']);

/* ── v1.6.9 / REQ-081：纯重定向 span（单一判定，五处复用） ───────────────────
 *
 * 故障链：`tokenizeShell` 只把 `|` 特判成独立 token，**不特判** `>` / `&`，于是
 * `2>&1` 被切成一个普通 token → `wrapperScriptArgv` 把它收进 argv → `parseReleaseArgv`
 * 落 `unknown-token:2>&1` → `releaseAllowlistReason` 返回 null → 回落正文分类
 * （`scripts/release.mjs` 正文含 `git commit` / `npm publish`）→ 白名单对真实书写习惯失效。
 *
 * 判据（只覆盖「零落点、零执行能力」的形态；**带非空目标的重定向一律不在此列**）：
 * ① 句柄复制 / 关闭：`2>&1` / `1>&2` / `>&2` / `2>&-`；
 * ② 单 token 空设备：`2>nul` / `>$null` / `>/dev/null` / `&>/dev/null` / `>>/dev/null`；
 * ③ 分离写法「操作符 + 空设备目标」：`> /dev/null` / `2> nul`；
 * ④ 其余（`> out.txt` / `2>err.log` / `< input.txt` / 单 `&` / `$(...)`）一律 -1。
 * ────────────────────────────────────────────────────────────────────────── */

/** 分离写法的重定向操作符 token（目标在下一个 token）。 */
const SHELL_REDIRECT_OPERATOR_TOKENS = new Set(['>', '>>', '1>', '2>', '1>>', '2>>', '&>']);

/** 句柄复制 / 关闭：零落点、零执行能力。 */
const SHELL_FD_DUP_TOKEN_RE = /^\d*>&(?:-|\d+)$/;

/** 单 token 空设备重定向（`2>NUL` / `>$null` / `&>/dev/null` …）。 */
const SHELL_NULL_REDIRECT_TOKEN_RE = /^(?:\d+|&)?>>?(?:\/dev\/(?:null|stdout|stderr)|nul|\$null|con)$/i;

/**
 * `tokens[index]` 起是否是一段「纯重定向」（零落点、零执行能力）。
 *
 * **单点判定**：`wrapperScriptArgv` / `parseReleaseArgv` / `releaseArgvHasPublish` /
 * `matchReleasePublishInvocation` / `matchWrapperScriptTarget` 五处必须消费同一份判定
 * （分叉即漏判 —— 本需求正是分叉缺口的产物）。未来加形态（如 `3>&1`）只改这里。
 *
 * @param {string[]} tokens
 * @param {number} index
 * @returns {number} 下一个要看的 index；不是纯重定向 → -1
 */
function pureRedirectSpan(tokens, index) {
  const token = tokens[index];
  if (typeof token !== 'string' || token === '') return -1;
  // ① 句柄复制 / 关闭（`2>&1` / `1>&2` / `>&2` / `2>&-`）
  if (SHELL_FD_DUP_TOKEN_RE.test(token)) return index + 1;
  // ② 单 token 空设备（`2>nul` / `>$null` / `>&/dev/null` / `>>/dev/null`）
  if (SHELL_NULL_REDIRECT_TOKEN_RE.test(token)) return index + 1;
  // ③ 操作符 + 空设备目标（`> /dev/null` / `2> nul` / `&> $null`）
  if (SHELL_REDIRECT_OPERATOR_TOKENS.has(token)) {
    const target = tokens[index + 1];
    if (typeof target === 'string' && SHELL_NULL_TARGETS.has(target.toLowerCase())) return index + 2;
  }
  // ④ 其余（带非空目标的重定向 / 输入重定向 / 单 `&`）**不**容忍
  return -1;
}

/** 包装命令：跳过它们（与其 flag/`VAR=` 赋值）之后才是真正的命令名。 */
const SHELL_WRAPPER_COMMANDS = new Set(['sudo', 'env', 'nohup', 'time', 'command', 'exec', 'builtin', 'doas']);

/** POSIX 写命令 → 目标位置（bash 分支）。 */
const POSIX_WRITE_SPECS = new Map([
  ['rm', 'all'],
  ['del', 'all'],
  ['erase', 'all'],
  ['rmdir', 'all'],
  ['rd', 'all'],
  ['mv', 'all'],
  ['move', 'all'],
  ['cp', 'dest'],
  ['copy', 'dest'],
  // op-005 / P0-1：Windows 目录复制命令（Git Bash / cmd 下都可用）。
  // `dest2` = 第二个位置参数是目标（`robocopy src dst /MIR`、`xcopy src dst /E`）。
  ['robocopy', 'dest2'],
  ['xcopy', 'dest2'],
  ['touch', 'all'],
  ['mkdir', 'all'],
  ['md', 'all'],
  ['tee', 'all'],
  ['sed', 'sed'],
  ['patch', 'patch'],
]);

/**
 * PowerShell 写 cmdlet（含常用别名）→ 目标位置（pwsh 分支）。
 * `dest`：最后一个位置参数是目标（`Copy-Item src dest`）；`first`：第一个位置参数；
 * `all`：全部位置参数（`Remove-Item a b`、`mv`/`rm` 的源也是被删改目标）。
 */
const PS_WRITE_SPECS = new Map([
  ['set-content', 'first'],
  ['sc', 'first'],
  ['add-content', 'first'],
  ['ac', 'first'],
  ['clear-content', 'first'],
  ['clc', 'first'],
  ['out-file', 'first'],
  ['tee-object', 'first'],
  ['tee', 'first'],
  ['new-item', 'first'],
  ['ni', 'first'],
  ['set-item', 'first'],
  ['si', 'first'],
  ['rename-item', 'first'],
  ['rni', 'first'],
  ['remove-item', 'all'],
  ['ri', 'all'],
  ['rm', 'all'],
  ['del', 'all'],
  ['erase', 'all'],
  ['rmdir', 'all'],
  ['rd', 'all'],
  ['copy-item', 'dest'],
  ['cpi', 'dest'],
  ['cp', 'dest'],
  ['copy', 'dest'],
  ['robocopy', 'dest2'],
  ['xcopy', 'dest2'],
  ['move-item', 'all'],
  ['mi', 'all'],
  ['mv', 'all'],
  ['move', 'all'],
  ['mkdir', 'all'],
  ['md', 'all'],
  // P2：pwsh 下也能跑的 POSIX 写命令（`touch` / `sed -i`），避免换 shell 就绕过去。
  ['touch', 'all'],
  ['sed', 'sed'],
]);

/**
 * **cmd 语义**的写命令表（v1.6.1 fix 3；只用于 `.cmd` / `.bat` 的正文分类）。
 *
 * 与 PowerShell 表的差异是**刻意**的（cmd 的 `copy`/`move` 源不是被写对象）：
 * - `copy` / `move`：只有**目标**（最后一个位置参数）算写 —— 把源算进去会误杀
 *   `copy src\a.ts dist\`（源在 `src/**` 里，但它只被读）；
 * - `del` / `erase` / `ren` / `rename` / `rd` / `rmdir` / `rm`：全部位置参数都算写；
 * - `xcopy` / `robocopy`：第二个位置参数是目标；
 * - `mkdir` / `md`：创建目录，全部算写。
 *
 * `.cmd` 正文里的 `>` / `>>` 重定向由 `scanShellRedirections` 统一收集（与分析器无关），
 * 所以 `echo x > src\generated.ts` 在 cmd 语义下同样命中第 2 类。
 */
const CMD_WRITE_SPECS = new Map([
  ['copy', 'dest'],
  ['move', 'dest'],
  ['xcopy', 'dest2'],
  ['robocopy', 'dest2'],
  ['del', 'all'],
  ['erase', 'all'],
  ['ren', 'all'],
  ['rename', 'all'],
  ['rm', 'all'],
  ['rd', 'all'],
  ['rmdir', 'all'],
  ['mkdir', 'all'],
  ['md', 'all'],
]);

/** PowerShell 里表示「目标路径」的具名参数。 */const PS_PATH_PARAMS = new Set(['path', 'filepath', 'literalpath', 'destination', 'target', 'outputfile']);
/** PowerShell 里表示「只读源路径」的具名参数（`Copy-Item -Path src -Destination dst`）。 */
const PS_SOURCE_PARAMS = new Set(['path', 'filepath', 'literalpath']);
/** PowerShell 开关参数（不消费下一个 token）。 */
const PS_SWITCH_PARAMS = new Set([
  'force', 'recurse', 'whatif', 'confirm', 'verbose', 'debug', 'passthru', 'nonewline',
  'asbytestream', 'append', 'wait', 'usetransaction', 'container', 'hidden', 'readonly',
  'system', 'update', 'raw', 'noenumerate', 'unique', 'follow', 'preserve', 'stream',
]);

/** shell 跑 openfeel 时的写动词（第 1 类）。 */
const OPENFEEL_WRITE_VERBS = new Set(['flow', 'stage', 'req', 'chore']);

/** 只读白名单（放行）—— D-126-02 逐条列出。 */
const OPENFEEL_READONLY_VERBS = new Set([
  'status', 'next', 'current', 'overview', 'phases', 'mode', 'log', 'metrics',
  'health', 'recover', 'retry', 'list', 'show', 'board', 'help', 'version',
]);

/* ── v1.6.8 / REQ-079：openfeel 写子命令判定（escape hatch 1）───────────────
 *
 * 旧口径只认 `OPENFEEL_WRITE_VERBS` 的四个动词（flow/stage/req/chore），而 `openfeel`
 * 整体在 `READONLY_PROGRAMS`（见下方 :1246 附近），于是 `archive delete`（**不可逆**删
 * 版本分片）、`config set` / `model set`、`update` / `setup` / `init` / `migrate` 全部
 * `kind:"none"` 静默放行，审计还写成 `shell-no-write`（把「确认不写」错记成事实）。
 *
 * 新口径（**按子命令判定**，fail-closed）：
 * 1. 动词 ∈ `OPENFEEL_BARE_WRITE_VERBS`（update/setup/init/migrate）→ 无论有没有子命令都判写；
 * 2. 动词 ∈ `OPENFEEL_WRITE_CAPABLE_VERBS` → 只有子命令命中该动词的只读白名单才放行，
 *    **未登记的子命令一律判写**（`archive <stage>` / `archive list`（list 是阶段名）都算写）；
 * 3. 表外动词（`instructions` / `test` 等）维持既有 `READONLY_PROGRAMS` 零成本放行 ——
 *    这是本需求的已知边界（未见写证据的动词不主动翻成写），维护规则见 `dsh/ADAPTER.md`。
 * 四条载体（裸 `openfeel` / `npx openfeel` / `node bin/openfeel.js` / `Start-Process openfeel`）
 * 共用 `isOpenFeelWriteInvocation` 这一判定单点。
 * ─────────────────────────────────────────────────────────────────────── */

/** 写类动词：既可能写、又可能有只读子命令（按子命令收窄）。 */
const OPENFEEL_WRITE_CAPABLE_VERBS = new Set([
  'archive', 'config', 'model', 'plan', 'knowledge', 'lint', 'roadmap', 'dev',
  'project', 'view', 'dashboard',
]);

/**
 * 裸命令即写：没有子命令也算写（`openfeel update` 会改项目/全局文件）。
 * 不放进 `OPENFEEL_WRITE_VERBS` 是为了保持既有四动词（flow/stage/req/chore）的分支零改动。
 * REQ-082：`dashboard` 不在本表（`dashboard --json` 只读），由 `isOpenFeelWriteInvocation` 特判。
 */
const OPENFEEL_BARE_WRITE_VERBS = new Set(['update', 'setup', 'init', 'migrate']);

/**
 * 每动词的**只读**子命令白名单（取值以 `src/commands/*.ts` 的 `.command('…')` 为准）。
 * 动词在写类表里、但子命令不在此表 → 判写。`plan` 是二级结构（`plan stage|scheme <sub>`），
 * 在 `isOpenFeelWriteInvocation` 里特判，与 `flow plan` 的既有写法同源。
 */
const OPENFEEL_READONLY_SUBCOMMANDS = new Map([
  // archive：**没有**只读子命令（`archive list` 是「归档名为 list 的阶段」，仍属写）
  ['archive', new Set()],
  ['config', new Set(['get', 'get-lang', 'list-projects', 'effective'])],
  ['model', new Set(['get', 'list'])],
  ['knowledge', new Set(['list', 'search', 'index', 'dedup'])],
  ['lint', new Set(['i18n', 'kb', 'req', 'adherence'])],
  ['roadmap', new Set(['show'])],
  ['dev', new Set(['status'])],
  ['project', new Set(['overview'])],
  ['view', new Set(['list'])],
  // dashboard：缺省就往 `.openfeel/tmp/dashboard.html` 写快照 → 整动词判写；
  // REQ-082：只有 `--json`（且无 `--out`/`--open`）在 `isOpenFeelWriteInvocation` 特判为只读
  ['dashboard', new Set()],
]);

/* ── op-005 / P0-1：默认 fail-closed 所需的正面证据表 ─────────────────────
 *
 * 规则变更：**无法判定「这条命令不写」→ 第 4 类（undecidable，默认 warn）**，
 * 不再把未识别命令当 `kind='none'` 静默放行（旧口径的审计还会记成「没有写」）。
 * 于是「确认只读」必须有正面证据 —— 命中下面这些表之一才允许 `no-write`。
 *
 * 反例（实测绕过，全部必须落到 undecidable 或写类）：
 * `[IO.File]::WriteAllText(...)`、`iwr -OutFile`、`curl.exe -o`、`certutil -urlcache`、
 * `robocopy`/`xcopy`、`npx prettier --write src`、`gofmt -w`、`node scripts/gen.js`、
 * `python -c "pathlib…write_text"`、`$c='Set-Content'; & $c …`。
 * ─────────────────────────────────────────────────────────────────────── */

/**
 * 已知**只读**程序（确认无文件副作用）。
 *
 * 收录口径：只读文件 / 只向 stdout 输出 / 只查环境。写命令一律走
 * `POSIX_WRITE_SPECS` / `PS_WRITE_SPECS` / 专门解析器，**别往这里加**。
 * 拿不准就不要加 —— 落到 undecidable 只是多一条 warning，加错就是放行。
 */
const READONLY_PROGRAMS = new Set([
  // 文件/文本读取
  'ls', 'dir', 'cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'wc', 'file', 'stat',
  'pwd', 'cd', 'pushd', 'popd', 'which', 'where', 'whereis', 'whoami', 'hostname', 'date',
  'env', 'printenv', 'uname', 'id', 'echo', 'printf', 'true', 'false', 'test', '[', ']',
  'basename', 'dirname', 'realpath', 'readlink', 'diff', 'cmp', 'md5sum', 'sha1sum',
  'sha256sum', 'sha512sum', 'xxd', 'od', 'hexdump', 'jq', 'sort', 'uniq', 'nl', 'less',
  'more', 'clear', 'sleep', 'seq', 'tree', 'du', 'df', 'ps', 'kill', 'nproc', 'arch',
  'uptime', 'exit', 'export', 'unset', 'shift', 'type', 'alias', 'cd',
  // PowerShell 只读 cmdlet / 常用别名
  'get-content', 'gc', 'type', 'get-childitem', 'gci', 'get-item', 'gi',
  'select-string', 'sls', 'get-command', 'gcm', 'get-help', 'help', 'get-member', 'gm',
  'get-process', 'gps', 'get-service', 'gsv', 'get-date', 'get-location', 'gl',
  'get-host', 'get-variable', 'gv', 'get-itemproperty', 'gp', 'test-path',
  'resolve-path', 'split-path', 'join-path', 'convert-path', 'measure-object',
  'select-object', 'where-object', 'foreach-object', 'sort-object', 'group-object',
  'format-table', 'ft', 'format-list', 'fl', 'format-wide', 'fw', 'out-string', 'out-host',
  'write-host', 'write-output', 'write', 'echo', 'start-sleep', 'compare-object',
  'convertto-json', 'convertfrom-json', 'get-filehash', 'get-acl', 'select', 'where', '%', '?',
  // openfeel：写子命令由上游 `matchOpenFeelWrite` → `isOpenFeelWriteInvocation` **按子命令**
  // 判定（v1.6.8 / REQ-079：写类动词表 + 每动词只读子命令白名单 + 裸写动词表），
  // 能走到这里的都是确认只读的子命令（`flow status` / `req list` / `config get` …）。
  // 不要为了「写子命令更严格」把 openfeel 整体移出本表：那会把所有只读命令推到第 4 类。
  'openfeel',
]);

/**
 * 已知**构建/测试**工具：只写产物目录（第 3 类），无源码副作用，不解析目标。
 *
 * 只收「写的是 dist/build/target/node_modules 这类产物」的构建器与测试器。
 * 写源码的工具（`cargo fmt`、`gofmt`、`black`、`ruff format`）**不在此列**，
 * 它们走 formatter 写解析器。
 */
const BUILD_TOOL_PROGRAMS = new Set([
  'vitest', 'jest', 'mocha', 'ava', 'tap', 'playwright', 'cypress',
  'tsc', 'vite', 'webpack', 'rollup', 'esbuild', 'next', 'nuxt', 'turbo', 'nx', 'parcel',
  'tsup', 'node-gyp', 'msbuild', 'gradle', 'gradlew', 'mvn', 'mvnw', 'make', 'cmake',
  'ninja', 'meson', 'bazel', 'bazelisk', 'pytest', 'mypy', 'cargo', 'go', 'dotnet',
]);

/** 需要再按子命令收窄的构建工具（`cargo fmt` 会改源码，不能整命令放行）。 */
const BUILD_TOOL_SUBCOMMANDS = new Map([
  ['cargo', new Set(['build', 'test', 'check', 'clippy', 'bench', 'doc', 'fetch', 'metadata', 'tree', 'locate-project', 'version'])],
  ['go', new Set(['build', 'test', 'vet', 'version', 'env', 'list', 'doc'])],
  ['dotnet', new Set(['build', 'test', 'restore', 'publish', 'pack'])],
]);

/** 会**就地改源码**的格式化/修复工具：`--write` / `--fix` / `-w` / `-i` 才是写。 */
const FORMATTER_TOOLS = new Set([
  'prettier', 'eslint', 'gofmt', 'goimports', 'rustfmt', 'biome', 'stylelint', 'black',
  'isort', 'autopep8', 'clang-format', 'golines', 'swiftformat', 'dprint', 'standard',
  'oxlint', 'oxfmt', 'yapf', 'rubocop', 'php-cs-fixer', 'prettierd', 'markdownlint',
]);

/** 下载器：只有带「输出到文件」参数才算写（`curl url` = 只读）。 */
const DOWNLOAD_TOOLS = new Set([
  'curl', 'wget', 'iwr', 'invoke-webrequest', 'invoke-restmethod', 'irm',
  'start-bitstransfer', 'aria2c',
]);

/** 会执行**外部脚本/程序**、目标静态不可判的解释器（`node x.js` / `python x.py`）。 */
const SCRIPT_INTERPRETER_TOOLS = new Set([
  'node', 'python', 'python2', 'python3', 'py', 'perl', 'ruby', 'php', 'deno', 'bun',
  'osascript', 'wscript', 'cscript',
]);

/** npx/dl x 之类「跑一个包」的前置命令。 */
const PACKAGE_RUNNERS = new Set(['npx', 'pnpx', 'bunx', 'dlx']);

/**
 * **硬拒**的间接执行形态（第 1 类）：内容不可见 / 不可可靠判定，一律拒绝。
 *
 * - `-EncodedCommand` / `-EncodedArguments`：base64 编码，看得到也读不出；
 * - `iex` / `Invoke-Expression`：拼接后执行，静态不可判；
 * - `eval`：同上；
 * - `cmd /c|/k`：同族形态（`cmd /c "echo x > src/x.ts"` 会让引号内重定向逃过扫描）；
 * - **.NET 静态写方法**（op-005 / P0-1，op-006 改**正面判定**见下）；
 * - **`New-Object` 写对象**：`New-Object System.IO.StreamWriter('src/x.ts')`；
 * - **`Add-Type` 动态编译**：编译后的代码可任意写盘（`-AssemblyName` 纯加载除外）。
 *
 * 检测在「引号内容被掩码」的文本上做，避免 `git commit -m "…bash -c…"` 被消息文本误杀。
 */
const HARD_INDIRECT_PATTERNS = Object.freeze([
  [/-EncodedCommand\b/i, '-EncodedCommand'],
  [/-EncodedArguments\b/i, '-EncodedArguments'],
  [/(?:^|\s)-(?:enc|ec)\b/i, '-EncodedCommand'],
  [/\b(?:iex|Invoke-Expression)\b/i, 'Invoke-Expression'],
  [/(?:^|[|&]\s*)eval\s/i, 'eval'],
  [/(?:^|[|&]\s*)(?:cmd(?:\.exe)?\s+(?:\/[a-z]+(?::[a-z]+)?\s+)*\/[ck]\b)/i, 'cmd /c'],
  [/\bNew-Object\s+(?:System\.)?IO\.(?:StreamWriter|FileStream|BinaryWriter|DirectoryInfo|FileInfo)\b/i, 'New-Object 写对象'],
  [/\bAdd-Type\b/i, 'Add-Type 动态编译'],
]);

/**
 * 可能写盘的 `.NET` 静态类型（op-006 / P1-2：**正向判定**）。
 *
 * 旧实现是**方法名黑名单**（只列 `WriteAllText|Copy|Move|…`），于是
 * `WriteAllTextAsync` / `AppendAllTextAsync` / `[IO.File]::Open('x','Create')`
 * 全部漏到第 4 类（默认 warn = 放行）—— 与 P0-1 同形态。
 *
 * 现在反过来：**类型可写** 且 **方法不在只读白名单** → 一律第 1 类。
 * 只列「能写文件」的类型，`[Math]::Floor` / `[IO.Path]::Combine` 这类纯函数
 * 不在此列，不会被误杀。
 */
const DOTNET_WRITE_TYPE_RE = /\[\s*(?:System\.)?(?:IO\.(?:File|FileInfo|Directory|DirectoryInfo|StreamWriter|FileStream|BinaryWriter|BinaryReader)|IO\.Compression\.[A-Za-z.]+)\s*\]\s*::\s*([A-Za-z_][A-Za-z0-9_]*)/gi;

/** 可写类型上的**只读**方法（不在表里 → 按写处理）。 */
const DOTNET_READ_METHODS = new Set([
  'readalltext', 'readalllines', 'readallbytes', 'readlines', 'openread', 'opentext',
  'exists', 'getfiles', 'getdirectories', 'getlastwritetime', 'getlastwritetimeutc',
  'getcreationtime', 'getcreationtimeutc', 'getlength', 'getattributes', 'getfullpath',
  'combine', 'getfilename', 'getdirectoryname', 'getextension', 'gettemppath',
  'getpathroot', 'ispathrooted', 'enumeratefiles', 'enumeratedirectories',
]);

/**
 * 解释器内联代码（op-002b）：**先扫 payload 里的写 API** —— 纯只读诊断
 * （`node -e "console.log(1)"`）不该被拦，这也是 agent 日常读 JSON 的常用手段。
 */
const INLINE_INTERPRETER_PATTERNS = Object.freeze([
  [/\bnode(?:\.exe)?\s+(?:-e\b|--eval\b|-p\b|--print\b)\s*/i, 'node -e'],
  [/\bpython[0-9.]*(?:\.exe)?\s+-c\s*/i, 'python -c'],
  [/\bperl(?:\.exe)?\s+-[a-zA-Z]*e\s*/i, 'perl -e'],
  [/\bruby(?:\.exe)?\s+-[a-zA-Z]*e\s*/i, 'ruby -e'],
  [/\bphp(?:\.exe)?\s+-r\s*/i, 'php -r'],
]);

/** 内联 payload 里出现这些写 API → 视为「间接执行含写操作」。 */
const INDIRECT_WRITE_PATTERNS = Object.freeze([
  /\bwriteFileSync\b/, /\bappendFileSync\b/, /\bwriteFile\b/, /\bcreateWriteStream\b/,
  /\bcopyFileSync\b/, /\brenameSync\b/, /\bunlinkSync\b/, /\brmSync\b/,
  /\bmkdirSync\b/, /\brmdirSync\b/, /\btruncateSync\b/, /\bchmodSync\b/,
  /\bopenSync\b[^)]*['"][wa]/, /\bfs\.promises\b[\s\S]{0,80}?\b(?:writeFile|appendFile|rm|mkdir|unlink|rename|copyFile)\b/,
  /\bSet-Content\b/i, /\bOut-File\b/i, /\bAdd-Content\b/i, /\bNew-Item\b/i,
  /\bRemove-Item\b/i, /\bCopy-Item\b/i, /\bMove-Item\b/i, /\bSet-Item\b/i,
  // Python / Ruby / PHP 的同义写法（同一判定口径，别让换语言就绕过去）
  /\bopen\s*\([^)]{0,120}?['"][wa]/, /\bos\.remove\b/, /\bshutil\b/, /\bFile\.write\b/,
  // op-005 / P1-5：**间接写 API**。命中即第 1 类 —— 否则
  // `node -e "child_process.execSync('openfeel chore --source x')"` 会被判只读放行。
  /\bchild_process\b/i, /\bexecSync\b/, /\bexecFileSync\b/, /\bspawnSync\b/, /\bspawn\s*\(/,
  /\bexecFile\b/, /\bpathlib\b/, /\bwrite_text\b/, /\bwrite_bytes\b/,
  /\burlretrieve\b/, /\bos\.system\b/, /\bos\.popen\b/, /\bsubprocess\b/,
  /\bDeno\.(?:writeTextFile|writeFile|create|mkdir|remove|rename|copyFile)\b/,
  /\bBun\.(?:write|file)\b/,
]);

/** 递归深度上限（防构造 `bash -c 'bash -c …'` 无限套娃）。 */
const WRAPPER_MAX_DEPTH = 4;

/**
 * v1.6.1 / REQ-067 A67：脚本文件读取上限（64KB）。
 * 超限不做部分读取 —— 半截内容分类会给出假的「只读」结论，一律 undecidable。
 */
const MAX_SCRIPT_BYTES = 64 * 1024;

/**
 * 可读内容分类的脚本载体扩展名 → 内容按哪种 shell 解析。
 *
 * v1.6.1 fix 3：`.cmd` / `.bat` 的内容是 **cmd** 语义（`copy`/`move` 只把目标算写，
 * `del`/`ren` 全部算写，`>` 重定向算写），不再拿 PowerShell 语义硬套 ——
 * 否则 `move src\x.ts dist\` 会把源也算成写目标（误杀），而 `ren` 完全识别不出。
 */
const WRAPPER_SCRIPT_EXTENSIONS = new Map([
  ['.ps1', 'pwsh'], ['.psm1', 'pwsh'], ['.cmd', 'cmd'], ['.bat', 'cmd'],
  ['.sh', 'bash'], ['.bash', 'bash'],
]);

/** PowerShell 读文件执行的旗标（`-File` 及其别名 `-f`）。 */
const PS_FILE_FLAGS = new Set(['file', 'f']);

/** PowerShell 内联执行旗标：命中即交给 `extractWrapperPayload` / 内联解释器分支。 */
const PS_INLINE_FLAGS = new Set(['command', 'c', 'commandwithargs', 'encodedcommand', 'e', 'ec']);

/** cmd 读文件执行的旗标（`/c` / `/k`）。 */
const CMD_SCRIPT_FLAGS = new Set(['c', 'k']);

/**
 * cmd 的**前置开关**（出现在 `/c` 之前，不改变「读文件执行」语义）：
 * `cmd /d /c x.cmd`、`cmd /q /d /c x.cmd`、`cmd /e:on /c x.cmd`。
 * 旧实现遇到第一个 `/` 开关就 `break`，于是 `cmd /d /c 脚本` 整条落到第 4 类
 * （warn 放行）—— 这是 v1.6.1 fix 1 要封的绕过面。
 */
const CMD_PRE_SWITCHES = new Set(['a', 'd', 'e', 'f', 'q', 's', 'u', 'v']);

/**
 * 解释器内联旗标（`node -e` / `--eval` / `-p` / `-i`）。
 *
 * v1.6.8 / REQ-079（escape hatch 2）：`--check` **不再**在此列。它不是内联代码标志
 * （只是「做语法检查、不执行」），命中它会让 `resolveWrapperScript` 直接 `continue`，
 * 正文**一个字都不读** —— 于是 `node scripts/release.mjs --check` 得到 `undecidable`
 * 而同一脚本不带 `--check` 得到 `whole-tree`，同一份正文两个结论。现在 `--check` 只影响
 * 「是否执行」，**不影响「是否读正文」**：带不带它都读正文、按同一结论处理。
 */
const INTERPRETER_INLINE_FLAGS = /^(?:-e|--eval|-p|--print|-i|--interactive|-c)$/i;

/**
 * 同一命令内「一次字面量赋值」：`$f='src/x.ts'` / `F=src/x.ts` / `export F=x`。
 * 值里出现 `$` 或反引号（插值/子表达式）即不算纯字面量。
 */
const LITERAL_VAR_ASSIGN_RE = /^\s*(?:(?:export|local|set)\s+)?(?:\$([A-Za-z_][A-Za-z0-9_]*)|([A-Za-z_][A-Za-z0-9_]*))\s*=\s*(?:'([^']*)'|"([^"]*)"|([^\s;&|]+))\s*;?\s*$/;

/**
 * 把 shell 文本切成句子（引号感知；`;`、换行、`&&`、`||` 都是边界）。
 * @param {string} command
 * @returns {string[]}
 */
function splitShellStatements(command) {
  const out = [];
  let current = '';
  let quote = null;
  for (let index = 0; index < command.length; index += 1) {
    const ch = command[index];
    if (quote !== null) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    // PowerShell 转义 `` `n `` = 换行；但**命令替换的左反引号**后紧跟命令名时（`` `node … ``）
    // 不是转义 —— 否则 `` `node scripts/release.mjs --publish` `` 会被拆成「换行 + ode …」，
    // 发布参数判定直接漏判（v1.6.9 / REQ-081-F1 反向验证 R-F1 就是这一条）。
    // 判据：`` `n `` 后面必须是**非标识符字符**或字符串结尾，才算转义。
    if (ch === '`' && command[index + 1] === 'n'
      && (index + 2 >= command.length || !/[A-Za-z0-9_]/.test(command[index + 2]))) {
      current += '\n';
      index += 1;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
    if (ch === '\n' || ch === '\r' || ch === ';') { out.push(current); current = ''; continue; }
    if ((ch === '&' && command[index + 1] === '&') || (ch === '|' && command[index + 1] === '|')) {
      out.push(current);
      current = '';
      index += 1;
      continue;
    }
    current += ch;
  }
  out.push(current);
  return out.map((statement) => statement.replace(/[`^]+\s*$/, '').trim()).filter((statement) => statement !== '');
}

/**
 * 「整条命令是一条普通语句」判定（REQ-080 T3 的静默前提）。
 *
 * 比 `splitShellStatements` 更严：后者不切**单** `|` / `&` / 重定向，会让
 * `rm -rf x | node bin/openfeel.js flow status` 这类复合命令被静默窄口顺带放行。
 * 这里把引号外的 `;` `|` `&` `>` `<` 反引号、换行、`$(` 一律视为复合/写入形态。
 *
 * @param {string} command
 * @returns {boolean}
 */
function isPlainSingleStatement(command) {
  let quote = null;
  for (let index = 0; index < command.length; index += 1) {
    const ch = command[index];
    if (quote !== null) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '$' && command[index + 1] === '(') return false;
    if (/[;|&<>`\n\r]/.test(ch)) return false;
  }
  return true;
}

/**
 * 命令替换 / 子表达式探测（REQ-080-T4/T5）：引号**内外**的 `$(`、反引号与 PowerShell `@(`。
 *
 * 为什么必须引号内外一律 fail-closed：bash 与 PowerShell 的**双引号内**同样会执行
 * `$()` / 反引号（PowerShell 反引号是转义符，但拿不准就从严）。`node bin/openfeel.js
 * flow status "$(rm -rf x)"` 的载体本身只读，但外层 `$()` 会先执行 —— 静默窄口只允许
 * 「已证只读的载体」，带命令替换就不是纯载体，一律按第 4 类 warn + 落审计。
 * PowerShell 的 `@(...)` 子表达式数组同样会**真执行**（PS 7.6.11 实测 `@(1+1)` → 2），
 * `node bin/openfeel.js flow status @(rm -rf x)` 是同一形态，因此一并 fail-closed。
 * 反例（**不**加判据，避免过度收紧）：`$[1+1]` 在 PS7 是字面量、不执行。
 *
 * @param {string} command
 * @returns {boolean}
 */
function hasCommandSubstitution(command) {
  return command.includes('`') || command.includes('$(') || command.includes('@(');
}

/**
 * 把引号内容掩码成 `_` / 空格（用于 indirect 检测，避免提交信息等文本误杀）。
 * **保持长度不变**：调用方可以按同一 offset 回到原文取参数。
 * @param {string} text
 * @returns {string}
 */
function maskQuoted(text) {
  let out = '';
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quote !== null) {
      if (ch === quote) { quote = null; out += '_'; continue; }
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; out += '_'; continue; }
    out += ch;
  }
  return out;
}

/**
 * 还原「命令位置」上的引号程序名（`"bash" -c …` / `x | "bash" -c …`）——
 * 否则加一对引号就能绕过第 1 类的间接执行检测。
 * @param {string} text
 * @returns {string}
 */
function unquoteProgramNames(text) {
  // 前缀集合含 `.` / `&`：`& "openfeel" chore …`、`. "script.ps1"` 也算命令位置
  // （op-005 / P1-1：引号程序名曾是 openfeel 写命令检测的绕过面）。
  return text.replace(/(^|[|&;(.]\s*)(["'])([^"'\n]+)\2(?=\s)/g, (_all, prefix, _quote, program) => `${prefix}${program}`);
}

/**
 * 切 token：去引号；`|` 单独成 token（用于识别管道后的命令位置）。
 * @param {string} text
 * @returns {string[]}
 */
function tokenizeShell(text) {
  const tokens = [];
  let current = '';
  let quote = null;
  let has = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quote !== null) {
      if (ch === quote) { quote = null; continue; }
      current += ch;
      has = true;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; has = true; continue; }
    if (ch === '|') {
      if (has) { tokens.push(current); current = ''; has = false; }
      tokens.push('|');
      continue;
    }
    if (ch === '`' && text[index + 1] !== undefined && !/\s/.test(text[index + 1])) { continue; }
    if (/\s/.test(ch)) {
      if (has) { tokens.push(current); current = ''; has = false; }
      continue;
    }
    current += ch;
    has = true;
  }
  if (has) tokens.push(current);
  return tokens;
}

/**
 * 扫重定向（引号感知）：`>` `>>` `2>` `&>`；`2>&1` / `>&2` 跳过；返回目标与
 * 「去掉重定向片段」的文本（供命令识别，避免把 `>` 误当参数）。
 * @param {string} statement
 * @returns {{ targets: string[], cleaned: string }}
 */
function scanShellRedirections(statement) {
  const targets = [];
  let cleaned = '';
  let quote = null;
  let index = 0;
  while (index < statement.length) {
    const ch = statement[index];
    if (quote !== null) {
      if (ch === quote) quote = null;
      cleaned += ch;
      index += 1;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cleaned += ch; index += 1; continue; }
    const digitOp = ch >= '0' && ch <= '9' && statement[index + 1] === '>';
    const ampOp = ch === '&' && statement[index + 1] === '>';
    if (ch === '>' || digitOp || ampOp) {
      let cursor = index;
      if (digitOp) cursor += 1;
      if (statement[cursor] === '&') cursor += 1;
      if (statement[cursor] !== '>') { cleaned += ch; index += 1; continue; }
      cursor += 1;
      if (statement[cursor] === '>') cursor += 1;
      while (cursor < statement.length && /\s/.test(statement[cursor])) cursor += 1;
      if (cursor >= statement.length) { index = cursor; break; }
      if (statement[cursor] === '&') { index = cursor + 1; continue; } // 2>&1 / >&2
      let target = '';
      if (statement[cursor] === '"' || statement[cursor] === "'") {
        const opener = statement[cursor];
        cursor += 1;
        while (cursor < statement.length && statement[cursor] !== opener) { target += statement[cursor]; cursor += 1; }
        cursor += 1;
      } else {
        while (cursor < statement.length && !/[\s;&|<>]/.test(statement[cursor])) { target += statement[cursor]; cursor += 1; }
      }
      if (target !== '' && !SHELL_NULL_TARGETS.has(target.toLowerCase())) targets.push(target);
      index = cursor;
      continue;
    }
    cleaned += ch;
    index += 1;
  }
  return { targets, cleaned };
}

/**
 * 命令名归一化（取 basename、去 `.exe`、小写）。
 * @param {string} token
 * @returns {string}
 */
function commandNameOf(token) {
  const base = String(token).replace(/\\/g, '/').split('/').pop() ?? '';
  const lower = base.toLowerCase();
  return lower.endsWith('.exe') ? lower.slice(0, -4) : lower;
}

/**
 * 收集「同一命令内一次字面量赋值」的变量（第 2 类用）。
 * @param {string[]} statements
 * @returns {Map<string, string>}
 */
function collectLiteralAssignments(statements) {
  const vars = new Map();
  for (const statement of statements) {
    const match = LITERAL_VAR_ASSIGN_RE.exec(statement);
    if (match === null) continue;
    const name = (match[1] ?? match[2] ?? '').toLowerCase();
    const value = match[3] ?? match[4] ?? match[5] ?? '';
    if (name === '' || value === '') continue;
    if (/[`$]/.test(value)) continue; // 插值/子表达式 → 不是纯字面量
    vars.set(name, value);
  }
  return vars;
}

/**
 * 解析一个目标 token：纯字面量 → 可直接判定（第 2 类）；
 * `$var` / `${var}` 且同命令内有字面量赋值 → 解析成字面量；
 * 其余（拼接、派生、`Join-Path`、管道/文件/env 取值）→ 第 4 类。
 * @param {string} raw
 * @param {Map<string, string>} vars
 * @returns {{ ok: boolean, value: string }}
 */
function resolveShellToken(raw, vars) {
  const text = String(raw).trim();
  if (text === '') return { ok: false, value: text };
  if (!/[$`]/.test(text)) return { ok: true, value: text };
  const exact = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))$/.exec(text);
  if (exact !== null) {
    const key = (exact[1] ?? exact[2]).toLowerCase();
    if (vars.has(key)) return { ok: true, value: vars.get(key) };
  }
  return { ok: false, value: text };
}

/**
 * `.NET` 静态写方法（op-006 / P1-2 正面判定）：可写类型 + 方法不在只读白名单 → 命中。
 * @param {string} text 掩码后的命令文本
 * @returns {string | null}
 */
function matchDotNetStaticWrite(text) {
  DOTNET_WRITE_TYPE_RE.lastIndex = 0;
  let match;
  while ((match = DOTNET_WRITE_TYPE_RE.exec(text)) !== null) {
    const method = match[1].toLowerCase();
    if (DOTNET_READ_METHODS.has(method)) continue;
    return `.NET 静态写方法 ${match[1]}`;
  }
  return null;
}

/**
 * 匹配编码/间接执行形态（第 1 类）。
 * @param {string} statement
 * @returns {string | null} 命中的形态标签
 */
function matchHardIndirect(statement) {
  // 原文掩码（无消息文本误杀）+ 程序名去引号后再掩码（防 `"bash" -c …` 绕过）
  for (const text of [maskQuoted(statement), maskQuoted(unquoteProgramNames(statement))]) {
    for (const [pattern, tag] of HARD_INDIRECT_PATTERNS) {
      if (!pattern.test(text)) continue;
      // `Add-Type -AssemblyName X` 只是加载程序集（不编译、不落盘），放行；
      // 其余 `Add-Type`（`-TypeDefinition` / `-MemberDefinition` / `-OutputAssembly`）算动态编译。
      if (tag === 'Add-Type 动态编译' && /^Add-Type\s+-AssemblyName\s+\S+\s*$/i.test(text.trim())) continue;
      return tag;
    }
    // .NET 静态写方法：**正向**判定（可写类型 + 方法不在只读白名单）。
    const dotnet = matchDotNetStaticWrite(text);
    if (dotnet !== null) return dotnet;
  }
  return null;
}

/**
 * 匹配内联解释器调用（`node -e …` / `python -c …`），返回标签与 **payload 原文**。
 *
 * 用「掩码定位置、原文取 payload」：既不被 `git commit -m "node -e …"` 误杀，
 * 又能拿到真实代码去扫写 API。
 * @param {string} statement
 * @returns {{ tag: string, payload: string } | null}
 */
function matchInlineInterpreter(statement) {
  const masked = maskQuoted(statement);
  for (const [pattern, tag] of INLINE_INTERPRETER_PATTERNS) {
    const match = pattern.exec(masked);
    if (match === null) continue;
    const payload = statement.slice(match.index + match[0].length).trim();
    return { tag, payload };
  }
  return null;
}

/**
 * payload 里是否出现写 API（op-002b）：命中 → 第 1/2 类拒绝；未命中 → 只读诊断放行。
 * @param {string} payload
 * @returns {string | null} 命中的写 API 标签
 */
function findWriteApi(payload) {
  for (const pattern of INDIRECT_WRITE_PATTERNS) {
    const match = pattern.exec(payload);
    if (match !== null) return match[0].slice(0, 40);
  }
  return null;
}

/**
 * v1.6.8 / REQ-092 D1：node 内联/前置求值旗标 token（含 joined `-e"…"` / `--eval=…` /
 * `-p1` / `--print=…`）。只用于「与 release 脚本同句」的收紧判定。
 * @param {string} token
 * @returns {boolean}
 */
function isNodeInlineEvalFlagToken(token) {
  const text = String(token).toLowerCase();
  if (text === '-e' || text === '-p' || text === '--eval' || text === '--print') return true;
  if (text.startsWith('--eval=') || text.startsWith('--print=')) return true;
  return /^-[ep]./i.test(text);
}

/**
 * 识别同句中的 node 内联/前置求值形态（含 maskQuoted 后正则失配的 joined `-e"…"`）。
 * `extraScript`：内联 payload 之后仍跟在同段的脚本样 token（用于既有 F1 第 4 类判定）。
 * @param {string} statement
 * @returns {{ hasInline: boolean, extraScript: string | null }}
 */
function detectNodeInlineForm(statement) {
  const tokens = tokenizeShell(statement);
  let hasInline = false;
  let extraScript = null;
  for (let index = 0; index < tokens.length; index += 1) {
    if (commandNameOf(tokens[index]) !== 'node') continue;
    const flag = tokens[index + 1];
    if (flag === undefined || flag === '|') continue;
    const lower = flag.toLowerCase();
    const separated = lower === '-e' || lower === '-p' || lower === '--eval' || lower === '--print';
    const joined = !separated && isNodeInlineEvalFlagToken(flag);
    if (!separated && !joined) continue;
    hasInline = true;
    let restAt = index + 2;
    if (separated) {
      if (restAt >= tokens.length || tokens[restAt] === '|') continue;
      restAt += 1; // 跳过 payload token
    }
    for (let cursor = restAt; cursor < tokens.length && tokens[cursor] !== '|'; cursor += 1) {
      const token = tokens[cursor];
      if (token.startsWith('-')) continue;
      if (/\.(?:[cm]?js|jsx|ts|tsx|py|ps1|sh)$/i.test(token) || /[\\/]/.test(token)) {
        extraScript = token;
        break;
      }
    }
    if (extraScript !== null) break;
  }
  return { hasInline, extraScript };
}

/**
 * 同句 token 中是否存在 release 脚本候选（basename 为 release.mjs / .js / .cjs）。
 * @param {string} statement
 * @returns {boolean}
 */
function statementHasReleaseScriptCandidate(statement) {
  return tokenizeShell(statement).some(
    (token) => token !== '|' && /^release\.[cm]?js$/i.test(basename(token)),
  );
}

/**
 * 取出 `-c` / `-Command` 包装器的内层命令（op-002b 第 2 条：递归解析）。
 *
 * 用 token 而不是原文 offset：tokenizer 已去引号，`"bash" -c "…"`（程序名/命令都加引号）
 * 同样能识别，且 payload 可重新拼成可解析的命令串。
 * @param {string} statement
 * @returns {{ payload: string, shell: 'bash'|'pwsh' } | null}
 */
function extractWrapperPayload(statement) {
  const tokens = tokenizeShell(statement);
  for (let index = 0; index < tokens.length; index += 1) {
    const name = commandNameOf(tokens[index]);
    const isPosix = /^(?:bash|sh|zsh|dash|fish|ksh)$/.test(name);
    const isPowerShell = /^(?:powershell|pwsh)$/.test(name);
    if (!isPosix && !isPowerShell) continue;
    for (let cursor = index + 1; cursor < tokens.length && tokens[cursor] !== '|'; cursor += 1) {
      const flag = tokens[cursor];
      const matched = isPosix ? /^-[a-zA-Z]*c$/i.test(flag) : /^-(?:c|command|commandwithargs)$/i.test(flag);
      if (!matched) continue;
      const payloadTokens = [];
      for (let rest = cursor + 1; rest < tokens.length && tokens[rest] !== '|'; rest += 1) payloadTokens.push(tokens[rest]);
      return { payload: payloadTokens.join(' ').trim(), shell: isPosix ? 'bash' : 'pwsh' };
    }
  }
  return null;
}

/**
 * 包装器 payload 的首个 token 是变量/子表达式（`bash -c "$CMD"`）→ 内层命令不可判定。
 * @param {string} payload
 * @returns {boolean}
 */
function payloadIsUnresolvable(payload) {
  const first = String(payload).trim().split(/\s+/)[0] ?? '';
  return /[$`]/.test(first);
}

/**
 * 位置参数形式的脚本载体判定（v1.6.1 fix 1）：已知脚本扩展名，或带路径分隔符。
 *
 * `pwsh build` / `pwsh foo` 这种「一个裸词」不猜是文件（可能只是开关值/参数），
 * 保持第 4 类；`pwsh ./x.ps1` / `pwsh scripts/x.ps1` 才算载体。
 * @param {string} token
 * @returns {boolean}
 */
function looksLikeScriptPath(token) {
  const text = String(token);
  if (text === '') return false;
  if (WRAPPER_SCRIPT_EXTENSIONS.has(extname(text).toLowerCase())) return true;
  return /[\\/]/.test(text);
}

/**
 * 识别「读脚本文件执行」的包装器（v1.6.1 / REQ-067 A67.1—A67.3）。
 *
 * 覆盖形态（都是**内容在文件里、命令文本只看得见路径**）：
 * - `pwsh|powershell -File|-f <脚本>`，以及 `-File:<脚本>`（同 token 冒号写法）；
 * - `pwsh|powershell <脚本>`（**位置参数**，无 `-File`；fix 1）；
 * - `cmd [/d|/q|/e:on 等前置开关] [/c|/k] <脚本>`（fix 1：前置开关不丢载体）；
 * - `bash|sh|zsh|dash|fish|ksh <脚本>`（第一个非旗标参数；`-c` 形态不在此列）；
 * - `source <脚本>` / `. <脚本>`（命令位；fix 1）；
 * - `node <脚本>`：**只解析路径不读内容**（`inspect:false`）—— 是否强制读取内容
 *   由 `resolveWrapperScript` 按路径判定（`scripts/**` 或名字含 release/publish/commit）。
 *
 * 用 token 而非原文 offset：`"pwsh" -File "x.ps1"` 同样识别。
 *
 * @param {string} statement
 * @returns {{ wrapper: string, scriptPath: string, shell: 'bash'|'pwsh'|'cmd', inspect?: boolean } | null}
 */
function matchWrapperScriptTarget(statement) {
  const tokens = tokenizeShell(statement);
  for (let index = 0; index < tokens.length; index += 1) {
    const name = commandNameOf(tokens[index]);
    const args = [];
    for (let cursor = index + 1; cursor < tokens.length && tokens[cursor] !== '|'; cursor += 1) args.push(tokens[cursor]);
    if (args.length === 0) continue;

    if (/^(?:bash|sh|zsh|dash|fish|ksh)$/.test(name)) {
      const flags = [];
      let candidate = null;
      for (const token of args) {
        if (token.startsWith('-') && token.length > 1) { flags.push(token); continue; }
        candidate = token;
        break;
      }
      // `-c` / `-lc` 是内联形态，由 extractWrapperPayload 递归处理，不在这里读文件。
      if (candidate === null || flags.some((flag) => /^-[a-zA-Z]*c$/i.test(flag))) continue;
      return { wrapper: name === 'sh' ? 'sh' : 'bash', scriptPath: candidate, shell: 'bash' };
    }

    // v1.6.1 fix 1：`source x.sh` / `. x.sh` —— 被 source 的脚本正文同样是执行面。
    // 只认**命令位**（句首 / 管道后）：否则 `rg source x.sh` 的参数会被误当载体。
    if ((name === 'source' || name === '.')
      && (index === 0 || tokens[index - 1] === '|')) {
      const candidate = args.find((token) => !token.startsWith('-'));
      if (candidate === undefined || candidate === '') continue;
      const extShell = WRAPPER_SCRIPT_EXTENSIONS.get(extname(candidate).toLowerCase());
      // 只认已知脚本扩展名：`source /etc/os-release` 这类配置文件不读（保持第 4 类）。
      if (extShell === undefined) continue;
      return { wrapper: name, scriptPath: candidate, shell: extShell };
    }

    if (/^(?:powershell|pwsh)$/.test(name)) {
      let file = null;
      let fileFlag = false;
      let inline = false;
      let positional = null;
      for (let cursor = 0; cursor < args.length; cursor += 1) {
        const token = args[cursor];
        // 位置参数形式（v1.6.1 fix 1）：`pwsh ./x.ps1` / `powershell build.ps1` /
        // `pwsh /abs/path/x.ps1`（POSIX 绝对路径也是位置参数，不能被当旗标跳过）。
        // **不 break**：`pwsh -ExecutionPolicy Bypass -File x.ps1` 中间夹着开关值，
        // 提前 break 会漏掉后面的 `-File`（比旧实现更松）。只收「像脚本」的位置参数，
        // 开关值（`Bypass` / `Text`）不会被当成载体。
        const raw = token.replace(/^[-/]+/, '');
        const colon = raw.indexOf(':');
        const flag = (colon === -1 ? raw : raw.slice(0, colon)).toLowerCase();
        const knownPsFlag = PS_INLINE_FLAGS.has(flag) || PS_FILE_FLAGS.has(flag);
        // `/ExecutionPolicy` 也含 `/`（looksLikeScriptPath 会返回 true），但它是 PowerShell 风格旗标。
        // 只把「已知脚本扩展名」或「首字符后还有 `/`」的 `/...` 认作 POSIX 绝对路径。
        const posixAbsoluteScript = token.startsWith('/')
          && !knownPsFlag
          && (WRAPPER_SCRIPT_EXTENSIONS.has(extname(token).toLowerCase()) || token.slice(1).includes('/'));
        const isFlagToken = token.startsWith('-') || (token.startsWith('/') && !posixAbsoluteScript);
        if (!isFlagToken) {
          if (positional === null && looksLikeScriptPath(token)) positional = token;
          continue;
        }
        if (PS_INLINE_FLAGS.has(flag)) { inline = true; break; }
        if (PS_FILE_FLAGS.has(flag)) {
          // 同 token 里的 `-File:x.ps1`（fix 1）与分离写法 `-File x.ps1` 都要认。
          file = colon === -1 ? (args[cursor + 1] ?? null) : raw.slice(colon + 1);
          fileFlag = true;
          break;
        }
      }
      // `-Command` / `-EncodedCommand` 是内联形态，不在这里读文件。
      if (inline) continue;
      if (!fileFlag) {
        if (positional === null) continue;
        file = positional;
      }
      if (file === null || file === '') continue;
      return { wrapper: fileFlag ? 'pwsh -File' : 'pwsh', scriptPath: file, shell: 'pwsh' };
    }

    if (/^cmd(?:\.exe)?$/.test(name)) {
      let candidate = null;
      let sawFlag = false;
      for (let cursor = 0; cursor < args.length; cursor += 1) {
        const token = args[cursor];
        if (token.startsWith('-')) continue;
        if (!token.startsWith('/')) break;
        const raw = token.slice(1);
        const colon = raw.indexOf(':');
        const flag = (colon === -1 ? raw : raw.slice(0, colon)).toLowerCase();
        if (CMD_SCRIPT_FLAGS.has(flag)) {
          // `/c:x.cmd` 这种同 token 写法也认（fix 1）。
          candidate = colon === -1 ? (args[cursor + 1] ?? null) : raw.slice(colon + 1);
          sawFlag = true;
          break;
        }
        // v1.6.1 fix 1：`/d` `/q` `/e:on` 等前置开关不改变「读文件执行」语义，
        // 继续往后找 `/c`；旧实现遇到它们就 break → `cmd /d /c 脚本` 落到第 4 类。
        if (CMD_PRE_SWITCHES.has(flag)) continue;
        break;
      }
      if (!sawFlag || candidate === null || candidate === '') continue;
      // 只把「像脚本文件」的目标当载体：否则 `cmd /c "echo 1 > src/x.ts"` 会被误当脚本，
      // 丢掉既有的「cmd /c 内容不可见 → 1 类硬拒」判定。带空白/重定向/元字符的一律不是路径。
      if (/[\s<>&|;$`'"]/.test(candidate)) continue;
      const ext = extname(candidate).toLowerCase();
      if (!WRAPPER_SCRIPT_EXTENSIONS.has(ext) && !/[\\/]/.test(candidate)) continue;
      return { wrapper: 'cmd /c', scriptPath: candidate, shell: 'pwsh' };
    }

    if (name === 'node') {
      if (args.some((token) => INTERPRETER_INLINE_FLAGS.test(token))) continue;
      let candidate = null;
      // v1.6.9 / REQ-081 T2：脚本位之前的纯重定向（`node 2>&1 scripts/release.mjs`）
      // 不是载体。不跳过会让 candidate 变成 `2>&1` → tryRealPath 失败 → 白名单恒 null
      // （且 `wrapperScriptArgv` 那边跳过 → 「取到的载体 == 已解析的载体」不成立）。
      for (let cursor = 0; cursor < args.length;) {
        const redirectEnd = pureRedirectSpan(args, cursor);
        if (redirectEnd !== -1) { cursor = redirectEnd; continue; }
        if (args[cursor].startsWith('-')) { cursor += 1; continue; }
        candidate = args[cursor];
        break;
      }
      if (candidate === null) continue;
      // 默认**不读**内容（`node test/guard.js` 正文里带 openfeel 字面量，读内容会误杀）；
      // 是否强制读取由 `resolveWrapperScript` 按路径判定（scripts/** / release|publish|commit）。
      return { wrapper: 'node', scriptPath: candidate, shell: 'bash', inspect: false };
    }
  }
  return null;
}

/**
 * UTF-16 字节序互换（BE → LE 视图）。
 * @param {Buffer} buffer
 * @returns {Buffer}
 */
function swapUtf16Bytes(buffer) {
  const copy = Buffer.from(buffer);
  for (let index = 0; index + 1 < copy.length; index += 2) {
    const high = copy[index];
    copy[index] = copy[index + 1];
    copy[index + 1] = high;
  }
  return copy;
}

/**
 * 无 BOM 的 UTF-16 粗判：UTF-16 文本在奇/偶字节位置有大量 0x00，GBK/UTF-8 没有。
 * 只在「一侧近半数为 0、另一侧几乎没有 0」时成立，避免把二进制误当文本。
 * @param {Buffer} buffer
 * @returns {{ text: string, charset: string } | null}
 */
function sniffUtf16(buffer) {
  if (buffer.length < 4 || buffer.length % 2 !== 0) return null;
  const pairs = Math.min(Math.floor(buffer.length / 2), 1024);
  let evenZero = 0;
  let oddZero = 0;
  for (let index = 0; index < pairs; index += 1) {
    if (buffer[index * 2] === 0) evenZero += 1;
    if (buffer[index * 2 + 1] === 0) oddZero += 1;
  }
  if (oddZero / pairs > 0.5 && evenZero / pairs < 0.1) {
    return { text: buffer.toString('utf16le'), charset: 'utf-16le' };
  }
  if (evenZero / pairs > 0.5 && oddZero / pairs < 0.1) {
    return { text: swapUtf16Bytes(buffer).toString('utf16le'), charset: 'utf-16be' };
  }
  return null;
}

/**
 * 脚本正文的「可执行语句视图」（v1.6.1 / R7，仅用于分类，不改写文件）。
 *
 * 脚本里的整行注释（`#` / shebang）、cmd 的 `rem` / `::` 不是命令；cmd 行首 `@`
 * （`@echo off`）也不是命令名。不清洗的话每条带注释的普通脚本都会被打成
 * 「未识别的命令 #」→ 第 4 类，A67.2 的「普通脚本 allow」就不成立了。
 *
 * @param {string} content
 * @returns {string}
 */
function normalizeScriptStatements(content) {
  const lines = [];
  for (const raw of String(content).split(/\r?\n/)) {
    const line = raw.trim().replace(/^@+/, '').trim();
    if (line === '') continue;
    if (line.startsWith('#') || line.startsWith('::')) continue;
    if (/^rem(?:\s|$)/i.test(line)) continue;
    lines.push(line);
  }
  return lines.join('\n');
}

/**
 * 解码脚本内容（v1.6.1 / REQ-067 A67.3 编码口径，零外部依赖）。
 *
 * 只接受 **UTF-8**（含 BOM，严格校验）与 **UTF-16**（BOM 或 NUL 启发式）。
 * **GBK 等双字节编码刻意不解码**：同一串字节按 GBK 解很可能得到「看起来只读」的
 * 乱码文本 → 假安全；保守判 `null`（undecidable），默认 warn + 审计。
 *
 * @param {Buffer} buffer
 * @returns {{ text: string, charset: string } | null}
 */
function decodeScriptText(buffer) {
  if (buffer.length === 0) return { text: '', charset: 'utf-8' };
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    try {
      return { text: new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(3)), charset: 'utf-8-bom' };
    } catch {
      return null;
    }
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return { text: buffer.subarray(2).toString('utf16le'), charset: 'utf-16le-bom' };
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return { text: swapUtf16Bytes(buffer.subarray(2)).toString('utf16le'), charset: 'utf-16be-bom' };
  }
  const sniffed = sniffUtf16(buffer);
  if (sniffed !== null) return sniffed;
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buffer), charset: 'utf-8' };
  } catch {
    return null;
  }
}

/**
 * `node <脚本>` 是否**必须**读内容分类（v1.6.1 fix 2）。
 *
 * 默认不读：`node test/guard.js` 这类测试脚本正文里本来就带 openfeel 命令字面量，
 * 一律读内容会误杀日常测试（A67.2「不误杀」）。
 * 但下面两类是「命令文本只看得见路径、真实动作在正文里」的高风险载体，必须读：
 * - 路径落在 `scripts/**`（发布/构建脚本的惯例目录）；
 * - 文件名含 `release` / `publish` / `commit`（`scripts` 之外的同类脚本）。
 *
 * @param {string} scriptPath 已解析的绝对路径
 * @param {string} baseDir 命令基准目录
 * @returns {boolean}
 */
function nodeScriptNeedsInspection(scriptPath, baseDir) {
  const rel = relative(baseDir, scriptPath).replace(/\\/g, '/');
  if (/(?:^|\/)scripts\//i.test(rel)) return true;
  return /release|publish|commit/i.test(basename(scriptPath));
}

/* ── v1.6.5 / REQ-072 A72.1：release 预演参数白名单 ─────────────────────── */

/**
 * 可放行的 release 参数（**闭合集合**）：两个都是零写盘 / 零 git 的预演开关。
 *
 * 为什么要有这道例外：1.6.4 收口时文档里的发布预演命令
 * `node scripts/release.mjs --dry-run` 被 highRisk 分支按「node 脚本正文不可判定 →
 * 第 1 类拒绝」拦下（`:3212-3230`），agent 无法执行预演；而 `--publish` 这类**真实
 * 发布**参数必须继续拒绝。所以这里只加一条**放行分支**，不放宽 highRisk ——
 * 任何非白名单参数（`--publish` / `--commit-archive` / `--tag` / `--push` 以及未知
 * 参数）都落回原来的 class1 路径，A67.5 的既有断言零改动（A72.6）。
 */
const RELEASE_DRY_RUN_SAFE_FLAGS = new Set(['--dry-run', '--skip-build']);

/**
 * v1.6.8 / REQ-079：`--bump` 模式的闭合集合（值感知：`--bump` / `--reason` 由
 * `parseReleaseArgv` 消费，不进本集合）。v1.6.6 / REQ-084 收紧后白名单只放行带
 * `--dry-run` 的预演；`--confirm` / `--confirm-twice` 等只作为 WHITELIST 之外的已知
 * 开关保留在解析集合里。真实 bump（无 `--dry-run` 或带 `--confirm`）被语句级归类为
 * `release-bump`：**发布窗口内**由 hook 放行仓库自身的干净调用（REQ-089），窗口外
 * 一律硬拒（`shell-release-bump`）。
 */
const RELEASE_BUMP_SAFE_FLAGS = new Set([
  '--dry-run', '--skip-build', '--confirm', '--confirm-twice', '--json',
]);

/** `--bump` 允许的三档（与 `scripts/release.mjs` 的 `BUMP_KINDS` 同源）。 */
const RELEASE_BUMP_KINDS = new Set(['patch', 'minor', 'major']);

/**
 * 真实发布 / 提交参数：出现在 argv 里即**绝不放行**（显式列出来，便于审计与 grep 复核；
 * 语义上它们同时被下面「argv 必须全部 ∈ SAFE」的闭合集合排除）。
 */
const RELEASE_PUBLISH_FLAGS = new Set(['--publish', '--commit-archive', '--tag', '--push']);

/**
 * 值感知解析 release argv（REQ-079）。任何无法证明「零写盘或只写版本字段」的 token
 * （未知开关、位置参数版本号、`--notes-only` / `--with-market` 等）都返回 `error`。
 *
 * @param {string[]} argv `node <脚本>` 之后的 token
 * @returns {{ flags: Set<string>, bump: string | null, error: string | null }}
 */
function parseReleaseArgv(argv) {
  const flags = new Set();
  let bump = null;
  for (let index = 0; index < argv.length; index += 1) {
    // v1.6.9 / REQ-081 T1：纯重定向不是参数（`--dry-run 2>&1` 与 `--dry-run` 同解析）。
    // 双重保险：`wrapperScriptArgv` 已跳过，这里再跳一次，任何新调用方都不会重开缺口。
    const redirectEnd = pureRedirectSpan(argv, index);
    if (redirectEnd !== -1) { index = redirectEnd - 1; continue; }
    const token = argv[index];
    if (RELEASE_PUBLISH_FLAGS.has(token)) return { flags, bump, error: `publish-flag:${token}` };
    if (token === '--bump' || token.startsWith('--bump=')) {
      const value = token === '--bump' ? argv[index + 1] : token.slice('--bump='.length);
      if (token === '--bump') index += 1;
      if (typeof value !== 'string' || !RELEASE_BUMP_KINDS.has(value)) return { flags, bump, error: 'bump-kind' };
      bump = value;
      continue;
    }
    if (token === '--reason' || token.startsWith('--reason=')) {
      const value = token === '--reason' ? argv[index + 1] : token.slice('--reason='.length);
      if (token === '--reason') index += 1;
      if (typeof value !== 'string' || value.trim() === '') return { flags, bump, error: 'reason-payload' };
      continue;
    }
    if (RELEASE_BUMP_SAFE_FLAGS.has(token)) {
      flags.add(token);
      continue;
    }
    return { flags, bump, error: `unknown-token:${token}` };
  }
  return { flags, bump, error: null };
}

/**
 * 从 `startDir` 向上找**最近一个含 `.openfeel/` 的目录**（项目根；到盘符根为止）。
 * @param {string} startDir
 * @returns {string | null}
 */
function findEnclosingProjectRoot(startDir) {
  let current = startDir;
  for (;;) {
    try {
      if (statSync(join(current, OPENFEEL_DIR)).isDirectory()) return current;
    } catch {
      // 没有 marker / 不可读 → 继续向上
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * 取 `node <脚本> <参数…>` 里**脚本之后**的 token（`|` 截断）。
 *
 * 必须校验「取到的载体 == 已解析的载体」：否则 `node a.mjs` 的参数会被错挂到
 * 同一句里别的 `node …` 上（白名单只能挂在真实载体上）。
 *
 * @param {string} statement
 * @param {string} scriptPath 已解析的载体绝对路径
 * @param {string} baseDir 命令基准目录
 * @returns {string[] | null}
 */
function wrapperScriptArgv(statement, scriptPath, baseDir) {
  const tokens = tokenizeShell(statement);
  const expected = tryRealPath(scriptPath);
  if (expected === null) return null;
  // v1.6.8 / REQ-089 REV-001：node 必须在**命令位**（语句/管道段首，允许段首纯重定向），
  // 之前不得有任何环境变量赋值（`NODE_OPTIONS=… node …` / `FOO=1 node …`）或包装器；
  // 脚本 token 必须是 `node` 之后（跳过纯重定向）的**第一个** token —— 脚本前出现任何
  // `-` 前缀选项（`--require=…` / `-r./…` / `-e"1"` / `--loader=…` / `--%` …）一律
  // 不再白名单（否则 `node --require=./evil.cjs scripts/release.mjs --dry-run` 会借
  // allowlist 执行外部预加载代码）。
  for (const segment of splitPipelineSegments(tokens)) {
    let commandAt = 0;
    for (;;) {
      const redirectEnd = pureRedirectSpan(segment, commandAt);
      if (redirectEnd === -1) break;
      commandAt = redirectEnd;
    }
    if (commandAt >= segment.length) continue;
    if (commandNameOf(segment[commandAt]) !== 'node') continue;
    let scriptIndex = -1;
    // v1.6.9 / REQ-081 T2：定位脚本位时只跳过纯重定向；任何 `-` 选项在脚本前 → 本段不合格。
    for (let cursor = commandAt + 1; cursor < segment.length;) {
      const redirectEnd = pureRedirectSpan(segment, cursor);
      if (redirectEnd !== -1) { cursor = redirectEnd; continue; }
      if (segment[cursor].startsWith('-')) { scriptIndex = -1; break; }
      scriptIndex = cursor;
      break;
    }
    if (scriptIndex === -1) return null;
    const found = tryRealPath(resolve(baseDir, segment[scriptIndex]));
    if (found === null) return null;
    if (normalizeForComparison(found) !== normalizeForComparison(expected)) return null;
    const argv = [];
    // v1.6.9 / REQ-081 T2：argv 收集同样跳过纯重定向（`--bump patch 2>&1`）。
    for (let cursor = scriptIndex + 1; cursor < segment.length;) {
      const redirectEnd = pureRedirectSpan(segment, cursor);
      if (redirectEnd !== -1) { cursor = redirectEnd; continue; }
      argv.push(segment[cursor]);
      cursor += 1;
    }
    return argv;
  }
  return null;
}

/** release 认识的开关（严格 argv 扫描用；值型 `--bump` / `--reason` 由调用方消费取值）。 */
const RELEASE_KNOWN_ARGV_FLAGS = new Set([
  '--dry-run', '--skip-build', '--confirm', '--confirm-twice', '--json',
  '--help', '-h', '--notes-only', '--write-notes', '--with-market', '--',
  '--publish', '--commit-archive', '--tag', '--push',
]);

/**
 * 在「release 脚本之后的 token」里严格找真实发布参数。
 *
 * **必须严格**：脚本正文（`scripts/release.mjs` 自己就有 usage 文本
 * `node scripts/release.mjs [版本号] [选项]` + 选项清单）也会被递归分类 —— 若按
 * 「整个参数区里出现过 `--publish`」匹配，help 文本就会把任意 release 调用打成发布。
 * 规则：逐 token 前进，命中未知 token（用法占位符 / 版本号 / 别的参数）即判定「这不是
 * 一条发布 argv」；`|` 结束本句。
 */
function releaseArgvHasPublish(extra) {
  for (let index = 0; index < extra.length; index += 1) {
    const token = extra[index];
    if (token === '|') return false;
    // v1.6.9 / REQ-081 T3①（安全边界，只收紧）：**必须**在「未知 token 即 return false」
    // 之前跳过纯重定向。否则 T2 让 `parseReleaseArgv` 跳过 `2>&1`、这里仍把 `2>&1` 当
    // 未知 token 提前返回 false → `node scripts/release.mjs 2>&1 --publish` 反而拿到
    // 「不是发布」的结论 = 新增一条发布绕过面。
    const redirectEnd = pureRedirectSpan(extra, index);
    if (redirectEnd !== -1) { index = redirectEnd - 1; continue; }
    if (RELEASE_PUBLISH_FLAGS.has(token)) return true;
    if (token === '--bump' || token === '--reason') {
      index += 1;
      continue;
    }
    if (token.startsWith('--bump=') || token.startsWith('--reason=')) continue;
    if (RELEASE_KNOWN_ARGV_FLAGS.has(token)) continue;
    return false;
  }
  return false;
}

/**
 * 真实发布参数命中（v1.6.8 / REQ-079 计划外增补）：**命中即无条件拒绝，与相位无关**。
 *
 * 为什么不能只靠白名单：白名单只是「不吸收」，`--publish` / `--tag` / `--push` 会落回
 * 正文分类 `whole-tree`（`scripts/release.mjs` 正文里有 `git commit` / `git push`），
 * 于是**只要有一个活跃阶段处于四相位之一**就照样放行；而 `npm run release -- --publish`
 * 又会走 `npm run <未知脚本>` 的第 4 类盲放（class4 默认 warn 放行）。发布是不可逆的
 * 外部动作（npm registry / 远端 / tag），不接受「相位合适就允许」。
 *
 * 覆盖两条载体（与 `releaseAllowlistReason` 同一份 argv 语义）：
 * - `node …/release.mjs <argv>`：脚本名形如 `release.mjs` / `release.js`，argv 里出现
 *   `RELEASE_PUBLISH_FLAGS` 任一；
 * - `npm|pnpm|yarn|bun run release -- <argv>`：同一组参数（`--` 之后原样透传给脚本）。
 *
 * v1.6.9 / REQ-081 T3②：**逐管道段**判定（不是只看 `tokens[0]`）。
 *
 * 旧实现只看命令位，`node scripts/release.mjs --dry-run | node scripts/release.mjs --publish`
 * 因 `wrapperScriptArgv` 在 `|` 截断而整条拿到 `release-dry-run-allowlisted`，`--publish`
 * 被静默吞掉 —— REQ 验收明写「`--publish` 带管道仍 deny」，这一条必须补。
 * 每段取段首命令位（先跳过段首纯重定向）跑 node / npm 双载体逻辑，任一段命中即 deny。
 *
 * @param {string} statement 单条 shell 语句
 * @returns {string | null} 命中时返回可读片段
 */
function matchReleasePublishInvocation(statement) {
  for (const segment of splitPipelineSegments(tokenizeShell(statement))) {
    let commandAt = 0;
    for (;;) {
      const redirectEnd = pureRedirectSpan(segment, commandAt);
      if (redirectEnd === -1) break;
      commandAt = redirectEnd;
    }
    // v1.6.9 / REQ-081-F1：分组符 / 命令替换 / 取反包装**不能**把发布参数盾住。
    // `(node … --publish)` / `$(node … --publish)` / `` `node … --publish` `` 的命令位
    // 与 argv 在 token 层被包装污染（`(node` / `--publish)` / `--publish` + 反引号），
    // 先归一化再去匹配；归一化只作用在**判定视角**，不改写原命令、不放宽任何真实参数。
    let commandToken = '';
    while (commandAt < segment.length) {
      commandToken = normalizeGroupedToken(segment[commandAt]);
      if (commandToken !== '') break;
      commandAt += 1;
    }
    if (commandToken === '') continue;
    const rest = segment
      .slice(commandAt + 1)
      .map((token) => normalizeGroupedToken(token))
      .filter((token) => token !== '');
    const hit = releasePublishSegmentHit(commandNameOf(commandToken), rest);
    if (hit) return truncateCommand(statement, 160) ?? 'release --publish';
  }
  return null;
}

/**
 * 分组 / 命令替换 / 取反的**前导**包装：`(node` / `{node` / `!node` / `$(node` / `@(node`。
 * 只去包装符号本身（可叠多层），不去内容。
 */
const SHELL_GROUP_LEAD_RE = /^(?:\$\(|@\(|[({!])+/;

/**
 * 分组 / 命令替换 / 语句收尾的**尾随**包装：`--publish)` / `--publish}` / `--publish;` /
 * `` --publish` ``。反引号在 `tokenizeShell` 里只在「后面还有非空白字符」时被丢弃，
 * 闭合反引号会留在 token 尾部，因此必须按 token 去尾。
 */
const SHELL_GROUP_TAIL_RE = /[)};`]+$/;

/**
 * 判定视角的 token 归一化（v1.6.9 / REQ-081-F1）。
 *
 * 只剥「包裹符号」：命令位去前导 `(` / `{` / `!` / `$(` / `@(`，argv 去尾随
 * `)` / `}` / `;` / 反引号。**不**展开变量、不解析 `$()` 内层（那是 `hasCommandSubstitution`
 * 的 fail-closed 领域）；这里只保证「同一条 release 调用换个包装写法仍命中同一判定」。
 *
 * @param {string} token
 * @returns {string}
 */
function normalizeGroupedToken(token) {
  return String(token).replace(SHELL_GROUP_LEAD_RE, '').replace(SHELL_GROUP_TAIL_RE, '');
}

/**
 * 按 `|` 切管道段（token 语义与 `tokenizeShell` 一致；`|` 本身不入段）。
 * @param {string[]} tokens
 * @returns {string[][]}
 */
function splitPipelineSegments(tokens) {
  const segments = [];
  let current = [];
  for (const token of tokens) {
    if (token === '|') {
      if (current.length > 0) segments.push(current);
      current = [];
      continue;
    }
    current.push(token);
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

/**
 * 单段发布参数判定（命令位已确定）—— node / npm 两个载体。
 * @param {string} name 段首命令名（已归一）
 * @param {string[]} rest 段内其余 token
 * @returns {boolean}
 */
function releasePublishSegmentHit(name, rest) {
  if (name === 'node') {
    let scriptAt = -1;
    for (let cursor = 0; cursor < rest.length;) {
      const redirectEnd = pureRedirectSpan(rest, cursor);
      if (redirectEnd !== -1) { cursor = redirectEnd; continue; }
      if (rest[cursor].startsWith('-')) { cursor += 1; continue; }
      scriptAt = cursor;
      break;
    }
    if (scriptAt === -1) return false;
    if (!/^release\.[cm]?js$/i.test(basename(rest[scriptAt]))) return false;
    return releaseArgvHasPublish(rest.slice(scriptAt + 1));
  }
  if (name !== 'npm' && name !== 'pnpm' && name !== 'yarn' && name !== 'bun') return false;
  // v1.6.9 / REQ-081 T3③：算 positionals 时跳过纯重定向（否则 `npm 2>&1 run release`
  // 的 `sub` 会变成 `2>&1`，判定直接返回 false）。
  const positionals = [];
  for (let cursor = 0; cursor < rest.length;) {
    const redirectEnd = pureRedirectSpan(rest, cursor);
    if (redirectEnd !== -1) { cursor = redirectEnd; continue; }
    const token = rest[cursor];
    if (!token.startsWith('-') && token !== '--') positionals.push({ token, at: cursor });
    cursor += 1;
  }
  const sub = (positionals[0]?.token ?? '').toLowerCase();
  const viaRun = sub === 'run' || sub === 'run-script' || sub === 'rum';
  const script = (viaRun ? (positionals[1]?.token ?? '') : (name === 'yarn' || name === 'bun' ? sub : '')).toLowerCase();
  if (script !== 'release') return false;
  // 只取「脚本名之后」的 token（前面是 `run` / `release` 这类位置参数，不是脚本 argv）。
  const wantedAt = positionals[(viaRun ? 2 : 1) - 1]?.at;
  const argvStart = wantedAt === undefined ? rest.length : wantedAt + 1;
  return releaseArgvHasPublish(rest.slice(argvStart));
}

/**
 * v1.6.6 / REQ-084：release argv 是否属于「真实 bump / 意图真实 bump」。
 *
 * 规则（与 plan T4 一致）：argv 出现 `--bump` / `--bump=<kind>`，且
 * **带 `--confirm` 或没带 `--dry-run`** → 命中。值感知跳过 `--reason` 的取值
 * （`--reason <text>` 的 `<text>` 不是 flag，不能被误读）。`--bump patch --dry-run`
 * （以及 `--dry-run` 在任意位置）不命中 —— 那是与相位无关、恒可的预演形态。
 *
 * 为什么不能只靠白名单：真实 bump 若不被 `releaseAllowlistReason` 吸收，会回落
 * 正文分类（脚本正文含 `git commit`）→ 在 exec_running 下可能被 whole-tree 放行，
 * 或经 `npm run release` 走 class 4 盲放。所以必须先像发布参数一样**语句级归类**为
 * `release-bump`，再由 hook 按「发布窗口 + 资格」决定放行（窗口内，写可辨审计）还是
 * 硬拒（窗口外 / 载体或形状不合格）。
 *
 * @param {string[]} extra release 脚本之后的 token
 * @returns {boolean}
 */
function releaseArgvHasRealBump(extra) {
  let hasBump = false;
  let dryRun = false;
  let confirm = false;
  for (let index = 0; index < extra.length; index += 1) {
    const token = extra[index];
    if (token === '|') break;
    const redirectEnd = pureRedirectSpan(extra, index);
    if (redirectEnd !== -1) { index = redirectEnd - 1; continue; }
    if (token === '--bump' || token.startsWith('--bump=')) {
      hasBump = true;
      // `--bump <kind>`：跳过取值（非法/缺失也仍是 bump 意图，继续扫描其余 token）
      if (token === '--bump' && index + 1 < extra.length && !extra[index + 1].startsWith('-')) index += 1;
      continue;
    }
    if (token === '--reason') {
      // `--reason <text>`：跳过取值，避免把说明文字里的 `--confirm` 当 flag
      if (index + 1 < extra.length) index += 1;
      continue;
    }
    if (token.startsWith('--reason=')) continue;
    if (token === '--dry-run') { dryRun = true; continue; }
    if (token === '--confirm') { confirm = true; continue; }
  }
  return hasBump && (confirm || !dryRun);
}

/**
 * 单段真实 bump 命中（命令位已确定）—— node / npm 两载体。
 *
 * 返回结构化命中（v1.6.8 / REQ-089）：`{ carrier, exact, scriptPath?, packageManager? }`，
 * 供 hook 层做「发布窗口 + 仓库自身资格」判定；分类器本身仍保持纯函数（不读 flow/cwd）。
 *
 * - `carrier:'node'`：`scriptPath` 为 `resolve(baseDir, 脚本 token)` 的绝对路径。扫描
 *   所有非旗标 token 中 basename 形如 `release.mjs`/`release.js`/`release.cjs` 的候选，
 *   取第一个其后 argv 属于真实 bump 的；这样 `node -r ./x.js scripts/release.mjs --bump …`
 *   之类**间接形态**也会命中（`exact:false`，hook 一律不放行），而不是漏判成第 4 类。
 *   `exact` = 该脚本 token 就是 `node` 之后（跳过纯重定向）出现的**第一个** token；
 *   脚本之前只要出现任何 `-` 前缀选项（含连写 `--require=./x`、`-r./x`、`-r=./x`、
 *   `--eval=1`、`-e"1"`、`--loader=…`、`--experimental-loader=…`、`--%` 及分离写法）
 *   或任何别的前缀 token（含 `--`），一律 `exact:false`（窗口内不放行）。
 * - `carrier:'pkg'`：`npm|pnpm|yarn|bun`。在位置参数里找 `run|run-script|rum release`
 *   相邻对（yarn/bun 另允许裸 `release`）；`exact` = release 之前**没有**任何旗标、
 *   非旗标 token 恰为 `run|run-script|rum`（yarn/bun 允许为空），且 release 之后紧跟
 *   透传分隔符 `--`（`[run] release -- <argv>` 才是可放行形状）。`npm --prefix … run release`、
 *   `pnpm -C … run release`、`npm run --silent release`、`npm run release --bump …` 等
 *   一律 `exact:false`（窗口内不放行）。
 *
 * 注意：这里只做形态分类；`package.json` / realpath / baseDir===cwd 的资格校验在
 * `releaseBumpHitEligible`（hook 层）里完成。
 *
 * @param {string} name 段首命令名（已归一）
 * @param {string[]} rest 段内其余 token（已做分组符归一）
 * @param {string} [baseDir] 命令基准目录（node 载体解析脚本绝对路径用）
 * @returns {{ carrier: 'node' | 'pkg', exact: boolean, scriptPath?: string, packageManager?: string } | null}
 */
function releaseBumpSegmentMatch(name, rest, baseDir = '.') {
  if (name === 'node') {
    // v1.6.8 / REQ-089 REV-001：白名单式 exact —— 脚本必须是 `node` 之后（跳过纯重定向）
    // 出现的**第一个** token。绝不能用「跳过 `-` 开头 token」来找脚本：那会把 joined
    // 选项（`--require=./evil.cjs` / `--import=…` / `-r./…` / `-r=…` / `--eval=1` /
    // `-e"1"` / `--loader=…` / `--experimental-loader=…` / `--%`）后面的脚本误当第一个
    // token 而判成 `exact:true`，让外部代码借道执行。
    let firstTokenAt = -1;
    const candidates = [];
    for (let cursor = 0; cursor < rest.length;) {
      const redirectEnd = pureRedirectSpan(rest, cursor);
      if (redirectEnd !== -1) { cursor = redirectEnd; continue; }
      const token = rest[cursor];
      if (firstTokenAt === -1) firstTokenAt = cursor;
      if (!token.startsWith('-') && /^release\.[cm]?js$/i.test(basename(token))) candidates.push(cursor);
      cursor += 1;
    }
    for (const scriptAt of candidates) {
      if (!releaseArgvHasRealBump(rest.slice(scriptAt + 1))) continue;
      return {
        carrier: 'node',
        exact: scriptAt === firstTokenAt,
        scriptPath: resolve(baseDir, rest[scriptAt]),
      };
    }
    return null;
  }
  if (name !== 'npm' && name !== 'pnpm' && name !== 'yarn' && name !== 'bun') return null;
  const positionals = [];
  for (let cursor = 0; cursor < rest.length;) {
    const redirectEnd = pureRedirectSpan(rest, cursor);
    if (redirectEnd !== -1) { cursor = redirectEnd; continue; }
    const token = rest[cursor];
    if (!token.startsWith('-') && token !== '--') positionals.push({ token, at: cursor });
    cursor += 1;
  }
  let scriptAt = -1;
  for (let index = 0; index < positionals.length; index += 1) {
    const sub = positionals[index].token.toLowerCase();
    const viaRun = sub === 'run' || sub === 'run-script' || sub === 'rum';
    if (viaRun && (positionals[index + 1]?.token ?? '').toLowerCase() === 'release') {
      scriptAt = positionals[index + 1].at;
      break;
    }
    if ((name === 'yarn' || name === 'bun') && sub === 'release') {
      scriptAt = positionals[index].at;
      break;
    }
  }
  if (scriptAt === -1) return null;
  if (!releaseArgvHasRealBump(rest.slice(scriptAt + 1))) return null;
  const before = [];
  for (let cursor = 0; cursor < scriptAt;) {
    const redirectEnd = pureRedirectSpan(rest, cursor);
    if (redirectEnd !== -1) { cursor = redirectEnd; continue; }
    before.push(rest[cursor]);
    cursor += 1;
  }
  const runOnly = before.length === 1 && /^(?:run|run-script|rum)$/i.test(before[0]);
  const beforeExact = (name === 'yarn' || name === 'bun')
    ? (before.length === 0 || runOnly)
    : runOnly;
  let firstArg = null;
  for (let cursor = scriptAt + 1; cursor < rest.length;) {
    const redirectEnd = pureRedirectSpan(rest, cursor);
    if (redirectEnd !== -1) { cursor = redirectEnd; continue; }
    firstArg = rest[cursor];
    break;
  }
  return { carrier: 'pkg', exact: beforeExact && firstArg === '--', packageManager: name };
}

/**
 * 单段真实 bump 布尔判定（保留旧签名，等价于 `releaseBumpSegmentMatch !== null`）。
 *
 * @param {string} name 段首命令名（已归一）
 * @param {string[]} rest 段内其余 token
 * @param {string} [baseDir]
 * @returns {boolean}
 */
function releaseBumpSegmentHit(name, rest, baseDir = '.') {
  return releaseBumpSegmentMatch(name, rest, baseDir) !== null;
}

/**
 * 真实版本 bump 命中列表（v1.6.6 / REQ-084；载荷含结构化命中 v1.6.8 / REQ-089）。
 *
 * 与 `matchReleasePublishInvocation` 同构（逐管道段 + 分组符归一化），覆盖
 * `node …/release.mjs <argv>` 与 `npm|pnpm|yarn|bun run release -- <argv>` 两载体；
 * 收集**所有**管道段的命中（hook 要求每条命中都合格才放行）。
 *
 * 命中即归类为 `release-bump`（不可被白名单/正文分类吸收），由 hook 决定：
 * 发布窗口内、仓库自身、单条干净命令 → allow（`shell-release-bump-window`）；
 * 否则 → deny（`shell-release-bump`）。`--dry-run` 预演不命中（走既有白名单）。
 *
 * @param {string} statement 单条 shell 语句
 * @param {string} [baseDir] 命令基准目录
 * @returns {Array<{ carrier: 'node' | 'pkg', exact: boolean, scriptPath?: string, packageManager?: string }>}
 */
function matchReleaseBumpInvocations(statement, baseDir = '.') {
  const hits = [];
  for (const segment of splitPipelineSegments(tokenizeShell(statement))) {
    let commandAt = 0;
    for (;;) {
      const redirectEnd = pureRedirectSpan(segment, commandAt);
      if (redirectEnd === -1) break;
      commandAt = redirectEnd;
    }
    let commandToken = '';
    while (commandAt < segment.length) {
      commandToken = normalizeGroupedToken(segment[commandAt]);
      if (commandToken !== '') break;
      commandAt += 1;
    }
    if (commandToken === '') continue;
    // v1.6.8 / REQ-089 REV-001：命令位前的字面环境变量赋值（`NODE_OPTIONS='--require=…'
    // node …`、`FOO=1 node …`）与包装器前缀（`env [选项/赋值] node …`、`sudo|command|
    // exec|nohup|time|builtin|doas node …`）都不是「node 直接作为命令」。跳过它们仍
    // 识别出 node（归类 `release-bump`，不再回落正文分类），但强制 `exact:false` →
    // 窗口内一律 deny（不写 `shell-release-bump-window`）。
    let prefixed = false;
    for (;;) {
      const isAssignment = /^[A-Za-z_][A-Za-z0-9_]*=/.test(commandToken);
      const isWrapper = SHELL_WRAPPER_COMMANDS.has(commandNameOf(commandToken));
      if (!isAssignment && !isWrapper) break;
      prefixed = true;
      let nextAt = commandAt + 1;
      let nextToken = '';
      while (nextAt < segment.length) {
        const redirectEnd = pureRedirectSpan(segment, nextAt);
        if (redirectEnd !== -1) { nextAt = redirectEnd; continue; }
        const candidate = normalizeGroupedToken(segment[nextAt]);
        if (candidate === '') { nextAt += 1; continue; }
        // 包装器自身选项 / 后续赋值（`env -i`、`sudo -E`、`FOO=1 BAR=2`）继续跳过。
        if (candidate.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(candidate)) { nextAt += 1; continue; }
        nextToken = candidate;
        break;
      }
      commandAt = nextAt;
      commandToken = nextToken;
      if (commandToken === '') break;
    }
    if (commandToken === '') continue;
    const rest = segment
      .slice(commandAt + 1)
      .map((token) => normalizeGroupedToken(token))
      .filter((token) => token !== '');
    const hit = releaseBumpSegmentMatch(commandNameOf(commandToken), rest, baseDir);
    if (hit !== null) hits.push(prefixed ? { ...hit, exact: false } : hit);
  }
  return hits;
}

/**
 * 真实版本 bump 命中（首个可读片段；v1.6.6 / REQ-084，保留以兼容调用方）。
 *
 * @param {string} statement 单条 shell 语句
 * @param {string} [baseDir] 命令基准目录
 * @returns {string | null} 命中时返回可读片段
 */
function matchReleaseBumpInvocation(statement, baseDir = '.') {
  const hits = matchReleaseBumpInvocations(statement, baseDir);
  return hits.length > 0 ? (truncateCommand(statement, 160) ?? 'release --bump') : null;
}

/* ── v1.6.9 / REQ-081 T4：管道尾只读窄口 ─────────────────────────────────────
 *
 * 为什么必须有：`classifyShellCommand` 的 allowlist 分支用 `continue`，一旦放行就**不再**
 * 走 `analyzeShellStatement` 分析整条语句 —— 于是 `node scripts/release.mjs --dry-run |
 * rm -rf src` 的 `rm` 被整条吞掉（既有缺陷，本次在放行点补窄口）。
 *
 * 消费者集合取**只读且不执行脚本块**的最小集；显式**排除**：
 * - `tee`（写文件）、`sort`（`-o` 可写文件）、`jq`（任意过滤器）；
 * - `ForEach-Object` / `Where-Object`（执行脚本块）。
 * 非白名单尾段 → `releaseAllowlistReason` 返回 null → 回落既有正文分类（**不是**新增
 * deny 通道；在 exec 相位仍可能因正文 whole-tree 放行，见 ADAPTER.md 已知边界）。
 * ────────────────────────────────────────────────────────────────────────── */
const RELEASE_PIPE_READONLY_CONSUMERS = new Set([
  'select-object', 'select-string', 'measure-object', 'out-null', 'out-string', 'out-host',
  'head', 'tail', 'cat', 'grep', 'wc', 'cut', 'more', 'less', 'uniq',
]);

/**
 * 管道尾是否全是只读消费者（含单 `&` 后台符判定）。
 *
 * 判据：① 引号外的 `|` 切成段，**每段**段首命令 ∈ `RELEASE_PIPE_READONLY_CONSUMERS`；
 * ② 出现单 `&`（后台符）即不放行 —— `splitShellStatements` 不切单 `&`，放行会让
 * `--dry-run & rm -rf x` 的 `rm` 被 allowlist 吞掉。
 *
 * @param {string[]} tokens 整条语句的 token（`tokenizeShell` 输出）
 * @returns {boolean}
 */
function releasePipeTailAllowed(tokens) {
  const segments = [];
  let current = [];
  for (let index = 0; index < tokens.length;) {
    const redirectEnd = pureRedirectSpan(tokens, index);
    if (redirectEnd !== -1) { index = redirectEnd; continue; }
    const token = tokens[index];
    if (token === '|') { segments.push(current); current = []; index += 1; continue; }
    // 单 `&` / `&cmd`：后台符不享受白名单（零容忍，零例外）。
    if (token === '&' || token.startsWith('&')) return false;
    current.push(token);
    index += 1;
  }
  segments.push(current);
  for (let index = 1; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment.length === 0) return false;
    if (!RELEASE_PIPE_READONLY_CONSUMERS.has(commandNameOf(segment[0]).toLowerCase())) return false;
  }
  return true;
}

/**
 * `node …/release.mjs` 是否属于「**仓库自身的**可放行参数」→ 可 class 4 放行。
 *
 * 判定顺序（任何一步不成立 → null，落回原 highRisk class1 拒绝）：
 * 1. 包装器是 `node`；
 * 2. 载体**真实路径**（`tryRealPath`：链接 / 大小写 / 8.3 短名在此归位）的 basename
 *    是 `release.mjs`；
 * 3. 从载体目录向上找到最近含 `.openfeel/` 的目录作为项目根，且载体相对项目根**恰为**
 *    `scripts/release.mjs` —— 这条是防后门的关键：把 `release.mjs` 复制到 `os.tmpdir()`
 *    或仓外目录后，没有含 `.openfeel/` 的祖先 / 相对路径不符，一律 null；
 * 4. argv 经 `parseReleaseArgv` **值感知**解析后落在两个闭合集合之一（REQ-079 决策 a；
 *    v1.6.6 / REQ-084 收紧）：
 *    - 纯预演：全部 ∈ `RELEASE_DRY_RUN_SAFE_FLAGS` → `release-dry-run-allowlisted`；
 *    - bump 预演：全部 ∈ `RELEASE_BUMP_SAFE_FLAGS`、`--bump` 取值合法、且**必须带
 *      `--dry-run`** → `release-bump-allowlisted`。真实 bump（`--confirm`、或既无
 *      `--dry-run` 又无 `--confirm` 的裸参数）不走白名单 —— 它已被语句级
 *      `matchReleaseBumpInvocations` 归类为 `release-bump`，再由 hook 按发布窗口
 *      放行或拒绝（REQ-089）；即使漏到这里也返回 null。
 *    `--publish` / `--commit-archive` / `--tag` / `--push` 在 `parseReleaseArgv` 里**先**被
 *    拒（error），永远拿不到这两个 reason。
 *
 * @param {string} statement 单条 shell 语句（`splitShellStatements` 之后）
 * @param {{ wrapper: string, scriptPath: string } | null} scriptInvocation
 * @param {string} baseDir 命令基准目录
 * @returns {'release-dry-run-allowlisted' | 'release-bump-allowlisted' | null}
 */
function releaseAllowlistReason(statement, scriptInvocation, baseDir) {
  if (scriptInvocation === null || scriptInvocation.wrapper !== 'node') return null;
  const real = tryRealPath(scriptInvocation.scriptPath);
  if (real === null) return null;
  if (basename(real).toLowerCase() !== 'release.mjs') return null;
  const projectRoot = findEnclosingProjectRoot(dirname(real));
  if (projectRoot === null) return null;
  const expected = join(projectRoot, 'scripts', 'release.mjs');
  if (normalizeForComparison(real) !== normalizeForComparison(expected)) return null;
  const argv = wrapperScriptArgv(statement, scriptInvocation.scriptPath, baseDir);
  if (argv === null || argv.length === 0) return null;
  // v1.6.9 / REQ-081 T4：管道尾必须是只读消费者（否则 `| rm -rf` / `| tee log` 的尾巴
  // 会被下面的 allowlist `continue` 整条吞掉）。不放行 → 回落正文分类（见 ADAPTER.md）。
  if (!releasePipeTailAllowed(tokenizeShell(statement))) return null;
  const parsed = parseReleaseArgv(argv);
  if (parsed.error !== null) return null;
  if (parsed.bump !== null) {
    if (![...parsed.flags].every((flag) => RELEASE_BUMP_SAFE_FLAGS.has(flag))) return null;
    // v1.6.6 / REQ-084 起白名单只吸收预演；真实 bump 由 hook 的发布窗口判定处理（REQ-089）。
    if (!parsed.flags.has('--dry-run')) return null;
    return 'release-bump-allowlisted';
  }
  return [...parsed.flags].every((flag) => RELEASE_DRY_RUN_SAFE_FLAGS.has(flag))
    ? 'release-dry-run-allowlisted'
    : null;
}

/* ── v1.6.8 / REQ-089：发布窗口内的克制发布 ─────────────────────────────────
 *
 * 发布窗口 = 项目工作区（`isProjectWorkspace` + `readFlow().ok`）且**存在活跃阶段**
 * `phase ∈ W`，`W = { exec_running, review_passed, test_passed, archiving }`（闭集、
 * `some` 语义，与 `allowsWholeTreeWrite` 同源）。无活跃阶段 / 仅 done / 仅 plan_* /
 * scheme_* / review_pending / test_pending 等 → 非窗口 → 真实 bump 仍 deny。
 *
 * 窗口内也只放行「仓库自身 release 脚本」的**单条干净**真实 bump：
 * - node 载体：`node` 后直接接脚本（`exact`），realpath 归一后必须等于
 *   `<realRoot>/scripts/release.mjs` 的字面路径（对字面期望比较，**不对期望再 realpath**：
 *   `scripts/release.mjs` 自身是指向仓外的链接时 realpath 是仓外目标 → 不相等 → 拒），
 *   且最近含 `.openfeel/` 的祖先目录就是当前项目根（不认祖先 `.openfeel`）。
 * - pkg 载体：`baseDir === resolvedCwd`、`package.json.scripts.release` 去空白后恰为
 *   `node scripts/release.mjs`（或 `./scripts/release.mjs`）、无 `prerelease`/`postrelease`
 *   钩子、release 之前零 flag，再做同一份「仓库自身脚本」realpath 校验。
 * - 嵌套命中（`bash -c` / `pwsh -Command` / 包装器脚本递归，`releaseBumpNested:true`）与
 *   带 `; | & < >` 换行 / 命令替换 / 分组符的复合语句一律不享受窗口放行。
 * - `--publish` / `--tag` / `--commit-archive` / `--push` 在分类器里先于 bump 判定，
 *   任何相位都是 `release-publish` 硬拒（publish 优先）。
 * `scripts/release.mjs` 自身的克制机制（基线推导、`--confirm`、`<24h` 冷却、`--reason`、
 * `--dry-run` 零写盘）零改动：guard 只决定「是否放行这通 shell 调用」，不重复判业务。
 * ────────────────────────────────────────────────────────────────────────── */
const RELEASE_BUMP_WINDOW_PHASES = new Set([
  'exec_running', 'review_passed', 'test_passed', 'archiving',
]);

/**
 * 当前是否处于发布窗口（REQ-089）。
 * @param {string} resolvedCwd
 * @returns {boolean}
 */
function releaseBumpWindowOpen(resolvedCwd) {
  if (!isProjectWorkspace(resolvedCwd)) return false;
  const flow = readFlow(resolvedCwd);
  if (!flow.ok) return false;
  return activeStages(flow.value).some((stage) => RELEASE_BUMP_WINDOW_PHASES.has(stage.phase));
}

/**
 * 「仓库自身 `scripts/release.mjs`」realpath 校验（node / pkg 两载体共用）。
 *
 * @param {string} scriptPath 待校验脚本路径（绝对）
 * @param {string} realRoot `tryRealPath(resolvedCwd)`（项目根真实路径）
 * @returns {boolean}
 */
function isRepoOwnReleaseScript(scriptPath, realRoot) {
  if (typeof scriptPath !== 'string' || scriptPath === '') return false;
  const real = tryRealPath(scriptPath);
  if (real === null) return false;
  if (basename(real).toLowerCase() !== 'release.mjs') return false;
  const expected = join(realRoot, 'scripts', 'release.mjs');
  if (normalizeForComparison(real) !== normalizeForComparison(expected)) return false;
  const enclosing = findEnclosingProjectRoot(dirname(real));
  if (enclosing === null) return false;
  return normalizeForComparison(enclosing) === normalizeForComparison(realRoot);
}

/**
 * 单条 bump 命中是否具备「发布窗口放行」资格（REQ-089）。
 *
 * @param {{ carrier: 'node' | 'pkg', exact: boolean, scriptPath?: string, packageManager?: string }} hit
 * @param {{ resolvedCwd: string, baseDir: string }} context
 * @returns {boolean}
 */
function releaseBumpHitEligible(hit, { resolvedCwd, baseDir }) {
  if (hit === null || typeof hit !== 'object' || hit.exact !== true) return false;
  const realRoot = tryRealPath(resolvedCwd);
  if (realRoot === null) return false;
  if (hit.carrier === 'node') {
    return isRepoOwnReleaseScript(hit.scriptPath, realRoot);
  }
  if (hit.carrier !== 'pkg') return false;
  if (!isProjectWorkspace(resolvedCwd)) return false;
  if (normalizeForComparison(baseDir) !== normalizeForComparison(resolvedCwd)) return false;
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(join(resolvedCwd, 'package.json'), 'utf8'));
  } catch {
    return false;
  }
  const scripts = pkg?.scripts;
  if (typeof scripts !== 'object' || scripts === null) return false;
  if (typeof scripts.release !== 'string') return false;
  // 去空白后恰为 `node scripts/release.mjs`（第二 token 允许 `./scripts/release.mjs`）。
  const tokens = scripts.release.trim().split(/\s+/);
  if (tokens.length !== 2 || tokens[0] !== 'node') return false;
  if (tokens[1] !== 'scripts/release.mjs' && tokens[1] !== './scripts/release.mjs') return false;
  // 生命周期钩子会插入额外命令（npm 会在 release 前后自动执行）→ 一律不资格。
  const nonEmpty = (value) => value !== undefined && value !== null && String(value).trim() !== '';
  if (nonEmpty(scripts.prerelease) || nonEmpty(scripts.postrelease)) return false;
  return isRepoOwnReleaseScript(join(realRoot, 'scripts', 'release.mjs'), realRoot);
}

/**
 * 引号外是否含 shell 分组符（`( ) { }`）或命令位取反（前导 `!`）。
 *
 * `isPlainSingleStatement` 已拒 `; | & < >` / 反引号 / 换行 / `$(`；这里补上
 * `(node …)` / `{ node … }` / `! node …` 这类**分组包装** —— 它们能让 token 层
 * 看起来仍是「干净单条调用」，但窗口内真实 bump 只放行未经包装的干净调用。
 *
 * @param {string} command
 * @returns {boolean}
 */
function hasUnquotedGrouping(command) {
  let quote = null;
  for (let index = 0; index < command.length; index += 1) {
    const ch = command[index];
    if (quote !== null) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(' || ch === ')' || ch === '{' || ch === '}') return true;
  }
  return command.trimStart().startsWith('!');
}

/**
 * 解析包装器背后的脚本文件并读取内容（v1.6.1 / REQ-067 A67）。
 *
 * 返回值三态（调用方据此判 1/2 类或第 4 类）：
 * - `null`：不是「读文件执行」形态（含内联 `-c` / `-e`、`cmd /c` 内联 payload）；
 * - `{ scriptPath, content, shell, charset, wrapper }`：可读取，交给内容分类；
 * - `{ scriptPath, undecidable: true, reason, wrapper }`：不存在 / 非文件 / 超限 /
 *   编码非 UTF / node 默认不读 → **不可判定**（绝不当作安全）。
 *
 * `highRisk:true`（仅 node 且命中 `nodeScriptNeedsInspection`）：内容已读取，
 * 若正文不可判定，调用方按第 1 类拒绝（发布类脚本不允许「未知 → warn 放行」）。
 *
 * @param {string} statement
 * @param {string} baseDir 已归一化的命令基准目录
 * @returns {{ wrapper: string, scriptPath: string, content?: string, charset?: string, shell?: 'bash'|'pwsh'|'cmd', highRisk?: boolean, undecidable?: boolean, reason?: string } | null}
 */
function resolveWrapperScript(statement, baseDir) {
  const candidate = matchWrapperScriptTarget(statement);
  if (candidate === null) return null;
  const scriptPath = resolve(baseDir, candidate.scriptPath);
  const base = { wrapper: candidate.wrapper, scriptPath };
  if (candidate.inspect === false && !nodeScriptNeedsInspection(scriptPath, baseDir)) {
    return { ...base, undecidable: true, reason: 'node-script-content-not-inspected' };
  }
  try {
    const stat = statSync(scriptPath);
    if (!stat.isFile()) return { ...base, undecidable: true, reason: 'script-not-a-file' };
    if (stat.size > MAX_SCRIPT_BYTES) {
      return { ...base, undecidable: true, reason: `script-too-large（>${MAX_SCRIPT_BYTES} bytes）` };
    }
    const decoded = decodeScriptText(readFileSync(scriptPath));
    if (decoded === null) return { ...base, undecidable: true, reason: 'unknown-encoding（非 UTF-8/UTF-16）' };
    const ext = extname(scriptPath).toLowerCase();
    return {
      ...base,
      content: normalizeScriptStatements(decoded.text),
      charset: decoded.charset,
      // 内容语义按**扩展名**判定（`.cmd` 用 cmd 语义），扩展名未知时才回落到启动器。
      shell: WRAPPER_SCRIPT_EXTENSIONS.get(ext) ?? candidate.shell ?? 'bash',
      ...(candidate.inspect === false ? { highRisk: true } : {}),
    };
  } catch {
    return { ...base, undecidable: true, reason: 'script-unreadable（不存在或不可读）' };
  }
}

/**
 * 参数里是否出现某个长开关（含 `--flag=value` 写法）。
 * @param {string[]} tokens
 * @param {string} flag
 * @returns {boolean}
 */
function hasLongFlag(tokens, flag) {
  return tokens.some((token) => token === flag || token.startsWith(`${flag}=`));
}

/**
 * 判断 shell 命令里的 `openfeel …` 是否是写子命令（第 1 类）。
 *
 * REQ-082 只读白名单补漏（不改写形态，只把误判成写的只读形态改回只读）：
 * - `flow archive list` / `flow archive show <version>` 只读；`flow archive <version>` 仍写；
 * - `lint fill` 不带 `--fix-plan` 只读；带 `--fix-plan` 仍写；
 * - `dashboard --json`（无 `--out` / `--open`）只读；裸 `dashboard`、带 `--out` / `--open`
 *   或与 `--json` 同给仍写；
 * - `flow health --fix` 写（会把 status.md 状态字段对账回写，与
 *   `feel_verify action=health fix=true` 一致）；`flow health --fix --dry-run` 只读；
 *   不带 `--fix` 的 `flow health` 本来就只读。
 *
 * @param {string[]} args `openfeel` 之后的 token
 * @returns {boolean}
 */
function isOpenFeelWriteInvocation(args) {
  const value = args.filter((token) => token !== '' && token !== '|');
  if (value.length === 0) return false;
  const verbIndex = value.findIndex((token) => !token.startsWith('-'));
  if (verbIndex === -1) return false;
  const verb = value[verbIndex].toLowerCase();
  // REQ-079：裸命令即写（`openfeel update` / `setup` / `init` / `migrate`）——
  // 它们没有子命令也照样改文件，必须先于「子命令为空 → 只读」的早退判写。
  if (OPENFEEL_BARE_WRITE_VERBS.has(verb)) return true;
  if (!OPENFEEL_WRITE_VERBS.has(verb) && !OPENFEEL_WRITE_CAPABLE_VERBS.has(verb)) return false;
  // REQ-082：`dashboard` 只有 `--json`（且无 `--out` / `--open`）只读；裸 `dashboard`、
  // 带 `--out` / `--open` 或 `--json` 与它们同给仍判写（CLI 里同给也会报错，保守按写）。
  if (verb === 'dashboard') {
    const json = hasLongFlag(value, '--json');
    const writes = hasLongFlag(value, '--out') || hasLongFlag(value, '--open');
    return !(json && !writes);
  }
  const rest = value.slice(verbIndex + 1);
  // chore：`--status` / `--end` 放行（只读 / 收口）；带说明或 `--ttl-min` 视为开启 → 拒。
  if (verb === 'chore') {
    if (value.some((token) => ['--status', '--end', '--help', '-h'].includes(token))) return false;
    const hasArgument = rest.some((token) => !token.startsWith('-'));
    const hasTtl = value.some((token) => token === '--ttl-min' || token.startsWith('--ttl-min='));
    return hasArgument || hasTtl;
  }
  const nonFlags = [];
  for (let index = 0; index < value.length; index += 1) {
    if (!value[index].startsWith('-')) nonFlags.push(value[index].toLowerCase());
  }
  const sub = nonFlags[1];
  if (sub === undefined) return false;
  // REQ-082：`lint fill` 仅在带 `--fix-plan` 时写（为缺需求级计划的需求生成骨架）；
  // 其余形态（含 `--json`）是 advisory 只读清单。
  if (verb === 'lint' && sub === 'fill') {
    return hasLongFlag(value, '--fix-plan');
  }
  // REQ-082：`flow archive list` / `flow archive show <version>` 只读；
  // `flow archive <version>`（创建归档）等其余形态仍写（fail-closed）。
  if (verb === 'flow' && sub === 'archive') {
    const action = nonFlags[2];
    return !(action === 'list' || action === 'show');
  }
  // REQ-082：`flow health --fix` 会回写 status.md 状态字段 → 写（与
  // `feel_verify action=health fix=true` 同一归类）；`--fix --dry-run` 零写盘 → 只读；
  // 不带 `--fix` 的 `flow health` 仍只读。放在通用只读动词集之前，避免 `health`
  // 命中 `OPENFEEL_READONLY_VERBS` 后被整条放行（旧口径的漏判来源）。
  if (verb === 'flow' && sub === 'health') {
    if (!hasLongFlag(value, '--fix')) return false;
    return !hasLongFlag(value, '--dry-run');
  }
  // REQ-079：写类动词**先**按自己的只读子命令白名单判定，不能先过通用只读动词集 ——
  // 否则 `openfeel archive list` 命中的 `list` 会被当成只读子命令放行（它其实是阶段名，
  // 对应「归档那个阶段」，是写）。未登记的子命令一律判写（fail-closed）。
  if (OPENFEEL_WRITE_CAPABLE_VERBS.has(verb)) {
    // `plan stage list` / `plan scheme list`：二级结构，只读只看 `nonFlags[2]`（与 flow 同源）。
    if (verb === 'plan') {
      return !((sub === 'stage' || sub === 'scheme') && nonFlags[2] === 'list');
    }
    const readonlySubs = OPENFEEL_READONLY_SUBCOMMANDS.get(verb);
    return !(readonlySubs !== undefined && readonlySubs.has(sub));
  }
  if (OPENFEEL_READONLY_VERBS.has(sub)) return false;
  // 只读特例：`checkpoint list` / `plan stage list` / `plan scheme list` / `review list`
  if (verb === 'flow' && sub === 'checkpoint') return nonFlags[2] !== 'list';
  if (verb === 'flow' && sub === 'plan') {
    return !((nonFlags[2] === 'stage' || nonFlags[2] === 'scheme') && nonFlags[3] === 'list');
  }
  if (verb === 'flow' && sub === 'review') return nonFlags[2] !== 'list';
  return true;
}

/**
 * 找到 shell 命令里的 openfeel 写调用（第 1 类），返回可读片段或 null。
 *
 * op-005 / P1-1 加固 —— 旧实现只在「引号未掩码的原文」上找 `openfeel`，于是：
 * - `& "openfeel" chore --source x`、`'openfeel' chore …`（引号程序名）→ ALLOW；
 * - `node bin/openfeel.js chore --source x`、`node ./dist/cli.js …` → ALLOW；
 * - `Start-Process openfeel …` → ALLOW。
 * 三条都能让 agent 给自己开 `--source` 写窗口。
 *
 * 现在：先 `unquoteProgramNames` 把命令位置上的引号程序名还原，再掩码参数文本
 * （避免 `git commit -m "openfeel chore"` 被消息误杀）；并额外识别
 * `node <cli/index/bin 路径>`、`Start-Process openfeel`、以及
 * **任何同时含 `chore` 与 `--source` 的命令**（chore 是纯人类通道）。
 *
 * @param {string} statement
 * @returns {string | null}
 */
function findOpenFeelWriteSnippet(statement) {
  const unquoted = unquoteProgramNames(statement);
  const masked = maskQuoted(unquoted);
  const snippet = truncateCommand(statement, 160) ?? 'openfeel';

  // ① 兜底（chore 纯人类通道）：`chore` + `--source` 不论怎么写都拒。
  const flat = tokenizeShell(masked).map((token) => commandNameOf(token));
  if (flat.includes('chore') && tokenizeShell(masked).some((token) => token.startsWith('--source'))) return snippet;

  // ② 程序位置上的 openfeel（含 `& "openfeel"` 已由 unquoteProgramNames 还原）
  const pattern = /\bopenfeel(?:\.cmd|\.exe)?\b/gi;
  let match;
  while ((match = pattern.exec(masked)) !== null) {
    const start = match.index + match[0].length;
    const pipeAt = masked.indexOf('|', start);
    const argsText = unquoted.slice(start, pipeAt === -1 ? undefined : pipeAt);
    if (isOpenFeelWriteInvocation(tokenizeShell(argsText))) return snippet;
  }

  // ③ `node <cli 路径>` / `Start-Process openfeel`（这里用**去引号**文本取参数：
  //    `-ArgumentList 'chore --source x'` 的实参在引号里，掩码后取不到）。
  const tokens = tokenizeShell(unquoted);
  for (let index = 0; index < tokens.length; index += 1) {
    const name = commandNameOf(tokens[index]);
    if (name === 'node' && index + 1 < tokens.length) {
      const script = tokens[index + 1];
      if (/openfeel|(?:^|[\\/])(?:cli|index)\.(?:js|mjs|cjs|ts)$|[\\/]bin[\\/]/i.test(script)
        && isOpenFeelWriteInvocation(tokens.slice(index + 2))) {
        return snippet;
      }
    }
    if (name === 'start-process') {
      let cursor = index + 1;
      while (cursor < tokens.length && tokens[cursor].startsWith('-')) cursor += 1;
      const program = commandNameOf(tokens[cursor] ?? '');
      // `-ArgumentList 'chore --source x'` 的实参是一个带空格的 token → 再拆开
      const startArgs = tokens.slice(cursor + 1).flatMap((token) => token.split(/\s+/).filter(Boolean));
      if (/openfeel/.test(program) && isOpenFeelWriteInvocation(startArgs)) return snippet;
    }
  }

  // ④ REQ-082-F1：`npx -p/--package openfeel <program> …` 的包名不是程序位；
  // 程序位不是 openfeel 时不能拿包名当程序位判只读，但剩余命令夹带通用写 flag
  // （`--fix` / `--write` 等）仍按 openfeel-write 硬拒（避免被只读特例吞掉兜底）。
  for (let index = 0; index < tokens.length; index += 1) {
    if (commandNameOf(tokens[index]) !== 'npx') continue;
    const args = [];
    for (let cursor = index + 1; cursor < tokens.length && tokens[cursor] !== '|'; cursor += 1) args.push(tokens[cursor]);
    const programIndex = npxProgramIndex(args);
    if (programIndex === -1) continue;
    if (/^openfeel(?:\.cmd|\.exe)?$/i.test(args[programIndex])) continue;
    const packages = npxPackageValues(args);
    if (!packages.some((pkg) => /^openfeel(?:\.cmd|\.exe)?$/i.test(pkg))) continue;
    const rest = args.slice(programIndex + 1);
    if (rest.some((token) => GENERIC_WRITE_FLAGS.has(token.toLowerCase()))) return snippet;
  }
  return null;
}

/**
 * openfeel 调用参数的**三态**判定（REQ-080 T3）。
 *
 * `isOpenFeelWriteInvocation` 只有「写 / 非写」两态，「非写」里混着「已证只读」与
 * 「陌生动词」。静默窄口只能在**已证只读**上开，所以这里把后两态拆开：
 * - `write`：写子命令（上游 deny）；
 * - `readonly`：动词/子命令命中只读白名单，或根本没有子命令（`--version` / 裸调用 = 帮助）；
 * - `unknown`：动词不在任何表里 —— **不得静默**（视同写路径，保留审计）。
 *
 * @param {string[]} args `openfeel` 之后的 token（含 `|` 分隔）
 * @returns {'write' | 'readonly' | 'unknown'}
 */
function inspectOpenFeelArgs(args) {
  const value = args.filter((token) => token !== '' && token !== '|');
  const verbIndex = value.findIndex((token) => !token.startsWith('-'));
  // 没有子命令（`openfeel --version` / 裸调用）→ 只打印版本/帮助，没有写通道。
  if (verbIndex === -1) return 'readonly';
  if (isOpenFeelWriteInvocation(args)) return 'write';
  const verb = value[verbIndex].toLowerCase();
  const known = OPENFEEL_WRITE_VERBS.has(verb)
    || OPENFEEL_WRITE_CAPABLE_VERBS.has(verb)
    || OPENFEEL_READONLY_VERBS.has(verb);
  return known ? 'readonly' : 'unknown';
}

/**
 * npx 的「程序位」下标：跳过前置 flag，并**消费** `-p` / `--package <pkg>` 的取值。
 *
 * `npx -p openfeel health --fix` 的 `openfeel` 是 `-p` 的包名，不是程序位；
 * 不消费它会把 `-p` 的值误当成 openfeel 载体（REQ-082-F1 回归）。支持
 * `--package=<pkg>` / `-p<pkg>` 粘连写法；找不到程序位返回 -1。
 *
 * @param {string[]} args `npx` 之后的 token（含 `|` 分隔）
 * @returns {number}
 */
function npxProgramIndex(args) {
  let index = 0;
  while (index < args.length) {
    const token = args[index];
    if (token === '--') return index + 1 < args.length ? index + 1 : -1;
    if (!token.startsWith('-')) return index;
    if (token === '-p' || token === '--package') {
      index += 2;
      continue;
    }
    if (token.startsWith('--package=') || (token.startsWith('-p') && token.length > 2)) {
      index += 1;
      continue;
    }
    index += 1;
  }
  return -1;
}

/**
 * 取出 npx 命令行里 `-p` / `--package` 声明的包名（支持 `--package=x` / `-px`）。
 * @param {string[]} args `npx` 之后的 token
 * @returns {string[]}
 */
function npxPackageValues(args) {
  const out = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '-p' || token === '--package') {
      if (typeof args[index + 1] === 'string') out.push(args[index + 1]);
      index += 1;
    } else if (token.startsWith('--package=')) {
      out.push(token.slice('--package='.length));
    } else if (token.startsWith('-p') && token.length > 2) {
      out.push(token.slice(2));
    }
  }
  return out;
}

/**
 * 取出三种 openfeel 载体的「openfeel 之后的参数」；非载体返回 null。
 * npx 载体按 npx 语义消费 `-p` / `--package <pkg>`，包名不是程序位（REQ-082-F1）。
 * @param {string} name 已小写、去 `.exe` 的命令名
 * @param {string[]} args 该命令名之后的 token（到 `|` 为止）
 * @returns {string[] | null}
 */
function openFeelCarrierArgs(name, args) {
  const lower = name.toLowerCase();
  if (/^openfeel(?:\.cmd|\.exe)?$/.test(lower)) return args;
  if (lower === 'npx') {
    const programIndex = npxProgramIndex(args);
    if (programIndex === -1) return null;
    if (!/^openfeel(?:\.cmd|\.exe)?$/.test(args[programIndex].toLowerCase())) return null;
    return args.slice(programIndex + 1);
  }
  if (lower === 'node') {
    const script = args[0];
    if (typeof script === 'string' && /bin[\\/]openfeel\.js$/i.test(script)) return args.slice(1);
  }
  return null;
}

/* ── v1.6.9 / REQ-095：未初始化工作区的 `openfeel init` bootstrap 通道 ─────────
 *
 * 只回答「这条 shell 命令是不是白名单内的单条干净 openfeel init？」。三态：
 * - `eligible`：裸 `openfeel`（含大小写 / `.cmd` / `.exe`，不含路径）或
 *   `npx [-y|--yes] openfeel` + `init` + 白名单参数；
 * - `ineligible`：能识别为 openfeel init 尝试，但形态不干净或参数越界；
 * - `not-init`：不是 init 尝试（其它写子命令 / 其它载体）。
 * **只基于 token 判定**（不读 classification.detail、不对整串做正则）；helper 不导出，
 * 分类器 `classifyShellCommand` 与 `isOpenFeelWriteInvocation` 不变。是否真正放行
 * 还要由 shell 分支复核「工作区未初始化 + baseDir===会话工作区根」。
 * ─────────────────────────────────────────────────────────────────────── */

/** 裸 openfeel 程序名（仅大小写 / `.cmd` / `.exe` 变体；不含路径分隔符）。 */
const OPENFEEL_INIT_PROGRAM_RE = /^openfeel(?:\.cmd|\.exe)?$/i;
/** 裸 npx 程序名（同样仅裸名）。 */
const NPX_INIT_PROGRAM_RE = /^npx(?:\.cmd|\.exe)?$/i;

/**
 * `openfeel init` 之后的参数白名单（REQ-095）：只认 token 全等，顺序不限、可重复。
 * 允许 `--workspace-only`、`--non-interactive`、`--lang <zh-CN|en>`、`--lang=zh-CN`、
 * `--lang=en`；位置参数 / `--demo` / 未知选项 / `--` / `flag=value` 一律拒绝。
 *
 * @param {string[]} args `init` 之后的 token
 * @returns {boolean}
 */
function openFeelInitArgsEligible(args) {
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--workspace-only' || token === '--non-interactive') continue;
    if (token === '--lang') {
      const value = args[index + 1];
      if (value !== 'zh-CN' && value !== 'en') return false;
      index += 1;
      continue;
    }
    if (token === '--lang=zh-CN' || token === '--lang=en') continue;
    return false;
  }
  return true;
}

/**
 * 去掉 token 边缘的分组/取反/语句结束符（仅用于「是不是 init 尝试」的识别，不用于放行）。
 * @param {string} token
 * @returns {string}
 */
function trimInitAttemptToken(token) {
  return String(token ?? '').replace(/^[({!]+/, '').replace(/[)};]+$/, '');
}

/**
 * 语句层识别「这是一次 openfeel init 尝试」（供 ineligible 归类与拒绝文案用）。
 * 只看 token，不读 classification.detail；识别不到返回 null。
 *
 * @param {string[]} tokens 第一条语句的 token
 * @returns {'openfeel' | 'npx' | null}
 */
function detectOpenFeelInitAttempt(tokens) {
  let start = 0;
  let first = trimInitAttemptToken(tokens[0]);
  if (first === '' && tokens.length > 1) {
    start = 1;
    first = trimInitAttemptToken(tokens[1]);
  }
  if (OPENFEEL_INIT_PROGRAM_RE.test(first)) {
    return trimInitAttemptToken(tokens[start + 1]).toLowerCase() === 'init' ? 'openfeel' : null;
  }
  if (!NPX_INIT_PROGRAM_RE.test(first)) return null;
  const rest = tokens.slice(start + 1);
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    // `npx -c/--call "<openfeel init …>"`：内联 payload 按 token 再看一次（仅识别尝试，
    // 不参与 eligible 判定）。
    if (token === '-c' || token === '--call') {
      const payload = rest[index + 1];
      if (typeof payload === 'string') {
        const payloadTokens = tokenizeShell(payload);
        if (OPENFEEL_INIT_PROGRAM_RE.test(trimInitAttemptToken(payloadTokens[0]))
          && trimInitAttemptToken(payloadTokens[1]).toLowerCase() === 'init') return 'npx';
      }
      continue;
    }
    if (OPENFEEL_INIT_PROGRAM_RE.test(token) && trimInitAttemptToken(rest[index + 1]).toLowerCase() === 'init') return 'npx';
    if (/^openfeel(?:\.cmd|\.exe)?@/i.test(token) && trimInitAttemptToken(rest[index + 1]).toLowerCase() === 'init') return 'npx';
  }
  return null;
}

/**
 * 判定一条 shell 命令是否为 bootstrap 白名单内的 `openfeel init`（v1.6.9 / REQ-095）。
 *
 * 干净形态闸复用 release-bump 同一组原语（`isPlainSingleStatement` +
 * `hasCommandSubstitution` + `hasUnquotedGrouping`）：复合语句 / 管道 / 重定向 /
 * 命令替换 / 反引号 / 进程替换 / 分组 / 内嵌换行都判 `ineligible`（不满足白名单）。
 *
 * @param {string} command
 * @returns {{ state: 'eligible' | 'ineligible' | 'not-init', carrier?: 'openfeel' | 'npx' }}
 */
function inspectOpenFeelInitCommand(command) {
  if (typeof command !== 'string') return { state: 'not-init' };
  const trimmed = command.trim();
  if (trimmed === '') return { state: 'not-init' };
  const firstStatement = splitShellStatements(trimmed)[0] ?? '';
  const attemptCarrier = detectOpenFeelInitAttempt(tokenizeShell(unquoteProgramNames(firstStatement)));
  const cleanForm = isPlainSingleStatement(trimmed)
    && !hasCommandSubstitution(trimmed)
    && !hasUnquotedGrouping(trimmed);
  if (!cleanForm) {
    return attemptCarrier === null
      ? { state: 'not-init' }
      : { state: 'ineligible', carrier: attemptCarrier };
  }
  const tokens = tokenizeShell(unquoteProgramNames(trimmed));
  const first = tokens[0] ?? '';
  if (OPENFEEL_INIT_PROGRAM_RE.test(first)) {
    if ((tokens[1] ?? '').toLowerCase() !== 'init') return { state: 'not-init' };
    return openFeelInitArgsEligible(tokens.slice(2))
      ? { state: 'eligible', carrier: 'openfeel' }
      : { state: 'ineligible', carrier: 'openfeel' };
  }
  if (NPX_INIT_PROGRAM_RE.test(first)) {
    let index = 1;
    while (index < tokens.length && (tokens[index] === '-y' || tokens[index] === '--yes')) index += 1;
    if (OPENFEEL_INIT_PROGRAM_RE.test(tokens[index] ?? '')
      && (tokens[index + 1] ?? '').toLowerCase() === 'init') {
      return openFeelInitArgsEligible(tokens.slice(index + 2))
        ? { state: 'eligible', carrier: 'npx' }
        : { state: 'ineligible', carrier: 'npx' };
    }
    return attemptCarrier === null
      ? { state: 'not-init' }
      : { state: 'ineligible', carrier: attemptCarrier };
  }
  return attemptCarrier === null
    ? { state: 'not-init' }
    : { state: 'ineligible', carrier: attemptCarrier };
}

/**
 * openfeel-write 拒绝文案的追加后缀（REQ-095）：按 helper 三态 + 工作区是否已初始化分支。
 * `not-init` 返回空串（保持既有通用文案一字不改）。
 *
 * @param {{ state: string }} inspection
 * @param {boolean} initialized
 * @returns {{ zh: string, en: string }}
 */
function openFeelInitDenialSuffix(inspection, initialized) {
  if (inspection.state !== 'eligible' && inspection.state !== 'ineligible') return { zh: '', en: '' };
  if (initialized) {
    return {
      zh: '当前工作区已初始化，无需再次运行 `openfeel init`；请继续使用 feel_* 工具推进（已初始化工作区里的 `openfeel init` 仍按写命令拒绝）。',
      en: ' This workspace is already initialized, so there is no need to run `openfeel init` again; continue with the feel_* tools (`openfeel init` in an initialized workspace is still refused as a write command).',
    };
  }
  return {
    zh: '工作区未初始化时，仅放行单条、直接、干净的 `openfeel init`（仅可带 `--workspace-only` / `--non-interactive` / `--lang zh-CN|en`；推荐 `openfeel init --workspace-only --non-interactive`）；不要用复合语句/管道/重定向/命令替换/包装器，不要带 `--demo`、位置路径、未知选项或 `workdir` 指向工作区外。',
    en: ' In an uninitialized workspace only a single, direct, clean `openfeel init` is allowed (only with `--workspace-only` / `--non-interactive` / `--lang zh-CN|en`; recommended: `openfeel init --workspace-only --non-interactive`). Do not use compound statements/pipes/redirections/command substitution/wrappers, and do not pass `--demo`, a positional path, unknown options, or a `workdir` outside the workspace.',
  };
}

/**
 * 已登记且零写盘的只读「夹带写 flag」组合：`flow health --fix --dry-run`
 * （唯一豁免，其它通用写 flag/形态仍 fail-closed —— 见 analyzeShellStatement T3）。
 * @param {string[]} args openfeel 之后的 token
 * @returns {boolean}
 */
function isOpenFeelHealthDryRunArgs(args) {
  const value = args.filter((token) => token !== '' && token !== '|');
  const nonFlags = value.filter((token) => !token.startsWith('-')).map((token) => token.toLowerCase());
  if (nonFlags[0] !== 'flow' || nonFlags[1] !== 'health') return false;
  if (!hasLongFlag(value, '--fix') || !hasLongFlag(value, '--dry-run')) return false;
  return !value.some((token) => {
    const lower = token.toLowerCase();
    return lower !== '--fix' && lower !== '--dry-run' && GENERIC_WRITE_FLAGS.has(lower);
  });
}

/**
 * 识别「openfeel 只读载体」语句（REQ-080 T3 的单一判定点）。
 *
 * 支持三种载体（与 `matchOpenFeelWrite` 的写检测同一批命令位置口径）：
 * - `openfeel <只读子命令>`（裸程序名，含 `& "openfeel" …`）；
 * - `npx openfeel <只读子命令>`；
 * - `node <...>/bin/openfeel.js <只读子命令>`（node 不读正文 → 分类 undecidable）。
 *
 * 只认**命令位置**上的程序名：`Start-Process openfeel …` / `git commit -m "openfeel"` 不在内
 * （前者由写检测 ③ 覆盖写类，后者是参数文本）。`unknown` 动词一律不算只读。
 *
 * @param {string} statement
 * @returns {boolean}
 */
function hasReadonlyOpenFeelCarrier(statement) {
  const tokens = tokenizeShell(unquoteProgramNames(statement));
  /** 命令位置：段首 / `|` 之后 / `&` / `npx` 之后 / 环境赋值前缀之后。 */
  const isProgramPosition = (index) => {
    if (index === 0) return true;
    const prev = tokens[index - 1];
    return prev === '|'
      || prev === '&'
      || (typeof prev === 'string' && /^[A-Za-z_][A-Za-z0-9_]*=/.test(prev))
      || (typeof prev === 'string' && prev.toLowerCase() === 'npx');
  };
  /** 取 `start` 之后到下一个 `|` 之前的 token。 */
  const argsAfter = (start) => {
    const out = [];
    for (let cursor = start; cursor < tokens.length && tokens[cursor] !== '|'; cursor += 1) out.push(tokens[cursor]);
    return out;
  };
  for (let index = 0; index < tokens.length; index += 1) {
    const name = commandNameOf(tokens[index]).toLowerCase();
    if (!isProgramPosition(index)) continue;
    if (/^openfeel(?:\.cmd|\.exe)?$/.test(name)) {
      if (inspectOpenFeelArgs(argsAfter(index + 1)) === 'readonly') return true;
      continue;
    }
    if (name === 'npx') {
      const args = argsAfter(index + 1);
      const programIndex = npxProgramIndex(args);
      if (programIndex !== -1
        && /^openfeel(?:\.cmd|\.exe)?$/.test(args[programIndex].toLowerCase())
        && inspectOpenFeelArgs(args.slice(programIndex + 1)) === 'readonly') return true;
      continue;
    }
    if (name === 'node') {
      const script = tokens[index + 1];
      if (typeof script === 'string'
        && /bin[\\/]openfeel\.js$/i.test(script)
        && inspectOpenFeelArgs(argsAfter(index + 2)) === 'readonly') return true;
    }
  }
  return false;
}

/**
 * REQ-082 T3：按**单条命令**判断是否是「已证只读的 openfeel 载体」。
 *
 * 与 `hasReadonlyOpenFeelCarrier` 共用 `inspectOpenFeelArgs`（`readonly` 才放行），
 * 供 `analyzeShellStatement` 在通用写解析器（尤其 `parseFormatterWrite` 的通用
 * `--fix` 规则）之前跳过 —— 否则 `openfeel flow health --fix --dry-run` 的 `--fix`
 * 会被抽成 `flow` / `health` 假目标。写形态不在这里放行：已由上游
 * `matchOpenFeelWrite` 硬拒（`openfeel-write`）。
 *
 * @param {string} name 已小写、去 `.exe` 的命令名
 * @param {string[]} args 该命令名之后的 token（到 `|` 为止）
 * @returns {boolean}
 */
function isReadonlyOpenFeelCommand(name, args) {
  const carrierArgs = openFeelCarrierArgs(name, args);
  return carrierArgs !== null && inspectOpenFeelArgs(carrierArgs) === 'readonly';
}

/**
 * 识别语句里的 openfeel 调用：`null` = 不是 openfeel 载体；`write:true` = 写子命令；
 * `write:false` = **已证只读**载体（REQ-080 T3 唯一允许静默的对象）。
 *
 * @param {string} statement
 * @returns {{ snippet: string, write: boolean } | null}
 */
function inspectOpenFeelInvocation(statement) {
  const writeSnippet = findOpenFeelWriteSnippet(statement);
  if (writeSnippet !== null) return { snippet: writeSnippet, write: true };
  if (!hasReadonlyOpenFeelCarrier(statement)) return null;
  return { snippet: truncateCommand(statement, 160) ?? 'openfeel', write: false };
}

/**
 * 找到 shell 命令里的 openfeel 写调用（第 1 类），返回可读片段或 null。
 *
 * 写判定单点仍是 `findOpenFeelWriteSnippet`；本函数是它的 `write===true` 投影
 * （REQ-080 T3：静默窄口也复用同一份载体扫描，不另立第二套识别）。
 *
 * @param {string} statement
 * @returns {string | null}
 */
function matchOpenFeelWrite(statement) {
  const invocation = inspectOpenFeelInvocation(statement);
  return invocation !== null && invocation.write === true ? invocation.snippet : null;
}

/**
 * 读取 patch 文件里的目标（`patch -i x.diff` / `git apply x.diff` / `patch < x.diff`）。
 * @param {string | undefined} file
 * @param {string} baseDir 已归一化命令基准目录
 * @returns {{ targets: string[], undecidable?: boolean, detail?: string }}
 */
function readPatchTargets(file, baseDir) {
  if (typeof file !== 'string' || file === '') {
    return { targets: [], undecidable: true, detail: '无法确定 patch 文件' };
  }
  try {
    const parsed = parsePatchTargets(readFileSync(resolve(baseDir, file), 'utf8'));
    if (!parsed.ok) return { targets: [], undecidable: true, detail: parsed.reason };
    return { targets: parsed.paths };
  } catch {
    return { targets: [], undecidable: true, detail: `无法读取 patch 文件 ${file}` };
  }
}

/**
 * 解析 PowerShell 写 cmdlet 的目标（pwsh 分支）。
 * @param {string} command 已小写的命令名
 * @param {string[]} tokens
 * @param {number} start
 * @returns {{ targets: string[], undecidable?: boolean, detail?: string } | null}
 */
function parsePowerShellWrite(command, tokens, start) {
  const spec = PS_WRITE_SPECS.get(command);
  if (spec === undefined) return null;
  // P2：`sed -i` 在 pwsh 分支也要按 -i 判定（不是「只有源」的 dest 语义）。
  if (spec === 'sed') {
    const sedArgs = [];
    for (let index = start + 1; index < tokens.length && tokens[index] !== '|'; index += 1) sedArgs.push(tokens[index]);
    return parseSedTargets(sedArgs);
  }
  const namedTargets = [];
  const positionals = [];
  let index = start + 1;
  while (index < tokens.length && tokens[index] !== '|') {
    const token = tokens[index];
    if (token.startsWith('-') && token.length > 1) {
      const colon = token.indexOf(':');
      const name = (colon === -1 ? token.slice(1) : token.slice(1, colon)).toLowerCase();
      let value = colon === -1 ? undefined : token.slice(colon + 1);
      if (PS_PATH_PARAMS.has(name)) {
        if (value === undefined) {
          value = tokens[index + 1];
          index += 1;
        }
        const isSource = spec === 'dest' && PS_SOURCE_PARAMS.has(name);
        if (!isSource && value !== undefined && value !== '|' && value !== '') namedTargets.push(value);
      } else if (!PS_SWITCH_PARAMS.has(name) && value === undefined) {
        // 未知参数：保守地当作「带一个值」，避免把参数值误当目标路径
        index += 1;
      }
      index += 1;
      continue;
    }
    positionals.push(token);
    index += 1;
  }
  // v1.6.8 / REQ-092 D3：仅对 `out-file` 过滤空设备目标（`NUL` / `$null` / `/dev/null` /
  // `con` …）。`$null` 在 `resolveShellToken` 之前剔除，避免误落 undecidable；大小写不敏感。
  // 只剔除空设备项 —— 同句的真实目标（`Out-File NUL out.txt` / `Out-File out.txt`）照旧保留。
  const isNullDevice = (value) => typeof value === 'string'
    && SHELL_NULL_TARGETS.has(value.trim().toLowerCase());
  const effectiveNamed = command === 'out-file'
    ? namedTargets.filter((value) => !isNullDevice(value))
    : namedTargets;
  const effectivePositionals = command === 'out-file'
    ? positionals.filter((value) => !isNullDevice(value))
    : positionals;
  const targets = [...effectiveNamed];
  if (spec === 'first') {
    if (effectivePositionals.length > 0) targets.push(effectivePositionals[0]);
  } else if (spec === 'all') {
    targets.push(...effectivePositionals);
  } else if (spec === 'dest2') {
    // `robocopy src dst [files...]` / `xcopy src dst /E`：第二个位置参数才是目标。
    if (effectivePositionals.length >= 2) targets.push(effectivePositionals[1]);
    else return { targets, undecidable: true, detail: `${command} 缺少目标（只有源）` };
  } else if (effectivePositionals.length >= 2) {
    targets.push(effectivePositionals[effectivePositionals.length - 1]);
  } else if (effectivePositionals.length === 1) {
    return { targets, undecidable: true, detail: `${command} 缺少目标（只有源）` };
  }
  return { targets };
}

/**
 * 解析 **cmd 语义**写命令的目标（v1.6.1 fix 3；只用于 `.cmd` / `.bat` 正文）。
 *
 * `copy a b` / `move a b`：只有目标（最后一个位置参数）算写 —— 源是读；
 * `del` / `ren` / `rmdir` 等：全部位置参数都算写。
 * `/y`、`/q`、`-y`、`/f` 之类的开关不消费下一个 token（cmd 开关不带值），
 * 所以这里只按「非开关位置参数」取目标。
 *
 * @param {string} command 已小写的命令名
 * @param {string[]} tokens
 * @param {number} start
 * @returns {{ targets: string[], undecidable?: boolean, detail?: string } | null}
 */
function parseCmdWrite(command, tokens, start) {
  const spec = CMD_WRITE_SPECS.get(command);
  if (spec === undefined) return null;
  const positionals = [];
  for (let index = start + 1; index < tokens.length && tokens[index] !== '|'; index += 1) {
    const token = tokens[index];
    if (token.startsWith('/') || token.startsWith('-')) continue;
    if (token === '') continue;
    positionals.push(token);
  }
  if (spec === 'dest') {
    if (positionals.length >= 2) return { targets: [positionals[positionals.length - 1]] };
    if (positionals.length === 1) return { targets: [], undecidable: true, detail: `${command} 缺少目标（只有源）` };
    return { targets: [] };
  }
  if (spec === 'dest2') {
    if (positionals.length >= 2) return { targets: [positionals[1]] };
    return { targets: [], undecidable: true, detail: `${command} 缺少目标（只有源）` };
  }
  return { targets: positionals };
}

/**
 * 解析 POSIX 写命令的目标（bash 分支）。
 * @param {string} command 已小写的命令名
 * @param {string[]} tokens
 * @param {number} start
 * @param {string} baseDir
 * @returns {{ targets: string[], undecidable?: boolean, detail?: string } | null}
 */
function parsePosixWrite(command, tokens, start, baseDir) {
  const spec = POSIX_WRITE_SPECS.get(command);
  if (spec === undefined) return null;
  const args = [];
  for (let index = start + 1; index < tokens.length && tokens[index] !== '|'; index += 1) args.push(tokens[index]);

  if (spec === 'sed') return parseSedTargets(args);
  if (spec === 'patch') {
    let patchFile;
    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index];
      if (arg === '<' || arg === '-i' || arg === '--input') { patchFile = args[index + 1]; break; }
      if (arg.startsWith('-i') && arg.length > 2) { patchFile = arg.slice(2); break; }
      if (!arg.startsWith('-')) { patchFile = arg; break; }
    }
    return readPatchTargets(patchFile, baseDir);
  }

  const positionals = [];
  let endOfFlags = false;
  for (const arg of args) {
    if (!endOfFlags && arg === '--') { endOfFlags = true; continue; }
    if (!endOfFlags && arg.startsWith('-') && arg !== '-') continue;
    positionals.push(arg);
  }
  if (spec === 'dest') {
    if (positionals.length >= 2) return { targets: [positionals[positionals.length - 1]] };
    if (positionals.length === 1) return { targets: [], undecidable: true, detail: `${command} 缺少目标` };
    return { targets: [] };
  }
  if (spec === 'dest2') {
    if (positionals.length >= 2) return { targets: [positionals[1]] };
    return { targets: [], undecidable: true, detail: `${command} 缺少目标（只有源）` };
  }
  return { targets: positionals };
}

/**
 * `sed -i` 的目标（只在 `-i`/`--in-place` 时才算写入）。
 * @param {string[]} args
 * @returns {{ targets: string[], undecidable?: boolean, detail?: string }}
 */
function parseSedTargets(args) {
  const inPlace = args.some((arg) => arg === '--in-place' || /^-[a-zA-Z]*i/.test(arg));
  if (!inPlace) return { targets: [] };
  const rest = [];
  let scriptSeen = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '-e' || arg === '--expression' || arg === '-f' || arg === '--file') {
      index += 1;
      scriptSeen = true;
      continue;
    }
    if (arg.startsWith('-')) continue;
    if (!scriptSeen) { scriptSeen = true; continue; }
    rest.push(arg);
  }
  if (rest.length === 0) return { targets: [], undecidable: true, detail: 'sed -i 的目标无法确定' };
  return { targets: rest };
}

/* ── op-005 / P0-1：未识别命令不再静默放行 ────────────────────────────────
 *
 * 下面的解析器承担「写明」与「确认只读」两条正面证据；两条都不成立时由
 * `analyzeShellStatement` 记入第 4 类（undecidable），**绝不**再返回 no-write。
 * ─────────────────────────────────────────────────────────────────────── */

/** 带「输出到文件」语义的下载器参数（值可能是下一个 token 或 `:`/`=` 后粘连）。 */
const DOWNLOAD_OUTPUT_FLAGS = new Set(['-o', '-outfile', '--output', '--output-document', '--out']);
/** 下载器的「文件名来自 URL」参数 → 目标不可判定（大写 `-O` / `--remote-name`）。 */

/** certutil 的落盘动作（`-urlcache` 下载、`-decode`/`-encode` 转换）。 */
const CERTUTIL_WRITE_FLAGS = new Set(['-urlcache', '-decode', '-decodehex', '-encode']);

/** 通用的「写」长参数（任何程序带上都代表就地改写）。 */
const GENERIC_WRITE_FLAGS = new Set(['--write', '--fix', '--write-changes', '--in-place']);

/** 取值型 flag：其后的 token 是参数值而不是目标路径。 */
const VALUE_FLAGS = new Set([
  '--config', '-c', '--ignore-path', '--ignore-pattern', '--parser', '--plugin', '--ext',
  '--rules', '--rule', '--max-warnings', '--stdin-filename', '--cache-location',
  '--print-width', '--tab-width', '--log-level', '--cache', '--format', '--output',
]);

/** `npm run <script>` 里视为「构建/测试」的脚本名。 */
const BUILD_SCRIPTS = new Set([
  'build', 'test', 'lint', 'typecheck', 'type-check', 'check', 'compile', 'bundle',
  'package', 'coverage', 'format:check', 'test:unit', 'test:integration', 'ci',
]);

/** .NET 静态**只读**调用（op-006 起由 `DOTNET_READ_METHODS` 正面白名单承担）。 */

/**
 * 收集位置参数（跳过 flag 与 `--`），可选跳过取值型 flag 的值。
 * @param {string[]} args
 * @param {Set<string>} [valueFlags]
 * @returns {string[]}
 */
function positionalArgs(args, valueFlags = new Set()) {
  const out = [];
  let endOfFlags = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!endOfFlags && arg === '--') { endOfFlags = true; continue; }
    if (!endOfFlags && arg.startsWith('-') && arg !== '-') {
      if (valueFlags.has(arg.toLowerCase())) index += 1;
      continue;
    }
    out.push(arg);
  }
  return out;
}

/**
 * 格式化/修复工具的写目标（op-005 / P0-1：`prettier --write src`、`eslint --fix`、`gofmt -w`）。
 *
 * 只有在**确实要求就地改写**时才返回非 null：`--write` / `--fix` / `--write-changes`
 * 对任何程序生效；`-w` / `-i` / `--in-place` 只对已知 formatter 生效
 * （否则 `grep -i` / `-w` 会被误判成写）。
 *
 * @param {string} name 程序名（已小写、去 .exe）
 * @param {string[]} args
 * @returns {{ targets: string[], undecidable?: boolean, detail?: string } | null}
 */
function parseFormatterWrite(name, args) {
  const lower = args.map((arg) => arg.toLowerCase());
  const genericWrite = lower.some((arg) => GENERIC_WRITE_FLAGS.has(arg));
  const formatter = FORMATTER_TOOLS.has(name);
  const shortWrite = formatter && lower.some((arg) => arg === '-w' || arg === '-i'
    || (/^-[a-z]*[wi]$/.test(arg) && arg.length <= 4));
  if (!genericWrite && !shortWrite) return null;
  const targets = positionalArgs(args, VALUE_FLAGS);
  if (targets.length === 0) {
    return { targets: [], undecidable: true, detail: `${name} 的就地改写目标未给出（可能作用于整树）` };
  }
  return { targets };
}

/**
 * 下载器的落盘目标（`curl -o x` / `iwr -OutFile x` / `wget -O x`）。
 *
 * 没有输出参数 → null（下载到 stdout，只读）。注意 `-O` 在**两个工具里含义相反**：
 * curl 的 `-O` 是「文件名来自 URL」（目标不可判定），wget 的 `-O` 是「输出到文件」
 * （下一个 token 是目标）。
 *
 * @param {string} name 程序名（已小写、去 .exe）
 * @param {string[]} args
 * @returns {{ targets: string[], undecidable?: boolean, detail?: string } | null}
 */
function parseDownloadWrite(name, args) {
  const wgetLike = name === 'wget';
  for (let index = 0; index < args.length; index += 1) {
    const raw = args[index];
    const lower = raw.toLowerCase();
    const colon = lower.indexOf(':');
    const head = colon === -1 ? lower : lower.slice(0, colon);
    // wget 的 -O <file>：输出到文件
    if (wgetLike && raw === '-O') {
      const value = args[index + 1];
      if (typeof value !== 'string' || value === '') return { targets: [], undecidable: true, detail: 'wget -O 缺少输出路径' };
      return { targets: [value] };
    }
    // curl / iwr 的「文件名来自 URL」形态 → 第 4 类
    if (!wgetLike && (raw === '-O' || lower === '--remote-name' || lower === '--remote-name-all' || /^-[a-z]*O$/.test(raw))) {
      return { targets: [], undecidable: true, detail: `${raw} 的文件名来自 URL` };
    }
    if (DOWNLOAD_OUTPUT_FLAGS.has(head)) {
      const attachedValue = colon === -1 ? (lower !== head ? raw.slice(head.length) : '') : raw.slice(colon + 1);
      const value = attachedValue !== '' ? attachedValue : args[index + 1];
      if (typeof value !== 'string' || value === '' || value.startsWith('-')) {
        return { targets: [], undecidable: true, detail: `${raw} 缺少输出路径` };
      }
      return { targets: [value] };
    }
    // 短参数粘连：`-sSLo out.txt` / `-oout.txt`
    const combined = /^-([a-zA-Z]*)o$/.exec(raw);
    if (combined !== null && raw.length > 2) {
      const value = args[index + 1];
      if (typeof value !== 'string' || value === '') return { targets: [], undecidable: true, detail: `${raw} 缺少输出路径` };
      return { targets: [value] };
    }
    const attachedShort = /^-([a-zA-Z]*)o(.+)$/.exec(raw);
    if (attachedShort !== null) return { targets: [attachedShort[2]] };
  }
  return null;
}

/**
 * certutil 的落盘目标（`certutil -urlcache -split -f <url> <out>`）。
 * @param {string[]} args
 * @returns {{ targets: string[], undecidable?: boolean, detail?: string } | null}
 */
function parseCertutilWrite(args) {
  const lower = args.map((arg) => arg.toLowerCase());
  if (!lower.some((arg) => CERTUTIL_WRITE_FLAGS.has(arg))) return null;
  const positionals = positionalArgs(args);
  if (positionals.length === 0) {
    return { targets: [], undecidable: true, detail: 'certutil 的落盘目标不可判定' };
  }
  return { targets: [positionals[positionals.length - 1]] };
}

/**
 * 包管理器 / 包运行器（`npx` / `npm` / `pnpm` / `yarn`）分类。
 *
 * 放行口径（op-005 / P0-1）：**只**放行「已知构建/测试工具」与已知构建脚本；
 * `npx <任意>` 一律第 4 类（可执行任意包，静态不可判）。
 *
 * @param {string} name 已小写程序名
 * @param {string[]} args
 * @returns {{ kind: 'readonly'|'build'|'unknown', detail?: string }}
 */
function classifyPackageRunner(name, args) {
  const tokens = args.filter((token) => token !== '');
  let index = 0;
  while (index < tokens.length && tokens[index].startsWith('-')) {
    if (tokens[index] === '-p' || tokens[index] === '--package') index += 2;
    else index += 1;
  }
  const sub = (tokens[index] ?? '').toLowerCase();
  const rest = tokens.slice(index + 1);
  if (PACKAGE_RUNNERS.has(name)) {
    if (sub === '') return { kind: 'unknown', detail: `${name} 未指定要运行的程序` };
    if (BUILD_TOOL_PROGRAMS.has(sub) || FORMATTER_TOOLS.has(sub) || READONLY_PROGRAMS.has(sub)) return { kind: 'build' };
    return { kind: 'unknown', detail: `${name} ${sub} 会执行任意包，目标不可判定` };
  }
  if (sub === '' || sub === '--version' || sub === '-v' || sub === '-h' || sub === '--help') return { kind: 'readonly' };
  if (['install', 'i', 'ci', 'add', 'update', 'up', 'prune', 'dedupe'].includes(sub)) return { kind: 'build' };
  if (sub === 'test' || sub === 't') return { kind: 'build' };
  if (sub === 'run' || sub === 'run-script' || sub === 'rum') {
    const script = (rest.find((token) => !token.startsWith('-')) ?? '').toLowerCase();
    if (BUILD_SCRIPTS.has(script)) return { kind: 'build' };
    return { kind: 'unknown', detail: `${name} run ${script || '?'} 的脚本内容静态不可判` };
  }
  if (sub === 'exec' || sub === 'x' || sub === 'dlx') {
    const tool = (rest.find((token) => !token.startsWith('-')) ?? '').toLowerCase();
    if (tool !== '' && (BUILD_TOOL_PROGRAMS.has(tool) || FORMATTER_TOOLS.has(tool))) return { kind: 'build' };
    return { kind: 'unknown', detail: `${name} ${sub} ${tool || '?'} 会执行任意程序` };
  }
  return { kind: 'unknown', detail: `${name} ${sub} 无法确证` };
}

/**
 * 脚本解释器（`node x.js` / `python x.py` / `bun x`）分类。
 *
 * `-e` / `-c` 的内联形态已由 `matchInlineInterpreter` 处理；到这里只可能是
 * 「跑一个脚本文件」——脚本内容不可见 → 默认第 4 类（**不**一刀切放行）。
 *
 * @param {string} name
 * @param {string[]} args
 * @returns {{ kind: 'readonly'|'unknown', detail?: string }}
 */
function classifyScriptInterpreter(name, args) {
  const tokens = args.filter((token) => token !== '');
  const positionals = tokens.filter((token) => !token.startsWith('-'));
  if (positionals.length > 0) {
    return { kind: 'unknown', detail: `${name} 执行的脚本 ${positionals[0]} 内容不可见` };
  }
  const versionOnly = tokens.every((token) => ['--version', '-v', '-V', '--help', '-h'].includes(token));
  if (tokens.length > 0 && versionOnly) return { kind: 'readonly' };
  return { kind: 'unknown', detail: `${name} 参数无法判定` };
}

/**
 * 构建/测试工具的子命令收窄（`cargo fmt` 会改源码，不能整命令放行）。
 * @param {string} name
 * @param {string[]} args
 * @returns {{ kind: 'build'|'unknown', detail?: string }}
 */
function classifyBuildTool(name, args) {
  if (name === 'tsc') {
    // `tsc file.ts` 会就地生成 `file.js`；只有 `-b`/`-p`/`--noEmit` 才是纯产物。
    const safe = args.some((arg) => ['-b', '--build', '-p', '--project', '--noEmit', '--version', '-v', '--help', '-h'].includes(arg));
    const positional = args.some((arg) => !arg.startsWith('-'));
    if (!positional || safe) return { kind: 'build' };
    return { kind: 'unknown', detail: 'tsc <文件> 会就地生成 .js' };
  }
  const subs = BUILD_TOOL_SUBCOMMANDS.get(name);
  if (subs === undefined) return { kind: 'build' };
  const first = args.find((arg) => !arg.startsWith('-'));
  if (first === undefined) return { kind: 'build' };
  if (subs.has(first.toLowerCase())) return { kind: 'build' };
  return { kind: 'unknown', detail: `${name} ${first} 不确认只写产物` };
}

/** git 里表示「整个工作树」的路径参数（`.` / `:/` / `*` 等）。 */
const WHOLE_TREE_GIT_TARGETS = new Set(['.', './', './*', ':/', ':(top)', '*', '**', '.\\']);

/**
 * 确认只读（不写工作区）的 git 子命令（v1.5.12 / stage-127 op-004 / P1-3）。
 *
 * 旧实现把所有未命中写分支的子命令都当 `readonly` —— `git -c 'alias.zz=commit -a -m pwn' zz`
 * 因此得到 `kind:'none'`，任意相位放行（真展开成 commit 提交了源码）。未知子命令现在
 * 落第 4 类（`undecidable`，默认告警 + strict 拒），只保留下面这张正面白名单。
 * 注意：`bisect` / `submodule` / `worktree` / `lfs` / `add` / `push` / `init` / `clone`
 * 都会改工作区或仓库状态，**不在**白名单里。
 */
const GIT_READONLY_SUBCOMMANDS = new Set([
  // 查询类
  'status', 'log', 'diff', 'show', 'branch', 'fetch', 'remote', 'rev-parse', 'rev-list',
  'ls-files', 'ls-tree', 'ls-remote', 'cat-file', 'hash-object', 'grep', 'blame', 'describe',
  'shortlog', 'tag', 'show-ref', 'for-each-ref', 'merge-base', 'name-rev', 'reflog',
  'symbolic-ref', 'whatchanged', 'count-objects', 'fsck', 'help', 'version', 'var',
  'diff-tree', 'diff-index', 'diff-files', 'check-ignore', 'check-attr', 'cherry', 'notes',
  'verify-commit', 'verify-tag', 'range-diff',
  // 只动 index / refs / 对象库，**不覆盖工作区**（沿用旧行为，避免严格档误杀日常流程）
  'add', 'update-index', 'read-tree', 'write-tree', 'commit-tree', 'update-ref', 'pack-refs',
  'gc', 'prune', 'maintenance', 'repack', 'rerere', 'replace', 'push',
]);

/**
 * `-c` / `--config-env` / `git config` 的**安全键白名单**（v1.5.12 / stage-127 op-006）。
 *
 * 旧实现是黑名单（只拦 alias.* / core.hooksPath / core.fsmonitor），于是
 * `git -c diff.external="sh run-me.sh" diff` / `core.pager` / `core.editor` /
 * `gpg.program` / `include.path` 这类「外部执行面」全漏。黑名单永远补不完 ——
 * 改成白名单：只放行确定不会执行外部程序、也不改写仓库归属的键，**其余（含未来新增）
 * 一律第 1 类硬拒**。
 *
 * 精确键：`user.name` / `user.email` / `core.quotepath` / `core.autocrlf` / `core.safecrlf`
 * 前缀键：`color.*` / `i18n.*`
 */
const SAFE_GIT_CONFIG_KEYS = new Set([
  'user.name', 'user.email', 'core.quotepath', 'core.autocrlf', 'core.safecrlf',
]);
const SAFE_GIT_CONFIG_PREFIXES = ['color.', 'i18n.'];

/**
 * 允许出现在命令位置的 `GIT_*` 环境变量（v1.5.12 / stage-127 op-006）。
 *
 * 只允许「身份/时间戳」类：写进提交对象的作者/提交者信息，不触发外部程序、不改仓库。
 * `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE`（仓库归属）、`GIT_EXTERNAL_DIFF`、
 * `GIT_CONFIG_GLOBAL`、`GIT_PAGER`、`GIT_SSH_COMMAND`、`GIT_ASKPASS` … **一律不放行**。
 */
const SAFE_GIT_ENV_VARS = new Set([
  'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_AUTHOR_DATE',
  'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_COMMITTER_DATE',
]);

/**
 * 该 git 配置键是否在安全白名单内（大小写不敏感）。
 * @param {string} key
 * @returns {boolean}
 */
function isSafeGitConfigKey(key) {
  const k = String(key).trim().toLowerCase();
  if (k === '') return false;
  if (SAFE_GIT_CONFIG_KEYS.has(k)) return true;
  return SAFE_GIT_CONFIG_PREFIXES.some((prefix) => k.startsWith(prefix));
}

/**
 * `-c` / `--config-env` / `git config <key>` 的键安全判定（v1.5.12 / stage-127 op-006）。
 *
 * 白名单之外一律返回拒绝理由：未列入安全白名单的配置键**可触发外部程序执行**
 * （`diff.external` / `core.pager` / `core.editor` / `gpg.program` / `include.path`
 * / `alias.*` …），静态无法判定。
 * @param {string} value `-c` 的值（`key=value` / `key`），或 `git config` 的第一个位置参数
 * @returns {string | null}
 */
function gitUnsafeConfigDetail(value) {
  if (typeof value !== 'string') return 'git 配置缺少键名';
  const key = value.replace(/^=/, '').split('=')[0].trim();
  if (key === '') return 'git 配置缺少键名';
  if (isSafeGitConfigKey(key)) return null;
  return `git 配置键 ${key.toLowerCase()} 不在安全白名单（未列入白名单的配置键可触发外部程序执行或改写仓库）`;
}

/**
 * 扫命令位置的 `VAR=value` 前缀里的非白名单 `GIT_*`（v1.5.12 / stage-127 op-006）。
 *
 * 非白名单 `GIT_*` 与 `-c` 是同一类外部执行面（`GIT_EXTERNAL_DIFF` / `GIT_CONFIG_GLOBAL`
 * / `GIT_PAGER` / `GIT_SSH_COMMAND` / `GIT_ASKPASS` …），一律第 1 类硬拒；
 * `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE` 额外说明「无法校验仓库归属」。
 * @param {string[]} prefixTokens 命令位置上的赋值前缀 token
 * @returns {string | null}
 */
function findUnsafeGitEnv(prefixTokens) {
  for (const token of prefixTokens) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(String(token));
    if (match === null) continue;
    const name = match[1].toUpperCase();
    if (!name.startsWith('GIT_')) continue;
    if (SAFE_GIT_ENV_VARS.has(name)) continue;
    if (name === 'GIT_DIR' || name === 'GIT_WORK_TREE' || name === 'GIT_INDEX_FILE') {
      return `${name} 改写 git 仓库归属，无法校验仓库归属，一律拒绝`;
    }
    return `${name} 不在安全白名单（git 环境变量可触发外部程序执行）`;
  }
  return null;
}

/**
 * 该 git 路径参数是否覆盖整个工作树（op-005 / P1-2）。
 * @param {string} token
 * @returns {boolean}
 */
function coversWholeTree(token) {
  return WHOLE_TREE_GIT_TARGETS.has(String(token).toLowerCase());
}

/**
 * git 子命令分类（第 2 类；`status|log|diff|branch|fetch` 等永远放行）。
 *
 * 整树写（`reset --hard`/`--merge`、`stash`（含 `push`）、`clean`、`commit`、
 * `checkout/switch 分支`、`merge/rebase/pull/…`）需要特定相位：
 * - 默认要求 `exec_running`（否则「非 exec 相位用 git 还原/丢弃源码」绕过一切文件门禁）；
 * - `commit` 额外允许 `review_passed` / `test_passed` / `archiving`（op-005 / P1-4：
 *   发版提交发生在 archiving；v1.5.13 / stage-128：审完即可提交、测完即可提交）；
 *   只放宽 `commit` 的 `phases`，写侧相位门槛（`decideForTargets`）仍只认 `exec_running`；
 * - 进入整树写前还有一道 `.openfeel/**` 无差异检查（op-005 / P1-2），见 `openfeelTreeDirty`。
 * @param {string[]} tokens
 * @param {number} start
 * @param {string} baseDir
 * @returns {{ kind: 'readonly' } | { kind: 'targets', targets: string[] } | { kind: 'whole-tree', detail: string, phases?: string[], gitSubcommand?: string, repoOverride?: boolean, gitConfig?: boolean, destructiveRestore?: boolean } | { kind: 'unsafe', detail: string } | { kind: 'undecidable', detail: string }}
 */
function classifyGitCommand(tokens, start, baseDir) {
  let index = start + 1;
  let subcommand;
  // v1.5.12 / stage-127 C.4：git 全局选项解析。
  // **大小写敏感**：`-c`（config）与 `-C`（repo）是不同选项，必须先判 `-C` 再判 `-c`，
  // 否则 `-C/path` 会被 `-c` 前缀吞掉。分离值形式吞值 `+2`，附着形式（`-cV` / `-c=V`
  // / `--config-env=V` / `-C=…`）值已在本 token 内，只能 `+1`（再 `+2` 会把 `commit`
  // 当值吞掉 → 判成 `kind:'none'` 任意相位放行）。
  let repoOverride = false;
  /** 是否出现 `-c` / `--config-env`（v1.5.12 / stage-127 op-004 / P1-1）。 */
  let gitConfig = false;
  while (index < tokens.length && tokens[index] !== '|') {
    const token = tokens[index];
    // 仓库改写：`-C` / `--git-dir` / `--work-tree`（精确与附着两种形式）。
    if (token === '-C' || token === '--git-dir' || token === '--work-tree') {
      repoOverride = true;
      index += 2;
      continue;
    }
    if (
      token.startsWith('-C=')
      || (token.startsWith('-C') && token.length > 2)
      || token.startsWith('--git-dir=')
      || token.startsWith('--work-tree=')
    ) {
      repoOverride = true;
      index += 1;
      continue;
    }
    // config 类：吞值后继续；记录出现过 `-c`（书账分支要求没有），并把
    // **安全键白名单之外**的键判为外部执行面（op-006：黑名单永远补不完）。
    if (token === '-c' || token === '--config-env') {
      gitConfig = true;
      const unsafe = gitUnsafeConfigDetail(tokens[index + 1]);
      if (unsafe !== null) return { kind: 'unsafe', detail: unsafe };
      index += 2;
      continue;
    }
    if (token.startsWith('-c=') || (token.startsWith('-c') && token.length > 2) || token.startsWith('--config-env=')) {
      gitConfig = true;
      const value = token.startsWith('--config-env=') ? token.slice('--config-env='.length) : token.slice(2);
      const unsafe = gitUnsafeConfigDetail(value);
      if (unsafe !== null) return { kind: 'unsafe', detail: unsafe };
      index += 1;
      continue;
    }
    if (token.startsWith('-')) { index += 1; continue; }
    subcommand = token.toLowerCase();
    break;
  }
  if (subcommand === undefined) return { kind: 'readonly' };
  const rest = [];
  for (let cursor = index + 1; cursor < tokens.length && tokens[cursor] !== '|'; cursor += 1) rest.push(tokens[cursor]);
  const positionals = rest.filter((token) => !token.startsWith('-') && token !== '--');
  const dashdash = rest.indexOf('--');
  const pathsAfterDashDash = dashdash === -1 ? [] : rest.slice(dashdash + 1).filter((token) => !token.startsWith('-'));

  switch (subcommand) {
    case 'checkout':
    case 'switch': {
      if (rest.some((token) => ['-b', '-B', '--orphan', '-c', '--create'].includes(token))) return { kind: 'readonly' };
      if (dashdash !== -1) {
        // op-005 / P1-2：`git checkout -- .` 是**整树**写（旧实现按「目标 = 当前目录」
        // 处理 → exec_running 下放行，连 `.openfeel/**` 一起覆盖）。
        if (pathsAfterDashDash.length === 0 || pathsAfterDashDash.some(coversWholeTree)) {
          // v1.6.8 / REQ-092 D4：整树 checkout 还原（`.` / 无路径 / `:/` / `*` …）标记
          // destructiveRestore → hook 任何相位 deny（不再走 allowsWholeTreeWrite 放行）。
          return { kind: 'whole-tree', detail: `git ${subcommand} --`, destructiveRestore: true };
        }
        return { kind: 'targets', targets: pathsAfterDashDash };
      }
      if (positionals.length === 0) return { kind: 'readonly' };
      if (positionals.some(coversWholeTree)) {
        return { kind: 'whole-tree', detail: `git ${subcommand} .`, destructiveRestore: true };
      }
      // `git checkout <path>`（无 `--`）= 还原该路径；分支名 → 整树切换
      if (positionals.length === 1 && /[\\/.]/.test(positionals[0])) {
        return { kind: 'targets', targets: [positionals[0]] };
      }
      return { kind: 'whole-tree', detail: `git ${subcommand} ${positionals[0]}` };
    }
    case 'restore': {
      if (positionals.length === 0 || positionals.some(coversWholeTree)) {
        return { kind: 'whole-tree', detail: 'git restore', destructiveRestore: true };
      }
      return { kind: 'targets', targets: positionals };
    }
    case 'reset': {
      if (rest.includes('--hard') || rest.includes('--merge')) return { kind: 'whole-tree', detail: 'git reset --hard / --merge' };
      return { kind: 'readonly' };
    }
    case 'stash': {
      // op-005 / P1-3：`git stash`（无 action）/ `push` 会**丢弃工作区改动**，
      // 旧的 `readonly` 判定等于给了一条整树覆盖后门；只有 list/show 是真只读。
      const action = (positionals[0] ?? '').toLowerCase();
      if (action === 'list' || action === 'show') return { kind: 'readonly' };
      // op-006 / P1-1：`stash -u` 会把未跟踪文件也收走 → 需要未跟踪检查。
      const destroysUntracked = rest.some((token) => ['-u', '--include-untracked', '-a', '--all'].includes(token));
      return { kind: 'whole-tree', detail: `git stash ${action || 'push'}`, destroysUntracked };
    }
    case 'clean':
      // op-006 / P1-1：`git clean` 删的是未跟踪文件（`-x` 连 ignored 一起删），
      // 而 `.openfeel/**` 的证据大多是未跟踪 / 被忽略的 → 必须把这些也当「差异」。
      return {
        kind: 'whole-tree',
        detail: 'git clean',
        destroysUntracked: true,
        // `-fdx` / `-fdX` / 组合短参数：连 .gitignore 忽略的文件一起删。
        purgesIgnored: rest.some((token) => /^-[a-zA-Z]*[xX]/.test(token)),
      };
    case 'apply': {
      if (rest.some((token) => ['--check', '--stat', '--numstat', '--summary', '--name-only', '--name-status', '--verbose', '-v'].includes(token))) {
        return { kind: 'readonly' };
      }
      const parsed = readPatchTargets(positionals[0], baseDir);
      if (parsed.undecidable === true) return { kind: 'undecidable', detail: parsed.detail ?? 'git apply' };
      return { kind: 'targets', targets: parsed.targets };
    }
    case 'commit':
      // op-005 / P1-4：发版提交发生在 `archiving`，只认 exec_running 会误杀。
      // `commit` **不覆盖工作区**（它是把当前状态记进版本库），所以 P1-2 的
      // 「`.openfeel/**` 必须干净」不能套在它身上 —— 否则「先提交 .openfeel」
      // 的修复动作本身会被拒（死锁）。
      // v1.5.12 / stage-127 C.1/C.4：`gitSubcommand` 与 `repoOverride` 供
      // 「无阶段纯书账」分支判定（字段白名单必须两处一并透传，见
      // `analyzeShellStatement` / `classifyShellCommand`）。
      // v1.5.13 / stage-128：审完即可提交（`review_passed`）/ 测完即可提交（`test_passed`），
      // `done` 仍拒（工作已收口，落地走归档提交）。**只放宽 commit**：写侧相位
      // （`decideForTargets`）与 `checkout`/`reset --hard`/`stash`/`clean` 一律不动。
      return {
        kind: 'whole-tree',
        detail: 'git commit',
        phases: ['exec_running', 'review_passed', 'test_passed', 'archiving'],
        preservesWorktree: true,
        gitSubcommand: 'commit',
        repoOverride,
        gitConfig,
      };
    case 'merge':
    case 'rebase':
    case 'pull':
    case 'cherry-pick':
    case 'revert':
    case 'am':
      return { kind: 'whole-tree', detail: `git ${subcommand}` };
    case 'rm':
    case 'mv':
      // v1.5.23 / REQ-041（六期反馈 #2）：`git rm --cached` **只改索引、不写文件内容**，
      // 是清理「运行态文件被跟踪」的正规手段（`openfeel dev clean` 背后就是它）。
      // 旧实现把 `--cached` 当普通 flag 丢掉 → 目标命中受保护名单即拒（shell-protected），
      // 于是 agent 连自助清理都做不到。
      // 放行范围收窄到 **`.openfeel/**` 内部路径**：这是唯一真实场景，也挡住了
      // `git rm --cached -r .`（整仓移出索引 + 下一次 commit = 把仓库删空）。
      // 非内部路径（或 `.` / 通配）仍按「目标写」判定 → 受保护名单照旧生效。
      if (subcommand === 'rm' && rest.includes('--cached')) {
        if (positionals.length === 0) return { kind: 'undecidable', detail: 'git rm --cached' };
        const allInternal = positionals.every((p) => p.replace(/\\/g, '/').startsWith('.openfeel/'));
        if (allInternal) return { kind: 'readonly', detail: 'git rm --cached（仅索引，.openfeel/**）' };
        return { kind: 'targets', targets: positionals };
      }
      return positionals.length > 0
        ? { kind: 'targets', targets: positionals }
        : { kind: 'undecidable', detail: `git ${subcommand}` };
    case 'config': {
      // v1.5.12 / stage-127 op-006：持久化配置与 `-c` 是同一类外部执行面
      // （`diff.external` / `core.pager` / `alias.*` / `include.path` …）。只读用法
      // （`--get*` / `--list` / `git config <key>` 单参数读值）照旧放行；
      // **安全键白名单之外**的键写入硬拒（`--unset*` / `--remove-section`
      // 只会减少攻击面，直接放行）。
      const readOnly = rest.some((token) => [
        '--get', '--get-all', '--get-regexp', '--get-urlmatch', '--list', '-l', '--show-origin',
        '--show-scope', '--name-only', '--null', '-z', '--help', '-h', '--type', '--bool', '--int',
      ].includes(token));
      const removing = rest.some((token) => token === '--unset' || token === '--unset-all' || token === '--remove-section');
      const writing = positionals.length >= 2
        || rest.some((token) => ['--add', '--replace-all', '--edit', '-e', '--rename-section'].includes(token));
      const unsafe = readOnly || removing || !writing ? null : gitUnsafeConfigDetail(positionals[0]);
      if (unsafe !== null) return { kind: 'unsafe', detail: `git config：${unsafe}` };
      return { kind: 'readonly' };
    }
    default:
      // v1.5.12 / stage-127 op-004 / P1-3：**未知子命令不再当只读** ——
      // `git -c 'alias.zz=…' zz` / 未来新增写子命令都曾因此「任意相位放行」。
      // 正面白名单之外一律落第 4 类（默认告警 + strict 拒）。
      if (GIT_READONLY_SUBCOMMANDS.has(subcommand)) return { kind: 'readonly' };
      return { kind: 'undecidable', detail: `git ${subcommand} 不在只读白名单（写入意图无法判定）` };
  }
}

/**
 * 分析一句命令：抽出写入目标 / 整树写标记 / 「未识别命令」。
 *
 * op-005 / P0-1 核心改动：**每个命令位置上的程序都必须拿到正面证据** ——
 * 命中写解析器（产出目标）或命中只读/构建/包管理器白名单。两者都不成立时记
 * `undecidable = true`（第 4 类），**不再**静默按「没有写」放行。
 *
 * @param {string} statement
 * @param {'bash'|'pwsh'|'cmd'} shell `cmd` 只用于 `.cmd` / `.bat` 正文（v1.6.1 fix 3）
 * @param {string} baseDir
 * @returns {{ targets: string[], wholeTree?: string, wholeTreePhases?: string[], wholeTreeGitSubcommand?: string, wholeTreeRepoOverride?: boolean, wholeTreeGitConfig?: boolean, wholeTreeDestructiveRestore?: boolean, blockedGit?: string, undecidable: boolean, detail: string }}
 */
function analyzeShellStatement(statement, shell, baseDir, vars = new Map()) {
  const redirections = scanShellRedirections(statement);
  const tokens = tokenizeShell(redirections.cleaned).filter((token) => token !== '');
  const targets = [...redirections.targets];
  let undecidable = false;
  let detail = '';

  /** 记一条「无法确证不写」的证据（第 4 类）。 */
  const noteUnknown = (descriptor) => {
    undecidable = true;
    if (detail === '') detail = descriptor;
  };

  // 命令替换（`echo $(touch x)` / 反引号）的内层命令不进入解析器 → 第 4 类。
  // 叠加在正常分析之上（不提前返回）：`git commit -m "…$(…)"` 仍按整树写判。
  // 反引号用掩码文本判断，避免提交信息里的反引号被误当命令替换。
  // v1.5.12 / stage-127 op-004（P0）：**进程替换** `<(...)` / `>(...)` 同样会真执行内层
  // 命令（`git commit -m x < <(rm -rf src)`），而且不进 tokenizer → 也记第 4 类。
  // 引号内是字面量（bash 不展开），所以用掩码文本判，避免提交信息被误杀。
  const maskedForSubstitution = maskQuoted(statement);
  if (
    /\$\(/.test(statement)
    || maskedForSubstitution.includes('`')
    || /<\(|>\(/.test(maskedForSubstitution)
  ) {
    noteUnknown('命令替换 / 进程替换（$() / 反引号 / <() / >()）的内层命令无法解析');
  }

  for (let index = 0; index < tokens.length; index += 1) {
    // 纯变量赋值语句（`$c='Set-Content'` / `F=src/x.ts`）本身不写盘，跳过；
    // 后续 `& $c …` 会单独落到第 4 类（不静默放行）。
    if (LITERAL_VAR_ASSIGN_RE.test(tokens.join(' '))) continue;
    const isCommandStart = index === 0 || tokens[index - 1] === '|' || tokens[index - 1] === '&';
    if (!isCommandStart) continue;
    let cursor = index;
    // v1.5.12 / stage-127 op-004（P1-4）：命令位置的 `VAR=value` 环境赋值前缀。
    // 不剥离的话 `GIT_DIR=../other/.git GIT_WORK_TREE=../other git commit` 会把
    // `GIT_DIR=…` 当成「未识别命令」→ 第 4 类默认 warn 放行（真把提交写进别的仓库）。
    while (cursor < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[cursor])) cursor += 1;
    while (cursor < tokens.length && SHELL_WRAPPER_COMMANDS.has(commandNameOf(tokens[cursor]))) {
      cursor += 1;
      while (cursor < tokens.length && (tokens[cursor].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[cursor]))) cursor += 1;
    }
    if (cursor >= tokens.length || tokens[cursor] === '|') continue;
    /** 命令位置的赋值前缀（`VAR=value`，含 wrapper 之后的），op-006 用它判 `GIT_*` 白名单。 */
    const prefixTokens = tokens.slice(index, cursor);
    let name = commandNameOf(tokens[cursor]);
    // `&` / `.` 调用运算符（op-005 / P0-1）：被调用者是字面量就按它判，
    // 是**同命令内一次字面量赋值**（`$c='Set-Content'; & $c …`）→ 解析成该程序再判
    // （与「目标变量」同一口径）；其余变量/子表达式 → 第 4 类
    // （旧实现直接 continue = 静默放行）。
    if (name === '&' || name === '.') {
      const callee = tokens[cursor + 1];
      let resolvedCallee = null;
      if (callee !== undefined && callee !== '|') {
        const resolved = resolveShellToken(callee, vars);
        if (resolved.ok) resolvedCallee = resolved.value;
      }
      if (resolvedCallee === null) {
        noteUnknown(`${name} 调用运算符的被调用者不可判定`);
        continue;
      }
      cursor += 1;
      name = commandNameOf(resolvedCallee);
    }
    const args = [];
    for (let rest = cursor + 1; rest < tokens.length && tokens[rest] !== '|'; rest += 1) args.push(tokens[rest]);

    if (name === 'git') {
      // v1.5.12 / stage-127 op-006：**先判执行面，再判子命令** —— 非白名单 `GIT_*`
      // 环境前缀（GIT_EXTERNAL_DIFF / GIT_CONFIG_GLOBAL / GIT_PAGER / GIT_SSH_COMMAND /
      // GIT_ASKPASS / GIT_DIR …）可触发外部程序或改写仓库归属，一律第 1 类硬拒。
      const unsafeEnv = findUnsafeGitEnv(prefixTokens);
      if (unsafeEnv !== null) return { targets, blockedGit: unsafeEnv, undecidable, detail };
      const git = classifyGitCommand(tokens, cursor, baseDir);
      // v1.5.12 / stage-127 op-004/op-006：`-c` / `--config-env` 的键不在安全白名单
      // 即外部执行面（内容不可见）→ 交回第 1 类硬拒（只读子命令也先过这一关）。
      if (git.kind === 'unsafe') return { targets, blockedGit: git.detail, undecidable, detail };
      if (git.kind === 'whole-tree') {
        return {
          targets,
          wholeTree: git.detail,
          wholeTreePhases: git.phases,
          wholeTreePreservesWorktree: git.preservesWorktree,
          wholeTreeDestroysUntracked: git.destroysUntracked === true,
          wholeTreePurgesIgnored: git.purgesIgnored === true,
          // v1.5.12 / stage-127 C.1：**新增字段必须同时改这两处白名单**
          // （这里 + `classifyShellCommand` 的 whole-tree 重建），否则字段丢失
          // 会让「无阶段纯书账」放行条件恒不成立。
          wholeTreeGitSubcommand: git.gitSubcommand,
          wholeTreeRepoOverride: git.repoOverride === true,
          wholeTreeGitConfig: git.gitConfig === true,
          // v1.6.8 / REQ-092 D4：整树 checkout/restore 还原标记（与 classifyShellCommand 的
          // whole-tree 重建两处必须同时改，否则字段丢失）。
          wholeTreeDestructiveRestore: git.destructiveRestore === true,
          undecidable,
          detail,
        };
      }
      if (git.kind === 'targets') targets.push(...git.targets);
      else if (git.kind === 'undecidable') noteUnknown(git.detail ?? 'git');
      continue;
    }

    // `Start-Process <程序> …`：被启动的程序本身不可判 → 第 4 类。
    if (name === 'start-process') {
      const started = positionalArgs(args).find((token) => !token.startsWith('-'));
      if (started === undefined) noteUnknown('Start-Process 未给出要启动的程序');
      else noteUnknown(`Start-Process ${commandNameOf(started)} 的目标不可判定`);
      continue;
    }

    if (DOWNLOAD_TOOLS.has(name)) {
      const download = parseDownloadWrite(name, args);
      if (download === null) continue; // 无输出参数 = 下载到 stdout
      targets.push(...download.targets);
      if (download.undecidable === true) noteUnknown(download.detail ?? name);
      continue;
    }

    if (name === 'certutil') {
      const cert = parseCertutilWrite(args);
      if (cert === null) continue; // `certutil -hashfile` 等只读用法
      targets.push(...cert.targets);
      if (cert.undecidable === true) noteUnknown(cert.detail ?? name);
      continue;
    }

    // REQ-082 T3：已证只读的 openfeel 载体（裸 openfeel / npx / node bin/openfeel.js）
    // 跳过通用写解析器 —— 否则 `flow health --fix --dry-run` 的 `--fix` 会被
    // `parseFormatterWrite` 抽成 `flow` / `health` 假目标。重定向目标已在上方收集，
    // 写形态已由 `matchOpenFeelWrite` 在语句级硬拒。
    // REQ-082-F1：只读载体夹带通用写 flag（`--fix` / `--write` 等）时**不得**跳过
    // formatter 兜底；唯一豁免是已登记的零写盘组合 `flow health --fix --dry-run`。
    // 另外 npx 的 `-p` / `--package` 包名不是程序位（见 `npxProgramIndex`）。
    if (isReadonlyOpenFeelCommand(name, args)) {
      const carrierArgs = openFeelCarrierArgs(name, args);
      const hasGenericWriteFlag = carrierArgs !== null
        && carrierArgs.some((token) => GENERIC_WRITE_FLAGS.has(token.toLowerCase()));
      if (!hasGenericWriteFlag || isOpenFeelHealthDryRunArgs(carrierArgs)) continue;
    }

    const formatter = parseFormatterWrite(name, args);
    if (formatter !== null) {
      targets.push(...formatter.targets);
      if (formatter.undecidable === true) noteUnknown(formatter.detail ?? name);
      continue;
    }
    // op-006 / P2：formatter 没带写标志（`prettier --check` / `eslint src` / `gofmt -l`）
    // = 纯检查，确认只读；否则 strict 档会把这类日常命令当第 4 类误拒。
    if (FORMATTER_TOOLS.has(name)) continue;

    // 写命令解析：**两个分支都跑并合并**（op-005）。
    // 只看本 shell 的 spec 会漏：pwsh 分支把 `rm -rf .openfeel` 里的 `-rf` 当
    // 「未知具名参数」消费掉下一个 token（保守规则），结果 targets 为空 →
    // 误判成「没有写」。合并 POSIX spec 后目标仍能取到；两类 spec 是保守并集
    // （多出来的目标只会更严，不会更松）。
    const parsed = [];
    if (shell === 'cmd') {
      // v1.6.1 fix 3：`.cmd` / `.bat` 正文按 **cmd 语义**判定，不并入 PowerShell/POSIX 表
      // （`move` 在 PS 表里是 `all`，会把只被读的源也算成写目标 → 误杀 `copy/move src …`）。
      parsed.push(parseCmdWrite(name, tokens, cursor));
    } else if (shell === 'pwsh') {
      parsed.push(parsePowerShellWrite(name, tokens, cursor), parsePosixWrite(name, tokens, cursor, baseDir));
    } else {
      parsed.push(parsePosixWrite(name, tokens, cursor, baseDir), parsePowerShellWrite(name, tokens, cursor));
    }
    const writes = parsed.filter((entry) => entry !== null);
    if (writes.length > 0) {
      for (const write of writes) {
        targets.push(...write.targets);
        if (write.undecidable === true) noteUnknown(write.detail ?? name);
      }
      continue;
    }

    if (PACKAGE_RUNNERS.has(name) || ['npm', 'pnpm', 'yarn'].includes(name)) {
      const runner = classifyPackageRunner(name, args);
      if (runner.kind === 'unknown') noteUnknown(runner.detail ?? name);
      continue;
    }

    if (SCRIPT_INTERPRETER_TOOLS.has(name) || /^python[0-9.]*$/.test(name)) {
      const interpreter = classifyScriptInterpreter(name, args);
      if (interpreter.kind === 'unknown') noteUnknown(interpreter.detail ?? name);
      continue;
    }

    // `.NET` 静态调用：**写方法已在 `matchDotNetStaticWrite` 里正面硬拒**；
    // 走到这里的只剩非可写类型 / 只读方法（`[Math]::Floor`、`[IO.Path]::Combine`、
    // `[IO.File]::ReadAllText`）→ 只读，不制造第 4 类噪音。
    if (/^\[[^\]]*\]\s*::/.test(tokens[cursor])) continue;

    if (READONLY_PROGRAMS.has(name)) continue;

    if (BUILD_TOOL_PROGRAMS.has(name)) {
      const build = classifyBuildTool(name, args);
      if (build.kind === 'unknown') noteUnknown(build.detail ?? name);
      continue;
    }

    // 未识别命令：**默认 fail-closed**（第 4 类），不再当作「没有写」静默放行。
    noteUnknown(`未识别的命令 ${name}`);
  }
  return { targets, undecidable, detail };
}

/**
 * 分类一条 shell 命令（四类判定；不读 flow，不判定相位）。
 *
 * op-002b 精化：
 * - `-EncodedCommand` / `iex` / `Invoke-Expression` / `eval` → 第 1 类硬拒（内容不可见）；
 *   `cmd /c` 若解析得出脚本文件则改走「读内容分类」（R7），解析不出（内联 payload）仍硬拒；
 * - `node -e` / `python -c` / `perl -e` / `ruby -e` / `php -r` → **先扫 payload**：
 *   含写 API 才拒，纯只读诊断（`node -e "console.log(…)"`）放行且不审计（`readonly-interpreter`）；
 * - `bash|sh -c` / `powershell|pwsh -Command` → **递归解析内层命令**（同一判定器），
 *   内层可判定按内层判；内层为空/不可判定 → 第 4 类（`undecidable`）。
 * - v1.6.1 / REQ-067 A67：`pwsh -File` / `cmd /c` / `bash <脚本>` / `source <脚本>` /
 *   `pwsh <脚本>` → **读脚本内容递归分类**；`.cmd`/`.bat` 用 cmd 语义（fix 3）；
 *   `node <scripts/**>` 或名字含 release|publish|commit 的脚本也读内容，
 *   正文判不了按第 1 类拒绝（fix 2）；
 *   结果带 `wrapper:{wrapper, scriptPath, class:'class1'|'class2'|'undecidable'|'none', reason}`
 *   （1/2 类命中时 class 为 1/2；不可判定时 class 为 `undecidable`；确认只读为 `none`）。
 *
 * v1.6.8 / REQ-089：`release-bump` 结果附带结构化命中 `releaseBumps[]`（每条
 * `{ carrier:'node'|'pkg', exact:boolean, scriptPath?, packageManager? }`），供 hook
 * 层做发布窗口资格判定；经 `-c`/`-Command` 或包装器脚本递归得到的释放命中另带
 * `releaseBumpNested:true`（不享受窗口放行）。`--publish` 等仍在 bump 之前判定。
 *
 * @param {{ command: string, baseDir: string, shell: 'bash'|'pwsh'|'cmd', depth?: number }} input
 * @returns {{ kind: 'indirect'|'openfeel-write'|'release-publish'|'release-bump'|'whole-tree'|'targets'|'undecidable'|'none'|'readonly-interpreter', detail: string, targets: string[], undecidable: boolean, phases?: string[], gitSubcommand?: string, repoOverride?: boolean, gitConfig?: boolean, destructiveRestore?: boolean, wrapper?: { wrapper: string, scriptPath: string, class: string, reason: string }, releaseBumps?: Array<{ carrier: 'node' | 'pkg', exact: boolean, scriptPath?: string, packageManager?: string }>, releaseBumpNested?: boolean }}
 */
export function classifyShellCommand({ command, baseDir, shell, depth = 0 }) {
  const statements = splitShellStatements(command);
  // 同一命令内的字面量赋值（变量间接：只有「一次字面量赋值得到完整路径」才算第 2 类）
  const vars = collectLiteralAssignments(statements);

  const targets = [];
  let undecidable = false;
  let detail = '';
  let readonlyInterpreter = false;
  /** 包装器脚本证据（R7）：{wrapper, scriptPath, class, reason}；无则为 null。 */
  let wrapper = null;

  /** 记录一个目标（字面量 → 绝对路径；变量/派生 → 第 4 类）。 */
  const pushTarget = (raw) => {
    const resolved = resolveShellToken(raw, vars);
    if (!resolved.ok) {
      // ADS 形态（`.openfeel/flow.json::$DATA`）：`$` 是流名，不是变量插值。
      // 截断到第一个非盘符 `:` 后路径是确定的 → 按第 2 类判（不再告警放行）。
      const prefix = adsPathPrefix(resolved.value);
      const retry = prefix === null ? null : resolveShellToken(prefix, vars);
      if (retry !== null && retry.ok) {
        targets.push(normalizeTarget(baseDir, retry.value));
        return;
      }
      undecidable = true;
      detail = detail || raw;
      return;
    }
    targets.push(normalizeTarget(baseDir, resolved.value));
  };

  for (const statement of statements) {
    // 第 1 类：内容不可见的形态 → 硬拒。
    // v1.6.1 / R7 例外：`cmd /c <脚本文件>` 以前一律硬拒；现在能解析出脚本文件时改走
    // 「读内容分类」（否则普通 `cmd /c build.cmd` 会被一并误杀，A67.2）。解析不出
    // 脚本文件（内联 payload，如 `cmd /c "echo 1 > src/x.ts"`）仍保持硬拒。
    const scriptInvocation = depth < WRAPPER_MAX_DEPTH ? resolveWrapperScript(statement, baseDir) : null;
    const hard = matchHardIndirect(statement);
    if (hard !== null) {
      // `cmd /c <脚本>` 只要解析出脚本路径就走「读内容分类」：可读 → 1/2 类判定；
      // 不可读/超限/编码不明 → 第 4 类 warn + 审计（A67.3 对 `.cmd` 的 GBK 用例同样是
      // undecidable，不能因为 `cmd /c` 的旧硬拒把它变成「内容不可见」的假通过）。
      const scriptCarrier = hard === 'cmd /c' && scriptInvocation !== null;
      if (!scriptCarrier) {
        return { kind: 'indirect', detail: hard, targets: [], undecidable: false };
      }
    }

    // 第 1 类：真实发布/推送参数（v1.6.8 / REQ-079 计划外增补）——**与相位无关**的硬拒。
    // 顺序在 openfeel 判定之前：`--publish` 等参数不能靠任何后续分支（含 release 白名单、
    // npm run 第 4 类）拿到放行结论。
    const releasePublish = matchReleasePublishInvocation(statement);
    if (releasePublish !== null) {
      return { kind: 'release-publish', detail: releasePublish, targets: [], undecidable: false };
    }

    // 第 1 类：真实版本 bump（v1.6.6 / REQ-084；v1.6.8 / REQ-089 加窗口放行）——
    // `--bump … --confirm` / 缺 `--dry-run` 的 bump（node 与 `npm run release` 两载体）
    // 先归类为 `release-bump`（附带结构化命中 `releaseBumps`），再由 hook 决定：
    // 发布窗口内、仓库自身的单条干净调用 → allow（`shell-release-bump-window`）；
    // 窗口外或载体/形状不合格 → deny（`shell-release-bump`）。顺序仍在 release-publish
    // 之后、openfeel 判定之前；排在 release 白名单之前，避免 npm 路径靠 class 4 盲放、
    // node 路径在 exec 相位回落正文放行。
    const releaseBumps = matchReleaseBumpInvocations(statement, baseDir);
    if (releaseBumps.length > 0) {
      return {
        kind: 'release-bump',
        detail: truncateCommand(statement, 160) ?? 'release --bump',
        targets: [],
        undecidable: false,
        releaseBumps,
      };
    }

    // 第 1 类：shell 跑 openfeel 写子命令
    const openfeel = matchOpenFeelWrite(statement);
    if (openfeel !== null) return { kind: 'openfeel-write', detail: openfeel, targets: [], undecidable: false };

    // 解释器内联：先扫 payload 写 API（只读诊断放行）
    const inline = matchInlineInterpreter(statement);
    if (inline !== null) {
      const writeApi = findWriteApi(inline.payload);
      if (writeApi !== null) {
        return { kind: 'indirect', detail: `${inline.tag} 含写操作 ${writeApi}`, targets: [], undecidable: false };
      }
      // v1.6.8 / REQ-092 D1：node 内联/前置求值旗标（`--eval` / `-e` / `--print` / `-p`，
      // 含 joined 形式）与 release 脚本同句出现 → 第 1 类硬拒（不再落第 4 类 warn 放行）。
      // 只限 node 内联 + release.*js 候选；非 release 脚本仍按既有 F1 第 4 类处理。
      // 真实 bump 已在上面 `release-bump` 先判、`--publish` 更先，不受影响。
      const nodeInline = detectNodeInlineForm(statement);
      if ((inline.tag === 'node -e' || nodeInline.hasInline) && statementHasReleaseScriptCandidate(statement)) {
        return {
          kind: 'indirect',
          detail: `node 内联求值（${inline.tag}）与 release 脚本同句：${truncateCommand(statement, 160) ?? 'release.mjs'}`,
          targets: [],
          undecidable: false,
        };
      }
      // payload 只读，但**重定向**仍是写入形态（`node -e "console.log(1)" > src/x.ts`）
      for (const raw of scanShellRedirections(statement).targets) pushTarget(raw);
      // v1.6.9 / REQ-081-F1：同一语句里另有一个 `node <脚本>` 载体时，内联解释器不在
      // 命令位（`node scripts/release.mjs --dry-run 2>&1 | node -e "1" --publish`）——
      // 它的 argv 不能被「只读内联 → 零审计放行」整条吞掉。降级为第 4 类：至少 1 行 warn。
      if (scriptInvocation !== null) {
        undecidable = true;
        detail = detail || `内联解释器不在命令位（${inline.tag}）且同句含包装脚本：不按只读放行`;
        continue;
      }
      // 非 release 脚本的「内联 + 同句脚本」（含空格 `-e "…"` 让 scriptInvocation 为 null
      // 的形态）：沿用既有 F1 第 4 类（至少 1 行 warn 审计），不静默放行。
      if (inline.tag === 'node -e' && nodeInline.extraScript !== null) {
        undecidable = true;
        detail = detail || `内联解释器不在命令位（${inline.tag}）且同句含脚本（${nodeInline.extraScript}）：不按只读放行`;
        continue;
      }
      readonlyInterpreter = true;
      continue;
    }

    // v1.6.8 / REQ-092 D1：joined `-e"…"` 等形态让 maskQuoted 后的内联正则失配（inline===null），
    // 但 token 层仍能识别「node 内联求值 + 同句 release 脚本候选」→ 同样第 1 类硬拒。
    if (inline === null) {
      const nodeInline = detectNodeInlineForm(statement);
      if (nodeInline.hasInline && statementHasReleaseScriptCandidate(statement)) {
        return {
          kind: 'indirect',
          detail: `node 内联求值（node -e）与 release 脚本同句：${truncateCommand(statement, 160) ?? 'release.mjs'}`,
          targets: [],
          undecidable: false,
        };
      }
    }

    // `-c` / `-Command` 包装器：递归解析内层命令
    if (depth < WRAPPER_MAX_DEPTH) {
      const wrapper = extractWrapperPayload(statement);
      if (wrapper !== null) {
        // 外层重定向同样算写入（`bash -c 'git status' > src/x.ts`）
        for (const raw of scanShellRedirections(statement).targets) pushTarget(raw);
        if (wrapper.payload === '' || payloadIsUnresolvable(wrapper.payload)) {
          undecidable = true;
          detail = detail || '`-c` / `-Command` 的内层命令为空或来自变量';
          continue;
        }
        const nested = classifyShellCommand({
          command: wrapper.payload,
          baseDir,
          shell: wrapper.shell,
          depth: depth + 1,
        });
        if (nested.kind === 'indirect' || nested.kind === 'openfeel-write' || nested.kind === 'release-publish' || nested.kind === 'release-bump' || nested.kind === 'whole-tree') {
          // REQ-089：经 `-c` / `-Command` / 分组递归得到的 release-bump 是嵌套命中，
          // 不享受发布窗口放行（spread 保留内层的 releaseBumps，并打上 nested 标记）。
          return nested.kind === 'release-bump' ? { ...nested, releaseBumpNested: true } : nested;
        }
        targets.push(...nested.targets);
        if (nested.undecidable) {
          undecidable = true;
          detail = detail || nested.detail || '内层命令目标不可判定';
        }
        continue;
      }
    }

    // v1.6.1 / REQ-067 A67（R7）：`pwsh -File` / `cmd /c` / `bash <脚本>` 读文件执行 ——
    // 命令文本里只有路径，写操作在文件正文里，旧实现整条落到第 4 类（warn 放行）。
    // 这里静态读取脚本内容，交给**同一份** `classifyShellCommand` 递归分类：
    // 内容命中 openfeel 写动词/间接执行 → 1 类；内容解析出写目标 → 2 类（交给相位判定）；
    // 内容不可判定 → 第 4 类（把 wrapper/scriptPath 放进 detail，审计可见）。
    if (scriptInvocation !== null) {
      // 外层重定向（`pwsh -File x.ps1 > src/x.ts`）同样算写入。
      for (const raw of scanShellRedirections(statement).targets) pushTarget(raw);
      // v1.6.5 / REQ-072 A72.1：**仓库自身** `scripts/release.mjs` 的纯预演参数
      // （`--dry-run` / `--skip-build`，闭合集合）按第 4 类放行并留审计；
      // v1.6.8 / REQ-079 决策 (a)：带 `--dry-run` 的 `--bump <kind>` 预演进同一份白名单
      // （reason `release-bump-allowlisted`），仍绑定 realpath。
      // v1.6.8 / REQ-089：**真实 bump** 不再走这条预演白名单（`releaseAllowlistReason`
      // 对它返回 null），而是由上面语句级 `release-bump` 归类 + hook 的发布窗口判定放行
      // 或拒绝；预演（`--dry-run`）与相位无关，照旧恒可。
      // 三条硬约束：
      // ① 只加**放行分支**，不放宽 highRisk —— 含 `--publish` 等真实参数时
      //    `releaseAllowlistReason` 返回 null（`parseReleaseArgv` 先查 RELEASE_PUBLISH_FLAGS），
      //    且这类参数已被上面 `matchReleasePublishInvocation` 无条件拒（第 1 类）；
      // ② 必须 `continue`（**不能 `return`**）：同一命令多语句时提前返回会跳过后续
      //    语句的写目标判定 = 后门；
      // ③ 判定经 realpath 绑定「含 `.openfeel/` 的项目根 + 相对路径恰为
      //    `scripts/release.mjs`」—— TEMP / 仓外同名脚本不放行（见 releaseAllowlistReason）。
      // 代价（自觉让步）：预演白名单不经过 whole-tree 相位门，`--dry-run` 预演在任意相位
      // 可执行（零写盘）；真实 bump 另有发布窗口 + 资格门（见 hook 的 release-bump 分支）。
      const releaseReason = releaseAllowlistReason(statement, scriptInvocation, baseDir);
      if (releaseReason !== null) {
        undecidable = true;
        detail = detail
          || `wrapper node（${scriptInvocation.scriptPath}）：release ${
            releaseReason === 'release-bump-allowlisted' ? '--bump 参数' : '预演参数'
          }已白名单放行`;
        wrapper = {
          wrapper: scriptInvocation.wrapper,
          scriptPath: scriptInvocation.scriptPath,
          class: 'class4',
          reason: releaseReason,
        };
        continue;
      }
      if (scriptInvocation.undecidable === true) {
        undecidable = true;
        detail = detail || `wrapper ${scriptInvocation.wrapper}（${scriptInvocation.scriptPath}）：${scriptInvocation.reason}`;
        wrapper = {
          wrapper: scriptInvocation.wrapper,
          scriptPath: scriptInvocation.scriptPath,
          class: 'undecidable',
          reason: scriptInvocation.reason ?? 'script-undecidable',
        };
        continue;
      }
      const nested = classifyShellCommand({
        command: scriptInvocation.content ?? '',
        baseDir,
        shell: scriptInvocation.shell ?? 'bash',
        depth: depth + 1,
      });
      if (nested.kind === 'indirect' || nested.kind === 'openfeel-write' || nested.kind === 'release-publish' || nested.kind === 'release-bump' || nested.kind === 'whole-tree') {
        wrapper = {
          wrapper: scriptInvocation.wrapper,
          scriptPath: scriptInvocation.scriptPath,
          class: 'class1',
          reason: 'wrapper-write',
        };
        return nested.kind === 'release-bump'
          ? { ...nested, wrapper, releaseBumpNested: true }
          : { ...nested, wrapper };
      }
      if (nested.targets.length > 0) {
        targets.push(...nested.targets);
        if (nested.undecidable) {
          undecidable = true;
          detail = detail || nested.detail || '脚本内写目标不可判定';
        }
        wrapper = {
          wrapper: scriptInvocation.wrapper,
          scriptPath: scriptInvocation.scriptPath,
          class: 'class2',
          reason: 'wrapper-write',
        };
        continue;
      }
      // v1.6.1 fix 2：`node <scripts/**>` / 名字含 release|publish|commit 的脚本（highRisk）。
      // 这类脚本的真实动作（npm publish / git commit）只在正文里；正文按 shell 语义拿不到
      // 确定结论时**不能**继续 warn 放行 —— 那等于发布通道敞开。按第 1 类拒绝。
      if (scriptInvocation.highRisk === true
        && (nested.undecidable || nested.kind === 'undecidable')) {
        wrapper = {
          wrapper: scriptInvocation.wrapper,
          scriptPath: scriptInvocation.scriptPath,
          class: 'class1',
          reason: 'node-script-high-risk-undecidable',
        };
        return {
          kind: 'indirect',
          detail: `node 高风险脚本（${scriptInvocation.scriptPath}）内容不可判定：${nested.detail || '未知'}；按第 1 类拒绝（发布/提交类脚本要求人工在外部终端执行）`,
          targets: [],
          undecidable: false,
          wrapper,
        };
      }
      if (nested.undecidable || nested.kind === 'undecidable') {
        undecidable = true;
        detail = detail || nested.detail || `wrapper ${scriptInvocation.wrapper}（${scriptInvocation.scriptPath}）内容不可判定`;
        wrapper = {
          wrapper: scriptInvocation.wrapper,
          scriptPath: scriptInvocation.scriptPath,
          class: 'undecidable',
          reason: 'wrapper-content-undecidable',
        };
        continue;
      }
      // 内容确认只读（`readonly.ps1` / `build.ps1`）：放行，但审计留下 wrapper 证据。
      wrapper = {
        wrapper: scriptInvocation.wrapper,
        scriptPath: scriptInvocation.scriptPath,
        class: 'none',
        reason: 'wrapper-readonly',
      };
      continue;
    }

    // 命令替换 / 反引号的内层命令在 `analyzeShellStatement` 里**叠加**判定为第 4 类
    // （不和 git 整树写等更强结论二选一）。
    const analysis = analyzeShellStatement(statement, shell, baseDir, vars);
    // v1.5.12 / stage-127 op-004（P1-1/P1-3）：git 危险配置（`-c alias.*` /
    // `core.fsmonitor` / `core.hooksPath`）内容不可见 → 第 1 类硬拒。
    if (analysis.blockedGit !== undefined) {
      return { kind: 'indirect', detail: analysis.blockedGit, targets: [], undecidable: false };
    }
    if (analysis.wholeTree !== undefined) {
      return {
        kind: 'whole-tree',
        detail: analysis.wholeTree,
        phases: analysis.wholeTreePhases,
        preservesWorktree: analysis.wholeTreePreservesWorktree === true,
        destroysUntracked: analysis.wholeTreeDestroysUntracked === true,
        purgesIgnored: analysis.wholeTreePurgesIgnored === true,
        // v1.5.12 / stage-127 C.1：与 `analyzeShellStatement` 的 whole-tree 返回
        // **必须同时改**（字段白名单重建会丢字段 → 放行条件恒不成立）。
        gitSubcommand: analysis.wholeTreeGitSubcommand,
        repoOverride: analysis.wholeTreeRepoOverride === true,
        gitConfig: analysis.wholeTreeGitConfig === true,
        // v1.6.8 / REQ-092 D4：与 analyzeShellStatement 的 whole-tree 返回同时透传。
        destructiveRestore: analysis.wholeTreeDestructiveRestore === true,
        targets: [],
        // v1.5.12 / stage-127 C.1（v4-P0①）：这里**原先写死 false**，让
        // 「undecidable !== true」在 whole-tree 分支成为死条件 ——
        // 实测 `git commit -m "$(rm -rf src)"` 得到 undecidable:false。
        // 必须保留 analyzeShellStatement 算出的 `$(` / 反引号 / wrapper 不可判结论。
        // **不得改回 false**（测试钉死：classifyShellCommand('git commit -m "$(x)").undecidable === true）。
        undecidable: analysis.undecidable === true,
      };
    }
    for (const raw of analysis.targets) pushTarget(raw);
    if (analysis.undecidable) {
      undecidable = true;
      detail = detail || analysis.detail;
    }
  }

  if (targets.length === 0) {
    // 只有只读解释器调用 → 放行且不审计（日常诊断噪音为零）
    if (readonlyInterpreter && !undecidable) {
      return { kind: 'readonly-interpreter', detail, targets, undecidable };
    }
    // 第 4 类（op-005 / P0-1）：**没有正面证据**证明「这条命令不写」→ undecidable，
    // 不再返回 `none` 静默放行。审计的 `kind` 因此能区分 no-write 与 undecidable。
    if (undecidable) {
      return { kind: 'undecidable', detail: detail || '命令写入意图无法判定', targets, undecidable, ...(wrapper === null ? {} : { wrapper }) };
    }
    return { kind: 'none', detail, targets, undecidable, ...(wrapper === null ? {} : { wrapper }) };
  }
  return { kind: 'targets', targets, undecidable, detail, ...(wrapper === null ? {} : { wrapper }) };
}

/**
 * Win32 备用数据流（ADS）形态的路径前缀（op-005 / P0-2 配套）。
 *
 * `flow.json::$DATA` / `flow.json:stream` 里的 `$` 是**流名**而不是变量插值，
 * 但 `resolveShellToken` 看到 `$` 就判不可判定 → 会落到第 4 类告警放行。
 * 截断到第一个「非盘符」`:` 之后，路径部分是确定的字面量，可按第 2 类判。
 *
 * @param {string} raw
 * @returns {string | null}
 */
function adsPathPrefix(raw) {
  const text = String(raw);
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== ':') continue;
    // 盘符（`C:\…`）不算 ADS 分隔符。
    if (index === 1 && /[A-Za-z]/.test(text[0]) && /[\\/]/.test(text[2] ?? '')) continue;
    const prefix = text.slice(0, index);
    if (prefix === '' || /[$`]/.test(prefix)) return null;
    return prefix;
  }
  return null;
}

/**
 * 从 shell 工具参数提取命令与工作目录。
 *
 * 真机 `bash` / `pwsh` 的参数是 `command` + `workdir`；`script` / `cmd` 兼容其它宿主。
 * 相对路径的基准是 **`workdir ?? guard cwd`**（`baseDir = resolve(guardCwd, workdir ?? '.')`），
 * 否则在子目录里跑 shell 会把目标解析到错误的项目根（误放/误拒）。
 * @param {unknown} args
 * @returns {{ command: string | undefined, workdir: string | undefined }}
 */
export function extractShellCommand(args) {
  if (typeof args !== 'object' || args === null) return { command: undefined, workdir: undefined };
  const record = /** @type {Record<string, unknown>} */ (args);
  let command;
  for (const key of ['command', 'script', 'cmd']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') { command = value; break; }
  }
  const rawWorkdir = record.workdir;
  const workdir = typeof rawWorkdir === 'string' && rawWorkdir.trim() !== '' ? rawWorkdir.trim() : undefined;
  return { command, workdir };
}

/**
 * 读取 flow.json（同步、按 mtime/size 缓存）。
 * @param {string} cwd
 * @returns {{ ok: true, value: any } | { ok: false, reason: string }}
 */
function readFlow(cwd) {
  const path = join(cwd, OPENFEEL_DIR, 'flow.json');
  try {
    const stat = statSync(path);
    const cached = flowCache.get(path);
    if (cached !== undefined && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return { ok: true, value: cached.value };
    }
    const value = JSON.parse(readFileSync(path, 'utf8'));
    flowCache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, value });
    return { ok: true, value };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * 是否存在 general 模式的 in_progress 需求（允许无阶段直接改）。
 * @param {any} flow
 * @returns {boolean}
 */
function hasGeneralRequirement(flow) {
  const requirements = flow?.requirements;
  if (!Array.isArray(requirements)) return false;
  return requirements.some((requirement) => requirement
    && requirement.status === 'in_progress'
    && requirement.workflow_mode === 'general');
}

/** 活跃阶段（phase !== done）。 */
function activeStages(flow) {
  const stages = flow?.stages;
  if (typeof stages !== 'object' || stages === null) return [];
  return Object.entries(stages)
    .filter(([, stage]) => stage && stage.phase !== 'done')
    .map(([id, stage]) => ({ ...stage, id }));
}

/**
 * 活跃阶段相位摘要（审计/拒绝文案用）：`v1-stage=plan_review, v2-stage=exec_running`。
 * @param {Array<{ id?: string, phase?: string }>} active
 * @returns {string}
 */
function formatActivePhases(active) {
  return active
    .map((stage) => `${stage.id ?? '(unknown)'}=${stage.phase ?? '(unknown)'}`)
    .join(', ');
}

/**
 * 统一的目标判定（v1.5.11 D-126-02；plan §3.1⑤ 的纯重构）。
 *
 * 文件工具分支（`write`/`edit`/`str_replace_editor`/`apply_patch`）与 shell 分支
 * 共用**这一份**判定，保证「经 shell 绕道」与「直接写文件」得到完全相同的结论：
 * 受保护路径 → 未初始化/bootstrap → 内部路径早返回 → 研究闸 → 无阶段/chore/
 * doc-asset → 相位判定，逐行语义与重构前一致（零复制、零漂移）。
 *
 * 判定顺序里「受保护路径」必须在 `allInternal` 早返回与相位判定之前 —— 否则
 * `.openfeel/**` 任意相位可写会让 agent 手写 `chore.json` / `.preflight.json` 自提权。
 *
 * @param {{ t: (zh: string, en: string) => string, enforce: 'off'|'project'|'always', allowGeneral: boolean, bootstrapHinted: Set<string> }} context
 * @param {{ name: string, targets: string[], patchEntries?: Array<{ path: string, kind: string }> | null, resolvedCwd: string, normalizedCwd: string, cwdSource: string, audit?: boolean, auditExtra?: Record<string, unknown> }} request
 * @returns {{ decision: 'allow'|'deny', reason: string, message?: string }}
 */
function decideForTargets(context, request) {
  const { t, enforce, allowGeneral, bootstrapHinted } = context;
  const { name, targets, resolvedCwd, normalizedCwd, cwdSource } = request;
  const patchEntries = request.patchEntries ?? null;
  const recordAudit = (event) => {
    if (request.audit === false) return;
    recordGuardAudit(normalizedCwd, {
      tool: name,
      cwdSource,
      paths: targets,
      // v1.6.1 / R7：origin / delegationDepth 由调用方按 header 传入（无则空对象）。
      ...(request.auditExtra ?? {}),
      ...event,
    });
  };

  // 受保护路径（D-126-05）：guard 启用时始终拒绝（enforce=off 已提前返回）。
  // 位置要求见函数注释；这里是唯一入口，文件工具与 shell 都经过它。
  const protectedHits = targets
    .map((target) => matchProtectedPath(target, normalizedCwd))
    .filter((hit) => hit !== null);
  if (protectedHits.length > 0) {
    return { decision: 'deny', reason: 'protected', message: protectedDenialMessage(protectedHits, t) };
  }

  const initialized = isProjectWorkspace(resolvedCwd);
  if (!initialized) {
    if (enforce === 'always') {
      // P0-1 bootstrap 例外：空工作区 + 全部为「新增文件」→ 放行（最高风险等级不成立）。
      // apply_patch 额外要求全部 block 为 `*** Add File:`（Update/Delete/Move/混合一律从严）。
      // `.openfeel/**` 不适用：流程产物仍要求先 init（B8）。
      const allNew = targets.every((target) => !existsSync(target));
      const anyInternal = targets.some((target) => isUnderOpenFeel(target, normalizedCwd));
      const allInside = targets.every((target) => isUnderWorkspace(target, normalizedCwd));
      const addOnly = patchEntries === null || patchEntries.every((entry) => entry.kind === 'add');
      if (allNew && addOnly && !anyInternal && allInside) {
        if (!bootstrapHinted.has(normalizedCwd)) {
          bootstrapHinted.add(normalizedCwd);
          process.stderr.write(
            `${t(
              'OpenFeel 写入门禁：[bootstrap] 工作区尚未初始化，已放行本次新增文件；建议稍后运行 `openfeel init` 补账本。',
              'OpenFeel write guard: [bootstrap] workspace not initialized; this new-file write was allowed. Run `openfeel init` later to record it.',
            )}\n`,
          );
        }
        return { decision: 'allow', reason: 'bootstrap' };
      }
      return {
        decision: 'deny',
        reason: 'not-initialized',
        message: t(
          'OpenFeel 写入门禁：当前工作区尚未初始化 OpenFeel（无 `.openfeel/`）。请先运行 `openfeel init` 并建立需求/阶段；或让用户把 profile 的 `enforce` 改为 `project` / `off`。',
          'OpenFeel write guard: this workspace is not OpenFeel-initialized (no `.openfeel/`). Run `openfeel init` and create a requirement/stage first; or ask the user to set `enforce` to `project` / `off`.',
        ),
      };
    }
    return { decision: 'allow', reason: 'not-initialized' };
  }

  const allInternal = targets.every((target) => isUnderOpenFeel(target, normalizedCwd));
  if (allInternal) return { decision: 'allow', reason: 'internal' };

  const flow = readFlow(resolvedCwd);
  if (!flow.ok) {
    return {
      decision: 'deny',
      reason: 'flow-unreadable',
      message: t(
        `OpenFeel 写入门禁：无法读取 .openfeel/flow.json（${flow.reason}）。请运行 feel_verify action=health。`,
        `OpenFeel write guard: cannot read .openfeel/flow.json (${flow.reason}). Run feel_verify action=health.`,
      ),
    };
  }

  const active = activeStages(flow.value);
  // v1.5.2 入口闸：研究/方案产物（docs/research/**）是阶段交付物，无活跃阶段时不得写入；
  // chore 也不能绕过（在下方 chore 放行之前判定）。
  if (active.length === 0 && targets.some((target) => isResearchArtifactPath(target, normalizedCwd))) {
    recordAudit({ event: 'guard_deny', reason: 'research-needs-stage', phase: 'done' });
    return {
      decision: 'deny',
      reason: 'research-needs-stage',
      message: t(
        'OpenFeel 写入门禁：研究/方案产物（docs/research/**）要求有开启的阶段。请先按当前小版本开一个阶段（保持 exec_running），再 feel_req add → claim 建需求并写调研/方案。纯只读问答无需落盘。',
        'OpenFeel write guard: research/proposal artifacts (docs/research/**) require an open stage. Open a stage for the current minor version (keep it in exec_running), then feel_req add → claim before writing. Pure read-only Q&A needs no file.',
      ),
    };
  }
  if (active.length === 0) {
    if (allowGeneral && hasGeneralRequirement(flow.value)) return { decision: 'allow', reason: 'general' };
    // v1.4.0 chore 通道：仅在**无活跃阶段**时生效；受保护路径已在上方拒绝。
    // v1.5.11 / D-126-03 收窄：chore 窗口**默认不放行源码**（doc/asset 本来就不需要
    // chore）。只有人类以 `openfeel chore --source "<说明>"` 开启、且 chore.json 写了
    // `source_allowed: true` 时才放行源码；旧记录缺该字段一律视为未授权。
    const activeChore = readActiveChore(normalizedCwd);
    if (activeChore !== null) {
      const sourceAllowed = activeChore.source_allowed === true;
      if (sourceAllowed || targets.every((target) => isExemptPath(target, normalizedCwd))) {
        recordAudit({ reason: 'chore', phase: 'done' });
        return { decision: 'allow', reason: 'chore' };
      }
      recordAudit({ event: 'guard_deny', reason: 'chore-source', phase: 'done' });
      return {
        decision: 'deny',
        reason: 'chore-source',
        message: t(
          'OpenFeel 写入门禁：当前 chore 窗口未授予源码写入（默认只放行 doc/静态资源）。需要改源码时，请由人类在外部终端执行 `openfeel chore --source "<说明>"` 开启窗口；或按当前小版本开一个阶段并保持 exec_running。',
          'OpenFeel write guard: this chore window does not allow source writes (the default window covers docs/static assets only). To change source, ask the human to run `openfeel chore --source "<note>"` from an external terminal, or open a stage for the current minor version and keep it in exec_running.',
        ),
      };
    }
    // P0-4/v1.4.0：doc/note 与静态展示资源不要求活跃阶段（收口后仍可写）；混合目标从严。
    if (targets.every((target) => isExemptPath(target, normalizedCwd))) {
      recordAudit({ reason: 'doc-asset', phase: 'done' });
      return { decision: 'allow', reason: 'doc-asset' };
    }
    return {
      decision: 'deny',
      reason: 'no-stage',
      message: t(
        'OpenFeel 写入门禁：无活跃阶段，不能修改源码/文档（当前没有开启的阶段）。默认按当前小版本开一个阶段并保持 exec_running（feel_stage add stage=<vX.Y.Z-stage-N>），再在该版本下建需求推进；需求完成不要求关闭阶段。只改 doc/静态资源的微变更可由人类在外部终端 `openfeel chore "<说明>"` 开启；改源码必须由人类用 `openfeel chore --source "<说明>"`。',
        'OpenFeel write guard: no active stage (no open stage), so source/docs are read-only. Open a stage for the current minor version and keep it in exec_running (feel_stage add stage=<vX.Y.Z-stage-N>), then add requirements under that version; requirement completion does not require closing the stage. For docs/static-asset-only micro-changes the human can run `openfeel chore "<note>"` from an external terminal; source changes require `openfeel chore --source "<note>"`.',
      ),
    };
  }

  if (active.some((stage) => stage.phase === 'exec_running')) return { decision: 'allow', reason: 'exec-running' };
  // v1.6.1 / REQ-062 A62.1：审后相位（review_passed / test_passed）允许写文档与测试夹具，
  // **源码仍拒**。判据单点 = isDocAssetWritePath（夹具/根 md/docs/**），不在这里散落名单。
  const docWritePhase = active.some((stage) => DOC_WRITE_PHASES.includes(stage.phase));
  if (docWritePhase && targets.every((target) => isDocAssetWritePath(target, normalizedCwd))) {
    recordAudit({ reason: 'doc-asset-phase', phase: formatActivePhases(active) });
    return { decision: 'allow', reason: 'doc-asset-phase' };
  }
  // P0-4/v1.4.0：其余非 exec 相位仍允许 doc/note 与静态展示资源（研究记录、设计文档、UI 资源等）；源码仍严格。
  if (targets.every((target) => isExemptPath(target, normalizedCwd))) {
    recordAudit({ reason: 'doc-asset', phase: formatActivePhases(active) });
    return { decision: 'allow', reason: 'doc-asset' };
  }

  return {
    decision: 'deny',
    reason: 'phase',
    message: t(
      `OpenFeel 写入门禁：活跃阶段当前不在 exec_running（${formatActivePhases(active)}），且目标不是文档/测试夹具，不能修改源码/文档。文档与测试夹具可在 review_passed / test_passed 写；改源码请先 feel_flow action=advance 推进到 exec_running。`,
      `OpenFeel write guard: active stage(s) are not in exec_running (${formatActivePhases(active)}) and the targets are not docs/test fixtures, so source is read-only. Docs and test fixtures may be written in review_passed / test_passed; advance to exec_running with feel_flow action=advance to change source.`,
    ),
  };
}

/**
 * 整树写（git `reset --hard` / `stash pop` / `clean` / `commit` …）是否被允许：
 * **必须**存在 `exec_running` 阶段（与文件工具的源码写门槛一致）。
 * 未初始化工作区沿用 `enforce` 语义（`always` 下 fail-closed）。
 * @param {string} resolvedCwd
 * @param {'off'|'project'|'always'} enforce
 * @param {string[]} [phases] 放行的相位（缺省 `['exec_running']`；`git commit` 额外允许
 *   `review_passed` / `test_passed` / `archiving`）
 * @returns {boolean}
 */
function allowsWholeTreeWrite(resolvedCwd, enforce, phases = ['exec_running']) {
  if (!isProjectWorkspace(resolvedCwd)) return enforce !== 'always';
  const flow = readFlow(resolvedCwd);
  if (!flow.ok) return false;
  const allowed = new Set(phases);
  return activeStages(flow.value).some((stage) => allowed.has(stage.phase));
}

/**
 * `.openfeel/**` 是否有未提交差异（op-005 / P1-2；op-006 / P1-1 补未跟踪）。
 *
 * 整树 git 写（`checkout -- .` / `reset --hard` / `stash pop` / `clean -fdx`）
 * 会把 `.openfeel/flow.json`、`chore.json`、`guard-audit.jsonl` 一起覆盖，
 * 「受保护路径任意相位硬拒」就形同虚设。执行整树写前要求该目录干净。
 *
 * **未跟踪文件**（op-006）：`git diff` 系列看不到它们，而 `checkpoints/`、
 * 新 plan 目录、`chore.json` 恰恰常常是未跟踪的 —— `git clean -fdx` 会直接删掉。
 * 所以对**会删未跟踪文件**的整树写（`git clean`、`stash -u`）追加
 * `git ls-files --others --exclude-standard -- .openfeel`：非空即 dirty。
 * 带了 `-x`/`-X`（连 ignored 一起删）时还要看**证据文件是否存在**：
 * `log/guard-audit.jsonl` 与 `chore.json` 本身被 .gitignore 忽略，
 * `git ls-files --exclude-standard` 看不见它们，但 `clean -fdx` 会删掉。
 * `checkout`/`reset` **不动**未跟踪文件，不套这两条（否则会把正常工作流误拒）。
 *
 * 返回 `true` = 有差异（拒绝）；`false` = 干净；`null` = 无法判定
 * （不是 git 仓库 / 无 HEAD / git 不可用 → 按「无证据」放行，保持旧行为）。
 *
 * @param {string} resolvedCwd
 * @param {{ includeUntracked?: boolean, includeIgnoredEvidence?: boolean }} [options]
 * @returns {boolean | null}
 */
function openfeelTreeDirty(resolvedCwd, options = {}) {
  const run = (args, capture = false) => {
    try {
      const stdout = execFileSync('git', args, {
        cwd: resolvedCwd,
        stdio: capture ? ['ignore', 'pipe', 'ignore'] : 'ignore',
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
      });
      return { status: 0, stdout: typeof stdout === 'string' ? stdout : '' };
    } catch (error) {
      const status = error !== null && typeof error === 'object' && Number.isInteger(error.status)
        ? error.status
        : null;
      return { status, stdout: '' };
    }
  };
  // 先确认「是 git 仓库且有 HEAD」：非仓库目录里 `git diff` 会退化成
  // `--no-index` 模式并以 1 退出（会被误读成「有差异」）。
  if (run(['rev-parse', '--git-dir']).status !== 0) return null;
  if (run(['rev-parse', '--verify', '--quiet', 'HEAD']).status !== 0) return null;
  const head = run(['diff', '--quiet', 'HEAD', '--', OPENFEEL_DIR]).status;
  if (head === 1) return true;
  if (head !== 0) return null;
  const cached = run(['diff', '--cached', '--quiet', '--', OPENFEEL_DIR]).status;
  if (cached === 1) return true;
  if (cached !== 0) return null;
  if (options.includeUntracked === true) {
    // 未跟踪且**未被 .gitignore 忽略**的 `.openfeel/**`（checkpoints / 新 plan /
    // 手写 chore.json 等）会被 `git clean` 删掉 → 同样算 dirty。
    const others = run(['ls-files', '--others', '--exclude-standard', '--', OPENFEEL_DIR], true);
    if (others.status !== 0) return null;
    if (others.stdout.trim() !== '') return true;
  }
  if (options.includeIgnoredEvidence === true) {
    // `clean -x` 连 ignored 一起删：审计证据与 chore 窗口是「被忽略但绝不能删」的
    // 两类文件，直接看存在性（`git ls-files` 默认看不见它们）。
    for (const relative of [join('log', 'guard-audit.jsonl'), 'chore.json']) {
      if (existsSync(join(resolvedCwd, OPENFEEL_DIR, relative))) return true;
    }
  }
  return false;
}

/**
 * 「单条纯书账 commit」的**命令文本**硬条件（v1.5.12 / stage-127 C.2）。
 *
 * **必须对原始 command 判定，不得先 `maskQuoted`**：
 * - 单语句（`;` / `&&` / `||` / 换行都被 `splitShellStatements` 切开）；
 * - 无重定向（`git commit -m x > src/x.ts` 会真写源码）；
 * - 原始字符串不含 `$(` 与反引号 —— 双引号内的 `$()` 在 bash 里是**真替换、会真执行**，
 *   不能因为它在引号里就放过。**已知代价**：单引号内的 `$(` / 反引号也会被误拒
 *   （`git commit -m 'fix $(x)'`）—— 接受，改用双引号或去掉即可；绝不为了少误拒
 *   而漏检真执行形态。
 * - 裸 `;` / `|` / `&`：在**掩码后**的文本上判（引号内的 `"a; b"` 不拆语句，属正向边界）。
 * - v1.5.12 / stage-127 op-004（P0）：**进程替换** `<(...)` / `>(...)` 会真执行内层命令
 *   （`git commit -m x < <(rm -rf src)` 七条件全过且真建了文件）；输入重定向 `< file`
 *   同样不是纯书账需要的东西，只放行 `< /dev/null`。两者都按掩码文本判（引号内是字面量）。
 * @param {string} command
 * @returns {boolean}
 */
function isSingleSimpleCommit(command) {
  const text = String(command);
  if (splitShellStatements(text).length !== 1) return false;
  if (scanShellRedirections(text).targets.length !== 0) return false;
  if (/\$\(/.test(text)) return false;
  if (text.includes('`')) return false;
  const masked = maskQuoted(text);
  if (/[;|&]/.test(masked)) return false;
  if (hasUnsafeInputRedirect(masked)) return false;
  return true;
}

/**
 * 掩码文本里是否有「进程替换 / 非 `/dev/null` 输入重定向」（v1.5.12 / stage-127 op-004 P0）。
 *
 * 覆盖：`<(...)` / `>(...)`、`<<` 与 `<<<`（heredoc / herestring）、`< file`、`0<file`、
 * `2< file`。只放行 `</dev/null`（Git Bash 下的空设备）。掩码已把引号内容变成空格，
 * 所以 `git commit -m "a < b"` 不会被误拒。
 * @param {string} masked
 * @returns {boolean}
 */
function hasUnsafeInputRedirect(masked) {
  for (let index = 0; index < masked.length; index += 1) {
    if (masked[index] !== '<') continue;
    const next = masked[index + 1];
    if (next === '(' || next === '<') return true; // 进程替换 / heredoc-herestring
    let cursor = index + 1;
    while (cursor < masked.length && /\s/.test(masked[cursor])) cursor += 1;
    let target = '';
    while (cursor < masked.length && !/[\s;&|<>]/.test(masked[cursor])) {
      target += masked[cursor];
      cursor += 1;
    }
    if (target === '') return true; // `<&3` / 悬空重定向
    if (target.toLowerCase() !== '/dev/null') return true;
    index = cursor - 1;
  }
  return false;
}

/**
 * 是否为**直接** git 调用（v1.5.12 / stage-127 C.2 / v4-P0③）。
 *
 * 以 `git` 开头（`/^git(\s|$)/`）且没有 `bash -c` / `pwsh -Command` 之类外层 wrapper。
 * **凡来自 nested wrapper 的分类结果一律不放行**：内层语句分隔 / 替换藏在 wrapper
 * 字符串里，无法用同一条 `isSingleSimpleCommit` 判定。
 * @param {string} command
 * @returns {boolean}
 */
function isDirectGitInvocation(command) {
  const text = String(command).trim();
  if (!/^git(\s|$)/.test(text)) return false;
  return extractWrapperPayload(text) === null;
}

/**
 * 「纯书账」待提交路径集（v1.5.12 / stage-127 C.3）。
 *
 * 用 `git status --porcelain=v1 -z --untracked-files=all` 而不是 `git diff HEAD`：
 * - porcelain 的 `X` 位能看见 **staged-only**（`git add src/x.ts` 后
 *   `git restore -W -s HEAD src/x.ts` 可让 worktree 干净、`diff HEAD` 看不到）；
 * - `??` 覆盖未跟踪；`X`/`Y` 两个位置全覆盖。
 * `-z` 关闭引号 + `core.quotePath=false` 双保险。
 *
 * v1.5.12 / stage-127 op-004（P1-2 / P2-1）：
 * - `R`/`C` 条目的**新旧路径都参与** offender 判定。只取新路径时
 *   `git mv src/a.ts .openfeel/a.ts` 会被判纯书账放行，而 HEAD 里 `src/a.ts` 被删。
 * - 判定必须对**实际生效仓库**做：`workdir` 可能指向被外层 `.gitignore` 忽略的嵌套
 *   仓库（外层判干净、实际提交进 nested）。生效仓库根 ≠ 项目工作区 → 拒绝。
 *
 * @param {string} resolvedCwd 会话工作区（项目根）
 * @param {string} baseDir shell 的相对路径基准（`resolvedCwd + workdir`）
 * @returns {{ ok: true, offenders: string[] } | { ok: false, offenders: string[], repoMismatch?: boolean, repoRoot?: string } | null}
 *   `null` = 无法判定（非仓库 / 无 HEAD / status 失败）→ 调用方拒绝。
 */
function inspectCommitBookkeeping(resolvedCwd, baseDir = resolvedCwd) {
  const run = (args, capture = false) => {
    try {
      const stdout = execFileSync('git', args, {
        cwd: resolvedCwd,
        stdio: capture ? ['ignore', 'pipe', 'ignore'] : 'ignore',
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
      });
      return { status: 0, stdout: typeof stdout === 'string' ? stdout : '' };
    } catch (error) {
      const status = error !== null && typeof error === 'object' && Number.isInteger(error.status)
        ? error.status
        : null;
      return { status, stdout: '' };
    }
  };
  /** 某个目录实际生效的仓库根（跟随 workdir / 嵌套仓库）。 */
  const toplevelOf = (dir) => {
    const result = run(['-C', dir, 'rev-parse', '--show-toplevel'], true);
    if (result.status !== 0) return null;
    const text = result.stdout.trim();
    if (text === '') return null;
    return normalizeTarget(dir, text);
  };
  const repoRoot = toplevelOf(baseDir);
  if (repoRoot === null) return null;
  const projectRoot = normalizeTarget(resolvedCwd, '.');
  if (repoRoot !== projectRoot) {
    // workdir 落在另一个仓库（常见：被外层 .gitignore 忽略的嵌套仓库）→ 不书账。
    return { ok: false, offenders: [], repoMismatch: true, repoRoot };
  }
  // 非仓库目录里 `git status` 会失败（不同于 `git diff` 退化成 --no-index）→ null。
  if (run(['rev-parse', '--git-dir']).status !== 0) return null;
  if (run(['rev-parse', '--verify', '--quiet', 'HEAD']).status !== 0) return null;
  const status = run(['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all'], true);
  if (status.status !== 0) return null;

  const entries = status.stdout.split('\0');
  const paths = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry === '') continue;
    // `XY <path>`：`-z` 下没有引号，但格式异常一律按「不可判定」拒绝。
    if (entry.length < 4) return null;
    const xy = entry.slice(0, 2);
    const path = entry.slice(3);
    if (path === '') return null;
    // `R`/`C`：下一项是**原路径**；新旧路径**都算**（旧路径可能正是被搬走的源码）。
    if (xy[0] === 'R' || xy[0] === 'C') {
      const original = entries[index + 1];
      index += 1;
      if (typeof original === 'string' && original !== '') paths.push(original);
    }
    paths.push(path);
  }
  // 空集合 = 交给 git 报 nothing to commit（不是放行写源码的理由）。
  const offenders = paths.filter((path) => path !== OPENFEEL_DIR && !path.startsWith(`${OPENFEEL_DIR}/`));
  return { ok: offenders.length === 0, offenders };
}

/* ────────────────── 第 4 类写特征（v1.8.0 / REQ-077 B3a） ────────────────── */

/**
 * 第 4 类（`undecidable`）里「看起来会写」的特征词（REQ-077 B3a）。
 *
 * **REQ-080 口径（取代 B3a 的「纯读静默」）**：审计是安全账本，第 4 类一律落
 * `guard_shell_unresolved`（warn）；降噪的唯一合法对象是**人可见的 stderr**。
 * 因此本名单只回答「这条判不了的命令值不值得打扰用户」：
 * - 命中 → 落审计 + 写 stderr；
 * - 未命中 → 仍落审计，但**不写 stderr**（纯读形态不打扰人）。
 *
 * 反面教训：B3a 曾用「未命中 → `recordDecision('allow',{reason:'shell-undecidable-silent'})
 * 并提前 return`」吞掉整条审计，等于用删记录换指标，已由 REQ-080 撤销。
 *
 * 保守原则：拿不准就**加**（多一条 stderr 无伤），绝不把写类命令静默掉。
 * `deny` 与文件写入（write/edit）的审计与此无关，一条不少。
 */
export const UNDECIDABLE_WRITE_HINTS = Object.freeze({
  /** 命令词：只有出现在分隔符之后才算（避免 `perl` 里的 `rm` 之类子串误判）。 */
  commands: Object.freeze([
    'rm', 'rmdir', 'rd', 'del', 'erase', 'mv', 'move', 'cp', 'copy',
    'mkdir', 'md', 'touch', 'sudo', 'chmod', 'chown', 'tee', 'dd', 'truncate',
    'ln', 'patch', 'install', 'tar', 'unzip', '7z', 'expand', 'expand-archive',
    'pip', 'pip3', 'apt', 'apt-get', 'brew', 'choco', 'winget', 'scoop',
  ]),
  /** PowerShell cmdlet / 参数：子串命中即算写（`Remove-Item` 等大小写不敏感）。 */
  cmdlets: Object.freeze([
    'remove-item', 'move-item', 'copy-item', 'rename-item', 'new-item',
    'set-content', 'add-content', 'clear-content', 'set-item', 'out-file',
    'tee-object', 'start-process', '-outfile', '-destination',
  ]),
  /** 系统目录（写到这里一定是 mutation）。 */
  systemDirs: Object.freeze([
    '\\windows\\', '\\program files', '\\programdata\\',
    '/etc/', '/usr/', '/bin/', '/sbin/', '/var/log/', '/opt/',
  ]),
  /**
   * 解释器 / 命令运行器（REQ-077 T2）：执行脚本或内联代码即可落盘。
   *
   * 为什么单列：`python s.py` / `node root.mjs` 这类命令的**脚本内容不可见**
   * （分类为 undecidable），但执行后真的会写文件。若只按「命令词」判写特征，
   * 它们会被静默 allow、0 行审计 —— 那是本批自己引入的审计盲区。
   */
  interpreters: Object.freeze([
    'python', 'python3', 'py', 'node', 'deno', 'bun',
    'sh', 'bash', 'zsh', 'pwsh', 'powershell', 'npx', 'uvx',
  ]),
  /** 内联代码开关：出现即视为「执行代码」（脚本路径不可见也一样会写）。 */
  inlineFlags: Object.freeze(['-e', '-c', '--eval', '-m', '-command']),
});

/** 命令词预编译（模块加载时一次，运行时零分配）。 */
const UNDECIDABLE_COMMAND_PATTERNS = UNDECIDABLE_WRITE_HINTS.commands.map(
  (word) => new RegExp(`(?:^|[\\s;&|(){}])${word}(?=$|[\\s;&|(){}])`),
);

/** `git` 的写类子命令（只读子命令不在内：`git status` / `git log` 必须为 false）。 */
const UNDECIDABLE_GIT_WRITE_PATTERN = /(?:^|[\s;&|(){}])git\s+(?:reset|clean|checkout|restore|stash|apply|merge|rebase|pull|push|branch|tag|config|rm|mv|add|commit)\b/;

/** 解释器集合与内联代码开关（预编译，避免每条命令重建 Set）。 */
const UNDECIDABLE_INTERPRETERS = new Set(UNDECIDABLE_WRITE_HINTS.interpreters);
const UNDECIDABLE_INLINE_FLAGS = new Set(UNDECIDABLE_WRITE_HINTS.inlineFlags);

/**
 * 把 shell 命令切成 token（`;` `&` `|` 与括号作为段分隔符）。
 *
 * 只服务于「解释器 + 脚本/内联代码」判定，不追求 shell 解析器级保真：
 * 引号内文本整体保留成一个 token，并带 `quoted` 标记 —— 解释器**名字**必须来自
 * 非引号 token（否则 `Select-String -Pattern 'node'` 会被误判成执行 node）。
 *
 * @param {string} command
 * @returns {Array<{ value: string, quoted: boolean } | '|SEP|'>}
 */
function tokenizeShellCommand(command) {
  /** @type {Array<{ value: string, quoted: boolean } | '|SEP|'>} */
  const tokens = [];
  let current = '';
  let quoted = false;
  let quote = '';
  const flush = () => {
    if (current !== '') {
      tokens.push({ value: current, quoted });
      current = '';
      quoted = false;
    }
  };
  for (const char of command) {
    if (quote !== '') {
      if (char === quote) quote = '';
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      quoted = true;
      continue;
    }
    if (/\s/.test(char)) {
      flush();
      continue;
    }
    if (char === ';' || char === '&' || char === '|' || char === '(' || char === ')') {
      flush();
      tokens.push('|SEP|');
      continue;
    }
    current += char;
  }
  flush();
  return tokens;
}

/**
 * 去掉引号内文本（仅供「命令词 / cmdlet / 系统目录 / git 子命令」这些按文本
 * 匹配的写特征使用）：`Select-String -Pattern 'git commit'` / `-Pattern 'node'`
 * 不该把纯读命令变成写特征。解释器判定另走 token（保留 `quoted` 标记）。
 *
 * @param {string} command
 * @returns {string}
 */
function stripQuotedSegments(command) {
  return command.replace(/"[^"]*"|'[^']*'/g, "''");
}

/**
 * v1.6.8 / REQ-092 D2：解释器写特征只认**命令位**。
 *
 * 从分隔段的段首出发：跳过前导 `VAR=value` 赋值，再跳过包装器
 * （`sudo` / `env` / `nohup` / `time` / `command` / `exec` / `builtin` / `doas`，复用
 * `SHELL_WRAPPER_COMMANDS`）及其 `-` 旗标与后续赋值，看第一个剩下的非引号 token 是否
 * ∈ `UNDECIDABLE_INTERPRETERS`。参数位裸词（`grep node README.md`、
 * `Select-String -Pattern node file`、`Get-Content node`）不再被当作解释器。
 *
 * @param {Array<{ value: string, quoted: boolean }>} tokens 单个分隔段的 token（已小写）
 * @returns {number} 命令位解释器的 token 下标；不是解释器命令位 → -1
 */
function interpreterCommandIndex(tokens) {
  let index = 0;
  for (;;) {
    while (index < tokens.length
      && !tokens[index].quoted
      && /^[a-z_][a-z0-9_]*=/.test(tokens[index].value)) {
      index += 1;
    }
    if (index >= tokens.length) return -1;
    if (tokens[index].quoted) return -1;
    if (UNDECIDABLE_INTERPRETERS.has(tokens[index].value)) return index;
    if (!SHELL_WRAPPER_COMMANDS.has(commandNameOf(tokens[index].value))) return -1;
    // 包装器前缀：跳过其 flag 与后续赋值（`sudo -E FOO=1 node …` / `env -i FOO=1 node …`）。
    index += 1;
    while (index < tokens.length) {
      const next = tokens[index];
      if (next.quoted) return -1;
      if (next.value.startsWith('-')) { index += 1; continue; }
      if (/^[a-z_][a-z0-9_]*=/.test(next.value)) { index += 1; continue; }
      break;
    }
  }
}

/**
 * 解释器执行脚本 / 内联代码 → 写特征（REQ-077 T2）。
 *
 * 判定规则（按段扫描，`&&` / `;` / `|` 之后重新开始）：
 * 1. 段内出现**未被引号包住**的解释器 token；
 * 2. 其后的参数里出现 `-e` / `-c` / `--eval` / `-m` / `-Command`（或 `--eval=`）→ 写特征；
 * 3. 否则出现第一个**非 flag 位置参数**（脚本路径 / 包名）→ 写特征；
 * 4. 例外一：`node --check <file>` 只做语法解析、**不执行**脚本 → 不算写特征；
 * 5. 例外二：`node <...>/bin/openfeel.js` 与 `npx openfeel` —— 写动词已由上游
 *    `matchOpenFeelWrite` 拦截（`openfeel` 写子命令走 deny），这里不再算 undecidable 写特征，
 *    避免把 `node bin/openfeel.js flow status` 这类纯读诊断重新变成 warn。
 *
 * @param {string} text 已小写化的整条命令
 * @returns {boolean}
 */
function hasInterpreterWriteHint(text) {
  /** @type {Array<Array<{ value: string, quoted: boolean }>>} */
  let segment = [];
  const segments = [segment];
  for (const token of tokenizeShellCommand(text)) {
    if (token === '|SEP|') {
      segment = [];
      segments.push(segment);
      continue;
    }
    segment.push(token);
  }
  for (const tokens of segments) {
    // v1.6.8 / REQ-092 D2：只认命令位（参数位裸词 `node` / `python` 不算解释器执行）。
    const index = interpreterCommandIndex(tokens);
    if (index === -1) continue;
    const interpreter = tokens[index].value;
    const args = tokens.slice(index + 1);
    if (args.some((token) => UNDECIDABLE_INLINE_FLAGS.has(token.value) || token.value.startsWith('--eval='))) {
      return true;
    }
    // `node --check x.js`：只解析不执行（连副作用都没有）→ 不是写特征。
    if (interpreter === 'node' && args.some((token) => token.value === '--check')) continue;
    const positional = args.find((token) => !token.value.startsWith('-'));
    if (positional === undefined) continue;
    // 例外二（见函数注释）：openfeel 自己的写动词由上游 deny 通道负责。
    if (interpreter === 'node' && /bin[\\/]openfeel\.js$/i.test(positional.value)) continue;
    if (interpreter === 'npx' && positional.value === 'openfeel') continue;
    return true;
  }
  return false;
}

/** `Out-File` 的已知开关参数（不消费下一个 token）。 */
const OUT_FILE_SWITCH_PARAMS = new Set([
  'append', 'force', 'noclobber', 'whatif', 'confirm', 'verbose', 'debug',
  'nonewline', 'passthru', 'asbytestream',
]);

/** `Out-File` 的已知取值参数（消费下一个 token，不是目标路径）。 */
const OUT_FILE_VALUE_PARAMS = new Set(['encoding', 'width', 'inputobject']);

/**
 * v1.6.8 / REQ-092 D3：`Out-File` 的目标感知写特征。
 *
 * 仅当 `out-file` 位于命令位（分隔段段首，允许前导 `VAR=value` 赋值）时解析其目标：
 * - 具名目标 `-FilePath` / `-Path` / `-LiteralPath`（支持 `-FilePath NUL`、`-FilePath:NUL`）；
 * - 首个/全部位置参数（`Out-File NUL` / `Out-File $null` / `Out-File -Append NUL`）；
 * - 目标去引号/小写后 ∈ `SHELL_NULL_TARGETS`（`nul` / `$null` / `/dev/null` / `con` …）
 *   且**不存在任何真实目标** → 不算写特征（返回 false）；
 * - `Out-File out.txt` / `Out-File NUL out.txt` / 无目标 / 未知参数 / 多目标歧义 → true（保守）。
 * `-OutFile`（下载工具参数）不在放宽范围，由通用 cmdlets 子串规则保持 true。
 *
 * @param {string} patternText 已去引号（`''`）的小写命令文本
 * @returns {boolean}
 */
function hasOutFileWriteHint(patternText) {
  /** @type {Array<Array<{ value: string, quoted: boolean }>>} */
  const segments = [];
  let segment = [];
  for (const token of tokenizeShellCommand(patternText)) {
    if (token === '|SEP|') {
      segments.push(segment);
      segment = [];
      continue;
    }
    segment.push(token);
  }
  segments.push(segment);
  for (const tokens of segments) {
    let start = 0;
    while (start < tokens.length
      && !tokens[start].quoted
      && /^[a-z_][a-z0-9_]*=/.test(tokens[start].value)) {
      start += 1;
    }
    if (start >= tokens.length) continue;
    if (tokens[start].quoted || tokens[start].value !== 'out-file') continue;
    const targets = [];
    let ambiguous = false;
    for (let index = start + 1; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (token.quoted) {
        // stripQuotedSegments 已把引号内容抹成 `''`（空 token 不产出）：拿不到目标值 → 保守算写。
        ambiguous = true;
        continue;
      }
      const value = token.value;
      if (value.startsWith('-') && value.length > 1) {
        const colon = value.indexOf(':');
        const name = colon === -1 ? value.slice(1) : value.slice(1, colon);
        let paramValue = colon === -1 ? undefined : value.slice(colon + 1);
        if (name === 'filepath' || name === 'path' || name === 'literalpath') {
          if (paramValue === undefined) {
            const next = tokens[index + 1];
            if (next === undefined || next.quoted) {
              ambiguous = true;
              continue;
            }
            paramValue = next.value;
            index += 1;
          }
          targets.push(paramValue);
          continue;
        }
        if (OUT_FILE_SWITCH_PARAMS.has(name)) continue;
        if (OUT_FILE_VALUE_PARAMS.has(name)) {
          if (paramValue === undefined) index += 1;
          continue;
        }
        // 未知参数（含 `-outfile` 之外的其它写法）保守算写。
        ambiguous = true;
        continue;
      }
      targets.push(value);
    }
    if (ambiguous) return true;
    if (targets.length === 0) return true; // 无目标 / 缺失目标：保守算写
    if (targets.some((target) => !SHELL_NULL_TARGETS.has(String(target).trim().toLowerCase()))) return true;
  }
  return false;
}


/**
 * 判定一条**无法静态判定**的 shell 命令是否带写特征（REQ-077 B3a 的纯函数）。
 *
 * REQ-080 起职责**只剩一个**：决定第 4 类要不要写那行 stderr（打不打扰人）。
 * 它**不**决定 allow/deny，也**不**决定是否落审计 —— 审计（`guard_shell_unresolved`）
 * 对第 4 类无条件落盘，是安全账本。测试钉死矩阵：只读命令（`Get-Content` /
 * `Select-String` / `git status`）必须 false，`Remove-Item` / `rm -rf` / `> C:\x`
 * 必须 true。
 *
 * @param {string} command
 * @returns {boolean}
 */
export function hasWriteHint(command) {
  if (typeof command !== 'string' || command.trim() === '') return false;
  const text = command.toLowerCase();
  // 唯一例外（REQ-077 T2）：openfeel 自身入口脚本先剔除 —— 它的写动词由上游
  // `matchOpenFeelWrite` 走 deny 通道；若保留在文本里，`/bin/` 系统目录规则会把
  // `node ./bin/openfeel.js flow status` 误判成写特征（纯读诊断被重新变 warn）。
  const hintText = text
    .replace(/(?:^|[\s;&|(){}])node\s+\S*bin[\\/]openfeel\.js\b/g, ' ')
    .replace(/(?:^|[\s;&|(){}])npx\s+(?:--\S+\s+)*openfeel\b/g, ' ');
  // 引号内文本不参与「命令词」匹配（`-Pattern 'node'` / `'git commit'` 是纯读参数）。
  const patternText = stripQuotedSegments(hintText);
  // 句柄复制 / 空设备重定向不是落盘写：`2>&1`、`>&2`、`> $null`、`> NUL`、`> /dev/null`。
  const redirects = patternText
    .replace(/(?:^|[\s;&|(){}])[0-9]?\s*>\s*(?:\$null|nul|\/dev\/null)\b/g, ' ')
    .replace(/2\s*>&\s*1/g, ' ')
    .replace(/\s*>&\s*2/g, ' ');
  // `>` / `>>` 落盘重定向（排除 `->`、`=>`、`>=`、`>>&` 等非重定向形态）。
  if (/(^|[^&<>=!-])>>?(?![&=])/.test(redirects)) return true;
  const padded = ` ${patternText} `;
  for (const word of UNDECIDABLE_WRITE_HINTS.cmdlets) {
    // v1.6.8 / REQ-092 D3：`out-file` 改为目标感知（空设备目标不算写特征）；`-outfile`
    // 等下载工具参数仍走通用子串规则保持 true。
    if (word === 'out-file') continue;
    if (padded.includes(word)) return true;
  }
  if (hasOutFileWriteHint(patternText)) return true;
  for (const dir of UNDECIDABLE_WRITE_HINTS.systemDirs) {
    if (padded.includes(dir)) return true;
  }
  for (const pattern of UNDECIDABLE_COMMAND_PATTERNS) {
    if (pattern.test(patternText)) return true;
  }
  if (UNDECIDABLE_GIT_WRITE_PATTERN.test(patternText)) return true;
  // 解释器 + 脚本/内联代码（REQ-077 T2）：脚本内容不可见，但执行即可能落盘 → 保留审计。
  if (hasInterpreterWriteHint(hintText)) return true;
  return false;
}

/**
 * 生成守卫。
 *
 * @param {object} options
 * @param {'off'|'project'|'always'} [options.enforce]
 * @param {string[]} [options.mutatingTools]
 * @param {boolean} [options.allowGeneral]
 * @param {'zh-CN'|'en'} [options.language]
 * @param {string} [options.cwd] 无会话时的兜底目录（通常为 config.cwd）
 * @param {'strict'|'warn'|'off'} [options.shellGate]
 *   shell 门禁档位。缺省读 `OPENFEEL_SHELL_GATE`（环境变量优先，作逃生阀）；两者都没有 =
 *   默认组合（1/2 类拒、4 类告警）。**只影响 shell 分支**，不影响文件工具。
 * @returns {(execution: { name?: string, arguments?: unknown, agent?: { session?: { header?: { cwd?: string } } } }) => string | undefined}
 */
export function createOpenFeelGuard(options = {}) {
  const enforce = options.enforce === 'off' || options.enforce === 'project' || options.enforce === 'always'
    ? options.enforce
    : 'always';
  const mutating = new Set(Array.isArray(options.mutatingTools) && options.mutatingTools.length > 0
    ? options.mutatingTools
    : DEFAULT_MUTATING_TOOLS);
  const allowGeneral = options.allowGeneral !== false;
  const english = options.language === 'en';
  const fallbackCwd = typeof options.cwd === 'string' && options.cwd !== '' ? options.cwd : undefined;
  // shell 门禁档位在**创建时**读一次（换档需要重建 guard / 重启宿主）。
  const shellGate = resolveShellGate(
    typeof process.env.OPENFEEL_SHELL_GATE === 'string' && process.env.OPENFEEL_SHELL_GATE.trim() !== ''
      ? process.env.OPENFEEL_SHELL_GATE
      : options.shellGate,
  );

  const t = (zh, en) => (english ? en : zh);
  /** bootstrap 例外提示去重（按工作区路径）。 */
  const bootstrapHinted = new Set();
  const guardContext = { t, enforce, allowGeneral, bootstrapHinted };

  if (enforce === 'off') {
    // 完全关闭：连 flow.json/status.md 也不拦（D-126-01 的 cwd 链同样不启用）。
    return () => undefined;
  }

  return (execution) => {
    const name = execution?.name;
    if (typeof name !== 'string' || !mutating.has(name)) return undefined;

    const isShell = SHELL_TOOL_SET.has(name);
    // `OPENFEEL_SHELL_GATE=off` **只关 shell 分支**：完全不解析命令；
    // `write` / `edit` / `str_replace_editor` 仍然走完整门禁。
    if (isShell && shellGate.mode === 'off') return undefined;

    // ── cwd 解析链（D-126-01）：env → agent-session → config → registry → process → fail-closed
    const resolution = resolveGuardCwd(execution, { cwd: fallbackCwd });
    const cwdSource = resolution.source;
    const resolvedCwd = resolution.cwd;
    // 与写入目标**同一套**归一化（P0-2）：短名/尾点/ADS 归一后再做前缀比较。
    const normalizedCwd = resolvedCwd === null ? null : normalizeTarget(resolvedCwd, '.');
    const degraded = resolution.degraded;
    const shellCommand = isShell ? extractShellCommand(execution?.arguments).command : undefined;
    // v1.6.1 / REQ-067（R7）：审计补 `origin` / `delegationDepth` —— **header 提供了才写**，
    // 缺失即省略（伪造会让「谁写的」审计失真）。
    const sessionHeader = execution?.agent?.session?.header ?? {};
    const auditOrigin = {
      ...(typeof sessionHeader.origin === 'string' && sessionHeader.origin.trim() !== ''
        ? { origin: sessionHeader.origin.trim() }
        : {}),
      ...(Number.isInteger(sessionHeader.delegationDepth)
        ? { delegationDepth: sessionHeader.delegationDepth }
        : {}),
    };

    /** 判定结论落盘（D-126-04）：每次放行/拒绝/告警都更新 lastDecision。 */
    const recordDecision = (decision, { reason, paths = [], command = shellCommand }) => {
      const at = new Date().toISOString();
      const lastDecision = {
        at,
        tool: name,
        decision,
        reason,
        paths,
        cwd: resolvedCwd,
        cwdSource,
        ...(truncateCommand(command) !== undefined ? { command: truncateCommand(command) } : {}),
      };
      writeGuardState(resolvedCwd, {
        registered: true,
        enforce,
        shellGate: shellGate.label,
        cwd: resolvedCwd,
        cwdSource,
        degraded,
        resolvedAt: at,
        pid: process.pid,
        lastDecision,
      }, { at, tool: name, reason, decision, cwdSource });
    };

    // 全链失败 → fail-closed：证据固定落全局目录（绝不用 process.cwd()，绝不静默）
    if (resolvedCwd === null || normalizedCwd === null) {
      const message = t(
        'OpenFeel 写入门禁：无法确定会话工作区（cwd 解析失败），已按 fail-closed 拒绝本次写入。修复（任一）：① profile 的 cordis.patch.yml 给 openfeel-feel 配 cwd: "<项目绝对路径>"；② 设环境变量 OPENFEEL_GUARD_CWD 后重启；③ 重启会话让提示装配登记 cwd。诊断：feel_status 的 guard 段（.openfeel/dev/guard-state.json）。',
        'OpenFeel write guard: cannot resolve the session workspace (cwd resolution failed); refusing this write (fail-closed). Fix one of: (1) set cwd: "<absolute project path>" for openfeel-feel in cordis.patch.yml; (2) set OPENFEEL_GUARD_CWD and restart; (3) restart the session so the prompt assembly records the cwd. Diagnose: the guard section of feel_status.',
      );
      writeGuardState(null, {
        registered: true,
        enforce,
        shellGate: shellGate.label,
        cwd: null,
        cwdSource: 'unresolved',
        degraded: true,
        hostCwd: process.cwd(),
        resolvedAt: new Date().toISOString(),
        pid: process.pid,
        lastDecision: {
          at: new Date().toISOString(),
          tool: name,
          decision: 'deny',
          reason: 'cwd-unresolved',
          paths: [],
          cwd: null,
          cwdSource: 'unresolved',
          ...(truncateCommand(shellCommand) !== undefined ? { command: truncateCommand(shellCommand) } : {}),
        },
      }, { at: new Date().toISOString(), tool: name, reason: 'cwd-unresolved', decision: 'deny', cwdSource: 'unresolved' });
      recordGuardAudit(null, {
        event: 'guard_deny',
        decision: 'deny',
        tool: name,
        reason: 'cwd-unresolved',
        phase: '',
        paths: [],
        cwdSource: 'unresolved',
        command: shellCommand,
        ...auditOrigin,
      });
      return message;
    }

    warnDegradedSource(resolution);

    /* ── shell 分支（v1.5.11 D-126-02） ────────────────────────────────── */

    if (isShell) {
      const { command, workdir } = extractShellCommand(execution?.arguments);
      if (command === undefined) {
        recordDecision('deny', { reason: 'shell-no-command' });
        return t(
          'OpenFeel 写入门禁：shell 工具缺少 `command` 文本，无法判断是否会写文件；请提供 command（不要用其它字段绕过门禁）。',
          'OpenFeel write guard: the shell tool has no `command` text, so the write intent cannot be judged. Provide command; do not use other fields to bypass the gate.',
        );
      }
      // 相对路径基准：`baseDir = resolve(guardCwd, workdir ?? '.')`（验收 17）；
      // 与目标同样走 normalizeTarget（否则两侧口径不同会让前缀比较失效）。
      const baseDir = normalizeTarget(resolvedCwd, workdir ?? '.');

      const phaseSummary = () => {
        const flow = readFlow(resolvedCwd);
        if (!flow.ok) return '';
        const active = activeStages(flow.value);
        return active.length === 0 ? 'done' : formatActivePhases(active);
      };
      // 先分类：审计的 `kind` 要能区分 `no-write`（确认只读）与 `undecidable`
      // （无法判定，op-005 / P0-1）。
      const classification = classifyShellCommand({ command, baseDir, shell: name });
      // v1.6.9 / REQ-095：bootstrap 白名单判定（纯 helper，不读 classification.detail）。
      const initInspection = inspectOpenFeelInitCommand(command);
      // REQ-095 窄收紧：只对**未初始化工作区**里 helper 能基于 token 证明是 openfeel init
      // 尝试（state=ineligible）但分类器只到第 4 类的形态（`npx -c/--call "openfeel init"`、
      // `npx openfeel@<version> init`、分组 `(openfeel init)`）按 openfeel-write 同口径拒绝；
      // 其它 undecidable 行为不变、已初始化工作区继续走原第 4 类路径。
      const initAttemptDeny = classification.kind === 'undecidable'
        && initInspection.state === 'ineligible'
        && isProjectWorkspace(resolvedCwd) === false;
      // v1.6.1 / REQ-067 A67.1—A67.3：包装器脚本证据。命中 1/2 类时审计 `kind` 用
      // `class1`/`class2`（A67.1 的取证口径），其余仍用原分类 kind（none/undecidable/…）。
      const wrapperDetail = classification.wrapper ?? null;
      const auditKind = classification.kind === 'whole-tree' && classification.destructiveRestore === true
        ? 'git-restore-whole-tree'
        : wrapperDetail !== null
          && (wrapperDetail.class === 'class1' || wrapperDetail.class === 'class2')
          ? wrapperDetail.class
          : initAttemptDeny
            ? 'openfeel-write'
            : classification.kind;
      const recordShellAudit = (event) => recordGuardAudit(normalizedCwd, {
        tool: name,
        cwdSource,
        command,
        phase: phaseSummary(),
        kind: auditKind,
        ...(wrapperDetail === null ? {} : { detail: wrapperDetail }),
        ...auditOrigin,
        ...event,
      });
      const warnLine = (zh, en) => process.stderr.write(`${t(zh, en)}\n`);
      const allowShell = (reason, paths) => {
        recordShellAudit({ event: 'guard_allow', decision: 'allow', reason, paths });
        recordDecision('allow', { reason, paths });
        return undefined;
      };
      /** 第 1/2 类统一出口：默认拒；`OPENFEEL_SHELL_GATE=warn` 时降级为告警放行。 */
      const denyDecidable = (reason, message, paths) => {
        if (shellGate.decidable === 'deny') {
          recordShellAudit({ event: 'guard_deny', decision: 'deny', reason, paths });
          recordDecision('deny', { reason, paths });
          return message;
        }
        recordShellAudit({ event: 'guard_shell_downgraded', decision: 'warn', reason, paths });
        recordDecision('warn', { reason, paths });
        warnLine(
          `[guard] OpenFeel 写入门禁：OPENFEEL_SHELL_GATE=warn，shell 判定「${reason}」已降级为告警放行。`,
          `[guard] OpenFeel write guard: OPENFEEL_SHELL_GATE=warn; shell decision "${reason}" was downgraded to a warning.`,
        );
        return undefined;
      };
      /** 第 4 类：默认告警放行 + 审计 + stderr 一行；`strict` 下拒绝。 */
      const undecidableShell = (detail, paths) => {
        const reason = 'shell-undecidable';
        // v1.5.14 / stage-129 OF-05：`OPENFEEL_SHELL_ALLOW` 是**用户显式配置**的整条
        // 命令白名单，只挂在这一类出口上（第 1/2 类 deny 永不触达）。整条全等才算命中
        // —— 子串匹配会让 `rm -rf x && npm run build` 被白名单 `npm run build` 顺带放行。
        // `strict` 下同样放行（这是用户显式声明的例外，不是门禁降级）。
        if (isShellAllowlisted(command, parseShellAllowlist())) {
          recordShellAudit({ event: 'guard_shell_allowlisted', decision: 'allow', reason: 'shell-allowlisted', paths });
          recordDecision('allow', { reason: 'shell-allowlisted', paths });
          return undefined;
        }
        if (shellGate.undecidable === 'deny') {
          recordShellAudit({ event: 'guard_deny', decision: 'deny', reason, paths });
          recordDecision('deny', { reason, paths });
          return t(
            `OpenFeel 写入门禁：无法静态判定 shell 命令的写入目标（${detail}）。OPENFEEL_SHELL_GATE=strict 下第 4 类也拒绝 —— 请改用 write/edit，或把目标写成字面量路径。`,
            `OpenFeel write guard: cannot statically resolve the write target of this shell command (${detail}). Under OPENFEEL_SHELL_GATE=strict class 4 is denied too: use write/edit, or spell the target as a literal path.`,
          );
        }
        // REQ-080（取代 REQ-077 B3a 的「纯读静默」）：
        // ① **审计与判定无条件** —— 第 4 类一律 `guard_shell_unresolved` + warn。
        //    审计是唯一可对账的安全账本；「判不了」不能伪装成「没写」。B3a 用
        //    `hasWriteHint=false` 提前 `recordDecision('allow')` 并 return，把这一类
        //    的证据行整条吞掉（第 4 类审计盲区）。
        // ② 降噪的唯一合法对象是**人可见的 stderr**：`hasWriteHint` 只决定「要不要
        //    打扰用户」，不再决定 allow/deny，也不再决定是否落审计。
        // ③ 唯一保留的静默窄口：**已证只读的 openfeel 载体**（`node <...>/bin/openfeel.js`
        //    / `npx openfeel` / 裸 `openfeel` 只读子命令），且整条命令必须是**单条语句**
        //    —— 否则 `rm -rf x && node bin/openfeel.js flow status` 会被顺带静默。
        //    另加 fail-closed（REQ-080-T4）：出现 `$(` 或反引号（**引号内外一律**）→ 不静默。
        //    bash/PowerShell 的双引号内同样执行命令替换，`node bin/openfeel.js flow status
        //    "$(rm -rf x)"` 的载体只读但外层会真执行 —— 必须落 warn + 审计。
        if (!hasCommandSubstitution(command) && isPlainSingleStatement(command)) {
          const carrier = inspectOpenFeelInvocation(command);
          if (carrier !== null && carrier.write === false) {
            recordDecision('allow', { reason: 'shell-no-write', paths });
            return undefined;
          }
        }
        recordShellAudit({ event: 'guard_shell_unresolved', decision: 'warn', reason, paths });
        recordDecision('warn', { reason, paths });
        // REQ-080：stderr 才是降噪对象 —— 只有带写特征（判不了但可能落盘）才打扰人；
        // 纯读形态不写 stderr，但**审计行照旧落盘**（上一步无条件执行）。
        if (hasWriteHint(command)) {
          warnLine(
            `[guard] OpenFeel 写入门禁：无法静态判定 shell 命令的写入目标（${detail}），已按默认策略告警放行（第 4 类只防误写、不防蓄意）。`,
            `[guard] OpenFeel write guard: cannot statically resolve the shell write target (${detail}); allowed with a warning (class 4 guards mistakes, not intent).`,
          );
        }
        return undefined;
      };

      // v1.6.9 / REQ-095：openfeel-write 拒绝文案。现有首句中英文逐字保留，仅在末尾按
      // helper 三态 + 工作区是否已初始化追加后缀（not-init 不追加，保持通用文案）。
      const openfeelWriteDenialMessage = (inspection) => {
        const suffix = openFeelInitDenialSuffix(inspection, isProjectWorkspace(resolvedCwd) === true);
        return t(
          `OpenFeel 写入门禁：禁止用 shell 跑 openfeel 写命令（${classification.detail}）。请改用 feel_flow / feel_stage / feel_req 等工具；chore 写窗口是纯人类通道，只能由用户在外部终端执行 \`openfeel chore "<说明>"\` 开启。${suffix.zh}`,
          `OpenFeel write guard: running openfeel write commands via the shell is not allowed (${classification.detail}). Use feel_flow / feel_stage / feel_req instead; the chore write window is human-only and must be opened by the user in an external terminal with \`openfeel chore "<note>"\`.${suffix.en}`,
        );
      };

      // v1.6.1 / REQ-067 A67.1（class 1）：包装器脚本**正文**命中 openfeel 写动词 /
      // 嵌套解释器 / 间接执行 → 拒绝。审计 `kind:'class1'` + `detail:{wrapper,scriptPath,…}`。
      if (wrapperDetail !== null && wrapperDetail.class === 'class1') {
        const target = `${wrapperDetail.wrapper} ${wrapperDetail.scriptPath}`;
        return denyDecidable('wrapper-write', t(
          `OpenFeel 写入门禁：禁止用包装脚本执行写操作（${target}；脚本内容命中「${classification.detail}」）。脚本正文里的 openfeel 写命令/嵌套解释器与直接写在 shell 工具里同等对待 —— 请改用 feel_flow / feel_stage / feel_req 等工具；只读脚本不受影响。`,
          `OpenFeel write guard: executing write operations through a wrapper script is not allowed (${target}; script content matched "${classification.detail}"). openfeel write commands / nested interpreters inside the script are treated the same as typing them in the shell tool: use feel_flow / feel_stage / feel_req; read-only scripts are unaffected.`,
        ), []);
      }
      // 第 1 类：编码/间接执行形态（含「内联解释器 payload 里有写 API」）
      if (classification.kind === 'indirect') {
        return denyDecidable('shell-indirect-exec', t(
          `OpenFeel 写入门禁：禁止用 shell 嵌套解释器或编码执行（${classification.detail}）。这类形态无法静态判定写入目标，一律拒绝 —— 请直接把命令写在 shell 工具里；若只是只读诊断（如 node -e "console.log(...)"），去掉写操作即放行。`,
          `OpenFeel write guard: nested interpreters / encoded execution (${classification.detail}) are not allowed from the shell — their write target cannot be judged. Put the command directly in the shell tool; a read-only one-liner (e.g. node -e "console.log(...)") is allowed once the write call is removed.`,
        ), []);
      }
      // 第 1 类：**真实发布/推送参数**（v1.6.8 / REQ-079 计划外增补）—— 无条件拒绝，
      // 与相位无关（`--publish` / `--tag` / `--push` / `--commit-archive` 是不可逆外部动作）。
      // 分类器里 publish 先于 bump 判定，所以 `--bump … --publish` 永远落在这里。
      if (classification.kind === 'release-publish') {
        return denyDecidable('shell-release-publish', t(
          `OpenFeel 写入门禁：禁止用 shell 执行真实发布/推送参数（${classification.detail}）。\`--publish\` / \`--tag\` / \`--push\` / \`--commit-archive\` 会改 npm registry / 打 tag / 推远端，属不可逆外部动作，任何相位都不放行（\`npm run release -- --publish\` 同样在此拒绝）；发布走 \`git push origin master\` 后的 CI 自动发布，不经 shell 发布参数。预演请用 \`node scripts/release.mjs --dry-run\`。`,
          `OpenFeel write guard: real publish/push flags via the shell are not allowed (${classification.detail}). \`--publish\` / \`--tag\` / \`--push\` / \`--commit-archive\` touch the npm registry, tags or remotes — irreversible external actions, refused in every phase (including \`npm run release -- --publish\`); publishing goes through CI after \`git push origin master\`, never through shell publish flags. Use \`node scripts/release.mjs --dry-run\` for previews.`,
        ), []);
      }
      // 第 1 类：真实版本 bump（v1.6.6 / REQ-084；v1.6.8 / REQ-089 发布窗口内可自动化）——
      // node 与 `npm|pnpm|yarn|bun run release -- --bump …` 两载体先归类为 release-bump，
      // 这里做「发布窗口 + 仓库自身资格 + 单条干净命令」判定：
      // - 窗口内且合格 → allow，审计 reason=shell-release-bump-window / kind=release-bump，
      //   随后由 `scripts/release.mjs` 自己执行并自判（--confirm / --reason / <24h 冷却 …）；
      // - 否则 → deny shell-release-bump（文案分「非窗口」与「窗口内但载体/形状不合格」两支）。
      // publish 已在上面先判：`--bump … --publish` 到不了这里。
      if (classification.kind === 'release-bump') {
        const releaseWindowOpen = releaseBumpWindowOpen(resolvedCwd);
        const bumpHits = Array.isArray(classification.releaseBumps) ? classification.releaseBumps : [];
        const cleanInvocation = isPlainSingleStatement(command)
          && !hasCommandSubstitution(command)
          && !hasUnquotedGrouping(command);
        const bumpEligible = releaseWindowOpen
          && classification.releaseBumpNested !== true
          && bumpHits.length > 0
          && bumpHits.every((hit) => releaseBumpHitEligible(hit, { resolvedCwd, baseDir }))
          && cleanInvocation;
        if (bumpEligible) return allowShell('shell-release-bump-window', []);
        const windowPhases = 'exec_running / review_passed / test_passed / archiving';
        if (!releaseWindowOpen) {
          return denyDecidable('shell-release-bump', t(
            `OpenFeel 写入门禁：当前不在发布窗口，禁止用 shell 执行版本 bump（${classification.detail}）。发布窗口要求存在活跃阶段处于 ${windowPhases} 之一；窗口外请先推进阶段再执行，预演请用 \`node scripts/release.mjs --dry-run\`。`,
            `OpenFeel write guard: not in a release window, so version bumps via the shell are blocked (${classification.detail}). A release window requires an active stage in one of ${windowPhases}; advance a stage first, or use \`node scripts/release.mjs --dry-run\` to preview.`,
          ), []);
        }
        return denyDecidable('shell-release-bump', t(
          `OpenFeel 写入门禁：发布窗口内只允许通过仓库自身的 release 脚本执行单条干净的真实 bump（${classification.detail}）。仅 \`node scripts/release.mjs --bump …\`（node 直接接脚本、无 \`-r\`/\`-e\` 等间接参数）或项目根的 \`npm|pnpm|yarn|bun run release -- --bump …\`（package.json 的 scripts.release 恰为 \`node scripts/release.mjs\`，无 pre/postrelease 钩子，release 前无 flag）可放行；带管道/重定向/复合语句/包装器的调用与仓外同名脚本一律拒绝。预演请用 \`--dry-run\`。`,
          `OpenFeel write guard: inside a release window only a clean, single real bump through this repository's own release script is allowed (${classification.detail}). Only \`node scripts/release.mjs --bump …\` (node followed directly by the script, no \`-r\`/\`-e\` indirection) or \`npm|pnpm|yarn|bun run release -- --bump …\` at the project root (package.json scripts.release exactly \`node scripts/release.mjs\`, no pre/postrelease hooks, no flags before release) qualifies; piped/redirected/compound/wrapped invocations and external scripts with the same name are refused. Use \`--dry-run\` to preview.`,
        ), []);
      }
      // 第 1 类：shell 跑 openfeel 写子命令
      if (classification.kind === 'openfeel-write') {
        // v1.6.9 / REQ-095：未初始化工作区的 `openfeel init` bootstrap 窄口（本需求唯一新增
        // allow 分支）。条件缺一不可：helper 判 eligible + 工作区未初始化 + baseDir 就是会话
        // 工作区根（workdir 缺省 / `.` / 归一化后等于根；`sub` / `..` / 他处一律拒）。
        // 不依赖 enforce（always / project 都走；off 已在前面提前返回）与 shellGate 档位
        // （在 denyDecidable 之前直接 allow，strict 下同样放行、warn 下也是正常 allow）。
        if (initInspection.state === 'eligible'
          && isProjectWorkspace(resolvedCwd) === false
          && baseDir === normalizedCwd) {
          return allowShell('shell-openfeel-init-bootstrap', []);
        }
        return denyDecidable('shell-openfeel-write', openfeelWriteDenialMessage(initInspection), []);
      }
      // 第 2 类：git 整树工作区写（需要相位 + `.openfeel/**` 无差异，见 P1-2 / P1-4）
      if (classification.kind === 'whole-tree') {
        // v1.6.8 / REQ-092 D4：整树 `git checkout` / `git restore`（`.` / 无路径 / whole-tree
        // 目标）会覆盖/丢弃工作区源码与 `.openfeel/**` 未提交改动 → 任何相位（含
        // exec_running）一律 deny，不走 allowsWholeTreeWrite / openfeelTreeDirty / 放行。
        // 单文件/单目录路径（targets）与 `git checkout <branch>`（未标记）保持既有语义不变。
        if (classification.destructiveRestore === true) {
          return denyDecidable('shell-git-restore-whole-tree', t(
            `OpenFeel 写入门禁：整树 git 还原命令（${classification.detail}）会覆盖/丢弃工作区源码与 .openfeel/** 的未提交改动，任何相位（含 exec_running）都不放行。请改用单文件/单目录路径（\`git checkout -- <单文件>\` / \`git restore <文件>\`），或由用户自行处理。`,
            `OpenFeel write guard: whole-tree git restore commands (${classification.detail}) overwrite/discard worktree sources and uncommitted .openfeel/** changes, so they are refused in every phase (including exec_running). Use a single-file/single-directory path (\`git checkout -- <file>\` / \`git restore <file>\`), or let the user handle it.`,
          ), []);
        }
        if (!allowsWholeTreeWrite(resolvedCwd, enforce, classification.phases)) {
          // v1.5.12 / stage-127 §3-C（C.5/C.6）+ op-004 复审修正：无 `exec_running` /
          // `review_passed` / `test_passed` / `archiving` 阶段时，只给「单条、直接、纯
          // `.openfeel/**` 书账」的 `git commit` 开一道窄口。**条件缺一不可**（漏一条即变后门，见 plan R8）：
          // ① 无上述四相位阶段 —— 上面 `allowsWholeTreeWrite` 已保证（v1.5.13 / stage-128
          //    把 `review_passed` / `test_passed` 并入白名单后，二者不再走这道窄口，窄口只剩
          //    `plan_*` / `scheme_*` / `review_pending` / `review_failed` / `test_pending` /
          //    `test_failed` / `done` 七类）；
          // ② 是项目工作区且 flow.json 可读（fail-closed：非项目 / flow 读不出
          //    不等于「无阶段」，不能一律当书账）；
          // ③ 单条简单 commit（对**原始命令**判：无多语句/重定向/`$(`/反引号/进程替换）；
          // ④ 直接 git 调用（无 `bash -c` / `pwsh -Command` 等 wrapper payload）；
          // ⑤ 分类结果可判定（`undecidable !== true`，C.1 修好后才是真条件）；
          // ⑥ 待提交路径（含 R/C 旧路径）全部落在 `.openfeel/` 下，且实际生效仓库
          //    就是项目工作区自身（workdir 嵌套仓库不放行）；
          // ⑦ 无 `-C` / `--git-dir` / `--work-tree` / `GIT_DIR` 等仓库改写；
          // ⑧ 无 `-c` / `--config-env`（hooks / fsmonitor / alias 是外部执行面）。
          const flow = readFlow(resolvedCwd);
          const canBeBookkeeping = classification.gitSubcommand === 'commit'
            && classification.repoOverride !== true
            && classification.gitConfig !== true
            && classification.undecidable !== true
            && isSingleSimpleCommit(command)
            && isDirectGitInvocation(command)
            && isProjectWorkspace(resolvedCwd) === true
            && flow.ok === true;
          const scope = canBeBookkeeping ? inspectCommitBookkeeping(resolvedCwd, baseDir) : null;
          if (scope !== null && scope.ok === true) return allowShell('git-commit-bookkeeping', []);
          // v1.5.14 / stage-129 OF-04：归档收尾提交（idle commit）。
          //
          // 版本归档 / 收口后只剩「done 阶段」或「无阶段」，涉 docs/源码的收尾提交
          // 原本无处可走（书账窄口只认纯 `.openfeel/**`）。这里开一道**窄于四相位门**
          // 的通道，条件同样缺一不可（见 plan R1）：
          // ① 与书账窄口同源的命令/项目条件（单条直连 commit、无 -C/-c、可判定、
          //    项目工作区、flow 可读）；
          // ② **无任何活跃阶段**（`activeStages` 空）；
          // ③ `stages` 是空集 **或** `pipeline.phase === 'done'` —— 「done 阶段但
          //    pipeline 仍在跑」不满足（既有 done 负例夹具正是这种形态，仍拒）；
          // ④ 实际生效仓库根 = 项目工作区（`repoMismatch !== true`）。待提交路径里的
          //    offender **不构成拒绝**：这是收尾提交，本来就要提交 src/docs。
          const idleEligible = canBeBookkeeping
            && activeStages(flow.value).length === 0
            && (
              Object.keys(flow.value?.stages ?? {}).length === 0
              || flow.value?.pipeline?.phase === 'done'
            );
          if (idleEligible && scope !== null && scope.repoMismatch !== true) {
            return allowShell('git-commit-idle', []);
          }
          // v1.5.13 / stage-128：文案按子命令分叉，相位串从 `classification.phases`
          // 派生（单一真值，防数组与文案两处漂移）。**必须保留**「git 工作区写」字样
          // （既有断言 `/git 工作区写/`），非 commit 的通用文案逐字保留（stash/clean/
          // reset --hard 仍在文案里提示 advance 到 exec_running，不能谎报四相位可用）。
          const allowedPhaseList = (classification.phases ?? ['exec_running']).join(' / ');
          let denyMessage = classification.gitSubcommand === 'commit'
            ? t(
              `OpenFeel 写入门禁：禁止在当前阶段用 shell 做 git 工作区写（${classification.detail}）—— git commit 只允许活跃阶段处于 ${allowedPhaseList} 之一；plan_* / scheme_* / review_pending / review_failed / test_pending / test_failed / done 一律拒绝（done 表示工作已收口，请走归档提交）。只读查询（git status / log / diff）不受影响。`,
              `OpenFeel write guard: git worktree writes via the shell (${classification.detail}) are blocked in this phase — git commit is only allowed when an active stage is in ${allowedPhaseList}; plan_* / scheme_* / review_pending / review_failed / test_pending / test_failed / done are always refused (done means the work is closed — commit through the archive flow). Read-only git status / log / diff are unaffected.`,
            )
            : t(
              `OpenFeel 写入门禁：禁止在没有 exec_running 阶段时用 shell 做 git 工作区写（${classification.detail}）—— 它会整树覆盖/丢弃源码或把状态直接写进仓库，等同绕过文件门禁。请先 feel_flow action=advance 推进到 exec_running；只读查询（git status / log / diff）不受影响。`,
              `OpenFeel write guard: git worktree writes via the shell (${classification.detail}) are blocked without an exec_running stage — they overwrite/discard sources across the whole tree or write repo state, bypassing the file gate. Advance to exec_running with feel_flow action=advance; read-only git status / log / diff are unaffected.`,
            );
          if (scope !== null && scope.repoMismatch === true) {
            denyMessage += `\n${t(
              `待提交仓库根（${scope.repoRoot}）不是项目工作区（${normalizeTarget(resolvedCwd, '.')}）：workdir 指向了另一个仓库（常见于被外层 .gitignore 忽略的嵌套仓库），纯书账只对项目自身的仓库生效。`,
              `The repository root for this commit (${scope.repoRoot}) is not the project workspace (${normalizeTarget(resolvedCwd, '.')}): the workdir points at another repository (often a nested repo ignored by the outer .gitignore). Bookkeeping commits only apply to the project's own repository.`,
            )}`;
          } else if (scope !== null && scope.ok === false) {
            // 安全阀文案（追加行）：点名前 5 条外部路径。
            const shown = scope.offenders.slice(0, 5).join(', ');
            denyMessage += `\n${t(
              `本次待提交路径含 .openfeel/ 之外的条目：${shown}；该命令仅在提交纯书账时放行。`,
              `Pending paths include entries outside .openfeel/: ${shown}; this command is only allowed for pure bookkeeping commits.`,
            )}`;
          } else if (classification.gitSubcommand === 'commit' && classification.repoOverride === true) {
            denyMessage += `\n${t(
              '该 commit 带 -C / --git-dir / --work-tree（或 GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE），无法校验仓库归属，一律拒绝。',
              'This commit carries -C / --git-dir / --work-tree (or GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE), so the repository it targets cannot be verified; it is refused.',
            )}`;
          } else if (classification.gitSubcommand === 'commit' && classification.gitConfig === true) {
            denyMessage += `\n${t(
              '该 commit 带 -c / --config-env（可改写 hooks / fsmonitor / 别名），无法证明只提交书账，一律拒绝。',
              'This commit carries -c / --config-env (which can redirect hooks, fsmonitor or aliases), so a pure bookkeeping commit cannot be proven; it is refused.',
            )}`;
          }
          return denyDecidable('shell-git-whole-tree', denyMessage, []);
        }
        // op-005 / P1-2：整树写会覆盖受保护路径所在的 `.openfeel/**`（flow.json /
        // chore.json / guard-audit…），「受保护路径任意相位硬拒」在主相位会被它绕过。
        // 要求工作区的 `.openfeel/**` 无未提交差异；有差异先让人提交/还原。
        // `git commit` 例外（它不覆盖工作区，见 classifyGitCommand）。
        if (classification.preservesWorktree !== true
          && openfeelTreeDirty(resolvedCwd, {
            includeUntracked: classification.destroysUntracked === true,
            includeIgnoredEvidence: classification.purgesIgnored === true,
          }) === true) {
          return denyDecidable('shell-git-whole-tree-dirty', t(
            `OpenFeel 写入门禁：\`.openfeel/**\` 还有未提交的改动（或会被本条命令删掉的未跟踪/被忽略文件，如审计 \`log/guard-audit.jsonl\` 与 \`chore.json\`），整树 git 写（${classification.detail}）会连流程状态/证据一起覆盖或删除。请先 \`git add -A .openfeel && git commit\`（或还原这些改动、删掉多余未跟踪文件）再执行。`,
            `OpenFeel write guard: \`.openfeel/**\` has uncommitted changes (or untracked/ignored files this command would delete, e.g. the audit log \`log/guard-audit.jsonl\` and \`chore.json\`), so this whole-tree git write (${classification.detail}) would overwrite/delete pipeline state or evidence. Commit or restore those changes first (\`git add -A .openfeel && git commit\`).`,
          ), []);
        }
        return allowShell('git-worktree-write', []);
      }
      // 没有任何写入形态：不误杀构建/测试命令（`npx vitest` / `npm run build` / `cargo build` / `tsc -b`）
      if (classification.kind === 'none') return allowShell('shell-no-write', []);
      // v1.6.9 / REQ-095：未初始化工作区里「helper 能证明是 openfeel init 尝试但越界」的
      // 第 4 类形态（npx -c/--call、npx openfeel@version、分组）→ 与其它越界 init 形态同口径
      // 拒绝（reason shell-openfeel-write / 审计 kind 见 auditKind）；warn 档仍走 denyDecidable
      // 的既有降级语义。无法证明是 init 尝试的 undecidable 不在此列，行为不变。
      if (initAttemptDeny) {
        return denyDecidable('shell-openfeel-write', openfeelWriteDenialMessage(initInspection), []);
      }
      // 第 4 类（op-005 / P0-1）：**无法判定「不写」**—— 未识别命令、`& $var`、
      // 目标不可判等都落这里；默认告警放行 + 审计（`kind: undecidable`），strict 拒。
      if (classification.kind === 'undecidable') return undecidableShell(classification.detail, []);
      // 只读解释器（`node -e "console.log(…)"`）：放行且**不写审计**（op-002b：
      // 日常诊断零噪音）；lastDecision 仍更新，便于确认「门禁跑过了」。
      if (classification.kind === 'readonly-interpreter') {
        recordDecision('allow', { reason: 'shell-readonly-interpreter' });
        return undefined;
      }

      const shellPaths = classification.targets;
      // v1.6.1 / REQ-067 A67.1（class 2）：包装器脚本内容可解析出写目标时，拒绝原因统一
      // 记为 `wrapper-write`（`detail` 已带 wrapper/scriptPath），但判定仍走同一套目标逻辑
      // （受保护路径 / 相位 / doc-asset），不另立一份表达式。
      const wrapperClass2 = wrapperDetail !== null && wrapperDetail.class === 'class2';
      // 第 1 类（写入目标维度）：受保护路径，文案与文件工具完全一致
      const protectedHits = shellPaths
        .map((target) => matchProtectedPath(target, normalizedCwd))
        .filter((hit) => hit !== null);
      if (protectedHits.length > 0) {
        return denyDecidable(wrapperClass2 ? 'wrapper-write' : 'shell-protected', protectedDenialMessage(protectedHits, t), shellPaths);
      }
      // 第 3 类：构建/测试产物豁免；必须**全部**命中才放行，混合目标从严
      const decidableTargets = shellPaths.filter((target) => !isBuildArtifactPath(target, normalizedCwd));
      if (decidableTargets.length === 0) {
        if (classification.undecidable) return undecidableShell(classification.detail, shellPaths);
        return allowShell('shell-build-artifact', shellPaths);
      }
      // 第 2 类：复用与文件工具完全相同的判定（相位 / doc-asset / 研究闸 / chore）
      const decided = decideForTargets(guardContext, {
        name,
        targets: decidableTargets,
        resolvedCwd,
        normalizedCwd,
        cwdSource,
        audit: false,
        auditExtra: auditOrigin,
      });
      if (decided.decision === 'deny') {
        return denyDecidable(wrapperClass2 ? 'wrapper-write' : decided.reason, decided.message, decidableTargets);
      }
      if (classification.undecidable) return undecidableShell(classification.detail, shellPaths);
      return allowShell(decided.reason, decidableTargets);
    }

    /* ── 文件工具分支（write / edit / str_replace_editor / apply_patch） ── */

    let rawTargets;
    let patchEntries = null;
    if (name === 'apply_patch') {
      const patch = extractPatchText(execution?.arguments);
      if (patch === undefined) {
        return t(
          'OpenFeel 写入门禁：apply_patch 缺少 patch 文本，无法确定目标；请改用 write/edit，或提供标准 patch 头。',
          'OpenFeel write guard: apply_patch has no patch text, so targets are unknown. Use write/edit, or provide standard patch headers.',
        );
      }
      const parsed = parsePatchTargets(patch);
      if (!parsed.ok) {
        return t(
          `OpenFeel 写入门禁：${parsed.reason}。请改用 write/edit，或提供 *** Update File: 等标准头。`,
          `OpenFeel write guard: ${parsed.reason}. Use write/edit, or provide standard *** Update File: headers.`,
        );
      }
      rawTargets = parsed.paths;
      patchEntries = parsed.entries;
    } else {
      rawTargets = extractArgumentPaths(execution?.arguments);
      if (rawTargets.length === 0) {
        return t(
          'OpenFeel 写入门禁：无法确定目标路径；请提供 path / file_path。',
          'OpenFeel write guard: cannot determine the target path; provide path / file_path.',
        );
      }
    }

    const targets = rawTargets.map((target) => normalizeTarget(resolvedCwd, target));
    // 判定体已抽成 `decideForTargets()`（plan §3.1⑤ 的纯重构）：文件分支与 shell 分支
    // 共用同一份 —— 受保护路径 → bootstrap → 内部早返回 → 研究闸 → 无阶段/chore/
    // doc-asset → 相位判定，逐行语义不变。
    const decision = decideForTargets(guardContext, {
      name,
      targets,
      patchEntries,
      resolvedCwd,
      normalizedCwd,
      cwdSource,
      auditExtra: auditOrigin,
    });
    if (decision.decision === 'allow') {
      recordDecision('allow', { reason: decision.reason, paths: targets });
      return undefined;
    }
    recordDecision('deny', { reason: decision.reason, paths: targets });
    return decision.message;
  };
}

/**
 * 测试用：清空 flow.json 缓存。
 */
export function clearGuardCache() {
  flowCache.clear();
}
