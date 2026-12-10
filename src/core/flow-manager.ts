/**
 * FlowManager — 流水线状态管理核心类
 * 负责 flow.json 的读写、状态推进、重试计数、审查管理、日志记录与校验。
 *
 * 变更摘要 (stage-01: flow.json 鲁棒性加固):
 * - PipelinePhase 类型从动态 string 硬化为 Zod enum（从 pipeline-schema 导入）
 * - validate() 增强: 使用 PipelinePhaseSchema 校验 + 模糊匹配自动修正非法 phase
 * - save() 增加备份与临时文件写入机制，防止 JSON 损坏导致状态丢失
 * - advancePhase() 增加 to 参数的 PipelinePhaseSchema 校验
 * - 新增 repair() 方法，自动检测并修复 flow.json 常见问题
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, readdirSync, unlinkSync } from 'node:fs';
import { resolve, dirname, basename } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parse as parseYaml } from 'yaml';
import {
  PipelineConfigSchema,
  PipelinePhaseSchema,
  PIPELINE_PHASES,
  MetaPhaseSchema,
  META_PHASES,
  transitionKeyMatches,
  parseTransitionKey,
  FastTransitionsSchema,
  TIER_PRUNED_PHASES,
  type PipelineConfig,
  type PipelinePhase,
  type MetaPhase,
  type StageStats,
  type ReviewTier,
} from './pipeline-schema.js';
import { PublicLogger, formatDate } from './public-logger.js';
import { t, getCliLang } from './i18n.js';
export { type PipelinePhase, type MetaPhase, type StageStats } from './pipeline-schema.js';
import { findStageStatusPath, findStagePlanPath, findRequirementPlanPath, getRequirementPlanRelPath, findStageDirConflict, inspectStageDirOccupancy, parseStageId, normalizeStageId, isArchivedVersionOf, type StageDirOccupancy } from './plan/path.js';
import { EMPTY_TEMPLATE_LINE_LITERAL_RE, isStagePlanFilled, isRequirementPlanFilled } from './plan/filled.js';
// 空模板标记的**单一来源**在 plan/filled.ts；此处保留 re-export 以不破坏既有消费方
// （如 plan/scheme.ts 从 flow-manager 取 EMPTY_TEMPLATE_MARKER）。
export { EMPTY_TEMPLATE_MARKER } from './plan/filled.js';
import { atomicWriteFileSync } from './fs/atomic-write.js';
import { withFileLock, projectLockPath } from './fs/file-lock.js';
import { DEFAULT_CONFIG, ConfigDefaultsSchema, STAGE_FIELD_BY_CONFIG_KEY, WORKFLOW_MODES, type WorkflowMode } from './config.js';
import { getGlobalProfilePath } from './global-paths.js';
import type { RequirementData, StageVerificationRecord } from './req/types.js';
import { VERIFICATION_KINDS } from './req/types.js';    // 验证种类值域单源（v1.5.8 / REQ-027；运行时值导入）
import { syncRequirementStatus, AUTO_DONE_PRECONDITION } from './req/aggregate.js';   // 需求聚合回写入口（stage-83 T2；纯内存）+ 在办前置集单点
import { planSha12 } from './req/requirement-ops.js';   // 计划指纹格式化单点（v1.6.0 / REQ-056 T6；禁止就地第二份 sha 逻辑）
import { stageRequirementIds } from './req/stage-links.js';   // 阶段↔需求关联读取单点（v1.5.8 / REQ-028）
import { getSessionId } from './session.js';                  // 会话标识（stage-86 T4；core→core 零环）
import { shouldAutoCommit } from './dev/sessions.js';         // 多会话登记 / 自动提交防污染（v1.5.8 / REQ-029）
import { maybeSyncDevStatus } from './dev-status.js';         // 开发账本自动同步（v1.6.0 / REQ-059 T8；core→core 零环）
import { normalizeGateOverride, buildGateOverrideAudit, type GateOverride, type GateOverrideGate } from './flow/gate-override.js';   // 留痕放行统一审计（v1.6.1 / REQ-062 A62.2—A62.4）
// 留痕放行类型对外导出（命令层 `flow advance/reset` 直接消费；A62.4 要求类型可 import）
export type { GateOverride, GateOverrideGate, GateOverrideAudit } from './flow/gate-override.js';
export { buildGateOverrideAudit, createGateOverride, normalizeGateOverride } from './flow/gate-override.js';

/** 操作执行状态（B4/A1：新增 draft = 已创建未发布） */
export type OpState = 'pending' | 'executing' | 'done' | 'failed' | 'draft';

/** 检查点结构 */
export interface Checkpoints {
  plan: string;
  scheme: string;
  exec: { attempts: number; self: string };
  review: string;
  test: string;
}

/** 操作 (Op) 结构 */
export interface Op {
  id: string;
  title: string;
  state: OpState;
  assignee: string;
  attempts: number;
  max_attempts: number;
  checkpoints: Checkpoints;
  /** 最近一次 attempt 记录时间（ISO；可选——存量 op 缺省，读侧宽容不注入） */
  attempted_at?: string;
  /** 进入 done / failed 终态时间（ISO；可选——读侧宽容不注入） */
  completed_at?: string;
}

/** 审查条目 */
export interface ReviewItem {
  id: string;
  op: string;
  /** 阶段级 REV 的显式归属（v1.3.3；op 级 REV 缺省 undefined，向后兼容） */
  stage?: string;
  status: 'open' | 'resolved' | 'closed';
  priority: 'high' | 'medium' | 'low';
  title: string;
  filed_by: string;
  filed_at: string;
  /** openfeel-reviewer 认为可直接修复时设为 true，跳过 openfeel-schemer 重新规划 */
  canAutoFix?: boolean;
  /** 自动修复说明 */
  autoFixDetail?: string;
  /** 是否阻塞流水线。
   * - true：REV 未关闭时阻止流水线进入下一阶段（阻塞性 REV）
   * - false（默认）：REV 不中断流水线，仅作为记录跟踪（非阻塞 REV）
   *
   * 方案级审查 REV 默认非阻塞（blocking=false），代码级审查 REV 默认阻塞（blocking=true）。
   * 审查者可根据严重程度覆盖默认值。
   */
  blocking?: boolean;
}

/** 日志条目 */
export interface LogEntry {
  time: string;
  agent: string;
  action: string;
  detail: Record<string, unknown>;
}

/** flow.json.log 保留上限（v1.5.0 日志瘦身：只留简要操作记录） */
export const MAX_LOG_ENTRIES = 200;

/**
 * 阶段 ↔ 需求关联条目（v1.5.8 / REQ-028 多值模型）。
 * `id` 必填；`role` / `order` 为可选编排元数据（排序 / 角色标注），读侧宽容。
 */
export interface StageRequirementLink {
  /** 需求 ID（如 REQ-028） */
  id: string;
  /** 可选角色标注（如 owner / reviewer；自由文本，不参与判定） */
  role?: string;
  /** 可选排序键（同阶段内展示顺序；缺省按声明顺序） */
  order?: number;
}

/** 阶段数据结构 */
export interface StageData {  name: string;
  /** 阶段当前流水线阶段 */
  phase: PipelinePhase;
  status: string;
  deps: string[];
  ops: Record<string, Op>;
  /** 阶段耗时统计（可选，运行时填充） */
  stats?: StageStats;
  /** 工作流模式（可选冗余，不参与级联；读取权威恒为 status.md/级联，裁定 G） */
  workflow_mode?: WorkflowMode;
  /**
   * 关联需求列表（v1.5.8 / REQ-028 多值权威面；一个阶段可挂多个需求）。
   * 读侧单点：`stageRequirementIds`（src/core/req/stage-links.ts），禁就地过滤。
   */
  requirements?: StageRequirementLink[];
  /**
   * 关联需求 ID（**旧版单值兼容字段**，v1.5.7 及以前的数据模型）。
   * 写路径已退役（不再写入）；读路径仅在 `requirements` 缺省 / 空集时兜底（裁定 D/L 兼容）。
   */
  requirement_id?: string | null;
  /**
   * 阶段验证记录（v1.5.8 / REQ-027「完成必审验」；可选——读侧宽容）。
   * 写入点单点：`FlowManager.recordStageVerification`（仅 archiving 相位）；
   * 消费点单点：`advanceStagePhase` 的 done 硬门（`archiving → done` 要求 result === 'pass'）。
   */
  verification?: StageVerificationRecord;
}

/**
 * 审查 / 验证记录类型的公共再导出（v1.5.8 / REQ-027）。
 * 定义单源在叶子模块 `req/types.ts`（`RequirementData` 亦驻此；禁第二份形状）；
 * 此处再导出使外部消费方（归档 / 适配器）只依赖 flow-manager 类型面。
 */
export type {
  RequirementReviewRecord, RequirementVerificationRecord, StageVerificationRecord,
} from './req/types.js';

/** Flow 完整数据结构 */
export interface FlowData {
  meta: {
    version: string;
    project: string;
    updated: string;
    revision?: number;
    /** 已归档版本前缀索引（轻量索引，裁定 Q；缺失视为 []，由 getArchivedVersions 承担——REV-78-015 移除 load 读侧补齐） */
    archived_versions?: string[];
    /**
     * 需求 ID 单调计数器（v1.5.8 / REQ-030）：最近一次分配的序号。
     * 归档会把终态需求移出 `requirements`，仅靠现存最大号会复用 ID；计数器随每次分配同批写回，
     * 旧数据无此键 → 0 兜底。读取单点 = `requirementSeqFloor`（src/core/req/requirement-ops.ts）。
     */
    last_req_seq?: number;
  };
  pipeline: { phase: MetaPhase; current: { stage: string; op: string }; retry: number };
  stages: Record<string, StageData>;
  reviews: ReviewItem[];
  /** 需求条目（顶层可选；读侧宽容——getRequirements 派生 ?? []，**不** load 补齐，REV-81-003） */
  requirements?: RequirementData[];
  log: LogEntry[];
}

/** flow.json 乐观并发冲突：磁盘 revision 与本次加载时不一致（存在并发写入） */
export class FlowConcurrentModificationError extends Error {
  /** 本次实例加载时的 revision */
  readonly expectedRevision: number;
  /** 锁内读到的磁盘当前 revision */
  readonly actualRevision: number;

  constructor(expected: number, actual: number) {
    super(`flow.json 并发冲突：期望 revision=${expected}，磁盘为 ${actual}（已被其它进程修改）`);
    this.name = 'FlowConcurrentModificationError';
    this.expectedRevision = expected;
    this.actualRevision = actual;
  }
}

/** 判断错误是否为 flow.json 并发冲突（供命令层统一识别） */
export function isFlowConcurrentError(err: unknown): err is FlowConcurrentModificationError {
  return err instanceof FlowConcurrentModificationError
    || (typeof err === 'object' && err !== null && (err as { name?: string }).name === 'FlowConcurrentModificationError');
}

/**
 * 解析审查条目的所属阶段（单点；v1.3.3 P0-2）。
 * 优先级：显式 `review.stage`（stage 级 REV）> `review.op` 自身是合法 stageId（stage 级）
 * > `review.op` 的 `lastIndexOf('.')` 前缀（op 级）。无法解析 → null。
 * 返回值可能是短名（存量数据），调用方按需 `normalizeStageId` 比较。
 */
export function reviewStageOf(review: ReviewItem): string | null {
  if (typeof review.stage === 'string' && review.stage !== '') return review.stage;
  const op = typeof review.op === 'string' ? review.op : '';
  if (op === '') return null;
  // stage 级 REV：op 本身就是阶段 ID（含点，如 v1.0.0-stage-01）
  if (parseStageId(op)) return op;
  const dotIdx = op.lastIndexOf('.');
  return dotIdx === -1 ? null : op.substring(0, dotIdx);
}

/**
 * 过滤指定阶段域的阻塞 open REV（单点谓词）。
 * 阶段域：`reviewStageOf(r)` 与 stage 相等（原始或归一化后）。
 * 阻塞判定：r.blocking !== false（undefined 视为阻塞）且 r.status === 'open'。
 * 纯只读；空 stage → []。
 */
export function listStageBlockingOpenReviews(reviews: ReviewItem[], stage: string): ReviewItem[] {
  if (!stage) {
    return [];
  }
  const normStage = normalizeStageId(stage) ?? stage;
  return reviews.filter((r) => {
    const reviewStage = reviewStageOf(r);
    if (!reviewStage) return false;
    const belongsToStage = reviewStage === stage
      || (normalizeStageId(reviewStage) ?? reviewStage) === normStage;
    return belongsToStage && r.blocking !== false && r.status === 'open';
  });
}

/** 阶段目录冲突：两个不同 stageId 映射同一 (series, stageDir)（cli/BUG-002） */
export class StageDirConflictError extends Error {
  /** 本次冲突检测的 stageId */
  readonly stage: string;
  /** 已存在、占用同一目录的其它 stageId */
  readonly other: string;

  constructor(stage: string, other: string) {
    super(`阶段目录冲突：'${stage}' 与 '${other}' 映射同一 (series, stageDir)，请改用其它 stage-NN`);
    this.name = 'StageDirConflictError';
    this.stage = stage;
    this.other = other;
  }
}

/**
 * 阶段目录已被占用（v1.5.7）：目录归属另一个已归档/已移除的阶段，或该阶段已有归档日志。
 * 与 StageDirConflictError 的区别：本错误针对「未注册但目录已被历史阶段占用」的静默复用。
 */
export class StageDirOccupiedError extends Error {
  /** 本次请求的 stageId */
  readonly stage: string;
  /** 占用检查明细（命令层据 blockers 组装 i18n 文案） */
  readonly occupancy: StageDirOccupancy;

  constructor(stage: string, occupancy: StageDirOccupancy) {
    super(`阶段目录已被占用：${occupancy.dirRel}`);
    this.name = 'StageDirOccupiedError';
    this.stage = stage;
    this.occupancy = occupancy;
  }
}

/** 阶段 done 门缺项（v1.5.8 / REQ-027；纯读判定，命令层与 advanceStagePhase 共用单源） */
export interface StageDoneGate {
  /** 阶段验证记录缺失或结果非 pass */
  verificationMissing: boolean;
  /** 关联需求中「不存在 / 未 done」的 ID 列表（空 = 全部已完成；零关联恒空） */
  incompleteRequirements: string[];
}

/**
 * 阶段计划门缺项（v1.6.0 / REQ-056 T5；**纯读判定**，与 {@link StageDoneGate} 同形）。
 *
 * 谓词单源：阶段侧 = `findStagePlanPath` + `isStagePlanFilled`；需求侧 =
 * `findRequirementPlanPath` + `isRequirementPlanFilled`（判据全部来自 `plan/filled.ts`，
 * 门内**不写**第二份字数/占位规则）。
 */
export interface StagePlanGate {
  /** 阶段计划文件（三级回退）不存在 */
  stagePlanMissing: boolean;
  /** 阶段计划存在但未写实（占位行/信息量不足） */
  stagePlanUnfilled: boolean;
  /** 在办需求中缺少 `REQ-NNN.plan.md` 的 ID 列表 */
  requirementsMissingPlan: string[];
  /** 在办需求中计划存在但未写实的 ID 列表 */
  requirementsUnfilledPlan: string[];
}

/**
 * 阶段计划门拒绝（v1.6.0 / REQ-056 T5）。
 *
 * 继承 `Error`（`message` = 本地化文案行拼成），同时携带结构化 `gate` 载荷，
 * 供命令层输出 `error.code='STAGE_PLAN_GATE'` 的 `detail`（四字段快照）。
 */
export class StagePlanGateError extends Error {
  /** 被拒绝的阶段 ID（归一化后的键） */
  readonly stage: string;
  /** 缺项快照（与 `describeStagePlanGate` 同形） */
  readonly gate: StagePlanGate;

  constructor(stage: string, gate: StagePlanGate, lines: string[]) {
    super(lines.join('\n'));
    this.name = 'StagePlanGateError';
    this.stage = stage;
    this.gate = gate;
  }
}

/**
 * 计划门是否构成阻塞（单一判定点；核心门与命令层镜像共用，禁第二份或表达式）。
 * @param gate {@link FlowManager.describeStagePlanGate} 的返回值
 */
export function isStagePlanGateBlocked(gate: StagePlanGate): boolean {
  return gate.stagePlanMissing
    || gate.stagePlanUnfilled
    || gate.requirementsMissingPlan.length > 0
    || gate.requirementsUnfilledPlan.length > 0;
}

/** `exec_running` 在 {@link PIPELINE_PHASES} 声明序中的下标（相位生命周期序 = 声明序） */
const EXEC_RUNNING_PHASE_INDEX = PIPELINE_PHASES.indexOf('exec_running');

/**
 * 本次相位推进是否**跨越** `exec_running`（v1.6.0 / REV-014；计划门触发条件单点）。
 *
 * 语义：`fromPhase` 严格早于 `exec_running` ∧ `targetPhase` 等于或晚于 `exec_running`。
 * - 覆盖 `--force` 单跳（`[to]`）：`plan_passed → review_pending` 同样跨越，必须触发计划门；
 * - 已在 `exec_running` 及之后的阶段**不重复触发**（from 不早于 exec）——旧阶段零回归；
 * - 回退到 `exec_running` 之前不算跨越（不拦回退）。
 */
function crossesExecRunning(fromPhase: PipelinePhase, targetPhase: PipelinePhase): boolean {
  const from = PIPELINE_PHASES.indexOf(fromPhase);
  const to = PIPELINE_PHASES.indexOf(targetPhase);
  return from >= 0 && to >= 0 && from < EXEC_RUNNING_PHASE_INDEX && to >= EXEC_RUNNING_PHASE_INDEX;
}

/**
 * 开发账本陈旧拒绝（v1.6.0 / REQ-059 T8）。
 *
 * 触发条件：`archiving → done` 时**先**跑一次 `maybeSyncDevStatus`，同步后仍 `due === true`
 * （即同步本身失败，如 `.openfeel/dev/` 不可写）。正常路径同步成功 ⇒ `due=false` ⇒ 不触发。
 * 与 `StagePlanGateError` 同形：`message` = 本地化文案行拼接，另带 `reason`（同步失败原因，
 * 供命令层 `error.detail` 输出；**不吞异常**）。
 */
export class DevSyncStaleError extends Error {
  /** 被拒绝的阶段 ID（归一化后的键） */
  readonly stage: string;
  /** 同步失败原因（可能为 null：到期但未捕获到异常消息） */
  readonly reason: string | null;

  constructor(stage: string, reason: string | null, lines: string[]) {
    super(lines.join('\n'));
    this.name = 'DevSyncStaleError';
    this.stage = stage;
    this.reason = reason;
  }
}

/** 阶段验证记录写入错误码（命令层据此映射 exit 非 0 零写盘） */
export type StageVerificationErrorCode = 'not_found' | 'invalid_phase' | 'invalid_field';

/**
 * 自动提交结果（v1.5.24 / REQ-046；`autoCommitArchive` 返回，供命令层决定提示）。
 * `skipped-concurrent` 与 `failed` 都表示**工作树未被改动**。
 */
export type AutoCommitStatus =
  | 'committed'
  | 'skipped-no-changes'
  | 'skipped-no-repo'
  | 'skipped-concurrent'
  | 'failed';

/** 阶段验证记录写入结果 */
export type StageVerificationWriteResult =
  | { ok: true; changed: boolean }
  | { ok: false; code: StageVerificationErrorCode };

/** 流水线摘要 */
export interface PipelineSummary {
  phase: string;
  currentOp: string | null;
  retryCount: number;
  stagesCount: number;
  opsCount: number;
  reviewItemsOpen: number;
  recentLogs: number;
}

/** verbose 模式下的配置级联信息 */
export interface CascadeConfig {
  /** 最低优先级：全局画像 ~/.config/openfeel/profile.yaml 的 preferences（P2 兜底） */
  profileDefaults: Record<string, string>;
  configDefaults: Record<string, string>;
  statusOverrides: Record<string, string>;
  effective: Record<string, string>;
}

/** 配置生效来源枚举（`config effective` 出口，P9） */
export type ConfigSource = 'status.md' | 'config.yaml' | 'profile.yaml' | 'builtin' | 'requirement';   // 'requirement' = 需求级（stage-90）

/** `openfeel config effective` 的受管键（与 DEFAULT_CONFIG 一致；v1.5.17 追加 feel_mode） */
const EFFECTIVE_CONFIG_KEYS = ['execution_mode', 'auto_advance', 'merge_mode', 'workflow_mode', 'feel_mode'] as const;

/** verbose 模式下的状态变更记录 */
export interface RecentChange {
  time: string;
  agent: string;
  change: string;
  description: string;
}

/** verbose 模式下的下游阶段信息 */
export interface DownstreamPhase {
  phase: string;
  label: string;
  responsibleAgent: string;
}

/** verbose 模式摘要（供 --verbose 输出） */
export interface VerboseSummary {
  basic: PipelineSummary;
  cascade: CascadeConfig;
  recentChanges: RecentChange[];
  downstreamPhases: DownstreamPhase[];
}

/** 跨会话上下文恢复结果 */
export interface RecoveryContext {
  /** 当前流水线阶段 */
  phase: PipelinePhase | null;
  /** 当前操作 ID */
  currentOp: string | null;
  /** 当前阶段状态（来自 status.md） */
  stageStatus: string;
  /** 阻塞原因（若有） */
  blockedBy: string;
  /** 待处理任务列表 */
  pendingTasks: string[];
}

/** 校验结果 */
export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/** 孤儿操作方案描述（flow.json 注册键 与 ops/ 目录文件不一致，N1） */
export interface OrphanOp {
  /** 所属阶段（完整 stageId） */
  stage: string;
  /** 操作方案 ID（如 op-001） */
  opId: string;
}

/** 修复结果 */
export interface RepairResult {
  fixed: boolean;
  changes: string[];
  recovered: boolean;
  /** 孤儿 op 对账结果（N1-2；键孤儿/文件孤儿），供命令层报告与 --prune-orphans 使用 */
  orphans?: { keyOrphans: OrphanOp[]; fileOrphans: OrphanOp[] };
}

/** 状态对账单条差异（B2-1；status.md「状态」字段 ↔ flow.json 权威值） */
export interface StatusReconcileItem {
  /** 阶段 ID */
  stage: string;
  /** status.md 当前「状态」值（'' = 字段缺失/文件缺失） */
  from: string;
  /** flow.json 权威值（mapPhaseToStageStatus 派生） */
  to: string;
  /** 处理结果：planned（dry-run 预览）/ applied（已回写）/ skipped-not-found（字段或文件缺失） */
  result: 'planned' | 'applied' | 'skipped-not-found';
  /**
   * 差异来源（v1.5.24 / REQ-048）：
   * `status_projection` = flow.json 里 stage.status 与相位投影不一致（需 save）；
   * `status_md` = status.md 状态字段与权威值不一致（已就地写盘）。缺省按 `status_md`。
   */
  field?: 'status_projection' | 'status_md';
}

/** Checkpoint 恢复差异单条（选择性/预览用；`(absent)`/`(removed)` 为哨兵值） */
export interface RestoreDiffEntry {
  /** 阶段 ID */
  stage: string;
  /** 磁盘当前 phase（无该阶段时 '(absent)'） */
  fromPhase: string;
  /** 待恢复 phase（快照无该阶段时 '(removed)'） */
  toPhase: string;
  /** 磁盘当前 status（无该阶段时 '(absent)'） */
  fromStatus: string;
  /** 待恢复 status（快照无该阶段时 '(removed)'） */
  toStatus: string;
}

/** Checkpoint 恢复预览结果（read-only，零写盘） */
export interface RestorePreview {
  /** 是否可恢复（文件名/内容/阶段校验通过） */
  ok: boolean;
  /** ok=false 时原因：invalid-name | missing | bad-content | stage-not-in-snapshot */
  reason?: 'invalid-name' | 'missing' | 'bad-content' | 'stage-not-in-snapshot';
  /** 乐观并发冲突（磁盘 revision ≠ 已加载 revision） */
  conflicts: boolean;
  /** 计划变更清单（全量模式含全部变动阶段；--stage 仅该阶段） */
  diffs: RestoreDiffEntry[];
}

/** 阶段可移除性检查结果（供 removeStage 与 flow stage remove --dry-run 共用，REV-005） */
export interface RemovalCheck {
  /** 是否允许移除（force=true 且阶段存在时恒 true） */
  ok: boolean;
  /** ok=false 时的拒绝原因（中文，供 CLI 直接展示） */
  reason?: string;
  /** 阶段 ops 数量 */
  opCount: number;
  /** 是否为 pipeline.current.stage */
  isCurrent: boolean;
  /** 引用该阶段的其它阶段（flow.json.stages[].deps 命中者，REV-004） */
  referencing: string[];
}

/** 阶段 phase 复位结果（resetStagePhase 返回；供命令层回显/预览） */
export interface ResetStageResult {
  /** 是否产生实际变更（phase 或 status 变化）；false = no-op */
  changed: boolean;
  /** 复位前 phase */
  from: PipelinePhase;
  /** 复位目标 phase（= 传入的合法 to） */
  to: PipelinePhase;
  /** 投影后的 status（mapPhaseToStageStatus(to, 原 status)） */
  status: string;
}

/** 健康检查单项 */
export interface HealthCheckItem {
  section: string;
  status: 'pass' | 'warn' | 'fail';
  message: string;
}

/** 健康检查结果 */
export interface HealthCheckResult {
  items: HealthCheckItem[];
  ok: boolean;
}

// ── 默认值 ──

/** 创建默认的 FlowData */
function defaultFlowData(): FlowData {
  return {
    meta: {
      version: '1.0',
      project: 'OpenFeel',
      updated: new Date().toISOString(),
      revision: 0,
    },
    pipeline: {
      phase: 'active',
      current: { stage: '-', op: 'init' },
      retry: 0,
    },
    stages: {},
    reviews: [],
    log: [],
  };
}

/** 从 FlowData 提取 revision（缺失/非整数 → 0，兼容存量文件） */
function extractRevision(data: FlowData | null): number {
  const rev = data?.meta?.revision;
  return typeof rev === 'number' && Number.isInteger(rev) ? rev : 0;
}

/**
 * 对账 flow.json 的 op 键与 ops/ 目录文件（N1-2 单一实现，repair/health 共用）。
 *
 * 判定规则（R1）：op 模板文件同时匹配 `op-NNN.md`（新命名）与 `op-NNN_*.md`（历史命名），
 * 两种命名都算「文件存在」，避免把历史命名误判为键孤儿。
 * 无法解析 stageId 的阶段（非标准键）跳过对账。
 *
 * @param projectPath 项目根路径
 * @param stages flow.json 的 stages 映射
 * @returns keyOrphans（有注册键无文件）/ fileOrphans（有文件无注册键）
 */
function reconcileOrphans(
  projectPath: string,
  stages: Record<string, { ops?: Record<string, unknown> }> | undefined,
): { keyOrphans: OrphanOp[]; fileOrphans: OrphanOp[] } {
  const keyOrphans: OrphanOp[] = [];
  const fileOrphans: OrphanOp[] = [];

  for (const [stageId, stage] of Object.entries(stages ?? {})) {
    // 非标准 stageId 无法定位 ops/ 目录，跳过（不误报）
    const parsed = parseStageId(stageId);
    if (!parsed) {
      continue;
    }
    const keys = Object.keys(stage?.ops ?? {});

    const opsDir = resolve(projectPath, '.openfeel', 'plan', parsed.series, parsed.stageDir, 'ops');
    const fileIds = new Set<string>();
    if (existsSync(opsDir)) {
      let entries: string[] = [];
      try {
        entries = readdirSync(opsDir);
      } catch {
        entries = [];
      }
      for (const name of entries) {
        const m = name.match(/^(op-\d+)/);
        if (m) {
          fileIds.add(m[1]);
        }
      }
    }

    // 键孤儿：有注册键但 ops/ 无对应文件
    for (const key of keys) {
      if (!fileIds.has(key)) {
        keyOrphans.push({ stage: stageId, opId: key });
      }
    }
    // 文件孤儿：有文件但无注册键
    for (const fileId of fileIds) {
      if (!keys.includes(fileId)) {
        fileOrphans.push({ stage: stageId, opId: fileId });
      }
    }
  }

  return { keyOrphans, fileOrphans };
}

/**
 * 对账 flow.json 的 op 键与 ops/ 目录文件（N1-2 公开入口）。
 * @param projectPath 项目根路径
 * @returns keyOrphans（有键无文件）/ fileOrphans（有文件无键）；flow.json 缺失/损坏时返回空
 */
export function findOrphanOps(projectPath: string): { keyOrphans: OrphanOp[]; fileOrphans: OrphanOp[] } {
  const fp = resolve(projectPath, '.openfeel', 'flow.json');
  if (!existsSync(fp)) {
    return { keyOrphans: [], fileOrphans: [] };
  }
  try {
    const parsed = JSON.parse(readFileSync(fp, 'utf-8')) as {
      stages?: Record<string, { ops?: Record<string, unknown> }>;
    };
    return reconcileOrphans(projectPath, parsed.stages ?? {});
  } catch {
    // flow.json 不可解析时不做对账（不阻塞主流程）
    return { keyOrphans: [], fileOrphans: [] };
  }
}

/** opId 解析结果 */
interface OpIdParts {
  stageId: string;
  opLocalId: string;
}

/** `resolveOpRef` 解析结果（OF-02：命令层统一 op 引用入口） */
export interface OpRefResolution {
  /** 阶段 ID（flow.json 键，短名前缀已归一化） */
  stage: string;
  /** 阶段内 op 本地 ID（如 op-001） */
  op: string;
  /** 全名（`<stage>.<op>`） */
  fullId: string;
}

/** `diagnoseOpRef` 诊断结果（OF-02：解析失败时给出原因与候选，不猜） */
export interface OpRefDiagnosis {
  /** 失败原因：未找到 / 歧义 */
  reason: 'not-found' | 'ambiguous';
  /** 歧义命中（`reason === 'ambiguous'` 时至少 2 项；其余为空数组） */
  matches: string[];
  /** 候选全名（`<stage>.<op>`；not-found 为全仓候选，ambiguous 为命中集） */
  candidates: string[];
}

/** findPhasePath 的路径查找结果（B5-1） */
export interface PhasePathResult {
  /** 唯一可达路径（含起点后的逐跳目标）；不存在/多义时为 [] */
  path: string[];
  /** 结果原因 */
  reason: 'ok' | 'already-at-target' | 'no-path' | 'ambiguous' | 'depth-exceeded';
}

/** findPhasePath BFS 深度上限（B5-1；超出按拒绝处理） */
export const PHASE_PATH_MAX_DEPTH = 8;

/**
 * fast 模式内置快线转移表（裁定 C）：8 条流转键 + `done` 终止项（共 9 条目）。
 * 单一来源：仅 getDefaultPipelineConfig('fast') 消费；禁止在命令层/模板层复制（R-74-1）。
 * `plan_review` 在 fast 下必经（plan_pending → plan_review → plan_passed；通过 → plan_passed，问题退回 → plan_pending）。
 * review_failed 双出口 = 失败回环（重审 或 回执行修复，对应 full 表 scheme_pending 位）；Q3 收紧项留审查裁定。
 */
