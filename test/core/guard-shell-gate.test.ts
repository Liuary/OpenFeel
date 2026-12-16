/**
 * 守卫 shell 第 4 类降噪单测（v1.8.0 / REQ-077 B3a + T2；REQ-080 改口径）
 *
 * 契约（REQ-080：**审计与判定无条件，降噪只作用于 stderr**）：
 * - `hasWriteHint` 矩阵：只读命令（`Get-Content` / `Select-String` / `git status`）→ false；
 *   写类（`Remove-Item` / `rm -rf` / `> C:\x`）→ true；
 * - **T2 解释器规则**：`python s.py` / `node root.mjs` / `node <...>-e` 等「执行脚本/内联代码」
 *   即使脚本内容不可见（undecidable）也算写特征 → 保留 stderr（堵「脚本不可见就不打扰」盲区）；
 *   唯一例外 `node <...>/bin/openfeel.js`、`npx openfeel`、`node --check`；
 * - 真实 guard：undecidable 的**纯读**命令**仍落 1 行** `guard_shell_unresolved`
 *   （warn / kind=undecidable / reason=shell-undecidable）——审计是安全账本，一条不少；
 *   只是**不写 stderr**（这才是 REQ-077「降噪」的合法对象；B3a 曾误把审计也吞掉）；
 * - undecidable 的**写特征**命令落 1 行同款审计 + stderr；
 * - `strict` 下第 4 类仍 deny，且 deny 审计照旧落盘（一条都不能少）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createOpenFeelGuard, hasWriteHint } from '../../dsh/lib/guard.js';
import { setGuardRuntimeIdentity } from '../../dsh/lib/adapters/guard-state.js';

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

beforeEach(() => {
  setGuardRuntimeIdentity({
    pid: process.pid,
    hostStartedAt: '2026-01-01T00:00:00.000Z',
    loaded_hash: 'test-hash',
  });
});
afterEach(() => {
  setGuardRuntimeIdentity(null);
});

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

describe('guard 第 4 类：审计无条件 / 只有 stderr 降噪（REQ-080）', () => {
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

  it('undecidable 纯读命令：仍落 1 行 guard_shell_unresolved（warn）、不写 stderr', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    // `gh pr list` / `foreach (...)`：分类 undecidable 且无写特征（gh / foreach 都是纯读形态）。
    // REQ-080：审计**无条件**落盘（2 条命令 → 2 行），静默只作用于 stderr。
    expect(guard(shellExecution(cwd, 'gh pr list'))).toBeUndefined();
    expect(guard(shellExecution(cwd, 'foreach ($i in 1) { }'))).toBeUndefined();
    const lines = auditLines(cwd);
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line.event).toBe('guard_shell_unresolved');
      expect(line.decision).toBe('warn');
      expect(line.kind).toBe('undecidable');
      expect(line.reason).toBe('shell-undecidable');
    }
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
    // 二层只读子命令（plan stage list）同样走窄口：不得因 T4/T5 的 fail-closed 误伤。
    expect(guard(shellExecution(cwd, 'node bin/openfeel.js plan stage list --json'))).toBeUndefined();
    expect(auditLines(cwd)).toHaveLength(0);
    expect(stderrSpy).not.toHaveBeenCalled();
  });

  it('单语句限定（REQ-080 T3）：复合命令里的只读载体不被窄口静默，仍落 warn 审计', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    // 管道前半是未知工具（分类 undecidable），后半是「已证只读」的 openfeel 载体：
    // 若窄口只看载体、不看整条命令是否单语句，整条复合命令会被顺带静默（0 行审计）。
    expect(guard(shellExecution(cwd, 'totally-unknown-tool x | node bin/openfeel.js flow status'))).toBeUndefined();
    const lines = auditLines(cwd);
    expect(lines).toHaveLength(1);
    expect(lines[0].event).toBe('guard_shell_unresolved');
    expect(lines[0].decision).toBe('warn');
    expect(lines[0].kind).toBe('undecidable');
    // stderr 降噪仍在：未知工具没有写特征 → 不打扰人（但审计照落）。
    expect(stderrSpy).not.toHaveBeenCalled();
  });

  it('命令替换 fail-closed（REQ-080-T4/T5）：引号内 `$()` / 反引号 / PS `@()` 里的只读载体不静默，仍落 warn 审计', () => {
    // bash 与 PowerShell 的双引号内都会执行 `$()` / 反引号：载体只读 ≠ 整条命令只读。
    for (const command of [
      'node bin/openfeel.js flow status "$(rm -rf x)"',
      'node bin/openfeel.js flow status `rm -rf x`',
      'npx openfeel flow status "$(x)"',
      // PowerShell `@(...)` 子表达式数组同样真执行（PS 7.6.11 实测 `@(1+1)` → 2）；
      // `$[1+1]` 在 PS7 是字面量，刻意不为它加判据（不过度收紧）。
      'node bin/openfeel.js flow status @(rm -rf x)',
    ]) {
      const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
      const before = auditLines(cwd).length;
      expect(guard(shellExecution(cwd, command)), command).toBeUndefined();
      const lines = auditLines(cwd);
      expect(lines.length, command).toBe(before + 1);
      const row = lines.at(-1)!;
      expect(row.event, command).toBe('guard_shell_unresolved');
      expect(row.decision, command).toBe('warn');
      expect(row.kind, command).toBe('undecidable');
      expect(row.reason, command).toBe('shell-undecidable');
    }
  });
});

describe('openfeel 写子命令判定（v1.6.8 / REQ-079 逃生口一）', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = makeWorkspace();
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it('node bin/openfeel.js archive delete → openfeel-write deny（不再是 shell-no-write 静默放行）', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    const message = guard(shellExecution(cwd, 'node bin/openfeel.js archive delete v1.7.0 --confirm v1.7.0'));
    expect(typeof message).toBe('string');
    const lines = auditLines(cwd);
    expect(lines).toHaveLength(1);
    expect(lines[0].event).toBe('guard_deny');
    expect(lines[0].decision).toBe('deny');
    expect(lines[0].kind).toBe('openfeel-write');
    expect(lines[0].reason).toBe('shell-openfeel-write');
    // 审计诚实性：绝不能再记成「没有写」
    expect(lines[0].reason).not.toBe('shell-no-write');
  });

  it('archive merge（含 --dry-run）→ openfeel-write deny（REQ-087 执行通道约束）', () => {
    for (const command of [
      'openfeel archive merge v1.6.7 v1.6.8 v1.6.9 --into v1.6.6',
      'openfeel archive merge v1.6.7 --into v1.6.6 --dry-run',
      'node bin/openfeel.js archive merge v1.6.7 --into v1.6.6 --json',
    ]) {
      const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
      expect(typeof guard(shellExecution(cwd, command)), command).toBe('string');
      const row = auditLines(cwd).at(-1);
      expect(row?.kind, command).toBe('openfeel-write');
      expect(row?.reason, command).toBe('shell-openfeel-write');
    }
  });

  it('裸 openfeel 三载体同判定：archive delete / config set / update 都是 openfeel-write', () => {
    for (const command of [
      'openfeel archive delete v1.7.0 --confirm v1.7.0',
      'openfeel config set lang en',
      'openfeel update',
      'npx openfeel archive v1.7.0',
      'node ./bin/openfeel.js migrate',
    ]) {
      const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
      expect(typeof guard(shellExecution(cwd, command)), command).toBe('string');
      const row = auditLines(cwd).at(-1);
      expect(row?.kind, command).toBe('openfeel-write');
      expect(row?.reason, command).toBe('shell-openfeel-write');
    }
  });

  it('只读矩阵零变化：Get-Content / Select-String / node --version / openfeel 只读子命令仍静默允许', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    for (const command of [
      'Get-Content README.md',
      'Select-String -Path a.txt -Pattern x',
      'node --version',
      'node bin/openfeel.js --version',
      'node bin/openfeel.js flow status',
      'openfeel flow status',
      'openfeel req list',
      'openfeel config get',
      'openfeel lint i18n',
    ]) {
      expect(guard(shellExecution(cwd, command)), command).toBeUndefined();
    }
    // 只读命令不落 deny/warn 审计；`openfeel` 仍在 READONLY_PROGRAMS → allow 理由仍是 shell-no-write
    const rows = auditLines(cwd);
    expect(rows.some((row) => row.event === 'guard_deny')).toBe(false);
    expect(rows.some((row) => row.event === 'guard_shell_unresolved')).toBe(false);
    const openfeelAllow = rows.filter((row) => row.reason === 'shell-no-write');
    expect(openfeelAllow.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.kind === 'none' || row.kind === 'readonly-interpreter')).toBe(true);
  });

  it('openfeel 写子命令在 OPENFEEL_SHELL_GATE=warn 下降级为告警，但 reason 仍真实（不得回退 shell-no-write）', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN', shellGate: 'warn' });
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(guard(shellExecution(cwd, 'openfeel archive delete v1.7.0'))).toBeUndefined();
      const row = auditLines(cwd).at(-1);
      expect(row?.event).toBe('guard_shell_downgraded');
      expect(row?.decision).toBe('warn');
      expect(row?.reason).toBe('shell-openfeel-write');
      expect(stderrSpy).toHaveBeenCalledTimes(1);
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it('`--publish` 等真实发布参数无条件拒绝（含 npm run 形式），且不依赖相位', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    for (const command of [
      'node scripts/release.mjs --publish',
      'node scripts/release.mjs --tag',
      'node scripts/release.mjs --push',
      'npm run release -- --publish',
    ]) {
      expect(typeof guard(shellExecution(cwd, command)), command).toBe('string');
      expect(auditLines(cwd).at(-1)?.reason, command).toBe('shell-release-publish');
    }
  });
});

/**
 * v1.6.9 / REQ-081：release 白名单对输出重定向 / 管道稳健。
 *
 * 核心验收：给同一条 release 命令加 `2>&1` / `| Select-Object` 截断输出，
 * 必须与裸命令**同结论**（`detail.reason` 不变）；同时 `--publish` / 非只读管道尾
 * 不能借重定向被「盾住」或整条吞掉。
 */
