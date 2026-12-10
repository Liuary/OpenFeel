/**
 * 守卫 shell 第 4 类降噪单测（v1.8.0 / REQ-077 B3a + T2）
 *
 * 契约：
 * - `hasWriteHint` 矩阵：只读命令（`Get-Content` / `Select-String` / `git status`）→ false；
 *   写类（`Remove-Item` / `rm -rf` / `> C:\x`）→ true；
 * - **T2 解释器规则**：`python s.py` / `node root.mjs` / `node <...>-e` 等「执行脚本/内联代码」
 *   即使脚本内容不可见（undecidable）也算写特征 → 保留审计（堵 0 行审计盲区）；
 *   唯一例外 `node <...>/bin/openfeel.js`、`npx openfeel`、`node --check`；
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
      'gh pr list',
      'command 2>&1 | Select-String x',
      // T2 剔除的纯读假阳性：语法检查 / 引号内解释器名 / 空设备重定向
      'node --check dsh/lib/guard.js',
      "Select-String -Pattern 'node' a.txt",
      'Get-ChildItem 2>$null',
      'command > NUL',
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

  it('解释器 + 脚本/内联代码 → true（REQ-077 T2：堵「脚本内容不可见」审计盲区）', () => {
    for (const command of [
      'python s.py',
      'python3 tools/x.py',
      'py -3 s.py',
      'node root.mjs',
      'node test/gen.mjs',
      'node -e "console.log(1)"',
      'python -c "print(1)"',
      'node --input-type=module -e "console.log(1)"',
      'deno run app.ts',
      'bun -e "console.log(1)"',
      'bash script.sh',
      'sh -x run.sh',
      'pwsh -File build.ps1',
      'uvx tool',
    ]) {
      expect(hasWriteHint(command), command).toBe(true);
    }
  });

  it('解释器例外：node <...>/bin/openfeel.js 与 npx openfeel → false（写动词由上游 deny 管）', () => {
    for (const command of [
      'node bin/openfeel.js flow status',
      'node ./bin/openfeel.js req list',
      'npx openfeel flow status',
    ]) {
      expect(hasWriteHint(command), command).toBe(false);
    }
  });

  it('解释器只有版本 / 纯 flag → false（不把 python --version 当写）', () => {
    for (const command of ['python --version', 'node --version', 'node -v', 'bash -l']) {
      expect(hasWriteHint(command), command).toBe(false);
    }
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
    // `gh pr list` / `foreach (...)`：分类 undecidable 且无写特征（gh / foreach 都是纯读形态）
    expect(guard(shellExecution(cwd, 'gh pr list'))).toBeUndefined();
    expect(guard(shellExecution(cwd, 'foreach ($i in 1) { }'))).toBeUndefined();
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

describe('第 4 类解释器脚本写特征（REQ-077 T2：堵审计盲区）', () => {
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

  it('python s.py：判定 warn 且 guard-audit.jsonl +1 行（脚本内容不可见，但执行会落盘）', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    expect(guard(shellExecution(cwd, 'python s.py'))).toBeUndefined();
    const lines = auditLines(cwd);
    expect(lines).toHaveLength(1);
    expect(lines[0].event).toBe('guard_shell_unresolved');
    expect(lines[0].decision).toBe('warn');
    expect(lines[0].reason).toBe('shell-undecidable');
    expect(stderrSpy).toHaveBeenCalledTimes(1);
  });

  it('node root.mjs：判定 warn 且 guard-audit.jsonl +1 行', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    expect(guard(shellExecution(cwd, 'node root.mjs'))).toBeUndefined();
    const lines = auditLines(cwd);
    expect(lines).toHaveLength(1);
    expect(lines[0].decision).toBe('warn');
    expect(stderrSpy).toHaveBeenCalledTimes(1);
  });

  it('node -e 内联代码：undecidable 形态 warn +1；readonly-interpreter 形态按 op-002b 不写审计（写 API 已被 indirect deny）', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    // undecidable 形态（脚本/代码不可见）→ warn + 审计
    expect(guard(shellExecution(cwd, 'node --input-type=module -e "console.log(1)"'))).toBeUndefined();
    expect(auditLines(cwd)).toHaveLength(1);
    expect(auditLines(cwd)[0].decision).toBe('warn');
    // 纯只读内联（上游 readonly-interpreter，op-002b 有意零审计）：不新增审计行、不写 stderr；
    // 真正写盘的内联代码（writeFileSync / child_process）由上游 indirect 分支 deny + 审计。
    expect(guard(shellExecution(cwd, 'node -e "console.log(1)"'))).toBeUndefined();
    expect(auditLines(cwd)).toHaveLength(1);
  });

  it('例外：node bin/openfeel.js flow status 静默 allow、0 行审计（不因 T2 变 warn）', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    expect(guard(shellExecution(cwd, 'node bin/openfeel.js flow status'))).toBeUndefined();
    expect(auditLines(cwd)).toHaveLength(0);
    expect(stderrSpy).not.toHaveBeenCalled();
  });
});
