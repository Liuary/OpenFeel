/**
 * 验证证据可重放（v1.8.0 / REQ-076 B2）—— `runVerificationCommand` + `recordRequirementVerification`
 * 三字段矩阵。
 *
 * 覆盖：
 * - 退出码透传（0 / 非 0）；`--command` 的可用性依赖这里；
 * - digest 稳定性（同输出同摘要）、不同输出不同摘要、只取最后 8KB；
 * - 超时命中（`timeoutMs` 覆盖；默认 15 分钟不适合单测）；
 * - 记录层三字段（`command` / `exitCode` / `digest`）合法 / 非法矩阵，非法零变更。
 *
 * 隔离：纯内存 FlowData + 临时目录执行命令；不触真实 `.openfeel`。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  digestVerificationOutput,
  runVerificationCommand,
  VERIFY_DIGEST_PATTERN,
  VERIFY_OUTPUT_TAIL_BYTES,
} from '../../src/core/req/verify-run.js';
import { recordRequirementVerification } from '../../src/core/req/requirement-ops.js';
import type { FlowData } from '../../src/core/flow-manager.js';
import type { RequirementData } from '../../src/core/req/types.js';

/** 当前 Node 可执行文件的 shell 命令（引号包裹，兼容路径含空格） */
function nodeCmd(code: string): string {
  return `"${process.execPath}" -e "${code}"`;
}

const GOOD_DIGEST = `sha256:${'a'.repeat(64)}`;

function makeData(status: RequirementData['status'] = 'in_progress'): FlowData {
  return {
    meta: { version: '1.0', project: 'T', updated: '2026-11-17T00:00:00.000Z' },
    pipeline: { phase: 'active', current: { stage: '', op: '' }, retry: 0 },
    stages: {},
    reviews: [],
    requirements: [{
      id: 'REQ-001',
      title: '样本需求',
      status,
      created_at: '2026-11-17T00:00:00.000Z',
      updated_at: '2026-11-17T00:00:00.000Z',
    } as RequirementData],
    log: [],
  } as unknown as FlowData;
}

