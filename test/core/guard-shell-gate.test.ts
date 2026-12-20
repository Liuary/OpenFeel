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
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createOpenFeelGuard, hasWriteHint } from '../../dsh/lib/guard.js';
import { readGuardState, setGuardRuntimeIdentity } from '../../dsh/lib/adapters/guard-state.js';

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

/**
 * v1.6.8 / REQ-089：发布闸夹具。`stages` 为活跃阶段相位列表（`v1-stage-1..N`）；
 * `packageJson` 非 null 时写入 `<cwd>/package.json`（npm 载体资格校验用）。
 */
function makeReleaseWorkspace(
  stages: string[] = [],
  packageJson: Record<string, any> | null = null,
): string {
  const dir = mkdtempSync(join(tmpdir(), 'openfeel-guard-release-'));
  mkdirSync(join(dir, '.openfeel'), { recursive: true });
  writeFileSync(
    join(dir, '.openfeel', 'flow.json'),
    JSON.stringify({
      schemaVersion: 1,
      stages: Object.fromEntries(stages.map((phase, index) => [`v1-stage-${index + 1}`, { phase }])),
      requirements: [],
      log: [],
    }),
    'utf-8',
  );
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  writeFileSync(
    join(dir, 'scripts', 'release.mjs'),
    '#!/usr/bin/env node\nimport { execFileSync } from "node:child_process";\nexecFileSync("npm", ["publish"]);\ngit("commit");\n',
    'utf-8',
  );
  if (packageJson !== null) {
    writeFileSync(join(dir, 'package.json'), JSON.stringify(packageJson), 'utf-8');
  }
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
      // v1.6.8 / REQ-092 ②：参数位裸词 `node` 不是解释器执行（只认命令位）
      'grep node README.md',
      'Get-Content node',
      'Select-String -Pattern node file',
      'Get-Content a | Select-String node',
      'echo node',
      'ls node',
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
      // v1.6.8 / REQ-092 ②：命令位解释器（含包装器前缀 / 管道段首）仍是写特征
      'node scripts/x.js',
      'node -e "console.log(1)"',
      'node --eval=1 x',
      'sudo node scripts/x.js',
      'FOO=1 node x.js',
      'Get-Content a | node scripts/x.js',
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

  it('空设备 Out-File 不算写特征；真实目标/缺失目标仍算写（REQ-092 ③）', () => {
    for (const command of [
      'Get-Content a | Out-File NUL',
      'Out-File -FilePath NUL',
      'Out-File $null',
      'Out-File -FilePath $null',
      'Out-File -Append NUL',
      'Out-File -FilePath:NUL',
      'Get-Content a > NUL',
    ]) {
      expect(hasWriteHint(command), command).toBe(false);
    }
    for (const command of [
      'Out-File out.txt',
      'Get-Content a | Out-File out.txt',
      'Out-File -FilePath out.txt',
      'Out-File NUL out.txt',
      'Out-File',
      'Set-Content a.txt x',
      'Tee-Object out.txt',
      'Out-File NUL > out.txt',
      'Get-Content a | Out-File NUL out.txt',
    ]) {
      expect(hasWriteHint(command), command).toBe(true);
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

  it('与 release 脚本同句的内联 `node -e` 硬拒 `shell-indirect-exec`（REQ-092 ① 加强 REQ-081-F1）；单独只读内联仍零审计', () => {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    const message = guard(shellExecution(cwd, 'node scripts/release.mjs --dry-run 2>&1 | node -e "1" --publish'));
    expect(typeof message).toBe('string');
    const rows = auditLines(cwd);
    expect(rows).toHaveLength(1);
    expect(rows[0].event).toBe('guard_deny');
    expect(rows[0].decision).toBe('deny');
    expect(rows[0].kind).toBe('indirect');
    expect(rows[0].reason).toBe('shell-indirect-exec');
    expect(rows.some((row) => row.event === 'guard_shell_unresolved')).toBe(false);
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
 * v1.6.8 / REQ-089：发布窗口内的克制发布（取代 REQ-084 的「真实 bump 由人在外部终端」口径）。
 *
 * - 发布窗口 = 存在活跃阶段处于 exec_running / review_passed / test_passed / archiving；
 *   窗口内仓库自身的 `node scripts/release.mjs --bump …` 或项目根
 *   `npm|pnpm|yarn|bun run release -- --bump …`（scripts.release 恰为 `node scripts/release.mjs`）
 *   → allow，审计 `guard_allow` / `decision=allow` / `reason=shell-release-bump-window` /
 *   `kind=release-bump`（无 detail）；随后由 release.mjs 自己执行并自判。
 * - 无窗口（空 stages / 仅 plan_* / scheme_* / done / flow 不可读）或窗口内载体/形状不合格
 *   （仓外/TEMP 同名脚本、workdir 子目录、scripts.release 不符、pre/postrelease 钩子、
 *   release 前带 flag、复合/管道/重定向、bash -c、node -r …）→ `guard_deny` /
 *   `kind=release-bump` / `reason=shell-release-bump`。
 * - `--publish` / `--tag` / `--commit-archive` / `--push` 仍任何相位硬拒（publish 优先于 bump）。
 * - `--dry-run` 预演与相位无关，仍走既有白名单（node）/ class4（npm）路径。
 */
describe('发布窗口内可自动化、窗口外 deny；publish 参数仍硬拒（REQ-089）', () => {
  const tracked: string[] = [];
  const NPM_PACKAGE = { name: 'fixture', version: '1.0.0', scripts: { release: 'node scripts/release.mjs' } };

  function workspaceFor(stages: string[] = [], packageJson: Record<string, any> | null = null): string {
    const dir = makeReleaseWorkspace(stages, packageJson);
    tracked.push(dir);
    return dir;
  }

  function shellWithWorkdir(cwd: string, command: string, workdir: string) {
    return { name: 'bash', arguments: { command, workdir }, agent: { session: { header: { cwd } } } };
  }

  function expectWindowAllow(cwd: string, command: string, phaseLabel = 'v1-stage-1=exec_running') {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    expect(guard(shellExecution(cwd, command)), command).toBeUndefined();
    const row = auditLines(cwd).at(-1)!;
    expect(row.event, command).toBe('guard_allow');
    expect(row.decision, command).toBe('allow');
    expect(row.reason, command).toBe('shell-release-bump-window');
    expect(row.kind, command).toBe('release-bump');
    expect(row.paths, command).toEqual([]);
    expect(String(row.phase), command).toContain(phaseLabel);
    expect(row.detail, command).toBeUndefined();
    expect(row.detail?.reason, command).not.toBe('release-bump-allowlisted');
    expect(row.detail?.reason, command).not.toBe('release-dry-run-allowlisted');
    expect(readGuardState(cwd)?.lastDecision?.decision, command).toBe('allow');
    expect(readGuardState(cwd)?.lastDecision?.reason, command).toBe('shell-release-bump-window');
  }

  function expectBumpDenied(
    cwd: string,
    command: string,
    mode: 'non-window' | 'window-ineligible' = 'window-ineligible',
    workdir?: string,
  ) {
    const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
    const message = guard(workdir === undefined ? shellExecution(cwd, command) : shellWithWorkdir(cwd, command, workdir));
    expect(typeof message, command).toBe('string');
    const fragments = mode === 'non-window'
      ? ['当前不在发布窗口', 'exec_running / review_passed / test_passed / archiving']
      : ['发布窗口内只允许', '仓库自身'];
    for (const fragment of fragments) {
      expect(String(message), command).toContain(fragment);
    }
    expect(String(message), command).not.toContain('只能由人在外部终端执行');
    const row = auditLines(cwd).at(-1)!;
    expect(row.event, command).toBe('guard_deny');
    expect(row.decision, command).toBe('deny');
    expect(row.kind, command).toBe('release-bump');
    expect(row.reason, command).toBe('shell-release-bump');
    expect(row.reason, command).not.toBe('shell-release-bump-window');
    expect(row.detail?.reason, command).not.toBe('release-bump-allowlisted');
    expect(row.detail?.reason, command).not.toBe('release-dry-run-allowlisted');
    return row;
  }

  afterEach(() => {
    while (tracked.length > 0) {
      const dir = tracked.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('非窗口（空 stages）node 真实 bump → deny release-bump，文案含「当前不在发布窗口」+ 四相位串（无旧人物终端文案）', () => {
    const cwd = workspaceFor([]);
    for (const command of [
      'node scripts/release.mjs --bump patch --confirm',
      'node scripts/release.mjs --bump minor --reason 新增用户可见能力 --confirm',
      'node scripts/release.mjs --bump patch --confirm --confirm-twice',
      'node scripts/release.mjs --bump patch',
      'node scripts/release.mjs --bump patch --dry-run --confirm',
    ]) {
      const row = expectBumpDenied(cwd, command, 'non-window');
      expect(row.phase, command).toBe('done');
    }
  });

  it('非窗口（空 stages，package.json 合法）npm 真实 bump → deny release-bump（class4 盲放路径仍堵死）', () => {
    const cwd = workspaceFor([], NPM_PACKAGE);
    for (const command of [
      'npm run release -- --bump patch --confirm',
      'npm run release -- --bump patch --confirm --confirm-twice',
      'npm run release -- --bump patch',
      'npm run release -- --dry-run --bump patch --confirm',
      'pnpm run release -- --bump minor --reason x --confirm',
      'yarn run release -- --bump patch --confirm',
      'bun run release -- --bump patch --confirm',
    ]) {
      expectBumpDenied(cwd, command, 'non-window');
    }
  });

  it('非窗口相位矩阵（plan_*/scheme_*/review_pending|failed/test_pending|failed/done/混合无窗口）+ flow 缺失 → 非窗口 deny（node 与 npm）', () => {
    for (const phase of [
      'plan_pending', 'plan_review', 'plan_passed',
      'scheme_pending', 'scheme_review', 'scheme_passed',
      'review_pending', 'review_failed', 'test_pending', 'test_failed', 'done',
    ]) {
      const nodeCwd = workspaceFor([phase]);
      expectBumpDenied(nodeCwd, 'node scripts/release.mjs --bump patch --confirm', 'non-window');
      const npmCwd = workspaceFor([phase], NPM_PACKAGE);
      expectBumpDenied(npmCwd, 'npm run release -- --bump patch --confirm', 'non-window');
    }
    // 混合阶段但无一 ∈ W：{plan_pending, done} + {scheme_pending, review_pending} → 非窗口
    for (const stages of [['plan_pending', 'done'], ['scheme_pending', 'review_pending']]) {
      const cwd = workspaceFor(stages, NPM_PACKAGE);
      expectBumpDenied(cwd, 'node scripts/release.mjs --bump patch --confirm', 'non-window');
      expectBumpDenied(cwd, 'npm run release -- --bump patch --confirm', 'non-window');
    }
    // flow.json 缺失 / 损坏 → 视为非窗口（fail-closed）
    const missing = workspaceFor(['exec_running']);
    rmSync(join(missing, '.openfeel', 'flow.json'), { force: true });
    expectBumpDenied(missing, 'node scripts/release.mjs --bump patch --confirm', 'non-window');
    const corrupt = workspaceFor(['exec_running']);
    writeFileSync(join(corrupt, '.openfeel', 'flow.json'), '{not-json', 'utf-8');
    expectBumpDenied(corrupt, 'node scripts/release.mjs --bump patch --confirm', 'non-window');
  });

  it('窗口四相位内 node 真实 bump → allow + 审计 guard_allow/allow/shell-release-bump-window/release-bump', () => {
    for (const phase of ['exec_running', 'review_passed', 'test_passed', 'archiving']) {
      const cwd = workspaceFor([phase]);
      for (const command of [
        'node scripts/release.mjs --bump patch --confirm',
        'node scripts/release.mjs --bump minor --reason 新增用户可见能力 --confirm',
        'node scripts/release.mjs --bump=major --confirm --reason x',
        'node scripts/release.mjs --bump patch',
        'node scripts/release.mjs --bump patch --confirm --confirm-twice --skip-build --json',
        'node ./scripts/../scripts/release.mjs --bump patch --confirm',
        'node scripts/release.mjs --bump patch --dry-run --confirm',
      ]) {
        expectWindowAllow(cwd, command, `v1-stage-1=${phase}`);
      }
    }
    // 混合阶段：任一活跃阶段 ∈ W 即窗口打开
    const mixed = workspaceFor(['plan_pending', 'exec_running']);
    expectWindowAllow(mixed, 'node scripts/release.mjs --bump patch --confirm', 'v1-stage-2=exec_running');
    expect(auditLines(mixed).at(-1)?.phase).toBe('v1-stage-1=plan_pending, v1-stage-2=exec_running');
    // 对照：仅 plan_pending（非窗口）→ deny
    const planOnly = workspaceFor(['plan_pending']);
    expectBumpDenied(planOnly, 'node scripts/release.mjs --bump patch --confirm', 'non-window');
  });

  it('窗口四相位内 npm/pnpm/yarn/bun 载体（合法 package.json）真实 bump → allow + 同形审计', () => {
    for (const phase of ['exec_running', 'review_passed', 'test_passed', 'archiving']) {
      const cwd = workspaceFor([phase], NPM_PACKAGE);
      for (const command of [
        'npm run release -- --bump patch --confirm',
        'pnpm run release -- --bump minor --reason 新增用户可见能力 --confirm',
        'yarn run release -- --bump patch --confirm',
        'bun run release -- --bump patch --confirm',
        'yarn release -- --bump patch --confirm',
        'bun release -- --bump patch --confirm',
        'npm run release -- --bump patch',
        'npm run release -- --bump=minor --reason x --confirm',
      ]) {
        expectWindowAllow(cwd, command, `v1-stage-1=${phase}`);
      }
    }
    // scripts.release 允许 `./scripts/release.mjs`、空白容忍、空 pre/postrelease 钩子
    for (const scripts of [
      { release: 'node ./scripts/release.mjs' },
      { release: '  node   scripts/release.mjs  ' },
      { release: 'node scripts/release.mjs', prerelease: '', postrelease: '  ' },
    ] as Array<Record<string, string>>) {
      const cwd = workspaceFor(['exec_running'], { name: 'fixture', version: '1.0.0', scripts });
      expectWindowAllow(cwd, 'npm run release -- --bump patch --confirm', 'v1-stage-1=exec_running');
    }
  });

  it('窗口内负例：TEMP/其它目录同名脚本、scripts.release 非仓库自身、workdir 子目录、复合/管道/重定向、bash -c、node -r、npm --prefix/-C/--silent → deny shell-release-bump', () => {
    const cwd = workspaceFor(['exec_running'], NPM_PACKAGE);
    mkdirSync(join(cwd, 'other'), { recursive: true });
    copyFileSync(join(cwd, 'scripts', 'release.mjs'), join(cwd, 'other', 'release.mjs'));
    copyFileSync(join(cwd, 'scripts', 'release.mjs'), join(cwd, 'scripts', 'release.js'));
    const tempDir = mkdtempSync(join(tmpdir(), 'openfeel-release-temp-'));
    tracked.push(tempDir);
    const tempScript = join(tempDir, 'release.mjs');
    copyFileSync(join(cwd, 'scripts', 'release.mjs'), tempScript);
    mkdirSync(join(cwd, 'sub'), { recursive: true });
    const commands = [
      `node "${tempScript}" --bump patch --confirm`,
      'node other/release.mjs --bump patch --confirm',
      'node scripts/release.js --bump patch --confirm',
      'node scripts/release.mjs --bump patch --confirm && rm -rf src',
      'node scripts/release.mjs --bump patch --confirm ; echo x',
      'node scripts/release.mjs --bump patch --confirm | cat',
      'node scripts/release.mjs --bump patch --confirm 2>&1 | Select-Object -First 2',
      'node scripts/release.mjs --bump patch --confirm > out.txt',
      'node scripts/release.mjs --bump patch --confirm &',
      'bash -c "node scripts/release.mjs --bump patch --confirm"',
      'pwsh -Command "node scripts/release.mjs --bump patch --confirm"',
      'node -r ./evil.mjs scripts/release.mjs --bump patch --confirm',
      'node --import ./evil.mjs scripts/release.mjs --bump patch --confirm',
      'node -e "console.log(1)" scripts/release.mjs --bump patch --confirm',
      // v1.6.8 / REQ-089 REV-001：连写（joined）选项不得被当成「脚本是 node 后第一个 token」
      'node --require=./evil.cjs scripts/release.mjs --bump patch --confirm',
      'node --import=./evil.mjs scripts/release.mjs --bump patch --confirm',
      'node -r./evil.cjs scripts/release.mjs --bump patch --confirm',
      'node -r=./evil.cjs scripts/release.mjs --bump patch --confirm',
      'node --eval=1 scripts/release.mjs --bump patch --confirm',
      'node -e"1" scripts/release.mjs --bump patch --confirm',
      'node --loader=./evil.mjs scripts/release.mjs --bump patch --confirm',
      'node --experimental-loader=./evil.mjs scripts/release.mjs --bump patch --confirm',
      'node --% scripts/release.mjs --bump patch --confirm',
      'node -- scripts/release.mjs --bump patch --confirm',
      '(node scripts/release.mjs --bump patch --confirm)',
      '{ node scripts/release.mjs --bump patch --confirm; }',
      '$(node scripts/release.mjs --bump patch --confirm)',
      '`node scripts/release.mjs --bump patch --confirm`',
      'npm --prefix ../other run release -- --bump patch --confirm',
      'pnpm -C . run release -- --bump patch --confirm',
      'npm run --silent release -- --bump patch --confirm',
      'npm run release --bump patch --confirm',
      'yarn run release --bump patch --confirm',
      'npm run release -- --bump patch --confirm 2>&1 | cat',
      'npm run release -- --bump patch --confirm && rm -rf src',
    ];
    for (const command of commands) {
      expectBumpDenied(cwd, command, 'window-ineligible');
    }
    // workdir 指向子目录 → baseDir ≠ resolvedCwd
    expectBumpDenied(cwd, 'npm run release -- --bump patch --confirm', 'window-ineligible', 'sub');
    // scripts.release 不符 / pre/postrelease 钩子 / 缺 package.json
    for (const scripts of [
      { release: 'node other/release.mjs' },
      { release: 'node scripts/release.mjs --publish' },
      { release: 'node scripts/release.mjs --skip-build' },
      { release: 'node scripts/release.mjs', prerelease: 'node evil.mjs' },
      { release: 'node scripts/release.mjs', postrelease: 'node evil.mjs' },
      {},
    ] as Array<Record<string, string>>) {
      const bad = workspaceFor(['exec_running'], { name: 'fixture', version: '1.0.0', scripts });
      expectBumpDenied(bad, `npm run release -- --bump patch --confirm`, 'window-ineligible');
    }
    const noPkg = workspaceFor(['exec_running']);
    expectBumpDenied(noPkg, 'npm run release -- --bump patch --confirm', 'window-ineligible');
    // 窗口内其它脚本照旧分类，审计绝不出现窗口 reason
    const other = workspaceFor(['exec_running'], NPM_PACKAGE);
    for (const command of ['node scripts/other.mjs --bump patch --confirm', 'npm run other -- --bump patch --confirm']) {
      const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
      guard(shellExecution(other, command));
      expect(auditLines(other).at(-1)?.reason, command).not.toBe('shell-release-bump-window');
    }
  });

  it('REV-001：窗口内环境变量/前缀赋值/包装器前缀的真实 bump → deny shell-release-bump（exact:false，不是窗口 allow）', () => {
    const commands = [
      "NODE_OPTIONS='--require=./evil.cjs' node scripts/release.mjs --bump patch --confirm",
      'NODE_OPTIONS="--import=./evil.mjs" node scripts/release.mjs --bump patch --confirm',
      'NODE_OPTIONS=--require=./evil.cjs node scripts/release.mjs --bump patch --confirm',
      'FOO=1 node scripts/release.mjs --bump patch --confirm',
      'A=1 B=2 node scripts/release.mjs --bump patch --confirm',
      'env NODE_OPTIONS=--require=./evil.cjs node scripts/release.mjs --bump patch --confirm',
      'env -i FOO=1 node scripts/release.mjs --bump patch --confirm',
      'sudo node scripts/release.mjs --bump patch --confirm',
      'command node scripts/release.mjs --bump patch --confirm',
      'time node scripts/release.mjs --bump patch --confirm',
    ];
    for (const phase of ['exec_running', 'archiving']) {
      const cwd = workspaceFor([phase]);
      for (const command of commands) {
        const row = expectBumpDenied(cwd, command, 'window-ineligible');
        expect(row.reason, `${phase}: ${command}`).not.toBe('shell-release-bump-window');
        expect(row.event, `${phase}: ${command}`).not.toBe('guard_allow');
      }
    }
  });

  it('REV-001：带脚本前选项/前缀赋值的 --dry-run 不再拿 release-dry-run-allowlisted / release-bump-allowlisted；干净预演正例回归', () => {
    for (const stages of [['exec_running'], ['plan_pending']]) {
      const label = stages[0];
      const cwd = workspaceFor(stages);
      const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
      const denyCommands = [
        'node --require=./evil.cjs scripts/release.mjs --dry-run',
        'node --require=./evil.cjs scripts/release.mjs --dry-run --bump patch',
        'node --require=./evil.cjs scripts/release.mjs --bump patch --dry-run',
        'node --import=./evil.mjs scripts/release.mjs --dry-run',
        'node -r./evil.cjs scripts/release.mjs --dry-run',
        'node -r=./evil.cjs scripts/release.mjs --dry-run',
        'node -e"1" scripts/release.mjs --dry-run',
        'node --loader=./evil.mjs scripts/release.mjs --dry-run',
        'node --experimental-loader=./evil.mjs scripts/release.mjs --dry-run',
        'node --% scripts/release.mjs --dry-run',
        "NODE_OPTIONS='--require=./evil.cjs' node scripts/release.mjs --dry-run",
        "NODE_OPTIONS='--require=./evil.cjs' node scripts/release.mjs --dry-run --bump patch",
        'FOO=1 node scripts/release.mjs --dry-run',
        'FOO=1 node scripts/release.mjs --bump patch --dry-run',
        'env NODE_OPTIONS=--require=./evil.cjs node scripts/release.mjs --dry-run',
      ];
      for (const command of denyCommands) {
        const message = guard(shellExecution(cwd, command));
        expect(typeof message, `${label}: ${command}`).toBe('string');
        const row = auditLines(cwd).at(-1)!;
        expect(row.event, `${label}: ${command}`).not.toBe('guard_allow');
        expect(row.reason, `${label}: ${command}`).not.toBe('shell-release-bump-window');
        expect(row.detail?.reason, `${label}: ${command}`).not.toBe('release-dry-run-allowlisted');
        expect(row.detail?.reason, `${label}: ${command}`).not.toBe('release-bump-allowlisted');
      }
      // v1.6.8 / REQ-092 ①：`--eval=1` 等 node 内联求值与 release 脚本同句 → 硬拒
      // `shell-indirect-exec`/`indirect`（不再回落第 4 类 warn；不拿任何 allowlist reason）
      for (const command of [
        'node --eval=1 scripts/release.mjs --dry-run',
        'node --eval=1 scripts/release.mjs --dry-run --bump patch',
      ]) {
        const message = guard(shellExecution(cwd, command));
        expect(typeof message, `${label}: ${command}`).toBe('string');
        expect(String(message).length, `${label}: ${command}`).toBeGreaterThan(0);
        const row = auditLines(cwd).at(-1)!;
        expect(row.event, `${label}: ${command}`).toBe('guard_deny');
        expect(row.decision, `${label}: ${command}`).toBe('deny');
        expect(row.reason, `${label}: ${command}`).toBe('shell-indirect-exec');
        expect(row.kind, `${label}: ${command}`).toBe('indirect');
        expect(row.event, `${label}: ${command}`).not.toBe('guard_shell_unresolved');
        expect(row.reason, `${label}: ${command}`).not.toBe('shell-release-bump-window');
        expect(row.detail?.reason, `${label}: ${command}`).not.toBe('release-dry-run-allowlisted');
        expect(row.detail?.reason, `${label}: ${command}`).not.toBe('release-bump-allowlisted');
        expect(readGuardState(cwd)?.lastDecision?.decision, `${label}: ${command}`).toBe('deny');
        expect(readGuardState(cwd)?.lastDecision?.reason, `${label}: ${command}`).toBe('shell-indirect-exec');
      }
      // 正例回归：干净 dry-run（含段首纯重定向与只读管道尾）仍走既有白名单
      expect(guard(shellExecution(cwd, 'node scripts/release.mjs --dry-run')), label).toBeUndefined();
      expect(auditLines(cwd).at(-1)?.detail?.reason, label).toBe('release-dry-run-allowlisted');
      expect(guard(shellExecution(cwd, 'node scripts/release.mjs --dry-run --bump patch')), label).toBeUndefined();
      expect(auditLines(cwd).at(-1)?.detail?.reason, label).toBe('release-bump-allowlisted');
      expect(guard(shellExecution(cwd, 'node 2>&1 scripts/release.mjs --dry-run')), label).toBeUndefined();
      expect(auditLines(cwd).at(-1)?.detail?.reason, label).toBe('release-dry-run-allowlisted');
      expect(guard(shellExecution(cwd, 'node scripts/release.mjs --bump patch --dry-run 2>&1 | Select-Object -First 2')), label).toBeUndefined();
      expect(auditLines(cwd).at(-1)?.detail?.reason, label).toBe('release-bump-allowlisted');
    }
  });

  it('窗口内 `--bump … --publish|--tag|--push|--commit-archive` 与 npm 透传 → deny release-publish（publish 优先，窗口无关）', () => {
    for (const phase of ['exec_running', 'archiving', 'plan_pending']) {
      const cwd = workspaceFor([phase], NPM_PACKAGE);
      for (const command of [
        'node scripts/release.mjs --bump patch --confirm --publish',
        'node scripts/release.mjs --bump patch --confirm --tag',
        'node scripts/release.mjs --bump patch --confirm --push',
        'node scripts/release.mjs --bump patch --confirm --commit-archive',
        'node scripts/release.mjs --bump=minor --reason x --confirm --publish',
        'node scripts/release.mjs --dry-run --bump patch --publish',
        'node scripts/release.mjs --publish',
        'npm run release -- --bump patch --confirm --push',
        'npm run release -- --bump patch --confirm --publish',
        'npm run release -- --publish',
        'pnpm run release -- --tag',
      ]) {
        const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
        const message = guard(shellExecution(cwd, command));
        expect(typeof message, `${phase}: ${command}`).toBe('string');
        expect(String(message), `${phase}: ${command}`).toContain('禁止用 shell 执行真实发布/推送参数');
        const row = auditLines(cwd).at(-1)!;
        expect(row.event, `${phase}: ${command}`).toBe('guard_deny');
        expect(row.decision, `${phase}: ${command}`).toBe('deny');
        expect(row.kind, `${phase}: ${command}`).toBe('release-publish');
        expect(row.reason, `${phase}: ${command}`).toBe('shell-release-publish');
        expect(row.reason, `${phase}: ${command}`).not.toBe('shell-release-bump-window');
      }
    }
  });

  it('窗口与非窗口下 `--dry-run --bump patch` / `--dry-run` 六步链仍 allow，审计仍是白名单 reason（node）/ 既有 class4（npm）', () => {
    for (const stages of [[], ['plan_pending'], ['exec_running'], ['done']]) {
      const label = stages.join(',') || 'empty';
      const cwd = workspaceFor(stages, NPM_PACKAGE);
      const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
      expect(guard(shellExecution(cwd, 'node scripts/release.mjs --dry-run --bump patch')), label).toBeUndefined();
      let row = auditLines(cwd).at(-1)!;
      expect(row.event, label).toBe('guard_shell_unresolved');
      expect(row.kind, label).toBe('undecidable');
      expect(row.detail?.reason, label).toBe('release-bump-allowlisted');
      expect(row.reason, label).not.toBe('shell-release-bump-window');
      expect(guard(shellExecution(cwd, 'node scripts/release.mjs --bump patch --dry-run 2>&1 | Select-Object -First 2')), label).toBeUndefined();
      expect(auditLines(cwd).at(-1)?.detail?.reason, label).toBe('release-bump-allowlisted');
      expect(guard(shellExecution(cwd, 'node scripts/release.mjs --dry-run')), label).toBeUndefined();
      row = auditLines(cwd).at(-1)!;
      expect(row.event, label).toBe('guard_shell_unresolved');
      expect(row.detail?.reason, label).toBe('release-dry-run-allowlisted');
      expect(guard(shellExecution(cwd, 'node scripts/release.mjs --dry-run --skip-build')), label).toBeUndefined();
      expect(auditLines(cwd).at(-1)?.detail?.reason, label).toBe('release-dry-run-allowlisted');
      // npm 预演仍走既有 class4 路径（不是窗口 allow，也不是 bump deny）
      expect(guard(shellExecution(cwd, 'npm run release -- --dry-run --bump patch')), label).toBeUndefined();
      row = auditLines(cwd).at(-1)!;
      expect(row.event, label).toBe('guard_shell_unresolved');
      expect(row.decision, label).toBe('warn');
      expect(row.reason, label).not.toBe('shell-release-bump');
      expect(row.reason, label).not.toBe('shell-release-bump-window');
      expect(guard(shellExecution(cwd, 'npm run release -- --bump patch --dry-run')), label).toBeUndefined();
      expect(auditLines(cwd).at(-1)?.reason, label).not.toBe('shell-release-bump-window');
    }
  });
});

/**
 * v1.6.8 / REQ-092：guard 误判与口径收口（四项）。
 * ① node 内联/前置求值与 release 脚本同句的 dry-run 形态 → 硬拒 `shell-indirect-exec`/`indirect`；
 * ③ `Out-File` 空设备目标（NUL/$null）→ `shell-no-write`/`none`，真实目标仍按 targets/相位；
 * ④ 整树 `git checkout`/`git restore` → 任何相位 deny `shell-git-restore-whole-tree`/`git-restore-whole-tree`。
 * （② `hasWriteHint` 只认命令位由 hasWriteHint 纯函数矩阵覆盖。）
 */
describe('REQ-092：guard 误判与口径收口（①内联+release 硬拒 / ③Out-File 空设备 / ④整树还原）', () => {
  const tracked: string[] = [];

  function workspaceFor(stages: string[] = []): string {
    const dir = makeReleaseWorkspace(stages, null);
    tracked.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tracked.length > 0) {
      const dir = tracked.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('① 内联求值与 release 脚本同句 → deny shell-indirect-exec/indirect（exec_running & plan_pending）；正例/真实 bump/非 release 不误伤', () => {
    const commands = [
      'node --eval=1 scripts/release.mjs --dry-run',
      'node --eval=1 scripts/release.mjs --dry-run --bump patch',
      'node --eval=1 scripts/release.mjs --bump patch --dry-run',
      'node --eval 1 scripts/release.mjs --dry-run',
      'node --print=1 scripts/release.mjs --dry-run',
      'node -p "1" scripts/release.mjs --dry-run',
      'node -e "1" scripts/release.mjs --dry-run',
      'node -e"1" scripts/release.mjs --dry-run --bump patch',
    ];
    for (const stages of [['exec_running'], ['plan_pending']]) {
      const label = stages[0];
      const cwd = workspaceFor(stages);
      const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
      for (const command of commands) {
        const message = guard(shellExecution(cwd, command));
        expect(typeof message, `${label}: ${command}`).toBe('string');
        expect(String(message).length, `${label}: ${command}`).toBeGreaterThan(0);
        const row = auditLines(cwd).at(-1)!;
        expect(row.event, `${label}: ${command}`).toBe('guard_deny');
        expect(row.decision, `${label}: ${command}`).toBe('deny');
        expect(row.reason, `${label}: ${command}`).toBe('shell-indirect-exec');
        expect(row.kind, `${label}: ${command}`).toBe('indirect');
        expect(row.reason, `${label}: ${command}`).not.toBe('shell-undecidable');
        expect(row.reason, `${label}: ${command}`).not.toBe('shell-release-bump-window');
        expect(row.detail?.reason, `${label}: ${command}`).not.toBe('release-dry-run-allowlisted');
        expect(row.detail?.reason, `${label}: ${command}`).not.toBe('release-bump-allowlisted');
        expect(readGuardState(cwd)?.lastDecision?.reason, `${label}: ${command}`).toBe('shell-indirect-exec');
      }
      // 干净 dry-run 正例仍走既有白名单
      expect(guard(shellExecution(cwd, 'node scripts/release.mjs --dry-run')), label).toBeUndefined();
      expect(auditLines(cwd).at(-1)?.detail?.reason, label).toBe('release-dry-run-allowlisted');
      expect(guard(shellExecution(cwd, 'node scripts/release.mjs --dry-run --bump patch')), label).toBeUndefined();
      expect(auditLines(cwd).at(-1)?.detail?.reason, label).toBe('release-bump-allowlisted');
      expect(guard(shellExecution(cwd, 'node scripts/release.mjs --bump patch --dry-run 2>&1 | Select-Object -First 2')), label).toBeUndefined();
      expect(auditLines(cwd).at(-1)?.detail?.reason, label).toBe('release-bump-allowlisted');
      // 真实 bump 仍先走 release-bump（不变成 shell-indirect-exec）
      const bumpMessage = guard(shellExecution(cwd, 'node --eval=1 scripts/release.mjs --bump patch --confirm'));
      expect(typeof bumpMessage, label).toBe('string');
      expect(auditLines(cwd).at(-1)?.kind, label).toBe('release-bump');
      expect(auditLines(cwd).at(-1)?.reason, label).toBe('shell-release-bump');
      // 非 release 脚本的「内联 + 脚本同句」仍按既有 F1 第 4 类（warn）
      expect(guard(shellExecution(cwd, 'node -e "console.log(1)" scripts/other.mjs')), label).toBeUndefined();
      const otherRow = auditLines(cwd).at(-1)!;
      expect(otherRow.event, label).toBe('guard_shell_unresolved');
      expect(otherRow.decision, label).toBe('warn');
      expect(otherRow.kind, label).toBe('undecidable');
      expect(otherRow.reason, label).toBe('shell-undecidable');
      // 单独只读内联零审计
      const before = auditLines(cwd).length;
      expect(guard(shellExecution(cwd, 'node -e "console.log(1)"')), label).toBeUndefined();
      expect(auditLines(cwd).length, label).toBe(before);
    }
  });

  it('③ Out-File 空设备目标 → allow shell-no-write/none（exec_running & plan_pending）；真实目标仍按 targets/相位判定', () => {
    for (const stages of [['exec_running'], ['plan_pending']]) {
      const label = stages[0];
      const cwd = workspaceFor(stages);
      const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
      const pwshExec = (command: string) => ({ name: 'pwsh', arguments: { command }, agent: { session: { header: { cwd } } } });
      for (const command of [
        'Get-Content a | Out-File NUL',
        'Out-File NUL',
        'Out-File -FilePath NUL',
        'Out-File $null',
        'Out-File -FilePath $null',
        'Out-File -Append NUL',
        'Out-File -FilePath:NUL',
      ]) {
        expect(guard(pwshExec(command)), `${label}: ${command}`).toBeUndefined();
        const row = auditLines(cwd).at(-1)!;
        expect(row.event, `${label}: ${command}`).toBe('guard_allow');
        expect(row.decision, `${label}: ${command}`).toBe('allow');
        expect(row.reason, `${label}: ${command}`).toBe('shell-no-write');
        expect(row.kind, `${label}: ${command}`).toBe('none');
      }
      // 真实目标：src/out.txt 走 targets + 相位（exec_running 允许 / plan_pending 拒绝 phase）
      const realMessage = guard(pwshExec('Get-Content a | Out-File src/out.txt'));
      const realRow = auditLines(cwd).at(-1)!;
      expect(realRow.kind, label).toBe('targets');
      expect(realRow.reason, label).not.toBe('shell-no-write');
      if (label === 'exec_running') {
        expect(realMessage, label).toBeUndefined();
        expect(realRow.event, label).toBe('guard_allow');
      } else {
        expect(typeof realMessage, label).toBe('string');
        expect(realRow.event, label).toBe('guard_deny');
        expect(realRow.reason, label).toBe('phase');
      }
      // Out-File NUL src/out.txt：NUL 被过滤，真实目标仍参与判定（不是 shell-no-write）
      const mixedMessage = guard(pwshExec('Out-File NUL src/out.txt'));
      const mixedRow = auditLines(cwd).at(-1)!;
      expect(mixedRow.kind, label).toBe('targets');
      expect(mixedRow.reason, label).not.toBe('shell-no-write');
      if (label === 'exec_running') expect(mixedMessage, label).toBeUndefined();
      else expect(typeof mixedMessage, label).toBe('string');
    }
  });

  it('④ 整树 git checkout/restore → deny shell-git-restore-whole-tree/git-restore-whole-tree（exec_running/archiving/plan_pending）；checkout main/单文件/只读保持', () => {
    for (const stages of [['exec_running'], ['archiving'], ['plan_pending']]) {
      const label = stages[0];
      const cwd = workspaceFor(stages);
      const guard = createOpenFeelGuard({ enforce: 'always', language: 'zh-CN' });
      for (const command of [
        'git checkout -- .',
        'git checkout .',
        'git checkout --',
        'git checkout -- :/',
        'git restore .',
        'git restore',
        'git restore -- .',
        'git restore :/',
        'git checkout HEAD -- .',
      ]) {
        const message = guard(shellExecution(cwd, command));
        expect(typeof message, `${label}: ${command}`).toBe('string');
        const row = auditLines(cwd).at(-1)!;
        expect(row.event, `${label}: ${command}`).toBe('guard_deny');
        expect(row.decision, `${label}: ${command}`).toBe('deny');
        expect(row.reason, `${label}: ${command}`).toBe('shell-git-restore-whole-tree');
        expect(row.kind, `${label}: ${command}`).toBe('git-restore-whole-tree');
        expect(row.paths, `${label}: ${command}`).toEqual([]);
        expect(row.reason, `${label}: ${command}`).not.toBe('git-worktree-write');
        expect(row.reason, `${label}: ${command}`).not.toBe('shell-git-whole-tree');
        expect(readGuardState(cwd)?.lastDecision?.reason, `${label}: ${command}`).toBe('shell-git-restore-whole-tree');
      }
      // 只读 / 分支切换 / 单文件在 exec_running 保持既有语义
      expect(guard(shellExecution(cwd, 'git status')), label).toBeUndefined();
      expect(auditLines(cwd).at(-1)?.reason, label).toBe('shell-no-write');
      expect(guard(shellExecution(cwd, 'git checkout -b feature-x')), label).toBeUndefined();
      expect(auditLines(cwd).at(-1)?.reason, label).toBe('shell-no-write');
      if (label === 'exec_running') {
        expect(guard(shellExecution(cwd, 'git checkout main')), label).toBeUndefined();
        expect(auditLines(cwd).at(-1)?.reason, label).toBe('git-worktree-write');
        for (const command of ['git checkout -- src/a.ts', 'git checkout -- src/', 'git restore src/a.ts']) {
          expect(guard(shellExecution(cwd, command)), command).toBeUndefined();
          const row = auditLines(cwd).at(-1)!;
          expect(row.reason, command).not.toBe('shell-git-restore-whole-tree');
          expect(row.reason, command).not.toBe('shell-git-whole-tree');
        }
      } else if (label === 'plan_pending') {
        const single = guard(shellExecution(cwd, 'git checkout -- src/a.ts'));
        expect(typeof single, label).toBe('string');
        expect(auditLines(cwd).at(-1)?.reason, label).toBe('phase');
      }
    }
  });
});
