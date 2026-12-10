/**
 * 守卫 shell 第 4 类降噪单测（v1.8.0 / REQ-077 B3a）
 *
 * 契约：
 * - `hasWriteHint` 矩阵：只读命令（`Get-Content` / `Select-String` / `git status`）→ false；
 *   写类（`Remove-Item` / `rm -rf` / `> C:\x`）→ true；
 * - 真实 guard：undecidable 的**纯读**命令不产生 `guard_shell_unresolved` 审计行
 *   （`guard-audit.jsonl` 不存在或 0 行），也不写 stderr；
 * - undecidable 的**写特征**命令仍落 1 行 `guard_shell_unresolved`（warn）+ stderr；
 * - `strict` 下第 4 类仍 deny，且 deny 审计照旧落盘（一条都不能少）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createOpenFeelGuard, hasWriteHint } from '../../dsh/lib/guard.js';

/** 最小 OpenFeel 工作区（guard 只要求 `.openfeel/flow.json` 存在即可识别项目）。 */
function makeWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'openfeel-guard-shell-'));
  mkdirSync(join(dir, '.openfeel'), { recursive: true });
  writeFileSync(
    join(dir, '.openfeel', 'flow.json'),
    JSON.stringify({ schemaVersion: 1, stages: {}, requirements: [], log: [] }),
    'utf-8',
  );
  return dir;
}

/** 构造一次 shell 工具执行上下文（cwd 走 agent-session 链）。 */
function shellExecution(cwd: string, command: string) {
  return {
    name: 'bash',
    arguments: { command },
    agent: { session: { header: { cwd } } },
  };
}

/** 读审计行（文件不存在 → 0 行）。 */
function auditLines(cwd: string): Array<Record<string, any>> {
  const file = join(cwd, '.openfeel', 'log', 'guard-audit.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf-8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

describe('hasWriteHint（REQ-077 B3a 矩阵）', () => {
  it('只读命令 → false（避免把纯读静默当成「没写」的反面噪声）', () => {
    for (const command of [
      'Get-Content README.md',
      'Select-String -Path a.txt -Pattern x',
      'git status',
      'Get-ChildItem',
      'node bin/openfeel.js flow status',
      'python tool.py',
      'command 2>&1 | Select-String x',
    ]) {
      expect(hasWriteHint(command), command).toBe(false);
    }
  });

  it('写类命令 → true（保留审计与 stderr）', () => {
    for (const command of [
      'Remove-Item -Recurse x',
      'rm -rf x',
      '> C:\\x',
      'echo hi > out.txt',
      'Set-Content a.txt x',
      'New-Item -ItemType Directory x',
      'Out-File out.txt',
      'tar xf a.tar -C /etc/',
      'sudo apt-get install x',
      'chmod +x run.sh',
    ]) {
      expect(hasWriteHint(command), command).toBe(true);
    }
  });

  it('空串 / 非字符串 → false（纯函数不抛错）', () => {
    expect(hasWriteHint('')).toBe(false);
    expect(hasWriteHint('   ')).toBe(false);
    // @ts-expect-error 故意传非法类型
    expect(hasWriteHint(undefined)).toBe(false);
  });
});

describe('guard 第 4 类：纯读静默 / 写特征仍告警（REQ-077 B3a）', () => {
  let cwd: string;
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    cwd = makeWorkspace();
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    rmSync(cwd, { recursive: true, force: true });
  });

  it('undecidable 纯读命令：不落 guard_shell_unresolved、不写 stderr', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    expect(guard(shellExecution(cwd, 'python tool.py'))).toBeUndefined();
    expect(guard(shellExecution(cwd, 'node missing-script.mjs'))).toBeUndefined();
    expect(auditLines(cwd)).toHaveLength(0);
    expect(stderrSpy).not.toHaveBeenCalled();
  });

  it('undecidable 写特征命令：仍落 1 行 warn 审计 + stderr', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    expect(guard(shellExecution(cwd, 'tar xf a.tar -C /etc/'))).toBeUndefined();
    const lines = auditLines(cwd);
    expect(lines).toHaveLength(1);
    expect(lines[0].event).toBe('guard_shell_unresolved');
    expect(lines[0].decision).toBe('warn');
    expect(lines[0].reason).toBe('shell-undecidable');
    expect(stderrSpy).toHaveBeenCalledTimes(1);
  });

  it('strict：第 4 类仍 deny，且 deny 审计落盘', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN', shellGate: 'strict' });
    const message = guard(shellExecution(cwd, 'python tool.py'));
    expect(typeof message).toBe('string');
    const lines = auditLines(cwd);
    expect(lines).toHaveLength(1);
    expect(lines[0].event).toBe('guard_deny');
    expect(lines[0].decision).toBe('deny');
    // deny 不受静默分支影响：stderr 也不写（拒绝走返回消息，不写 warn 行）
    expect(stderrSpy).not.toHaveBeenCalled();
  });
});
