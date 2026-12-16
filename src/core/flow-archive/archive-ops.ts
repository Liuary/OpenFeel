/**
 * 归档读写原语与索引管理 — 归档引擎的 IO 层
 * 职责：归档文件路径单点 / 写盘（独立锁 flow-archive + 原子写）/ 读取（宽容） / 列举 / meta.archived_versions 管理（纯内存）
 *       + pipeline 处置（纯内存）。
 * 写盘与锁复用 src/core/fs/ 工具层（原子写模式 + 建议性文件锁模式）；
 * 归档锁名 `flow-archive` 与 flow 锁**不嵌套**（裁定 P；核验 A19）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFileSync } from '../fs/atomic-write.js';
import { withFileLock, projectLockPath } from '../fs/file-lock.js';
import { versionOfStageId } from './grouping.js';
import type { FlowData, MetaPhase } from '../flow-manager.js';
import { REQ_ID_PATTERN, type RequirementData } from '../req/types.js';
import type { ArchiveFile } from './archive-file.js';
import { validateArchiveShardShape, type ArchiveShardShapeIssue } from './archive-merge.js';

/** 归档写盘锁名（独立于 flow 锁；锁文件落 .openfeel/tmp/locks/flow-archive.lock） */
const ARCHIVE_LOCK_NAME = 'flow-archive';

/** 归档目录：{projectPath}/.openfeel/flow-archive（Q2 定稿：不纳入 WORKSPACE_DIRS，按需 mkdir 幂等创建） */
export function getArchiveDir(projectPath: string): string {
  return join(projectPath, '.openfeel', 'flow-archive');
}

/**
 * 归档文件路径：{archiveDir}/{version}.json（路径单点）。
 *
 * ⚠️ 仅接受**已校验**的版本字符串（经 `isValidArchiveVersion`，REV-78-011）：
 * 本函数只做拼接、不做合法性/路径穿越校验；调用方须先走 `isValidArchiveVersion`
 * 或使用上游已校验入口（`writeArchiveFile` / `readArchiveFile` / `listArchiveVersions`）。
 */
export function getArchiveFilePath(projectPath: string, version: string): string {
  return join(getArchiveDir(projectPath), `${version}.json`);
}

/**
 * 版本字符串合法性（探针法复用 parseStageId，禁自写正则）：
 * `${s}-stage-00` 可被 parseStageId 解析且版本段恒等 → 合法；空串/含路径分隔符/非版本形态 → 非法。
 *
 * 导出版（原私有版本校验函数重命名并导出），供命令层复用——REV-79-004。
 */
export function isValidArchiveVersion(s: string): boolean {
  if (s.length === 0) {
    return false;
  }
  return versionOfStageId(`${s}-stage-00`) === s;
}

/**
 * 版本号归一（输入前缀兼容）：trim → 去单个前导 `v`（如有）→ 补 `v` → 经 `isValidArchiveVersion` 校验。
 * 归一方向恒为「去 v 再加 v」：引擎键恒带 `v`（与 `versionOfStageId` 输出同形态；REV-79-004）。
 * **禁**复用 `normalizeVersion`（`src/core/plan/roadmap.ts:17`，方向相反：去 `v`）。
 *
 * 错误路径返回 null 的触发条件：空串 / 探针校验失败（非 vX.Y[.Z] 形态、含路径分隔符等）。
 */
export function normalizeArchiveVersion(input: string): string | null {
  const trimmed = input.trim();
  // 去单个前导 v（如 `vv1.1.7` 去后剩 `v1.1.7`，仍带 v → 校验失败 → null，防双前缀）
  const body = trimmed.startsWith('v') ? trimmed.slice(1) : trimmed;
  const candidate = `v${body}`;
  return isValidArchiveVersion(candidate) ? candidate : null;
}

/**
 * 写归档文件（覆盖写 = 同版本幂等；backup:false，D8 定稿）。
 * 独立锁 `flow-archive` 内原子写（同目录 temp + fsync + rename）；目录按需 mkdir（幂等）。
 * @throws 版本字符串非法（路径穿越防御，D9）或写盘失败
 */
