/**
 * OpenFeel × DSH 适配器 — 工具集
 *
 * 每个工具 = 一个 `openfeel` CLI 命令组 + 一个 `action` 判别器。
 * **所有写操作都经由 CLI**，因此 OpenFeel 的全部门禁（相位转移表、
 * 需求 done 门、REV 阻塞、归档判据、revision CAS）都保持单一权威。
 *
 * 适配器自己只做三件事：
 * 1. 把动作翻译为精确 argv；
 * 2. 把 CLI 的人类文本 / JSON 归一化为工具结果；
 * 3. 在拒绝时给出**可操作的下一步**（改哪个参数、先跑哪条命令）。
 */

import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { tmpdir } from 'node:os';

import { FeelError } from '../adapters/cli.js';
import { legalNextPhases, planNextStep, readSnapshot } from '../adapters/dashboard.js';
import { readStatusSync } from '../adapters/dev-status.js';
import { buildDispatchTemplate } from '../adapters/dispatch.js';
// v1.6.0 / T10：动作型 next（`nextAction`）与每步提醒的状态喂入
import { deriveNextAction, nextActionLine, rememberFocus, toWireNext } from '../adapters/next-action.js';
// v1.6.0 / REQ-057：派发台账（与 CLI `.openfeel/dev/dispatch.jsonl` 同一文件格式）
import {
  DISPATCH_LEDGER_REL_PATH,
  DISPATCH_ROLES,
  appendDispatch,
  closeDispatch,
  dispatchLedgerPath,
  dispatchSummary,
  readDispatches,
} from '../adapters/dispatch-ledger.js';
import { readRecovery } from '../adapters/recovery.js';
import { readPreflightInfo } from '../adapters/preflight.js';
import { buildObservability } from '../adapters/observability.js';
import { computeWorkflowGate, headlineWarning } from '../adapters/workflow-gate.js';
import { resolveFeelMode } from '../adapters/feel-mode.js';
import { buildGuardSection, maybeSelfHealGuardState, repairGuardState } from '../adapters/guard-state.js';
import { readHostMarker } from '../adapters/host-state.js';
import { resolveGuardCwd } from '../guard.js';
import { touchSession as touchSessionCwd } from '../adapters/session-cwd-registry.js';
import { resolveWorkspace } from '../adapters/workspace.js';
// v1.5.8 / REQ-029：多会话登记（与 CLI `.openfeel/dev/sessions.json` 同一文件格式）
import {
  readSessions as readSessionEntries,
  resolveSessionId,
  touchSession as touchSessionFile,
} from '../adapters/sessions.js';
import {
  boolean,
  compileParameters,
  envelopeSchema,
  integer,
  optionalArg,
  presentCall,
  pushFlag,
  pushOption,
  pushPositional,
  renderEnvelope,
  requireArg,
  string,
  stringArray,
  stringConst,
  stringEnum,
  toWireEnvelope,
} from './shared.js';

/** 15 个合法相位。 */
const PHASES = [
  'plan_pending',
  'plan_review',
  'plan_passed',
  'scheme_pending',
  'scheme_review',
  'scheme_passed',
  'exec_running',
  'review_pending',
  'review_failed',
  'review_passed',
  'test_pending',
  'test_failed',
  'test_passed',
  'archiving',
  'done',
];

/** 工作流模式（general 仅需求级合法）。 */
const MODES = ['full', 'fast', 'general'];
/** 审查档位。 */
const TIERS = ['full', 'lean', 'skip'];
/** 需求状态。 */
const REQ_STATUSES = ['draft', 'scheduled', 'in_progress', 'done', 'blocked', 'cancelled', 'rejected'];
/** 需求优先级。 */
const REQ_PRIORITIES = ['P0', 'P1', 'P2'];
/** 知识库分类（闭集）。 */
const KB_CATEGORIES = ['architecture', 'patterns', 'troubleshooting', 'setup'];

/**
 * 工具工厂的公共依赖。
 * @typedef {object} FeelToolContext
 * @property {import('../adapters/cli.js').FeelCli} cli CLI 执行器。
 * @property {(exec: object, args: object) => { projectRoot: string, initialized: boolean }} workspace 工作区解析。
 */

/**
 * 一次工具执行。
 * @typedef {object} ToolExecution
 * @property {Record<string, any>} args 模型参数。
 * @property {object} exec DSH 工具执行上下文（含 agent / signal）。
 */

/**
 * 包装一次 CLI 调用为工具结果。
 *
 * 实现侧用 `{ summary, data, next }`；wire 侧由 `toWireEnvelope` 把 `data`
 * 与 `next.arguments` 序列化为字符串（原因见 `shared.js` 的 `envelopeSchema`）。
 *
 * @param {string} action
 * @param {() => Promise<{ data: unknown, summary: string, next?: { tool: string, arguments: unknown, why: string } | null }>} body
 * @returns {Promise<any>}
 */
async function envelope(action, body) {
  const result = await body();
  return toWireEnvelope(action, {
    summary: result.summary,
    data: result.data,
    next: result.next,
  });
}

/**
 * `observability` 的完整降级对象（builder 内部任何意外 → 值仍为对象，绝不为 null）。
 * @type {{ schemaVersion: number, stale: boolean, preflightAgeMs: null, preflightOk: false, statusSync: null, summary: string }}
 */
function degradedObservability() {
  return {
    schemaVersion: 1,
    stale: false,
    preflightAgeMs: null,
    preflightOk: false,
    statusSync: null,
    summary: '观测数据不可用',
  };
}

/**
 * 组装 `snapshot.observability`（v1.5.6）：**只从 snapshot 已有字段复制**，零新增 I/O。
 *
 * ⚠ REV-022：调用前 `snapshot.preflight` 必须是**提前于 `readSnapshot`** 读取的那一份，
 * 否则读到的是本次 `flow status --json` 刚写下的账本（age≈0 ⇒ 指标在测自己）。
 * @param {Record<string, any>} snapshot
 */
function safeObservability(snapshot) {
  try {
    return buildObservability({
      preflight: snapshot?.preflight,
      statusSync: snapshot?.statusSync,
      stale: snapshot?.stale,
    });
  } catch {
    return degradedObservability();
  }
}

/**
 * 派发台账提示段（v1.6.0 / REQ-057）。
 *
 * **提示级，不做硬拦**（用户裁定 ②）：`required` 恒 true 只表示「建议走台账」，
 * 不阻断任何工具调用。台账读取失败降级为空台账（观测数据绝不影响 feel_status）。
 *
 * 形状与 `dispatchSummary` 单点对齐：`{required, total, sincePhase, open, closedRatio, missingRoles, records}`
 * （v1.6.1 / REQ-066 A66.2 增 `open[]` / `closedRatio`；既有四键保留）。
 *
 * @param {string} projectRoot
 * @param {{ stage?: string, phase?: string }} [focus]
 * @returns {{ required: true, total: number, sincePhase: number, open: Array<Record<string, any>>, closedRatio: number | null, missingRoles: string[], records: Array<Record<string, any>> }}
 */
function safeDispatchSection(projectRoot, focus = {}) {
  try {
    return dispatchSummary(projectRoot, { stage: focus.stage ?? '', phase: focus.phase ?? '' });
  } catch {
    return {
      required: true,
      total: 0,
      sincePhase: 0,
      open: [],
      closedRatio: null,
      missingRoles: [...DISPATCH_ROLES],
      records: [],
    };
  }
}

/**
 * 写命令 + `--json`（v1.6.0 / T9）。
 *
 * 为什么要绕一层：`cli.json` 不跑 preflight 自愈，而 `cli.write` 只回人类文本。
 * `req body` 是写命令且需要结构化出口（path/lines/created），所以用 `write`
 * 保证「账本过期先真实读一次状态」的既有语义，再从 stdout 解析 JSON 文档。
 * 解析失败不抛错（出口契约归 CLI），返回 `null` 由调用方降级。
 *
 * @param {import('../adapters/cli.js').FeelCli} cliInstance
 * @param {string[]} argv 必须含 `--json`
 * @param {object} options CLI 执行选项
 * @returns {Promise<Record<string, any> | null>}
 */
async function writeJsonDoc(cliInstance, argv, options) {
  const out = await cliInstance.write(argv, options);
  const text = typeof out?.text === 'string' ? out.text.trim() : '';
  if (text === '') return null;
  try {
    const doc = JSON.parse(text);
    return doc !== null && typeof doc === 'object' && !Array.isArray(doc) ? doc : null;
  } catch {
    return null;
  }
}

/**
 * 账本同步会重写的「文档类」目标（`dev_last.md` + `dev/current.md`）。
 *
 * **不把 `.sync.json` 算进去**：它是同步元数据（每次 sync 必写），
 * 而 `wrote[]` 的语义是「哪些账本文档内容真的变了」（plan §5.5）。
 *
 * 用户目录名由 CLI 从 `.info.json` / 环境推导，适配器不重复那套规则：
 * 直接枚举每个用户的 `dev_last.md`（`.openfeel/users/<user>/dev_last.md`，存在即纳入候选）。
 *
 * @param {string} projectRoot
 * @returns {string[]} 绝对路径候选（可能不存在）
 */
function devDocCandidates(projectRoot) {
  const files = [];
  const usersDir = join(projectRoot, '.openfeel', 'users');
  let entries = [];
  try {
    entries = readdirSync(usersDir, { withFileTypes: true });
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    if (entry.isDirectory()) files.push(join(usersDir, entry.name, 'dev_last.md'));
  }
  files.push(join(projectRoot, '.openfeel', 'dev', 'current.md'));
  return files;
}

/**
 * 快照账本文档内容（不存在 → `null`；读失败 → `null`）。
 * @param {string} projectRoot
 * @returns {Map<string, string | null>}
 */
function snapshotDevDocs(projectRoot) {
  /** @type {Map<string, string | null>} */
  const snapshot = new Map();
  for (const file of devDocCandidates(projectRoot)) {
    try {
      snapshot.set(file, readFileSync(file, 'utf-8'));
    } catch {
      snapshot.set(file, null);
    }
  }
  return snapshot;
}

/**
 * 对比同步前后的账本文档，得出**实际变更**的相对路径（POSIX 风格）。
 * @param {Map<string, string | null>} before
 * @param {Map<string, string | null>} after
 * @param {string} projectRoot
 * @returns {string[]}
 */
function diffDevDocs(before, after, projectRoot) {
  const wrote = [];
  for (const [file, content] of after) {
    if (content === null) continue;
    if (before.get(file) === content) continue;
    const rel = relative(projectRoot, file);
    wrote.push(rel.split(sep).join('/'));
  }
  return wrote;
}

/**
 * `feel_dispatch` 的当前阶段/相位解析（v1.6.0 / REQ-057）。
 *
 * 参数显式给出时零 CLI 调用；缺省时读一次 `flow next --json`（与 feel_next 同源权威）。
 * 无阶段上下文或 CLI 不可用时留空，台账行照样记录（不因派发工具阻塞调度）。
 *
 * @param {import('../adapters/cli.js').FeelCli} cli
 * @param {object} opts CLI 执行选项
 * @param {Record<string, any>} args
 * @returns {Promise<{ stage: string, phase: string }>}
 */
async function resolveDispatchFocus(cli, opts, args) {
  let stage = optionalArg(args, 'stage') ?? '';
  let phase = optionalArg(args, 'phase') ?? '';
  if (stage !== '' && phase !== '') return { stage, phase };
  try {
    const doc = await cli.json(['flow', 'next', '--json'], opts);
    if (stage === '' && typeof doc?.stage === 'string') stage = doc.stage;
    if (phase === '' && typeof doc?.phase === 'string') phase = doc.phase;
  } catch {
    // 取不到阶段 / 旧版 CLI / 未初始化：留空即可，派发记录仍然成立
  }
  return { stage, phase };
}

/**
 * 打派发方的来源标识（v1.6.0 / REQ-057）。
 *
 * `origin` / `delegationDepth` 的 DSH 读取路径**尚未由 spike 验证**（plan §2 T9：
 * 不可读则省略字段；本步按 schema 要求保留，用 `'root'` / `1` 作保守缺省，
 * 可读时取真实值）。绝不为读这两个字段改变主流程。
 *
 * @param {object} exec
 * @returns {{ origin: string, dispatchDepth: number }}
 */
function dispatchOriginOf(exec) {
  const session = exec?.agent?.session ?? {};
  const header = session.header ?? {};
  const origin = typeof header.origin === 'string' && header.origin !== ''
    ? header.origin
    : (typeof session.origin === 'string' && session.origin !== '' ? session.origin : 'root');
  const rawDepth = header.delegationDepth ?? session.delegationDepth ?? header.delegation_depth;
  const dispatchDepth = Number.isInteger(rawDepth) && rawDepth >= 0 ? rawDepth : 1;
  return { origin, dispatchDepth };
}

/**
 * 派发方会话标识（`exec.agent.session.id` 优先，缺省沿用 CLI 三级链的会话标识）。
 * @param {object} exec
 * @param {string} projectRoot
 * @returns {string}
 */
function dispatchSessionOf(exec, projectRoot) {
  const id = exec?.agent?.session?.id;
  if (typeof id === 'string' && id !== '') return id;
  try {
    return resolveSessionId(projectRoot);
  } catch {
    return '';
  }
}

/**
 * 展示层对齐（v1.5.17）：`feel_mode=disabled` 时 CLI 的 preflight 有效模式已降级为 warn
 * （`src/core/preflight.ts:resolvePreflightMode`），而适配器读到的是**宿主 env**（可能仍是 strict）。
 * 这里同步展示为 warn，避免出现「报告 strict 却实际放行」的矛盾视图。
 * @param {Record<string, any>|null|undefined} preflight readPreflightInfo 结果
 * @param {{ value?: string }|null|undefined} feelMode resolveFeelMode 结果
 * @returns {Record<string, any>|null|undefined}
 */
function applyFeelModeToPreflight(preflight, feelMode) {
  if (preflight === null || preflight === undefined || typeof preflight !== 'object') return preflight;
  if (feelMode?.value === 'disabled' && preflight.mode === 'strict') {
    return { ...preflight, mode: 'warn', downgradedByFeelMode: true };
  }
  return preflight;
}

/**
 * `feel_status` 的默认精简视图（v1.5.7）：只保留调度必需字段。
 *
 * 去掉的三块日常用不到、但每次都占大量上下文的冗余：
 * - `mode.transitionsByMode`（三份转移表，约 60 行）→ 需要时用 `feel_flow action=phases` 现取；
 * - `recovery.handoff`（交接摘要全文）→ 需要时读 `dev_last/pending.md`；
 * - `observability`（preflight/statusSync 的复制副本，与顶层字段重复）。
 *
 * 需要完整快照时传 `detail: "full"`。
 * @param {Record<string, any>} snapshot
 * @returns {Record<string, any>}
 */
