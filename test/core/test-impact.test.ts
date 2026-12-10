/**
 * 影响面回归选择单测（v1.8.0 / REQ-077 B3b）
 *
 * 覆盖：
 * - `loadImpactMap`：合法映射 / 缺文件 / 非法 YAML / schema 非法；
 * - `computeAffected`：路由并集（声明序去重）/ 无命中兜底 / 缺 map 兜底 / 空 diff 空集；
 * - glob 子集：`**` 跨目录、`*` 单段、`?` 单字符；
 * - CLI 出口 #53：`test plan --json` 5 键固定序，且本仓 dogfood 映射命中
 *   `src/core/flow-manager.ts` → `commands` 含 `test/core`、`fallbackFull:false`；
 *   `README.md` 无映射 → `fallbackFull:true` + `commands:['npm test']`。
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Command } from 'commander';

import {
  FALLBACK_COMMAND,
  computeAffected,
  globToRegExp,
  loadImpactMap,
  normalizeChangedFiles,
  type ImpactMap,
} from '../../src/core/test-impact.js';
import { registerTestCommand } from '../../src/commands/test.js';

/** 建一个临时项目目录（按需写 .openfeel/impact.yaml）。 */
function makeProject(yaml?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'openfeel-test-impact-'));
  if (yaml !== undefined) {
    mkdirSync(join(dir, '.openfeel'), { recursive: true });
    writeFileSync(join(dir, '.openfeel', 'impact.yaml'), yaml, 'utf-8');
  }
  return dir;
}

/** 固定映射（避免依赖本仓 dogfood 文件，纯函数用例自带输入）。 */
const MAP: ImpactMap = {
  default: 'full',
  routes: [
    { match: 'src/core/**', commands: ['npx vitest run test/core', 'npx vitest run test/commands'] },
    { match: 'src/commands/**', commands: ['npx vitest run test/commands'] },
    { match: 'docs/**', commands: [] },
  ],
};

/** 在进程内跑一次 `test plan`，返回 stdout 行（stderr 忽略）。 */
function runPlan(projectPath: string, argv: string[]): string[] {
  const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(projectPath);
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    const program = new Command();
    program.name('openfeel');
    registerTestCommand(program);
    program.parse(['node', 'openfeel', 'test', 'plan', ...argv]);
    return logSpy.mock.calls.map((call) => String(call[0]));
  } finally {
    logSpy.mockRestore();
    cwdSpy.mockRestore();
  }
}

const projects: string[] = [];

afterEach(() => {
  while (projects.length > 0) {
    const dir = projects.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe('loadImpactMap（REQ-077 B3b）', () => {
  it('合法映射：routes 读回，commands 缺省为空数组', () => {
    const dir = makeProject([
      'default: full',
      'routes:',
      "  - match: 'src/core/**'",
      '    commands:',
      "      - 'npx vitest run test/core'",
      "  - match: 'docs/**'",
      '',
    ].join('\n'));
    projects.push(dir);
    const loaded = loadImpactMap(dir);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.map.routes).toHaveLength(2);
      expect(loaded.map.routes[0].commands).toEqual(['npx vitest run test/core']);
      expect(loaded.map.routes[1].commands).toEqual([]);
      expect(loaded.map.default).toBe('full');
    }
  });

  it('缺文件 → ok:false missing', () => {
    const dir = makeProject();
    projects.push(dir);
    const loaded = loadImpactMap(dir);
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) expect(loaded.reason).toBe('missing');
  });

  it('非法 YAML → ok:false invalid-yaml', () => {
    const dir = makeProject('routes: [\n  - match: "x"\n');
    projects.push(dir);
    const loaded = loadImpactMap(dir);
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) expect(loaded.reason.startsWith('invalid-yaml')).toBe(true);
  });

  it('schema 非法（routes 不是数组）→ ok:false invalid-schema', () => {
    const dir = makeProject('routes: 42\n');
    projects.push(dir);
    const loaded = loadImpactMap(dir);
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) expect(loaded.reason.startsWith('invalid-schema')).toBe(true);
  });
});