const FAST_TRANSITIONS: Record<string, string[]> = {
  plan_pending: ['plan_review'],
  plan_review: ['plan_passed', 'plan_pending'],
  plan_passed: ['exec_running'],
  exec_running: ['review_pending'],
  review_pending: ['review_failed', 'review_passed'],
  review_failed: ['review_pending', 'exec_running'],
  // v1.3.3 P0-3：审查通过后允许带整改原因返工（feedback P0-3）；full 表不变。
  // findPhasePath 对 review_pending→exec_running 的同深度多义有显式 tie-break（优先经 review_failed）。
  review_passed: ['archiving', 'exec_running'],
  archiving: ['done'],
  done: [],
};

/**
 * 工作流模式 → 派生的审查档位（**单源常量**；stage-92 D-92-3）。
 * 仅用于「展示 / 提示」（`flow phases` 档位分节行与 `--json.reviewTier`）；**不参与推进语义**
 * （`flow advance` 的有效档位 = 显式声明 ?? full，缺省恒零裁剪 ⟹ 既有流程零回归）。
 * general（无流水线）恒全量语义，不特判。
 */
export const MODE_DERIVED_TIER: Record<WorkflowMode, ReviewTier> = {
  full: 'full',
  fast: 'lean',
  general: 'full',
};

// ── 核心类 ──

export class FlowManager {
  private projectPath: string;
  private data: FlowData | null;
  /** 本次实例加载（或最近一次成功 save）时的 flow.json revision，用于乐观并发校验 */
  private loadedRevision = 0;
  private filePath: string;
  /** 从 pipeline.yaml 加载的流水线配置（含后备默认值） */
  private pipelineConfig: PipelineConfig | null = null;
  /** 从 pipeline.yaml 加载的可选快线表（fast_transitions）；null = 缺失/非法/空对象 → 回退内置快线表 [REV-74-009 修订] */
  private fastTransitions: Record<string, string[]> | null = null;
  /** 公共日志写入器（审计链） */
  private publicLogger: PublicLogger;

  constructor(projectPath: string) {
    this.projectPath = projectPath;
    this.data = null;
    this.filePath = resolve(projectPath, '.openfeel', 'flow.json');
    this.publicLogger = PublicLogger.getInstance(projectPath);
    this.loadPipelineConfig();
    this.load();
  }

  // ═══ 数据读写 ═══

  /** 加载 flow.json */
  load(): void {
    if (!existsSync(this.filePath)) {
      this.data = null;
      this.loadedRevision = 0;
      return;
    }
    try {
      const raw = readFileSync(this.filePath, 'utf-8');
      this.data = JSON.parse(raw) as FlowData;
      // 记录加载基线 revision（缺失/非法视为 0，兼容存量文件）
      this.loadedRevision = extractRevision(this.data);
      // 从 stages 的键名恢复 op 的 id 字段（运行时便利字段，磁盘不存储）
      if (this.data && this.data.stages) {
        for (const [, stage] of Object.entries(this.data.stages)) {
          // T2 一处收口：存量/外部损坏数据缺 ops/deps 时补齐，避免下游 Object.entries(undefined) 崩溃
          if (!stage.ops) { stage.ops = {}; }
          if (!stage.deps) { stage.deps = []; }
          // 类型守卫：仅当 ops 为普通对象时才遍历（跳过 null/undefined/数组）
          if (stage.ops && typeof stage.ops === 'object' && !Array.isArray(stage.ops)) {
            for (const [opKey, op] of Object.entries(stage.ops)) {
              op.id = opKey;
            }
          }
        }
      }
    } catch {
      this.data = null;
      this.loadedRevision = 0;
    }
  }

  /** 保存 flow.json（自动更新 meta.updated；锁内做乐观并发校验、备份旧版本并原子写） */
  save(): void {
    if (!this.data) {
      return;
    }
    // 存量 flow.json 可能缺 meta（REV-41 REV-008）：就地补齐，避免 save() 抛 TypeError（??= 仅补整体缺失，不覆盖既有字段）
    this.data.meta ??= { version: '1.0', project: '', updated: '', revision: 0 };
    this.data.meta.updated = new Date().toISOString();

    // 创建清理后的副本：去除 op 中的 id 字段（id 由 stages.{stageId}.ops 的键名决定）
    const serializable = JSON.parse(JSON.stringify(this.data)) as FlowData;
    for (const stage of Object.values(serializable.stages)) {
      for (const op of Object.values(stage.ops)) {
        delete (op as unknown as Record<string, unknown>).id;
      }
    }

    const lockPath = projectLockPath(this.projectPath, 'flow');
    try {
      withFileLock(lockPath, () => {
        // 乐观并发校验：锁内读磁盘 revision，与加载时比对；不一致说明有并发写，拒绝覆盖
        const diskRevision = this.readDiskRevision();
        if (diskRevision !== this.loadedRevision) {
          throw new FlowConcurrentModificationError(this.loadedRevision, diskRevision);
        }
        const nextRevision = this.loadedRevision + 1;
        serializable.meta.revision = nextRevision;

        // S5：写前复制旧文件为 .bak；写成功后不覆盖 .bak，使其始终保留上一版本
        const content = JSON.stringify(serializable, null, 2) + '\n';
        atomicWriteFileSync(this.filePath, content, { backup: true });

        // 同步内存与加载基线，避免同实例连续 save 误判冲突
        this.data!.meta.revision = nextRevision;
        this.loadedRevision = nextRevision;
      });
    } catch (err) {
      console.error(`[ERROR] flow.json 保存失败: ${err instanceof Error ? err.message : err}`);
      throw err;
    }
  }

  /** 读取磁盘当前 revision（不存在/损坏/缺失 → 0，兼容存量文件） */
  private readDiskRevision(): number {
    try {
      const raw = readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as { meta?: { revision?: unknown } };
      const rev = parsed?.meta?.revision;
      return typeof rev === 'number' && Number.isInteger(rev) ? rev : 0;
    } catch {
      // 文件不存在或损坏：视为 0（首次写入 / 由 repair 兜底）
      return 0;
    }
  }

  /** 数据是否已加载 */
  isLoaded(): boolean {
    return this.data !== null;
  }

  // ═══ Checkpoint 快照 ═══

  /** 快照保留上限：超过该数量自动清理最旧的 */
  private static readonly CHECKPOINT_MAX_KEEP = 20;

