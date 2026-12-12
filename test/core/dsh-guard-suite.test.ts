/**
 * DSH 写入门禁套件守护（v1.8.0 / REQ-080 T5）
 *
 * 为什么需要：`dsh/test/guard.js` 是纯 Node 脚本（`node dsh/test/guard.js`），
 * `npx vitest run` **不会**跑到它。REQ-080 的第 4 类审计回归正是在「复核只跑 vitest」
 * 的路径下被漏掉的（5 条既有安全断言红了整整一个批次）。
 *
 * 契约：跑 `node dsh/test/guard.js`，断言
 * - exit 0（断言失败时该脚本以 1 退出）；
 * - 尾部 `通过 X / Y` 的 X === Y（防止「未跑到的用例」被当成通过）；
 * - Y 不为 0（防止解析失败时空转通过）。
 *
 * 代价：全量约 40s → 单测超时放宽到 120s（不 skip；Linux CI 首跑若露平台差异按修套件处理）。
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const REPO_ROOT = process.cwd();
const SUITE = join(REPO_ROOT, 'dsh', 'test', 'guard.js');

describe('dsh/test/guard.js 套件（REQ-080 守护）', () => {
  it('node dsh/test/guard.js → exit 0 且 通过 X / Y 的 X === Y', () => {
    const result = spawnSync(process.execPath, [SUITE], {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
      maxBuffer: 32 * 1024 * 1024,
      // 冒烟环境不放宽超时；这里只保护子进程本身（vitest 侧另有 120s）。
      timeout: 110_000,
    });
    expect(result.error, String(result.error ?? '')).toBeUndefined();
    const stdout = String(result.stdout ?? '');
    const stderr = String(result.stderr ?? '');
    // 尾部汇总行：`通过 203 / 203`
    const match = /通过\s+(\d+)\s*\/\s*(\d+)/.exec(stdout);
    expect(match, `缺少「通过 X / Y」汇总行：\n${stdout.slice(-2000)}\n--- stderr ---\n${stderr.slice(-2000)}`).not.toBeNull();
    const passed = Number(match![1]);
    const total = Number(match![2]);
    expect(total).toBeGreaterThan(0);
    expect(passed, `有失败用例（通过 ${passed} / ${total}）\n${stdout.slice(-4000)}`).toBe(total);
    expect(result.status, `exit ${String(result.status)}\n${stdout.slice(-2000)}`).toBe(0);
  }, 120_000);
});