export function writeArchiveFile(projectPath: string, file: ArchiveFile): void {
  if (!isValidArchiveVersion(file.version)) {
    // 破坏性写路径默认拒绝：非法版本（含路径分隔符/非版本形态）零写盘
    throw new Error(`归档版本非法：${file.version}`);
  }
  const filePath = getArchiveFilePath(projectPath, file.version);
  mkdirSync(getArchiveDir(projectPath), { recursive: true });
  const lockPath = projectLockPath(projectPath, ARCHIVE_LOCK_NAME);
  withFileLock(lockPath, () => {
    atomicWriteFileSync(filePath, JSON.stringify(file, null, 2) + '\n', { backup: false });
  });
}

/**
 * 删除归档文件（v1.6.7 / REQ-078；与 `writeArchiveFile` **同锁同路径单点**）。
 *
 * 事务位置由调用方保证：命令层**先** `save()`（索引移除 + 审计落盘）**后**调本函数，
 * 删除失败时 flow.json 已收敛，重跑幂等。
 * @returns 是否真的删除了文件（false = 文件本就不存在，视为已收敛）
 * @throws 版本字符串非法（路径穿越防御，零删除）或删除失败
 */
export function deleteArchiveFile(projectPath: string, version: string): boolean {
  if (!isValidArchiveVersion(version)) {
    // 破坏性删路径默认拒绝：非法版本（含路径分隔符/非版本形态）零删除
    throw new Error(`归档版本非法：${version}`);
  }
  const filePath = getArchiveFilePath(projectPath, version);
  if (!existsSync(filePath)) {
    return false; // 幂等：已不存在（孤儿索引 / 上一次重跑已收尾）
  }
  const lockPath = projectLockPath(projectPath, ARCHIVE_LOCK_NAME);
  let removed = false;
  withFileLock(lockPath, () => {
    if (!existsSync(filePath)) {
      return; // 锁内复查：并发删除者已收尾
    }
    unlinkSync(filePath);
    removed = true;
  });
  return removed;
}

/**
 * 列举已归档版本（目录扫描 + 文件名合法校验）。
 * 目录不存在 → []；仅收 `{version}.json` 且 version 通过 isValidArchiveVersion 者；返回字典序排序（非语义版本序）。
 */
export function listArchiveVersions(projectPath: string): string[] {
  const dir = getArchiveDir(projectPath);
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length))
    .filter((stem) => isValidArchiveVersion(stem))
    .sort();
}

/**
 * 读取归档文件。
 * 缺失 / 损坏（JSON 解析失败）/ 非法版本（路径穿越防御）/ 内容非对象 → null（不抛）；
 * 未知键保留（不重建对象）；缺 counts → 按实际长度回填（读时计算，不写盘）。
 */
export function readArchiveFile(projectPath: string, version: string): ArchiveFile | null {
  if (!isValidArchiveVersion(version)) {
    return null; // 读侧宽容：非法版本不抛，视同不可读
  }
  const filePath = getArchiveFilePath(projectPath, version);
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    const raw = readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as unknown;
    // 合法 JSON 但非对象（null / 数组 / 数字 / 字符串）→ 视同损坏（契约：缺失/损坏/非法 → null，REV-78-012）
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return withCountsFallback(parsed as ArchiveFile);
  } catch {
    // 损坏（解析失败）：返回 null 不崩溃（读侧宽容；kb 读侧分类范式）
    return null;
  }
}

/**
 * 读侧宽容：计数齐全则原样返回；否则按实际长度回填（读时计算，不写盘）。
 * `counts.requirements` 为 v1.5.8 / REQ-030 追加键——老归档文件（无 `requirements` 段）保持
 * 「无该键」形态，**不注入**（读侧视同 0）；含需求段但缺计数时按实际长度回填。
 */
function withCountsFallback(file: ArchiveFile): ArchiveFile {
  const counts = file.counts;
  const requirements = Array.isArray(file.requirements) ? file.requirements : undefined;
  const countsComplete = !!counts
    && typeof counts.stages === 'number'
    && typeof counts.reviews === 'number'
    && typeof counts.log === 'number'
    && (typeof counts.requirements === 'number' || requirements === undefined);
  if (countsComplete) {
    return file;
  }
  const stages = file.stages ?? {};
  const reviews = file.reviews ?? [];
  const log = file.log ?? [];
  return {
    ...file,
    stages,
    reviews,
    log,
    ...(requirements === undefined ? {} : { requirements }),
    counts: {
      stages: Object.keys(stages).length,
      reviews: reviews.length,
      log: log.length,
      ...(requirements === undefined ? {} : { requirements: requirements.length }),
    },
  };
}