  /**
   * 保存 flow.json 快照到 .openfeel/checkpoints/
   * 命名格式: {stageId}-{yyyyMMddTHHmmss}-{phase}.json
   * 保留最近 CHECKPOINT_MAX_KEEP 个快照，超出自动清理最旧的。
   * try-catch 包裹：快照失败不阻塞 phase 推进（调用方保证）。
   * @param stageId 阶段 ID（如 v5.3-stage-01）
   * @param phase 推进后的目标 phase（如 exec_running）
   */
  saveCheckpoint(stageId: string, phase: PipelinePhase): void {
    try {
      if (!this.data) {
        return;
      }
      const dir = resolve(this.projectPath, '.openfeel', 'checkpoints');
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }

      // 序列化时去除 op 中的 id 字段（与 save() 保持一致）
      const serializable = JSON.parse(JSON.stringify(this.data)) as FlowData;
      for (const stage of Object.values(serializable.stages)) {
        for (const op of Object.values(stage.ops)) {
          delete (op as unknown as Record<string, unknown>).id;
        }
      }

      const timestamp = this.formatCheckpointTimestamp(new Date());
      const filename = `${stageId}-${timestamp}-${phase}.json`;
      const filePath = resolve(dir, filename);
      // REV-003：快照唯一文件名 + best-effort，原子写防半写；不接全局锁（避免长序列化纳入临界区）
      atomicWriteFileSync(filePath, JSON.stringify(serializable, null, 2) + '\n');

      // 清理超限的最旧快照
      this.cleanupCheckpoints(stageId);
    } catch {
      // 快照失败静默跳过，不阻塞 phase 推进
    }
  }

  /**
   * 列出 Checkpoint 快照文件名（按时间升序）
   * @param stageId 可选阶段 ID，提供时仅列出该阶段的快照
   * @returns 快照文件名列表，目录不存在或读取失败时返回空数组
   */
  listCheckpoints(stageId?: string): string[] {
    try {
      const dir = resolve(this.projectPath, '.openfeel', 'checkpoints');
      if (!existsSync(dir)) {
        return [];
      }
      // REV-009：短名归一化（快照文件名前缀为全名）；`||` 兜底兼容历史上以短名存的快照
      const key = stageId ? (normalizeStageId(stageId) ?? stageId) : undefined;
      return readdirSync(dir)
        .filter((f) => f.endsWith('.json')
          && (!key || f.startsWith(key + '-') || (stageId !== undefined && stageId !== key && f.startsWith(stageId + '-'))))
        .sort();
    } catch {
      return [];
    }
  }

  /**
   * 解析并校验快照文件与选择性目标阶段（只读，不写盘、不加锁）。
   * 安全校验与旧 restoreCheckpoint 逐字一致（拒绝路径分隔符/`..`）。
   * @param filename 快照文件名（仅纯文件名）
   * @param stage 可选，选择性恢复的目标阶段 ID
   * @returns 校验结果（ok=false 时附 reason）；成功时含快照数据与归一化后的阶段键
   */
  private resolveRestoreTarget(
    filename: string,
    stage?: string,
  ): { ok: boolean; reason?: 'invalid-name' | 'missing' | 'bad-content' | 'stage-not-in-snapshot'; snapshot?: FlowData; stageKey?: string } {
    // 安全校验：拒绝含路径分隔符或 '..' 的文件名，防止路径穿越
    if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
      return { ok: false, reason: 'invalid-name' };
    }
    const dir = resolve(this.projectPath, '.openfeel', 'checkpoints');
    const filePath = resolve(dir, filename);
    if (!existsSync(filePath)) {
      return { ok: false, reason: 'missing' };
    }
    let snapshot: FlowData;
    try {
      snapshot = JSON.parse(readFileSync(filePath, 'utf-8')) as FlowData;
    } catch {
      return { ok: false, reason: 'bad-content' };
    }
    let stageKey: string | undefined;
    if (stage) {
      // 归一化短名，双键回退兼容以短名建键的存量/测试数据
      const norm = normalizeStageId(stage) ?? stage;
      const key = snapshot.stages?.[norm] ? norm : (snapshot.stages?.[stage] ? stage : undefined);
      if (!key) {
        return { ok: false, reason: 'stage-not-in-snapshot' };
      }
      stageKey = key;
    }
    return { ok: true, snapshot, stageKey };
  }

  /**
   * 构造待写入的完整 flow.json 数据（只读，不写盘）。
   * - 无 stageKey：返回快照数据本身 → 全量覆盖语义与改前逐字节一致。
   * - 有 stageKey：以当前磁盘数据为基底，仅替换 stages[stageKey] 子树；
   *   子树 status 按 phase 投影（stage-62 单一事实源）；
   *   仅当 current 指向被恢复阶段时同步 current.op 指针，pipeline 其余字段不动。
   * @param snapshot 已解析的快照数据
   * @param stageKey 选择性恢复的阶段键（缺省=全量）
   * @returns 待写入的完整数据
   */
  private buildRestoreData(snapshot: FlowData, stageKey: string | undefined): FlowData {
    if (!stageKey) {
      return snapshot;
    }
    const base = JSON.parse(readFileSync(this.filePath, 'utf-8')) as FlowData;
    const restoredStage = snapshot.stages?.[stageKey];
    if (restoredStage) {
      // status 为 phase 的粗粒度投影：以快照 phase 为权威重投影（stage-62）
      if (restoredStage.phase) {
        restoredStage.status = mapPhaseToStageStatus(restoredStage.phase, restoredStage.status);
      }
      base.stages[stageKey] = restoredStage;
    }
    // 协调：仅当 pipeline.current 指向被恢复阶段（且快照 current 亦指向该阶段）时同步 op 指针
    const curStage = base.pipeline?.current?.stage;
    const normCur = curStage ? (normalizeStageId(curStage) ?? curStage) : '';
    if (normCur === stageKey && snapshot.pipeline?.current) {
      const snapCur = snapshot.pipeline.current.stage;
      const normSnapCur = snapCur ? (normalizeStageId(snapCur) ?? snapCur) : '';
      if (normSnapCur === stageKey) {
        base.pipeline.current = { stage: stageKey, op: snapshot.pipeline.current.op ?? '' };
      }
    }
    return base;
  }

  /**
   * 计算恢复差异清单（只读）：对比磁盘当前与待恢复数据。
   * 全量模式列 union(磁盘阶段, 快照阶段) 的变动项；stageKey 指定时仅列该阶段。
   * @param snapshot 已解析的快照数据
   * @param stageKey 选择性恢复的阶段键（缺省=全量）
   * @returns 差异条目列表（无变动则为空）
   */
  private computeRestoreDiffs(snapshot: FlowData, stageKey: string | undefined): RestoreDiffEntry[] {
    const diffs: RestoreDiffEntry[] = [];
    let disk: FlowData | null = null;
    try {
      disk = JSON.parse(readFileSync(this.filePath, 'utf-8')) as FlowData;
    } catch {
      disk = null;
    }
    const diskStages = disk?.stages ?? {};
    const snapStages = snapshot.stages ?? {};
    const keys = stageKey
      ? [stageKey]
      : Array.from(new Set([...Object.keys(diskStages), ...Object.keys(snapStages)]));
    for (const stage of keys) {
      const d = diskStages[stage];
      const s = snapStages[stage];
      if (!d && !s) {
        continue;
      }
      const fromPhase = d?.phase ?? '(absent)';
      const fromStatus = d?.status ?? '(absent)';
      const toPhase = s?.phase ?? '(removed)';
      const toStatus = s?.status ?? '(removed)';
      if (fromPhase === toPhase && fromStatus === toStatus) {
        continue;
      }
      diffs.push({ stage, fromPhase, toPhase, fromStatus, toStatus });
    }
    return diffs;
  }

  /**
   * 预览 Checkpoint 恢复差异（read-only，零写盘，不加锁）。
   * @param filename 快照文件名（仅纯文件名）
   * @param options.stage 可选，仅预览该阶段子树
   * @returns 预览结果（ok/conflicts/diffs）
   */
  previewRestore(filename: string, options: { stage?: string } = {}): RestorePreview {
    const resolved = this.resolveRestoreTarget(filename, options.stage);
    if (!resolved.ok || !resolved.snapshot) {
      return { ok: false, reason: resolved.reason, conflicts: false, diffs: [] };
    }
    // 并发冲突仅报告（预览不加锁、不写盘）
    const conflicts = this.readDiskRevision() !== this.loadedRevision;
    const diffs = this.computeRestoreDiffs(resolved.snapshot, resolved.stageKey);
    return { ok: true, conflicts, diffs };
  }

  /**
   * 从 Checkpoint 快照恢复 flow.json
   * - 缺省（无 options.stage）：全量覆盖（与改前逐字节一致），恢复前将当前 flow.json 备份为 .bak。
   * - options.stage：仅替换该阶段子树，其它阶段与 pipeline 其余字段不动。
   * - options.dryRun：零写盘（复用 previewRestore）。
   * @param filename 快照文件名（仅允许纯文件名，防路径穿越）
   * @param options.stage 选择性恢复的阶段 ID（可选；缺省=全量）
   * @param options.dryRun 仅预览不写盘（可选）
   * @returns 是否恢复成功（dryRun 时为「是否可恢复」）
   */
  restoreCheckpoint(filename: string, options: { stage?: string; dryRun?: boolean } = {}): boolean {
    // dry-run：复用只读预览，零写盘（不 atomicWrite / 不改内存 revision / 不写 .bak）
    if (options.dryRun) {
      return this.previewRestore(filename, { stage: options.stage }).ok;
    }
    const resolved = this.resolveRestoreTarget(filename, options.stage);
    const snapshot = resolved.snapshot;
    if (!resolved.ok || !snapshot) {
      return false;
    }
    try {
      const lockPath = projectLockPath(this.projectPath, 'flow');
      let conflict = false;
      withFileLock(lockPath, () => {
        // 乐观并发校验：磁盘被并发修改时拒绝恢复，防止覆盖他人写入
        const diskRevision = this.readDiskRevision();
        if (diskRevision !== this.loadedRevision) {
          conflict = true;
          return;
        }
        // 构造待写数据（全量=快照本身；选择性=磁盘基底+单阶段替换）
        const restored = this.buildRestoreData(snapshot, resolved.stageKey);
        // 快照 revision 重定基为 diskRevision+1，保证单调递增
        restored.meta.revision = diskRevision + 1;
        const restoredContent = JSON.stringify(restored, null, 2) + '\n';
        // REV-002：与 save() 同锁、同 S5 语义（写前复制旧文件为 .bak，写后不覆盖）
        atomicWriteFileSync(this.filePath, restoredContent, { backup: true });
      });
      if (conflict) {
        console.warn(t('flow.manager.snapshotRestoreRefused', getCliLang(this.projectPath)));
        return false;
      }
      this.load();
      return true;
    } catch {
      return false;
    }
  }

  /** 格式化快照时间戳: yyyyMMddTHHmmssSSS（毫秒级，避免同秒多次推进覆盖快照） */
  private formatCheckpointTimestamp(date: Date): string {
    const pad = (n: number): string => String(n).padStart(2, '0');
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
      `T${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}` +
      `${String(date.getMilliseconds()).padStart(3, '0')}`;
  }

  /**
   * 清理超限快照：按文件名（含时间戳）升序，删除最旧的直至不超过 CHECKPOINT_MAX_KEEP
   * @param stageId 阶段 ID，仅清理该阶段的快照
   */
  private cleanupCheckpoints(stageId: string): void {
    try {
      const dir = resolve(this.projectPath, '.openfeel', 'checkpoints');
      if (!existsSync(dir)) {
        return;
      }
      const entries = readdirSync(dir)
        .filter((f) => f.startsWith(stageId + '-') && f.endsWith('.json'))
        .sort();
      const excess = entries.length - FlowManager.CHECKPOINT_MAX_KEEP;
      if (excess > 0) {
        for (let i = 0; i < excess; i++) {
          try {
            unlinkSync(resolve(dir, entries[i]));
          } catch {
            // 单个文件删除失败跳过
          }
        }
      }
    } catch {
      // 清理失败静默跳过
    }
  }

  /** 获取原始数据（供测试用） */
  getData(): FlowData | null {
    return this.data;
  }

  // ═══ 查询 ═══

  /** 获取全局宏观状态（MetaPhase：active/paused/done） */
  getPhase(): MetaPhase | null {
    if (!this.data) {
      return null;
    }
    return this.data.pipeline.phase;
  }

  /** 获取当前操作 */
  getCurrent(): { stage: string; op: string } | null {
    if (!this.data) {
      return null;
    }
    const cur = this.data.pipeline.current;
    if (!cur.stage || !cur.op) {
      return null;
    }
    return { stage: cur.stage, op: cur.op };
  }

  /**
   * 解析 opId（格式 "stage-xx.op-xxx"）。
   *
   * OF-02：无 `.` 的引用按**短 ID** 解析（不猜）：
   * 1. 先取 `pipeline.current.stage` 的同名 op（当前阶段优先）；
   * 2. 再在全 stages 中查**唯一**命中；
   * 3. 未命中 / 歧义（≥2 命中）→ null（由调用方报错，禁止静默 no-op）。
   */
  private parseOpId(opId: string): OpIdParts | null {
    const dotIdx = opId.lastIndexOf('.');
    if (dotIdx === -1) {
      const matches = this.findShortOpRefMatches(opId);
      return matches.length === 1 ? matches[0] : null;
    }
    const rawStageId = opId.substring(0, dotIdx);
    const opLocalId = opId.substring(dotIdx + 1);
    // 排除空字符串情况
    if (!rawStageId || !opLocalId) {
      return null;
    }
    // REV-007：出口归一化（短名前缀 → 全名），一处收口覆盖 getOp/advancePhase/recordAttempt/hasTransition。
    // 仅归一化 stageId 段，opLocalId 保持原值（不影响 pipeline.current.op 写入值）；无法解析回退原值。
    // 双键回退（与 setStageDeps/removeStage/removeScheme 同范式）：归一化键优先；
    // 归一化键不存在而原始键存在时回退原始键（兼容以短名注册的阶段，N-1），避免误判「阶段不存在」。
    const normalized = normalizeStageId(rawStageId) ?? rawStageId;
    const stageId = this.data?.stages[normalized]
      ? normalized
      : (this.data?.stages[rawStageId] ? rawStageId : normalized);
    return { stageId, opLocalId };
  }

  /**
   * 短 op 引用（无阶段段）的候选解析（OF-02 短 ID）。
   *
   * 语义：**未 done 的**当前阶段命中即独占返回（与「先当前阶段」同义）；否则返回全 stages
   * 同名命中集，0 项 = 未找到、≥2 项 = 歧义——两者均由调用方判为无法解析（不猜）。
   * 当前阶段若已 `done`（`pipeline.current` 可暂时仍指向它），不得独占，避免把短 ID
   * 静默写到已收口阶段；此时走全局唯一命中 / 歧义判定。
   */
  private findShortOpRefMatches(opLocalId: string): OpIdParts[] {
    if (!this.data || opLocalId === '') {
      return [];
    }
    const rawCurrent = this.data.pipeline?.current?.stage ?? '';
    if (rawCurrent !== '') {
      // 双键回退（与 parseOpId / resolveCurrentPhase 同范式）：原始键优先，其次归一化键
      const currentKey = this.data.stages[rawCurrent]
        ? rawCurrent
        : (normalizeStageId(rawCurrent) ?? rawCurrent);
      const currentStage = this.data.stages[currentKey];
      if (currentStage && currentStage.phase !== 'done' && this.hasOpKey(currentStage, opLocalId)) {
        return [{ stageId: currentKey, opLocalId }];
      }
    }
    const hits: OpIdParts[] = [];
    for (const [stageId, stage] of Object.entries(this.data.stages)) {
      if (this.hasOpKey(stage, opLocalId)) {
        hits.push({ stageId, opLocalId });
      }
    }
    return hits;
  }

  /** ops 表是否含该本地 op 键（自有键 + 值超假，避免原型键 / 脏数据误命中） */
  private hasOpKey(stage: StageData | undefined, opLocalId: string): boolean {
    const ops = stage?.ops;
    if (!ops || typeof ops !== 'object' || opLocalId === '') {
      return false;
    }
    return Object.prototype.hasOwnProperty.call(ops, opLocalId) && !!ops[opLocalId];
  }

  /**
   * 解析 op 引用为「阶段 + 本地 op + 全名」（OF-02：命令层统一入口）。
   * 支持全名 `<stage>.<op>` 与短 ID `<op>`（解析规则见 `parseOpId`）。
   * @returns 命中时的规范三元组；未命中 / 歧义 → null（不猜）
   */
  resolveOpRef(ref: string): OpRefResolution | null {
    if (!this.data || typeof ref !== 'string' || ref === '') {
      return null;
    }
    const parts = this.parseOpId(ref);
    if (!parts) {
      return null;
    }
    const stage = this.data.stages[parts.stageId];
    if (!this.hasOpKey(stage, parts.opLocalId)) {
      return null;
    }
    return {
      stage: parts.stageId,
      op: parts.opLocalId,
      fullId: `${parts.stageId}.${parts.opLocalId}`,
    };
  }

  /**
   * 诊断无法解析的 op 引用（OF-02；仅在 `resolveOpRef` 返回 null 时有意义）。
   * 只读：不写盘、不改内存。
   *
   * 候选范围：短 ID → 全仓同名候选；全名 `<stage>.<op>` → 只列该阶段内的 op
   * （大仓下不给全仓噪声；阶段不存在时由命令层报 STAGE_NOT_FOUND，候选为空）。
   * @returns 失败原因（未找到 / 歧义）与候选全名；无数据时 null
   */
  diagnoseOpRef(ref: string): OpRefDiagnosis | null {
    if (!this.data || typeof ref !== 'string') {
      return null;
    }
    const dotIdx = ref.lastIndexOf('.');
    /** 全名引用：只列该阶段候选（阶段不存在 → 空，交由命令层报阶段错误）。 */
    if (dotIdx !== -1) {
      const rawStageId = ref.substring(0, dotIdx);
      const normalized = normalizeStageId(rawStageId) ?? rawStageId;
      const stageId = this.data.stages[normalized] ? normalized : rawStageId;
      const stage = this.data.stages[stageId];
      const candidates: string[] = [];
      if (stage !== undefined) {
        for (const opLocalId of Object.keys(stage.ops ?? {})) {
          if (this.hasOpKey(stage, opLocalId)) {
            candidates.push(`${stageId}.${opLocalId}`);
          }
        }
      }
      return { reason: 'not-found', matches: [], candidates };
    }
    const hits = this.findShortOpRefMatches(ref).map((p) => `${p.stageId}.${p.opLocalId}`);
    if (hits.length >= 2) {
      return { reason: 'ambiguous', matches: hits, candidates: hits };
    }
    const candidates: string[] = [];
    for (const [stageId, stage] of Object.entries(this.data.stages)) {
      for (const opLocalId of Object.keys(stage.ops ?? {})) {
        if (this.hasOpKey(stage, opLocalId)) {
          candidates.push(`${stageId}.${opLocalId}`);
        }
      }
    }
    return { reason: 'not-found', matches: [], candidates };
  }

  /** 根据 opId 查找 Op 对象 */
  private getOp(opId: string): Op | null {
    if (!this.data) {
      return null;
    }
    const parts = this.parseOpId(opId);
    if (!parts) {
      return null;
    }
    const stage = this.data.stages[parts.stageId];
    if (!stage) {
      return null;
    }
    return stage.ops[parts.opLocalId] ?? null;
  }

  /** 获取 op 的执行状态 */
  getOpState(opId: string): OpState | null {
    const op = this.getOp(opId);
    return op ? op.state : null;
  }

  /** 获取 op 的检查点 */
  getOpCheckpoints(opId: string): Checkpoints | null {
    const op = this.getOp(opId);
    return op ? op.checkpoints : null;
  }

  /**
   * 获取 ready 状态（pending 或 executing）的操作
   * 可选按 stageId 过滤
   */
  getReadyOps(stageId?: string): Op[] {
    if (!this.data) {
      return [];
    }
    const result: Op[] = [];
    for (const [sid, stage] of Object.entries(this.data.stages)) {
      if (stageId && sid !== stageId) {
        continue;
      }
      for (const op of Object.values(stage.ops)) {
        if (op.state === 'pending' || op.state === 'executing') {
          result.push({ ...op, id: `${sid}.${op.id}` });
        }
      }
    }
    return result;
  }

  /** 获取审查条目，可按 opId 过滤 */
  getReviewItems(opId?: string): ReviewItem[] {
    if (!this.data) {
      return [];
    }
    if (!opId) {
      return [...this.data.reviews];
    }
    return this.data.reviews.filter((r) => r.op === opId);
  }

  /**
   * 读取 op 模板文件内容（兼容 `op-NNN.md` 与历史 `op-NNN_{title}.md` 两种命名）。
   * B3-1 填充度检测与 healthCheck 空模板检查共用。
   * @returns 文件内容；未找到/不可读返回 null
   */
  readOpTemplate(stageId: string, opId: string): string | null {
    const parsed = parseStageId(stageId);
    if (!parsed) {
      return null;
    }
    const opsDir = resolve(this.projectPath, '.openfeel', 'plan', parsed.series, parsed.stageDir, 'ops');
    if (!existsSync(opsDir)) {
      return null;
    }
    try {
      const name = readdirSync(opsDir).find((f) => f === `${opId}.md` || f.startsWith(`${opId}_`));
      if (!name) {
        return null;
      }
      return readFileSync(resolve(opsDir, name), 'utf-8');
    } catch {
      // 目录/文件不可读视为未找到（不误判）
      return null;
    }
  }

  /** 获取指定 op 的重试次数 */
  getRetryCount(opId: string): number {
    const op = this.getOp(opId);
    return op ? op.attempts : 0;
  }

  /** 返回人类可读的流水线摘要（支持 i18n） */
  summary(lang: string = 'zh-CN'): string {
    if (!this.data) {
      return t('common.noInit', lang);
    }

    const stagesCount = Object.keys(this.data.stages).length;
    let opsCount = 0;
    for (const stage of Object.values(this.data.stages)) {
      // 类型守卫：仅统计普通对象 ops（跳过 null/undefined/数组）；draft 不计入完成度统计（A1 窄兼容第 2 条）
      if (stage.ops && typeof stage.ops === 'object' && !Array.isArray(stage.ops)) {
        opsCount += Object.values(stage.ops).filter((o) => (o as Op).state !== 'draft').length;
      }
    }

    const openReviews = this.data.reviews.filter(
      (r) => r.status === 'open',
    ).length;

    const cur = this.data.pipeline.current;
    const stagePhase = (cur.stage && this.data.stages[cur.stage])
      ? this.data.stages[cur.stage].phase
      : t('common.none', lang);
    const lines: string[] = [
      t('flow.status.title', lang),
      `${t('flow.status.globalStatus', lang)}: ${this.data.pipeline.phase}`,
      `${t('flow.status.currentStageLabel', lang)}: ${cur.stage || t('common.none', lang)} — ${t('flow.status.stagePhase', lang)}: ${stagePhase}`,
      `${t('flow.status.currentOp', lang)}: ${cur.stage ? `${cur.stage}.${cur.op}` : t('common.none', lang)}`,
      `${t('flow.status.retryCount', lang)}: ${this.data.pipeline.retry}`,
      `${t('flow.status.stagesCount', lang)}: ${stagesCount}`,
      `${t('flow.status.opsCount', lang)}: ${opsCount}`,
      `${t('flow.status.reviewPending', lang)}: ${openReviews}`,
      `${t('flow.status.logTotal', lang)}: ${this.data.log.length}`,
      `${t('flow.status.lastUpdated', lang)}: ${this.data.meta.updated}`,
    ];
    return lines.join('\n');
  }

  /** 获取 PipelineSummary 结构化摘要 */
  getSummary(): PipelineSummary {
    if (!this.data) {
      return {
        phase: 'uninitialized',
        currentOp: null,
        retryCount: 0,
        stagesCount: 0,
        opsCount: 0,
        reviewItemsOpen: 0,
        recentLogs: 0,
      };
    }

    let opsCount = 0;
    for (const stage of Object.values(this.data.stages)) {
      // 类型守卫：仅统计普通对象 ops（跳过 null/undefined/数组）；draft 不计入完成度统计（A1 窄兼容第 2 条）
      if (stage.ops && typeof stage.ops === 'object' && !Array.isArray(stage.ops)) {
        opsCount += Object.values(stage.ops).filter((o) => (o as Op).state !== 'draft').length;
      }
    }

    return {
      phase: this.data.pipeline.phase,
      currentOp: this.data.pipeline.current.stage
        ? `${this.data.pipeline.current.stage}.${this.data.pipeline.current.op}`
        : null,
      retryCount: this.data.pipeline.retry,
      stagesCount: Object.keys(this.data.stages).length,
      opsCount,
      reviewItemsOpen: this.data.reviews.filter((r) => r.status === 'open').length,
      recentLogs: this.data.log.length,
    };
  }

  /**
   * 将阶段注册到 flow.json 的 stages 中（若不存在）
   * @param stageName 阶段名（如 stage-01）
   * @param deps 依赖阶段列表（可选）
   */
  registerStage(stageName: string, deps: string[] = []): void {
    if (!this.data) {
      return;
    }
    if (this.data.stages[stageName]) {
      return; // 已注册，跳过（幂等，保持既有行为）
    }
    // 冲突检测：不同 stageId 映射同一 (series, stageDir) 时拒绝写入（结构化错误，命令层按类型分流 i18n）
    const conflict = findStageDirConflict(this.projectPath, stageName);
    if (conflict) {
      throw new StageDirConflictError(stageName, conflict);
    }
    this.data.stages[stageName] = {
      name: stageName,
      phase: 'plan_pending' as PipelinePhase,
      status: 'planned',
      deps,
      ops: {},
    };
    // 审计日志（P7）：仅在实际新增时写入；同 stageId 幂等跳过时不写（保持「仅记录实际动作」）。
    // 双轨说明（REV-42-002）：add_stage = 注册层（flow stage add / stage create，agent=flow-manager）；
    // register_stage = 完整层（plan stage add，建目录 + overview/status + 注册，agent=cli）。入口不同，非重复。
    this.appendLog({ time: '', agent: 'cli', action: 'register_stage', detail: { stageName, deps } });
  }

  // ═══ 阶段耗时统计 ═══

  /**
   * 记录阶段开始时间
   * @param stageId 阶段 ID（如 stage-01）
   */
  startStage(stageId: string): void {
    if (!this.data) {
      return;
    }
    const stage = this.data.stages[stageId];
    if (!stage) {
      return;
    }
    if (!stage.stats) {
      stage.stats = { start_time: '', end_time: '', duration_ms: 0 };
    }
    stage.stats.start_time = new Date().toISOString();
  }

  /**
   * 记录阶段结束时间并计算耗时
   * @param stageId 阶段 ID（如 stage-01）
   */
  endStage(stageId: string): void {
    if (!this.data) {
      return;
    }
    const stage = this.data.stages[stageId];
    if (!stage) {
      return;
    }
    // 确保 stats 已初始化
    if (!stage.stats) {
      stage.stats = { start_time: '', end_time: '', duration_ms: 0 };
    }
    stage.stats.end_time = new Date().toISOString();
    // 计算耗时（毫秒）
    if (stage.stats.start_time) {
      const startMs = new Date(stage.stats.start_time).getTime();
      const endMs = new Date(stage.stats.end_time).getTime();
      stage.stats.duration_ms = Math.max(0, endMs - startMs);
    }

    // 公域日志：阶段完成时汇总写入一条里程碑记录
    this.publicLogger.logMilestone(`阶段 ${stageId} 完成`, {
      action: 'stage_completed',
      stageId,
      durationMs: stage.stats?.duration_ms ?? 0,
      finalPhase: stage.phase,
    });
  }

  /**
   * 获取阶段耗时统计
   * @param stageId 阶段 ID（如 stage-01）
   * @returns 阶段耗时数据，不存在时返回 null
   */
  getStageStats(stageId: string): StageStats | null {
    if (!this.data) {
      return null;
    }
    const stage = this.data.stages[stageId];
    if (!stage || !stage.stats) {
      return null;
    }
    return { ...stage.stats };
  }

  /**
   * 获取所有阶段的耗时统计映射
   */
  getAllStageStats(): Record<string, StageStats> {
    if (!this.data) {
      return {};
    }
    const result: Record<string, StageStats> = {};
    for (const [stageId, stage] of Object.entries(this.data.stages)) {
      if (stage.stats) {
        result[stageId] = { ...stage.stats };
      }
    }
    return result;
  }

  // ═══ 日志骨架创建 ═══

  /**
   * 在私域日志目录创建带日期前缀的骨架文件
   * Agent 只需填充内容，无需手动创建文件
   * @param stageId 阶段 ID（如 v4.4-stage-02）
   * @param label 骨架标签（如 exec_running / review_pending / test_pending）
   */
  private createLogSkeleton(stageId: string, label: string): void {
    const username = this.getUsername();
    const now = new Date();
    const dateStr = this.formatDateStr(now);
    const logDir = resolve(this.projectPath, '.openfeel', 'users', username, 'log');

    // 确保私域日志目录存在
    if (!existsSync(logDir)) {
      mkdirSync(logDir, { recursive: true });
    }

    // 计算 NNN 序号（基于当日已有文件数 + 1）
    const nnn = this.computeSkeletonNnn(logDir, dateStr);
    const fileName = `${dateStr}-${String(nnn).padStart(3, '0')}.md`;
    const filePath = resolve(logDir, fileName);

    // 仅当文件不存在时创建（幂等性）
    if (!existsSync(filePath)) {
      const content = `# ${fileName.replace('.md', '')}
- **时间**：${now.toISOString()}
- **阶段**：${stageId}
- **节点**：${label}
- **状态**：待填充

> 此文件由流水线自动创建。请在此记录操作详情。
`;
      writeFileSync(filePath, content, 'utf-8');
    }
  }

  /** 获取当前用户名（委托给 PublicLogger） */
  private getUsername(): string {
    return this.publicLogger.getUsername();
  }

  /** 格式化日期为 yyyy-mm-dd */
  private formatDateStr(date: Date): string {
    return formatDate(date);
  }

  /** 计算当日已有文件数，返回下一个序号 */
  private computeSkeletonNnn(logDir: string, datePrefix: string): number {
    try {
      const entries = readdirSync(logDir);
      let maxNnn = 0;
      for (const entry of entries) {
        if (entry.startsWith(datePrefix) && entry.endsWith('.md')) {
          const nnnStr = entry.slice(datePrefix.length + 1, -3); // +1 跳过连字符
          const nnn = parseInt(nnnStr, 10);
          if (!isNaN(nnn) && nnn > maxNnn) {
            maxNnn = nnn;
          }
        }
      }
      return maxNnn + 1;
    } catch {
      return 1;
    }
  }

  // ═══ 跨会话上下文恢复 ═══

  /**
   * 从 flow.json + status.md 恢复上下文
   * 供 Feel 重启后准确恢复状态机位置，无需重新推断
   * @param lang 语言标识（默认 'zh-CN'）
   * @returns 恢复上下文对象
   */
  recoverContext(lang: string = 'zh-CN'): RecoveryContext {
    if (!this.data) {
      return {
        phase: null,
        currentOp: null,
        stageStatus: t('flow.recover.statusUninitialized', lang),
        blockedBy: '',
        pendingTasks: [],
      };
    }

    const cur = this.data.pipeline.current;
    // phase 从当前 stage 的 stage.phase 读取，而非全局 pipeline.phase
    const phase = (cur.stage && this.data.stages[cur.stage])
      ? this.data.stages[cur.stage].phase
      : null;
    const currentOp = (cur.stage && cur.op) ? `${cur.stage}.${cur.op}` : null;

    // 从 status.md 读取当前阶段详细状态
    let stageStatus = t('common.unknown', lang);
    let blockedBy = '';
    const pendingTasks: string[] = [];

    if (cur.stage) {
      const statusPath = this.findStatusPath(cur.stage);
      if (statusPath) {
        try {
          const content = readFileSync(statusPath, 'utf-8');

          // 提取执行模式
          const execMatch = content.match(/\*\*执行模式\*\*[：:]\s*(manual|auto)/);
          const modeLabel = execMatch
            ? (execMatch[1] === 'auto' ? t('flow.recover.statusAutoExec', lang) : t('flow.recover.statusManualExec', lang))
            : '';

          // 提取状态
          const statusMatch = content.match(/\*\*状态\*\*[：:]\s*(\S+)/);
          stageStatus = statusMatch ? statusMatch[1] : t('common.unknown', lang);
          if (modeLabel) {
            stageStatus += ` (${modeLabel})`;
          }

          // 提取阻塞原因
          const blockMatch = content.match(/\*\*阻塞原因\*\*[：:]\s*(.+)/);
          if (blockMatch) {
            blockedBy = blockMatch[1].trim();
          }

          // 提取待完成/待续事项
          // 查找待续事项或未完成的任务（`(?=##|$)` 支持其作为文件最后章节的边界场景）
          const todoSection = content.match(/##\s*待续事项[\s\S]*?(?=##|$)/i)
            || content.match(/##\s*待做[\s\S]*?(?=##|$)/i);
          if (todoSection) {
            const lines = todoSection[0].split(/\r?\n/);
            for (const line of lines) {
              const taskMatch = line.match(/[-*]\s*\[ \]\s*(.+)/);
              if (taskMatch) {
                pendingTasks.push(taskMatch[1].trim());
              }
            }
          }

          // 如果没有找到待续事项，尝试从所有阶段收集未完成的 op
          if (pendingTasks.length === 0) {
            for (const [, stage] of Object.entries(this.data.stages)) {
              for (const [opKey, op] of Object.entries(stage.ops)) {
                if (op.state === 'pending' || op.state === 'executing') {
                  pendingTasks.push(`${stage.name}.${opKey}: ${op.title}`);
                }
              }
            }
          }
        } catch {
          stageStatus = t('flow.recover.statusUnreadable', lang);
        }
      } else {
        stageStatus = t('flow.recover.statusFileMissing', lang);
      }
    } else {
      // 无当前阶段时，列出所有 pending/executing 的任务
      for (const [stageId, stage] of Object.entries(this.data.stages)) {
        for (const [opKey, op] of Object.entries(stage.ops)) {
          if (op.state === 'pending' || op.state === 'executing') {
            pendingTasks.push(`${stageId}.${opKey}: ${op.title}`);
          }
        }
      }
      stageStatus = t('flow.recover.statusNoCurrentStage', lang);
    }

    return { phase, currentOp, stageStatus, blockedBy, pendingTasks };
  }

  // ═══ 推进 ═══

  /**
   * 判定 `pipeline.current.stage` 是否指向给定阶段键（短名/全名归一；**只读**，不改 current）。
   * @param stageKey 阶段键（`stages` 中的实际键）
   */
  private currentPointsAt(stageKey: string): boolean {
    const cur = this.data?.pipeline.current.stage ?? '';
    if (cur === '') {
      return false;
    }
    const curKey = this.data?.stages[cur] ? cur : (normalizeStageId(cur) ?? cur);
    return curKey === stageKey;
  }

  /**
   * current 选择规则（v1.5.8 / REQ-029 P0）：把 `pipeline.current` 指向**插入序第一个非 done 阶段**（op 置空）。
   *
   * 用于阶段推进到 `done` 之后：
   * - 当前焦点仍是非 done 阶段 → 不动（不抢占别人的焦点）；
   * - 当前焦点即为刚 done 的阶段（或已悬空）→ 退到插入序第一个非 done 阶段；
   * - 全部阶段都 done → **保持现状**（不把 current 挪到 done 阶段；`pipeline.phase=done` 由既有逻辑处理）。
   *
   * @returns 是否发生了切换（无其它非 done 阶段 → false）
   */
  private focusFirstActiveStage(): boolean {
    if (!this.data) {
      return false;
    }
    const curRaw = this.data.pipeline.current.stage;
    const curKey = curRaw ? (this.data.stages[curRaw] ? curRaw : (normalizeStageId(curRaw) ?? curRaw)) : '';
    const curStage = curKey ? this.data.stages[curKey] : undefined;
    // 焦点已是活跃（非 done）阶段 → 保持现状，不抢占
    if (curStage && curStage.phase !== 'done') {
      return false;
    }
    const fallback = Object.keys(this.data.stages).find((k) => this.data!.stages[k].phase !== 'done');
    if (fallback === undefined) {
      return false; // 无其它非 done 阶段 → 保持现状（pipeline 全 done）
    }
    this.data.pipeline.current = { stage: fallback, op: '' };
    return true;
  }

  /**
   * 同步 pipeline.current 到指定阶段中首个 pending / executing 的 op。
   * 单一 owner：被 advanceStagePhase 与 recordAttempt 共用，禁止各自实现。
   * @param stageName 目标阶段 ID（如 'v1.1.2-stage-50'）
   * @returns 同步后的 current 快照（便于调用方复用，不写盘）
   */
  syncCurrentOp(stageName: string): { stage: string; op: string } {
    // 防御：阶段不存在时不改动 pipeline.current，直接返回当前快照
    const stage = this.data?.stages[stageName];
    if (!stage) {
      return {
        stage: this.data?.pipeline.current.stage ?? '',
        op: this.data?.pipeline.current.op ?? '',
      };
    }

    // 取首个 pending / executing 的 op
    const pendingOpEntry = Object.entries(stage.ops ?? {}).find(
      ([, op]) => op.state === 'pending' || op.state === 'executing',
    );
    // 命中 → 指向该 op；未命中（ops 全 done / 为空）→ 置空 op，绝不保留旧 op（T1 缺陷修复点）
    const synced = { stage: stageName, op: pendingOpEntry ? pendingOpEntry[0] : '' };
    if (this.data) {
      // 不触碰 pipeline.phase / pipeline.retry，也不做 IO（由调用方 save()）
      this.data.pipeline.current = synced;
    }
    return synced;
  }

  /**
   * T4：跨会话恢复判定。从 log 尾部回扫（本次条目尚未写入）取该 stage 最近一条
   * advance_stage_phase / reset_stage_phase 条目（要求 detail.to === exitedPhase）；
   * 任一侧不可信 / 缺失 → 返回 null（调用方省略 resumed 字段，不臆断；proc: 级不参与跨会话判定）。
   * @param log 审计日志（本次条目尚未 append）
   * @param stageKey 阶段键（完整 stageId）
   * @param exitedPhase 本次转换退出的 phase（= 上一次转换进入的 phase）
   * @param currentId 本次会话标识（含来源前缀）
   * @returns true = 异会话恢复；false = 同会话；null = 不可判定（省略字段）
   */
  private computeResumed(log: LogEntry[], stageKey: string, exitedPhase: string, currentId: string): boolean | null {
    // 可信判定：仅 env: / project: 前缀参与跨会话判定；proc: → 不可判定
    if (!(currentId.startsWith('env:') || currentId.startsWith('project:'))) {
      return null;
    }
    for (let k = log.length - 1; k >= 0; k--) {
      const e = log[k];
      if (e.action !== 'advance_stage_phase' && e.action !== 'reset_stage_phase') {
        continue;
      }
      const detail = e.detail as { stageName?: unknown; to?: unknown; session_id?: unknown };
      if (detail.stageName !== stageKey || detail.to !== exitedPhase) {
        continue;
      }
      const prevId = typeof detail.session_id === 'string' ? detail.session_id : '';
      // 旧条目无 session_id / 值非法 / 上一侧不可信 → 不可判定
      if (!(prevId.startsWith('env:') || prevId.startsWith('project:'))) {
        return null;
      }
      return prevId !== currentId; // 同值 → 同会话（false）；异值 → 跨会话恢复（true）
    }
    return null; // 无历史转换条目 → 不可判定
  }

  /**
   * 推进指定阶段到目标流水线阶段（新 API）
   * @param stageName 阶段名（如 stage-01）
   * @param phase 目标流水线阶段（PipelinePhase）
   * @param triggeredBy 触发者标识（如 'cli' / 'Feel'），默认 'flow-manager'
   * @param opts.reviewTier 本次调用的审查档位（**仅显式声明时写审计键** `review_tier`；缺省不写 ⟹ 既有条目逐字不变）
   * @param opts.reworkReason 审查通过后返工的整改原因（v1.3.3；仅写审计键 `rework_reason`，不参与状态机判定）
   * @param opts.gateOverride 留痕放行的统一记录（v1.6.1 / REQ-062 A62.2；**仅**门被拦后显式传入；
   *   缺省 = 拒绝。`gates` 会与本次实际触发的门取并集，`from`/`to` 由本方法按实际转换补全）
   * @param opts.allowGateOverride 兼容别名（v1.6.0 / REQ-056 旧调用点；内部归一为缺省 reason 的
   *   GateOverride。新代码请用 `gateOverride`。`--force` 的相位合法性跳过与此开关是两件事，此处不看 `--force` 本身）
   * @returns 是否触发 done 归档（true = 本次推进将阶段变为 done 且之前非 done，需在 save 后执行归档 commit）
   */
  advanceStagePhase(
    stageName: string,
    phase: PipelinePhase,
    triggeredBy?: string,
    opts?: { reviewTier?: ReviewTier; reworkReason?: string; gateOverride?: GateOverride; allowGateOverride?: boolean },
  ): boolean {
    if (!this.data) {
      return false;
    }
    const actualTrigger = triggeredBy ?? 'flow-manager';
    // v1.6.1 / REQ-062 A62.2：统一入口 —— 新名 `gateOverride` 与旧别名 `allowGateOverride` 在此归一，
    // 门判定只看这一个布尔（不再在多个 if 里各认一套开关）。
    const allowGateOverride = opts?.gateOverride !== undefined || opts?.allowGateOverride === true;

    // 校验 stageName 存在
    // REV-005：归一化 stageId（短名 → 全名）；此后函数体内一律使用 key（防半归一化）
    // 双键回退：兼容以短名建键的存量 / 测试数据（归一化键不存在时回退原始键）
    const normalized = normalizeStageId(stageName) ?? stageName;
    const key = this.data.stages[normalized] ? normalized : stageName;
    const stage = this.data.stages[key];
    if (!stage) {
      throw new Error(`阶段 '${stageName}' 不存在`);
    }

    // 校验 phase 为合法 PipelinePhase，非法时走模糊修正兜底
    let targetPhase: PipelinePhase;
    const phaseResult = PipelinePhaseSchema.safeParse(phase);
    if (!phaseResult.success) {
      const corrected = this.fuzzyCorrectPhase(phase as unknown as string);
      if (corrected) {
        console.warn(t('flow.manager.phaseAutoCorrectTmpl', getCliLang(this.projectPath), { phase: String(phase), corrected }));
        targetPhase = corrected;
      } else {
        throw new Error(`非法 phase '${phase}'，模糊修正失败`);
      }
    } else {
      targetPhase = phaseResult.data;
    }

    // REV 闭环：blocking REV > 0 时拒绝推进到 done（--force 仅降级警告）
    if (targetPhase === 'done') {
      // v1.3.3：复用单点归属谓词（含 stage 级 REV / 短名键归一），与归档摘要同口径
      const blockingOpen = listStageBlockingOpenReviews(this.data!.reviews, key);
      if (blockingOpen.length > 0) {
        const revList = blockingOpen
          .map((r) => `  ${r.id}: ${r.title} (priority=${r.priority})`)
          .join('\n');
        throw new Error(
          `无法推进到 done：存在 ${blockingOpen.length} 个未解决的阻塞 REV：\n${revList}`,
        );
      }
    }

    // 保存旧 phase 用于日志
    const fromPhase = stage.phase;

    // 门留痕收集（v1.6.0；v1.6.1 / REQ-062 A62.2 起统一写入 GateOverride 审计键集）：
    // 仅在被拦后显式留痕放行时写入 `appendLog.detail`；正常通过路径零新增键（既有条目字节级不变）。
    const gateOverrides: GateOverrideGate[] = [];

    // v1.5.8 / REQ-027「完成必审验」硬门：**进入** done 要求
    //   ① 阶段验证记录 result === 'pass'；② 关联需求全部 done（零关联放行——空集守卫）。
    // 位置：blocking REV 门之后、任何状态写入之前（拒绝路径零写盘零审计）；**无 force 逃生口**。
    // 已在 done 的阶段重复推进（幂等重入）不再复检——证据只需在首次收口时存在。
    if (targetPhase === 'done' && fromPhase !== 'done') {
      const gate = this.describeStageDoneGate(key);
      if (gate.verificationMissing || gate.incompleteRequirements.length > 0) {
        throw new Error(this.formatStageDoneGate(key, gate).join('\n'));
      }
    }

    // v1.6.0 / REQ-059 T8「账本陈旧」硬门：**跨越进入** done 前要求开发账本不再到期。
    // 顺序保证（裁定：门之前必先同步）：先跑一次 `maybeSyncDevStatus`——正常路径（同步成功）
    // 立即把 due 刷成 false，因此**不会误拦**；只有同步本身失败（`.openfeel/dev` 不可写等）
    // 才会拦，失败原因经 `DevSyncStaleError.reason` 带回，不再静默。
    // 位置：done 门之后（done 门优先报缺审验证据）、任何状态写入之前（拒绝路径 flow.json 零写盘）。
    // 放行只认显式 `allowGateOverride`（由 `flow advance --force` 传入），并在审计里留 `gate_overrides`。
    if (targetPhase === 'done' && fromPhase !== 'done') {
      const sync = maybeSyncDevStatus(this.projectPath);
      if (sync.due) {
        if (!allowGateOverride) {
          throw new DevSyncStaleError(
            key,
            sync.error ?? null,
            this.formatDevSyncStale(key, sync.error ?? null),
          );
        }
        gateOverrides.push('dev_sync');
        // v1.6.0 / REV-019：`flow advance` 出口已改为**只由本门同步一次**（命令层不再重复调用），
        // 因此「不静默」的失败原因出口也上移到核心层：留痕放行时输出一行 stderr（文案同 i18n 模板）。
        if (sync.error !== undefined) {
          console.warn(t('flow.dev.syncFailedTmpl', getCliLang(this.projectPath), { err: sync.error }));
        }
      }
    }

    // v1.6.0 / REQ-056 T5「执行前有计划」硬门：**跨越进入** exec_running 要求
    //   ① 阶段 `plan.md` 存在且写实；② 每个在办需求的 `REQ-NNN.plan.md` 存在且写实。
    // 位置：done 门之后、任何状态写入之前（拒绝路径零写盘零审计）；已在 exec_running
    // 及之后的阶段重复推进不复检（旧阶段不受影响）。
    // 触发条件（REV-014）：按**相位路径跨越**判定（{@link crossesExecRunning}），
    // 而非仅 `targetPhase === 'exec_running'`——否则 `--force` 单跳 `plan_passed → review_pending`
    // 会完全绕过本门且无审计。
    // `--force` 只跳过相位合法性，**不**绕过本门；放行只认显式 `allowGateOverride`，
    // 且必须在审计里留下 `gate_overrides` + 缺项快照（谁在什么缺项下推进）。
    let planGateOverride: StagePlanGate | null = null;
    if (crossesExecRunning(fromPhase, targetPhase)) {
      const planGate = this.describeStagePlanGate(key);
      if (isStagePlanGateBlocked(planGate)) {
        if (!allowGateOverride) {
          throw new StagePlanGateError(key, planGate, this.formatStagePlanGate(key, planGate));
        }
        planGateOverride = planGate;
        gateOverrides.push('plan');
      }
      // v1.6.0 / REQ-056 T6：计划门**放行**（含 `allowGateOverride` 留痕放行）即为在办需求
      // 盖「执行前计划指纹」章——事后 `→ done` 前比对，计划被改动必须留下 `## 偏差与回写` 证据。
      // 拒绝路径在上方已 throw（零写盘）；这里只改内存，落盘沿用命令层既有单次 save()，
      // **不新增写盘点**（与 advanceStagePhase 的其他内存写同一批）。
      this.stampRequirementPlanFingerprints();
    }

    // 更新 stage phase
    this.data.stages[key].phase = targetPhase;

    // Checkpoint 自动快照：phase 推进成功后保存 flow.json 快照到 .openfeel/checkpoints/（失败不阻塞推进）
    this.saveCheckpoint(key, targetPhase);

    // 日志强制落档骨架：关键 phase 节点自动创建骨架文件
    const SKELETON_PHASES: PipelinePhase[] = [
      'exec_running',
      'review_pending',
      'test_pending',
      'archiving',
    ];
    if (SKELETON_PHASES.includes(targetPhase)) {
      this.createLogSkeleton(key, targetPhase);
    }

    // 同步更新 pipeline.current：单一 owner syncCurrentOp（未命中置空 op，修复跨阶段悬空 T1）
    // v1.5.8 / REQ-029：**焦点就是被推进阶段**且推进到 done 时，改用「首个非 done 阶段」规则——
    // done 阶段不得占据焦点（否则 feel_next 以已归档阶段为焦点，见研究稿事故 #4）。
    // 焦点不在该阶段时的既有语义（syncCurrentOp 聚焦推进目标）保持不变。
    if (targetPhase === 'done' && this.currentPointsAt(key)) {
      this.focusFirstActiveStage();
    } else {
      this.syncCurrentOp(key);
    }

    // 同步更新 pipeline.phase：所有 stage 均 done 时置 'done'，否则 'active'（P3 全量 done 判定）
    // 说明（T6）：pipeline.phase 无条件覆写，手工 `paused` 属**软状态** —— 阶段推进即视为恢复，
    // 覆写为 active/done 属预期语义。如需硬暂停，请勿推进阶段（保持 paused 且不调用 advance）。
    // 空集守卫：无 stage 时 [].every(...) 为 true（vacuous truth），须排除以免误置 done。
    const allDone = Object.keys(this.data.stages).length > 0
      && Object.values(this.data.stages).every((s) => s.phase === 'done');
    this.data.pipeline.phase = (allDone ? 'done' : 'active') as MetaPhase;

    // T4：跨会话恢复标注（可选字段；任一侧不可信 / 缺失 → 省略 resumed，不臆断）
    // 计算在 appendLog 之前 → 回扫天然排除本次条目
    const sessionId = getSessionId({ projectPath: this.projectPath });
    const resumed = this.computeResumed(this.data.log, key, fromPhase, sessionId);

    // v1.6.1 / REQ-062 A62.2：审计键集唯一构造点（helper）。仅当本次确有门被留痕放行才写，
    // 拒绝路径在上方抛错（零写盘零审计），放行但门正常通过时同样零新增键。
    const gateAudit = gateOverrides.length === 0
      ? null
      : buildGateOverrideAudit(
        normalizeGateOverride(opts?.gateOverride, {
          gates: gateOverrides,
          by: actualTrigger,
          from: fromPhase,
          to: targetPhase,
        }),
        planGateOverride,
      );

    // 追加日志（使用实际触发者名，而非硬编码 'flow-manager'）
    // 审查档位留痕（stage-92 D-92-4）：review_tier **仅显式声明时**追加（既有键逐字保留，缺省条目字节级不变）
    this.appendLog({
      time: '',
      agent: actualTrigger,
      action: 'advance_stage_phase',
      detail: {
        stageName: key, from: fromPhase, to: targetPhase, session_id: sessionId,
        ...(resumed === null ? {} : { resumed }),
        ...(opts?.reviewTier === undefined ? {} : { review_tier: opts.reviewTier }),
        ...(opts?.reworkReason === undefined ? {} : { rework_reason: opts.reworkReason }),
        // v1.6.0 / REQ-056 T5 + REQ-059 T8；v1.6.1 / REQ-062 A62.2：门留痕放行统一由
        // buildGateOverrideAudit 构造（含 from/to/by/reason/at；gate_missing 仅计划门有结构化缺项）。
        // 正常通过零新增键（既有条目字节级不变）。
        ...(gateAudit === null ? {} : gateAudit),
      },
    });

    // REV-003: advance_stage_phase 改为 endStage 时批量聚合，取消逐条写入
    // this.publicLogger.logPhaseChange({...});

    // 同步 stage status（调用已有 mapPhaseToStageStatus）
    const prevStatus = stage.status;
    const newStatus = mapPhaseToStageStatus(targetPhase, prevStatus);
    stage.status = newStatus;

    // v1.3.3 P1-2：status.md 受管字段派生写（仅 CLI 写；缺失文件跳过；失败不阻塞推进）
    this.syncStatusManifest(key, targetPhase, fromPhase, prevStatus);

    // 自动记录阶段计时：首次状态变更时启动
    if (!stage.stats || !stage.stats.start_time) {
      this.startStage(key);
    }

    // 阶段完成时自动结束计时
    if (targetPhase === 'done' && prevStatus !== 'done') {
      this.endStage(key);
      // 需求聚合回写（T2）：仅 done 分支触发（非 done 推进不触发——REV-83-005）；
      // 纯内存，落盘由命令层既有单次 save() 承担（同事务，不新增写盘点）；不改控制流与返回值。
      syncRequirementStatus(this.data, key);
      // 归档 git commit 移出本方法：必须在 flow.json save 之后执行（否则 commit 不含本次 phase 变更）。
      // 返回 true 由命令层在 save 后调用 autoCommitOnDone。
      return true;
    }
    return false;
  }

  /**
   * 阶段 done 门缺项查询（v1.5.8 / REQ-027；纯只读，零写盘）。
   * 单源谓词：`advanceStagePhase` 的硬门与命令层（`flow advance --to done`）的拒绝文案共用，
   * 禁第二份「阶段 done 判据」表达式。
   * @param stageName 阶段 ID（短名 / 全名；与 advanceStagePhase 同款归一化 + 双键回退）
   * @returns 缺项（阶段不存在 → 两项皆空，由调用方的存在性校验负责）
   */
  describeStageDoneGate(stageName: string): StageDoneGate {
    const data = this.data;
    const normalized = normalizeStageId(stageName) ?? stageName;
    const key = data?.stages?.[normalized] ? normalized : stageName;
    const stage = data?.stages?.[key];
    if (!stage) {
      return { verificationMissing: false, incompleteRequirements: [] };
    }
    const incompleteRequirements: string[] = [];
    for (const requirementId of stageRequirementIds(stage)) {
      const req = (Array.isArray(data!.requirements) ? data!.requirements : []).find((r) => r?.id === requirementId);
      // v1.5.23 / REQ-043（六期反馈 #8）：显式 waive 的需求视为「已处置」，不再卡阶段 done。
      // waived 记录「谁/何时/为何放弃」，与 cancelled（用户取消）区分；归档摘要仍可见。
      if (req !== undefined && req.waiver !== undefined) { continue; }
      // 不存在（悬空关联）/ cancelled / rejected 一律视为「未完成」——保守口径：
      // 发布判据不看需求的终态细分，只认 done（放宽需用户显式确认发布，见 docs/commands.md）。
      if (!req || req.status !== 'done') { incompleteRequirements.push(requirementId); }
    }
    return { verificationMissing: stage.verification?.result !== 'pass', incompleteRequirements };
  }

  /**
   * 阶段 done 门缺项 → 本地化文案行（命令层 / 核心抛错共用；不自带输出与退出码）。
   * @param stageName 阶段 ID
   * @param gate `describeStageDoneGate` 的返回值
   * @param lang 语言标识（缺省按项目路径解析）
   * @returns 逐行文案（无缺项 → 空数组）
   */
  formatStageDoneGate(stageName: string, gate: StageDoneGate, lang?: string): string[] {
    const l = lang ?? getCliLang(this.projectPath);
    const lines: string[] = [];
    if (gate.verificationMissing) {
      lines.push(t('flow.manager.stageVerificationMissingTmpl', l, { stage: stageName }));
    }
    if (gate.incompleteRequirements.length > 0) {
      lines.push(t('flow.manager.stageRequirementsIncompleteTmpl', l, {
        stage: stageName,
        items: gate.incompleteRequirements.join(', '),
      }));
    }
    return lines;
  }

  /**
   * 阶段计划门缺项查询（v1.6.0 / REQ-056 T5；**纯只读，零写盘**）。
   *
   * 单源谓词：`advanceStagePhase` / `resetStagePhase` 的核心门与命令层
   * （`flow advance` / `flow stage reset`）的拒绝文案共用，禁第二份计划判据表达式。
   *
   * 「在办需求」口径（v1.8.0 / REQ-076 B2 收窄）：**本阶段 `stageRequirementIds` 关联的需求** ∧
   * `status ∈ AUTO_DONE_PRECONDITION`（`scheduled` / `in_progress`）∧ 未 `waiver`。
   * 旧口径（全量扫描所有在办需求）已废止——需求是工作单元、阶段是版本容器，但门保护的是
   * **本阶段进入执行**的前提：一个尚未 link 到本阶段的在办需求，其计划缺失不应卡住本阶段推进。
   *
   * **限定语（不掩盖残留面）**：收窄只对「未 link 到任何阶段」的需求无绕行面——这类需求开工仍受
   * 需求级计划门约束（`requirementPlanBlocker` 在 `linkedCount === 0` 时要求 `REQ-NNN.plan.md`
   * 写实）。但**已 link 到其它阶段**的需求：需求级门因 `linkedCount > 0` 放行，本门又只看本阶段，
   * 它实际由**所属阶段**的 `exec_running` 门负责；若所属阶段已越过 `exec_running`（门不再复检），
   * 该需求可在**没有本阶段计划**的情况下进入执行。这是本批收窄的已知残留面（plan §3.4 登记，
   * 由 review / verify 兜住），**不是「零绕过」**。
   *
   * 阶段不存在时两侧判定恒空，由调用方的存在性校验负责。已 done / cancelled / rejected / waived
   * 的需求不再需要计划（与 done 门的「已处置」口径一致）；draft 尚未进入执行范围。
   *
   * @param stageName 阶段 ID（短名 / 全名；与 advanceStagePhase 同款归一化 + 双键回退）
   * @returns 缺项（阶段不存在 → 两侧皆空，由调用方的存在性校验负责）
   */
  describeStagePlanGate(stageName: string): StagePlanGate {
    const data = this.data;
    const normalized = normalizeStageId(stageName) ?? stageName;
    const key = data?.stages?.[normalized] ? normalized : stageName;
    const stage = data?.stages?.[key];

    // ① 阶段计划：存在**且**写实（缺失与占位分列，A4b 用后者证明「存在 ≠ 写实」）
    let stagePlanMissing = false;
    let stagePlanUnfilled = false;
    if (stage) {
      const stagePlanPath = findStagePlanPath(this.projectPath, key);
      if (stagePlanPath === null) {
        stagePlanMissing = true;
      } else {
        try {
          if (!isStagePlanFilled(readFileSync(stagePlanPath, 'utf-8'))) { stagePlanUnfilled = true; }
        } catch {
          stagePlanMissing = true;   // 读不到 = 等同于缺失（不因 IO 失败而放行）
        }
      }
    }

    // ② 本阶段关联的在办需求计划：全局固定路径 + 统一写实判据
    const requirementsMissingPlan: string[] = [];
    const requirementsUnfilledPlan: string[] = [];
    const requirements: RequirementData[] = Array.isArray(data?.requirements) ? data!.requirements : [];
    // v1.8.0 / REQ-076 B2：只看本阶段关联需求（读侧单点 stageRequirementIds；阶段不存在 → 恒空）
    const linkedIds = new Set(stage ? stageRequirementIds(stage) : []);
    if (linkedIds.size > 0) {
      for (const req of requirements) {
        if (!req || typeof req.id !== 'string' || req.id === '') { continue; }
        if (!linkedIds.has(req.id)) { continue; }        // 未关联本阶段 → 不属于本阶段执行前提
        // 已 waived / 非在办 → 不需要执行前计划（只拦真正要做的）
        if (req.waiver !== undefined) { continue; }
        if (!(AUTO_DONE_PRECONDITION as readonly string[]).includes(req.status)) { continue; }
        const planPath = findRequirementPlanPath(this.projectPath, req.id);
        if (planPath === null) {
          requirementsMissingPlan.push(req.id);
          continue;
        }
        try {
          if (!isRequirementPlanFilled(readFileSync(planPath, 'utf-8'))) {
            requirementsUnfilledPlan.push(req.id);
          }
        } catch {
          requirementsMissingPlan.push(req.id);
        }
      }
    }

    return { stagePlanMissing, stagePlanUnfilled, requirementsMissingPlan, requirementsUnfilledPlan };
  }

  /**
   * 阶段计划门缺项 → 本地化文案行（命令层 / 核心抛错共用；不自带输出与退出码）。
   * 最后一行恒为「出路」提示（补计划 / `--force` 留痕放行）。
   *
   * @param stageName 阶段 ID
   * @param gate {@link describeStagePlanGate} 的返回值
   * @param lang 语言标识（缺省按项目路径解析）
   * @returns 逐行文案（无缺项 → 空数组）
   */
  formatStagePlanGate(stageName: string, gate: StagePlanGate, lang?: string): string[] {
    const l = lang ?? getCliLang(this.projectPath);
    const lines: string[] = [];
    if (gate.stagePlanMissing) {
      lines.push(t('flow.manager.stagePlanMissingTmpl', l, { stage: stageName }));
    }
    if (gate.stagePlanUnfilled) {
      lines.push(t('flow.manager.stagePlanUnfilledTmpl', l, { stage: stageName }));
    }
    if (gate.requirementsMissingPlan.length > 0) {
      lines.push(t('flow.manager.requirementsMissingPlanTmpl', l, {
        stage: stageName,
        items: gate.requirementsMissingPlan.join(', '),
      }));
    }
    if (gate.requirementsUnfilledPlan.length > 0) {
      lines.push(t('flow.manager.requirementsUnfilledPlanTmpl', l, {
        stage: stageName,
        items: gate.requirementsUnfilledPlan.join(', '),
      }));
    }
    if (lines.length > 0) {
      lines.push(t('flow.manager.stagePlanGateHint', l, { stage: stageName }));
    }
    return lines;
  }

  /**
   * 开发账本陈旧 → 本地化文案行（v1.6.0 / REQ-059 T8；核心抛错与命令层共用）。
   * 最后一行恒为「出路」提示（修复 `.openfeel/dev` 可写 / `--force` 留痕放行）。
   *
   * @param stageName 阶段 ID
   * @param reason 同步失败原因（null / 空 → 模板里的 {reason} 渲染为空串）
   * @param lang 语言标识（缺省按项目路径解析）
   * @returns 逐行文案（首行主文案 + 出路提示）
   */
  formatDevSyncStale(stageName: string, reason: string | null, lang?: string): string[] {
    const l = lang ?? getCliLang(this.projectPath);
    // i18n 模板用 {name} 作占位，原始异常消息里可能含花括号（如 JSON 片段）→ 先剔除，避免残留占位。
    const detail = reason === null || reason.trim() === ''
      ? ''
      : `（${reason.replace(/[{}]/g, '')}）`;
    return [
      t('flow.manager.devSyncStaleTmpl', l, { stage: stageName, reason: detail }),
      t('flow.manager.devSyncStaleHint', l, { stage: stageName }),
    ];
  }

  /**
   * 为在办需求盖「执行前计划指纹」章（v1.6.0 / REQ-056 T6；**纯内存 + 只读 IO**）。
   *
   * 调用点唯一：`advanceStagePhase` 的 T5 计划门**放行**分支（含 `allowGateOverride`
   * 留痕放行）——拒绝路径不到这里，因此「被拒但已盖章」的写盘泄漏不可能发生。
   * 「在办需求」口径（v1.8.0 / REQ-076 B2 说明）：本方法**仍是全量扫描**——它没有阶段上下文，
   * 且盖章是无害超集（多盖一个未关联需求的指纹不影响任何门；{@link describeStagePlanGate}
   * 已收窄到本阶段关联需求）。故此处只保留 `status ∈ AUTO_DONE_PRECONDITION` ∧ 未 `waiver`；
   * 计划缺失/不可读的条目**跳过盖章**（缺计划已被门拦下；`--force` 放行时也不伪造指纹）。
   *
   * 盖章内容：`{path, sha256(前 12 位), recorded_at}`；已有 `deviations` 计数**保留**
   * （重复进入 exec_running 不能把 force 留痕次数清零）。落盘由调用方 save() 承担。
   */
  private stampRequirementPlanFingerprints(): void {
    const data = this.data;
    if (!data) { return; }
    const requirements: RequirementData[] = Array.isArray(data.requirements) ? data.requirements : [];
    const at = new Date().toISOString();
    for (const req of requirements) {
      if (!req || typeof req.id !== 'string' || req.id === '') { continue; }
      if (req.waiver !== undefined) { continue; }
      if (!(AUTO_DONE_PRECONDITION as readonly string[]).includes(req.status)) { continue; }
      const planPath = findRequirementPlanPath(this.projectPath, req.id);
      if (planPath === null) { continue; }
      let md: string;
      try {
        md = readFileSync(planPath, 'utf-8');
      } catch {
        continue;                                  // 读不到 → 不盖章（不伪造指纹）
      }
      const deviations = typeof req.plan?.deviations === 'number' ? req.plan.deviations : undefined;
      req.plan = {
        path: getRequirementPlanRelPath(req.id),
        sha256: planSha12(md),
        recorded_at: at,
        ...(deviations === undefined ? {} : { deviations }),
      };
    }
  }

  /**
   * 记录阶段验证证据（v1.5.8 / REQ-027；纯内存 + 单条审计 `stage_verification`，落盘由调用方 save()）。
   * 相位门：仅 `phase === 'archiving'` 可记录（阶段验证是归档前证据；done 之后不再接受补记）。
   * 校验顺序固定（任一失败 → 零变更零审计）：阶段存在 → 相位 → result / kind 值域 → by / note 非空。
   * 覆盖语义：新记录整体替换旧记录（历史在 `data.log`）。
   * @param stageName 阶段 ID（短名 / 全名）
   * @param input 验证记录入参（值域校验在本方法单点）
   */
  recordStageVerification(
    stageName: string,
    input: { result: string; kind: string; by: string; note: string; evidence?: string; criteria?: string[]; session?: string },
  ): StageVerificationWriteResult {
    const data = this.data;
    if (!data) { throw new Error('flow.json 未加载'); }
    const normalized = normalizeStageId(stageName) ?? stageName;
    const key = data.stages[normalized] ? normalized : stageName;
    const stage = data.stages[key];
    if (!stage) { return { ok: false, code: 'not_found' }; }
    if (stage.phase !== 'archiving') { return { ok: false, code: 'invalid_phase' }; }
    const result = typeof input?.result === 'string' ? input.result.trim() : '';
    const kind = typeof input?.kind === 'string' ? input.kind.trim() : '';
    const by = typeof input?.by === 'string' ? input.by.trim() : '';
    const note = typeof input?.note === 'string' ? input.note.trim() : '';
    const evidence = typeof input?.evidence === 'string' ? input.evidence.trim() : '';
    // v1.5.23 / REQ-044（六期反馈 #10）：验收判据 id（只读引用，**不参与 done 门**）。
    // 结构留在验证记录里，归档摘要与后续 criteria 注册表可直接消费。
    const criteria = Array.isArray(input?.criteria)
      ? input.criteria.map((c) => (typeof c === 'string' ? c.trim() : '')).filter((c) => c !== '')
      : [];
    if (result !== 'pass' && result !== 'fail') { return { ok: false, code: 'invalid_field' }; }
    if (!(VERIFICATION_KINDS as readonly string[]).includes(kind)) { return { ok: false, code: 'invalid_field' }; }
    if (by === '' || note === '') { return { ok: false, code: 'invalid_field' }; }
    stage.verification = {
      result,
      kind: kind as (typeof VERIFICATION_KINDS)[number],
      by,
      at: new Date().toISOString(),
      note,
      ...(evidence === '' ? {} : { evidence }),
      ...(criteria.length === 0 ? {} : { criteria }),
      // v1.5.24 / REQ-049：署名用项目用户，人机区分与回溯看 session
      ...(typeof input?.session === 'string' && input.session.trim() !== '' ? { session: input.session.trim() } : {}),
    };
    this.appendLog({
      time: '',
      agent: 'cli',
      action: 'stage_verification',
      detail: { stage: key, result, kind, by },
    });
    return { ok: true, changed: true };
  }

  /**
   * 复位指定阶段的 phase（允许越过正向转移表回退/前进）。
   * 约束：
   * - `to` 必须为合法 PipelinePhase（PipelinePhaseSchema；非法直接抛错，不模糊修正）；
   * - `to === 'done'` 复用 advanceStagePhase 的阻塞 REV 检查（--force 不可绕过）；
   * - 写入 phase 后按 mapPhaseToStageStatus 同步 status（phase 为唯一事实源）；
   * - 仅当 pipeline.current 指向该阶段时同步 current.op；重算宏观 pipeline.phase；
   * - 留审计日志 reset_stage_phase；**不触发归档 commit**、**不写 checkpoint 快照**。
   * @param stageName 阶段 ID（短名/全名）
   * @param to 目标 phase 字符串
   * @param options.dryRun 仅计算不修改内存（命令层不 save）
   * @param options.gateOverride 留痕放行的统一记录（v1.6.1 / REQ-062 A62.2—A62.3；**仅** `flow stage reset --force`
   *   显式传入；缺省 = 拒绝，闭合「复位绕过 exec 门」的后门。`from`/`to`/`gates` 由本方法按实际转换补全）
   * @param options.allowGateOverride 兼容别名（v1.6.0 / REQ-056 旧调用点；内部归一为缺省 reason 的
   *   GateOverride；新代码请用 `gateOverride`）
   * @returns 复位结果（from/to/status/changed）
   */
  resetStagePhase(stageName: string, to: string, options: { dryRun?: boolean; gateOverride?: GateOverride; allowGateOverride?: boolean } = {}): ResetStageResult {
    if (!this.data) {
      throw new Error('flow.json 未加载');
    }
    // REV-005：归一化 stageId（短名 → 全名）+ 双键回退（与 advanceStagePhase 同范式）
    const normalized = normalizeStageId(stageName) ?? stageName;
    const key = this.data.stages[normalized] ? normalized : stageName;
    const stage = this.data.stages[key];
    if (!stage) {
      throw new Error(`阶段 '${stageName}' 不存在`);
    }

    // 值域校验：复用 PipelinePhaseSchema（reset 须显式合法值，不做模糊修正）
    const parsed = PipelinePhaseSchema.safeParse(to);
    if (!parsed.success) {
      throw new Error(`非法 phase '${to}'`);
    }
    const targetPhase: PipelinePhase = parsed.data;
    const fromPhase = stage.phase;
    const projectedStatus = mapPhaseToStageStatus(targetPhase, stage.status);

    // to=done：复用 advanceStagePhase 的 REV 阻塞检查（同语义，--force 不可绕过）
    if (targetPhase === 'done') {
      // v1.3.3：单点归属谓词（stage 级 REV / 短名键归一）——与 advance / 归档摘要同口径
      const blockingOpen = listStageBlockingOpenReviews(this.data.reviews, key);
      if (blockingOpen.length > 0) {
        const revList = blockingOpen
          .map((r) => `  ${r.id}: ${r.title} (priority=${r.priority})`)
          .join('\n');
        throw new Error(
          `无法复位到 done：存在 ${blockingOpen.length} 个未解决的阻塞 REV：\n${revList}`,
        );
      }
    }

    // 幂等：phase 与投影 status 均无变化 → no-op（dryRun 与真实路径一致）
    const changed = fromPhase !== targetPhase || stage.status !== projectedStatus;

    // v1.6.1 / REQ-062 A62.2：与 advanceStagePhase 同一套归一（新名 + 兼容别名）。
    const allowGateOverride = options.gateOverride !== undefined || options.allowGateOverride === true;
    // v1.6.0 / REQ-056 T5：复位到 exec_running 必须与 exec 门同口径复检计划（否则复位就是绕过口）。
    // 位置：REV 阻塞检查之后、任何内存写入之前（拒绝路径零变更零审计）；幂等（from === to）自然不触发。
    const gateOverrides: GateOverrideGate[] = [];
    let planGateOverride: StagePlanGate | null = null;
    if (targetPhase === 'exec_running' && fromPhase !== 'exec_running') {
      const planGate = this.describeStagePlanGate(key);
      if (isStagePlanGateBlocked(planGate)) {
        if (!allowGateOverride) {
          throw new StagePlanGateError(key, planGate, this.formatStagePlanGate(key, planGate));
        }
        planGateOverride = planGate;
        gateOverrides.push('plan');
      }
    }

    if (options.dryRun || !changed) {
      return { changed, from: fromPhase, to: targetPhase, status: projectedStatus };
    }

    // v1.6.0 / REQ-056 T6：复位到 exec_running 的**放行**同样补盖计划指纹（与 advanceStagePhase
    // 的计划门同口径，否则「复位 → 执行 → done」可绕过偏差校验）。dryRun / no-op 已在上面早退，
    // 因此不会出现「预演却已盖章」；落盘沿用命令层既有单次 save()。
    if (targetPhase === 'exec_running' && fromPhase !== 'exec_running') {
      this.stampRequirementPlanFingerprints();
    }

    // 写入（phase 权威 + status 投影）
    stage.phase = targetPhase;
    stage.status = projectedStatus;

    // 审计日志：reset 为修复而非里程碑推进
    // T4：跨会话恢复标注（与 advanceStagePhase 同款；计算在 appendLog 之前）
    const resetSessionId = getSessionId({ projectPath: this.projectPath });
    const resetResumed = this.computeResumed(this.data.log, key, fromPhase, resetSessionId);
    // v1.6.1 / REQ-062 A62.2—A62.3：`reset --to <后置相> --force` 与 advance 写同一审计键集
    // （含 from/to/by/reason/at）；无 override 条目时不写任何审计键（零伪造审计）。
    const resetGateAudit = gateOverrides.length === 0
      ? null
      : buildGateOverrideAudit(
        normalizeGateOverride(options.gateOverride, {
          gates: gateOverrides,
          by: 'flow-manager',
          from: fromPhase,
          to: targetPhase,
        }),
        planGateOverride,
      );
    this.appendLog({
      time: '',
      agent: 'flow-manager',
      action: 'reset_stage_phase',
      detail: { stageName: key, from: fromPhase, to: targetPhase, session_id: resetSessionId, ...(resetResumed === null ? {} : { resumed: resetResumed }), ...(resetGateAudit === null ? {} : resetGateAudit) },
    });

    // 需求聚合对称回退（T2）：聚合视图重算——聚合 ≠ done ∧ 需求 status === done → 回退 in_progress；
    // 纯内存；dryRun / no-op 已在 :1585 早退（本点不可达）；不新增写盘点。
    syncRequirementStatus(this.data, key);

    // 仅当 current 指向该阶段时同步 op 指针（其它阶段的 current 不被动）
    const curStage = this.data.pipeline.current.stage;
    const normCur = curStage ? (normalizeStageId(curStage) ?? curStage) : '';
    if (normCur === key) {
      this.syncCurrentOp(key);
    }

    // 宏观 pipeline.phase 派生：全量 done → done，否则 active（与 advanceStagePhase 一致）
    const allDone = Object.keys(this.data.stages).length > 0
      && Object.values(this.data.stages).every((s) => s.phase === 'done');
    this.data.pipeline.phase = (allDone ? 'done' : 'active') as MetaPhase;

    return { changed, from: fromPhase, to: targetPhase, status: projectedStatus };
  }

  /**
   * git 工作树探针：是否位于 git 工作树内（失败 / 非仓库 → false）。
   * 供 `shouldAutoCommit` 注入——决策函数本身保持纯（无 git 调用，可单测）。
   */
  private isGitWorkTree(): boolean {
    try {
      const revParse = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
        stdio: 'pipe',
        cwd: this.projectPath,
      });
      return String(revParse).trim() === 'true';
    } catch {
      return false;
    }
  }

  /**
   * git 工作树探针：是否存在改动（`git status --porcelain` 非空）。
   * 探测失败 → 保守返回 true（不因探针失败而静默跳过提交，交给 commit 阶段报错）。
   */
  private hasWorkTreeChanges(): boolean {
    try {
      const status = execFileSync('git', ['status', '--porcelain'], {
        stdio: 'pipe',
        cwd: this.projectPath,
      });
      return String(status).trim().length > 0;
    } catch {
      return true;
    }
  }

  /**
   * 阶段归档自动 git 提交
   * 目标 phase 为 done 时自动将工作区变更提交，保证归档点有版本记录。
   * 非 git 仓库、git 不可用或无变更时静默跳过，不阻塞 done 推进。
   * 必须在 flow.json save() 之后调用，确保 commit 包含本次 phase 变更。
   *
   * **多会话防污染（v1.5.8 / REQ-029 P0）**：先走 `shouldAutoCommit` 决策——
   * 检测到**其它存活会话**时**绝不**执行 `git add -A`（会把别人的未完成改动扫进本阶段归档
   * 提交，见 docs/research/multi-session-convergence.md 事故 #1），改为告警并提示人工
   * scoped commit。提交时排除快照目录 `.openfeel/checkpoints/**`（运行时噪声）。
   * @param stageName 阶段名（用于 commit message）
   */
  public autoCommitOnDone(stageName: string): void {
    this.autoCommitWorkTree(`chore: 阶段归档 ${stageName}`, {
      ok: 'flow.advance.gitCommitOkTmpl',
      skip: 'flow.advance.gitCommitSkipTmpl',
      noRepo: 'flow.advance.gitCommitNoRepoWarnTmpl',
      concurrent: 'flow.advance.gitCommitConcurrentSessionsWarnTmpl',
      vars: { stage: stageName },
    });
  }

  /**
   * 版本归档（`flow archive`）的收尾提交（v1.5.24 / REQ-046）。
   *
   * 背景：归档会写 `flow-archive/<version>.json` 并把阶段/需求移出 `flow.json`，
   * 但此前没有提交通道——done 相位禁 `git commit`，只能靠「收尾提交」窄口，
   * 且窄口要求单条无管道命令，人很容易漏提交。
   *
   * 语义与 `autoCommitOnDone` 完全同源（同一决策函数 + 同一排除规则）：
   * 非 git / 无变更 / 有并发会话时**不改工作树**，返回状态供调用方决定是否提示。
   * @param version 归档版本号（用于 commit message）
   * @param options.quiet 静默（`--json` 模式下避免污染单文档输出）
   */
  public autoCommitArchive(version: string, options: { quiet?: boolean } = {}): AutoCommitStatus {
    return this.autoCommitWorkTree(`chore: 归档 ${version}（版本分片）`, {
      ok: 'flow.archive.gitCommitOkTmpl',
      skip: 'flow.archive.gitCommitSkipTmpl',
      noRepo: 'flow.archive.gitCommitNoRepoWarnTmpl',
      concurrent: 'flow.archive.gitCommitConcurrentSessionsWarnTmpl',
      failed: 'flow.archive.gitCommitFailedWarnTmpl',
      vars: { version },
      // v1.5.24 审查修订：归档只产出 `.openfeel/**` 的变化，**范围化暂存**，避免把用户的
      // WIP（源码 / 文档）混进「版本分片」提交——这是发布边界，不能靠全树 `git add -A`。
      paths: [
        '.openfeel/flow.json',
        '.openfeel/flow.json.bak',
        '.openfeel/flow-archive',
        '.openfeel/requirements',
      ],
    }, options);
  }

  /**
   * 自动提交单点实现（`autoCommitOnDone` / `autoCommitArchive` 共用）。
   * 只在「仓库内 + 有变更 + 无并发会话」时执行；其余分支不改工作树。
   */
  private autoCommitWorkTree(
    message: string,
    display: {
      ok: string; skip: string; noRepo: string; concurrent: string;
      /** quiet 模式下提交失败时的 stderr 提示键（v1.5.24 审查修订：失败必须有信号） */
      failed?: string;
      /** 范围化暂存路径（缺省 = 全树 `git add -A`；归档用 `.openfeel/**` 限定范围） */
      paths?: string[];
      vars: Record<string, string>;
    },
    options: { quiet?: boolean } = {},
  ): AutoCommitStatus {
    const quiet = options.quiet === true;
    const lang = getCliLang(process.cwd());
    const sessionId = getSessionId({ projectPath: this.projectPath });
    // 决策函数纯：git 探针在此注入（vitest 无 git 时由测试注入假探针）
    const decision = shouldAutoCommit(this.projectPath, sessionId, Date.now(), {
      inRepo: () => this.isGitWorkTree(),
      hasChanges: () => this.hasWorkTreeChanges(),
    });

    if (decision.reason === 'concurrent-sessions') {
      if (!quiet) {
        console.warn(t(display.concurrent, lang, {
          ...display.vars,
          sessions: decision.liveSessions.join(', '),
        }));
      }
      return 'skipped-concurrent';
    }
    if (decision.reason === 'no-repo') {
      if (!quiet) {
        console.warn(t(display.noRepo, lang, display.vars));
        console.log(t(display.skip, lang, display.vars));
      }
      return 'skipped-no-repo';
    }
    if (decision.reason === 'no-changes') {
      if (!quiet) console.log(t(display.skip, lang, display.vars));
      return 'skipped-no-changes';
    }

    try {
      // cwd 指向项目根，确保 git 在 flow.json 所在仓库执行而非进程工作目录
      // 使用 execFileSync 数组参数（无 shell 解析），避免名字注入 shell（T16）
      // `:(exclude)` 排除 checkpoints 快照目录（运行时产物；其余 .openfeel 状态仍入库）
      const addArgs = display.paths !== undefined && display.paths.length > 0
        ? ['add', '-A', '--', ...display.paths]
        : ['add', '-A', '--', '.', ':(exclude).openfeel/checkpoints/**'];
      execFileSync('git', addArgs, {
        stdio: 'pipe',
        cwd: this.projectPath,
      });
      // 会话标识单独成段（不改变既有消息前缀断言）
      execFileSync('git', ['commit', '-m', message, '-m', `session=${sessionId}`], {
        stdio: 'pipe',
        cwd: this.projectPath,
      });
      if (!quiet) console.log(t(display.ok, lang, display.vars));
      return 'committed';
    } catch {
      // 提交阶段失败（hook / 冲突 / 竞态 / 缺 user.email）：索引可能已被暂存但未提交。
      // quiet 模式（JSON 输出）也必须给一行 stderr——否则调用方会误以为已提交。
      if (!quiet) {
        if (!this.isGitWorkTree()) console.warn(t(display.noRepo, lang, display.vars));
        console.log(t(display.skip, lang, display.vars));
      } else if (display.failed !== undefined) {
        console.error(t(display.failed, lang, display.vars));
      }
      return 'failed';
    }
  }

  /**
   * 新增流水线阶段
   * @param stageId 阶段标识符（如 v4.3）
   * @param initialPhase 初始流水线阶段，默认 plan_pending
   */
  addStage(stageId: string, initialPhase: PipelinePhase = 'plan_pending'): void {
    if (!this.data) {
      return;
    }
    if (this.data.stages[stageId]) {
      throw new Error(`Stage '${stageId}' already exists`);
    }
    // 冲突检测：不同 stageId 映射同一 (series, stageDir) 时拒绝写入（结构化错误，命令层按类型分流 i18n）
    // 先于占用检查：已注册 stageId 的同目录冲突信息更精确（明确指出另一个 stageId）。
    const conflict = findStageDirConflict(this.projectPath, stageId);
    if (conflict) {
      throw new StageDirConflictError(stageId, conflict);
    }
    // v1.5.7：目录已被历史阶段占用（未注册但目录残留）→ 拒绝，避免静默接管归档阶段的产物
    const occupancy = inspectStageDirOccupancy(this.projectPath, stageId);
    if (occupancy && occupancy.blockers.length > 0) {
      throw new StageDirOccupiedError(stageId, occupancy);
    }
    this.data.stages[stageId] = {
      name: stageId,
      phase: initialPhase,
      // v1.5.24 / REQ-048（审查修订）：初值也走投影单点，避免「以 exec_running/scheme_* 建阶段」
      // 时 phase 与 status 当场不一致（autoRepairInconsistency 只覆盖 done 两种组合，修不到这里）。
      status: mapPhaseToStageStatus(initialPhase, 'planned'),
      deps: [],
      ops: {},
    };
    this.data.pipeline.current = {
      stage: stageId,
      op: '',
    };
    this.appendLog({
      time: '',
      agent: 'flow-manager',
      action: 'add_stage',
      detail: { stageId, phase: initialPhase },
    });
  }

  /**
   * 检查阶段是否可安全移除（只读，不写盘）。
   *
   * 判定顺序：ops 非空 → 当前活跃阶段 → 被其它阶段 deps 引用。
   * force=true 时越过三项校验（ok 恒 true，阶段不存在除外），但 opCount/isCurrent/referencing 仍如实返回。
   *
   * deps 匹配：精确相等，或 dep/target 经 parseStageId 解析后 (series, stageDir) 相同（兼容短名）。
   * 存量 stage 可能缺 deps 字段（StageData.deps 虽为必填，历史数据未必），以 Array.isArray 守卫。
   *
   * @param stageId 目标阶段 ID
   * @param options.force 是否越权检查
   * @returns 可移除性检查结果
   */
  checkRemovable(stageId: string, options: { force?: boolean } = {}): RemovalCheck {
    if (!this.data) {
      return { ok: false, reason: '流水线数据未加载', opCount: 0, isCurrent: false, referencing: [] };
    }
    // REV-007：入口归一化（短名 → 全名）+ 双键回退（归一化键优先，短名键不被误改）
    const key = normalizeStageId(stageId) ?? stageId;
    const raw = this.data.stages[stageId];
    const stageKey = this.data.stages[key] ? key : (raw ? stageId : key);
    const stage = this.data.stages[stageKey];
    if (!stage) {
      return { ok: false, reason: `阶段不存在：'${stageKey}'`, opCount: 0, isCurrent: false, referencing: [] };
    }

    const opCount = stage.ops && typeof stage.ops === 'object' && !Array.isArray(stage.ops)
      ? Object.keys(stage.ops).length
      : 0;
    const isCurrent = this.data.pipeline.current.stage === stageKey;

    // 引用者扫描：其余 stages 的 deps 命中该阶段者（REV-004）
    const target = parseStageId(stageKey);
    const referencing: string[] = [];
    for (const [otherId, otherStage] of Object.entries(this.data.stages)) {
      if (otherId === stageKey) {
        continue;
      }
      // 存量 stage 可能缺 deps 字段，以 Array.isArray 守卫
      const deps = Array.isArray(otherStage.deps) ? otherStage.deps : [];
      const hit = deps.some((dep) => {
        if (dep === stageKey) {
          return true;
        }
        const parsed = parseStageId(dep);
        return !!parsed && !!target && parsed.series === target.series && parsed.stageDir === target.stageDir;
      });
      if (hit) {
        referencing.push(otherId);
      }
    }

    if (!options.force) {
      // 错误路径：ops 非空（存在未归档操作方案）
      if (opCount > 0) {
        return { ok: false, reason: `阶段 '${stageKey}' 仍有 ${opCount} 个未归档的 op；如需强制移除此阶段，请加 --force`, opCount, isCurrent, referencing };
      }
      // 错误路径：当前活跃阶段
      if (isCurrent) {
        return { ok: false, reason: `阶段 '${stageKey}' 是当前活跃阶段；如需强制移除，请加 --force（将自动回退 current）`, opCount, isCurrent, referencing };
      }
      // 错误路径：被其它阶段 deps 引用（REV-004）
      if (referencing.length > 0) {
        return { ok: false, reason: `阶段 '${stageKey}' 被其它阶段依赖：${referencing.join(', ')}；如需强制移除（将产生悬空依赖），请加 --force`, opCount, isCurrent, referencing };
      }
    }
    return { ok: true, opCount, isCurrent, referencing };
  }

  /**
   * 移除流水线阶段（仅注销 flow.json 注册；**不删除目录**）。
   *
   * 安全校验复用 checkRemovable：ops 非空 / 当前活跃阶段 / 被其它阶段 deps 引用，默认拒绝，--force 越过。
   * --force 移除时**不清理**引用者 deps 中的悬空项（deps 为声明式引用；保留原样 + 日志 referencing/snapshot 使失真可审计）。
   * 移除后 current 兜底：若 current 指向被删阶段，按 stages 插入序回退首个非 done；无则清空 current。
   * 目录删除由调用方在 `save()` 成功后执行（REV-41 REV-009 事务顺序：避免 save 失败但目录已删的中间态）。
   *
   * @param stageId 目标阶段 ID
   * @param options.force 越过安全校验；options.purge 计算待删 plan 目录（不在此处删除）
   * @returns purgeTarget：`--purge` 时待删除的 plan 目录绝对路径；否则 undefined
   */
  removeStage(stageId: string, options: { force?: boolean; purge?: boolean } = {}): { purgeTarget?: string } {
    if (!this.data) {
      return {};
    }
    // REV-007：入口归一化（短名 → 全名）+ 双键回退（归一化键优先，短名键不被误改），以 stageKey 贯穿
    const key = normalizeStageId(stageId) ?? stageId;
    const raw = this.data.stages[stageId];
    const stageKey = this.data.stages[key] ? key : (raw ? stageId : key);
    const check = this.checkRemovable(stageKey, { force: options.force });
    if (!check.ok) {
      // 错误路径：安全校验未通过 → 保留既有文案（用户输入原样）
      throw new Error(check.reason ?? `无法移除阶段 '${stageId}'`);
    }

    // 阶段快照（REV-006）：误删后可从审计日志重建
    const stage = this.data.stages[stageKey];
    const snapshot = {
      phase: stage.phase,
      status: stage.status,
      deps: Array.isArray(stage.deps) ? [...stage.deps] : [],
      opKeys: Object.keys(stage.ops ?? {}),
    };

    // ── 注销 flow.json 注册 ──
    delete this.data.stages[stageKey];

    // ── current 兜底：不悬空 ──
    if (this.data.pipeline.current.stage === stageKey) {
      const remaining = Object.keys(this.data.stages);
      const fallback = remaining.find((k) => this.data!.stages[k].phase !== 'done');
      if (fallback) {
        const pendingOp = Object.entries(this.data.stages[fallback].ops ?? {}).find(
          ([, op]) => op.state === 'pending' || op.state === 'executing',
        );
        this.data.pipeline.current = { stage: fallback, op: pendingOp ? pendingOp[0] : '' };
      } else {
        this.data.pipeline.current = { stage: '', op: '' };
      }
    }

    // ── --purge：仅计算待删目录，不在此处删除（须 save() 成功后再删，REV-009 事务顺序） ──
    let purgeTarget: string | undefined;
    if (options.purge) {
      const parsed = parseStageId(stageKey);
      if (parsed) {
        const dir = resolve(this.projectPath, '.openfeel', 'plan', parsed.series, parsed.stageDir);
        if (existsSync(dir)) {
          purgeTarget = dir;
        }
      }
    }

    // ── 审计日志（含引用者与阶段快照，REV-004 / REV-006；purgeTarget 记录删除意图） ──
    this.appendLog({
      time: '',
      agent: 'cli',
      action: 'remove_stage',
      detail: { stageId: stageKey, purgeTarget: purgeTarget ?? null, referencing: check.referencing, snapshot },
    });

    return { purgeTarget };
  }

  /**
   * 推进流水线阶段（旧 API）
   * @param opId 操作 ID（格式 "stage-xx.op-xxx"）
   * @param to 目标流水线阶段
   * @param stageId 可选阶段 ID，传入时同步更新 flow.json.stages[stageId].status
   * @param force 是否强制执行（非法 phase 时走模糊修正路径）
   * @deprecated 请使用 advanceStagePhase(stageName, phase) 替代。内部保留 op 级逻辑后委托给 advanceStagePhase。
   */
  advancePhase(opId: string | null, to: string, stageId?: string, force?: boolean): void {
    console.warn(t('flow.manager.advancePhaseDeprecated', getCliLang(this.projectPath)));

    // ── 1. 校验目标 phase ──
    let targetPhase: PipelinePhase;
    const phaseResult = PipelinePhaseSchema.safeParse(to);
    if (!phaseResult.success) {
      if (force) {
        const corrected = this.fuzzyCorrectPhase(to);
        if (corrected) {
          console.warn(t('flow.manager.phaseAutoCorrectShortTmpl', getCliLang(this.projectPath), { to: String(to), corrected }));
          targetPhase = corrected;
        } else {
          console.error(`错误: '${to}' 不是合法的 PipelinePhase 值，且无法自动修正`);
          throw new Error(`非法 phase '${to}'，模糊修正失败`);
        }
      } else {
        const validPhasesStr = (PIPELINE_PHASES as readonly string[]).join(', ');
        console.error(`错误: '${to}' 不是合法的 PipelinePhase。合法值: [${validPhasesStr}]`);
        return;
      }
    } else {
      targetPhase = phaseResult.data;
    }

    if (!this.data) {
      return;
    }

    // ── 2. 解析 stageId ──
    const resolvedStageId = stageId || (opId ? this.parseOpId(opId)?.stageId : this.data.pipeline.current.stage);
    if (!resolvedStageId) {
      console.warn(t('flow.manager.advancePhaseNoStageId', getCliLang(this.projectPath)));
      return;
    }

    // ── 3. Op 级工作（检查点更新、重试计数） ──
    if (opId) {
      const op = this.getOp(opId);
      if (op) {
        const parts = this.parseOpId(opId);
        if (parts) {
          const prevStage = this.data.pipeline.current.stage;
          const prevOp = this.data.pipeline.current.op;

          // 更新 pipeline current（用于 op 级追踪）
          this.data.pipeline.current = { stage: parts.stageId, op: parts.opLocalId };

          // REV-002: 切换到新操作时重置重试计数
          if (prevStage !== parts.stageId || prevOp !== parts.opLocalId) {
            this.data.pipeline.retry = 0;
          }

          // 根据目标 phase 更新对应的 checkpoint
          const checkpointKey = this.getCheckpointFromPhase(targetPhase);
          if (checkpointKey) {
            if (checkpointKey === 'exec') {
              if (targetPhase === 'exec_running') {
                op.checkpoints.exec.self = 'running';
              }
            } else {
              if (targetPhase.endsWith('_passed')) {
                (op.checkpoints as unknown as Record<string, string>)[checkpointKey] = 'passed';
              } else if (targetPhase.endsWith('_failed')) {
                (op.checkpoints as unknown as Record<string, string>)[checkpointKey] = 'failed';
              } else {
                (op.checkpoints as unknown as Record<string, string>)[checkpointKey] = 'pending';
              }
            }
          }
        }
      }
    }

    // ── 4. 委托给 advanceStagePhase（处理 stage phase 更新、pipeline.phase、日志、stage status、统计） ──
    this.advanceStagePhase(resolvedStageId, targetPhase);
  }

  // ── 阶段跳转检测 ──

  /**
   * 获取从指定 phase 可达的所有目标 phase（支持组合条件 key）
   * 遍历 transitions 表，key 与 fromPhase 匹配（组合 key 如 'test_passed|review_passed' 任一条件匹配即可）即收集其目标。
   * 无 '|' 的简单 key 保持单条件原行为（精确相等）。
   * @param fromPhase 当前源 phase
   * @param mode 工作流模式（**必传**；由调用点经 resolveStageWorkflowMode 从 stage 派生——禁止默认 mode）
   * @param tier 审查档位（可选，缺省 'full' = 零裁剪 ⟹ 既有调用逐字零回归）
   * @returns 去重后的可达目标 phase 列表
   */
  private getValidTargets(fromPhase: PipelinePhase, mode: WorkflowMode, tier: ReviewTier = 'full'): string[] {
    const transitions = this.resolveTransitionsForMode(mode, tier);
    const result = new Set<string>();
    for (const [key, targets] of Object.entries(transitions)) {
      if (transitionKeyMatches(key, fromPhase)) {
        for (const target of targets) {
          result.add(target);
        }
      }
    }
    return [...result];
  }

  /**
   * 检查当前 phase 到目标 phase 是否存在直接跳转路径
   * 供 CLI --force 判断使用
   * @param stageName 可选阶段名，提供时使用该阶段 phase 进行查找；否则使用 current.stage 的 phase
   */
  hasTransition(to: string, stageName?: string): boolean {
    if (!this.data || !this.pipelineConfig) {
      return false;
    }
    const phase = this.resolveCurrentPhase(stageName);
    if (!phase) return false;
    const mode = this.resolveStageWorkflowMode(stageName).value;
    return this.getValidTargets(phase, mode).includes(to);
  }

  /**
   * 获取当前阶段的所有可达下一阶段（基于 transitions 表，支持组合条件）
   * 供 flow wizard 交互模式使用
   * @param stageName 可选阶段名，提供时使用该阶段 phase 进行查找；否则使用 current.stage 的 phase
   * @param tier 审查档位（可选，缺省 'full' = 零裁剪）
   */
  getAvailablePhases(stageName?: string, tier: ReviewTier = 'full'): PipelinePhase[] {
    if (!this.data) {
      return [];
    }
    if (!this.pipelineConfig) {
      return [];
    }
    const currentPhase = this.resolveCurrentPhase(stageName);
    if (!currentPhase) return [];
    const mode = this.resolveStageWorkflowMode(stageName).value;
    return this.getValidTargets(currentPhase, mode, tier) as PipelinePhase[];
  }

  /**
   * 在运行时 transitions 上求 stageName 当前 phase → to 的**唯一**可达路径（B5-1）。
   * BFS（深度上限 PHASE_PATH_MAX_DEPTH）；最短深度上存在多条路径 → ambiguous（拒绝，不猜测）。
   * 纯只读：不写盘、不改内存。
   * @param stageName 阶段 ID
   * @param to 目标 phase
   * @param tier 审查档位（可选，缺省 'full' = 零裁剪；显式声明时按裁剪表求路径）
   * @returns 路径与原因（no-path/ambiguous/depth-exceeded 供命令层报错；already-at-target 按 no-op）
   */
  findPhasePath(stageName: string, to: string, tier: ReviewTier = 'full'): PhasePathResult {
    // REV-005：归一化 stageId（短名 → 全名），与 setStageDeps / plan scheme * 同范式
    // 双键回退：兼容以短名建键的存量 / 测试数据（归一化键不存在时回退原始键）
    const normalized = normalizeStageId(stageName) ?? stageName;
    const key = this.data?.stages[normalized] ? normalized : stageName;
    const start = this.data?.stages[key]?.phase;
    if (!start) {
      return { path: [], reason: 'no-path' };
    }
    if (start === to) {
      return { path: [], reason: 'already-at-target' };
    }

    // 模式在 BFS 外解析一次（stage 派生；同一 T 内 mode 恒定——单 stage 只读一张表）
    const mode = this.resolveStageWorkflowMode(key).value;

    // BFS 逐层扩展；visitedDepth 记录各 phase 首次到达的最小深度（剪枝，避免重复/环）
    const visitedDepth = new Map<string, number>();
    visitedDepth.set(start, 0);
    let layer: Array<{ phase: PipelinePhase; path: string[] }> = [{ phase: start, path: [] }];

    while (layer.length > 0) {
      const hits: string[][] = [];
      const nextLayer: Array<{ phase: PipelinePhase; path: string[] }> = [];
      for (const node of layer) {
        // 深度已达上限 → 不再扩展（超限在下方统一判定）
        if (node.path.length >= PHASE_PATH_MAX_DEPTH) {
          continue;
        }
        for (const target of this.getValidTargets(node.phase, mode, tier)) {
          const path = [...node.path, target];
          if (target === to) {
            hits.push(path);
            continue;
          }
          const prevDepth = visitedDepth.get(target);
          if (prevDepth !== undefined && prevDepth <= path.length) {
            continue; // 已在更浅/等深访问过 → 剪枝
          }
          visitedDepth.set(target, path.length);
          nextLayer.push({ phase: target as PipelinePhase, path });
        }
      }
      if (hits.length > 1) {
        // v1.3.3 P0-3 显式 tie-break：fast 新增 review_passed→exec_running 后，
        // review_pending→exec_running 在深度 2 出现两条等价路径（经 review_failed / 经 review_passed）。
        // 保持修复前行为：优先「失败回环」路径（review_failed 首跳）；其余多义仍拒绝。
        if (start === 'review_pending' && to === 'exec_running') {
          const preferred = hits.find((path) => path[0] === 'review_failed');
          if (preferred) {
            return { path: preferred, reason: 'ok' };
          }
        }
        return { path: [], reason: 'ambiguous' }; // 最短深度多条等价路径 → 拒绝
      }
      if (hits.length === 1) {
        return { path: hits[0], reason: 'ok' };
      }
      // 本层已到深度上限但未命中 → 拒绝（depth-exceeded）
      if (layer[0]?.path.length !== undefined && layer[0].path.length + 1 > PHASE_PATH_MAX_DEPTH) {
        return { path: [], reason: 'depth-exceeded' };
      }
      layer = nextLayer;
    }
    return { path: [], reason: 'no-path' };
  }

  /**
   * 获取运行时生效的 phase 列表（供 flow phases 自描述）。
   * 数据源 = this.pipelineConfig（构造时经 loadPipelineConfig 加载 .openfeel/pipeline.yaml）；
   * 缺省/解析失败时回退内置默认配置。返回副本，避免调用方修改内部状态。
   */
  getPipelinePhases(): string[] {
    const phases = this.pipelineConfig?.phases ?? this.getDefaultPipelineConfig().phases;
    return [...phases];
  }

  /**
   * ═══ 审查档位裁剪（stage-92 D-92-2 / D-92-3；**唯一调用点** = resolveTransitionsForMode）═══
   * 纯函数：不改入参（不污染 FAST_TRANSITIONS 常量 / pipelineConfig），恒返回新对象 + 新数组。
   * 算法：
   * ① `tier === 'full'` → 深拷贝原样返回（零裁剪 ⟹ 既有调用逐字零回归）；
   * ② 各 key 的 targets 过滤被裁剪相位（目标侧裁剪 = 跳过该审查关）；
   * ③ **边收缩回退**——若某 key 过滤后 targets 为空且原 targets 非空，则并入「被删目标的 targets」
   *    （再过滤被裁剪项与自身）后去重。该回退保证 fast 基表裁 `plan_review` 后 `plan_pending` 非空集
   *    （`['plan_review']` → 收缩 `plan_review` 的 targets → `plan_pending → ['plan_passed']`）。
   * **裁剪只作用于入边 / 目标侧**：被裁剪相位保留出边（阶段已处于被裁剪关时可向该档位下游推进）；
   * 「**进入**被裁剪关」仍被目标侧过滤裁掉。
   * 边界（登记）：含被裁剪相位的**组合 key**（如 `'scheme_review|x'`）按 ② 过滤 targets（不再整键删除）；
   * 内置 full/fast 表与本仓运行时表均无此类键（唯一组合键 `'review_passed|test_passed'` 不含被裁剪相位）。
   * @param table 模式基表（由 resolveTransitionsForMode 按既有三分支解析所得）
   * @param tier 审查档位
   * @returns 裁剪后的新表
   */
  private pruneTransitionsByTier(table: Record<string, string[]>, tier: ReviewTier): Record<string, string[]> {
    // 全量档：零裁剪（深拷贝返回，防调用方改内存污染基表）
    if (tier === 'full') {
      return Object.fromEntries(Object.entries(table).map(([k, v]) => [k, [...v]]));
    }
    const pruned = TIER_PRUNED_PHASES[tier];
    const isPruned = (p: string): boolean => pruned.includes(p as PipelinePhase);

    const result: Record<string, string[]> = {};
    for (const [key, targets] of Object.entries(table)) {
      const keyConds = parseTransitionKey(key);
      // ② 目标侧过滤被裁剪相位（裁剪只作用于入边 / 目标侧——被裁剪相位作源键时保留，其出边可推进）
      let filtered = targets.filter((t) => !isPruned(t));
      // ③ 边收缩回退：过滤后为空且原 targets 非空 → 并入被删目标的 targets（过滤被裁剪项与自身后去重）
      if (filtered.length === 0 && targets.length > 0) {
        const merged = new Set<string>();
        for (const dropped of targets) {
          if (!isPruned(dropped)) {
            continue;
          }
          for (const cascaded of table[dropped] ?? []) {
            if (!isPruned(cascaded) && !keyConds.includes(cascaded)) {
              merged.add(cascaded);
            }
          }
        }
        filtered = [...merged];
      }
      result[key] = filtered;
    }
    return result;
  }

  /**
   * 按模式解析运行时转移表（唯一取表法则；校验/推进/路径 与 展示 同经本函数 ⇒ 单一信源）。
   * full → 运行时 pipelineConfig.transitions（pipeline.yaml 覆盖线）；fast → fast_transitions ?? 内置快线表。
   * general → 空表（无流水线；模式语义本身，非「缺省回落」）。
   * 审查档位为**第二参延伸**（stage-92 D-92-3）：末尾统一经 pruneTransitionsByTier 裁剪；
   * 缺省 tier='full' = 零裁剪 ⟹ 与原逻辑等价（唯一取表点不变，禁第二份层序 / 取表）。
   * 说明：pipelineConfig 构造期恒已加载（constructor 无条件调用），`?? 内置` 保留既有访问器回退语义。
   */
  private resolveTransitionsForMode(mode: WorkflowMode, tier: ReviewTier = 'full'): Record<string, string[]> {
    let raw: Record<string, string[]>;
    if (mode === 'fast') {
      raw = this.fastTransitions ?? this.getDefaultPipelineConfig('fast').transitions;
    } else if (mode === 'general') {
      // general（无流水线）：空表为**模式语义**的忠实表达（D-90-3；与 pipeline.yaml fast_transitions:{} 的「配置层空值回落」路径 / 语义均不同）
      raw = {};
    } else {
      raw = this.pipelineConfig?.transitions ?? this.getDefaultPipelineConfig().transitions;
    }
    // 档位裁剪统一落此处（唯一取表点的单一裁剪入口；general 空表裁剪后仍空表）
    return this.pruneTransitionsByTier(raw, tier);
  }

  /**
   * 获取运行时生效的 phase 转移表（key 可含 '|' 组合条件）。
   * 缺省/解析失败时回退内置默认配置。返回浅拷贝。
   * **无参 = full**（零回归既有消费点）；fast 供 stage-75 `flow phases` 模式分节消费。
   * @param tier 审查档位（可选，缺省 'full' = 零裁剪）
   */
  getPipelineTransitions(mode: WorkflowMode = 'full', tier: ReviewTier = 'full'): Record<string, string[]> {
    const transitions = this.resolveTransitionsForMode(mode, tier);
    return Object.fromEntries(Object.entries(transitions).map(([k, v]) => [k, [...v]]));
  }

  /**
   * 获取内置默认 phase 转移表（不受项目 pipeline.yaml 影响）。
   * 供 `flow phases` 做「运行时 vs 默认」差异报告（T19）。
   * **无参 = full**（零回归既有消费点）；fast 供 stage-75 `flow phases` 模式分节消费。
   * @returns 默认 transitions 的深拷贝
   */
  getDefaultTransitions(mode: WorkflowMode = 'full'): Record<string, string[]> {
    return Object.fromEntries(
      Object.entries(this.getDefaultPipelineConfig(mode).transitions).map(([k, v]) => [k, [...v]]),
    );
  }

  /**
   * 解析当前阶段 phase：优先使用传入的 stageName，其次 current.stage，最后 fallback
   */
  private resolveCurrentPhase(stageName?: string): PipelinePhase | null {
    if (!this.data) return null;
    const targetStageName = stageName || this.data.pipeline.current.stage;
    if (!targetStageName) return null;
    // REV-005：归一化 stageId（短名 → 全名）；current.stage 本身为全名时归一化为恒等
    // 双键回退：兼容以短名建键的存量 / 测试数据
    const normalized = normalizeStageId(targetStageName) ?? targetStageName;
    const key = this.data.stages[normalized] ? normalized : targetStageName;
    const stage = this.data.stages[key];
    return stage?.phase ?? null;
  }

  /**
   * 获取流水线阶段的标签映射
   * 从 pipelineConfig.phases 动态生成：已知阶段使用预定义标签，未知阶段自动生成回退标签
   * 供 flow wizard 交互模式使用
   * @param lang 语言标识（'zh-CN' | 'en'），默认 'zh-CN'
   */
  getPhaseLabels(lang: string = 'zh-CN'): Record<string, string> {
    // 内置标签映射（含所有标准阶段，双语）
    const zhLabels: Record<string, string> = {
      plan_pending: '计划待定',
      plan_review: '计划审查中',
      plan_passed: '计划已通过',
      scheme_pending: '方案待定',
      scheme_review: '方案审查中',
      scheme_passed: '方案已通过',
      exec_running: '执行中',
      review_pending: '审查待定',
      review_failed: '审查未通过',
      review_passed: '审查已通过',
      test_pending: '测试待定',
      test_failed: '测试未通过',
      test_passed: '测试已通过',
      archiving: '归档中',
      done: '已完成',
    };
    const enLabels: Record<string, string> = {
      plan_pending: 'Plan Pending',
      plan_review: 'Plan Reviewing',
      plan_passed: 'Plan Passed',
      scheme_pending: 'Scheme Pending',
      scheme_review: 'Scheme Reviewing',
      scheme_passed: 'Scheme Passed',
      exec_running: 'Executing',
      review_pending: 'Review Pending',
      review_failed: 'Review Failed',
      review_passed: 'Review Passed',
      test_pending: 'Test Pending',
      test_failed: 'Test Failed',
      test_passed: 'Test Passed',
      archiving: 'Archiving',
      done: 'Completed',
    };
    const builtinLabels = lang === 'en' ? enLabels : zhLabels;

    // 从 pipelineConfig 获取完整阶段列表
    const phases = this.pipelineConfig?.phases ?? [];

    // 动态生成标签：优先使用预定义标签，未知阶段生成回退标签
    const labels: Record<string, string> = {};
    for (const phase of phases) {
      if (builtinLabels[phase]) {
        labels[phase] = builtinLabels[phase];
      } else {
        // 自动生成回退标签：将下划线替换为空格作为可读名称
        labels[phase] = phase.replace(/_/g, ' ');
      }
    }

    return labels;
  }

  /**
   * verbose 模式摘要（返回结构化数据供命令层排版）
   * 包含：配置级联、最近状态变更、下游 Agent 就绪状态
   * @param maxChanges 最近状态变更条数（默认 5）
   */
  verboseSummary(maxChanges: number = 5): VerboseSummary {
    const basic = this.getSummary();

    // ── 配置级联状态 ──
    const cascade = this.buildCascadeConfig();

    // ── 最近 N 条状态变更（从 status.md 的状态记录表提取） ──
    const recentChanges = this.extractRecentChanges(maxChanges);

    // ── 下游 Agent 就绪状态 ──
    const downstreamPhases = this.buildDownstreamPhases();

    return { basic, cascade, recentChanges, downstreamPhases };
  }

  /**
   * 构建配置级联信息（优先级：profileDefaults < configDefaults < statusOverrides）
   * 全局画像仅作最低优先级兜底（P2）：显式声明的 `preferences.auto_advance` 与
   * `preferences.feel_mode`（v1.5.17）；`workflow_mode` **有意不**从画像承载。
   * @param stageId 可选目标阶段（stage 形参唯一入口）；缺省 = pipeline.current.stage
   *   （**当前阶段域**，无参行为逐字不变）。任意阶段域由 resolveStageWorkflowMode(stageId) 显式传入。
   * 静态约束（REV-74-001/002）：无参调用**仅允许**出现在既有两出口 resolveEffectiveConfig()
   *   与 verboseSummary()；新增消费点一律显式传 stage。
   */
  private buildCascadeConfig(stageId?: string): CascadeConfig {
    const profileDefaults: Record<string, string> = {};
    const configDefaults: Record<string, string> = {};
    const statusOverrides: Record<string, string> = {};

    // 最低优先级：全局画像 ~/.config/openfeel/profile.yaml 的 preferences.*（P2 兜底）
    // BUG-003（stage-47）：仅当画像文件真实存在且原始 YAML **显式声明**该键时兜底；否则落 builtin。
    const profilePath = getGlobalProfilePath();
    if (existsSync(profilePath)) {
      try {
        const raw = parseYaml(readFileSync(profilePath, 'utf-8')) as Record<string, unknown> | null;
        const preferences = raw?.preferences as Record<string, unknown> | undefined;
        const explicitAuto = preferences?.auto_advance;
        if (explicitAuto === 'enabled' || explicitAuto === 'disabled') {
          profileDefaults['auto_advance'] = explicitAuto;
        }
        // v1.5.17：全局 feel_mode 偏好 → 被项目 config.yaml 的 defaults.feel_mode 覆盖
        // （与 config.ts:resolveFeelMode 同源语义：只认显式声明，不做 DEFAULT_PROFILE 合并）
        const explicitFeel = preferences?.feel_mode;
        if (explicitFeel === 'enabled' || explicitFeel === 'disabled') {
          profileDefaults['feel_mode'] = explicitFeel;
        }
      } catch {
        // 解析失败 → 不填 → 落 builtin（更贴近「无有效画像」）
      }
    }

    // 中优先级：项目 .openfeel/config.yaml 的 defaults 块
    const configPath = resolve(this.projectPath, '.openfeel', 'config.yaml');
    if (existsSync(configPath)) {
      try {
        const raw = readFileSync(configPath, 'utf-8');
        const config = parseYaml(raw) as Record<string, unknown>;
        if (config && typeof config === 'object' && config.defaults) {
          const defaults = config.defaults as Record<string, unknown>;
          const lang = getCliLang(this.projectPath);
          for (const [key, value] of Object.entries(defaults)) {
            // 逐键用 ConfigDefaultsSchema 校验（T29）：非法值跳过并告警，保持「有效配置」语义可用
            const fieldSchema = ConfigDefaultsSchema.shape[
              key as keyof typeof ConfigDefaultsSchema.shape
            ] as { safeParse: (v: unknown) => { success: boolean; error?: { issues: Array<{ message: string }> } } } | undefined;
            if (!fieldSchema) {
              // 非受管扩展键：保持原行为纳入
              configDefaults[key] = String(value);
              continue;
            }
            const parsed = fieldSchema.safeParse(value);
            if (parsed.success) {
              configDefaults[key] = String(value);
            } else {
              const reason = parsed.error?.issues[0]?.message ?? 'invalid';
              console.warn(t('config.effective.invalidValueSkipped', lang, { key, reason }));
            }
          }
        }
      } catch {
        // 解析失败则用空值
      }
    }

    // 最高优先级：目标 stage 的 status.md（缺省 = pipeline.current.stage；stage 形参路径读该阶段）
    const targetStage = stageId ?? this.data?.pipeline.current.stage;
    if (targetStage) {
      const statusPath = this.findStatusPath(targetStage);
      if (statusPath) {
        try {
          const content = readFileSync(statusPath, 'utf-8');
          // 匹配执行模式、自动推进、工作流模式
          const execMatch = content.match(/\*\*执行模式\*\*[：:]\s*(manual|auto)/);
          const autoMatch = content.match(/\*\*自动推进\*\*[：:]\s*(disabled|enabled)/);
          // 值域自 WORKFLOW_MODES 派生（单源；stage-90——漏改本行即第 1 层丢弃、静默回落 config）
          const modeMatch = content.match(new RegExp(`\\*\\*工作流模式\\*\\*[：:]\\s*(${WORKFLOW_MODES.join('|')})`));
          if (execMatch) {
            statusOverrides['execution_mode'] = execMatch[1];
          }
          if (autoMatch) {
            statusOverrides['auto_advance'] = autoMatch[1];
          }
          if (modeMatch) {
            statusOverrides['workflow_mode'] = modeMatch[1];
          }
        } catch {
          // 读取失败则跳过
        }
      }
    }

    // 级联合并（后写覆盖前写）：全局画像兜底 < 项目 config < status.md 覆盖
    const effective: Record<string, string> = { ...profileDefaults, ...configDefaults, ...statusOverrides };

    return { profileDefaults, configDefaults, statusOverrides, effective };
  }

  /**
   * 解析四个受管配置键的「有效值 + 生效来源」（`openfeel config effective`，P9）。
   * 复用 buildCascadeConfig（单一权威，避免第二套解析），优先级：
   * status.md > config.yaml > profile.yaml > builtin。
   * `workflow_mode` 例外（B1 / REQ-075）：单点委托 resolveStageWorkflowMode，
   * 因此其有效层序为 requirement > status.md > config.yaml > profile.yaml > builtin（source 可为 `requirement`）。
   * @returns key → { value, source }
   */
  resolveEffectiveConfig(): Record<string, { value: string; source: ConfigSource }> {
    const cascade = this.buildCascadeConfig();
    const result: Record<string, { value: string; source: ConfigSource }> = {};
    for (const key of EFFECTIVE_CONFIG_KEYS) {
      if (key === 'workflow_mode') {
        // Q4 定稿（D-90-6）：委托单点层级函数（无参 = 当前阶段域，与 config effective 语义域一致）；禁第二份层序判定
        result[key] = this.resolveStageWorkflowMode();
        continue;
      }
      if (cascade.statusOverrides[key] !== undefined) {
        result[key] = { value: cascade.statusOverrides[key], source: 'status.md' };
      } else if (cascade.configDefaults[key] !== undefined) {
        result[key] = { value: cascade.configDefaults[key], source: 'config.yaml' };
      } else if (cascade.profileDefaults[key] !== undefined) {
        result[key] = { value: cascade.profileDefaults[key], source: 'profile.yaml' };
      } else {
        // 三层皆无 → 框架内置默认
        result[key] = { value: String(DEFAULT_CONFIG[key]), source: 'builtin' };
      }
    }
    return result;
  }

  /**
   * 解析指定阶段的工作流模式（裁定 E：「stage → mode」表选择解析入口；stage-75 `flow mode` 契约）。
   * 带 stage 形参独立解析（REV-74-001）。**层序（B1 / REQ-075 优先级反转）**：
   *   需求级（关联需求携带的 workflow_mode）> 该阶段 status.md（findStatusPath(stageId)）
   *   > config.yaml defaults > profile.yaml（**workflow_mode 有意不承载**，画像层仅承载 auto_advance /
   *   feel_mode〔v1.5.17〕）> builtin（DEFAULT_CONFIG.workflow_mode = fast）。
   * 需求级为第 1 层的原因：需求是「模式」的所有权载体（`req.workflow_mode` 显式声明），
   *   status.md 是阶段侧派生/下发值——`req link / req set` 本就会把需求模式下发进 status.md；
   *   反转前 status.md 恒压需求，导致「标了 fast 的需求所在阶段永远走 full 表」。
   *   无关联需求（或关联需求无 mode）时 status.md 仍照旧生效（存量阶段行为逐字不变）。
   * 语义边界：`config effective` / `flow status --verbose` = **当前阶段域**（无参）；
   *   本方法显式 stageId = **任意阶段域**（flow mode --stage / 表选择）。
   * @param stageId 目标阶段 ID（缺省 = pipeline.current.stage；无该阶段 status.md → 自然回落下一层）
   * @returns { value, source }，source ∈ status.md | requirement | config.yaml | profile.yaml | builtin
   */
  resolveStageWorkflowMode(stageId?: string): { value: WorkflowMode; source: ConfigSource } {
    const cascade = this.buildCascadeConfig(stageId);
    const key = 'workflow_mode';
    // ── 第 1 层：需求级（stage-90 T2.2；B1 / REQ-075 由第 2 层上移为第 1 层）阶段关联需求携带的模式属性 ──
    // 读侧宽容：缺失 / 悬空 / 非法 → 自然回落下一层（零报错）；阶段定位与 status.md 层同域（归一 + 键回退）
    // v1.5.8 / REQ-028：一个阶段可挂多个需求 —— 按 `stageRequirementIds` 声明序取**首个**携带合法模式的需求
    const reqTarget = stageId ?? this.data?.pipeline.current.stage;
    const reqStageRec = reqTarget ? this.data?.stages?.[normalizeStageId(reqTarget) ?? reqTarget] : undefined;
    for (const reqId of stageRequirementIds(reqStageRec)) {
      const reqRec = (Array.isArray(this.data?.requirements) ? this.data!.requirements : []).find((r) => r?.id === reqId);
      const reqMode = reqRec?.workflow_mode;
      if (reqMode !== undefined && (WORKFLOW_MODES as readonly string[]).includes(reqMode)) {
        return { value: reqMode, source: 'requirement' };
      }
    }
    // ── 第 2 层：阶段 status.md 显式覆盖（需求无 mode 时仍生效——B1 不改其内部语义）──
    if (cascade.statusOverrides[key] !== undefined) {
      return { value: cascade.statusOverrides[key] as WorkflowMode, source: 'status.md' };
    }
    if (cascade.configDefaults[key] !== undefined) {
      return { value: cascade.configDefaults[key] as WorkflowMode, source: 'config.yaml' };
    }
    if (cascade.profileDefaults[key] !== undefined) {
      // profile 层有意不承载 workflow_mode（画像 = 个人偏好层，REV-74-005）；此分支为对称性保留，实际不产出
      return { value: cascade.profileDefaults[key] as WorkflowMode, source: 'profile.yaml' };
    }
    return { value: DEFAULT_CONFIG.workflow_mode as WorkflowMode, source: 'builtin' };
  }

  /**
   * B1 / REQ-075：`req add` 的**新需求模式播种值**（引擎层单点，命令层只取结果）。
   * 语义：显式 `--workflow-mode` > `resolveStageWorkflowMode(目标阶段)`（单点委托，禁第二套层序）。
   * 为什么放在引擎层而不在 `src/commands/req.ts` 内联：REQ-090 / T-C5′ 把
   * `resolveStageWorkflowMode` 列为命令层禁止串（「模式解析单点在引擎与 FlowManager」），
   * 内联会打破该静态边界；因此命令层只调本方法、不持层序。
   * 降级（风险表 §2.4）：目标阶段未注册 / 解析抛错 → `undefined`（调用方据此不写字段），
   * 绝不让 `req add` 失败。
   * @param input.explicit 命令层显式声明（`--workflow-mode`），优先于任何解析
   * @param input.stageId 命令层 `--stage` 原值（短名/全名均可）；缺省 = 当前阶段域
   * @returns 应落盘的 `workflow_mode`；`undefined` = 不写该字段
   */
  seedNewRequirementWorkflowMode(
    input: { explicit?: WorkflowMode; stageId?: string } = {},
  ): WorkflowMode | undefined {
    if (input.explicit !== undefined) {
      return input.explicit;
    }
    try {
      if (input.stageId === undefined) {
        // 无目标阶段 → 当前阶段域（与 `config effective` / `flow status` 同域）
        return this.resolveStageWorkflowMode().value;
      }
      const normalized = normalizeStageId(input.stageId);
      const stageKey = normalized !== null && this.data?.stages?.[normalized] !== undefined
        ? normalized
        : input.stageId;
      // 未注册阶段：解析器会落到 config/builtin（与该阶段域无关），属误导性播种 → 不写
      if (this.data?.stages?.[stageKey] === undefined) {
        return undefined;
      }
      return this.resolveStageWorkflowMode(stageKey).value;
    } catch {
      return undefined;
    }
  }

  /** 查找 status.md 的路径（三级回退：plan/{series}/ 精确 → plan 递归 → stages 兜底） */
  private findStatusPath(stageId: string): string | null {
    return findStageStatusPath(this.projectPath, stageId);
  }

  /** 从 status.md 的状态记录表提取最近 N 条变更 */
  private extractRecentChanges(maxChanges: number): RecentChange[] {
    const results: RecentChange[] = [];
    if (!this.data || !this.data.pipeline.current.stage) {
      return results;
    }

    const statusPath = this.findStatusPath(this.data.pipeline.current.stage);
    if (!statusPath) {
      return results;
    }

    try {
      const content = readFileSync(statusPath, 'utf-8');
      // 找到 ## 状态记录 之后的表格
      const recordIdx = content.indexOf('## 状态记录');
      if (recordIdx === -1) {
        return results;
      }

      const afterRecord = content.substring(recordIdx);
      // 按行分割查找表格行（跳过表头和分隔线）
      const lines = afterRecord.split(/\r?\n/);
      let inTable = false;
      for (const line of lines) {
        const trimmed = line.trim();
        // 跳过表头
        if (trimmed.startsWith('| 时间') || trimmed.startsWith('|------')) {
          inTable = true;
          continue;
        }
        if (!inTable) {
          continue;
        }
        // 空行或非表格行结束
        if (!trimmed.startsWith('|')) {
          break;
        }
        // 解析表格行: | 时间 | Agent | 状态变化 | 说明 |
        const cells = trimmed.split('|').map((c) => c.trim()).filter(Boolean);
        if (cells.length >= 4) {
          results.push({
            time: cells[0],
            agent: cells[1],
            change: cells[2],
            description: cells[3],
          });
        }
      }
    } catch {
      // 读取失败
    }

    // 返回最近 N 条（倒序取最后）
    return results.slice(-maxChanges);
  }

  /** 构建下游阶段列表（当前阶段的可达下一阶段 + Agent 映射；模式经 getAvailablePhases() 无参 → current.stage 派生） */
  private buildDownstreamPhases(): DownstreamPhase[] {
    const available = this.getAvailablePhases();
    const labels = this.getPhaseLabels();
    const result: DownstreamPhase[] = [];

    for (const phase of available) {
      result.push({
        phase,
        label: labels[phase] ?? phase.replace(/_/g, ' '),
        responsibleAgent: this.mapPhaseToAgent(phase),
      });
    }
    return result;
  }

  /**
   * 公开单点：将 PipelinePhase 映射为负责 Agent 标识。
   * 命令层 / 适配器一律经本方法消费，禁止复制映射；内部委托 mapPhaseToAgent。
   * 与 flow status --verbose 的 downstreamPhases.responsibleAgent 同源。
   */
  getResponsibleAgent(phase: PipelinePhase): string {
    return this.mapPhaseToAgent(phase);
  }

  /** 将 PipelinePhase 映射为负责 Agent 标识（返回新名，供新写入使用） */
  private mapPhaseToAgent(phase: PipelinePhase): string {
    const prefix = phase.split('_')[0];
    switch (prefix) {
      case 'plan':
        return 'openfeel-planner';
      case 'scheme':
        return 'openfeel-schemer';
      case 'exec':
        return 'openfeel-executor';
      case 'review':
        return 'openfeel-reviewer';
      case 'test':
        return 'openfeel-feel-tester';
      case 'archiving':
        return 'openfeel-archiver';
      case 'done':
        return 'none';
      default:
        return 'unknown';
    }
  }

  /** 从 PipelinePhase 提取对应的 checkpoint 字段名（从 pipeline.yaml 映射查找） */
  private getCheckpointFromPhase(phase: PipelinePhase): keyof Checkpoints | null {
    const prefix = phase.split('_')[0];
    return (this.pipelineConfig?.checkpoint_mapping[prefix] as keyof Checkpoints) ?? null;
  }

  /**
   * 记录一次操作执行结果
   * @returns 包含是否应重试、是否应重新规划的信息
   */
  recordAttempt(
    opId: string,
    result: 'pass' | 'fail',
    reason?: string,
  ): { shouldRetry: boolean; shouldReplan: boolean } {
    if (!this.data) {
      return { shouldRetry: false, shouldReplan: false };
    }

    const op = this.getOp(opId);
    if (!op) {
      return { shouldRetry: false, shouldReplan: false };
    }

    // B4-5（A1 第 5 条）/ REV-52-002：draft op 拒绝记录执行结果（双层守卫之**核心层兜底**）。
    // 命令层已先行守卫；此处保证 API 调用方亦被拦截。返回既有结构，不抛错（不改返回契约）。
    if (op.state === 'draft') {
      this.appendLog({
        time: '',
        agent: 'openfeel-executor',
        action: 'attempt_refused_draft',
        detail: { opId },
      });
      return { shouldRetry: false, shouldReplan: false };
    }

    op.attempts += 1;
    // v1.5.16 / REQ-024：`checkpoints.exec.attempts` 的唯一写点 = recordAttempt（此前只初始化 0，
    // 与顶层 attempts 长期不一致）。`exec.self` 语义仍由 advancePhase 维护，这里只同步计数；
    // 脏数据（缺 exec / exec 非对象）时跳过（不新建结构、不抛 TypeError）。
    const execCheckpoint = op.checkpoints?.exec;
    if (execCheckpoint !== null && typeof execCheckpoint === 'object') {
      execCheckpoint.attempts = op.attempts;
    }

    // current.op 生命周期单一 owner：state 变更后同步（T1，禁双实现）
    const stageIdOfOp = this.parseOpId(opId)?.stageId;

    if (result === 'pass') {
      op.state = 'done';
      // T3：op 级埋点（唯一写入点 = recordAttempt；pass 同时进入 done 终态）
      op.attempted_at = new Date().toISOString();
      op.completed_at = op.attempted_at;
      // 边界：recordAttempt 写 state / attempted_at / completed_at + 同步 checkpoints.exec.attempts；
      // 其余 checkpoint 字段（含 exec.self）归 advancePhase / advanceStagePhase 维护。
      if (stageIdOfOp) { this.syncCurrentOp(stageIdOfOp); }
      this.data.pipeline.retry = 0;
      this.appendLog({
        time: '',
        agent: 'openfeel-executor',
        action: 'attempt_pass',
        detail: { opId, attempts: op.attempts },
      });
      // 公共日志：记录执行通过（审计链）
      this.publicLogger.logPhaseChange({
        action: 'attempt_pass',
        opId,
        extra: { attempts: op.attempts },
      });
      return { shouldRetry: false, shouldReplan: false };
    }

    // result === 'fail'
    // v1.5.23 / REQ-044（六期反馈 #11）：把失败原因一并落审计——否则「同一失败」无从判断。
    const failureDetail: Record<string, unknown> = {
      opId, attempts: op.attempts, maxAttempts: op.max_attempts,
      ...(typeof reason === 'string' && reason.trim() !== '' ? { reason: reason.trim() } : {}),
    };
    if (op.attempts < op.max_attempts) {
      op.state = 'pending'; // 回到 pending 等待重试
      // T3：仅记 attempted_at（未进入终态 → completed_at 缺省）
      op.attempted_at = new Date().toISOString();
      if (stageIdOfOp) { this.syncCurrentOp(stageIdOfOp); }
      this.data.pipeline.retry += 1;
      this.appendLog({
        time: '',
        agent: 'openfeel-executor',
        action: 'attempt_fail_retry',
        detail: failureDetail,
      });
      // 公共日志：记录执行失败-重试（审计链）
      this.publicLogger.logPhaseChange({
        action: 'attempt_fail_retry',
        opId,
        extra: { attempts: op.attempts, maxAttempts: op.max_attempts },
      });
      return { shouldRetry: true, shouldReplan: false };
    }

    // 重试耗尽
    op.state = 'failed';
    // T3：重试耗尽 = 进入 failed 终态 → 双写
    op.attempted_at = new Date().toISOString();
    op.completed_at = op.attempted_at;
    this.data.pipeline.retry += 1;
    this.appendLog({
      time: '',
      agent: 'openfeel-executor',
      action: 'attempt_fail_exhausted',
      detail: failureDetail,
    });
    // 公共日志：记录执行失败-耗尽（审计链）
    this.publicLogger.logPhaseChange({
      action: 'attempt_fail_exhausted',
      opId,
      extra: { attempts: op.attempts, maxAttempts: op.max_attempts },
    });
    return { shouldRetry: false, shouldReplan: true };
  }

  /** 添加或更新审查条目 */
  addReview(item: ReviewItem): void {
    if (!this.data) {
      return;
    }
    const idx = this.data.reviews.findIndex((r) => r.id === item.id);
    if (idx !== -1) {
      this.data.reviews[idx] = item;
    } else {
      this.data.reviews.push(item);
    }
    // 公共日志：记录审查事件（审计链）
    this.publicLogger.logReviewEvent({
      action: 'review_added',
      opId: item.op,
      extra: { reviewId: item.id, status: item.status, priority: item.priority, title: item.title },
    });
  }

  /** 将指定审查条目标记为 resolved */
  resolveReview(reviewId: string): boolean {
    if (!this.data) {
      return false;
    }
    const review = this.data.reviews.find((r) => r.id === reviewId);
    if (!review) {
      return false;
    }
    review.status = 'resolved';
    return true;
  }

  /**
   * 更新审查条目的可编辑字段（N2-2）：仅覆盖 patch 中提供的键。
   * 留审计日志 `review_update`，并 save()。
   * @param revId 审查条目 ID
   * @param patch 待覆盖字段（priority/title/blocking）
   * @returns 是否命中条目
   */
  updateReview(
    revId: string,
    patch: { priority?: 'high' | 'medium' | 'low'; title?: string; blocking?: boolean },
  ): boolean {
    if (!this.data) {
      return false;
    }
    const review = this.data.reviews.find((r) => r.id === revId);
    if (!review) {
      return false;
    }
    if (patch.priority !== undefined) {
      review.priority = patch.priority;
    }
    if (patch.title !== undefined) {
      review.title = patch.title;
    }
    if (patch.blocking !== undefined) {
      review.blocking = patch.blocking;
    }
    this.appendLog({
      time: '',
      agent: 'openfeel-reviewer',
      action: 'review_update',
      detail: { revId, patch: patch as Record<string, unknown> },
    });
    this.save();
    return true;
  }

  /**
   * 删除审查条目（N2-2）：留审计日志 `review_remove`，并 save()。
   * @param revId 审查条目 ID
   * @returns 是否命中并删除
   */
  removeReview(revId: string): boolean {
    if (!this.data) {
      return false;
    }
    const idx = this.data.reviews.findIndex((r) => r.id === revId);
    if (idx === -1) {
      return false;
    }
    const removed = this.data.reviews[idx];
    this.data.reviews.splice(idx, 1);
    this.appendLog({
      time: '',
      agent: 'openfeel-reviewer',
      action: 'review_remove',
      detail: { revId, title: removed.title },
    });
    this.save();
    return true;
  }

  /**
   * 覆盖写入某阶段的 deps 列表（N2-1）。
   * 悬空依赖的强制校验在命令层（核心层不静默，仅写入 + 审计日志 + save）。
   * @param stageName 阶段 ID（简写或全称，经 normalizeStageId 归一）
   * @param deps 依赖阶段 ID 列表
   * @throws Error 阶段不存在时抛出（调用方决定退出码）
   */
  setStageDeps(stageName: string, deps: string[]): void {
    if (!this.data) {
      throw new Error('flow.json 未加载');
    }
    const normalized = normalizeStageId(stageName) ?? stageName;
    const stage = this.data.stages[normalized] ?? this.data.stages[stageName];
    if (!stage) {
      throw new Error(`阶段 '${stageName}' 不存在`);
    }
    const next = [...deps];
    stage.deps = next;
    this.appendLog({
      time: '',
      agent: 'cli',
      action: 'stage_deps_set',
      detail: { stage: normalized, deps: next },
    });
    this.save();
  }

  /**
   * 添加自动修复审查条目
   * 当 openfeel-reviewer 认为问题可直接修复时调用，REV 条目状态直接设为 resolved，
   * pipeline.phase 跳过 review_failed→scheme_pending，直接推进到 exec_running。
   * @param item 审查条目（canAutoFix 自动设为 true）
   * @param opId 关联的操作 ID
   */
  addAutoFixReview(item: ReviewItem, opId: string): void {
    if (!this.data) {
      return;
    }

    // 校验 opId 格式：必须包含 '.'，且 stage 必须存在于 stages 中
    if (!opId.includes('.')) {
      console.error(`错误：opId 格式不正确 "${opId}"，应为 stage-xx.op-xxx`);
      return;
    }
    const rawStageId = opId.substring(0, opId.lastIndexOf('.'));
    // REV-009：短名前缀归一化 + 双键回退（与 parseOpId / setStageDeps 同范式）
    const stageId = normalizeStageId(rawStageId) ?? rawStageId;
    const stage = this.data.stages[stageId] ?? this.data.stages[rawStageId];
    if (!stage) {
      // 诊断文案显示用户输入的原始 stage 名（便于定位）
      console.error(`错误：opId "${opId}" 中的 stage "${rawStageId}" 不存在`);
      return;
    }

    // 前置条件：仅允许从 review_failed 状态调用，检查对应 stage 的 phase
    if (stage.phase !== 'review_failed') {
      console.warn(t('flow.manager.autoFixPhaseGuardTmpl', getCliLang(this.projectPath), { stage: stageId, phase: String(stage.phase) }));
      return;
    }

    // 标记为自动修复
    item.canAutoFix = true;

    // 添加审查条目（状态直接为 resolved，跳过 pending→fixing 流程）
    item.status = 'resolved';
    this.addReview(item);

    // 推进流水线：跳过 review_failed→scheme_pending，直通 exec_running
    this.advancePhase(opId, 'exec_running' as PipelinePhase);

    // 写入日志
    this.appendLog({
      time: '',
      agent: 'flow-manager',
      action: 'auto_fix_review',
      detail: { opId, reviewId: item.id, detail: item.autoFixDetail ?? '' },
    });

    // 公共日志：记录自动修复审查事件（审计链）
    // 注: advancePhase 和 addReview 调用已各自记录其事件，此处记录 auto_fix 专项事件
    this.publicLogger.logReviewEvent({
      action: 'auto_fix_review',
      opId,
      extra: { reviewId: item.id, autoFixDetail: item.autoFixDetail ?? '' },
    });
  }

  /** 追加操作日志（若 time 为空则自动生成）；v1.5.0 起只保留最近 {@link MAX_LOG_ENTRIES} 条 */
  appendLog(entry: LogEntry): void {
    if (!this.data) {
      return;
    }
    const logEntry: LogEntry = {
      ...entry,
      time: entry.time || new Date().toISOString(),
    };
    this.data.log.push(logEntry);
    if (this.data.log.length > MAX_LOG_ENTRIES) {
      this.data.log.splice(0, this.data.log.length - MAX_LOG_ENTRIES);
    }
  }

  /**
   * 阶段日志摘要（v1.5.4）：从最近 200 条日志派生，不新增持久化字段。
   * 用于 `flow log` 摘要与恢复包，避免跨会话扫描全部日志。
   * @param {string} stageId
   */
  getStageLogSummary(stageId: string): {
    entries: number;
    bytes: number;
    lastTransition: { from: string; to: string; time: string } | null;
    lastError: { phase: string; time: string } | null;
    resumeCount: number;
  } {
    const log = this.data?.log ?? [];
    let entries = 0;
    let lastTransition: { from: string; to: string; time: string } | null = null;
    let lastError: { phase: string; time: string } | null = null;
    let resumeCount = 0;
    for (const entry of log) {
      const detail = entry.detail ?? {};
      const matches = detail.stageName === stageId || detail.stage === stageId;
      if (!matches) continue;
      entries += 1;
      if (entry.action === 'advance_stage_phase') {
        const from = typeof detail.from === 'string' ? detail.from : '';
        const to = typeof detail.to === 'string' ? detail.to : '';
        if (to !== '') {
          lastTransition = { from, to, time: entry.time };
          if (to === 'review_failed' || to === 'test_failed') {
            lastError = { phase: to, time: entry.time };
          }
        }
        if (detail.resumed === true) resumeCount += 1;
      }
    }
    return {
      entries,
      bytes: Buffer.byteLength(JSON.stringify(log), 'utf8'),
      lastTransition,
      lastError,
      resumeCount,
    };
  }

  /** 日志体积（v1.5.4 指标；只读） */
  getLogStats(): { entries: number; bytes: number } {
    const log = this.data?.log ?? [];
    return { entries: log.length, bytes: Buffer.byteLength(JSON.stringify(log), 'utf8') };
  }

  // ═══ 校验 ═══

  /**
   * 校验 phase 流转是否合法（从 pipeline.yaml 配置驱动）
   * 使用 opId 对应的 stage.phase 作为当前阶段进行流转校验
   */
  canAdvance(opId: string, to: PipelinePhase): boolean {
    if (!this.data) {
      return false;
    }

    // 检查 opId 指向的 op 是否存在
    const op = this.getOp(opId);
    if (!op) {
      return false;
    }

    // 若 pipelineConfig 未加载，无法校验
    if (!this.pipelineConfig) {
      return false;
    }

    // 从 opId 解析出 stage，使用 stage.phase 而非全局 pipeline.phase
    const parts = this.parseOpId(opId);
    if (!parts || !this.data.stages[parts.stageId]) {
      return false;
    }
    const currentPhase = this.data.stages[parts.stageId].phase;
    // stage 派生 mode：opId 解析出的 stage（src 内无生产调用方，仅测试；仍为 mode 透传必改点）
    const mode = this.resolveStageWorkflowMode(parts.stageId).value;

    // 检查从当前 phase 到目标 phase 的流转是否合法（支持组合条件 key）
    const validTargets = this.getValidTargets(currentPhase, mode);
    if (!validTargets.includes(to)) {
      return false;
    }

    return true;
  }

  /**
   * 校验 flow.json 格式合法性
   * 检查必填字段是否存在，对非法 phase 值进行模糊匹配自动修正。
   * 可自动修正的问题记录在 warnings 中而不影响 valid 判定。
   */
  validate(): ValidationResult {
    const errors: string[] = [];
    const warnings: string[] = [];

    if (!this.data) {
      errors.push('flow.json 未加载或不存在');
      return { valid: false, errors, warnings };
    }

    // 检查 meta 必填字段
    if (!this.data.meta?.version) {
      errors.push('meta.version 缺失');
    }
    if (!this.data.meta?.project) {
      errors.push('meta.project 缺失');
    }

    // 检查 pipeline 必填字段
    if (!this.data.pipeline?.phase) {
      errors.push('pipeline.phase 缺失');
    }

    // pipeline.phase 校验：使用 MetaPhaseSchema（全局宏观状态：active/paused/done）
    if (this.data.pipeline?.phase) {
      const phaseResult = MetaPhaseSchema.safeParse(this.data.pipeline.phase);
      if (!phaseResult.success) {
        // 尝试简单修正：若非 MetaPhase 值，默认为 'active'
        const corrected = this.fuzzyCorrectMetaPhase(this.data.pipeline.phase as string);
        if (corrected) {
          warnings.push(
            `pipeline.phase '${this.data.pipeline.phase}' 自动修正为 '${corrected}'`,
          );
          this.data.pipeline.phase = corrected;
        } else {
          errors.push(
            `pipeline.phase 值 "${this.data.pipeline.phase}" 不是合法的 MetaPhase 枚举值（active/paused/done），且无法自动修正`,
          );
        }
      }
    }

    if (!this.data.pipeline?.current) {
      errors.push('pipeline.current 缺失');
    }

    // 检查 stages 是否为对象
    if (typeof this.data.stages !== 'object' || this.data.stages === null) {
      errors.push('stages 不是有效对象');
    } else {
      // 遍历每个 stage，校验其 phase 字段为合法 PipelinePhase
      for (const [stageId, stage] of Object.entries(this.data.stages)) {
        // T2：normalize 已补 ops 则不报；仅对无法识别的结构（非普通对象）报错
        if (typeof stage.ops !== 'object' || stage.ops === null || Array.isArray(stage.ops)) {
          errors.push(`stages.${stageId}.ops 缺失或不是有效对象`);
        }
        if (!stage.phase) {
          warnings.push(`stages.${stageId}.phase 缺失，设为默认 'plan_pending'`);
          stage.phase = 'plan_pending' as PipelinePhase;
        } else {
          const stagePhaseResult = PipelinePhaseSchema.safeParse(stage.phase);
          if (!stagePhaseResult.success) {
            const corrected = this.fuzzyCorrectPhase(stage.phase as string);
            if (corrected) {
              warnings.push(
                `stages.${stageId}.phase '${stage.phase}' 自动修正为 '${corrected}'`,
              );
              stage.phase = corrected;
            } else {
              errors.push(
                `stages.${stageId}.phase 值 "${stage.phase}" 不是合法的 PipelinePhase 枚举值，且无法自动修正`,
              );
            }
          }
        }

        // 检查 phase 与 status 不一致（非阻塞警告）
        if (stage.phase && stage.status) {
          if (stage.status === 'done' && stage.phase !== 'done') {
            warnings.push(
              `${stageId}: status=done 但 phase=${stage.phase}，不一致（非阻塞）`,
            );
          } else if (stage.phase === 'done' && stage.status !== 'done') {
            warnings.push(
              `${stageId}: phase=done 但 status=${stage.status}，不一致（非阻塞）`,
            );
          }
        }
      }
    }

    // 检查 reviews 是否为数组
    if (!Array.isArray(this.data.reviews)) {
      errors.push('reviews 不是有效数组');
    }

    // 检查 log 是否为数组
    if (!Array.isArray(this.data.log)) {
      errors.push('log 不是有效数组');
    }

    return { valid: errors.length === 0, errors, warnings };
  }

  /**
   * 模糊匹配非法 phase 值到最近合法值
   * 优先级: 精确匹配 → phase_corrections 映射 → 前缀匹配 → 包含匹配
   */
  private fuzzyCorrectPhase(input: string): PipelinePhase | null {
    // 先尝试 phase_corrections 精确映射（来自 pipeline.yaml 配置）
    const phaseCorrections = this.pipelineConfig?.phase_corrections ?? {};
    if (phaseCorrections[input]) {
      return phaseCorrections[input] as PipelinePhase;
    }

    // 标准化: 去除首尾空格，转小写，统一分隔符，去除首尾下划线
    const normalized = input.trim().toLowerCase().replace(/[\s_-]+/g, '_').replace(/^_|_$/g, '');

    // 直接匹配合法值
    if ((PIPELINE_PHASES as readonly string[]).includes(normalized)) {
      return normalized as PipelinePhase;
    }

    // 前缀匹配: 如 'plan' → 'plan_pending', 'review' → 'review_pending'
    const prefixMatches = (PIPELINE_PHASES as readonly string[]).filter(
      (p) => p.startsWith(normalized + '_'),
    );
    if (prefixMatches.length === 1) {
      return prefixMatches[0] as PipelinePhase;
    }

    // 插入下划线后再试前缀匹配: 如 'planpending' → 'plan_pending'
    for (const phase of PIPELINE_PHASES) {
      const stripped = phase.replace(/_/g, '');
      if (stripped === normalized) {
        return phase;
      }
    }

    // 包含匹配（唯一命中时采用）
    const containsMatches = (PIPELINE_PHASES as readonly string[]).filter(
      (p) => p.includes(normalized),
    );
    if (containsMatches.length === 1) {
      return containsMatches[0] as PipelinePhase;
    }

    // 后缀匹配（唯一命中时采用；多重命中返回 null，与 prefix/contains 分支语义对齐，T4）
    const suffixMatches = (PIPELINE_PHASES as readonly string[]).filter(
      (p) => p.endsWith('_' + normalized) || p.endsWith(normalized),
    );
    if (suffixMatches.length === 1) {
      return suffixMatches[0] as PipelinePhase;
    }

    // 常见拼写修正（硬编码扩展）
    const extraCorrections: Record<string, PipelinePhase> = {
      'planned': 'plan_pending',
      'planning': 'plan_pending',
      'plan_done': 'plan_passed',
      'plans_passed': 'plan_passed',
      'scheme_planned': 'scheme_pending',
      'scheme_done': 'scheme_passed',
      'exec': 'exec_running',
      'exec_pending': 'scheme_passed',
      'running': 'exec_running',
      'review': 'review_pending',
      'review_done': 'review_passed',
      'reviews_passed': 'review_passed',
      'testing': 'test_pending',
      'test': 'test_pending',
      'test_done': 'test_passed',
      'archive': 'archiving',
      'archived': 'done',
      'finished': 'done',
      'completed': 'done',
      'complete': 'done',
      'end': 'done',
    };
    if (extraCorrections[normalized]) {
      return extraCorrections[normalized];
    }

    return null;
  }

  /**
   * 模糊修正非法 MetaPhase 值
   * 将所有非 MetaPhase 的 pipeline.phase 默认为 'active'
   */
  private fuzzyCorrectMetaPhase(input: string): MetaPhase | null {
    const normalized = input.trim().toLowerCase();
    if ((META_PHASES as readonly string[]).includes(normalized)) {
      return normalized as MetaPhase;
    }
    // 任何 PipelinePhase 值或未知值皆默认映射为 'active'
    return 'active' as MetaPhase;
  }

  // ═══ 修复 ═══

  /**
   * 自动检测并修复 flow.json 中的常见问题
   * @param dryRun true 时仅检测不修复
   * @returns 修复结果（修改列表 + 是否从 .bak 恢复）
   */
  repair(dryRun: boolean = false, options: { pruneOrphans?: boolean } = {}): RepairResult {
    const changes: string[] = [];
    let recovered = false;

    // 尝试加载 flow.json
    if (!existsSync(this.filePath)) {
      if (dryRun) {
        changes.push('检测到 flow.json 不存在（dry-run 模式下不自动创建）');
        return { fixed: false, changes, recovered: false };
      }
      FlowManager.initFlow(this.projectPath);
      changes.push('flow.json 不存在，已创建默认 flow.json');
      return { fixed: true, changes, recovered: false };
    }

    // 尝试解析 JSON，失败时从 .bak 恢复
    let raw: string;
    try {
      raw = readFileSync(this.filePath, 'utf-8');
    } catch {
      changes.push('无法读取 flow.json');
      return { fixed: false, changes, recovered: false };
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // JSON 解析失败，尝试从 .bak 恢复
      const bakPath = this.filePath + '.bak';
      if (existsSync(bakPath)) {
        try {
          const bakContent = readFileSync(bakPath, 'utf-8');
          parsed = JSON.parse(bakContent);
          recovered = true;
          changes.push('flow.json 解析失败，已从 .bak 恢复');
        } catch {
          // .bak 也损坏，无法恢复
          if (dryRun) {
            changes.push('flow.json 和 .bak 均已损坏（dry-run 模式下不自动重建）');
            return { fixed: false, changes, recovered: false };
          }
          // 删除损坏文件后重建（initFlow 仅在文件不存在时创建）
          try {
            unlinkSync(this.filePath);
          } catch {
            // 删除失败忽略
          }
          FlowManager.initFlow(this.projectPath);
          changes.push('flow.json 和 .bak 均已损坏，已重建默认 flow.json');
          return { fixed: true, changes, recovered: false };
        }
      } else {
        // 无 .bak，重建
        if (dryRun) {
          changes.push('flow.json 解析失败且无 .bak（dry-run 模式下不自动重建）');
          return { fixed: false, changes, recovered: false };
        }
        // 删除损坏文件后重建（initFlow 仅在文件不存在时创建）
        try {
          unlinkSync(this.filePath);
        } catch {
          // 删除失败忽略
        }
        FlowManager.initFlow(this.projectPath);
        changes.push('flow.json 解析失败且无 .bak，已重建默认 flow.json');
        return { fixed: true, changes, recovered: false };
      }
    }

    let modified = false;

    // 加载为 FlowData 进行修复
    const flowData = parsed as Partial<FlowData>;
    const defaults = defaultFlowData();

    // 修复缺失的 meta 字段
    if (!flowData.meta) {
      flowData.meta = defaults.meta;
      changes.push('已补全缺失的 meta');
      modified = true;
    } else {
      if (!flowData.meta.version) {
        flowData.meta.version = defaults.meta.version;
        changes.push('已补全缺失的 meta.version');
        modified = true;
      }
      if (!flowData.meta.project) {
        flowData.meta.project = defaults.meta.project;
        changes.push('已补全缺失的 meta.project');
        modified = true;
      }
      if (!flowData.meta.updated) {
        flowData.meta.updated = defaults.meta.updated;
        changes.push('已补全缺失的 meta.updated');
        modified = true;
      }
      // （乐观并发修订）补全缺失的 meta.revision（存量兼容，视为 0）
      if (typeof flowData.meta.revision !== 'number') {
        flowData.meta.revision = 0;
        changes.push('已补全缺失的 meta.revision（存量兼容，视为 0）');
        modified = true;
      }
    }

    // 修复缺失的 pipeline 字段
    if (!flowData.pipeline) {
      flowData.pipeline = defaults.pipeline;
      changes.push('已补全缺失的 pipeline');
      modified = true;
    } else {
      if (!flowData.pipeline.current) {
        flowData.pipeline.current = defaults.pipeline.current;
        changes.push('已补全缺失的 pipeline.current');
        modified = true;
      }
      if (typeof flowData.pipeline.retry !== 'number') {
        flowData.pipeline.retry = defaults.pipeline.retry;
        changes.push('已修正 pipeline.retry 为默认值');
        modified = true;
      }

      // 修复非标准 pipeline.phase（MetaPhase：active/paused/done）
      if (flowData.pipeline.phase) {
        const phaseResult = MetaPhaseSchema.safeParse(
          flowData.pipeline.phase,
        );
        if (!phaseResult.success) {
          const corrected = this.fuzzyCorrectMetaPhase(
            flowData.pipeline.phase as string,
          );
          if (corrected) {
            changes.push(
              `pipeline.phase '${flowData.pipeline.phase}' 已修正为 '${corrected}'`,
            );
            flowData.pipeline.phase = corrected;
            modified = true;
          } else {
            changes.push(
              `pipeline.phase '${flowData.pipeline.phase}' 无法修正，使用默认值 'active'`,
            );
            flowData.pipeline.phase = defaults.pipeline.phase;
            modified = true;
          }
        }
      } else {
        flowData.pipeline.phase = defaults.pipeline.phase;
        changes.push('已补全缺失的 pipeline.phase');
        modified = true;
      }
    }

    // 修复 stages 类型
    if (!flowData.stages || typeof flowData.stages !== 'object' || Array.isArray(flowData.stages)) {
      flowData.stages = defaults.stages;
      changes.push('已补全缺失的 stages');
      modified = true;
    } else {
      // 修复各 stage 的 phase 字段（PipelinePhase）
      for (const [stageId, stage] of Object.entries(flowData.stages)) {
        const s = stage as unknown as Record<string, unknown>;
        if (s && typeof s === 'object' && s.phase) {
          const stagePhaseResult = PipelinePhaseSchema.safeParse(s.phase);
          if (!stagePhaseResult.success) {
            const corrected = this.fuzzyCorrectPhase(s.phase as string);
            if (corrected) {
              changes.push(`stages.${stageId}.phase '${s.phase}' 已修正为 '${corrected}'`);
              s.phase = corrected;
              modified = true;
            } else {
              changes.push(`stages.${stageId}.phase '${s.phase}' 无法修正，使用默认值 'plan_pending'`);
              s.phase = 'plan_pending';
              modified = true;
            }
          }
        } else if (s && typeof s === 'object' && !s.phase) {
          s.phase = 'plan_pending';
          changes.push(`已补全缺失的 stages.${stageId}.phase`);
          modified = true;
        }

        // 修复缺失或非对象的 ops 字段
        if (!s.ops || typeof s.ops !== 'object' || Array.isArray(s.ops)) {
          s.ops = {};
          changes.push(`已为阶段 ${stageId} 补全缺失的 ops`);
          modified = true;
        }
      }
    }

    // 修复 reviews 类型
    if (!Array.isArray(flowData.reviews)) {
      flowData.reviews = defaults.reviews;
      changes.push('已补全缺失的 reviews');
      modified = true;
    }

    // 修复 log 类型
    if (!Array.isArray(flowData.log)) {
      flowData.log = defaults.log;
      changes.push('已补全缺失的 log');
      modified = true;
    }

    // ── N1-2：op 键 ↔ ops/ 目录对账（A2：默认只报告，不删任何条目）──
    const orphans = reconcileOrphans(
      this.projectPath,
      flowData.stages as unknown as Record<string, { ops?: Record<string, unknown> }> | undefined,
    );
    // --prune-orphans：仅清理 keyOrphans（flow.json 孤儿键）；fileOrphans 永不自动删除
    if (options.pruneOrphans && !dryRun && orphans.keyOrphans.length > 0) {
      for (const orphan of orphans.keyOrphans) {
        const targetStage = flowData.stages?.[orphan.stage];
        if (targetStage && targetStage.ops && orphan.opId in targetStage.ops) {
          delete targetStage.ops[orphan.opId];
        }
      }
      // 审计日志写入 flowData（repair 以 flowData 序列化落盘，而非 this.data）
      if (!Array.isArray(flowData.log)) {
        flowData.log = [];
      }
      flowData.log.push({
        time: new Date().toISOString(),
        agent: 'cli',
        action: 'prune_orphan_ops',
        detail: {
          count: orphans.keyOrphans.length,
          ops: orphans.keyOrphans.map((o) => `${o.stage}.${o.opId}`),
        },
      });
      changes.push(`已清理 ${orphans.keyOrphans.length} 个键孤儿（文件未删除）`);
      modified = true;
    }

    // 写入修复后的数据（recovered 场景下磁盘文件仍损坏，即使无字段修改也必须写回恢复内容）
    if ((modified || recovered) && !dryRun) {
      // （乐观并发修订）恢复/修复亦视为一次写入：先在源对象上递增 revision，
      // 再序列化深拷贝，确保 revision 随内容一起落盘（避免陈旧实例后续 save 误判冲突）
      const meta = flowData.meta ?? defaults.meta;
      flowData.meta = meta;
      meta.revision = (typeof meta.revision === 'number' ? meta.revision : 0) + 1;

      const serializable = JSON.parse(JSON.stringify(flowData)) as Record<string, unknown>;
      // 去除 op 中的 id 字段
      if (serializable.stages && typeof serializable.stages === 'object') {
        for (const stage of Object.values(serializable.stages as Record<string, Record<string, unknown>>)) {
          if (stage && typeof stage === 'object' && stage.ops) {
            for (const op of Object.values(stage.ops as Record<string, Record<string, unknown>>)) {
              if (op && typeof op === 'object') {
                delete op.id;
              }
            }
          }
        }
      }

      const content = JSON.stringify(serializable, null, 2) + '\n';
      const lockPath = projectLockPath(this.projectPath, 'flow');
      try {
        withFileLock(lockPath, () => {
          // recovered 场景 .bak 已是有效恢复来源，避免被损坏文件覆盖（保持既有语义）
          atomicWriteFileSync(this.filePath, content, { backup: !recovered });
        });
      } catch (err) {
        changes.push(`修复后写入失败: ${(err as Error).message}`);
        return { fixed: false, changes, recovered };
      }
      // 写盘成功后重新加载，同步 this.data 与 this.loadedRevision 基线
      this.load();
    }

    // changes 在无问题时保持空数组，CLI 层通过 changes.length === 0 判断"没问题"

    return { fixed: modified || recovered, changes, recovered, orphans };
  }

  /**
   * 自动修复指定阶段的 phase/status 不一致（phase 为唯一事实源）
   * - status=done 且 phase≠done → 以 phase 为权威，将 status 修正为 phase 投影（撤销非法 done）
   * - phase=done 且 status≠done → 将 status 同步为 done
   * **禁止任何 phase ← status 前推**（绝不把 phase 改为 done 来迁就 status）。
   * @param stageName 阶段名（如 stage-01）
   * @param options.dryRun 为 true 时仅计算并返回等价结果，不修改内存（供 --dry-run 预览用）
   * @returns 修复结果（是否修复 + 详情）
   */
  autoRepairInconsistency(stageName: string, options: { dryRun?: boolean } = {}): { fixed: boolean; detail: string } {
    if (!this.data) {
      return { fixed: false, detail: 'flow.json 未加载' };
    }
    // REV-005：归一化 stageId（短名 → 全名），否则短名调用会静默返回「不存在」
    // 双键回退：兼容以短名建键的存量 / 测试数据
    const normalized = normalizeStageId(stageName) ?? stageName;
    const key = this.data.stages[normalized] ? normalized : stageName;
    const stage = this.data.stages[key];
    if (!stage) {
      return { fixed: false, detail: `阶段 '${stageName}' 不存在` };
    }

    // 修复: status=done 但 phase≠done → 以 phase 为权威修正 status（撤销非法 done；dryRun 时仅报告，不写内存）
    if (stage.status === 'done' && stage.phase !== 'done') {
      const projected = mapPhaseToStageStatus(stage.phase, stage.status);
      const detail = `status ${stage.status} → ${projected} (以 phase 为权威，撤销非法 done)`;
      if (!options.dryRun) {
        stage.status = projected;
      }
      return { fixed: true, detail };
    }

    // 修复: phase=done 但 status≠done → 同步 status（dryRun 时仅报告）
    if (stage.phase === 'done' && stage.status !== 'done') {
      const detail = `status ${stage.status} → done (与 phase 同步)`;
      if (!options.dryRun) {
        stage.status = 'done';
      }
      return { fixed: true, detail };
    }

    return { fixed: false, detail: '未检测到不一致' };
  }

  // ═══ 迁移 ═══

  /**
   * 检测是否为旧版格式（全局 PipelinePhase 而非 MetaPhase）
   * 旧版：pipeline.phase 为 PipelinePhase 值（如 "exec_running"）
   * 新版：pipeline.phase 为 MetaPhase 值（"active"/"paused"/"done"）
   */
  needsMigration(): boolean {
    if (!this.data) return false;
    const phase = this.data.pipeline?.phase;
    if (!phase) return false;
    // 若 phase 是 PipelinePhase 值但非 MetaPhase 值 → 旧版
    return (PIPELINE_PHASES as readonly string[]).includes(phase as string)
      && !(META_PHASES as readonly string[]).includes(phase as string);
  }

  /**
   * 将旧版 flow.json（v4.0：全局 phase）迁移到新版格式（v4.1：阶段级 phase）
   *
   * 迁移逻辑：
   * 1. 旧 pipeline.phase 下沉到 current.stage 对应 stage → stages[stageId].phase = oldPhase
   * 2. 若 pipeline.current.stage 为 "-" 或空，下沉到第一个 stage
   * 3. stages 中已有 phase 的 stage 保持不变（不覆盖）
   * 4. stages 中无 phase 的 stage 默认设为 "done"，但 current.stage 对应 stage 除外
   * 5. 全局 pipeline.phase 改为 "active"（若旧 phase 为 "done" 则改为 "done"）
   *
   * @param dryRun 仅检测预览，不实际写入
   * @param noBackup 跳过 .bak 备份
   * @returns 迁移结果
   */
  migrate(dryRun: boolean = false, noBackup: boolean = false): { migrated: boolean; changes: string[]; failed: boolean } {
    const changes: string[] = [];

    if (!this.data) {
      changes.push('flow.json 未加载，无法迁移');
      return { migrated: false, changes, failed: true };
    }

    // 已是新版格式
    if (!this.needsMigration()) {
      changes.push('已是新版格式，无需迁移');
      return { migrated: false, changes, failed: false };
    }

    const oldPhase = this.data.pipeline.phase as unknown as string;
    const currentStageId = this.data.pipeline.current?.stage || '-';
    const stageEntries = Object.entries(this.data.stages);

    changes.push(`检测到旧版格式: pipeline.phase="${oldPhase}"`);

    // ── 备份旧文件 ──
    if (!dryRun && !noBackup) {
      const bakPath = this.filePath + '.v4.0.bak';
      try {
        copyFileSync(this.filePath, bakPath);
        changes.push(`已备份旧文件: flow.json.v4.0.bak`);
      } catch (e) {
        changes.push(`备份失败: ${(e as Error).message}`);
        return { migrated: false, changes, failed: true };
      }
    }

    // dry-run 模式下使用数据副本，避免修改原始内存状态
    const targetData = dryRun ? JSON.parse(JSON.stringify(this.data)) as FlowData : this.data;

    // ── 遍历 stages，为每个没有 phase 的 stage 分配 phase ──
    for (const [stageId, stage] of Object.entries(targetData.stages)) {
      // 已有 phase 的 stage 跳过，不覆盖
      if (stage.phase !== undefined) {
        changes.push(`  ${stageId}: 已有 phase="${stage.phase}"，跳过`);
        continue;
      }

      // 当前 stage → 下沉旧的 phase
      if (stageId === currentStageId && currentStageId !== '-') {
        (stage as StageData).phase = oldPhase as PipelinePhase;
        changes.push(`  ${stageId}: ← 下沉旧 phase="${oldPhase}"`);
      } else {
        (stage as StageData).phase = 'done' as PipelinePhase;
        changes.push(`  ${stageId}: ← 设为 "done"`);
      }
    }

    // 若 current.stage 为 "-" 或空，下沉到第一个 stage
    if (currentStageId === '-' || !currentStageId) {
      const targetEntries = Object.entries(targetData.stages);
      const firstEntry = targetEntries[0];
      if (firstEntry) {
        const [firstStageId, firstStageData] = firstEntry;
        firstStageData.phase = oldPhase as PipelinePhase;
        changes.push(`  ${firstStageId}: ← (current.stage 为空) 下沉旧 phase="${oldPhase}"`);
      }
    }

    // ── 更新全局 phase ──
    const newMetaPhase: MetaPhase = oldPhase === 'done' ? 'done' : 'active';
    targetData.pipeline.phase = newMetaPhase;
    changes.push(`全局 pipeline.phase: "${oldPhase}" → "${newMetaPhase}"`);

    // ── 追加迁移日志 ──
    if (!dryRun) {
      this.appendLog({
        time: '',
        agent: 'flow-manager',
        action: 'migrate_v4.0_to_v4.1',
        detail: {
          oldPhase,
          newMetaPhase,
          currentStage: currentStageId,
          stagesUpdated: stageEntries.filter(([, s]) => s.phase !== undefined).length,
        },
      });
    }

    return { migrated: true, changes, failed: false };
  }

  // ═══ 健康检查 ═══

  /**
   * 全面健康检查
   * 检查 flow.json、跨文件一致性、僵尸状态、config.yaml、pipeline.yaml、deps.yaml
   * @param quick true 时仅检查关键项（phase/current 合法性）
   */
  healthCheck(quick: boolean = false): HealthCheckResult {
    const items: HealthCheckItem[] = [];

    // ── 1. flow.json 合法性 ──
    this.checkFlowJson(items);

    // ── 2. 跨文件一致性 ──
    if (!quick) {
      this.checkCrossFileConsistency(items);
    }

    // ── 3. 僵尸状态检测 ──
    if (!quick) {
      this.checkZombieStates(items);
    }

    // ── 4. config.yaml 有效性 ──
    if (!quick) {
      this.checkConfigYaml(items);
    }

    // ── 5. pipeline.yaml 合法性 ──
    if (!quick) {
      this.checkPipelineYaml(items);
    }

    // ── 6. deps.yaml 循环依赖检测 ──
    if (!quick) {
      this.checkDepsYaml(items);
    }

    // ── 7. 悬空依赖检测 ──
    if (!quick) {
      this.checkDanglingDeps(items);
    }

    // ── 8. 孤儿 op 检测（N1-3）──
    if (!quick) {
      this.checkOrphanOps(items);
    }

    // ── 9. 空模板检测（B3/B4-4；显式跳过 draft）──
    if (!quick) {
      this.checkEmptyTemplates(items);
    }

    // ── 10. 工作流模式冗余字段一致性（stage-75 op-003；仅 warn，不 fail、不自动修复）──
    if (!quick) {
      this.checkWorkflowModeRedundancy(items);
    }

    const ok = items.every((i) => i.status !== 'fail');
    return { items, ok };
  }

  /**
   * 结构化健康报告访问器（B1-3：供 `flow health --json` 消费）。
   * 复用 healthCheck() 结果，仅做字段别名映射（section→name / message→detail），不改判定。
   * @param quick 是否快速模式（仅检查关键项）
   * @returns { ok, items: [{ name, status, detail }] }
   */
  getHealthReport(quick: boolean = false): {
    ok: boolean;
    items: Array<{ name: string; status: 'pass' | 'warn' | 'fail'; detail: string }>;
  } {
    const result = this.healthCheck(quick);
    return {
      ok: result.ok,
      items: result.items.map((i) => ({ name: i.section, status: i.status, detail: i.message })),
    };
  }

  /**
   * 以 flow.json 为权威，对账并回写各阶段 status.md 的「状态」字段（B2-1 / A2）。
   * 仅处理「状态」字段；**绝不**触碰执行模式/自动推进/当前任务/状态记录表（独立字段）。
   * 与 `commands/stage.ts:setStatusField` 同语义（定向替换，其余字节不变）；后续可下沉合并。
   * @param options.dryRun true 时只计算差异、不写盘
   * @returns 差异清单（含 dry-run 预览结果）；已一致项不入清单（保证幂等 applied=0）
   */
  reconcileStatusMd(options?: { dryRun?: boolean }): StatusReconcileItem[] {
    const out: StatusReconcileItem[] = [];
    if (!this.data) {
      return out;
    }
    for (const [stageId, stage] of Object.entries(this.data.stages)) {
      // 跳过 draft（未发布不参与对账，与 op-005 窄兼容一致）
      if ((stage.phase as string) === 'draft') {
        continue;
      }
      const authoritative = mapPhaseToStageStatus(stage.phase, stage.status);
      // v1.5.24 / REQ-048（审查修订）：先修 flow.json 里**陈旧的 stage.status**（投影收紧后的存量迁移），
      // 再按权威值对账 status.md。这一步只在 `health --fix` / `repair` 路径执行，正常推进由 advance 写。
      if (stage.status !== authoritative) {
        const from = stage.status;
        stage.status = authoritative;
        out.push({ stage: stageId, from, to: authoritative, result: 'planned', field: 'status_projection' });
        this.appendLog({
          time: '',
          agent: 'openfeel-executor',
          action: 'status_projection_repair',
          detail: { stage: stageId, from, to: authoritative },
        });
      }
      const statusPath = this.findStatusPath(stageId);
      if (!statusPath || !existsSync(statusPath)) {
        // status.md 缺失 → 安全跳过，不新建文件/字段
        out.push({ stage: stageId, from: '', to: authoritative, result: 'skipped-not-found' });
        continue;
      }
      const current = readStatusFieldValue(readFileSync(statusPath, 'utf-8'), '状态');
      if (current === null) {
        // 字段缺失 → 记为 skipped-not-found（不新建字段，避免扩大写入面）
        out.push({ stage: stageId, from: '', to: authoritative, result: 'skipped-not-found' });
        continue;
      }
      if (current === authoritative) {
        // 已一致 → 不入清单（无差异，零写入）
        continue;
      }
      if (options?.dryRun) {
        out.push({ stage: stageId, from: current, to: authoritative, result: 'planned' });
        continue;
      }
      // 定向替换「状态」字段行（其余字节不变），并留审计日志
      this.writeStatusField(statusPath, '状态', authoritative);
      this.appendLog({
        time: '',
        agent: 'openfeel-executor',
        action: 'status_reconcile',
        detail: { stage: stageId, from: current, to: authoritative },
      });
      out.push({ stage: stageId, from: current, to: authoritative, result: 'applied' });
    }
    return out;
  }

  /**
   * status.md「状态」字段定向写（原子写 + 按阶段目录加锁）。
   * 仅替换首个匹配的 `- **{key}**：{value}` 行的值，其余内容逐字节保留。
   * 与 `commands/stage.ts:setStatusField` 同语义。
   */
  private writeStatusField(statusPath: string, key: string, newValue: string): boolean {
    const stageDir = basename(dirname(statusPath));
    const lockPath = projectLockPath(this.projectPath, `status-${stageDir}`);
    return withFileLock(lockPath, () => {
      const content = readFileSync(statusPath, 'utf-8');
      const fieldRegex = new RegExp(
        `^(-\\s*(?:\\*\\*)?${escapeRegex(key)}(?:\\*\\*)?[：:]\\s*)(.*)$`,
        'gm',
      );
      const updated = content.replace(fieldRegex, `$1${newValue}`);
      if (updated === content) {
        return false; // 未命中字段
      }
      atomicWriteFileSync(statusPath, updated);
      return true;
    });
  }

  /**
   * status.md 多字段定向写（原子写 + 按阶段目录加锁；一次读 → 一次写）。
   * 仅替换**已存在**的 `- **{key}**：{value}` 行；字段缺失保持原样（不插入、不新建文件）。
   * 供 `syncStatusManifest`（P1-2 派生写）复用，避免逐字段多次加锁/写盘。
   */
  private writeStatusFields(statusPath: string, fields: Record<string, string>): boolean {
    const stageDir = basename(dirname(statusPath));
    const lockPath = projectLockPath(this.projectPath, `status-${stageDir}`);
    return withFileLock(lockPath, () => {
      const content = readFileSync(statusPath, 'utf-8');
      let updated = content;
      for (const [key, value] of Object.entries(fields)) {
        const fieldRegex = new RegExp(
          `^(-\\s*(?:\\*\\*)?${escapeRegex(key)}(?:\\*\\*)?[：:]\\s*)(.*)$`,
          'gm',
        );
        updated = updated.replace(fieldRegex, `$1${value}`);
      }
      if (updated === content) {
        return false; // 全部未命中（缺失字段 / 同值）
      }
      atomicWriteFileSync(statusPath, updated);
      return true;
    });
  }

  /**
   * 把 flow.json 权威状态派生到 status.md 的受管字段（v1.3.3 P1-2）。
   *
   * 只写 4 个受管字段：`状态` / `当前责任 Agent` / `上一责任 Agent`（首次推进保留 none）/ `更新时间`。
   * **仅 CLI 派生写**：Agent 反向手改 status.md 仍由写入门禁拒绝。
   * 缺失 status.md / 读取失败 → 静默跳过（不新建文件、不阻塞推进）。
   */
  private syncStatusManifest(
    stageName: string,
    toPhase: PipelinePhase,
    fromPhase: PipelinePhase,
    prevStatus: string,
  ): void {
    try {
      const statusPath = this.findStatusPath(stageName);
      if (!statusPath || !existsSync(statusPath)) {
        return;
      }
      const fields: Record<string, string> = {
        '状态': mapPhaseToStageStatus(toPhase, prevStatus),
        '当前责任 Agent': this.mapPhaseToAgent(toPhase),
        '更新时间': new Date().toISOString().replace('T', ' ').substring(0, 16),
      };
      if (fromPhase !== 'plan_pending') {
        fields['上一责任 Agent'] = this.mapPhaseToAgent(fromPhase);
      }
      this.writeStatusFields(statusPath, fields);
    } catch {
      // 派生写失败（权限 / 锁超时等）→ 不阻塞状态机推进（flow.json 仍为权威）
    }
  }

  /**
   * status.md 字段「插入」写（原子写 + 按阶段目录加锁）。
   * 与 `writeStatusField`（替换语义）并列的**独立**实现，禁双重语义：
   * 字段行已存在 → `exists`（不写盘）；锚点链「自动推进」后 → 回退「执行模式」后 → 皆缺 `no-anchor`（不写盘 / 无 `.bak`）。
   * 备份 `.openfeel/tmp/status.{stageId}.bak` 仅在**确认插入**时生成。
   * 不依赖 `this.data`（flow.json 未加载的存量项目也可仅凭 `this.projectPath` 定位锁/备份）。
   * @param statusPath status.md 绝对路径
   * @param stageId 备份文件名中的阶段 ID（单阶段 = 用户输入原值；批量 = flow.json 注册键）
   * @param key 字段名（如「工作流模式」）
   * @param value 目标值
   * @returns `inserted` 已插入 | `exists` 字段已存在（竞态防御，调用方可回退替换）| `no-anchor` 锚点缺失
   */
  insertStatusField(statusPath: string, stageId: string, key: string, value: string): 'inserted' | 'exists' | 'no-anchor' {
    const stageDir = basename(dirname(statusPath));
    const lockPath = projectLockPath(this.projectPath, `status-${stageDir}`);
    return withFileLock(lockPath, () => {
      const content = readFileSync(statusPath, 'utf-8');
      // 锁内复查：字段行已存在 → 不写盘（探针与写之间的竞态防御）
      const fieldRegex = new RegExp(`^-\\s*(?:\\*\\*)?${escapeRegex(key)}(?:\\*\\*)?[：:]`, 'm');
      if (fieldRegex.test(content)) {
        return 'exists' as const;
      }
      // 锚点链：「自动推进」行后优先；缺失则回退「执行模式」行后；皆缺 = no-anchor
      const anchor =
        content.match(/^-\s*(?:\*\*)?自动推进(?:\*\*)?[：:]/m) ??
        content.match(/^-\s*(?:\*\*)?执行模式(?:\*\*)?[：:]/m);
      if (!anchor || anchor.index === undefined) {
        return 'no-anchor' as const;
      }
      const newLine = `- **${key}**：${value}`;
      const lineEnd = content.indexOf('\n', anchor.index + anchor[0].length);
      let updated: string;
      if (lineEnd === -1) {
        // 错误路径：锚点行位于文件末行（无尾换行）→ 换行后追加
        updated = `${content}\n${newLine}`;
      } else {
        // 保留锚点行原行尾风格（CRLF 感知），其余字节逐字保留
        const isCrlf = content[lineEnd - 1] === '\r';
        const eol = isCrlf ? '\r\n' : '\n';
        updated = `${content.slice(0, lineEnd + 1)}${newLine}${eol}${content.slice(lineEnd + 1)}`;
      }
      // 备份仅在确认插入时生成
      const tmpDir = resolve(this.projectPath, '.openfeel', 'tmp');
      if (!existsSync(tmpDir)) {
        mkdirSync(tmpDir, { recursive: true });
      }
      copyFileSync(statusPath, resolve(tmpDir, `status.${stageId}.bak`));
      atomicWriteFileSync(statusPath, updated);
      return 'inserted' as const;
    });
  }

  /**
   * 将受管配置键批量同步到所有已注册阶段的 status.md 对应字段（`config set --sync-stages`）。
   * 仅 auto_advance→「自动推进」、execution_mode→「执行模式」、workflow_mode→「工作流模式」
   * 三个映射键有阶段级字段；其它键无阶段字段 → 全部 skipped-no-field（D-config 裁定，跳过并报告）。
   * `workflow_mode` 字段缺失时复用 `insertStatusField`（插入语义，单一实现），锚点缺失 → skipped-no-anchor。
   * 复用 writeStatusField / insertStatusField 的定向写 + 按阶段锁；同值 → noop（零写盘）。
   * **冗余写入（裁定 G）**：`workflow_mode` 实际写入（updated / inserted）时同步 `stages[id].workflow_mode`
   * 并 save 一次；noop / skipped 全量运行 → flow.json 零写盘。
   * @param configKey 已归一的受管配置键（如 auto_advance）
   * @param value 目标值
   * @param options 可选作用域：`onlyStages` 限定阶段 ID 列表（已归一化；缺省 = 全量现状）
   * @returns 每阶段一条结果（updated/inserted/noop/skipped-no-field/skipped-no-status/skipped-no-anchor）
   */
  syncConfigFieldToStages(
    configKey: string,
    value: string,
    options?: { onlyStages?: string[] },
  ): Array<{ stage: string; result: 'updated' | 'inserted' | 'noop' | 'skipped-no-field' | 'skipped-no-status' | 'skipped-no-anchor' }> {
    const out: Array<{ stage: string; result: 'updated' | 'inserted' | 'noop' | 'skipped-no-field' | 'skipped-no-status' | 'skipped-no-anchor' }> = [];
    if (!this.data) {
      return out;
    }
    const field = STAGE_FIELD_BY_CONFIG_KEY[configKey];
    const targets = options?.onlyStages;
    // 冗余写入标记：仅实际写入（updated / inserted）时置位，循环后 save 一次（D6）
    let flowJsonDirty = false;
    // 遍历集构造（REV-80-009）：仅 targets 时 = 命中 targets 的活跃键（既有 filter 语义逐字保留，顺序 = stages 键序）
    //   + 未被任何活跃键覆盖的 off-set 目标（已归档/未注册——status.md 仍照常同步，flow.json 冗余跳过）
    // 注（REV-80-015）：纯 off-set 运行不置 flowJsonDirty → 不 save；appendLog（status.md 写审计）仅内存态、无 flow.json 写入
    const loopIds: string[] = [];
    if (targets) {
      const covered = new Set<string>();
      for (const stageId of Object.keys(this.data.stages)) {
        const norm = normalizeStageId(stageId) ?? stageId;
        if (!targets.includes(norm)) {
          continue;
        }
        loopIds.push(stageId);
        covered.add(norm);
      }
      // off-set 目标（未命中任何活跃键）：仅 status.md 同步，冗余写入跳过
      for (const t of targets) {
        if (!covered.has(t)) {
          loopIds.push(t);
        }
      }
    } else {
      loopIds.push(...Object.keys(this.data.stages));
    }
    for (const stageId of loopIds) {
      // 注册守卫（REV-80-009）：off-set 目标无 data.stages 条目 → 冗余写入三点须跳过（防越界解引用）
      const registered = Object.prototype.hasOwnProperty.call(this.data.stages, stageId);
      // 错误路径：该 config 键无阶段级字段 → 跳过并报告
      if (!field) {
        out.push({ stage: stageId, result: 'skipped-no-field' });
        continue;
      }
      const statusPath = this.findStatusPath(stageId);
      // 错误路径：status.md 缺失 → 跳过（不新建文件）
      if (!statusPath || !existsSync(statusPath)) {
        out.push({ stage: stageId, result: 'skipped-no-status' });
        continue;
      }
      const current = readStatusFieldValue(readFileSync(statusPath, 'utf-8'), field);
      // 错误路径：字段行缺失 →
      //   workflow_mode 走「插入」语义（复用 op-001 单一实现）；其余键保持 skipped-no-field（零回归）
      if (current === null) {
        if (configKey === 'workflow_mode') {
          const r = this.insertStatusField(statusPath, stageId, field, value);
          if (r === 'inserted') {
            this.appendLog({ time: '', agent: 'cli', action: 'config_sync_stage', detail: { stage: stageId, field, value } });
            out.push({ stage: stageId, result: 'inserted' });
            // 冗余写入点①：注册守卫（REV-80-009）——off-set 目标不新建冗余键、不置 dirty
            if (registered) {
              this.data.stages[stageId].workflow_mode = value as WorkflowMode;
              flowJsonDirty = true;
            }
            continue;
          }
          if (r === 'exists') {
            // 竞态防御：锁内发现字段已就位 → 回退替换语义（不产生双行）
            this.writeStatusField(statusPath, field, value);
            this.appendLog({ time: '', agent: 'cli', action: 'config_sync_stage', detail: { stage: stageId, field, value } });
            out.push({ stage: stageId, result: 'updated' });
            // 冗余写入点②：注册守卫（REV-80-009）
            if (registered) {
              this.data.stages[stageId].workflow_mode = value as WorkflowMode;
              flowJsonDirty = true;
            }
            continue;
          }
          // 锚点链均缺失 → 跳过类（不写盘、不审计）
          out.push({ stage: stageId, result: 'skipped-no-anchor' });
          continue;
        }
        out.push({ stage: stageId, result: 'skipped-no-field' });
        continue;
      }
      // 同值 → no-op，零写盘
      if (current === value) {
        out.push({ stage: stageId, result: 'noop' });
        continue;
      }
      this.writeStatusField(statusPath, field, value);
      this.appendLog({ time: '', agent: 'cli', action: 'config_sync_stage', detail: { stage: stageId, field, value } });
      out.push({ stage: stageId, result: 'updated' });
      // 冗余写入点③：仅实际写入时同步（noop / skipped 不写）；注册守卫（REV-80-009）——off-set 目标跳过
      if (configKey === 'workflow_mode' && registered) {
        this.data.stages[stageId].workflow_mode = value as WorkflowMode;
        flowJsonDirty = true;
      }
    }
    // 仅在实际发生写入时保存（幂等：全 noop → flow.json 零写盘）
    if (flowJsonDirty) {
      this.save();
    }
    return out;
  }

  /**
   * 7. 悬空依赖检测：stages[].deps 是否均指向已注册阶段（B2 存量防御）
   * 仅作数据卫生告警（warn），不阻断；强制校验点在命令层 `commands/plan.ts`
   * @param items 健康检查结果收集数组
   */
  private checkDanglingDeps(items: HealthCheckItem[]): void {
    if (!this.data) {
      return;
    }
    const known = new Set(Object.keys(this.data.stages).map((k) => normalizeStageId(k) ?? k));
    const dangling: string[] = [];
    // 逐阶段比对 deps 是否可归一化命中已注册阶段
    for (const [stageId, stage] of Object.entries(this.data.stages)) {
      const deps = Array.isArray(stage.deps) ? stage.deps : [];
      for (const d of deps) {
        if (known.has(normalizeStageId(d) ?? d)) {
          continue; // 已注册优先
        }
        // 读侧与写侧同口径（REV-80-002）：显式版本前缀 ∧ 已归档 → 视为已满足，不报悬空；
        // 恒传原始 d（短名不参与归档判定——REV-80-001）
        if (isArchivedVersionOf(d, this.data.meta?.archived_versions)) {
          continue;
        }
        dangling.push(`${stageId} → ${d}`);
      }
    }
    if (dangling.length > 0) {
      items.push({
        section: '悬空依赖',
        status: 'warn',
        message: `检出 ${dangling.length} 条悬空依赖：${dangling.slice(0, 5).join('; ')}${dangling.length > 5 ? ' …' : ''}`,
      });
      return;
    }
    items.push({ section: '悬空依赖', status: 'pass', message: '未检测到悬空依赖' });
  }

  /**
   * 10. 工作流模式冗余字段一致性：flow.json `stages[].workflow_mode` 与级联解析值不一致 → warn（stage-75 op-003）。
   * 冗余字段不参与级联（裁定 G），读取权威恒为 status.md/级联；字段缺失（旧 flow.json）零报错；
   * 仅告警不 fail、不自动修复。无不一致时不产生条目（保持输出精简）——与 checkOrphanOps 同风格。
   * @param items 健康检查结果收集数组
   */
  private checkWorkflowModeRedundancy(items: HealthCheckItem[]): void {
    if (!this.data) {
      return;
    }
    const mismatched: string[] = [];
    for (const [stageId, stage] of Object.entries(this.data.stages)) {
      const redundant = stage.workflow_mode;
      // 错误路径：旧 flow.json 无该字段 → 直接跳过（零报错）
      if (redundant === undefined) {
        continue;
      }
      const resolved = this.resolveStageWorkflowMode(stageId).value;
      if (redundant !== resolved) {
        mismatched.push(`${stageId}（冗余 ${redundant} ≠ 解析 ${resolved}）`);
      }
    }
    if (mismatched.length === 0) {
      return;
    }
    items.push({
      section: '工作流模式',
      status: 'warn',
      message: `检出 ${mismatched.length} 个阶段的 flow.json 冗余 workflow_mode 与权威解析值不一致（冗余不参与级联，可执行 openfeel config set workflow_mode <v> --sync-stages 修复）：${mismatched.slice(0, 5).join('; ')}${mismatched.length > 5 ? ' …' : ''}`,
    });
  }

  /**
   * 8. 孤儿 op 检测：flow.json 的 op 键与 ops/ 目录文件是否一致（N1-3）
   * 仅作数据卫生告警（warn），不阻断；退出码不受影响（仅 fail 决定）。
   * 无孤儿时不产生条目（保持输出精简）。
   * @param items 健康检查结果收集数组
   */
  private checkOrphanOps(items: HealthCheckItem[]): void {
    const { keyOrphans, fileOrphans } = findOrphanOps(this.projectPath);
    if (keyOrphans.length === 0 && fileOrphans.length === 0) {
      return;
    }
    const base = t('flow.health.orphanOpsDetail', 'zh-CN', {
      n: String(keyOrphans.length),
      m: String(fileOrphans.length),
    });
    // keyOrphans 详情列出前 5 条 + 总数
    const sample = keyOrphans.slice(0, 5).map((o) => `${o.stage}.${o.opId}`).join('; ');
    const message = sample
      ? `${base} [${sample}${keyOrphans.length > 5 ? ' …' : ''}]`
      : base;
    items.push({ section: t('flow.health.orphanOps'), status: 'warn', message });
  }

  /**
   * 9. 空模板检测：op 模板仍含 `- [ ] 待补充` 时告警（B3/B4）。
   * 窄兼容（A1 第 1 条）：**显式跳过 `draft`** op（draft 本就允许空模板）。
   * 仅作数据卫生告警（warn），不阻断。
   * @param items 健康检查结果收集数组
   */
  private checkEmptyTemplates(items: HealthCheckItem[]): void {
    if (!this.data) {
      return;
    }
    const empties: string[] = [];
    for (const [stageId, stage] of Object.entries(this.data.stages)) {
      const opsMap = stage.ops && typeof stage.ops === 'object' && !Array.isArray(stage.ops) ? stage.ops : {};
      for (const [opId, op] of Object.entries(opsMap)) {
        if ((op as Op).state === 'draft') {
          continue; // 窄兼容：draft 允许空模板
        }
        const content = this.readOpTemplate(stageId, opId);
        if (content !== null && isTemplateEmpty(content)) {
          empties.push(`${stageId}.${opId}`);
        }
      }
    }
    if (empties.length > 0) {
      items.push({
        section: t('flow.health.emptyTemplate', 'zh-CN'),
        status: 'warn',
        message: t('flow.health.emptyTemplateDetail', 'zh-CN', {
          n: String(empties.length),
          items: empties.slice(0, 5).join(', ') + (empties.length > 5 ? ' …' : ''),
        }),
      });
    }
  }

  /** 1. 检查 flow.json 合法性 */
  private checkFlowJson(items: HealthCheckItem[]): void {
    const fp = resolve(this.projectPath, '.openfeel', 'flow.json');
    if (!existsSync(fp)) {
      items.push({ section: 'flow.json', status: 'fail', message: 'flow.json 不存在' });
      return;
    }

    // JSON 可解析
    try {
      const raw = readFileSync(fp, 'utf-8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') {
        items.push({ section: 'flow.json', status: 'fail', message: 'flow.json JSON 解析后不是有效对象' });
        return;
      }
    } catch (e) {
      items.push({ section: 'flow.json', status: 'fail', message: `flow.json 解析失败: ${(e as Error).message}` });
      return;
    }

    // 数据已加载时检查内部字段
    if (!this.data) {
      items.push({ section: 'flow.json', status: 'warn', message: 'flow.json 可解析但 FlowManager 未加载数据' });
      return;
    }

    // pipeline.phase 合法性（MetaPhase：active/paused/done）
    const metaPhase = this.data.pipeline?.phase;
    if (!metaPhase) {
      items.push({ section: 'flow.json', status: 'fail', message: 'pipeline.phase 缺失' });
    } else {
      const phaseResult = MetaPhaseSchema.safeParse(metaPhase);
      if (!phaseResult.success) {
        items.push({ section: 'flow.json', status: 'fail', message: `pipeline.phase="${metaPhase}" 不是合法 MetaPhase 枚举值（active/paused/done）` });
      } else {
        items.push({ section: 'flow.json', status: 'pass', message: `pipeline.phase=${metaPhase}，合法` });
      }
    }

    // current 指向的 stage/op 是否存在
    const cur = this.data.pipeline?.current;
    if (cur?.stage && cur?.op) {
      const stage = this.data.stages[cur.stage];
      if (!stage) {
        items.push({ section: 'flow.json', status: 'fail', message: `current 指向不存在的 stage: ${cur.stage}` });
      } else if (!stage.ops[cur.op]) {
        items.push({ section: 'flow.json', status: 'fail', message: `current 指向不存在的 op: ${cur.stage}.${cur.op}` });
      } else {
        items.push({ section: 'flow.json', status: 'pass', message: `current=${cur.stage}.${cur.op}，存在` });
      }
    }

    // 各 stage phase 合法性（PipelinePhase）
    if (this.data.stages) {
      for (const [stageId, stage] of Object.entries(this.data.stages)) {
        if (!stage.phase) {
          items.push({ section: 'flow.json', status: 'warn', message: `${stageId}.phase 缺失` });
        } else {
          const stagePhaseResult = PipelinePhaseSchema.safeParse(stage.phase);
          if (!stagePhaseResult.success) {
            items.push({ section: 'flow.json', status: 'fail', message: `${stageId}.phase="${stage.phase}" 不是合法 PipelinePhase 枚举值` });
          } else {
            items.push({ section: 'flow.json', status: 'pass', message: `${stageId}.phase=${stage.phase}，合法` });
          }
        }
      }
    }
  }

  /** 2. 检查 flow.json 与 plan/{series}/stage-NN/status.md 跨文件一致性 */
  private checkCrossFileConsistency(items: HealthCheckItem[]): void {
    if (!this.data) {
      return;
    }

    let total = 0;
    let consistent = 0;

    for (const [stageId, stage] of Object.entries(this.data.stages)) {
      // 三级回退查找 status.md（plan/{series}/ 精确 → plan 递归 → stages 兜底）
      const statusPath = findStageStatusPath(this.projectPath, stageId);
      if (!statusPath) {
        continue;
      }

      total++;
      try {
        const content = readFileSync(statusPath, 'utf-8');
        // 查找状态行：**状态**：planned
        const statusMatch = content.match(/\*\*状态\*\*[：:]\s*(\w+)/);
        if (statusMatch) {
          const fileStatus = statusMatch[1];
          if (fileStatus === stage.status) {
            consistent++;
          } else {
            items.push({ section: '跨文件一致性', status: 'warn', message: `${stageId}: flow.json 状态="${stage.status}"，status.md 状态="${fileStatus}"` });
          }
        }
      } catch {
        items.push({ section: '跨文件一致性', status: 'warn', message: `${stageId}: 无法读取 status.md` });
      }
    }

    if (total > 0) {
      if (consistent === total) {
        items.push({ section: '跨文件一致性', status: 'pass', message: `一致 (${consistent}/${total} stages)` });
      } else {
        items.push({ section: '跨文件一致性', status: 'warn', message: `${consistent}/${total} stages 一致` });
      }
    }
  }

  /** 3. 僵尸状态检测 */
  private checkZombieStates(items: HealthCheckItem[]): void {
    if (!this.data) {
      return;
    }

    // 僵尸阶段检测：各 stage 在 status.md 中声明的状态与 stage.status 不一致
    for (const [stageId, stage] of Object.entries(this.data.stages)) {
      // 所有 REV 已 closed 但 stage 仍为 review_failed
      if (stage.status === 'review_failed') {
        // 锚定 stageId + '.'（对齐 :1064），避免前缀重叠（如 stage-1 与 stage-10）误报 zombie（T14）
        const stageReviews = this.data.reviews.filter(
          (r) => r.op.startsWith(stageId + '.') || r.op === stageId,
        );
        const allClosed = stageReviews.length > 0 && stageReviews.every((r) => r.status === 'closed');
        if (allClosed) {
          items.push({ section: '僵尸状态', status: 'warn', message: `${stageId}: 所有 REV 已 closed 但 stage 仍为 review_failed` });
        }
      }

      // 所有 BUG 已 closed 但 stage 仍为 bug_found
      // 注：当前 flow.json 中无独立 bugs 数据结构，且 Bug 文件按 users/{username}/bugs/{module}/ 组织
      // （非按 stage 组织），无法通过 stageId 前缀过滤。Bug 僵尸检测待 flow.json 增加 bugs 字段后完善。
      if (stage.status === 'bug_found') {
        // 僵尸 Bug 检测已延迟：需待 bugs 数据结构在 flow.json 中正式化
        // 届时可在此处遍历 this.data.bugs 检查是否有 open 状态的 bug
      }
    }

    // 确保至少有一条反馈
    const zombieEntries = items.filter((i) => i.section === '僵尸状态');
    if (zombieEntries.length === 0) {
      items.push({ section: '僵尸状态', status: 'pass', message: '未检测到僵尸状态' });
    }
  }

  /** 4. 检查 config.yaml 有效性 */
  private checkConfigYaml(items: HealthCheckItem[]): void {
    const configPath = resolve(this.projectPath, '.openfeel', 'config.yaml');
    if (!existsSync(configPath)) {
      items.push({ section: 'config.yaml', status: 'warn', message: 'config.yaml 不存在（可选文件）' });
      return;
    }

    try {
      const raw = readFileSync(configPath, 'utf-8');
      const parsed = parseYaml(raw);

      // 不必检查具体字段，仅检查基本结构
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        items.push({ section: 'config.yaml', status: 'fail', message: 'config.yaml 可解析但不是有效对象' });
        return;
      }

      items.push({ section: 'config.yaml', status: 'pass', message: '可解析，结构合法' });
    } catch (e) {
      items.push({ section: 'config.yaml', status: 'fail', message: `config.yaml 解析失败: ${(e as Error).message}` });
    }
  }

  /** 5. 检查 pipeline.yaml 合法性 */
  private checkPipelineYaml(items: HealthCheckItem[]): void {
    const pipelinePath = resolve(this.projectPath, '.openfeel', 'pipeline.yaml');
    if (!existsSync(pipelinePath)) {
      // pipeline.yaml 非必须，不存在也视为通过
      return;
    }

    try {
      const raw = readFileSync(pipelinePath, 'utf-8');
      const parsed = parseYaml(raw);

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        items.push({ section: 'pipeline.yaml', status: 'fail', message: 'pipeline.yaml 可解析但不是有效对象' });
        return;
      }

      // 通过 Zod Schema 校验
      try {
        PipelineConfigSchema.parse(parsed);
        items.push({ section: 'pipeline.yaml', status: 'pass', message: '可解析，通过 Schema 校验' });
      } catch {
        items.push({ section: 'pipeline.yaml', status: 'fail', message: 'pipeline.yaml 未通过 Schema 校验（可能缺少 phases/transitions/checkpoint_mapping 字段）' });
      }
    } catch (e) {
      items.push({ section: 'pipeline.yaml', status: 'fail', message: `pipeline.yaml 解析失败: ${(e as Error).message}` });
    }
  }

  /** 6. deps.yaml 循环依赖检测（拓扑排序法） */
  private checkDepsYaml(items: HealthCheckItem[]): void {
    const depsPath = resolve(this.projectPath, '.openfeel', 'plan', 'deps.yaml');
    if (!existsSync(depsPath)) {
      return; // deps.yaml 非必须
    }

    try {
      const raw = readFileSync(depsPath, 'utf-8');
      const parsed = parseYaml(raw);

      if (!parsed || typeof parsed !== 'object') {
        items.push({ section: 'deps.yaml', status: 'fail', message: 'deps.yaml 可解析但不是有效对象' });
        return;
      }

      // 构建依赖图：{ stageId: string[] } 在 stages 键下
      const stages = (parsed as Record<string, unknown>).stages;
      if (!stages || typeof stages !== 'object' || Array.isArray(stages)) {
        // deps.yaml 可能以 stages 键组织，也可能直接是键值对
        // 尝试直接使用 parsed 作为图
        const graph = this.buildDepsGraph(parsed as Record<string, unknown>);
        this.detectCycles(graph, items);
        return;
      }

      const graph = this.buildDepsGraph(stages as Record<string, unknown>);
      this.detectCycles(graph, items);
    } catch (e) {
      items.push({ section: 'deps.yaml', status: 'fail', message: `deps.yaml 解析失败: ${(e as Error).message}` });
    }
  }

  /** 从 YAML 解析后的对象中提取依赖图（{ node: deps[] }） */
  private buildDepsGraph(data: Record<string, unknown>): Record<string, string[]> {
    const graph: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const node = value as Record<string, unknown>;
        if (Array.isArray(node.deps)) {
          graph[key] = node.deps.map((d) => String(d));
        } else if (typeof node.depends_on === 'string') {
          graph[key] = [node.depends_on];
        }
      }
    }
    return graph;
  }

  /** DFS 检测有向图中的环 */
  private detectCycles(graph: Record<string, string[]>, items: HealthCheckItem[]): void {
    const nodes = Object.keys(graph);
    if (nodes.length === 0) {
      items.push({ section: 'deps.yaml', status: 'pass', message: '无依赖声明，无环' });
      return;
    }

    const WHITE = 0; // 未访问
    const GRAY = 1;  // 访问中（当前路径上）
    const BLACK = 2; // 已完成

    const color = new Map<string, number>();
    for (const node of nodes) {
      color.set(node, WHITE);
    }

    const cycles: string[] = [];

    const dfs = (node: string, path: string[]): boolean => {
      color.set(node, GRAY);
      // 不存在的节点引用视为合法（硬依赖但未在 stages 中声明）
      for (const dep of (graph[node] ?? [])) {
        if (!color.has(dep)) {
          continue; // 引用不存在的节点，跳过
        }
        const depColor = color.get(dep)!;
        if (depColor === GRAY) {
          // 找到环
          const cycleStart = path.indexOf(dep);
          const cycle = [...path.slice(cycleStart), dep].join(' → ');
          cycles.push(cycle);
          return true;
        }
        if (depColor === WHITE) {
          if (dfs(dep, [...path, dep])) {
            return true;
          }
        }
      }
      color.set(node, BLACK);
      return false;
    };

    for (const node of nodes) {
      if (color.get(node) === WHITE) {
        dfs(node, [node]);
      }
    }

    if (cycles.length > 0) {
      for (const cycle of cycles) {
        items.push({ section: 'deps.yaml', status: 'fail', message: `循环依赖检测: ${cycle}` });
      }
    } else {
      items.push({ section: 'deps.yaml', status: 'pass', message: `无循环依赖 (${nodes.length} 个节点)` });
    }
  }

  // ═══ 初始化 ═══

  /** 初始化 flow.json（创建默认模板） */
  static initFlow(projectPath: string): void {
    const dirPath = resolve(projectPath, '.openfeel');
    // 确保 .openfeel/ 目录存在
    if (!existsSync(dirPath)) {
      mkdirSync(dirPath, { recursive: true });
    }
    const filePath = resolve(dirPath, 'flow.json');
    if (existsSync(filePath)) {
      return; // 已存在则不覆盖
    }
    const data = defaultFlowData();
    // 首次创建（existsSync 守卫）、无并发读者，故不加锁，仅原子写；默认 revision:0
    atomicWriteFileSync(filePath, JSON.stringify(data, null, 2) + '\n');
  }

  /**
   * 内嵌数据（仅供测试使用）
   * 直接设置 flow 数据而不从文件加载
   */
  setData(data: FlowData): void {
    this.data = data;
    // 测试专用：注入数据视为「当前磁盘状态」，同步并发校验基线，避免后续 save 误判冲突
    this.loadedRevision = this.readDiskRevision();
  }

  // ═══ 流水线配置加载 ═══

  /**
   * 从 .openfeel/pipeline.yaml 加载流水线配置
   * 若文件不存在或解析失败，回退到内置默认值
   */
  private loadPipelineConfig(): void {
    const pipelinePath = resolve(this.projectPath, '.openfeel', 'pipeline.yaml');
    try {
      if (!existsSync(pipelinePath)) {
        this.pipelineConfig = this.getDefaultPipelineConfig();
        return;
      }
      const raw = readFileSync(pipelinePath, 'utf-8');
      const parsed = parseYaml(raw);
      this.pipelineConfig = PipelineConfigSchema.parse(parsed);
      // 可选快线表：独立容错解析（非法类型 → 忽略该键 + 告警，不 fail 整体配置；缺失/空对象 → 内置快线表）
      const fastRaw = (parsed as Record<string, unknown> | null)?.['fast_transitions'];
      if (fastRaw !== undefined) {
        const fastParsed = FastTransitionsSchema.safeParse(fastRaw);
        if (fastParsed.success) {
          // [REV-74-009 修订] 空对象 {} 等同缺失（空表使 fast 全链不可推进，无合法用途）→ 回落内置快线表
          this.fastTransitions = Object.keys(fastParsed.data).length > 0 ? fastParsed.data : null;
        } else {
          this.fastTransitions = null;
          console.warn(t('flow.manager.fastTransitionsInvalid', getCliLang(this.projectPath)));
        }
      }
    } catch {
      // 解析失败时回退到内置默认值
      this.pipelineConfig = this.getDefaultPipelineConfig();
    }
  }

  /**
   * 获取内置默认流水线配置（等价于硬编码常量 + 3 个 Bug 修复）
   * 当 pipeline.yaml 不存在或解析失败时使用。
   * @param mode 工作流模式；**无参 = full**（内置 full 表逐字等于历史现状，零回归既有消费点）；
   *             'fast' 返回快线表（FAST_TRANSITIONS 常量引用）。phases / checkpoint_mapping / phase_corrections 两模式共用。
   *             'general' 返回空转移表（无流水线；phases 仍 15 项）。
   */
  private getDefaultPipelineConfig(mode: WorkflowMode = 'full'): PipelineConfig {
    return {
      phases: [
        'plan_pending', 'plan_review', 'plan_passed',
        'scheme_pending', 'scheme_review', 'scheme_passed',
        'exec_running', 'review_pending', 'review_failed',
        'review_passed', 'test_pending', 'test_failed',
        'test_passed', 'archiving', 'done',
      ],
      transitions:
        mode === 'fast'
          ? FAST_TRANSITIONS
          : mode === 'general'
            ? {}                                   // general：无流水线（空表；phases 仍 15 项，不新增 phase）
            : {
              plan_pending: ['plan_review', 'plan_passed'],
              plan_review: ['plan_passed', 'plan_pending'],
              plan_passed: ['scheme_pending'],
              scheme_pending: ['scheme_review', 'scheme_passed'],
              scheme_review: ['scheme_passed', 'scheme_pending'],
              scheme_passed: ['exec_running'],
              exec_running: ['review_pending', 'scheme_pending'],       // BUG 修复：增加 scheme_pending
              review_pending: ['review_failed', 'review_passed'],
              review_failed: ['review_pending', 'scheme_pending'],      // BUG 修复：增加 scheme_pending
              review_passed: ['test_pending'],
              test_pending: ['test_failed', 'test_passed'],
              test_failed: ['test_pending', 'scheme_pending'],          // BUG 修复：增加 scheme_pending
              test_passed: ['archiving'],
              // 组合条件示例：审查通过 或 测试通过 任一即可推进到 archiving（多 Agent 并行场景，任一完成即推进）
              'review_passed|test_passed': ['archiving'],
              archiving: ['done'],
              done: [],
            },
      checkpoint_mapping: {
        plan: 'plan',
        scheme: 'scheme',
        exec: 'exec',
        review: 'review',
        test: 'test',
        archiving: 'archiving',   // 主用：使 archiving 阶段更新 checkpoint（T12）
        archive: 'archive',       // 历史键，兼容自定义 pipeline 中 phase 名为 archive 的场景
      },
      phase_corrections: {
        completed: 'done',
        finished: 'done',
        archived: 'done',
        pending: 'plan_pending',
      },
    };
  }
}

