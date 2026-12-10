/**
 * 派发回报契约单测（v1.8.0 / REQ-077 B3a）
 *
 * 契约：`closeDispatch` 要求 `closing.summary` **首行以判定词开头**
 * （`done:` / `failed:` / `blocked:`，或首词 done / failed / blocked / 完成 / 失败 / 阻塞）。
 * 不满足 → 拒绝且**零写盘**，并回传可直接粘贴的修复提示；满足后幂等语义不变。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  DISPATCH_LEDGER_REL_PATH,
  appendDispatch,
  closeDispatch,
  dispatchLedgerPath,
  isClosingSummaryCompliant,
} from '../../dsh/lib/adapters/dispatch-ledger.js';

/** 建一个最小项目目录（台账目录按需创建）。 */
function makeProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'openfeel-dispatch-report-'));
  mkdirSync(join(dir, '.openfeel', 'dev'), { recursive: true });
  return dir;
}

/** 记录一条派发，返回 dispatchId。 */
function record(projectPath: string, taskId: string): string {
  const result = appendDispatch(projectPath, {
    leadSessionId: 'session-test',
    stage: 'v1.8.0-stage-139',
    phase: 'exec_running',
    targetAgent: 'executor-test',
    role: 'executor',
    taskId,
    goal: `goal-${taskId}`,
  });
  return result.dispatchId;
}

/** 读台账原始文本（用于断言零写盘 / 幂等）。 */
function ledgerText(projectPath: string): string {
  return readFileSync(dispatchLedgerPath(projectPath), 'utf-8');
}

/** 读台账最后一行的 closing。 */
function lastClosing(projectPath: string): Record<string, any> {
  const lines = ledgerText(projectPath).trim().split(/\r?\n/);
  const record = JSON.parse(lines[lines.length - 1]);
  return record.closing;
}

describe('isClosingSummaryCompliant（首行判定词）', () => {
  it('英文判定词（冒号 / 空格 / 单词 / 大小写）→ true', () => {
    for (const summary of [
      'done: 已合并 abc123',
      'done 已合并 abc123',
      'done',
      'Failed - 4 项里 3 项红',
      'blocked: 等用户裁定',
      'DONE: ok',
    ]) {
      expect(isClosingSummaryCompliant(summary), summary).toBe(true);
    }
  });

  it('中文判定词 → true', () => {
    for (const summary of ['完成：已合并', '失败：测试红', '阻塞：缺依赖']) {
      expect(isClosingSummaryCompliant(summary), summary).toBe(true);
    }
  });

  it('自由文本 / 空串 / 非字符串 → false', () => {
    for (const summary of ['已合并 abc123', '', '   ', 'PASS：绿了']) {
      expect(isClosingSummaryCompliant(summary), summary).toBe(false);
    }
    // @ts-expect-error 故意传非法类型
    expect(isClosingSummaryCompliant(undefined)).toBe(false);
  });

  it('只看首行：首行合规即合规', () => {
    expect(isClosingSummaryCompliant('done: 第一行\n自由补充第二行')).toBe(true);
  });
});

describe('closeDispatch：summary 首行契约（REQ-077 B3a）', () => {
  let projectPath: string;

  beforeEach(() => {
    projectPath = makeProject();
  });

  afterEach(() => {
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('旧的自由文本 summary → 拒绝（summary_contract）且零写盘，并给出可粘贴提示', () => {
    const dispatchId = record(projectPath, 'T1');
    const before = ledgerText(projectPath);

    const result = closeDispatch(projectPath, dispatchId, {
      status: 'done',
      artifacts: ['a.ts'],
      summary: '已合并提交 abc123，验收全绿',
    });

    expect(result.ok).toBe(false);
    if (result.ok === false) {
      expect(result.code).toBe('summary_contract');
      expect(result.hint).toContain('done:');
      expect(result.hint).toContain('首行');
    }
    // 零写盘：台账逐字节不变
    expect(ledgerText(projectPath)).toBe(before);
    expect(JSON.parse(before.trim().split(/\r?\n/)[0]).closing).toBeUndefined();
  });

  it('空 summary 同样被拒（首行判定不能为空）', () => {
    const dispatchId = record(projectPath, 'T2');
    const result = closeDispatch(projectPath, dispatchId, { status: 'failed', summary: '' });
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.code).toBe('summary_contract');
  });

  it('补上 done: 前缀后通过，落盘 closing.summary 首行即判定词', () => {
    const dispatchId = record(projectPath, 'T3');
    const result = closeDispatch(projectPath, dispatchId, {
      status: 'done',
      artifacts: ['x.ts', 'y.ts'],
      summary: 'done: 已合并提交 abc123，4 项验收全绿',
    });

    expect(result.ok).toBe(true);
    if (result.ok === true) {
      expect(result.changed).toBe(true);
      expect(result.dispatchId).toBe(dispatchId);
    }
    const closing = lastClosing(projectPath);
    expect(closing.summary.startsWith('done:')).toBe(true);
    expect(closing.artifacts).toEqual(['x.ts', 'y.ts']);
    expect(closing.status).toBe('done');
  });

  it('failed 状态可用 failed: / 失败 前缀（中文同样合规）', () => {
    const id1 = record(projectPath, 'T4');
    expect(closeDispatch(projectPath, id1, { status: 'failed', summary: 'failed: 测试红' }).ok).toBe(true);
    const id2 = record(projectPath, 'T5');
    expect(closeDispatch(projectPath, id2, { status: 'done', summary: '完成：已合并' }).ok).toBe(true);
    const lines = ledgerText(projectPath).trim().split(/\r?\n/);
    expect(JSON.parse(lines[0]).closing.summary).toBe('failed: 测试红');
    expect(JSON.parse(lines[1]).closing.summary).toBe('完成：已合并');
  });

  it('重复 finish 同载荷（首行已合规）仍幂等 changed:false', () => {
    const dispatchId = record(projectPath, 'T6');
    const payload = { status: 'done' as const, artifacts: ['z.ts'], summary: 'done: 已合并' };
    expect(closeDispatch(projectPath, dispatchId, payload).ok).toBe(true);
    const before = ledgerText(projectPath);

    const second = closeDispatch(projectPath, dispatchId, payload);
    expect(second.ok).toBe(true);
    if (second.ok === true) expect(second.changed).toBe(false);
    // 幂等：ts / closing / closedAt 都不二次改写（台账逐字节不变）
    expect(ledgerText(projectPath)).toBe(before);
    expect(DISPATCH_LEDGER_REL_PATH).toBe('.openfeel/dev/dispatch.jsonl');
  });
});