/** 严格读结果（REQ-087）：缺失与损坏可区分；损坏附带原因（供命令层 detail 使用） */
export type ArchiveShardStrictReadResult =
  | { status: 'ok'; file: ArchiveFile }
  | { status: 'missing' }
  | { status: 'corrupt'; issue: 'parse' | ArchiveShardShapeIssue };

/**
 * 严格读取归档分片（REQ-087；`archive merge` 专用，既有宽容读原语行为零改）。
 * - 版本非法（防御）或文件不存在 → `missing`；
 * - 读文件 / JSON.parse 抛错，或形态校验失败 → `corrupt`；
 * - 合法 → `ok` + 原始 `file`（**不**经 `withCountsFallback` 注入默认结构）。
 */
export function readArchiveShardStrict(projectPath: string, version: string): ArchiveShardStrictReadResult {
  if (!isValidArchiveVersion(version)) {
    return { status: 'missing' };
  }
  const filePath = getArchiveFilePath(projectPath, version);
  if (!existsSync(filePath)) {
    return { status: 'missing' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as unknown;
  } catch {
    return { status: 'corrupt', issue: 'parse' };
  }
  const shape = validateArchiveShardShape(version, parsed);
  if (!shape.ok) {
    return { status: 'corrupt', issue: shape.issue };
  }
  return { status: 'ok', file: shape.file };
}

/**
 * 读取已归档版本索引（快照副本，防外部改内存；缺失/非数组 → []）。
 */
export function getArchivedVersions(data: FlowData): string[] {
  const list = data.meta?.archived_versions;
  return Array.isArray(list) ? [...list] : [];
}

/** 已归档需求命中（读侧；`file` 为所属归档文件快照，供 show 派生阶段/父子） */
export interface ArchivedRequirementHit {
  /** 所属归档版本前缀（如 `v1.5.8`） */
  version: string;
  /** 所属归档文件（读侧宽容；`requirements` 可能缺省） */
  file: ArchiveFile;
  /** 命中的需求条目（归档文件原文引用） */
  requirement: RequirementData;
}

/**
 * 列举全部归档文件中的需求（只读；v1.5.8 / REQ-030）。
 * 版本序 = `listArchiveVersions`（字典序）；文件内保持声明序；损坏 / 非法文件静默跳过。
 * 老归档文件（无 `requirements` 键）→ 不产生条目。
 */
export function listArchivedRequirements(projectPath: string): Array<{ version: string; requirement: RequirementData }> {
  const out: Array<{ version: string; requirement: RequirementData }> = [];
  for (const version of listArchiveVersions(projectPath)) {
    const file = readArchiveFile(projectPath, version);
    const rows = Array.isArray(file?.requirements) ? file.requirements : [];
    for (const requirement of rows) {
      if (requirement && typeof requirement.id === 'string') {
        out.push({ version, requirement });
      }
    }
  }
  return out;
}

/**
 * 按 ID 查找已归档需求（只读；版本字典序首个命中）。
 * 命中返回 `{version, file, requirement}`；未命中 / 归档目录缺失 / 文件损坏 → null。
 */
export function findArchivedRequirement(projectPath: string, id: string): ArchivedRequirementHit | null {
  if (typeof id !== 'string' || id === '') {
    return null;
  }
  for (const version of listArchiveVersions(projectPath)) {
    const file = readArchiveFile(projectPath, version);
    if (!file) { continue; }
    const requirement = (Array.isArray(file.requirements) ? file.requirements : []).find((r) => r?.id === id);
    if (requirement) {
      return { version, file, requirement };
    }
  }
  return null;
}

/**
 * 需求条目列表中的最大序号（纯函数；空集 / 异常 id → 0）。
 *
 * 用途（v1.5.17）：需求 ID 的单调性由 `meta.last_req_seq` 维持，但**归档移走条目时该计数器
 * 不会前进**（历史缺陷：v1.5.8 归档 REQ-025~030 后计数器仍停在 24，后续新建即复用 ID）。
 * 写侧（`flow archive`）与读侧（`req add` / `req split`）都用本函数求「被归档/已归档」的最大号。
 */
export function maxRequirementSeq(requirements: RequirementData[] | undefined): number {
  let max = 0;
  for (const req of Array.isArray(requirements) ? requirements : []) {
    const m = REQ_ID_PATTERN.exec(typeof req?.id === 'string' ? req.id : '');
    if (!m) {
      continue;
    }
    const n = Number.parseInt(m[1], 10);
    if (Number.isFinite(n) && n > max) {
      max = n;
    }
  }
  return max;
}

/**
 * 已归档需求的最大序号（只读；v1.5.17 存量修补）。
 * 供命令层在分配新需求 ID 前把归档最大号并入下限；读侧宽容：归档目录缺失 / 文件损坏 → 0。
 */
export function archivedRequirementMaxSeq(projectPath: string): number {
  return maxRequirementSeq(listArchivedRequirements(projectPath).map((hit) => hit.requirement));
}

/**
 * 追加已归档版本（幂等去重；**纯内存**，不写盘——持久化由命令层 save() 承担）。
 * @returns 是否新增（false = 已存在，no-op 不追加）
 */
export function addArchivedVersion(data: FlowData, version: string): boolean {
  if (!data.meta) {
    // 防御：缺 meta 的存量/损坏数据（与 save() 的 ??= 兜底同字面量）
    data.meta = { version: '1.0', project: '', updated: '', revision: 0 };
  }
  const existing = getArchivedVersions(data);
  if (existing.includes(version)) {
    return false; // 幂等：重复登记不追加
  }
  data.meta.archived_versions = [...existing, version];
  return true;
}

/**
 * 移除已归档版本（v1.6.7 / REQ-078；与 `addArchivedVersion` 对称，**纯内存**，不写盘）。
 *
 * 语义：仅从 `meta.archived_versions` 过滤掉该版本；键**保留为空数组**（既有键/键序只增不改，
 * 不移除 `archived_versions` 键）。`meta` 缺失 → 不注入（返回 false）。
 * @returns 是否真的移除了条目（false = 未登记，no-op）
 */
export function removeArchivedVersion(data: FlowData, version: string): boolean {
  if (!data.meta) {
    return false; // 防御：缺 meta 的存量/损坏数据不改结构（与 add 的补齐策略不同——删除不注入）
  }
  const existing = getArchivedVersions(data);
  if (!existing.includes(version)) {
    return false; // 幂等：未登记（孤儿分片）不产生变更
  }
  data.meta.archived_versions = existing.filter((v) => v !== version);
  return true;
}

/**
 * 归档后 pipeline 处置（**纯内存**，不 IO；save 由调用方统一（裁定 P））。
 *
 * 前置条件：须在 stages 移除**之后**调用（phase 按归档后活跃集重算）。
 * - `pipeline.current.stage` 属被归档版本 → 置空 `{ stage: '', op: '' }`（currentCleared = true）。
 * - `pipeline.phase` 按活跃集重算：非空且全部 done → `'done'`，否则 `'active'`
 *   （**空集 → active**，与 `flow-manager.ts:1495-1496` 空集守卫同效；REV-79-005）。
 *
 * @returns currentCleared = current 是否命中被归档版本；phase = 处置后的 pipeline.phase
 */
export function applyArchivePipelineDisposition(
  data: FlowData,
  version: string,
): { currentCleared: boolean; phase: MetaPhase } {
  const current = data.pipeline?.current;
  // 命中被归档版本 → 置空 current（stage 与 op 同清；versionOfStageId('') === null 故空串永不命中）
  const currentCleared = !!current && versionOfStageId(current.stage) === version;
  if (currentCleared && data.pipeline) {
    data.pipeline.current = { stage: '', op: '' };
  }
  // 宏观 done 判定（空集守卫：无阶段视为非全 done → active）
  const allDone = Object.keys(data.stages).length > 0
    && Object.values(data.stages).every((s) => s.phase === 'done');
  data.pipeline.phase = allDone ? 'done' : 'active';
  return { currentCleared, phase: data.pipeline.phase };
}