// ── 辅助函数 ──

/** 旧 agent 名 → 新名映射（读取兼容用；skill 名不在此列） */
const LEGACY_AGENT_NAME_MAP: Record<string, string> = {
  planner: 'openfeel-planner',
  schemer: 'openfeel-schemer',
  executor: 'openfeel-executor',
  reviewer: 'openfeel-reviewer',
  'feel-tester': 'openfeel-feel-tester',
  utility: 'openfeel-utility',
  vision: 'openfeel-vision',
  archiver: 'openfeel-archiver',
};

/**
 * 归一化 agent 名：旧名 → 新名（读取兼容 P5）。
 * 内部 toLowerCase() 归一大小写不一致（REV-304）。
 * 幂等：已是 openfeel-* 原样返回；feel / none / unknown / 非 agent 值（如 flow-manager）原样保留。
 */
export function normalizeAgentName(name: string): string {
  if (!name) {
    return name;
  }
  const key = name.trim().toLowerCase();
  // 已是新名（openfeel- 前缀）→ 原样返回，避免二次前缀化
  if (key.startsWith('openfeel-')) {
    return key;
  }
  return LEGACY_AGENT_NAME_MAP[key] ?? key;
}

/**
 * 转义正则元字符（供 status.md 字段名匹配使用）。
 */
