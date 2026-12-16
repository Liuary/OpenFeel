/**
 * `archive merge` 纯函数判定 — 分片形态校验 + 分片合并 + ID 冲突检测（REQ-087）
 *
 * 职责：把「把未发布分片并入目标分片」收敛成**纯计算**（不 IO、不加锁、不改入参）。
 * 命令层只做「归一 → 加载 → 严格读分片 → 调本函数 → 按结果出口」。
 *
 * 冲突检测顺序固定（可复现）：按 sources 传入顺序逐个源分片；每个源分片依次检查
 * stage ID（Object.keys 原序）→ requirement ID（数组原序）→ review ID（数组原序），
 * 与「目标 + 之前已接受源分片」的累计集合比对；命中第一个即返回。
 * 相同 ID 一律判冲突（不做「内容相同则去重」的宽松处理）。
 */
import type { StageData, ReviewItem, LogEntry } from '../flow-manager.js';
import type { RequirementData } from '../req/types.js';
import type { ArchiveCounts, ArchiveFile } from './archive-file.js';
import { ARCHIVE_SCHEMA_VERSION } from './archive-file.js';

/** 分片形态校验失败原因 */
export type ArchiveShardShapeIssue = 'not-object' | 'version-mismatch' | 'shape';

/** 分片形态校验结果 */
export type ValidateArchiveShardResult =
  | { ok: true; file: ArchiveFile }
  | { ok: false; issue: ArchiveShardShapeIssue };

/** 合并冲突（stage / requirement / review 三类，均属稳定错误码 ARCHIVE_ID_CONFLICT） */
export interface ArchiveMergeConflict {
  kind: 'stage' | 'requirement' | 'review';
  id: string;
  /** 冲突条目来自哪个源分片版本 */
  source: string;
  /** 合并目标版本 */
  into: string;
}

/** 合并输入：源分片（版本 + 已通过形态校验的文件） */
export interface ArchiveMergeSource {
  version: string;
  file: ArchiveFile;
}

/** 合并结果 */
export type MergeArchiveShardsResult =
  | { ok: true; file: ArchiveFile; counts: ArchiveCounts; added: ArchiveCounts }
  | { ok: false; conflict: ArchiveMergeConflict };

/** 普通对象判定（非 null 且非数组） */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 校验归档分片形态（纯函数，不注入默认值）。
 * - `parsed` 必须是普通对象（非 null / 非数组）→ 否则 `not-object`；
 * - `parsed.version === version` → 否则 `version-mismatch`；
 * - `stages` 必须是普通对象，`reviews` / `log` 必须是数组，`requirements` 缺省或必须为数组 → 否则 `shape`；
 * - `schemaVersion` / `archived_at` / `counts` 不作为损坏判据。
 */
export function validateArchiveShardShape(version: string, parsed: unknown): ValidateArchiveShardResult {
  if (!isPlainObject(parsed)) {
    return { ok: false, issue: 'not-object' };
  }
  if (parsed.version !== version) {
    return { ok: false, issue: 'version-mismatch' };
  }
  if (!isPlainObject(parsed.stages)) {
    return { ok: false, issue: 'shape' };
  }
  if (!Array.isArray(parsed.reviews) || !Array.isArray(parsed.log)) {
    return { ok: false, issue: 'shape' };
  }
  if (parsed.requirements !== undefined && !Array.isArray(parsed.requirements)) {
    return { ok: false, issue: 'shape' };
  }
  return { ok: true, file: parsed as unknown as ArchiveFile };
}

/** 取需求数组（缺省 → 空数组） */
function requirementsOf(file: ArchiveFile): RequirementData[] {
  return Array.isArray(file.requirements) ? file.requirements : [];
}