describe('release 白名单：重定向 / 管道（v1.6.9 / REQ-081）', () => {
  let cwd: string;

  /** 项目根（含 `.openfeel/`）+ 仓库自身 `scripts/release.mjs`（正文触发 highRisk）。 */
  function makeReleaseWorkspace(): string {
    const dir = makeWorkspace();
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    writeFileSync(
      join(dir, 'scripts', 'release.mjs'),
      '#!/usr/bin/env node\nimport { execFileSync } from "node:child_process";\nexecFileSync("npm", ["publish"]);\n',
      'utf-8',
    );
    return dir;
  }

  beforeEach(() => {
    cwd = makeReleaseWorkspace();
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it('`2>&1 | Select-Object` 与裸命令同结论（event/decision/kind/detail.reason 全等）', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    const pairs = [
      ['node scripts/release.mjs --dry-run --bump patch',
        'node scripts/release.mjs --dry-run --bump patch 2>&1 | Select-Object -First 2'],
      ['node scripts/release.mjs --dry-run', 'node scripts/release.mjs --dry-run 2>/dev/null'],
      ['node scripts/release.mjs --dry-run', 'node scripts/release.mjs --dry-run >$null'],
      ['node scripts/release.mjs --dry-run', 'node scripts/release.mjs --dry-run 1>&2'],
      ['node scripts/release.mjs --dry-run', 'node scripts/release.mjs --dry-run | Out-Null'],
    ];
    for (const [bare, wrapped] of pairs) {
      expect(guard(shellExecution(cwd, bare)), bare).toBeUndefined();
      const expected = auditLines(cwd).at(-1)!;
      expect(guard(shellExecution(cwd, wrapped)), wrapped).toBeUndefined();
      const actual = auditLines(cwd).at(-1)!;
      expect(actual.event, wrapped).toBe(expected.event);
      expect(actual.decision, wrapped).toBe(expected.decision);
      expect(actual.kind, wrapped).toBe(expected.kind);
      expect(actual.detail?.reason, wrapped).toBe(expected.detail?.reason);
      expect(actual.detail?.reason, wrapped).toBe(
        bare.includes('--bump') ? 'release-bump-allowlisted' : 'release-dry-run-allowlisted',
      );
    }
  });

  it('`--publish` 在重定向 / 管道下仍 deny（含管道后半段与 npm 透传）', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    for (const command of [
      'node scripts/release.mjs --publish 2>&1 | cat',
      'node scripts/release.mjs 2>&1 --publish',
      'node scripts/release.mjs --dry-run 2>&1 | node scripts/release.mjs --publish',
      'node 2>&1 scripts/release.mjs --publish',
      'npm run release -- --publish 2>&1',
    ]) {
      expect(typeof guard(shellExecution(cwd, command)), command).toBe('string');
      const row = auditLines(cwd).at(-1)!;
      expect(row.decision, command).toBe('deny');
      expect(row.reason, command).toBe('shell-release-publish');
      expect(row.detail?.reason, command).not.toBe('release-bump-allowlisted');
      expect(row.detail?.reason, command).not.toBe('release-dry-run-allowlisted');
    }
  });

  it('非只读管道尾不被 allowlist 吞掉（`| rm -rf` / `| tee` / `| jq`）；对照只读尾照旧放行', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    for (const command of [
      'node scripts/release.mjs --dry-run | rm -rf x',
      'node scripts/release.mjs --dry-run | tee log.txt',
      'node scripts/release.mjs --dry-run | jq .',
      'node scripts/release.mjs --dry-run | ForEach-Object { Remove-Item x }',
    ]) {
      expect(typeof guard(shellExecution(cwd, command)), command).toBe('string');
      const row = auditLines(cwd).at(-1)!;
      expect(row.event, command).toBe('guard_deny');
      expect(row.detail?.reason, command).not.toBe('release-dry-run-allowlisted');
    }
    // 对照：只读消费者不被窄口误伤（`--dry-run | Out-Null` 仍拿白名单 reason）
    expect(guard(shellExecution(cwd, 'node scripts/release.mjs --dry-run 2>&1 | Out-Null'))).toBeUndefined();
    expect(auditLines(cwd).at(-1)?.detail?.reason).toBe('release-dry-run-allowlisted');
  });

  it('带非空目标的重定向 / 输入重定向 / 单 `&` 不享受白名单', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    for (const command of [
      'node scripts/release.mjs --dry-run > out.txt',
      'node scripts/release.mjs --dry-run < input.txt',
      'node scripts/release.mjs --dry-run & rm -rf y',
    ]) {
      expect(typeof guard(shellExecution(cwd, command)), command).toBe('string');
      const row = auditLines(cwd).at(-1)!;
      expect(row.detail?.reason, command).not.toBe('release-dry-run-allowlisted');
      expect(row.detail?.reason, command).not.toBe('release-bump-allowlisted');
    }
  });

  it('分组符 / 命令替换 / 反引号包裹的 `--publish` 仍 deny（REQ-081-F1 归一化）', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    for (const command of [
      '(node scripts/release.mjs --publish)',
      '$(node scripts/release.mjs --publish)',
      '`node scripts/release.mjs --publish`',
    ]) {
      expect(typeof guard(shellExecution(cwd, command)), command).toBe('string');
      const row = auditLines(cwd).at(-1)!;
      expect(row.decision, command).toBe('deny');
      expect(row.kind, command).toBe('release-publish');
      expect(row.reason, command).toBe('shell-release-publish');
    }
  });

  it('同句含 `node <脚本>` 时非命令位 `node -e` 不再零审计放行（REQ-081-F1）', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    expect(
      guard(shellExecution(cwd, 'node scripts/release.mjs --dry-run 2>&1 | node -e "1" --publish')),
    ).toBeUndefined();
    const rows = auditLines(cwd);
    expect(rows).toHaveLength(1);
    expect(rows[0].decision).toBe('warn');
    expect(rows[0].kind).toBe('undecidable');
    // 单独只读内联仍零审计（不误伤日常诊断）
    expect(guard(shellExecution(cwd, 'node -e "console.log(1)"'))).toBeUndefined();
    expect(auditLines(cwd)).toHaveLength(1);
  });
});