function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 读取 status.md 中 `- **{key}**：{value}` 字段值（首个匹配）。
 * @param content status.md 全文
 * @param key 字段名（如「状态」）
 * @returns 字段值；未命中返回 null
 */
function readStatusFieldValue(content: string, key: string): string | null {
  const fieldRegex = new RegExp(
    `^-\\s*(?:\\*\\*)?${escapeRegex(key)}(?:\\*\\*)?[：:]\\s*(.*)$`,
    'm',
  );
  const m = content.match(fieldRegex);
  return m ? m[1] : null;
}

/**
 * 空模板标记与整段字面量正则（**单一来源**）：定义在 `src/core/plan/filled.ts`。
 * - `EMPTY_TEMPLATE_MARKER`：此处 re-export（见文件头 import 区）；
 * - `EMPTY_TEMPLATE_LINE_LITERAL_RE`：整段字面量语义，供下方 `isTemplateEmpty` 对整段 `.test()`。
 */
/** 模板是否仍含空模板标记（未填充；**整行锚定**，非子串） */
export function isTemplateEmpty(content: string): boolean {
  return EMPTY_TEMPLATE_LINE_LITERAL_RE.test(content);
}

/**
 * 判定 op 模板填充度（B3-1）。
 * - empty：仍含空模板标记 `- [ ] 待补充`（**整行锚定**，行内引用不误报）
 * - partial：已删除该标记但存在其它未勾选 `- [ ]`（行首 `[ \t]*` 锚定，口径与 empty 统一）
 * - filled：无未完成标记
 */