/**
 * 合并多个已归档分片到目标分片（纯函数）。
 *
 * 合并顺序：
 * - `stages`：目标键在前，源分片按传入顺序追加（保留历史 stage 键名不改写）；
 * - `requirements` / `reviews` / `log`：「目标原数组 + 各源原数组」顺序拼接；
 * - `counts` 按合并后实际长度重算（键序 `stages, reviews, log, requirements`）；
 * - `archived_at` 保留目标非空字符串；缺失时用 `now`（缺省当前时间）回退；
 * - 保留目标顶层未知键；`requirements` 恒输出数组。
 */
export function mergeArchiveShards(input: {
  into: string;
  target: ArchiveFile;
  sources: ArchiveMergeSource[];
  /** 回退时间（可选；缺省 new Date().toISOString()） */
  now?: string;
}): MergeArchiveShardsResult {
  const { into, target, sources } = input;

  // 累计已占用 ID 集合（目标 + 之前已接受源分片）
  const stageIds = new Set<string>(Object.keys(target.stages));
  const reqIds = new Set<string>(
    requirementsOf(target)
      .map((req) => req?.id)
      .filter((id): id is string => typeof id === 'string'),
  );
  const reviewIds = new Set<string>(
    target.reviews
      .map((review) => review?.id)
      .filter((id): id is string => typeof id === 'string'),
  );

  for (const source of sources) {
    const file = source.file;
    const stages = file.stages;
    // ① stage ID（Object.keys 原序）
    for (const id of Object.keys(stages)) {
      if (stageIds.has(id)) {
        return { ok: false, conflict: { kind: 'stage', id, source: source.version, into } };
      }
    }
    // ② requirement ID（数组原序）
    const reqs = requirementsOf(file);
    for (const req of reqs) {
      const id = req?.id;
      if (typeof id === 'string' && reqIds.has(id)) {
        return { ok: false, conflict: { kind: 'requirement', id, source: source.version, into } };
      }
    }
    // ③ review ID（数组原序）
    for (const review of file.reviews) {
      const id = review?.id;
      if (typeof id === 'string' && reviewIds.has(id)) {
        return { ok: false, conflict: { kind: 'review', id, source: source.version, into } };
      }
    }
    // 接受该源分片：并入累计集合
    for (const id of Object.keys(stages)) stageIds.add(id);
    for (const req of reqs) {
      if (typeof req?.id === 'string') reqIds.add(req.id);
    }
    for (const review of file.reviews) {
      if (typeof review?.id === 'string') reviewIds.add(review.id);
    }
  }

  // 合并数据（不修改入参）
  const stages: Record<string, StageData> = { ...target.stages };
  const requirements: RequirementData[] = [...requirementsOf(target)];
  const reviews: ReviewItem[] = [...target.reviews];
  const log: LogEntry[] = [...target.log];
  const added = { stages: 0, reviews: 0, log: 0, requirements: 0 };

  for (const source of sources) {
    const file = source.file;
    const sourceStages = file.stages;
    const sourceReqs = requirementsOf(file);
    for (const id of Object.keys(sourceStages)) {
      stages[id] = sourceStages[id];
    }
    requirements.push(...sourceReqs);
    reviews.push(...file.reviews);
    log.push(...file.log);
    added.stages += Object.keys(sourceStages).length;
    added.requirements += sourceReqs.length;
    added.reviews += file.reviews.length;
    added.log += file.log.length;
  }

  const counts: ArchiveCounts = {
    stages: Object.keys(stages).length,
    reviews: reviews.length,
    log: log.length,
    requirements: requirements.length,
  };

  const archivedAt =
    typeof target.archived_at === 'string' && target.archived_at !== ''
      ? target.archived_at
      : input.now ?? new Date().toISOString();

  const file: ArchiveFile = {
    ...target,
    schemaVersion: ARCHIVE_SCHEMA_VERSION,
    version: into,
    archived_at: archivedAt,
    stages,
    reviews,
    log,
    requirements,
    counts,
  };

  return {
    ok: true,
    file,
    counts,
    added: { stages: added.stages, reviews: added.reviews, log: added.log, requirements: added.requirements },
  };
}