/**
 * v1.6.10 / REQ-082：openfeel 只读白名单补漏。
 *
 * 只把误判成写的只读形态改回只读：
 * - `flow archive list` / `flow archive show <version>`；
 * - `lint fill`（无 `--fix-plan`）；
 * - `dashboard --json`（无 `--out` / `--open`）；
 * - `flow health --fix --dry-run`（`--fix` 写，`--fix --dry-run` 只读）。
 * 写形态（`lint fill --fix-plan`、裸/`--out`/`--open` dashboard、`flow archive <version>`、
 * `flow health --fix`）仍 deny 为 `shell-openfeel-write`，且不再被通用 `--fix` 抽成
 * `flow` / `health` 假目标。
 */
describe('openfeel 只读白名单补漏（v1.6.10 / REQ-082）', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = makeWorkspace();
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  const readonlyCommands = [
    'openfeel flow archive list',
    'openfeel flow archive show v1.6.9 --json',
    'openfeel lint fill',
    'openfeel lint fill --json',
    'openfeel dashboard --json',
    'openfeel flow health --fix --dry-run',
  ];
  const writeCommands = [
    'openfeel lint fill --fix-plan',
    'openfeel dashboard',
    'openfeel dashboard --out x.html',
    'openfeel dashboard --open',
    'openfeel flow archive v1.6.9',
    'openfeel flow health --fix',
  ];

  it('只读组在三载体下均 allow（裸 openfeel 审计 shell-no-write；npx 同判定；node 载体零新增审计）', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    for (const command of readonlyCommands) {
      expect(guard(shellExecution(cwd, command)), command).toBeUndefined();
      const row = auditLines(cwd).at(-1)!;
      expect(row.event, command).toBe('guard_allow');
      expect(row.decision, command).toBe('allow');
      expect(row.kind, command).toBe('none');
      expect(row.reason, command).toBe('shell-no-write');
    }
    for (const command of readonlyCommands) {
      const carried = command.replace(/^openfeel /, 'npx openfeel ');
      expect(guard(shellExecution(cwd, carried)), carried).toBeUndefined();
      const row = auditLines(cwd).at(-1)!;
      expect(row.kind, carried).toBe('none');
      expect(row.reason, carried).toBe('shell-no-write');
    }
    const before = auditLines(cwd).length;
    for (const command of readonlyCommands) {
      const carried = command.replace(/^openfeel /, 'node bin/openfeel.js ');
      expect(guard(shellExecution(cwd, carried)), carried).toBeUndefined();
    }
    expect(auditLines(cwd)).toHaveLength(before);
  });

  it('写组在三载体下均 deny 为 openfeel-write，且无 `flow` / `health` 假目标', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    for (const command of writeCommands) {
      for (const carried of [
        command,
        command.replace(/^openfeel /, 'npx openfeel '),
        command.replace(/^openfeel /, 'node bin/openfeel.js '),
      ]) {
        expect(typeof guard(shellExecution(cwd, carried)), carried).toBe('string');
        const row = auditLines(cwd).at(-1)!;
        expect(row.event, carried).toBe('guard_deny');
        expect(row.decision, carried).toBe('deny');
        expect(row.kind, carried).toBe('openfeel-write');
        expect(row.reason, carried).toBe('shell-openfeel-write');
        expect(row.paths, carried).toEqual([]);
      }
    }
  });

  it('写组在 plan_review 与 exec_running 下结论字段全等（health --fix 不再随相位漂移）', () => {
    for (const [index, command] of writeCommands.entries()) {
      const verdicts: unknown[][] = [];
      for (const [label, phase] of [['plan', 'plan_review'], ['exec', 'exec_running']] as const) {
        const dir = mkdtempSync(join(tmpdir(), `openfeel-a82-${label}-${index}-`));
        mkdirSync(join(dir, '.openfeel'), { recursive: true });
        writeFileSync(
          join(dir, '.openfeel', 'flow.json'),
          JSON.stringify({ stages: { 'v1-stage-1': { phase } }, requirements: [] }),
          'utf-8',
        );
        try {
          const guard = createOpenFeelGuard({ enforce: 'project', language: 'zh-CN' });
          expect(typeof guard(shellExecution(dir, command)), `${command} @ ${phase}`).toBe('string');
          const row = auditLines(dir).at(-1)!;
          expect(row.reason, `${command} @ ${phase}`).toBe('shell-openfeel-write');
          expect(row.paths, `${command} @ ${phase}`).toEqual([]);
          verdicts.push([row.event, row.decision, row.kind, row.reason, row.paths]);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
      expect(verdicts[0], command).toEqual(verdicts[1]);
    }
  });

  it('只读特例不放宽相邻写形态（health --fix --json、dashboard --json 与 --out/--open 同给、lint --fix-plan、archive --dry-run）', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    for (const command of [
      'openfeel flow health --fix --json',
      'openfeel dashboard --json --out x.html',
      'openfeel dashboard --json --open',
      'openfeel lint fill --fix-plan --json',
      'openfeel flow archive --dry-run v1.6.9',
    ]) {
      expect(typeof guard(shellExecution(cwd, command)), command).toBe('string');
      const row = auditLines(cwd).at(-1)!;
      expect(row.kind, command).toBe('openfeel-write');
      expect(row.reason, command).toBe('shell-openfeel-write');
      expect(row.paths, command).toEqual([]);
    }
    for (const command of [
      'openfeel flow health',
      'openfeel flow health --dry-run',
      'openfeel flow health --fix --dry-run --json',
    ]) {
      expect(guard(shellExecution(cwd, command)), command).toBeUndefined();
      expect(auditLines(cwd).at(-1)?.reason, command).toBe('shell-no-write');
    }
  });
});