describe('v1.8.0 / REQ-076 B2：runVerificationCommand', () => {
  let dir = '';

  afterEach(async () => {
    if (dir !== '') {
      // 超时用例的 shell 被 kill 后 Node 子进程可能仍短暂持有 cwd → Windows 上 rm 会 EPERM；
      // 重试几轮（最多 ~2s）等子进程退出，避免把清理失败误报成断言失败。
      for (let i = 0; i < 20; i += 1) {
        try {
          rmSync(dir, { recursive: true, force: true });
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      dir = '';
    }
  });

  it('exit 0 → exitCode 0 + sha256 摘要 + 输出尾部；timedOut=false', () => {
    dir = mkdtempSync(join(tmpdir(), 'openfeel-verify-run-'));
    const run = runVerificationCommand(dir, nodeCmd("process.stdout.write('stable-output')"));
    expect(run.exitCode).toBe(0);
    expect(run.digest).toMatch(VERIFY_DIGEST_PATTERN);
    expect(run.stdoutTail).toContain('stable-output');
    expect(run.durationMs).toBeGreaterThanOrEqual(0);
    expect(run.timedOut).toBe(false);
  });

  it('非 0 退出码原样透传（拒记 pass 的依据）', () => {
    dir = mkdtempSync(join(tmpdir(), 'openfeel-verify-run-'));
    const run = runVerificationCommand(dir, nodeCmd('process.exit(3)'));
    expect(run.exitCode).toBe(3);
    expect(run.timedOut).toBe(false);
  });

  it('digest 稳定：同输出同摘要；不同输出不同摘要；只取最后 8KB', () => {
    dir = mkdtempSync(join(tmpdir(), 'openfeel-verify-run-'));
    const cmd = nodeCmd("process.stdout.write('same-digest')");
    const a = runVerificationCommand(dir, cmd);
    const b = runVerificationCommand(dir, cmd);
    expect(a.digest).toBe(b.digest);

    const c = runVerificationCommand(dir, nodeCmd("process.stdout.write('other-digest')"));
    expect(c.digest).not.toBe(a.digest);

    // 尾部语义：前缀不同但最后 8KB 相同 → 摘要相同（巨大输出不撑大记录）
    const tail = 'T'.repeat(VERIFY_OUTPUT_TAIL_BYTES + 64);
    const prefixA = 'a'.repeat(100);
    const prefixB = 'b'.repeat(100);
    expect(digestVerificationOutput(prefixA + tail)).toBe(digestVerificationOutput(prefixB + tail));
    expect(digestVerificationOutput(prefixA + tail)).not.toBe(digestVerificationOutput(prefixA + 'U'.repeat(VERIFY_OUTPUT_TAIL_BYTES + 64)));
  });

  it('超时 → timedOut=true 且 exitCode 非 0（证据不可视为通过）', () => {
    dir = mkdtempSync(join(tmpdir(), 'openfeel-verify-run-'));
    const run = runVerificationCommand(dir, nodeCmd('setTimeout(() => {}, 800)'), { timeoutMs: 150 });
    expect(run.timedOut).toBe(true);
    expect(run.exitCode).not.toBe(0);
    expect(run.digest).toMatch(VERIFY_DIGEST_PATTERN);
  });

  it('空命令 → 抛错（编程错误；CLI 层已先按 invalid_field 拒绝）', () => {
    dir = mkdtempSync(join(tmpdir(), 'openfeel-verify-run-'));
    expect(() => runVerificationCommand(dir, '   ')).toThrow(/不能为空/);
  });
});

describe('v1.8.0 / REQ-076 B2：recordRequirementVerification 三字段矩阵', () => {
  it('合法三字段 → 写入记录并进审计（不进 done 门）', () => {
    const data = makeData();
    const r = recordRequirementVerification(data, 'REQ-001', {
      result: 'pass', kind: 'test', by: 'tester', note: 'vitest 全绿',
      command: 'npx vitest run', exitCode: 0, digest: GOOD_DIGEST,
    });
    expect(r).toEqual({ ok: true, changed: true });
    const record = data.requirements![0].verification!;
    expect(record).toMatchObject({
      result: 'pass', kind: 'test', by: 'tester', note: 'vitest 全绿',
      command: 'npx vitest run', exitCode: 0, digest: GOOD_DIGEST,
    });
    const entry = data.log.find((e) => e.action === 'requirement_verification')!;
    expect(entry.detail).toMatchObject({
      id: 'REQ-001', command: 'npx vitest run', exitCode: 0, digest: GOOD_DIGEST,
    });
  });

  it('不传三字段 → 旧记录形态（不注入 command/exitCode/digest 键）', () => {
    const data = makeData();
    expect(recordRequirementVerification(data, 'REQ-001', {
      result: 'pass', kind: 'manual', by: 'tester', note: '手测',
    }).ok).toBe(true);
    const record = data.requirements![0].verification!;
    expect('command' in record).toBe(false);
    expect('exitCode' in record).toBe(false);
    expect('digest' in record).toBe(false);
  });

  it('非法矩阵 → invalid_field 且零变更（三字段同进同出）', () => {
    const cases: Array<Record<string, unknown>> = [
      { command: 'npx vitest run', exitCode: 0 },                                  // 缺 digest
      { command: 'npx vitest run', digest: GOOD_DIGEST },                           // 缺 exitCode
      { exitCode: 0, digest: GOOD_DIGEST },                                         // 缺 command
      { command: '   ', exitCode: 0, digest: GOOD_DIGEST },                         // 空命令
      { command: 'npx vitest run', exitCode: 1.5, digest: GOOD_DIGEST },            // 非整数
      { command: 'npx vitest run', exitCode: 0, digest: 'sha256:xyz' },             // 格式错
      { command: 'npx vitest run', exitCode: 0, digest: `${'a'.repeat(64)}` },      // 缺前缀
    ];
    for (const patch of cases) {
      const data = makeData();
      const before = JSON.stringify(data.requirements);
      const r = recordRequirementVerification(data, 'REQ-001', {
        result: 'pass', kind: 'test', by: 'tester', note: 'n',
        ...patch,
      } as never);
      expect(r).toEqual({ ok: false, code: 'invalid_field' });
      expect(JSON.stringify(data.requirements)).toBe(before);
      expect(data.log).toHaveLength(0);
    }
  });
});