export function compactStatusSnapshot(snapshot) {
  const focus = snapshot?.focus ?? {};
  const mode = snapshot?.mode ?? {};
  const recovery = snapshot?.recovery ?? {};
  const compact = {
    schemaVersion: snapshot?.schemaVersion,
    project: snapshot?.project,
    pipeline: snapshot?.pipeline,
    focus: {
      stage: focus.stage ?? '',
      phase: focus.phase ?? '',
      phaseLabel: focus.phaseLabel ?? '',
      status: focus.status ?? '',
      deps: focus.deps ?? [],
      workflowMode: focus.workflowMode ?? null,
      reviewTier: focus.reviewTier ?? null,
      effectiveReviewTier: focus.effectiveReviewTier ?? null,
      legalNextPhases: focus.legalNextPhases ?? [],
      suggestedCommand: focus.suggestedCommand ?? null,
      responsibleAgent: focus.responsibleAgent ?? null,
      guards: focus.guards ?? [],
      blockingReviews: focus.blockingReviews ?? [],
    },
    mode: {
      current: mode.current ?? null,
      source: mode.source ?? null,
      skippedPhases: mode.skippedPhases ?? [],
    },
    stages: snapshot?.stages ?? [],
    statusSync: snapshot?.statusSync ?? null,
    workflowGate: snapshot?.workflowGate ?? null,
    // v1.5.17：feel_mode 及来源（default 档/compact 档都要能看见闸是否被软关闭）
    feelMode: snapshot?.feelMode ?? null,
    // v1.5.11 D-126-04：门禁自检段（registered / cwd / cwdSource / degraded / stale /
    // lastDecision）；compact 档同样带，否则「门禁是否生效」在默认档看不见。
    guard: snapshot?.guard ?? null,
    preflight: snapshot?.preflight ?? null,
    recovery: {
      stage: recovery.stage ?? null,
      phase: recovery.phase ?? null,
      requirement: recovery.requirement ?? null,
      lastTransition: recovery.lastTransition ?? null,
      lastError: recovery.lastError ?? null,
      hasDevLast: recovery.hasDevLast === true,
      nextAction: recovery.nextAction ?? null,
    },
    revision: snapshot?.revision ?? null,
    snapshotAt: snapshot?.snapshotAt ?? null,
    stale: snapshot?.stale === true,
    // v1.5.8 / REQ-029：会话登记（compact 档同样暴露，体积可控——只含存活/近期会话）
    sessions: snapshot?.sessions ?? [],
    // v1.6.0 / REQ-057：派发台账提示段（提示级，不做硬拦；键缺失时显式 null 保持形状）
    dispatch: snapshot?.dispatch ?? null,
    // v1.6.0 / T10：动作型 next（`dispatch` / `command` / `idle`）——与 wire 的 `next` 同源
    nextAction: snapshot?.nextAction ?? null,
  };
  // 需求概览是显式开关（with_requirements），compact 档同样只在请求时带上
  if (snapshot?.requirements !== undefined) {
    compact.requirements = snapshot.requirements;
  }
  return compact;
}

/**
 * 门禁自检段的摘要告警（v1.5.11 D-126-04）：让「门禁没生效 / 判定不可信 /
 * cwd 降级」在 summary 里一眼可见，而不是藏在 JSON 深处。
 *
 * v1.5.12 / stage-127 §3-E：
 * - `skipGateCovered:true`（由调用方按 `workflowGate.reason` 以 `guard-` 开头传入）跳过
 *   `registered === false` 与 `stale` 两条 —— 它们已由门禁标题（`headlineWarning`）
 *   逐字覆盖，避免同一原因在 summary 里堆两遍；`degraded` 仍保留。
 * - `hmacWarn`（验签失败但 pid/loaded_hash 都对）只在这里渲染一行提示：不进
 *   `workflowGate`、不置 stale，见 guard-state 的 P1-6 设计。
 *
 * @param {Record<string, any> | null | undefined} guard
 * @param {{ skipGateCovered?: boolean }} [options]
 * @returns {string}
 */
export function guardWarnings(guard, options = {}) {
  if (guard === null || guard === undefined) return '';
  const skipGateCovered = options.skipGateCovered === true;
  if (guard.registered === false && !skipGateCovered) {
    return '⚠ 写入门禁未生效（guard-state 缺失或 guard 未注册），源码写入当前无门禁保护。';
  }
  if (guard.stale === true && !skipGateCovered) {
    // op-005 / P1-6：stale 也可能是「guard-state 被整体重写」（HMAC 校验失败），
    // 文案要把「篡改」说清楚，不能只怪旧进程。
    if (guard.staleReason === 'hmac') {
      return '⚠ 门禁状态被篡改或来自旧进程（guard-state 签名校验失败），判定不可信；请重启宿主后确认 feel_status.guard.stale === false。';
    }
    return '⚠ 门禁来自旧进程/旧适配器，判定不可信，请重启宿主后再写入。';
  }
  if (guard.hmacWarn === true) {
    // v1.5.12 / P1-6：签名失配但 pid/loaded_hash 都通过 → 仅提示，不影响判定
    return '⚠ 门禁状态签名失配（仅提示，不影响判定）；如显示异常可完全重启宿主。';
  }
  if (guard.degraded === true && typeof guard.cwdSource === 'string' && guard.cwdSource !== 'agent-session') {
    return `⚠ 门禁 cwd 为降级来源（cwdSource=${guard.cwdSource}），请核对 guard 段。`;
  }
  return '';
}

/**
 * 门禁标题已覆盖的原因（`guard-*`）——此时 `guardWarnings` 跳过重复项。
 *
 * @param {Record<string, any> | null | undefined} gate
 * @returns {boolean}
 */
function gateCoversGuardWarning(gate) {
  return typeof gate?.reason === 'string' && gate.reason.startsWith('guard-');
}

/**
 * 构造全部工具定义。
 *
 * @param {FeelToolContext} context
 * @returns {Array<Record<string, any>>}
 */
/** `archive delete`（出口 #54）的五类拒绝 reason → 人话（v1.6.7 / REQ-078） */
const ARCHIVE_DELETE_REASON_HINT = {
  ARCHIVE_NOT_FOUND: '归档分片不存在（或已损坏不可解析）',
  ARCHIVE_STAGE_ACTIVE: '该版本在活跃 flow.json 里仍有阶段，不是已归档版本',
  ARCHIVE_STAGE_UNFINISHED: '归档分片里仍有未完成阶段',
  ARCHIVE_BLOCKING_REVIEW: '归档分片里仍有阻塞 open 审查',
  requirements_present: '归档分片里含已归档需求，删除会一并丢失',
};

/**
 * 把 `archive delete --json` 的 legacy 拒绝翻译成带稳定码的 FeelError。
 * 拒绝文档形状 = `{schemaVersion,version,removed,path,reason}`（无 `error` 键），
 * 因此 adapters/cli.js 的 errorFromResult 只能给 FEEL_CLI_REFUSED —— 这里按 `reason` 重抛。
 * @param {unknown} error cli.json 抛出的错误
 * @param {string} version 目标版本（用户输入原值）
 */
function archiveDeleteRefusal(error, version) {
  if (!(error instanceof FeelError)) return error;
  const stdout = typeof error.detail?.stdout === 'string' ? error.detail.stdout : '';
  let doc;
  try {
    doc = JSON.parse(stdout);
  } catch {
    return error; // 非 #54 形态（envelope / 用法错误）→ 原样透传
  }
  const reason = doc?.reason;
  if (typeof reason !== 'string' || reason === '') return error;
  const hint = ARCHIVE_DELETE_REASON_HINT[reason] ?? '删除判定未通过';
  const next = reason === 'requirements_present'
    ? '确认要连需求数据一起删除，请以 force=true 重试。'
    : '请先修正归档分片或活跃集状态（或换一个版本号），本次零写盘。';
  return new FeelError(
    `归档版本 ${version} 删除被拒绝（${reason}）：${hint}。${next}`,
    { kind: 'refusal', code: reason, detail: { ...error.detail, version, reason } },
  );
}