/**
 * REQ-082-F1：`npx -p/--package openfeel <program>` 的包名不是程序位。
 *
 * 回归：HEAD 816dd0de 把 `-p` 的值 `openfeel` 当程序位 → 只读特例把
 * `--fix` / `--write` 兜底跳过，四条命令从 deny 变 allow。修复后按 npx 语义
 * 消费 `-p` / `--package <pkg>`，程序位必须真的是 `openfeel`。
 */
describe('npx -p/--package 不把包名当 openfeel 程序位（REQ-082-F1）', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = makeWorkspace();
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it('-p/--package 的 openfeel 不被当程序位：四条回归命令仍 deny 为 openfeel-write 且 paths=[]', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    for (const command of [
      'npx -p openfeel health --fix',
      'npx --package openfeel lint fill --write x',
      'npx -p openfeel dashboard --json --write x',
      'npx -p openfeel flow health --fix --dry-run',
    ]) {
      expect(typeof guard(shellExecution(cwd, command)), command).toBe('string');
      const row = auditLines(cwd).at(-1)!;
      expect(row.event, command).toBe('guard_deny');
      expect(row.decision, command).toBe('deny');
      expect(row.kind, command).toBe('openfeel-write');
      expect(row.reason, command).toBe('shell-openfeel-write');
      expect(row.paths, command).toEqual([]);
    }
  });

  it('正常只读 npx 形态仍 allow（npx openfeel flow status / npx -p openfeel flow status）', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    expect(guard(shellExecution(cwd, 'npx openfeel flow status'))).toBeUndefined();
    expect(auditLines(cwd).at(-1)?.reason).toBe('shell-no-write');
    expect(guard(shellExecution(cwd, 'npx -p openfeel flow status'))).toBeUndefined();
    const row = auditLines(cwd).at(-1)!;
    expect(row.event).toBe('guard_shell_unresolved');
    expect(row.kind).toBe('undecidable');
    expect(row.reason).not.toBe('shell-openfeel-write');
    expect(guard(shellExecution(cwd, 'npx --package openfeel openfeel flow status'))).toBeUndefined();
    expect(auditLines(cwd).at(-1)?.reason).toBe('shell-no-write');
  });

  it('只读载体夹带通用写 flag（--fix/--write）不再借 T3 跳过 formatter 兜底', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    for (const command of [
      'openfeel flow status --fix',
      'openfeel lint fill --write x',
      'openfeel dashboard --json --write x',
    ]) {
      expect(typeof guard(shellExecution(cwd, command)), command).toBe('string');
      const row = auditLines(cwd).at(-1)!;
      expect(row.decision, command).toBe('deny');
      expect(row.reason, command).not.toBe('shell-no-write');
    }
    expect(guard(shellExecution(cwd, 'openfeel flow health --fix --dry-run'))).toBeUndefined();
    expect(auditLines(cwd).at(-1)?.reason).toBe('shell-no-write');
  });
});

