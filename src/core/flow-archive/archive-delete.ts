/**
 * `archive delete` 判定 — 归档分片删除前的四类硬拒绝 + 需求软门（v1.6.7 / REQ-078）
 *
 * 职责：把「这个已归档版本能不能删」收敛成一个**纯函数**（不 IO、不改入参），
 * 命令层只做「归一 → 确认 → 加载 → 读分片 → 调本函数 → 按 reason 出口」。
 *
 * 判定顺序**固定**（先拒绝成本最低的，且保证「分片读不出时不做内容判定」）：
 *   1. `ARCHIVE_NOT_FOUND`      —— 分片缺失 / 不可解析（损坏与缺失同码，损坏清理另立需求）
 *   2. `ARCHIVE_STAGE_ACTIVE`   —— 该版本在活跃 `data.stages` 里仍有阶段（不是已归档版本）
 *   3. `ARCHIVE_STAGE_UNFINISHED` —— 分片内仍有非 `done` 阶段
 *   4. `ARCHIVE_BLOCKING_REVIEW`  —— 分片内仍有 blocking open 审查（全仓唯一谓词 `isBlockingOpenReview`）
 *   5. `requirements_present`   —— 分片含已归档需求且未 `--force`（**软门**，不属四码）
 *
 * 边界：本文件不读盘、不写盘、不加锁；错误码常量归 `src/core/errors.ts`，拒绝文案归 i18n。
 */
import type { FlowData } from '../flow-manager.js';
import type { ArchiveFile } from './archive-file.js';
import { isBlockingOpenReview, listArchivableCandidates } from './grouping.js';

/** 删除拒绝原因（四类硬拒绝码 + 需求软门；`null` = 允许删除） */
export type ArchiveDeleteReason =
  | 'ARCHIVE_NOT_FOUND'
  | 'ARCHIVE_STAGE_ACTIVE'
  | 'ARCHIVE_STAGE_UNFINISHED'
  | 'ARCHIVE_BLOCKING_REVIEW'
  | 'requirements_present';

/** 判定结果（requirements 恒为分片内需求数，供软门文案与审计日志共用） */
export interface ArchiveDeleteVerdict {
  /** 拒绝原因；`null` = 可以删除 */
  reason: ArchiveDeleteReason | null;
  /** 分片内随版本归档的需求条数（无分片 / 无需求段 → 0） */
  requirements: number;
}

/**
 * 评估一次删除（纯函数）。
 * @param data 当前活跃 flow 数据（用于「该版本仍在活跃集」判定）
 * @param file 目标归档分片（`null` = 缺失或不可解析）
 * @param version 已归一的版本号（`vX.Y[.Z]`）
 * @param options.force 需求软门放行位（true = 含需求也允许删除）
 */
export function evaluateArchiveDelete(
  data: FlowData,
  file: ArchiveFile | null,
  version: string,
  options: { force?: boolean } = {},
): ArchiveDeleteVerdict {
  // ① 分片缺失 / 不可解析：读不出内容就**不做**后续内容判定
  if (!file) {
    return { reason: 'ARCHIVE_NOT_FOUND', requirements: 0 };
  }

  const requirements = Array.isArray(file.requirements) ? file.requirements.length : 0;

  // ② 该版本仍在活跃 flow.json（有阶段）→ 不是「已归档版本」，删分片会留下两套数据
  if (listArchivableCandidates(data).some((candidate) => candidate.version === version)) {
    return { reason: 'ARCHIVE_STAGE_ACTIVE', requirements };
  }

  // ③ 分片内仍有未完成阶段（phase !== 'done'）→ 归档不完整，先修归档再删
  if (Object.values(file.stages ?? {}).some((stage) => stage.phase !== 'done')) {
    return { reason: 'ARCHIVE_STAGE_UNFINISHED', requirements };
  }

  // ④ 分片内仍有阻塞 open 审查（blocking 缺省 = 阻塞）
  if ((file.reviews ?? []).some(isBlockingOpenReview)) {
    return { reason: 'ARCHIVE_BLOCKING_REVIEW', requirements };
  }

  // ⑤ 软门：分片含已归档需求，缺 --force 时拒绝（不丢需求数据）
  if (requirements > 0 && options.force !== true) {
    return { reason: 'requirements_present', requirements };
  }

  return { reason: null, requirements };
}