export function detectFillState(content: string): 'empty' | 'partial' | 'filled' {
  if (isTemplateEmpty(content)) {
    return 'empty';
  }
  if (/(?:^|\n)[ \t]*-\s*\[\s*\]/.test(content)) {
    return 'partial';
  }
  return 'filled';
}

/**
 * 粗粒度阶段状态枚举：status = phase 投影的可能取值 ∪ 初始值。
 * 供 `stage set --status` 值域校验复用（单一事实源，禁止在命令层硬编码）。
 * 注意：不含自由文本/历史相位值；`mapPhaseToStageStatus` 的 default 分支返回 currentStatus，
 * 但对外可写值域收敛为本集合（D-status 裁定）。
 */
export const STAGE_STATUS_VALUES = ['planned', 'coding', 'review_failed', 'review_passed', 'testing', 'archiving', 'done'] as const;

/**
 * 将 PipelinePhase 映射为 stage 状态
 * status 为 phase 的粗粒度投影，phase 为唯一事实源；
 * `review_passed` 恒映射 `'review_passed'`，中间相位不投影为终态。
 * @param phase 流水线阶段
 * @param currentStatus 当前 stage 状态（用于不做变更的 phase）
 * @returns stage 状态字符串
 */
export function mapPhaseToStageStatus(
  phase: PipelinePhase,
  currentStatus: string,
): string {
  switch (phase) {
    // v1.5.24 / REQ-048：粗粒度状态明确投影，避免 exec_running 长期显示 planned 误导读者
    case 'plan_pending':
    case 'plan_review':
    case 'plan_passed':
      return 'planned';
    case 'scheme_pending':
    case 'scheme_review':
    case 'scheme_passed':
    case 'exec_running':
    case 'review_pending':
      return 'coding';
    case 'test_pending':
    case 'test_failed':
      return 'testing';
    case 'review_failed':
      return 'review_failed';
    case 'review_passed':
      return 'review_passed';
    case 'test_passed':
      // status=done 是 phase=done 的专属状态：test_passed 映射为中间状态 testing，
      // 避免 autoRepairInconsistency 在 flow advance 时把 phase 误修正为 done，截断 test_passed→archiving 路径
      return 'testing';
    case 'archiving':
      // 归档阶段映射为中间状态 archiving，避免被 autoRepairInconsistency 误修正为 done
      return 'archiving';
    case 'done':
      return 'done';
    default:
      // 其他阶段保持 stage 当前状态不变
      return currentStatus;
  }
}