/**
 * v1.6.6 / REQ-084：发布闸硬化 —— agent 只能 `--dry-run` 预演；真实 bump 由人在外部终端。
 *
 * `--bump … --confirm` 不再走白名单（node 载体），`npm run release -- --bump … --confirm`
 * 不再靠 class 4 盲放；两者一律 `guard_deny` / `kind=release-bump` / `reason=shell-release-bump`，
 * 文案明确「版本 bump 只能由人在外部终端执行；agent 只能 --dry-run 预演」。`--dry-run` 形式仍放行。
 */
describe('发布闸：agent 只能 --dry-run，真实 bump 由人工终端（v1.6.6 / REQ-084）', () => {
  let cwd: string;

  function makeReleaseWorkspace(): string {
    const dir = makeWorkspace();
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    writeFileSync(
      join(dir, 'scripts', 'release.mjs'),
      '#!/usr/bin/env node\nimport { execFileSync } from "node:child_process";\nexecFileSync("npm", ["publish"]);\ngit("commit");\n',
      'utf-8',
    );
    return dir;
  }

  beforeEach(() => {
    cwd = makeReleaseWorkspace();
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it('`--bump patch --confirm`（node 载体）→ deny release-bump，文案明确人工终端', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    for (const command of [
      'node scripts/release.mjs --bump patch --confirm',
      'node scripts/release.mjs --bump minor --reason 新增用户可见能力 --confirm',
      'node scripts/release.mjs --bump patch --confirm --confirm-twice',
      'node scripts/release.mjs --bump patch',
      'node scripts/release.mjs --bump patch --dry-run --confirm',
    ]) {
      const message = guard(shellExecution(cwd, command));
      expect(typeof message, command).toBe('string');
      expect(String(message), command).toContain('版本 bump 只能由人在外部终端执行；agent 只能 `node scripts/release.mjs --dry-run` 预演');
      const row = auditLines(cwd).at(-1)!;
      expect(row.event, command).toBe('guard_deny');
      expect(row.decision, command).toBe('deny');
      expect(row.kind, command).toBe('release-bump');
      expect(row.reason, command).toBe('shell-release-bump');
      expect(row.detail?.reason, command).not.toBe('release-bump-allowlisted');
    }
  });

  it('`npm run release -- --bump patch --confirm` 同拒（class4 盲放路径堵死）', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    for (const command of [
      'npm run release -- --bump patch --confirm',
      'npm run release -- --bump patch --confirm --confirm-twice',
      'npm run release -- --bump patch',
      'npm run release -- --dry-run --bump patch --confirm',
      'pnpm run release -- --bump minor --reason x --confirm',
    ]) {
      const message = guard(shellExecution(cwd, command));
      expect(typeof message, command).toBe('string');
      expect(String(message), command).toContain('版本 bump 只能由人在外部终端执行；agent 只能 `node scripts/release.mjs --dry-run` 预演');
      const row = auditLines(cwd).at(-1)!;
      expect(row.decision, command).toBe('deny');
      expect(row.kind, command).toBe('release-bump');
      expect(row.reason, command).toBe('shell-release-bump');
    }
  });

  it('`--dry-run --bump patch`（node 与 npm 载体）仍 allow，不误伤预演', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    expect(guard(shellExecution(cwd, 'node scripts/release.mjs --dry-run --bump patch'))).toBeUndefined();
    const row = auditLines(cwd).at(-1)!;
    expect(row.event).toBe('guard_shell_unresolved');
    expect(row.kind).toBe('undecidable');
    expect(row.detail?.reason).toBe('release-bump-allowlisted');
    expect(guard(shellExecution(cwd, 'node scripts/release.mjs --bump patch --dry-run 2>&1 | Select-Object -First 2'))).toBeUndefined();
    expect(auditLines(cwd).at(-1)?.detail?.reason).toBe('release-bump-allowlisted');
    expect(guard(shellExecution(cwd, 'npm run release -- --dry-run --bump patch'))).toBeUndefined();
    const npmRow = auditLines(cwd).at(-1)!;
    expect(npmRow.event).toBe('guard_shell_unresolved');
    expect(npmRow.decision).toBe('warn');
    expect(npmRow.reason).not.toBe('shell-release-bump');
    expect(guard(shellExecution(cwd, 'npm run release -- --bump patch --dry-run'))).toBeUndefined();
  });
});