describe('computeAffected（REQ-077 B3b）', () => {
  it('命中多条路由 → 并集去重，保持声明序', () => {
    const plan = computeAffected(['src/core/flow-manager.ts', 'src/commands/flow.ts'], MAP);
    expect(plan.fallbackFull).toBe(false);
    expect(plan.source).toBe('impact.yaml');
    expect(plan.commands).toEqual([
      'npx vitest run test/core',
      'npx vitest run test/commands',
    ]);
  });

  it('路径归一化：反斜杠 / ./ 前缀 / 重复 → 去重保序', () => {
    expect(normalizeChangedFiles(['src\\core\\a.ts', './src/core/a.ts', 'src/core/a.ts', '']))
      .toEqual(['src/core/a.ts']);
  });

  it('无命中（README.md）→ 兜底全量', () => {
    const plan = computeAffected(['README.md'], MAP);
    expect(plan.fallbackFull).toBe(true);
    expect(plan.commands).toEqual([FALLBACK_COMMAND]);
    expect(plan.source).toBe('fallback');
    expect(plan.changedFiles).toEqual(['README.md']);
  });

  it('缺 map（null）→ 兜底全量；缺 map（undefined）同', () => {
    for (const map of [null, undefined]) {
      const plan = computeAffected(['src/core/a.ts'], map);
      expect(plan.fallbackFull).toBe(true);
      expect(plan.commands).toEqual([FALLBACK_COMMAND]);
      expect(plan.source).toBe('fallback');
    }
  });

  it('空 diff → 空命令集（不是全量兜底）', () => {
    const plan = computeAffected([], MAP);
    expect(plan.changedFiles).toEqual([]);
    expect(plan.commands).toEqual([]);
    expect(plan.fallbackFull).toBe(false);
    expect(plan.source).toBe('impact.yaml');
  });

  it('命中但 commands 为空 → 视为无命中，兜底全量（不接受假绿）', () => {
    const plan = computeAffected(['docs/readme.md'], MAP);
    expect(plan.fallbackFull).toBe(true);
    expect(plan.commands).toEqual([FALLBACK_COMMAND]);
  });
});

describe('globToRegExp（影响面 match 子集）', () => {
  it('`**` 跨目录，`*` 单段，`?` 单字符', () => {
    const core = globToRegExp('src/core/**');
    expect(core.test('src/core/flow-manager.ts')).toBe(true);
    expect(core.test('src/core/sub/deep.ts')).toBe(true);
    expect(core.test('src/coreX/a.ts')).toBe(false);

    const single = globToRegExp('src/*.ts');
    expect(single.test('src/a.ts')).toBe(true);
    expect(single.test('src/sub/a.ts')).toBe(false);

    const any = globToRegExp('**/*.test.ts');
    expect(any.test('a.test.ts')).toBe(true);
    expect(any.test('test/core/a.test.ts')).toBe(true);

    const one = globToRegExp('src/a?.ts');
    expect(one.test('src/ab.ts')).toBe(true);
    expect(one.test('src/abc.ts')).toBe(false);
  });
});

describe('出口 #53：test plan --json（REQ-077 B3b）', () => {
  it('键序固定为 schemaVersion,changedFiles,commands,fallbackFull,source', () => {
    const dir = makeProject('routes: []\n');
    projects.push(dir);
    const lines = runPlan(dir, ['--json', '--files', 'README.md']);
    expect(lines).toHaveLength(1);
    const doc = JSON.parse(lines[0]);
    expect(Object.keys(doc)).toEqual([
      'schemaVersion',
      'changedFiles',
      'commands',
      'fallbackFull',
      'source',
    ]);
    expect(doc.schemaVersion).toBe(1);
    expect(doc.fallbackFull).toBe(true);
    expect(doc.commands).toEqual([FALLBACK_COMMAND]);
    expect(doc.source).toBe('fallback');
  });

  it('本仓 dogfood：src/core/flow-manager.ts 命中 test/core，fallbackFull:false', () => {
    const lines = runPlan(process.cwd(), ['--json', '--files', 'src/core/flow-manager.ts']);
    expect(lines).toHaveLength(1);
    const doc = JSON.parse(lines[0]);
    expect(doc.fallbackFull).toBe(false);
    expect(doc.source).toBe('impact.yaml');
    expect(doc.commands.some((command: string) => command.includes('test/core'))).toBe(true);
  });

  it('本仓 dogfood：README.md 无映射 → 兜底全量', () => {
    const lines = runPlan(process.cwd(), ['--json', '--files', 'README.md']);
    const doc = JSON.parse(lines[0]);
    expect(doc.fallbackFull).toBe(true);
    expect(doc.commands).toEqual([FALLBACK_COMMAND]);
    expect(doc.source).toBe('fallback');
  });

  it('人类输出：命令一行一条，可直接复制执行', () => {
    const dir = makeProject([
      'routes:',
      "  - match: 'src/**'",
      '    commands:',
      "      - 'npx vitest run test/core'",
      "      - 'npx vitest run test/commands'",
      '',
    ].join('\n'));
    projects.push(dir);
    const lines = runPlan(dir, ['--files', 'src/a.ts']);
    expect(lines).toContain('npx vitest run test/core');
    expect(lines).toContain('npx vitest run test/commands');
  });

  it('人类输出：无法读取 git diff（非仓库目录）→ 兜底全量并给出说明', () => {
    const dir = makeProject('routes:\n  - match: \'src/**\'\n    commands: [\'npx vitest run test/core\']\n');
    projects.push(dir);
    const lines = runPlan(dir, ['--files', '']);
    // --files 为空串 → 走 git diff；临时目录不是仓库 → 兜底全量
    expect(lines.join('\n')).toContain('npm test');
    expect(lines.join('\n')).toContain('git diff');
  });
});
