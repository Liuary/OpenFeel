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
 * 代价：guard 套件现有 230+ 条用例，全量实测约 50–118s（随机器负载波动）。旧值
 * 子进程 110s / 用例 120s 贴近实测上界，高负载下会出现「全绿但超时误报」；v1.6.8 / REQ-091
 * 放宽为子进程 240s / vitest 用例 300s（用例比子进程多 60s ≥ 30s 余量，覆盖 ≥2× 实测上界）。
 * 不 skip、不修改任何判定断言（Linux CI 首跑若露平台差异按修套件处理）。
 *
 * 实现（v1.6.8 / REQ-091-ASYNC-FIX）：用异步 `spawn` + Promise 包装替代原来的 `spawnSync`。
 * `spawnSync` 会同步阻塞事件循环约 50–118s，期间 Vitest worker 无法回应 RPC 心跳，会报
 * `[vitest-worker]: Timeout calling "onTaskUpdate"`，即使用例全 passed 进程仍 exit 1；
 * 放宽超时治不了这个阻塞。改为异步子进程 + 异步收集 stdout/stderr 后，guard 运行期间事件循环
 * 保持空闲，RPC 正常。超时（240s，到点 kill 子进程并记 error）与输出上限（32MB，超出则 kill
 * 并记 error）的语义与原 `spawnSync` 的 `timeout` / `maxBuffer` 对齐，断言判据不变。
 */
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const REPO_ROOT = process.cwd();
const SUITE = join(REPO_ROOT, 'dsh', 'test', 'guard.js');
/** v1.6.8 / REQ-091：guard 套件实测 50–118s 波动 → 子进程超时 240s（≥2× 实测上界）。旧值 110s 过紧。 */
const GUARD_SPAWN_TIMEOUT_MS = 240_000;
/** v1.6.8 / REQ-091：vitest 用例超时 300s = 子进程 240s + 60s 余量（≥30s）；旧值 120s 过紧。 */
const GUARD_TEST_TIMEOUT_MS = 300_000;
/** 等价于原 spawnSync 的 maxBuffer：stdout / stderr 任一超过该字节数即终止子进程并记 error。 */
const GUARD_OUTPUT_MAX_BYTES = 32 * 1024 * 1024;
/** 超时 kill 后等待子进程真正退出的宽限；极端情况下兜底 settle（error 已置位，断言必红）。 */
const GUARD_KILL_GRACE_MS = 5_000;

interface GuardRunResult {
  status: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  /** 正常完成时为 undefined；spawn 失败 / 超时 / 输出超上限时置位（对应原 spawnSync 的 result.error）。 */
  error?: Error;
  timedOut: boolean;
  overflowed: boolean;
}

/** 异步运行 `node dsh/test/guard.js` 并收集完整 stdout/stderr；不阻塞事件循环。 */
function runGuardAsync(): Promise<GuardRunResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SUITE], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    const bytes = { stdout: 0, stderr: 0 };
    let error: Error | undefined;
    let timedOut = false;
    let overflowed = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const settle = (status: number | null, signal: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve({
        status,
        signal,
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
        error,
        timedOut,
        overflowed,
      });
    };

    /** 终止子进程并记 error（首次原因优先）；kill 无效时由宽限计时器兜底 settle。 */
    const abort = (reason: Error): void => {
      if (error === undefined) error = reason;
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        if (killTimer === undefined) {
          killTimer = setTimeout(() => settle(child.exitCode, child.signalCode), GUARD_KILL_GRACE_MS);
        }
      }
    };

    const collect = (target: 'stdout' | 'stderr', chunk: Buffer): void => {
      if (settled || overflowed) return;
      // 与 maxBuffer 同义：单条流超过上限即终止，不再无界缓冲（防止输出打爆内存）。
      if (bytes[target] + chunk.length > GUARD_OUTPUT_MAX_BYTES) {
        overflowed = true;
        abort(new Error(`guard 套件 ${target} 输出超过 ${GUARD_OUTPUT_MAX_BYTES} 字节上限（maxBuffer 等价保护），已终止子进程`));
        return;
      }
      bytes[target] += chunk.length;
      (target === 'stdout' ? stdoutChunks : stderrChunks).push(chunk);
    };

    // 异步收集（默认 Buffer 分块；close 时按 utf-8 整段解码，跨块多字节字符不会截断）。
    child.stdout.on('data', (chunk: Buffer) => collect('stdout', chunk));
    child.stderr.on('data', (chunk: Buffer) => collect('stderr', chunk));
    // spawn 失败（ENOENT / EACCES 等）或 kill 失败：记入 error（等价原 result.error），断言会红。
    child.on('error', (err: Error) => {
      if (error === undefined) error = err;
      settle(null, null);
    });
    // 'close' 在进程退出且 stdio 全部关闭后触发 → 此时 stdout/stderr 已收集完整。
    child.on('close', (code: number | null, signal: string | null) => {
      settle(code, signal);
    });

    // 超时保护：只负责 kill 并记 error；随后由 close（或宽限计时器）settle，用例断言 result.error undefined 会红。
    timer = setTimeout(() => {
      timedOut = true;
      abort(new Error(`guard 套件运行超时：${GUARD_SPAWN_TIMEOUT_MS}ms 内未结束，已终止子进程`));
    }, GUARD_SPAWN_TIMEOUT_MS);
  });
}

describe('dsh/test/guard.js 套件（REQ-080 守护）', () => {
  it('node dsh/test/guard.js → exit 0 且 通过 X / Y 的 X === Y', async () => {
    // v1.6.8 / REQ-091-ASYNC-FIX：异步子进程，guard 运行期间事件循环不阻塞（Vitest worker RPC 正常）。
    // 子进程超时由 runGuardAsync 的 240s 计时器负责（kill + error）；vitest 侧用例超时 300s = 240s + 60s。
    const result = await runGuardAsync();
    expect(result.error, String(result.error ?? '')).toBeUndefined();
    const stdout = String(result.stdout ?? '');
    const stderr = String(result.stderr ?? '');
    // 尾部汇总行：`通过 X / Y`（不写死用例数；X === Y 与 Y > 0 由下方断言）
    const match = /通过\s+(\d+)\s*\/\s*(\d+)/.exec(stdout);
    expect(match, `缺少「通过 X / Y」汇总行：\n${stdout.slice(-2000)}\n--- stderr ---\n${stderr.slice(-2000)}`).not.toBeNull();
    const passed = Number(match![1]);
    const total = Number(match![2]);
    expect(total).toBeGreaterThan(0);
    expect(passed, `有失败用例（通过 ${passed} / ${total}）\n${stdout.slice(-4000)}`).toBe(total);
    expect(result.status, `exit ${String(result.status)}\n${stdout.slice(-2000)}`).toBe(0);
  }, GUARD_TEST_TIMEOUT_MS);

  // v1.6.8 / REQ-091：余量守护 —— 防止子进程/用例超时再次被悄悄调紧（纯常量断言，不增加外部依赖）。
  it('超时余量守护：子进程 ≥180s 且用例 ≥ 子进程 + 30s', () => {
    expect(GUARD_SPAWN_TIMEOUT_MS).toBeGreaterThanOrEqual(180_000);
    expect(GUARD_TEST_TIMEOUT_MS).toBeGreaterThanOrEqual(GUARD_SPAWN_TIMEOUT_MS + 30_000);
  });
});