export function createTools(context) {
  const { cli } = context;

  /**
   * 在目标项目上执行（把 cwd 锚定到解析出的项目根）。
   *
   * v1.5.12 / stage-127 §3-F：所有 `feel_*` 公共入口都先尝试**自动自愈** guard-state
   * （重启后首次 `feel_*` 即修，不要求删除任何文件）。`OPENFEEL_GUARD_SELF_HEAL=off`
   * 可关；活着的异 pid 不自动修（见 `maybeSelfHealGuardState`）。best-effort，绝不阻断。
   *
   * @param {object} exec
   * @param {Record<string, any>} args
   * @param {{ selfHeal?: boolean }} [options] `selfHeal:false` 供显式修复入口接管（避免自动修抢在显式修之前）
   * @returns {{ cwd: string, sessionCwd: string, initialized: boolean }}
   */
  const target = (exec, args, options = {}) => {
    const workspace = resolveWorkspace(exec, {
      projectPath: typeof args.project === 'string' ? args.project : undefined,
      fallback: cli.cwd,
    });
    if (options.selfHeal !== false && workspace.initialized === true) {
      try {
        maybeSelfHealGuardState(workspace.projectRoot);
      } catch {
        /* 自愈是 best-effort：任何异常都不得阻断 feel_* */
      }
    }
    return { cwd: workspace.projectRoot, sessionCwd: workspace.sessionCwd, initialized: workspace.initialized };
  };

  /**
   * 要求项目已初始化（配置可放宽）。
   * @param {{ initialized: boolean, cwd: string }} resolved
   */
  const requireInitialized = (resolved) => {
    if (resolved.initialized) return;
    throw new FeelError(
      `目录 ${resolved.cwd} 不是 OpenFeel 项目（缺少 .openfeel/）。请先在该目录执行 \`openfeel init\`，或用参数 project 指定已初始化的项目路径。`,
      { kind: 'refusal', code: 'FEEL_NOT_INITIALIZED', detail: { projectRoot: resolved.cwd } },
    );
  };

  /* ══════════════════════════ 1. feel_status ══════════════════════════ */

  const feelStatus = {
    name: 'feel_status',
    description:
      '读取 OpenFeel 项目状态快照：宏观 pipeline 相位、**每个阶段的相位**（调度目标是 phase!=done 的活跃阶段）、当前工作流模式与来源、该阶段在此模式下的**合法下一相位**、负责 Agent、审查档位、守卫与阻塞审查。默认返回 **compact** 档（调度必需字段）；`detail: "full"` 返回完整快照（含模式转移表 / 交接摘要 / 观测摘要）。模式来源的转移表请按需用 `feel_flow action=phases` / `action=mode` 现取。调度字段优先消费 `flow next --json` 权威输出（失败时回退 `flow status`/`flow mode`）。做任何推进/委派前先调用它。',
    parameters: {
      action: stringConst('status', '固定为 status（读取快照）。'),
      project: string('项目根目录（相对会话工作区或绝对路径）。缺省时从会话工作区向上回溯 .openfeel/。'),
      with_requirements: boolean('是否附带需求概览（多一次 CLI 调用）。'),
      detail: stringEnum(
        ['compact', 'full'],
        '输出档位：compact=默认，只给调度必需字段（省上下文）；full=完整快照（含 mode.transitionsByMode / recovery.handoff / observability）。',
      ),
    },
    output: { schema: envelopeSchema(), render: renderEnvelope },
    async execute(args, exec) {
      const resolved = target(exec, args);
      requireInitialized(resolved);
      return envelope('status', async () => {
        // v1.5.6 / REV-022：preflight 账本必须在 readSnapshot **之前**读——
        // `readSnapshot` 会跑 `flow status --json` / `flow next --json`，二者在 JSON 早返回前
        // 就 recordPreflight（src/commands/flow.ts），读晚了会把本次调用刚写的账本当历史 ⇒ 指标自测。
        // 读取次数不变（仍 1 次/工具），零新增 I/O。
        const preflightInfo = readPreflightInfo(resolved.cwd);
        const snapshot = await readSnapshot(cli, {
          cwd: resolved.cwd,
          signal: exec.signal,
          withRequirements: args.with_requirements === true,
        });
        snapshot.project.root = resolved.cwd;
        // v1.5.17：feel_mode 每轮现读（即时生效），供 workflowGate 与输出使用
        snapshot.feelMode = resolveFeelMode(resolved.cwd);
        // 展示一致：disabled 时 preflight 实际按 warn 放行（CLI 侧降级），这里同步展示模式
        const preflight = applyFeelModeToPreflight(preflightInfo, snapshot.feelMode);
        snapshot.statusSync = readStatusSync(resolved.cwd);
        // v1.5.11 D-126-01 登记点 ②：每次 feel_* 也记会话 cwd（门禁第 3 环兜底）。
        touchSessionCwd(exec?.agent?.session?.id, resolved.sessionCwd);
        // v1.5.11 D-126-04：门禁自检段（必须在 computeWorkflowGate 之前装配，
        // 让 workflowGate 能读到 guard.registered / cwd / stale）。
        snapshot.guard = buildGuardSection({
          root: resolved.cwd,
          hostMarker: readHostMarker(),
          live: resolveGuardCwd(exec, { cwd: cli.cwd }),
        });
        snapshot.workflowGate = computeWorkflowGate(snapshot);
        snapshot.recovery = readRecovery(resolved.cwd);
        snapshot.preflight = preflight;
        snapshot.observability = safeObservability(snapshot);
        snapshot.recovery.nextAction = snapshot.focus.suggestedCommand ?? null;
        // v1.5.8 / REQ-029：先登记本会话心跳，再读登记表（保证本次调用即可见自身条目）；
        // touchSessionFile 内部已 try/catch 静默，读失败同样降级为 []（绝不阻断主流程）。
        touchSessionFile(resolved.cwd, snapshot.focus?.stage ?? '');
        snapshot.sessions = readSessionEntries(resolved.cwd);
        // v1.6.0 / REQ-057：派发台账提示段（required / total / sincePhase / missingRoles / records）。
        // 提示级：只告知「本相位哪些角色还没派发过」，不做任何硬拦（用户裁定 ②）。
        snapshot.dispatch = safeDispatchSection(resolved.cwd, {
          stage: snapshot.focus?.stage,
          phase: snapshot.focus?.phase,
        });
        // v1.6.0 / T10：动作型 next（`dispatch` / `command` / `idle`）。
        // 同时喂给每步提醒（`rememberFocus`），让「该派发了」出现在决策点。
        snapshot.nextAction = deriveNextAction(snapshot);
        rememberFocus(snapshot, snapshot.nextAction);
        snapshot.recovery.nextAction = nextActionLine(snapshot.nextAction);
        const focus = snapshot.focus;
        // v1.5.12 / stage-127 §3-E：标题按 workflowGate.reason 选择，与 feel_next 同源（headlineWarning）
        const gateWarning = headlineWarning(snapshot);
        const staleWarning = snapshot.stale ? '⚠ 快照为降级（flow next 缺失），以 flow status 为准。' : '';
        const guardWarning = guardWarnings(snapshot.guard, {
          skipGateCovered: gateCoversGuardWarning(snapshot.workflowGate),
        });
        const data = args.detail === 'full' ? snapshot : compactStatusSnapshot(snapshot);
        return {
          data,
          summary: `${staleWarning}${gateWarning}${guardWarning}pipeline=${snapshot.pipeline.phase || '(空)'} 活跃阶段=${focus.stage || '(无)'} phase=${focus.phase || '(空)'} mode=${snapshot.mode.current}(${snapshot.mode.source}) 负责=${focus.responsibleAgent} 可推进到=[${(focus.legalNextPhases ?? []).join(', ') || '无'}]`,
          // v1.6.0 / T10：`next` 保留（旧键），内容改成动作型（dispatch/command；idle → null）
          next: toWireNext(snapshot.nextAction),
        };
      });
    },
    presentCall: () => presentCall('读取 Feel 状态', 'get'),
  };

  /* ══════════════════════════ 2. feel_next ══════════════════════════ */

  const feelNext = {
    name: 'feel_next',
    description:
      '返回「下一步该做什么、该谁做」。直接消费 `openfeel flow next --json` 的权威决策（负责 Agent / 相位标签 / 合法下一相位 / 建议命令 / 守卫 / 阻塞审查），并给出推荐工具调用与 OpenFeel 交接标记；适配器不持有相位→Agent 映射。Feel 角色在每次调度前应调用它，而不是自行推断。',
    parameters: {
      action: stringConst('next', '固定为 next（决定下一步该谁做）。'),
      project: string('项目根目录。缺省从会话工作区回溯。'),
    },
    output: { schema: envelopeSchema(), render: renderEnvelope },
    async execute(args, exec) {
      const resolved = target(exec, args);
      requireInitialized(resolved);
      return envelope('next', async () => {
        // v1.5.6 / REV-022：同 feel_status —— 账本先读，再跑会写账本的 CLI 调用。
        const preflightInfo = readPreflightInfo(resolved.cwd);
        const snapshot = await readSnapshot(cli, { cwd: resolved.cwd, signal: exec.signal });
        snapshot.project.root = resolved.cwd;
        // v1.5.17：feel_mode 每轮现读（即时生效）；preflight 展示与 CLI 降级语义对齐
        snapshot.feelMode = resolveFeelMode(resolved.cwd);
        const preflight = applyFeelModeToPreflight(preflightInfo, snapshot.feelMode);
        snapshot.statusSync = readStatusSync(resolved.cwd);
        // v1.5.11 D-126-01 登记点 ②：每次 feel_* 也记会话 cwd（门禁第 3 环兜底）。
        touchSessionCwd(exec?.agent?.session?.id, resolved.sessionCwd);
        // v1.5.11 D-126-04：门禁自检段先装配，workflowGate 才能读到 guard 状态。
        snapshot.guard = buildGuardSection({
          root: resolved.cwd,
          hostMarker: readHostMarker(),
          live: resolveGuardCwd(exec, { cwd: cli.cwd }),
        });
        snapshot.workflowGate = computeWorkflowGate(snapshot);
        snapshot.recovery = readRecovery(resolved.cwd);
        snapshot.preflight = preflight;
        snapshot.observability = safeObservability(snapshot);
        // v1.6.0 / T10：动作型 next 依赖派发台账（与 feel_status 同源；读本地 jsonl，零新增 CLI）。
        // 注意：`plan.dispatch` 是派发模板（buildDispatchTemplate），台账走 `snapshot.dispatch`。
        snapshot.dispatch = safeDispatchSection(resolved.cwd, {
          stage: snapshot.focus?.stage,
          phase: snapshot.focus?.phase,
        });
        const plan = planNextStep(snapshot);
        plan.workflowGate = snapshot.workflowGate;
        plan.feelMode = snapshot.feelMode ?? null;
        plan.guard = snapshot.guard;
        plan.preflight = snapshot.preflight;
        // v1.6.0 / T10：动作型 next（与 feel_status 同一纯函数、同一提醒状态）
        plan.nextAction = deriveNextAction(snapshot);
        rememberFocus(snapshot, plan.nextAction);
        snapshot.recovery.nextAction = nextActionLine(plan.nextAction);
        plan.recovery = snapshot.recovery;
        plan.dispatch = buildDispatchTemplate(snapshot);
        plan.observability = snapshot.observability;
        if (plan.workflowGate.required) {
          // v1.5.12 / stage-127 §3-E：与 feel_status 同一 helper（标题文案只在 workflow-gate.js）
          const gateWarning = headlineWarning({ workflowGate: plan.workflowGate });
          if (gateWarning !== '') plan.summary = `${gateWarning} ${plan.summary}`;
        }
        const guardWarning = guardWarnings(snapshot.guard, {
          skipGateCovered: gateCoversGuardWarning(snapshot.workflowGate),
        });
        if (guardWarning !== '') plan.summary = `${guardWarning} ${plan.summary}`;
        if (snapshot.stale) {
          plan.summary = `⚠ 快照为降级（flow next 缺失），以 flow status 为准。 ${plan.summary}`;
        }
        plan.revision = snapshot.revision ?? null;
        plan.snapshotAt = snapshot.snapshotAt ?? null;
        plan.stale = snapshot.stale === true;
        // v1.5.8 / REQ-029：会话登记（与 feel_status 同源；失败静默）
        touchSessionFile(resolved.cwd, snapshot.focus?.stage ?? '');
        plan.sessions = readSessionEntries(resolved.cwd);
        return {
          data: plan,
          summary: plan.summary,
          // v1.6.0 / T10：优先动作型 next；`idle` 时才回落到既有 toolCall（不破坏旧语义）
          next: toWireNext(plan.nextAction) ?? (plan.toolCall === null || plan.toolCall === undefined
            ? null
            : { tool: plan.toolCall.tool, arguments: plan.toolCall.arguments, why: `推进到 ${plan.toolCall.arguments.to}` }),
        };
      });
    },
    presentCall: () => presentCall('决定下一步', 'read'),
  };

  /* ══════════════════════════ 3. feel_flow ══════════════════════════ */

  const feelFlow = {
    name: 'feel_flow',
    description:
      '流水线操作（openfeel flow）。action=advance 推进相位（受转移表 + done 门 + blocking REV 门约束；--force 只能跳过相位合法性，**不能**绕过 blocking REV）；action=current/overview/log/metrics/retry 为只读；action=phases 列出合法相位与流转；action=mode 查看模式与来源；action=review_* 管理审查条目（REV）；action=repair 修复 flow.json；action=migrate 升级旧版 flow.json。',
    parameters: {
      action: stringEnum(
        ['advance', 'current', 'overview', 'phases', 'mode', 'log', 'metrics', 'retry', 'repair', 'migrate', 'review_add', 'review_resolve', 'review_update', 'review_remove'],
        '操作。',
        { required: true },
      ),
      stage: string('阶段 ID（advance/retry 必需；review_add 与 op 二选一；phases/mode 可选用于按阶段派生模式）。'),
      to: stringEnum(PHASES, 'advance 的目标相位。'),
      op: string('操作 ID（如 v1.2.1-stage-93.op-001）；review_add 与 stage 二选一。'),
      force: boolean('advance 时跳过相位合法性与跳跃检查（不能绕过 blocking REV 门）。'),
      dry_run: boolean('仅校验/预览，不写盘。'),
      review_tier: stringEnum(TIERS, '审查档位：full=零裁剪 / lean=裁 scheme_review / skip=再裁 plan_review。缺省不裁剪（=full）。'),
      quiet: boolean('静默非错误输出。'),
      mode: stringEnum(['full', 'fast', 'general'], 'phases 时显式指定工作流模式。'),
      last: integer('log 显示的最近条数。', { minimum: 1 }),
      rev_id: string('REV 条目 ID（review_resolve/review_update/review_remove 必需，如 REV-001）。'),
      title: string('review_add/review_update 的标题。'),
      priority: stringEnum(['high', 'medium', 'low'], 'review_update 的优先级。'),
      blocking: boolean('review_add/review_update 是否阻塞流水线（缺省视为阻塞）。'),
      auto_fix: string('review_add 的自动修复说明；设置后跳过 scheme_pending 直接推进 exec_running。'),
      prune_orphans: boolean('repair 时清理键孤儿。'),
      backup: boolean('repair 前备份为 .bak。'),
      project: string('项目根目录。'),
    },
    output: { schema: envelopeSchema(), render: renderEnvelope },
    async execute(args, exec) {
      const { cwd } = target(exec, args);
      const action = args.action;
      const opts = { cwd, signal: exec.signal };

      switch (action) {
        case 'advance': {
          const stage = requireArg(args, 'stage', action);
          const to = requireArg(args, 'to', action);
          const argv = ['flow', 'advance', '--stage', stage, '--to', to];
          pushOption(argv, '--op', args.op);
          pushFlag(argv, '--force', args.force);
          pushFlag(argv, '--dry-run', args.dry_run);
          pushOption(argv, '--review-tier', args.review_tier);
          pushFlag(argv, '--quiet', args.quiet);
          return envelope(action, async () => {
            const out = args.dry_run === true
              ? await cli.run(argv, opts)
              : await cli.run(argv, opts);
            if (out.code !== 0) throw cli.errorFromResult(out, argv);
            const snapshot = await readSnapshot(cli, opts).catch(() => undefined);
            return {
              data: { stage, to, dryRun: args.dry_run === true, output: out.stdout },
              summary: args.dry_run === true
                ? `预演通过：${stage} → ${to}（未写盘）。`
                : `${stage} 已推进到 ${to}。当前活跃阶段=${snapshot?.focus?.stage ?? '?'} phase=${snapshot?.focus?.phase ?? '?'}`,
              next: snapshot === undefined ? null : snapshotNext(snapshot),
            };
          });
        }
        case 'current':
        case 'overview':
        case 'log':
        case 'metrics':
        case 'retry':
        case 'phases':
        case 'mode': {
          const argv = ['flow', action];
          pushOption(argv, '--stage', args.stage);
          pushOption(argv, '--mode', args.mode);
          pushOption(argv, '--last', args.last);
          pushFlag(argv, '--json', true);
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            return { data, summary: `已读取 flow ${action}。` };
          });
        }
        case 'repair': {
          const argv = ['flow', 'repair'];
          pushFlag(argv, '--dry-run', args.dry_run);
          pushFlag(argv, '--backup', args.backup);
          pushFlag(argv, '--prune-orphans', args.prune_orphans);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { output: out.text }, summary: args.dry_run === true ? '修复预演完成（未写盘）。' : '修复完成。' };
          });
        }
        case 'migrate': {
          const argv = ['flow', 'migrate'];
          pushFlag(argv, '--dry-run', args.dry_run);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { output: out.text }, summary: '旧版 flow.json 迁移完成。' };
          });
        }
        case 'review_add': {
          const argv = ['flow', 'review', 'add'];
          // v1.3.4：op / stage 二选一透传（fast 无 op 场景必须能挂阶段级 REV）
          if (!args.op && !args.stage) {
            throw new FeelError('review_add 需要 op 或 stage 之一', { kind: 'usage', code: 'FEEL_BAD_USAGE' });
          }
          if (args.op) pushOption(argv, '--op', args.op);
          else pushOption(argv, '--stage', args.stage);
          pushOption(argv, '--title', requireArg(args, 'title', action));
          pushOption(argv, '--auto-fix', args.auto_fix);
          if (args.blocking !== undefined) argv.push('--blocking', args.blocking === true ? 'true' : 'false');
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { output: out.text }, summary: '审查条目已添加。' };
          });
        }
        case 'review_resolve':
        case 'review_remove': {
          const revId = requireArg(args, 'rev_id', action);
          const argv = ['flow', 'review', action === 'review_resolve' ? 'resolve' : 'remove', revId];
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { revId, output: out.text }, summary: `REV ${revId} 已${action === 'review_resolve' ? '解决' : '删除'}。` };
          });
        }
        case 'review_update': {
          const revId = requireArg(args, 'rev_id', action);
          const argv = ['flow', 'review', 'update', revId];
          pushOption(argv, '--priority', args.priority);
          pushOption(argv, '--title', args.title);
          if (args.blocking !== undefined) argv.push('--blocking', args.blocking === true ? 'true' : 'false');
          if (argv.length === 4) throw new FeelError('review_update 至少需要 priority / title / blocking 之一', { kind: 'usage', code: 'FEEL_BAD_USAGE' });
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { revId, output: out.text }, summary: `REV ${revId} 已更新。` };
          });
        }
        default:
          throw new FeelError(`未知 action: ${action}`, { kind: 'usage', code: 'FEEL_UNKNOWN_ACTION' });
      }
    },
    presentCall: (args) => presentCall(`Feel 流水线 ${args.action}`, args.action, args.stage ?? args.rev_id),
  };

  /* ══════════════════════════ 4. feel_stage ══════════════════════════ */

  const feelStage = {
    name: 'feel_stage',
    description:
      '工作阶段与 status.md 操作。action=list 列出工作阶段；action=add 添加工作阶段（建目录 + overview/status + 注册 flow.json，这是**唯一完整入口**）；action=status 查看阶段状态；action=set 原子更新 status.md 字段（状态/执行模式/自动推进/责任 Agent/工作流模式）；action=task 勾选或追加任务；action=deps 设置依赖；action=reset 复位相位；action=remove 移除阶段；action=verify 记录阶段验证证据（仅 archiving 相位；archiving→done 硬门要求 result=pass 且关联需求全部 done）。禁止直接编辑 status.md 或 flow.json。',
    parameters: {
      action: stringEnum(['list', 'add', 'status', 'set', 'task', 'deps', 'reset', 'remove', 'verify'], '操作。', { required: true }),
      stage: string('阶段 ID（如 v1.2.1-stage-93 或 stage-93）。除 list/add 外必需。'),
      deps: stringArray('依赖阶段 ID 列表（add/deps）。'),
      tasks: stringArray('初始任务列表（add）。'),
      exec_mode: stringEnum(['manual', 'auto'], '执行模式（add/set）。'),
      auto_advance: stringEnum(['enabled', 'disabled'], '自动推进（add/set）。'),
      workflow_mode: stringEnum(MODES, '工作流模式（add/set）。**general 仅需求级合法**，阶段级会被拒绝。'),
      status: stringEnum(['planned', 'review_failed', 'review_passed', 'testing', 'archiving', 'done'], '阶段粗粒度状态（set）。'),
      review_agent: string('当前责任 Agent（set，如 openfeel-executor）。'),
      task_no: integer('任务编号（task 的勾选操作）。', { minimum: 1 }),
      task_add: string('追加一条任务描述（task）。'),
      done: boolean('task：标记为已完成。'),
      undone: boolean('task：标记为未完成。'),
      to: stringEnum(PHASES, 'reset 的目标相位。'),
      dry_run: boolean('仅预览（reset/remove）。'),
      force: boolean('remove 时越过安全校验。'),
      purge: boolean('remove 时同时删除阶段目录（非 TTY 须配 force）。'),
      result: stringEnum(['pass', 'fail'], 'verify 的验证结论（pass 才满足 done 门）。'),
      kind: stringEnum(['test', 'manual', 'build'], 'verify 的验证种类。'),
      by: string('verify 的验证者（可省；缺省 = 项目用户 .info.json user）。'),
      note: string('verify 的结论摘要（进入归档摘要）。'),
      evidence: string('verify 的证据（测试命令 / 报告路径）。'),
      project: string('项目根目录。'),
    },
    output: { schema: envelopeSchema(), render: renderEnvelope },
    async execute(args, exec) {
      const { cwd } = target(exec, args);
      const action = args.action;
      const opts = { cwd, signal: exec.signal };

      switch (action) {
        case 'list': {
          return envelope(action, async () => {
            const data = await cli.json(['plan', 'stage', 'list', '--json'], opts);
            const stages = Array.isArray(data?.stages) ? data.stages : [];
            return { data, summary: `已列出工作阶段（${stages.length} 个）。` };
          });
        }
        case 'add': {
          const stage = requireArg(args, 'stage', action);
          const argv = ['plan', 'stage', 'add', stage];
          if (Array.isArray(args.deps) && args.deps.length > 0) argv.push('--deps', ...args.deps);
          if (Array.isArray(args.tasks) && args.tasks.length > 0) argv.push('--tasks', ...args.tasks);
          pushOption(argv, '--exec-mode', args.exec_mode);
          pushOption(argv, '--auto-advance', args.auto_advance);
          pushOption(argv, '--workflow-mode', args.workflow_mode);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { stage, output: out.text }, summary: `阶段 ${stage} 已添加并注册。` };
          });
        }
        case 'status': {
          const stage = args.stage === undefined ? [] : [requireArg(args, 'stage', action)];
          return envelope(action, async () => {
            const data = await cli.json(['stage', 'status', ...stage, '--json'], opts);
            return { data, summary: '已读取阶段状态。' };
          });
        }
        case 'set': {
          const stage = requireArg(args, 'stage', action);
          const argv = ['stage', 'set', stage];
          pushOption(argv, '--status', args.status);
          pushOption(argv, '--exec-mode', args.exec_mode);
          pushOption(argv, '--auto-advance', args.auto_advance);
          pushOption(argv, '--review-agent', args.review_agent);
          pushOption(argv, '--workflow-mode', args.workflow_mode);
          if (argv.length === 3) throw new FeelError('stage set 至少需要一个字段（status/exec_mode/auto_advance/review_agent/workflow_mode）', { kind: 'usage', code: 'FEEL_BAD_USAGE' });
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { stage, output: out.text }, summary: `阶段 ${stage} 字段已更新。` };
          });
        }
        case 'task': {
          const stage = requireArg(args, 'stage', action);
          const argv = ['stage', 'task', stage];
          if (args.task_no !== undefined) argv.push(String(args.task_no));
          pushOption(argv, '--add', args.task_add);
          pushFlag(argv, '--done', args.done);
          pushFlag(argv, '--undone', args.undone);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { stage, output: out.text }, summary: '阶段任务已更新。' };
          });
        }
        case 'deps': {
          const stage = requireArg(args, 'stage', action);
          const argv = ['flow', 'stage', 'set', stage];
          if (Array.isArray(args.deps) && args.deps.length > 0) argv.push('--deps', ...args.deps);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { stage, deps: args.deps ?? [], output: out.text }, summary: `阶段 ${stage} 依赖已${Array.isArray(args.deps) && args.deps.length > 0 ? '设置' : '清空'}。` };
          });
        }
        case 'reset': {
          const stage = requireArg(args, 'stage', action);
          const argv = ['flow', 'stage', 'reset', stage];
          pushOption(argv, '--to', requireArg(args, 'to', action));
          pushFlag(argv, '--dry-run', args.dry_run);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { stage, to: args.to, dryRun: args.dry_run === true, output: out.text }, summary: `阶段 ${stage} 相位已复位到 ${args.to}。` };
          });
        }
        case 'remove': {
          const stage = requireArg(args, 'stage', action);
          const argv = ['flow', 'stage', 'remove', stage];
          pushFlag(argv, '--force', args.force);
          pushFlag(argv, '--dry-run', args.dry_run);
          pushFlag(argv, '--purge', args.purge);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { stage, output: out.text }, summary: `阶段 ${stage} 已${args.dry_run === true ? '预演移除' : '移除'}。` };
          });
        }
        case 'verify': {
          const stage = requireArg(args, 'stage', action);
          const argv = ['stage', 'verify', stage];
          pushOption(argv, '--result', requireArg(args, 'result', action));
          pushOption(argv, '--kind', requireArg(args, 'kind', action));
          pushOption(argv, '--by', optionalArg(args, 'by'));
          pushOption(argv, '--note', requireArg(args, 'note', action));
          pushOption(argv, '--evidence', args.evidence);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return {
              data: { stage, result: args.result, kind: args.kind, bySource: optionalArg(args, 'by') === undefined ? 'cli-default' : 'explicit', output: out.text },
              summary: `阶段 ${stage} 验证已记录（${args.kind} / ${args.result}）。`,
            };
          });
        }
        default:
          throw new FeelError(`未知 action: ${action}`, { kind: 'usage', code: 'FEEL_UNKNOWN_ACTION' });
      }
    },
    presentCall: (args) => presentCall(`Feel 阶段 ${args.action}`, args.action, args.stage),
  };

  /* ══════════════════════════ 5. feel_op ══════════════════════════ */

  const feelOp = {
    name: 'feel_op',
    description:
      '操作方案（op）与执行结果。action=list 列出方案（含状态与模板填充度）；action=create 创建方案（draft）；action=publish 把 draft 发布为 pending；action=rename 改标题；action=remove 注销方案（不删模板文件）；action=register 补注册文件孤儿；action=attempt 记录执行结果 pass/fail（驱动重试计数）；action=retry 查询重试状态。',
    parameters: {
      action: stringEnum(['list', 'create', 'publish', 'rename', 'remove', 'register', 'attempt', 'retry'], '操作。', { required: true }),
      stage: string('阶段 ID。除 retry 外必需。'),
      op: string('操作 ID：完整 ID `<stage>.op-001`，或阶段内短 ID `op-001`（当前阶段优先；歧义/未找到会列候选并报错）。'),
      title: string('方案标题（create/rename）。'),
      result: stringEnum(['pass', 'fail'], 'attempt 的执行结果。'),
      project: string('项目根目录。'),
    },
    output: { schema: envelopeSchema(), render: renderEnvelope },
    async execute(args, exec) {
      const { cwd } = target(exec, args);
      const action = args.action;
      const opts = { cwd, signal: exec.signal };

      switch (action) {
        case 'list': {
          const argv = ['flow', 'ops', 'list'];
          pushOption(argv, '--stage', args.stage);
          argv.push('--json');
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            return { data, summary: '已列出操作方案。' };
          });
        }
        case 'create': {
          const stage = requireArg(args, 'stage', action);
          const argv = ['plan', 'scheme', 'create', stage];
          pushPositional(argv, args.title);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { stage, output: out.text }, summary: `已为 ${stage} 创建操作方案。` };
          });
        }
        case 'publish': {
          const stage = requireArg(args, 'stage', action);
          const op = requireArg(args, 'op', action);
          return envelope(action, async () => {
            const out = await cli.write(['plan', 'scheme', 'publish', stage, op], opts);
            return { data: { stage, op, output: out.text }, summary: `方案 ${op} 已发布为可执行。` };
          });
        }
        case 'rename': {
          const stage = requireArg(args, 'stage', action);
          const op = requireArg(args, 'op', action);
          const argv = ['plan', 'scheme', 'rename', stage, op];
          pushOption(argv, '--title', args.title);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { stage, op, output: out.text }, summary: `方案 ${op} 标题已更新。` };
          });
        }
        case 'remove': {
          const stage = requireArg(args, 'stage', action);
          const op = requireArg(args, 'op', action);
          return envelope(action, async () => {
            const out = await cli.write(['plan', 'scheme', 'remove', stage, op], opts);
            return { data: { stage, op, output: out.text }, summary: `方案 ${op} 已注销。` };
          });
        }
        case 'register': {
          const stage = requireArg(args, 'stage', action);
          const argv = ['plan', 'scheme', 'register', stage];
          pushPositional(argv, args.op);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { stage, output: out.text }, summary: '文件孤儿方案已补注册。' };
          });
        }
        case 'attempt': {
          const op = requireArg(args, 'op', action);
          const result = requireArg(args, 'result', action);
          return envelope(action, async () => {
            const out = await cli.write(['flow', 'attempt', '--op', op, '--result', result], opts);
            return { data: { op, result, output: out.text }, summary: `已记录 ${op} 执行结果=${result}。` };
          });
        }
        case 'retry': {
          const op = requireArg(args, 'op', action);
          return envelope(action, async () => {
            const data = await cli.json(['flow', 'retry', '--op', op, '--json'], opts);
            const attempts = typeof data?.attempts === 'number' ? data.attempts : 0;
            const max = typeof data?.maxAttempts === 'number' ? data.maxAttempts : 0;
            const exhausted = data?.exhausted === true ? '（重试次数已用尽）' : '';
            return { data, summary: `${op} 重试状态：${data?.state ?? '?'}，${attempts}/${max}${exhausted}。` };
          });
        }
        default:
          throw new FeelError(`未知 action: ${action}`, { kind: 'usage', code: 'FEEL_UNKNOWN_ACTION' });
      }
    },
    presentCall: (args) => presentCall(`Feel 方案 ${args.action}`, args.action, args.op),
  };

  /* ══════════════════════════ 6. feel_req ══════════════════════════ */

  const feelReq = {
    name: 'feel_req',
    description:
      '需求分发系统（openfeel req，7 状态）。action=add 创建需求（ID 自动分配，**单调计数器 meta.last_req_seq**：归档移走条目后也不复用 ID；可带 summary / problem / goal / acceptance / plan 一步写入正文小节——正文门要求 `## 摘要` 与 `## 目标与验收` 都写实，缺 summary 时 add start=true 会被 REQ_BODY 拦）；body 写入需求正文的业务小节（`.openfeel/requirements/*.md` 是 guard 受保护路径，`feel_req action=body` 是唯一写入口：section 必填，text 与 file 二选一，append/replace 互斥）；plan 写入需求级计划内容（`.openfeel/plan/reqs/REQ-NNN.plan.md`）：id 必填，text 与 file 二选一（text 走临时文件），须通过写实判据，force 覆盖已存在计划；list 过滤列表（include_archived=true 合并已随版本归档的需求）；show 详情（已归档需求回退读归档文件）；board 看板（7 组固定顺序）；next 推荐下一个可接取需求；claim 认领（占用校验、无 TTL）；release 释放；set 更新白名单字段；link 关联/解绑阶段；advance 显式推进状态（**done 门：关联阶段须已进入 exec_running 及之后相位即可完成——阶段是版本容器，不必先 done**）；split 拆分（子需求直接入 scheduled，父需求仅留 parent_id 溯源）；review 记录需求审查；verify 记录需求验证（**v1.5.8 完成必审验：done 门额外要求 review.result=pass 且 verification.result=pass**）；release-check 发布门（软，只读）：列出该版本 done / 未完成 / 其它需求；rollover 顺延：把未完成需求的 target_version 改到新版本并记录 carried_from。',
    parameters: {
      action: stringEnum(['add', 'body', 'plan', 'list', 'show', 'board', 'next', 'claim', 'release', 'set', 'link', 'advance', 'split', 'review', 'verify', 'complete', 'waive', 'trivial', 'release-check', 'rollover'], '操作。', { required: true }),
      id: string('需求 ID（如 REQ-001）。show/claim/release/set/advance/split/review/verify/rollover/plan 必需（rollover 与 all 互斥）。'),
      title: string('需求标题（add 必需；set 为改标题）。'),
      target_version: string('预估版本（如 v1.3.0；纯展示/过滤维度，非门禁）。'),
      priority: stringEnum(REQ_PRIORITIES, '优先级。'),
      workflow_mode: stringEnum(MODES, '需求级工作流模式（general = 无流水线，仅需求级合法）。'),
      status: stringEnum(REQ_STATUSES, '状态（list 过滤 / set 目标状态）。'),
      owner: string('认领人（claim/next 视角；缺省取 .info.json user → git config user.name）。'),
      limit: integer('next 返回候选上限。', { minimum: 1 }),
      stage: string('阶段 ID（link 必需）。'),
      requirement: string('需求 ID（link 关联用）。'),
      unlink: boolean('link 时解除该阶段的需求关联。'),
      to: string('advance 的目标状态（合法目标由引擎判定）；rollover 的目标版本。'),
      from: string('rollover 的来源版本（如 v1.5.8）。'),
      all: boolean('rollover 时顺延该版本全部未完成需求（与 id 互斥，二者必选其一）。'),
      include_archived: boolean('list 时合并已随版本归档的需求（只读）。'),
      version: string('版本号（release-check 必填，如 v1.5.8）。'),
      into: stringArray('split 的子需求标题列表（至少一项）。'),
      result: stringEnum(['pass', 'fail'], 'review/verify 的结论（pass 才满足 done 门；与 command 二选一）。'),
      command: string('verify/complete：实际执行的验证命令（真跑；exit 0 → 记 pass 并留 command/exitCode/digest，非 0 → 拒绝记录且零写盘；与 result 二选一）。'),
      kind: stringEnum(['test', 'manual', 'build'], 'verify 的验证种类。'),
      by: string('review/verify 的审查者 / 验证者（可省；缺省 = 项目用户 .info.json user）。'),
      note: string('review/verify 的结论摘要（进入归档摘要）。'),
      evidence: string('verify 的证据（测试命令 / 报告路径）。'),
      independent: boolean('review 是否独立审查（缺省 false = 自我审查，须显式标注 self-review）。'),
      claim: boolean('add 时立即认领（v1.5.23）。'),
      start: boolean('add 时直接进入 in_progress（自动 scheduled → in_progress；v1.5.25；正文未写实会被 REQ_BODY 门拒绝）。'),
      // v1.6.0-stage-132 / T13：add 时直接写正文业务小节（CLI `req add --summary/--problem/--goal/--acceptance/--plan`）。
      // 正文门（REQ_BODY_GATE）在 scheduled / in_progress / done 生效，缺省字段不传。
      summary: string('add 时写入正文 `## 摘要` 小节（Markdown；正文门要求它写实）。'),
      problem: string('add 时写入正文 `## 问题` 小节（Markdown）。'),
      goal: string('add 时写入正文 `## 目标与验收` 的「目标」子节（Markdown；正文门要求该节写实）。'),
      acceptance: string('add 时写入正文 `## 目标与验收` 的「验收」子节（Markdown；至少 1 条 `- ` / `验收` 开头的判据行）。'),
      plan: string('add 时写入正文 `## 初步规划` 小节（Markdown）。'),
      reason: string('waive / trivial 的原因（标记时必需）。'),
      revoke: boolean('waive / trivial 时撤销标记。'),
      // v1.6.0 / REQ-055（T2）：需求正文的唯一写入口（`.openfeel/requirements/*.md` 是受保护路径）
      section: string('req body 的小节名（如 摘要 / 目标与验收；元信息小节不可写）。body 必需。'),
      text: string('req body 的小节正文 / req plan 的计划全文（Markdown；与 file 二选一）。'),
      file: string('req body 的正文来源文件 / req plan 的 plan 来源文件（与 text 二选一；相对路径按项目根解析）。'),
      force: boolean('req plan 覆盖已存在计划（会冲掉手写内容；缺省拒绝且零写盘）。'),
      append: boolean('req body 追加到该小节末尾（缺省替换整节）。'),
      replace: boolean('req body 显式替换整节（缺省行为；与 append 互斥）。'),
      project: string('项目根目录。'),
    },
    output: { schema: envelopeSchema(), render: renderEnvelope },
    async execute(args, exec) {
      const { cwd } = target(exec, args);
      const action = args.action;
      const opts = { cwd, signal: exec.signal };

      switch (action) {
        case 'add': {
          const argv = ['req', 'add', requireArg(args, 'title', action)];
          pushOption(argv, '--target-version', args.target_version);
          pushOption(argv, '--priority', args.priority);
          pushOption(argv, '--workflow-mode', args.workflow_mode);
          pushFlag(argv, '--claim', args.claim);
          pushOption(argv, '--stage', args.stage);
          pushFlag(argv, '--start', args.start);
          // v1.6.0-stage-132 / T13：正文业务小节在 CLI 侧先于 `--start` 落盘，
          // 所以「add 带 summary/goal/acceptance + start」不再被正文门（REQ_BODY）拦。
          pushOption(argv, '--summary', args.summary);
          pushOption(argv, '--problem', args.problem);
          pushOption(argv, '--goal', args.goal);
          pushOption(argv, '--acceptance', args.acceptance);
          pushOption(argv, '--plan', args.plan);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { output: out.text }, summary: '需求已创建。' };
          });
        }
        case 'body': {
          // v1.6.0 / REQ-055（T2）：正文写入唯一入口。
          // `.openfeel/requirements/*.md` 是 guard 受保护路径，agent 工具直写会被拒，
          // shell 跑 openfeel 写命令同样被拒 —— 这是给正文开的唯一通道。
          const id = requireArg(args, 'id', action);
          const section = requireArg(args, 'section', action);
          // v1.6.1 / REQ-064 A64.4：`text` **不得经 argv**（多行会被截断/转义），也不得 trim
          // （首尾空行 / CRLF / `###` 子标题必须原样落盘）——只判空，随后写 os.tmpdir() 临时文件走 `--file`。
          const text = typeof args.text === 'string' && args.text.trim() !== '' ? args.text : undefined;
          const file = optionalArg(args, 'file');
          if (text === undefined && file === undefined) {
            throw new FeelError('req body 需要 text 或 file 之一（小节正文来源）', {
              kind: 'usage',
              code: 'FEEL_BAD_USAGE',
            });
          }
          if (text !== undefined && file !== undefined) {
            throw new FeelError('req body 的 text 与 file 互斥：只能给一个', {
              kind: 'usage',
              code: 'FEEL_BAD_USAGE',
            });
          }
          if (args.append === true && args.replace === true) {
            throw new FeelError('req body 的 append 与 replace 互斥：只能给一个', {
              kind: 'usage',
              code: 'FEEL_BAD_USAGE',
            });
          }
          /** @type {string | null} */
          let tempFile = null;
          if (text !== undefined) {
            tempFile = join(
              tmpdir(),
              `openfeel-req-body-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.md`,
            );
            try {
              writeFileSync(tempFile, text, 'utf-8');
            } catch (error) {
              throw new FeelError(`req body 临时正文文件写入失败：${error instanceof Error ? error.message : String(error)}`, {
                kind: 'internal',
                code: 'FEEL_INTERNAL',
              });
            }
          }
          const argv = ['req', 'body', id, '--section', section, '--json'];
          // `--text` 在适配器侧**零命中**（grep 断言）：多行正文一律走临时文件 `--file`
          pushOption(argv, '--file', tempFile ?? file);
          pushFlag(argv, '--append', args.append);
          pushFlag(argv, '--replace', args.replace);
          try {
            return await envelope(action, async () => {
              const doc = await writeJsonDoc(cli, argv, opts);
              const created = doc?.created === true;
              const lines = typeof doc?.lines === 'number' ? doc.lines : null;
              const path = typeof doc?.path === 'string' ? doc.path : null;
              const mode = created ? '新建小节' : (args.append === true ? '追加' : '替换');
              return {
                data: { ok: true, id, section, path, lines, created },
                summary: `需求 ${id} 的「${section}」已${mode}${lines === null ? '' : `（${lines} 行）`}${path === null ? '' : ` → ${path}`}。`,
              };
            });
          } finally {
            // 临时文件绝不残留（不落工作区，避免 guard / 污染；失败也清理）
            if (tempFile !== null) {
              try {
                rmSync(tempFile, { force: true });
              } catch {
                // 清理失败不掩盖主错误
              }
            }
          }
        }
        case 'plan': {
          // REQ-083：需求级计划内容写入（`.openfeel/plan/reqs/REQ-NNN.plan.md`）。
          // `text` 与 `file` 恰一；text 不经 argv（多行 / 特殊字符），一律写 os.tmpdir() 临时文件走 `--file`。
          const id = requireArg(args, 'id', action);
          const text = typeof args.text === 'string' && args.text.trim() !== '' ? args.text : undefined;
          const file = optionalArg(args, 'file');
          if (text === undefined && file === undefined) {
            throw new FeelError('req plan 需要 text 或 file 之一（计划正文来源）', {
              kind: 'usage',
              code: 'FEEL_BAD_USAGE',
            });
          }
          if (text !== undefined && file !== undefined) {
            throw new FeelError('req plan 的 text 与 file 互斥：只能给一个', {
              kind: 'usage',
              code: 'FEEL_BAD_USAGE',
            });
          }
          /** @type {string | null} */
          let tempFile = null;
          if (text !== undefined) {
            tempFile = join(
              tmpdir(),
              `openfeel-req-plan-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.md`,
            );
            try {
              writeFileSync(tempFile, text, 'utf-8');
            } catch (error) {
              throw new FeelError(`req plan 临时正文文件写入失败：${error instanceof Error ? error.message : String(error)}`, {
                kind: 'internal',
                code: 'FEEL_INTERNAL',
              });
            }
          }
          try {
            const argv = ['req', 'plan', id, '--json'];
            // `--text` 在适配器侧**零命中**（grep 断言）：多行正文一律走临时文件 `--file`
            pushOption(argv, '--file', tempFile ?? file);
            pushFlag(argv, '--force', args.force);
            return await envelope(action, async () => {
              const doc = await writeJsonDoc(cli, argv, opts);
              const created = doc?.created === true;
              const overwritten = doc?.overwritten === true;
              const lines = typeof doc?.lines === 'number' ? doc.lines : null;
              const path = typeof doc?.path === 'string' ? doc.path : null;
              return {
                data: {
                  ok: true,
                  id,
                  path,
                  lines,
                  created,
                  overwritten,
                  ...(doc?.replaced === true ? { replaced: true } : {}),
                },
                summary: `需求 ${id} 的计划已${overwritten ? '覆盖' : '写入'}${lines === null ? '' : `（${lines} 行）`}${path === null ? '' : ` → ${path}`}。`,
              };
            });
          } finally {
            // 临时文件绝不残留（不落工作区，避免 guard / 污染；失败也清理）
            if (tempFile !== null) {
              try {
                rmSync(tempFile, { force: true });
              } catch {
                // 清理失败不掩盖主错误
              }
            }
          }
        }
        case 'list': {
          const argv = ['req', 'list', '--json'];
          pushOption(argv, '--status', args.status);
          pushOption(argv, '--target-version', args.target_version);
          pushOption(argv, '--owner', args.owner);
          pushFlag(argv, '--include-archived', args.include_archived);
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            const count = Array.isArray(data?.requirements) ? data.requirements.length : 0;
            return { data, summary: `共 ${count} 条需求${args.include_archived === true ? '（含已归档）' : ''}。` };
          });
        }
        case 'board': {
          const argv = ['req', 'board', '--json'];
          pushOption(argv, '--target-version', args.target_version);
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            return { data, summary: '已读取需求看板（7 组固定顺序）。' };
          });
        }
        case 'next': {
          const argv = ['req', 'next', '--json'];
          pushOption(argv, '--owner', args.owner);
          pushOption(argv, '--limit', args.limit);
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            const picked = data?.requirement;
            return {
              data,
              summary: picked === undefined || picked === null ? '当前没有可接取的 scheduled 需求。' : `推荐接取 ${picked.id ?? ''} ${picked.title ?? ''}`.trim(),
              next: picked === undefined || picked === null || picked.id === undefined
                ? null
                : { tool: 'feel_req', arguments: { action: 'claim', id: picked.id }, why: '认领该需求以占用，防并发覆盖。' },
            };
          });
        }
        case 'show': {
          const id = requireArg(args, 'id', action);
          return envelope(action, async () => {
            const data = await cli.json(['req', 'show', id, '--json'], opts);
            return { data, summary: `已读取需求 ${id}。` };
          });
        }
        case 'claim': {
          const id = requireArg(args, 'id', action);
          const argv = ['req', 'claim', id];
          pushOption(argv, '--owner', args.owner);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { id, output: out.text }, summary: `需求 ${id} 已认领。` };
          });
        }
        case 'release': {
          const id = requireArg(args, 'id', action);
          return envelope(action, async () => {
            const out = await cli.write(['req', 'release', id], opts);
            return { data: { id, output: out.text }, summary: `需求 ${id} 已释放。` };
          });
        }
        case 'set': {
          const id = requireArg(args, 'id', action);
          const argv = ['req', 'set', id];
          pushOption(argv, '--status', args.status);
          pushOption(argv, '--title', args.title);
          pushOption(argv, '--target-version', args.target_version);
          pushOption(argv, '--priority', args.priority);
          pushOption(argv, '--workflow-mode', args.workflow_mode);
          if (argv.length === 3) throw new FeelError('req set 至少需要一个字段（status/title/target_version/priority/workflow_mode）', { kind: 'usage', code: 'FEEL_BAD_USAGE' });
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { id, output: out.text }, summary: `需求 ${id} 字段已更新。` };
          });
        }
        case 'link': {
          const stage = requireArg(args, 'stage', action);
          const argv = ['req', 'link', '--stage', stage];
          if (args.unlink === true) {
            argv.push('--unlink');
          } else {
            argv.push('--requirement', requireArg(args, 'requirement', action));
          }
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return {
              data: { stage, requirement: args.requirement ?? null, unlinked: args.unlink === true, output: out.text },
              summary: args.unlink === true ? `阶段 ${stage} 需求关联已解除。` : `阶段 ${stage} 已关联需求 ${args.requirement}。`,
            };
          });
        }
        case 'advance': {
          const id = requireArg(args, 'id', action);
          const argv = ['req', 'advance', id];
          pushOption(argv, '--to', requireArg(args, 'to', action));
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { id, to: args.to, output: out.text }, summary: `需求 ${id} 已推进到 ${args.to}。` };
          });
        }
        case 'split': {
          const id = requireArg(args, 'id', action);
          const into = Array.isArray(args.into) ? args.into.filter((item) => typeof item === 'string' && item.trim() !== '') : [];
          if (into.length === 0) {
            throw new FeelError('req split 需要至少一个 --into 子需求标题', { kind: 'usage', code: 'FEEL_BAD_USAGE' });
          }
          const argv = ['req', 'split', id, '--json'];
          for (const title of into) argv.push('--into', title);
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            const children = Array.isArray(data?.children) ? data.children : [];
            return {
              data,
              summary: `需求 ${id} 已拆分为 ${children.length} 个子需求（均已入 scheduled）。`,
              next: children.length === 0 || children[0].id === undefined
                ? null
                : { tool: 'feel_req', arguments: { action: 'next' }, why: '选取下一个可接取的子需求。' },
            };
          });
        }
        case 'review': {
          const id = requireArg(args, 'id', action);
          const argv = ['req', 'review', id];
          pushOption(argv, '--result', requireArg(args, 'result', action));
          pushOption(argv, '--by', optionalArg(args, 'by'));
          pushOption(argv, '--note', requireArg(args, 'note', action));
          // 独立 / 自我审查**恒显式标注**（自我审查在归档摘要中必须可见）
          argv.push(args.independent === true ? '--independent' : '--self');
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return {
              data: { id, result: args.result, bySource: optionalArg(args, 'by') === undefined ? 'cli-default' : 'explicit', independent: args.independent === true, output: out.text },
              summary: `需求 ${id} 审查已记录（${args.result}${args.independent === true ? '，独立' : '，自我审查'}）。`,
            };
          });
        }
        case 'verify': {
          const id = requireArg(args, 'id', action);
          const result = optionalArg(args, 'result');
          const command = optionalArg(args, 'command');
          if (result === undefined && command === undefined) {
            throw new Error(`feel: action "verify" 需要参数 "result" 或 "command" 之一`);
          }
          const argv = ['req', 'verify', id];
          pushOption(argv, '--result', result);
          pushOption(argv, '--command', command);
          pushOption(argv, '--kind', requireArg(args, 'kind', action));
          pushOption(argv, '--by', optionalArg(args, 'by'));
          pushOption(argv, '--note', requireArg(args, 'note', action));
          pushOption(argv, '--evidence', args.evidence);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return {
              data: { id, result: result ?? null, command: command ?? null, kind: args.kind, bySource: optionalArg(args, 'by') === undefined ? 'cli-default' : 'explicit', output: out.text },
              summary: `需求 ${id} 验证已记录（${args.kind} / ${result ?? 'command exit 0'}）。`,
            };
          });
        }
        case 'complete': {
          // v1.5.23 / REQ-043：一次收口（review + verify + done）
          // v1.8.0 / REQ-076 B2：`command` 与 `result` 二选一；`--json` 读回 `changed`（同载荷重放 = false）
          const id = requireArg(args, 'id', action);
          const result = optionalArg(args, 'result');
          const command = optionalArg(args, 'command');
          if (result === undefined && command === undefined) {
            throw new Error(`feel: action "complete" 需要参数 "result" 或 "command" 之一`);
          }
          const argv = ['req', 'complete', id];
          pushOption(argv, '--result', result);
          pushOption(argv, '--command', command);
          pushOption(argv, '--kind', optionalArg(args, 'kind'));
          pushOption(argv, '--note', requireArg(args, 'note', action));
          pushOption(argv, '--by', optionalArg(args, 'by'));
          pushOption(argv, '--evidence', args.evidence);
          // v1.8.0 / REQ-077 B4：只有**显式** independent 才传旗标。
          // 旧行为恒传 `--independent` / `--self`，于是「无 flag 收口」在适配器层变成了显式自审，
          // 把已存在的独立复核证据（review.by / independent / verification.kind / evidence）洗成自审。
          if (args.independent === true) { argv.push('--independent'); }
          else if (args.independent === false) { argv.push('--self'); }
          argv.push('--json');
          return envelope(action, async () => {
            // 用 write（保留 preflight 自愈）而非 json：`--json` 只是要机读 changed 位
            const out = await cli.write(argv, opts);
            const text = out.text.trim();
            const doc = text === '' ? {} : JSON.parse(text);
            const replayed = doc.changed === false;
            return {
              // 与其余 20+ action 同形：保留人读 output；JSON 文档的键叠加在上面
              data: { ...doc, output: out.text },
              summary: replayed
                ? `需求 ${id} 已是 done 且载荷一致（重放 no-op：changed=false，未写盘）。`
                : `需求 ${id} 已收口（${result ?? 'command exit 0'}）。`,
            };
          });
        }
        case 'waive':
        case 'trivial': {
          // v1.5.23 / REQ-043：豁免 / 免审验标记（--revoke 撤销）
          const id = requireArg(args, 'id', action);
          const argv = ['req', args.action, id];
          pushOption(argv, '--reason', optionalArg(args, 'reason'));
          pushOption(argv, '--by', optionalArg(args, 'by'));
          pushFlag(argv, '--revoke', args.revoke);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return {
              data: { id, revoked: args.revoke === true, output: out.text },
              summary: args.revoke === true ? `需求 ${id} 的标记已撤销。` : `需求 ${id} 已标记 ${args.action}。`,
            };
          });
        }
        case 'release-check': {
          const version = requireArg(args, 'version', action);
          return envelope(action, async () => {
            // 只读软门：CLI 恒 exit 0；未完成需求只报告，不拒绝
            const data = await cli.json(['req', 'release-check', version, '--json'], opts);
            const unfinished = Array.isArray(data?.unfinished) ? data.unfinished : [];
            return {
              data,
              summary: unfinished.length === 0
                ? `版本 ${version} 发布检查：无未完成需求，可归档。`
                : `版本 ${version} 有 ${unfinished.length} 条未完成需求：先 feel_req action=rollover 顺延，或归档时显式 allow_unfinished=true。`,
              next: unfinished.length === 0
                ? null
                : {
                  tool: 'feel_req',
                  arguments: { action: 'rollover', from: version, to: '<新版本>', all: true },
                  why: '把未完成需求顺延到新版本，再归档；确需带未完成需求归档时传 allow_unfinished=true。',
                },
            };
          });
        }
        case 'rollover': {
          const from = requireArg(args, 'from', action);
          const to = requireArg(args, 'to', action);
          const all = args.all === true;
          if (all && args.id !== undefined) {
            throw new FeelError('req rollover 的 --id 与 --all 互斥；二者只能选一个', { kind: 'usage', code: 'FEEL_BAD_USAGE' });
          }
          const argv = ['req', 'rollover', '--from', from, '--to', to];
          if (all) {
            argv.push('--all');
          } else {
            argv.push('--id', requireArg(args, 'id', action));
          }
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return {
              data: { from, to, all, id: all ? null : args.id, output: out.text },
              summary: `需求顺延已执行：${from} → ${to}。`,
            };
          });
        }
        default:
          throw new FeelError(`未知 action: ${action}`, { kind: 'usage', code: 'FEEL_UNKNOWN_ACTION' });
      }
    },
    presentCall: (args) => presentCall(`Feel 需求 ${args.action}`, args.action, args.id ?? args.title),
  };

  /* ══════════════════════════ 7. feel_checkpoint ══════════════════════════ */

  const feelCheckpoint = {
    name: 'feel_checkpoint',
    description:
      'Checkpoint 快照管理：相位推进时自动保存 flow.json 快照。action=list 列出快照（可按阶段过滤）；action=restore 从快照恢复（覆盖当前 flow.json，需 force 确认；可用 stage 做选择性回退、dry_run 预览差异）。',
    parameters: {
      action: stringEnum(['list', 'restore'], '操作。', { required: true }),
      stage: string('阶段 ID（list 过滤 / restore 选择性回退）。'),
      checkpoint_file: string('快照文件名（restore 必需，如 v1.2.1-stage-93-20260807T162300-exec_running.json）。'),
      force: boolean('restore 确认（覆盖当前 flow.json）。'),
      dry_run: boolean('restore 仅预览差异。'),
      project: string('项目根目录。'),
    },
    output: { schema: envelopeSchema(), render: renderEnvelope },
    async execute(args, exec) {
      const { cwd } = target(exec, args);
      const action = args.action;
      const opts = { cwd, signal: exec.signal };

      if (action === 'list') {
        const argv = ['flow', 'checkpoint', 'list'];
        pushPositional(argv, args.stage);
        argv.push('--json');
        return envelope(action, async () => {
          const data = await cli.json(argv, opts);
          return { data, summary: '已列出 Checkpoint 快照。' };
        });
      }

      const file = requireArg(args, 'checkpoint_file', action);
      const argv = ['flow', 'checkpoint', 'restore', file];
      pushFlag(argv, '--force', args.force);
      pushOption(argv, '--stage', args.stage);
      pushFlag(argv, '--dry-run', args.dry_run);
      if (args.dry_run !== true && args.force !== true) {
        throw new FeelError('restore 会覆盖当前 flow.json；请显式传 force=true 确认，或先用 dry_run=true 预览差异。', {
          kind: 'usage',
          code: 'FEEL_RESTORE_NEEDS_FORCE',
        });
      }
      return envelope(action, async () => {
        const out = await cli.write(argv, opts);
        return {
          data: { checkpointFile: file, stage: args.stage ?? null, dryRun: args.dry_run === true, output: out.text },
          summary: args.dry_run === true ? '已预览恢复差异（未写盘）。' : `已从 ${file} 恢复 flow.json。`,
        };
      });
    },
    presentCall: (args) => presentCall(`Feel Checkpoint ${args.action}`, args.action, args.checkpoint_file),
  };

  /* ══════════════════════════ 8. feel_archive ══════════════════════════ */

  const feelArchive = {
    name: 'feel_archive',
    description:
      '版本管理。action=list 列出已归档版本；action=show 查看某归档版本；action=create 执行 flow.json 版本分片归档（判据门：该版本全部阶段 done **且** 无 blocking open REV；**无 force 覆盖**；归档后该版本阶段**与该版本的终态需求**从 flow.json 移除，移入归档文件）；action=delete 删除误归档的版本分片并从 flow.json 索引移除（**不可逆**：缺省拒绝 `ARCHIVE_STAGE_ACTIVE` / `ARCHIVE_STAGE_UNFINISHED` / `ARCHIVE_BLOCKING_REVIEW` / `ARCHIVE_NOT_FOUND` 四类，分片含已归档需求时须 force=true；dry_run=true 只预览零写盘）；action=merge 把一个或多个已归档分片（from 数组）并入目标分片（into）：合并 stages/requirements/reviews/log、更新 meta.archived_versions（去掉被并版本、保留目标）、删除被并分片、flow log 追加 archive_merge；拒绝 `ARCHIVE_NOT_FOUND` / `ARCHIVE_SHARD_CORRUPT` / `ARCHIVE_ID_CONFLICT`（分片损坏 / stage·requirement·review ID 冲突 / from==into 等 `INVALID_ARGUMENT`，均零写盘）；dry_run=true 只预览零写盘；action=stage_summary 是**另一个**功能（顶层 openfeel archive <stage>，生成阶段摘要到 .openfeel/log/，不动 flow.json）。**发布软门（v1.5.8 / REQ-030）**：该版本仍有未完成需求（非 done/cancelled/rejected）时缺省拒绝且零写盘，须先 `feel_req action=rollover` 顺延，或显式传 allow_unfinished=true 放行。v1.2.4 起 stage_summary **拒绝覆盖**已存在的归档文件（`ARCHIVE_EXISTS`，零写盘）；确需覆盖须传 force=true。',
    parameters: {
      action: stringEnum(['list', 'show', 'create', 'delete', 'merge', 'stage_summary'], '操作。', { required: true }),
      version: string('版本号（如 v1.2.0；前缀 v 可省略）。show/create/delete 必需。'),
      from: stringArray('merge 必需：被并入的归档版本号列表（如 ["v1.6.7","v1.6.8","v1.6.9"]；前缀 v 可省略）。'),
      into: string('merge 必需：目标归档版本号（如 "v1.6.6"；前缀 v 可省略）。'),
      stage: string('阶段 ID（stage_summary 必需）。'),
      dry_run: boolean('create 仅预览判据与将归档内容，零写盘；delete 仅预览删除判定（免 confirm，零写盘）。'),
      allow_unfinished: boolean('create 显式放行「该版本仍有未完成需求」（发布软门；缺省拒绝）。'),
      force: boolean('stage_summary 覆盖已存在的归档文件（默认拒绝；覆盖会冲掉既有摘要）；delete 放行「分片含已归档需求」（需求数据随分片删除）。'),
      confirm: boolean('delete 破坏性确认（false/省略 = 由工具自动传 `--confirm <version>` 版本回显；显式 false 则不传，用于观测拒绝形态）。'),
      project: string('项目根目录。'),
    },
    output: { schema: envelopeSchema(), render: renderEnvelope },
    async execute(args, exec) {
      const { cwd } = target(exec, args);
      const action = args.action;
      const opts = { cwd, signal: exec.signal };

      switch (action) {
        case 'list':
          return envelope(action, async () => {
            const data = await cli.json(['flow', 'archive', 'list', '--json'], opts);
            const versions = Array.isArray(data?.versions) ? data.versions : [];
            return { data, summary: `已归档 ${versions.length} 个版本。` };
          });
        case 'show': {
          const version = requireArg(args, 'version', action);
          return envelope(action, async () => {
            const data = await cli.json(['flow', 'archive', 'show', version, '--json'], opts);
            return { data, summary: `已读取归档版本 ${version}。` };
          });
        }
        case 'create': {
          const version = requireArg(args, 'version', action);
          const argv = ['flow', 'archive', version, '--json'];
          pushFlag(argv, '--dry-run', args.dry_run);
          pushFlag(argv, '--allow-unfinished', args.allow_unfinished);
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            return {
              data,
              summary: args.dry_run === true ? `归档判据预演（${version}）：未写盘。` : `版本 ${version} 已分片归档。`,
            };
          });
        }
        case 'delete': {
          // v1.6.7 / REQ-078：delete 出口 #54 的拒绝是 **legacy 形态**（`{schemaVersion,version,removed,path,reason}`，
          // 无 `error` 键），adapters/cli.js 只能给 FEEL_CLI_REFUSED；这里按 `reason` 重抛，让模型看到稳定码。
          const version = requireArg(args, 'version', action);
          const argv = ['archive', 'delete', version, '--json'];
          pushFlag(argv, '--dry-run', args.dry_run);
          pushFlag(argv, '--force', args.force);
          // confirm 缺省（true）= 自动传版本回显串；显式 false 时不传（用于观测拒绝形态）
          if (args.dry_run !== true && args.confirm !== false) {
            argv.push('--confirm', version);
          }
          return envelope(action, async () => {
            try {
              const data = await cli.json(argv, opts);
              const removed = data?.removed === true;
              return {
                data,
                summary: args.dry_run === true
                  ? `删除预演（${version}）：${removed ? '可删除' : '可删除（未写盘）'}。`
                  : `归档版本 ${version} 已删除（分片 + 索引）。`,
              };
            } catch (error) {
              throw archiveDeleteRefusal(error, version);
            }
          });
        }
        case 'merge': {
          // REQ-087：archive merge 出口 #55（拒绝为 envelope 形态，errorFromResult 自动映射稳定码）
          if (
            !Array.isArray(args.from)
            || args.from.length === 0
            || args.from.some((v) => typeof v !== 'string' || v.trim() === '')
          ) {
            throw new FeelError('merge 需要 from：非空的归档版本号数组（如 ["v1.6.7","v1.6.8","v1.6.9"]）。', {
              kind: 'usage',
              code: 'FEEL_BAD_USAGE',
            });
          }
          const from = args.from.map((v) => v.trim());
          const into = requireArg(args, 'into', action);
          const argv = ['archive', 'merge', ...from, '--into', into, '--json'];
          pushFlag(argv, '--dry-run', args.dry_run);
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            const counts = data && typeof data.counts === 'object' && data.counts !== null ? data.counts : {};
            const countText = `阶段 ${counts.stages ?? 0} / 审查 ${counts.reviews ?? 0} / 日志 ${counts.log ?? 0} / 需求 ${counts.requirements ?? 0}`;
            return {
              data,
              summary: args.dry_run === true
                ? `合并预演（${from.join(', ')} → ${into}）：${countText}；未写盘。`
                : `已把归档版本 ${from.join(', ')} 并入 ${into}（${countText}）；源分片已删除。`,
            };
          });
        }
        case 'stage_summary': {
          const stage = requireArg(args, 'stage', action);
          return envelope(action, async () => {
            // 出口 #33（json-contract §5）：archive <stage> --json。
            // v1.2.4 起 CLI 会**拒绝覆盖**已存在的归档文件（ARCHIVE_EXISTS / refusal /
            // 零写盘）；force=true 才显式覆盖。这里把拒绝翻译成可操作的提示，
            // 而不是让模型盲目重试。
            const argv = ['archive', stage, '--json'];
            if (args.force === true) argv.push('--force');
            try {
              const data = await cli.json(argv, opts);
              const ops = typeof data?.opsCount === 'number' ? data.opsCount : 0;
              const reviews = typeof data?.reviewsCount === 'number' ? data.reviewsCount : 0;
              return {
                data,
                summary: args.force === true
                  ? `阶段 ${stage} 归档已**覆盖重写**：${ops} 个 op、${reviews} 条 REV。`
                  : `阶段 ${stage} 摘要已归档：${ops} 个 op、${reviews} 条 REV。`,
              };
            } catch (error) {
              if (error instanceof FeelError && error.code === 'ARCHIVE_EXISTS') {
                throw new FeelError(
                  `阶段 ${stage} 的归档文件已存在，OpenFeel 已拒绝覆盖且未写盘。\n`
                    + '如确认要用自动生成的内容**覆盖**既有摘要（会丢失人工整理内容），请以 force=true 重试；'
                    + '否则无需任何操作——既有归档保持不变。',
                  { kind: 'refusal', code: 'ARCHIVE_EXISTS', detail: { ...error.detail, stage } },
                );
              }
              throw error;
            }
          });
        }
        default:
          throw new FeelError(`未知 action: ${action}`, { kind: 'usage', code: 'FEEL_UNKNOWN_ACTION' });
      }
    },
    presentCall: (args) => presentCall(`Feel 版本 ${args.action}`, args.action, args.version),
  };

  /* ══════════════════════════ 9. feel_kb ══════════════════════════ */

  const feelKb = {
    name: 'feel_kb',
    description:
      '知识库（.openfeel/kb/，4 个固定分类）。action=list 按分类列出；action=add 添加条目；action=search 关键词检索（大小写不敏感子串，带高亮）；action=index 索引概览；action=dedup 相似度检查（只读建议，阈值默认 0.8）。沉淀前先去重。',
    parameters: {
      action: stringEnum(['list', 'add', 'search', 'index', 'dedup'], '操作。', { required: true }),
      category: stringEnum(KB_CATEGORIES, '分类（list 过滤 / add 必需 / dedup 限定）。'),
      title: string('条目标题（add 必需）。'),
      content: string('条目内容（add；省略则从 stdin 读，本适配器要求显式提供）。'),
      query: string('搜索关键词（search 必需）。'),
      limit: integer('search 结果上限。', { minimum: 1 }),
      offset: integer('search 偏移量。', { minimum: 0 }),
      threshold: string('dedup 相似度阈值 0~1（默认 0.8）。'),
      project: string('项目根目录。'),
    },
    output: { schema: envelopeSchema(), render: renderEnvelope },
    async execute(args, exec) {
      const { cwd } = target(exec, args);
      const action = args.action;
      const opts = { cwd, signal: exec.signal };

      switch (action) {
        case 'list': {
          const argv = ['knowledge', 'list'];
          pushOption(argv, '--type', args.category);
          argv.push('--json');
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            return { data, summary: '已列出知识条目。' };
          });
        }
        case 'add': {
          const category = requireArg(args, 'category', action);
          const title = requireArg(args, 'title', action);
          const argv = ['knowledge', 'add', category, title];
          pushOption(argv, '--content', requireArg(args, 'content', action));
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { category, title, output: out.text }, summary: `知识条目「${title}」已归档到 ${category}。` };
          });
        }
        case 'search': {
          const query = requireArg(args, 'query', action);
          const argv = ['knowledge', 'search', query];
          pushOption(argv, '--limit', args.limit);
          pushOption(argv, '--offset', args.offset);
          argv.push('--json');
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            return { data, summary: `已检索「${query}」。` };
          });
        }
        case 'index':
          return envelope(action, async () => {
            const data = await cli.json(['knowledge', 'index', '--json'], opts);
            return { data, summary: '已读取知识库索引概览。' };
          });
        case 'dedup': {
          const content = requireArg(args, 'content', action);
          const argv = ['knowledge', 'dedup', content];
          pushOption(argv, '--category', args.category);
          pushOption(argv, '--threshold', args.threshold);
          argv.push('--json');
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            return { data, summary: '已检查相似知识条目（只读）。' };
          });
        }
        default:
          throw new FeelError(`未知 action: ${action}`, { kind: 'usage', code: 'FEEL_UNKNOWN_ACTION' });
      }
    },
    presentCall: (args) => presentCall(`Feel 知识库 ${args.action}`, args.action, args.query ?? args.title),
  };

  /* ══════════════════════════ 10. feel_verify ══════════════════════════ */

  const feelVerify = {
    name: 'feel_verify',
    description:
      '健康检查与对账。action=health 全面检查 flow.json / 跨文件一致性 / 僵尸状态 / config.yaml（fix=true 时以 flow.json 为权威回写 status.md 的状态字段）；action=lint 项目健康检查（i18n 键一致性 / kb 引用有效性）；action=adherence 遵守率四指标（主会话写占比 / 每需求 executor 派发 / 账本同步间隔 / 门禁拒绝率，每键带 definition，只读不改门禁）；action=recover 跨会话上下文恢复（流水线状态、阻塞原因、待处理任务），换会话或中断后先跑它；action=project 结构化项目概览；action=config_get / config_set 读写项目配置（workflow_mode / auto_advance / merge_mode / execution_mode）；action=config_unset 删除项目配置键（defaults.X 或顶层段如 models，走同一 CLI）。',
    parameters: {
      action: stringEnum(['health', 'lint', 'adherence', 'recover', 'project', 'config_get', 'config_set', 'config_effective', 'config_unset'], '操作。', { required: true }),
      quick: boolean('health 仅检查关键项。'),
      fix: boolean('health 以 flow.json 为权威回写 status.md 状态字段。'),
      dry_run: boolean('health fix 仅预览。'),
      target: stringEnum(['i18n', 'kb'], 'lint 的目标。'),
      key: string('配置键（config_get/config_set/config_unset；支持 defaults.X 或 X；unset 另支持顶层段如 models）。'),
      value: string('配置值（config_set）。'),
      sync_stages: boolean('config_set 时同步写入所有已注册阶段的 status.md。'),
      project: string('项目根目录。'),
    },
    output: { schema: envelopeSchema(), render: renderEnvelope },
    async execute(args, exec) {
      const action = args.action;
      // v1.5.12 / stage-127 §3-F：显式修复入口（`health fix=true`）由本工具接管自愈，
      // 避免 `target()` 的自动自愈抢在显式修复之前把「旧→新」证据修掉。
      const repairing = action === 'health' && args.fix === true && args.dry_run !== true;
      const { cwd } = target(exec, args, { selfHeal: !repairing });
      const opts = { cwd, signal: exec.signal };

      switch (action) {
        case 'health': {
          const argv = ['flow', 'health', '--json'];
          pushFlag(argv, '--quick', args.quick);
          pushFlag(argv, '--fix', args.fix);
          pushFlag(argv, '--dry-run', args.dry_run);
          return envelope(action, async () => {
            // 显式修复：身份只来自 marker + 当前宿主 pid（不接受工具参数）。
            const guardRepair = repairing
              ? repairGuardState(cwd, { hostMarker: readHostMarker(), tool: 'feel_verify' })
              : null;
            let data = await cli.json(argv, opts);
            let repairNote = '';
            if (guardRepair !== null) {
              if (guardRepair.ok === true) {
                const health = typeof data?.health === 'object' && data.health !== null ? data.health : {};
                data = { ...data, health: { ...health, guardRepair } };
                repairNote = guardRepair.changed === true
                  ? `门禁自证已修复（pid ${guardRepair.old?.pid ?? '(无)'}→${guardRepair.next?.pid ?? process.pid}，hash ${String(guardRepair.old?.loaded_hash ?? '(无)').slice(0, 8)}→${String(guardRepair.next?.loaded_hash ?? '').slice(0, 8)}）。`
                  : '门禁自证已可信（无需修复）。';
              } else {
                data = { ...data, health: { ...(typeof data?.health === 'object' && data.health !== null ? data.health : {}), guardRepair } };
                repairNote = `⚠ 门禁自愈失败：${guardRepair.reason ?? 'unknown'}（marker 缺失请重启宿主）。`;
              }
            }
            return { data, summary: `已执行流水线健康检查。${repairNote}` };
          });
        }
        case 'lint': {
          const target = args.target ?? 'kb';
          return envelope(action, async () => {
            const data = await cli.json(['lint', target, '--json'], opts);
            const ok = data?.ok !== false;
            const issues = Array.isArray(data?.issues) ? data.issues.length : 0;
            return { data, summary: `lint ${target} ${ok ? '通过' : '发现问题'}（${issues} 项）。` };
          });
        }
        // v1.6.1 / REQ-066 A66.3：遵守率四指标出口（选定出口，不新增 CLI 子命令/工具；
        // 数据源与 CLI `lint adherence --json` 同源，只读展示、不产生任何 deny）。
        case 'adherence':
          return envelope(action, async () => {
            const data = await cli.json(['lint', 'adherence', '--json'], opts);
            const valueOf = (key) => (data?.[key] && typeof data[key] === 'object' ? data[key].value : null);
            const label = (value) => (value === null || value === undefined ? 'null（样本不足）' : String(value));
            return {
              data,
              summary: `遵守率：main_write_ratio=${label(valueOf('main_write_ratio'))} subagent_per_req=${label(valueOf('subagent_per_req'))} sync_gap=${label(valueOf('sync_gap'))} violation_rate=${label(valueOf('violation_rate'))}（definition 见 details）。`,
            };
          });
        case 'recover':
          return envelope(action, async () => {
            const data = await cli.json(['flow', 'recover', '--json'], opts);
            const pending = Array.isArray(data?.pendingTasks) ? data.pendingTasks.length : 0;
            const blocked = typeof data?.blockedBy === 'string' && data.blockedBy !== '' ? `，阻塞：${data.blockedBy}` : '';
            return { data, summary: `已恢复跨会话上下文：阶段状态=${data?.stageStatus ?? '(未知)'}，待处理任务 ${pending} 项${blocked}。` };
          });
        case 'project':
          return envelope(action, async () => {
            const data = await cli.json(['project', 'overview', '--json'], opts);
            return { data, summary: '已输出项目概览。' };
          });
        case 'config_get': {
          // v1.2.4 起 `config get` 无 key 不再报 key-required，而是 `--all` 返回全量。
          // 有 key 时保持原行为。
          const argv = ['config', 'get'];
          if (args.key === undefined || args.key === '') {
            argv.push('--all', '--json');
          } else {
            argv.push(args.key, '--json');
          }
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            const summary = args.key === undefined || args.key === ''
              ? `已读取全量配置（scope=${data?.scope ?? '?'}）。`
              : `已读取配置 ${args.key} = ${JSON.stringify(data?.value)}（scope=${data?.scope ?? '?'}）。`;
            return { data, summary };
          });
        }
        case 'config_effective': {
          const argv = ['config', 'effective'];
          pushPositional(argv, args.key);
          argv.push('--json');
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            return { data, summary: '已读取配置有效值与来源。' };
          });
        }
        case 'config_set': {
          const key = requireArg(args, 'key', action);
          const value = requireArg(args, 'value', action);
          const argv = ['config', 'set', key, value];
          pushFlag(argv, '--sync-stages', args.sync_stages);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { key, value, output: out.text }, summary: `配置 ${key} 已设为 ${value}。` };
          });
        }
        case 'config_unset': {
          // v1.6.5 / REQ-073 A73.5：只扩 action，不新增工具（工具数仍 15）。
          // 走同一 CLI 出口（`config unset <key> --json`）：键不存在时 CLI exit 1 → json() 抛 refusal，
          // 与「删除失败」语义一致；成功时返回 {schemaVersion,key,removed,path}。
          const key = requireArg(args, 'key', action);
          const argv = ['config', 'unset', key, '--json'];
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            const removed = data?.removed === true;
            return {
              data,
              summary: removed
                ? `配置 ${key} 已删除（${data?.path ?? '?'}）。`
                : `配置 ${key} 不存在，未删除（${data?.reason ?? 'not_found'}）。`,
            };
          });
        }
        default:
          throw new FeelError(`未知 action: ${action}`, { kind: 'usage', code: 'FEEL_UNKNOWN_ACTION' });
      }
    },
    presentCall: (args) => presentCall(`Feel 校验 ${args.action}`, args.action, args.key ?? args.target),
  };

  /* ══════════════════════════ 11. feel_review ══════════════════════════ */

  const feelReview = {
    name: 'feel_review',
    description:
      '审查条目（REV）视图。action=list 列出（可按 op 过滤）；action=accept 验收（标记 closed）。新增/修改/删除请用 feel_flow 的 review_add / review_update / review_remove。blocking 未被显式设为 false 的 open REV 会阻塞进入 done 与版本归档。',
    parameters: {
      action: stringEnum(['list', 'accept'], '操作。', { required: true }),
      op: string('按操作 ID 过滤（list）。'),
      rev_id: string('REV 条目 ID（accept 必需）。'),
      project: string('项目根目录。'),
    },
    output: { schema: envelopeSchema(), render: renderEnvelope },
    async execute(args, exec) {
      const { cwd } = target(exec, args);
      const action = args.action;
      const opts = { cwd, signal: exec.signal };

      if (action === 'list') {
        const argv = ['view', 'list'];
        pushOption(argv, '--op', args.op);
        argv.push('--json');
        return envelope(action, async () => {
          const data = await cli.json(argv, opts);
          const total = Array.isArray(data?.reviews) ? data.reviews.length : Array.isArray(data?.items) ? data.items.length : 0;
          return { data, summary: `已列出审查条目（${total} 条）。` };
        });
      }

      const revId = requireArg(args, 'rev_id', action);
      return envelope(action, async () => {
        const out = await cli.write(['view', 'accept', revId], opts);
        return { data: { revId, output: out.text }, summary: `REV ${revId} 已验收（closed）。` };
      });
    },
    presentCall: (args) => presentCall(`Feel 审查 ${args.action}`, args.action, args.rev_id),
  };

  /* ══════════════════════════ 12. feel_plan ══════════════════════════ */

  const feelPlan = {
    name: 'feel_plan',
    description:
      '计划与路线图。action=stage_add 是 feel_stage.add 的别名（完整入口）；action=stage_list 列出工作阶段；action=scheme_list 列出操作方案；action=roadmap_create 创建版本分期大纲；action=roadmap_show 查看大纲；action=instructions 为指定 artifact 生成结构化指令（XML 或 JSON）。',
    parameters: {
      action: stringEnum(['stage_list', 'scheme_list', 'roadmap_create', 'roadmap_show', 'instructions'], '操作。', { required: true }),
      stage: string('阶段 ID（scheme_list 过滤）。'),
      version: string('版本号（roadmap_create 必需，如 1.0；roadmap_show 可选）。'),
      artifact: string('artifact ID（instructions 必需，如 proposal / implementation）。'),
      change: string('变更名称（instructions 的 --change）。'),
      json: boolean('instructions 以 JSON 输出。'),
      project: string('项目根目录。'),
    },
    output: { schema: envelopeSchema(), render: renderEnvelope },
    async execute(args, exec) {
      const { cwd } = target(exec, args);
      const action = args.action;
      const opts = { cwd, signal: exec.signal };

      switch (action) {
        case 'stage_list':
          return envelope(action, async () => {
            const data = await cli.json(['plan', 'stage', 'list', '--json'], opts);
            const stages = Array.isArray(data?.stages) ? data.stages : [];
            return { data, summary: `已列出工作阶段（${stages.length} 个）。` };
          });
        case 'scheme_list': {
          const argv = ['plan', 'scheme', 'list'];
          pushPositional(argv, args.stage);
          argv.push('--json');
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            return { data, summary: '已列出操作方案。' };
          });
        }
        case 'roadmap_create': {
          const version = requireArg(args, 'version', action);
          return envelope(action, async () => {
            const out = await cli.write(['roadmap', 'create', version], opts);
            return { data: { version, output: out.text }, summary: `已创建 ${version} 分期大纲。` };
          });
        }
        case 'roadmap_show': {
          const argv = ['roadmap', 'show'];
          pushPositional(argv, args.version);
          argv.push('--json');
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            const milestones = Array.isArray(data?.milestones) ? data.milestones.length : 0;
            // 不传版本时 CLI 返回空态 { version: null, milestones: [] }（不自动发现版本）。
            const summary = data?.version === null || data?.version === undefined
              ? '未指定版本：roadmap show --json 不自动发现版本，请显式传 version。'
              : `已读取 ${data.version} 分期大纲（${milestones} 个里程碑）。`;
            return { data, summary };
          });
        }
        case 'instructions': {
          const artifact = requireArg(args, 'artifact', action);
          const argv = ['instructions', artifact];
          pushOption(argv, '--change', args.change);
          pushFlag(argv, '--json', args.json);
          return envelope(action, async () => {
            // `instructions` 默认产出 XML 文本；显式 json=true 时按 JSON 解析，
            // 避免把结构化结果当字符串塞给模型。
            if (args.json === true) {
              const data = await cli.json(argv, opts);
              return { data, summary: `已生成 ${artifact} 的结构化指令（JSON）。` };
            }
            const out = await cli.text(argv, opts);
            return { data: { artifact, format: 'xml', output: out.text }, summary: `已生成 ${artifact} 的结构化指令（XML）。` };
          });
        }
        default:
          throw new FeelError(`未知 action: ${action}`, { kind: 'usage', code: 'FEEL_UNKNOWN_ACTION' });
      }
    },
    presentCall: (args) => presentCall(`Feel 计划 ${args.action}`, args.action, args.artifact ?? args.version),
  };

  /* ══════════════════════════ 13. feel_model ══════════════════════════ */

  const feelModel = {
    name: 'feel_model',
    description:
      'Agent 模型配置（两层级：global / project；v1.6.3 起 default 层已移除，action=set 传 scope=default 会被 CLI 拒绝）。action=list 列出所有 agent 的模型；action=get 读取某 agent 的模型；action=set 设置某 agent 的模型。注意：这是 OpenFeel 的**模型意识**配置，不改变 DSH 实际使用的模型；用户主权键 model 在部署时永不被覆盖。',
    parameters: {
      action: stringEnum(['list', 'get', 'set'], '操作。', { required: true }),
      agent: string('Agent ID（get/set 必需，如 openfeel-executor）。'),
      model: string('模型 ID（set 必需，格式 provider/model-id，如 sample-provider/sample-model）。'),
      scope: stringEnum(['global', 'project'], '层级，缺省 project。'),
      project: string('项目根目录。'),
    },
    output: { schema: envelopeSchema(), render: renderEnvelope },
    async execute(args, exec) {
      const { cwd } = target(exec, args);
      const action = args.action;
      const opts = { cwd, signal: exec.signal };

      switch (action) {
        case 'list': {
          const argv = ['model', 'list'];
          pushOption(argv, '--scope', args.scope);
          argv.push('--json');
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            const agents = Array.isArray(data?.agents) ? data.agents.length : 0;
            // scope 为 null 表示「未指定层级 → 展示生效值」，不是缺失。
            const scopeLabel = data?.scope === null || data?.scope === undefined
              ? '生效值（未指定层级）'
              : String(data.scope);
            return { data, summary: `已列出 agent 模型配置（${agents} 个，scope=${scopeLabel}）。` };
          });
        }
        case 'get': {
          const agent = requireArg(args, 'agent', action);
          const argv = ['model', 'get', agent];
          pushOption(argv, '--scope', args.scope);
          argv.push('--json');
          return envelope(action, async () => {
            const data = await cli.json(argv, opts);
            const summary = data?.model === null || data?.model === undefined
              ? `${agent} 未配置模型（未命中任何层级）。`
              : `${agent} 的模型：${data.model}（provider=${data.provider ?? '?'}，来源=${data.source ?? '?'}）。`;
            return { data, summary };
          });
        }
        case 'set': {
          const agent = requireArg(args, 'agent', action);
          const model = requireArg(args, 'model', action);
          const argv = ['model', 'set', agent, model];
          pushOption(argv, '--scope', args.scope);
          return envelope(action, async () => {
            const out = await cli.write(argv, opts);
            return { data: { agent, model, output: out.text }, summary: `${agent} 的模型已设为 ${model}。` };
          });
        }
        default:
          throw new FeelError(`未知 action: ${action}`, { kind: 'usage', code: 'FEEL_UNKNOWN_ACTION' });
      }
    },
    presentCall: (args) => presentCall(`Feel 模型 ${args.action}`, args.action, args.agent),
  };

  /* ══════════════════════════ 14. feel_dispatch ══════════════════════════ */

  const feelDispatch = {
    name: 'feel_dispatch',
    description:
      '派发台账：把「派给谁、派什么、允许写哪些文件」记进 `.openfeel/dev/dispatch.jsonl`（一行一条 JSON，字段见 plan §5.4）。action=record 记录一次派发（同 `leadSessionId+taskId+goal` 5 分钟内去重，返回既有 `dispatchId`）；action=finish 按 `dispatchId` **原地补写**闭环字段 `closing{status,artifacts,durationMs,summary}` + 顶层 `closedAt`（行数/行序不变，重复 finish 内容相同 → 幂等 `changed:false`，未知 id → 报错）；**finish 的 `summary` 首行必须以判定词开头**（`done:` / `failed:` / `blocked:`，或首词 done/failed/完成/失败/阻塞），否则拒绝且零写盘；action=list 读最近 20 条。该文件受 guard 保护：只能经本工具写入，`write`/`edit`/shell 直写会被拒绝。台账是**提示级观测**（不做硬拦），`feel_status.dispatch` 汇总 `required / total / sincePhase / open / closedRatio / missingRoles / records`。',
    parameters: {
      action: stringEnum(['record', 'finish', 'list'], '操作。', { required: true }),
      target_agent: string('目标子 agent 名（如 executor-a-cli）。record 必需。'),
      role: stringEnum(DISPATCH_ROLES, '目标角色。record 必需。'),
      goal: string('一句话任务（含验收命令，可直接粘贴进 subagent prompt）。record 必需。'),
      task_id: string('任务编号（如 T9），用于 5 分钟去重。record 必需。'),
      files: stringArray('本任务允许写的文件 / 目录清单（可选，写入台账的 files[]）。'),
      dispatch_id: string('要闭合的派发 ID（如 d-0001）。finish 必需。'),
      status: stringEnum(['done', 'failed'], '闭合状态：done=完成，failed=失败。finish 必需。'),
      artifacts: stringArray('本次派发产出的文件 / 证据（finish 写入 closing.artifacts[]）。'),
      summary: string('一句话结论（finish 写入 closing.summary；≤10 行回报摘要）。**首行必须以判定词开头**：`done:` / `failed:` / `blocked:`（或首词 done/failed/完成/失败/阻塞）；否则 finish 拒绝且零写盘。'),
      stage: string('阶段 ID（可选；缺省取当前活跃阶段，读一次 flow next）。'),
      phase: string('相位（可选；缺省取当前阶段相位）。'),
      project: string('项目根目录。'),
    },
    output: { schema: envelopeSchema(), render: renderEnvelope },
    async execute(args, exec) {
      const resolved = target(exec, args);
      requireInitialized(resolved);
      const action = args.action;
      const opts = { cwd: resolved.cwd, signal: exec.signal };

      switch (action) {
        case 'record': {
          const targetAgent = requireArg(args, 'target_agent', action);
          const role = requireArg(args, 'role', action);
          const goal = requireArg(args, 'goal', action);
          const taskId = requireArg(args, 'task_id', action);
          if (!DISPATCH_ROLES.includes(role)) {
            throw new FeelError(`非法 role: ${role}（合法值：${DISPATCH_ROLES.join(' / ')}）`, {
              kind: 'usage',
              code: 'FEEL_INVALID_ARGUMENT',
            });
          }
          return envelope(action, async () => {
            const focus = await resolveDispatchFocus(cli, opts, args);
            const origin = dispatchOriginOf(exec);
            const result = appendDispatch(resolved.cwd, {
              leadSessionId: dispatchSessionOf(exec, resolved.cwd),
              origin: origin.origin,
              stage: focus.stage,
              phase: focus.phase,
              targetAgent,
              role,
              taskId,
              goal,
              files: Array.isArray(args.files) ? args.files : [],
              returnFormat: '≤10 行：结论/改动文件/验证/阻塞',
              dispatchDepth: origin.dispatchDepth,
            });
            const where = focus.stage === '' ? '(无阶段)' : `${focus.stage}/${focus.phase || '(无相位)'}`;
            const summary = result.duplicate
              ? `重复派发（5 分钟内同 leadSessionId+taskId+goal）：沿用 ${result.dispatchId}（${where}）。`
              : `已记录派发 ${result.dispatchId}：${role} → ${targetAgent}（${where}）。`;
            return {
              data: { dispatchId: result.dispatchId, path: result.path, duplicate: result.duplicate },
              summary,
              next: { tool: 'feel_status', arguments: {}, why: '确认 dispatch.records / missingRoles 已更新。' },
            };
          });
        }
        case 'finish': {
          // v1.6.1 / REQ-066 A66.1：按 dispatchId 原地补写 closing（行数/行序不变、幂等）。
          const dispatchId = requireArg(args, 'dispatch_id', action);
          const status = requireArg(args, 'status', action);
          if (status !== 'done' && status !== 'failed') {
            throw new FeelError(`非法 status: ${status}（合法值：done / failed）`, {
              kind: 'usage',
              code: 'FEEL_INVALID_ARGUMENT',
            });
          }
          const result = closeDispatch(resolved.cwd, dispatchId, {
            status,
            artifacts: Array.isArray(args.artifacts) ? args.artifacts : [],
            summary: typeof args.summary === 'string' ? args.summary : '',
          });
          if (result.ok !== true) {
            // REQ-077 B3a：summary 首行判定契约被违反时，把可粘贴的修复提示原样回传。
            const summaryContract = result.code === 'summary_contract';
            const message = result.code === 'not_found'
              ? `未找到派发 ${dispatchId}（${DISPATCH_LEDGER_REL_PATH} 无此 dispatchId；先 record 再 finish）。`
              : summaryContract
                ? `派发 ${dispatchId} 未闭合：${result.hint ?? 'closing.summary 首行必须以判定词开头。'}`
                : `闭合参数非法（${result.code}）；status 必须是 done / failed。`;
            throw new FeelError(message, {
              kind: summaryContract ? 'usage' : 'refusal',
              code: result.code === 'not_found' ? 'FEEL_DISPATCH_NOT_FOUND' : 'FEEL_INVALID_ARGUMENT',
              detail: {
                dispatchId,
                code: result.code,
                ...(summaryContract ? { hint: result.hint } : {}),
              },
            });
          }
          return envelope(action, async () => ({
            data: { ok: true, dispatchId: result.dispatchId, closedAt: result.closedAt, changed: result.changed },
            summary: result.changed
              ? `已闭合派发 ${result.dispatchId}（status=${status}，closedAt=${result.closedAt}）。`
              : `派发 ${result.dispatchId} 已闭合且内容相同（幂等，未改写 ts/closing/closedAt）。`,
            next: { tool: 'feel_status', arguments: {}, why: '确认 dispatch.open[] / closedRatio 已更新。' },
          }));
        }
        case 'list': {
          return envelope(action, async () => {
            const all = readDispatches(resolved.cwd);
            const records = all.slice(-20);
            return {
              data: { total: all.length, limit: 20, path: dispatchLedgerPath(resolved.cwd), records },
              summary: `派发台账共 ${all.length} 条，返回最近 ${records.length} 条（${DISPATCH_LEDGER_REL_PATH}）。`,
            };
          });
        }
        default:
          throw new FeelError(`未知 action: ${action}`, { kind: 'usage', code: 'FEEL_UNKNOWN_ACTION' });
      }
    },
    presentCall: (args) => presentCall('Feel 派发台账', args.action, args?.target_agent),
  };

  /* ══════════════════════════ 15. feel_dev ══════════════════════════ */

  const feelDev = {
    name: 'feel_dev',
    description:
      '开发账本（openfeel dev）：把提示里「更新交接摘要后运行 openfeel dev sync」这条**死指令**变成可执行工具。action=sync 立即同步受管 AUTO 块（`.openfeel/users/<u>/dev_last.md` + `.openfeel/dev/current.md`）并刷新 `.openfeel/dev/.sync.json`；action=status 只读查看 lastSync / due（与 CLI `openfeel dev status` 同源 `.openfeel/dev/.sync.json`）。CLI 的 `dev status` 没有 `--json`（零 JSON 契约），所以适配器跑真实命令作权威、结构化字段直接读同一份 `.sync.json`。返回 `{ok, lastSync, due, changed, wrote[]}`。',
    parameters: {
      action: stringEnum(['sync', 'status'], '操作。sync=立即同步账本；status=只读查看是否到期。', { required: true }),
      project: string('项目根目录。'),
    },
    output: { schema: envelopeSchema(), render: renderEnvelope },
    async execute(args, exec) {
      const resolved = target(exec, args);
      requireInitialized(resolved);
      const action = args.action;
      const opts = { cwd: resolved.cwd, signal: exec.signal };

      if (action === 'status') {
        return envelope(action, async () => {
          // 真实命令校验「CLI 可用 + 项目已初始化」；字段与 CLI 同源（同一 .sync.json）。
          await cli.text(['dev', 'status'], opts);
          const status = readStatusSync(resolved.cwd);
          return {
            data: {
              ok: true,
              lastSync: status.lastSync,
              due: status.due,
              changed: false,
              wrote: [],
            },
            summary: `账本同步状态：lastSync=${status.lastSync ?? '(无)'} due=${status.due}（间隔 ${status.intervalMinutes} 分钟）。`,
            next: status.due
              ? { tool: 'feel_dev', arguments: { action: 'sync' }, why: '状态记录已到期：立即同步一次。' }
              : null,
          };
        });
      }

      if (action !== 'sync') {
        throw new FeelError(`未知 action: ${action}`, { kind: 'usage', code: 'FEEL_UNKNOWN_ACTION' });
      }

      return envelope(action, async () => {
        // `wrote[]` 是**观测结果**，不是承诺：状态未变时 CLI 跳过重写（blockChanged），
        // 因此这里用同步前后内容对比得出真实变更，不硬编码「写到哪两个文件」。
        const before = snapshotDevDocs(resolved.cwd);
        await cli.write(['dev', 'sync'], opts);
        const wrote = diffDevDocs(before, snapshotDevDocs(resolved.cwd), resolved.cwd);
        const status = readStatusSync(resolved.cwd);
        return {
          data: {
            ok: true,
            lastSync: status.lastSync,
            due: status.due,
            changed: wrote.length > 0,
            wrote,
          },
          summary: wrote.length === 0
            ? `账本已同步：状态未变（无文件重写），lastSync=${status.lastSync ?? '(无)'}。`
            : `账本已同步：重写 ${wrote.length} 个文件（${wrote.join(' / ')}），lastSync=${status.lastSync ?? '(无)'}。`,
        };
      });
    },
    presentCall: (args) => presentCall(`Feel 账本 ${args.action}`, args.action),
  };

  const tools = [
    feelStatus,
    feelNext,
    feelFlow,
    feelStage,
    feelOp,
    feelReq,
    feelCheckpoint,
    feelArchive,
    feelKb,
    feelVerify,
    feelReview,
    feelPlan,
    feelModel,
    feelDispatch,
    feelDev,
    // 注册表既不编译也不校验 parameters（本插件不经 defineTool），
    // 因此在交给注册表前统一转成子集接受的裸 JSON Schema。
  ].map((tool) => ({ ...tool, parameters: compileParameters(tool.parameters) }));

  // v1.5.8 / REQ-029：会话登记——每次 feel_* 执行都 upsert 一条心跳（stage 从结果派生）。
  // feel_status / feel_next 已在各自 execute 内登记（能带准确 stage），此处不重复包装。
  return tools.map((tool) => (tool.name === 'feel_status' || tool.name === 'feel_next'
    ? tool
    : {
      ...tool,
      async execute(args, exec) {
        let result;
        try {
          result = await tool.execute(args, exec);
          return result;
        } finally {
          try {
            const workspace = resolveWorkspace(exec, {
              projectPath: typeof args?.project === 'string' ? args.project : undefined,
              fallback: cli.cwd,
            });
            if (workspace.initialized) touchSessionFile(workspace.projectRoot, stageFromResult(result));
          } catch {
            // 静默：会话登记绝不影响工具结果
          }
        }
      },
    }));
}

/**
 * 从工具 wire 结果里尽力取活跃阶段（仅用于会话登记，取不到 → 空串）。
 * @param {any} result 工具返回值（`details` 为 JSON 字符串）
 * @returns {string}
 */
function stageFromResult(result) {
  try {
    const details = typeof result?.details === 'string' ? JSON.parse(result.details) : result?.details;
    if (details === null || typeof details !== 'object') return '';
    const stage = details.focus?.stage ?? details.stage;
    return typeof stage === 'string' ? stage : '';
  } catch {
    return '';
  }
}

/**
 * 从快照推导建议的下一步（内部复用）。
 * @param {Record<string, any>} snapshot
 * @returns {{ tool: string, arguments: any, why: string } | null}
 */
function snapshotNext(snapshot) {
  const plan = planNextStep(snapshot);
  if (plan.toolCall === null || plan.toolCall === undefined) return null;
  return { tool: plan.toolCall.tool, arguments: plan.toolCall.arguments, why: `推进到 ${plan.toolCall.arguments.to}` };
}

export { PHASES, MODES, TIERS, REQ_STATUSES, KB_CATEGORIES, legalNextPhases };
