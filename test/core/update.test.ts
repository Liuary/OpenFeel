/**
 * update 单元测试
 * 测试 updateProject 在隔离 HOME 下的全局部署行为（~/.config/opencode、~/.openfeel）。
 * mock homedir 隔离，不污染真实主目录。
 * v1.6.5 / REQ-072 A72.3：同类全局路径用例硬化 —— `CLAUDE_CONFIG_DIR`（`global-paths.ts`
 * 唯一的 env 分支）显式钉到临时 home 下（取值与 `join(homeDir,'.claude')` 相同，行为不变），
 * 且**逐键保存/恢复**原有 env（不再 delete 后不管），并断言真实用户全局文件哈希前后不变。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// mock homedir（vi.hoisted 变体；回调内不可引用外层 import）
const mockHome = vi.hoisted(() => ({ dir: '' }));
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: () => mockHome.dir };
});

// 备份失败注入开关（op-005 集成层：备份失败 → 目标未写入 + anomaly）
const backupMock = vi.hoisted(() => ({ failFor: null as string | null }));
vi.mock('../../src/core/backup.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/backup.js')>();
  return {
    ...actual,
    backupFileBeforeWrite: (absPath: string, opts: Parameters<typeof actual.backupFileBeforeWrite>[1]) => {
      if (backupMock.failFor && absPath === backupMock.failFor) {
        throw new actual.BackupError(absPath, new Error('injected backup failure'));
      }
      return actual.backupFileBeforeWrite(absPath, opts);
    },
  };
});

import { updateProject, supportedTools } from '../../src/core/update.js';
import { resetBackupSetCache } from '../../src/core/backup.js';
import { createUpdateState, saveUpdateState, hashContent, getOpenfeelVersion } from '../../src/core/update-state.js';
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { getClaudeMdPath, getClaudeAgentsDir, getClaudeSkillsDir, getClaudeSettingsPath } from '../../src/core/global-paths.js';
import { tmpdir } from 'node:os';
import { splitFrontmatter } from '../../src/core/managed-region.js';

/**
 * 真实用户主目录（在任何 beforeEach 改写 env 之前取；本文件 mock 了 `node:os`）。
 * 用途与 migrate.test.ts 一致：A72.3 的「真实用户文件零变化」取证。
 */
const REAL_HOME = (process.env.USERPROFILE || process.env.HOME || '').trim();

/** 真实用户会被 update 写到的全局文件（opencode 全局面 + 全局 state + claude 面）。 */
const REAL_GLOBAL_FILES: string[] = REAL_HOME === ''
  ? []
  : [
    join(REAL_HOME, '.config', 'opencode', 'opencode.jsonc'),
    join(REAL_HOME, '.openfeel', 'update_state.json'),
    join(REAL_HOME, '.claude', 'CLAUDE.md'),
    join(REAL_HOME, '.claude', 'settings.json'),
  ];

/** 文件内容 sha256（不存在 → `'absent'`）。 */
function fileHash(absPath: string): string {
  if (!existsSync(absPath)) return 'absent';
  return createHash('sha256').update(readFileSync(absPath)).digest('hex');
}

/** 模块求值时先记下真实全局文件哈希。 */
const realGlobalBefore = new Map(REAL_GLOBAL_FILES.map((p) => [p, fileHash(p)]));

/** A72.3 取证：真实用户全局文件必须**逐字节不变**（不存在也必须仍不存在）。 */
function assertRealGlobalFilesUnchanged(when: string): void {
  for (const [absPath, before] of realGlobalBefore) {
    expect(`${when} ${absPath} ${fileHash(absPath)}`).toBe(`${when} ${absPath} ${before}`);
  }
}

/** 全局 opencode 目录（基于 mock home） */
function globalOpencodeDir(): string {
  return join(mockHome.dir, '.config', 'opencode');
}
/** 全局 agents 目录 */
function globalAgentsDir(): string {
  return join(globalOpencodeDir(), 'agents');
}
/** 全局 skills 目录 */
function globalSkillsDir(): string {
  return join(globalOpencodeDir(), 'skills');
}
/** 全局旧 core.md 路径（v1.1.1 废弃，仅兼容检测/清理断言用） */
function globalCoreMdPath(): string {
  return join(globalOpencodeDir(), 'openfeel', 'core.md');
}
/** 全局 AGENTS.md 路径（v1.1.1 约束唯一权威） */
function globalAgentsMdPath(): string {
  return join(globalOpencodeDir(), 'AGENTS.md');
}
/** 全局 opencode.jsonc 路径 */
function globalJsoncPath(): string {
  return join(globalOpencodeDir(), 'opencode.jsonc');
}
/** 全局 update_infos.md 路径（基于 mock home） */
function updateInfosPath(): string {
  return join(mockHome.dir, '.openfeel', 'update_infos.md');
}

/** 去除文件中控制区标记行（模拟 stage-37 存量无标记文件） */
function stripMarkers(filePath: string): void {
  const content = readFileSync(filePath, 'utf-8');
  const stripped = content
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      return t !== '<!-- openfeel:begin -->' && t !== '<!-- openfeel:end -->';
    })
    .join('\n');
  writeFileSync(filePath, stripped, 'utf-8');
}

/** 去除全部全局受管文件的控制区标记（agents + skills + AGENTS.md） */
function stripAllGlobalMarkers(): void {
  for (const dir of [globalAgentsDir(), globalSkillsDir()]) {
    if (!existsSync(dir)) {
      continue;
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = entry.isDirectory() ? join(dir, entry.name, 'SKILL.md') : join(dir, entry.name);
      if (existsSync(p)) {
        stripMarkers(p);
      }
    }
  }
  if (existsSync(globalAgentsMdPath())) {
    stripMarkers(globalAgentsMdPath());
  }
}

/**
 * v1.6.8 / REQ-091：并行负载下已知慢用例的显式超时。
 * `updateProject` 每次真实写盘都向隔离临时 HOME 部署约 34 个 agent/skill/AGENTS/配置文件，
 * 多次调用（≥2 次）的用例与重模块加载用例在并行负载下曾撞 Vitest 默认 5s 超时（单跑绿）；
 * 仅对这些已知慢用例放宽到 30_000ms（单跑实测最慢约 1.8s，≈16× 余量），其余用例保持默认 5s 灵敏度。
 * 不改用例名、函数体、断言与 isolation；产品逻辑零改动。
 */
const SLOW_UPDATE_TEST_TIMEOUT_MS = 30_000;

describe('updateProject', () => {
  let tmpDir: string;
  let homeDir: string;
  /** 本机原有的 env 值（**逐键恢复**；v1.6.5 / A72.3 之前是 delete 后不管）。 */
  let savedEnv: Record<'HOME' | 'USERPROFILE' | 'CLAUDE_CONFIG_DIR', string | undefined>;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'openfeel-update-test-'));
    homeDir = mkdtempSync(join(tmpdir(), 'openfeel-home-'));
    mockHome.dir = homeDir;
    backupMock.failFor = null;
    resetBackupSetCache();
    // A72.3 全局路径隔离：`global-paths.ts` 唯一的 env 分支是 `CLAUDE_CONFIG_DIR`
    // （`:102-104`，非空即优先）。显式钉到 `join(homeDir,'.claude')` —— 与「env 为空
    // 时回落到 mock homedir」等价（本文件多处断言 `join(homeDir,'.claude')` 存在/不存在），
    // 但不再依赖「本机恰好没设这个变量」。HOME/USERPROFILE 同指 tmp，覆盖走 env 的取法。
    savedEnv = {
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    };
    process.env.HOME = homeDir;
    process.env.USERPROFILE = homeDir;
    process.env.CLAUDE_CONFIG_DIR = join(homeDir, '.claude');
  });

  afterEach(() => {
    // 先取证再删临时 home：真实用户文件在本轮用例结束后必须仍然零变化。
    assertRealGlobalFilesUnchanged('afterEach');
    rmSync(tmpDir, { recursive: true, force: true });
    rmSync(homeDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) { delete process.env[key]; } else { process.env[key] = value; }
    }
  });

  it('应创建 10 个全局 Agent 定义文件', () => {
    updateProject(tmpDir);
    const agentsDir = globalAgentsDir();

    expect(existsSync(join(agentsDir, 'feel.md'))).toBe(true);
    expect(existsSync(join(agentsDir, 'openfeel-planner.md'))).toBe(true);
    expect(existsSync(join(agentsDir, 'openfeel-schemer.md'))).toBe(true);
    expect(existsSync(join(agentsDir, 'openfeel-executor.md'))).toBe(true);
    expect(existsSync(join(agentsDir, 'openfeel-reviewer.md'))).toBe(true);
    expect(existsSync(join(agentsDir, 'openfeel-feel-tester.md'))).toBe(true);
    expect(existsSync(join(agentsDir, 'openfeel-archiver.md'))).toBe(true);
    expect(existsSync(join(agentsDir, 'openfeel-utility.md'))).toBe(true);
    expect(existsSync(join(agentsDir, 'openfeel-vision.md'))).toBe(true);
    expect(existsSync(join(agentsDir, 'openfeel-explorer.md'))).toBe(true);

    // 项目精简：无 .opencode/
    expect(existsSync(join(tmpDir, '.opencode'))).toBe(false);
  });

  it('feel.md 应包含 mode: primary 和正确的 YAML frontmatter', () => {
    updateProject(tmpDir);
    const feelContent = readFileSync(join(globalAgentsDir(), 'feel.md'), 'utf-8');

    expect(feelContent).toContain('---');
    expect(feelContent).toContain('mode: primary');
    expect(feelContent).toContain('color: "#8B5CF6"');
    expect(feelContent).toContain('你是 Feel');
  });

  it('应创建全部 22 个 Skill 定义文件（全局）', () => {
    updateProject(tmpDir);
    const skillsDir = globalSkillsDir();

    const expectedSkills = [
      'openfeel-bug-acceptance',
      'openfeel-check-kb',
      'openfeel-get-bugs',
      'openfeel-get-stage-status',
      'openfeel-logging',
      'openfeel-memory',
      'openfeel-model-check',
      'openfeel-search-kb',
      'openfeel-sync-status',
      'openfeel-update-stage-status',
      'openfeel-agent-model-check',
      'openfeel-model-config',
      'openfeel-recover',
      'openfeel-roadmap',
      'openfeel-health',
      'openfeel-wizard',
      'openfeel-workspace',
      'openfeel-tool-usage',
      'openfeel-cli-usage',
      'openfeel-context-hygiene',
      'openfeel-delegation',
      'openfeel-req',
    ];

    for (const skillName of expectedSkills) {
      const skillFile = join(skillsDir, skillName, 'SKILL.md');
      expect(existsSync(skillFile)).toBe(true);
    }
  });

  it('SKILL.md 应包含正确的 YAML frontmatter', () => {
    updateProject(tmpDir);
    const skillContent = readFileSync(
      join(globalSkillsDir(), 'openfeel-bug-acceptance', 'SKILL.md'),
      'utf-8',
    );

    expect(skillContent).toContain('name: openfeel-bug-acceptance');
    expect(skillContent).toContain('description: 标准化 Bug 验收流程');
  });

  it('应创建全局 AGENTS.md 与全局/项目 opencode.jsonc（无前置文件时）', () => {
    updateProject(tmpDir);

    // 全局 AGENTS.md（约束唯一权威）
    expect(existsSync(globalAgentsMdPath())).toBe(true);
    // 全局旧 core.md 不再创建
    expect(existsSync(globalCoreMdPath())).toBe(false);

    // 全局 opencode.jsonc = 框架级（无 instructions：全局 AGENTS.md 自动加载）
    expect(existsSync(globalJsoncPath())).toBe(true);
    const globalJsonc = JSON.parse(readFileSync(globalJsoncPath(), 'utf-8'));
    expect(globalJsonc.$schema).toBe('https://opencode.ai/config.json');
    expect(globalJsonc.default_agent).toBe('feel');
    expect(globalJsonc.instructions).toBeUndefined();
    expect(globalJsonc.skills).toBeUndefined();
    expect(globalJsonc.experimental).toBeUndefined();

    // 项目 opencode.jsonc = 最小覆盖（仅 $schema）
    const projectJsoncPath = join(tmpDir, 'opencode.jsonc');
    expect(existsSync(projectJsoncPath)).toBe(true);
    const projectJsonc = JSON.parse(readFileSync(projectJsoncPath, 'utf-8'));
    expect(projectJsonc).toEqual({ $schema: 'https://opencode.ai/config.json' });
    expect(projectJsonc.instructions).toBeUndefined();
    expect(projectJsonc.skills).toBeUndefined();
    expect(projectJsonc.default_agent).toBeUndefined();
  });

  it('应合并已有全局 opencode.jsonc：保留用户字段 + 覆盖 default_agent + 清理废弃 core.md 引用', () => {
    // 预置含用户自定义字段、注释、废弃 core.md instructions 的全局 opencode.jsonc
    mkdirSync(join(globalOpencodeDir()), { recursive: true });
    const existing = `{
  // 用户注释
  "$schema": "https://opencode.ai/config.json",
  "default_agent": "code",
  "permission": "allow",
  "instructions": ["${globalCoreMdPath().replace(/\\/g, '\\\\')}", "/user/custom.md"],
  "agent": { "custom": { "model": "x/y" } },
  "experimental": { "foo": true }
}
`;
    writeFileSync(globalJsoncPath(), existing, 'utf-8');

    updateProject(tmpDir);

    const content = readFileSync(globalJsoncPath(), 'utf-8');
    expect(content).not.toContain('// 用户注释');
    const parsed = JSON.parse(content);
    // 用户字段保留（passthrough）
    expect(parsed.permission).toBe('allow');
    expect(parsed.agent.custom).toEqual({ model: 'x/y' });
    expect(parsed.experimental.foo).toBe(true);
    // default_agent 覆盖为 feel
    expect(parsed.default_agent).toBe('feel');
    // 废弃 core.md 引用被清理，用户自定义 instructions 保留
    expect(parsed.instructions).toContain('/user/custom.md');
    expect(parsed.instructions).not.toContain(globalCoreMdPath());
    // 框架不写 skills
    expect(parsed.skills).toBeUndefined();
    // 无 agent_manager_tool
    expect(parsed.experimental.agent_manager_tool).toBeUndefined();
  });

  it('已有项目 opencode.jsonc 时保留不动（不写 instructions/skills）', () => {
    const existing = `{
  "$schema": "https://opencode.ai/config.json",
  "agent": { "custom": { "model": "x/y" } }
}
`;
    writeFileSync(join(tmpDir, 'opencode.jsonc'), existing, 'utf-8');

    updateProject(tmpDir);

    const parsed = JSON.parse(readFileSync(join(tmpDir, 'opencode.jsonc'), 'utf-8'));
    expect(parsed.agent.custom).toEqual({ model: 'x/y' });
    expect(parsed.instructions).toBeUndefined();
    expect(parsed.skills).toBeUndefined();
  });

  it('重复调用不重复创建，第二次全部 skipped（34）', () => {
    const result1 = updateProject(tmpDir);
    expect(result1.created.length).toBeGreaterThan(0);
    expect(result1.updated.length).toBe(0);

    const result2 = updateProject(tmpDir);
    expect(result2.created.length).toBe(0);
    expect(result2.updated.length).toBe(0);
    // 33 全局部署文件（10 agents + 22 skills + 1 全局 AGENTS.md）+ 项目 opencode.jsonc = 34
    // （全局 opencode.jsonc 走 merge + state hash，不计入返回列表）
    expect(result2.skipped.length).toBe(34);
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('手动修改全局 agent（无标记）第二次 update 追加受管区而非冲突（三态）', () => {
    updateProject(tmpDir);

    // 手动改写全局 openfeel-planner.md（模拟用户本地修改，去除标记）
    const plannerPath = join(globalAgentsDir(), 'openfeel-planner.md');
    const modified = 'modified content\n';
    writeFileSync(plannerPath, modified, 'utf-8');

    const result2 = updateProject(tmpDir);
    expect(result2.conflicts).not.toContain(plannerPath);
    expect(result2.appended).toContain(plannerPath);
    expect(result2.updated).not.toContain(plannerPath);

    // 用户内容保留在标记区外，框架内容以受管区追加
    const content = readFileSync(plannerPath, 'utf-8');
    expect(content.startsWith('modified content')).toBe(true);
    expect(content).toContain('<!-- openfeel:begin -->');
    expect(content).toContain('你是 openfeel-planner（计划官）');
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('REV-001（三态）：追加后 hash 同步更新到全局 state，第三次走区内替换（updated）', () => {
    updateProject(tmpDir);

    // 改写全局 openfeel-planner.md（无标记）→ 追加
    const plannerPath = join(globalAgentsDir(), 'openfeel-planner.md');
    writeFileSync(plannerPath, 'user modified openfeel-planner\n', 'utf-8');

    const result2 = updateProject(tmpDir);
    expect(result2.appended).toContain(plannerPath);

    // 追加后 state 记录 clean + 新 hash（D38-1）
    const globalStatePath = join(mockHome.dir, '.openfeel', 'update_state.json');
    const state = JSON.parse(readFileSync(globalStatePath, 'utf-8'));
    expect(state.files[plannerPath].status).toBe('clean');

    // 第三次：文件已含标记（追加即建区）→ 不再重复追加，走区内替换
    const result3 = updateProject(tmpDir);
    expect(result3.appended).not.toContain(plannerPath);
    expect(result3.updated).toContain(plannerPath);
    const content3 = readFileSync(plannerPath, 'utf-8');
    expect(content3).toContain('你是 openfeel-planner（计划官）');
    expect(content3).toContain('user modified openfeel-planner');
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('REV-003 场景 2：空全局 state 文件行为同首次 update', () => {
    const globalOpenfeelDir = join(mockHome.dir, '.openfeel');
    mkdirSync(globalOpenfeelDir, { recursive: true });
    writeFileSync(
      join(globalOpenfeelDir, 'update_state.json'),
      JSON.stringify({ version: '1.0', last_update: '', openfeel_version: '', files: {} }),
      'utf-8',
    );

    const result = updateProject(tmpDir);
    expect(result.created.length).toBeGreaterThan(0);
    expect(existsSync(join(globalAgentsDir(), 'feel.md'))).toBe(true);

    const newState = JSON.parse(readFileSync(join(globalOpenfeelDir, 'update_state.json'), 'utf-8'));
    expect(newState.files[join(globalAgentsDir(), 'feel.md')].status).toBe('clean');
  });

  it('无标记 hash 不匹配 → 追加 + 写 update_infos.md（不再写 update_conflicts）', () => {
    updateProject(tmpDir);

    const plannerPath = join(globalAgentsDir(), 'openfeel-planner.md');
    writeFileSync(plannerPath, 'user modified openfeel-planner\n', 'utf-8');

    const result = updateProject(tmpDir);
    expect(result.appended).toContain(plannerPath);
    expect(result.conflicts).toHaveLength(0);

    // update_infos.md 记录追加条目（绝对路径）
    expect(existsSync(updateInfosPath())).toBe(true);
    const infos = readFileSync(updateInfosPath(), 'utf-8');
    expect(infos).toContain('## 追加');
    expect(infos).toContain(plannerPath);

    // 三态下不再产生 update_conflicts/ 标记文件
    expect(existsSync(join(mockHome.dir, '.openfeel', 'update_conflicts'))).toBe(false);
    // 区外用户内容保留
    expect(readFileSync(plannerPath, 'utf-8').startsWith('user modified openfeel-planner')).toBe(true);
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('无冲突时不写入 update_conflicts/ 目录', () => {
    updateProject(tmpDir);
    expect(existsSync(join(mockHome.dir, '.openfeel', 'update_conflicts'))).toBe(false);
    expect(existsSync(join(tmpDir, '.openfeel', 'update_conflicts'))).toBe(false);
  });

  it('UpdateResult 包含 conflicts 字段（类型与运行时）', () => {
    const result = updateProject(tmpDir);
    expect(Array.isArray(result.conflicts)).toBe(true);
    expect(result.conflicts.length).toBe(0);
  });

  it('返回的 created 列表应包含全局绝对路径与项目 opencode.jsonc', () => {
    const result = updateProject(tmpDir);

    expect(result.created).toContain(join(globalAgentsDir(), 'feel.md'));
    expect(result.created).toContain(join(globalAgentsDir(), 'openfeel-planner.md'));
    expect(result.created).toContain(join(globalAgentsDir(), 'openfeel-feel-tester.md'));

    expect(result.created).toContain(join(globalSkillsDir(), 'openfeel-bug-acceptance', 'SKILL.md'));
    expect(result.created).toContain(join(globalSkillsDir(), 'openfeel-check-kb', 'SKILL.md'));

    expect(result.created).toContain('opencode.jsonc');
  });

  it('update_state 双份：全局资产落 ~/.openfeel，项目资产落项目 .openfeel', () => {
    updateProject(tmpDir);

    const globalStatePath = join(mockHome.dir, '.openfeel', 'update_state.json');
    const projectStatePath = join(tmpDir, '.openfeel', 'update_state.json');
    expect(existsSync(globalStatePath)).toBe(true);
    expect(existsSync(projectStatePath)).toBe(true);

    const globalState = JSON.parse(readFileSync(globalStatePath, 'utf-8'));
    // 全局 state key 为绝对路径
    expect(globalState.files[join(globalAgentsDir(), 'feel.md')]).toBeDefined();
    expect(globalState.files[globalAgentsMdPath()]).toBeDefined();
    expect(globalState.files[globalJsoncPath()]).toBeDefined();

    const projectState = JSON.parse(readFileSync(projectStatePath, 'utf-8'));
    expect(projectState.files['opencode.jsonc']).toBeDefined();
    // 项目 state 不含全局绝对路径
    expect(projectState.files[join(globalAgentsDir(), 'feel.md')]).toBeUndefined();
  });

  it('legacy 布局：项目含 .opencode/agents 时输出 migrate 提示且不迁移/删除', () => {
    const legacyDir = join(tmpDir, '.opencode', 'agents');
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, 'feel.md'), 'legacy content', 'utf-8');

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      updateProject(tmpDir);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('openfeel migrate'));
    } finally {
      warnSpy.mockRestore();
    }

    // 不删除/迁移 legacy 目录
    expect(existsSync(join(legacyDir, 'feel.md'))).toBe(true);
    expect(readFileSync(join(legacyDir, 'feel.md'), 'utf-8')).toBe('legacy content');
  });

  it('schema 校验：全局 jsonc 无 skills 映射、无 agent_manager_tool、$schema 正确', () => {
    updateProject(tmpDir);
    const raw = readFileSync(globalJsoncPath(), 'utf-8');
    const parsed = JSON.parse(raw);
    expect(raw).not.toContain('.opencode/skills/');
    expect(parsed.$schema).toBe('https://opencode.ai/config.json');
    expect(parsed.skills).toBeUndefined();
    expect(parsed.experimental?.agent_manager_tool).toBeUndefined();
  });

  // ── v1.1.1：update 收敛（不再部署项目 AGENTS.md；全局约束改全局 AGENTS.md） ──

  it('update 不写项目 AGENTS.md，全局部署目标为全局 AGENTS.md', () => {
    updateProject(tmpDir, ['opencode'], 'zh-CN', { lang: 'zh-CN' });
    // 项目根不产生 AGENTS.md
    expect(existsSync(join(tmpDir, 'AGENTS.md'))).toBe(false);
    // 全局 AGENTS.md 已部署，旧 core.md 不存在
    expect(existsSync(globalAgentsMdPath())).toBe(true);
    expect(existsSync(globalCoreMdPath())).toBe(false);
  });

  it('存量项目 AGENTS.md 保留不动（属用户项目约束）', () => {
    const existing = '# 用户项目约束\n\n> 本文档为 测试项目 核心约束层';
    writeFileSync(join(tmpDir, 'AGENTS.md'), existing, 'utf-8');

    const result = updateProject(tmpDir, ['opencode'], 'zh-CN', { lang: 'en' });

    expect(readFileSync(join(tmpDir, 'AGENTS.md'), 'utf-8')).toBe(existing);
    expect(result.created).not.toContain('AGENTS.md');
    expect(result.updated).not.toContain('AGENTS.md');
    expect(result.appended).not.toContain('AGENTS.md');
    // 全局资产正常更新
    expect(existsSync(join(globalAgentsDir(), 'feel.md'))).toBe(true);
  });

  it('全局 state 的 core.md key → 全局 AGENTS.md key 一次性重映射（REV-1910）', () => {
    mkdirSync(join(mockHome.dir, '.openfeel'), { recursive: true });
    writeFileSync(
      join(mockHome.dir, '.openfeel', 'update_state.json'),
      JSON.stringify({
        version: '1.0', last_update: '', openfeel_version: getOpenfeelVersion(),
        files: { [globalCoreMdPath()]: { hash: 'deadbeef', status: 'clean' } },
      }),
      'utf-8',
    );

    updateProject(tmpDir);

    const state = JSON.parse(readFileSync(join(mockHome.dir, '.openfeel', 'update_state.json'), 'utf-8'));
    expect(state.files[globalCoreMdPath()]).toBeUndefined();
    expect(state.files[globalAgentsMdPath()]).toBeDefined();
  });

  it('子命令正确注册（程序包含 update 命令）', async () => {
    const { program } = await import('../../src/cli/index.js');
    const commands = program.commands.map((cmd: { name: () => string }) => cmd.name());
    expect(commands).toContain('update');
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('saveUpdateState 写出合法 JSON（原子写）', () => {
    // 覆盖 createUpdateState 使用 mock homedir 下的临时项目（getStatePath 用 projectPath，无全局依赖）
    const state = createUpdateState(tmpDir, { 'a.md': 'x' });
    saveUpdateState(tmpDir, state);
    const raw = readFileSync(join(tmpDir, '.openfeel', 'update_state.json'), 'utf-8');
    expect(raw.endsWith('\n')).toBe(true);
    expect(() => JSON.parse(raw)).not.toThrow();
  });

  // ── 三态（控制区标记 + hash 兜底）测试 ──

  it('created：全局 agent/skill/AGENTS.md 均含控制区标记', () => {
    const result = updateProject(tmpDir);

    const feelPath = join(globalAgentsDir(), 'feel.md');
    expect(result.created).toContain(feelPath);
    const feel = readFileSync(feelPath, 'utf-8');
    expect(feel).toContain('<!-- openfeel:begin -->');
    expect(feel).toContain('<!-- openfeel:end -->');

    expect(readFileSync(globalAgentsMdPath(), 'utf-8')).toContain('<!-- openfeel:begin -->');
    expect(readFileSync(join(globalSkillsDir(), 'openfeel-check-kb', 'SKILL.md'), 'utf-8')).toContain('<!-- openfeel:begin -->');
  });

  it('含标记文件：篡改区内 + 区外用户内容 → 只替换区内、区外逐字符保留（updated）', () => {
    updateProject(tmpDir);

    const feelPath = join(globalAgentsDir(), 'feel.md');
    const original = readFileSync(feelPath, 'utf-8');
    const tampered =
      original.replace('<!-- openfeel:begin -->\n', '<!-- openfeel:begin -->\nINJECTED_TAMPER\n') +
      '\n## 用户自定义区外内容\n用户段落\n';
    writeFileSync(feelPath, tampered, 'utf-8');

    const result = updateProject(tmpDir);
    expect(result.updated).toContain(feelPath);

    const after = readFileSync(feelPath, 'utf-8');
    expect(after).not.toContain('INJECTED_TAMPER');
    expect(after).toContain('你是 Feel');
    // 区外后缀逐字符保留
    expect(after).toContain('\n## 用户自定义区外内容\n用户段落\n');
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('含标记且区内与 incoming 一致 → skipped（REV-901）', () => {
    updateProject(tmpDir);
    const feelPath = join(globalAgentsDir(), 'feel.md');
    const before = readFileSync(feelPath, 'utf-8');

    const result2 = updateProject(tmpDir);
    expect(result2.skipped).toContain(feelPath);
    expect(result2.updated).not.toContain(feelPath);
    expect(readFileSync(feelPath, 'utf-8')).toBe(before);
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('无标记 + hash 匹配 → adopt（写带标记新框架内容，updated）', () => {
    const feelPath = join(globalAgentsDir(), 'feel.md');
    mkdirSync(globalAgentsDir(), { recursive: true });
    const legacy = '# legacy feel\n用户旧内容\n';
    writeFileSync(feelPath, legacy, 'utf-8');

    // 预置合法全局 state，记录该文件 hash（模拟 stage-37 部署、框架上次写未改）
    mkdirSync(join(mockHome.dir, '.openfeel'), { recursive: true });
    writeFileSync(
      join(mockHome.dir, '.openfeel', 'update_state.json'),
      JSON.stringify({
        version: '1.0',
        last_update: '',
        openfeel_version: getOpenfeelVersion(),
        files: { [feelPath]: { hash: hashContent(legacy), status: 'clean' } },
      }),
      'utf-8',
    );

    const result = updateProject(tmpDir);
    expect(result.updated).toContain(feelPath);
    const content = readFileSync(feelPath, 'utf-8');
    expect(content).toContain('<!-- openfeel:begin -->');
    expect(content).toContain('你是 Feel');
    // stage-46：adopt 覆盖前备份 → update_infos 含 backed 条目（command='update'）
    expect(existsSync(updateInfosPath())).toBe(true);
    const infos = readFileSync(updateInfosPath(), 'utf-8');
    expect(infos).toContain('## 备份');
    expect(infos).toContain(feelPath);
    expect(infos).toContain('来源: update');
  });

  // ── stage-46：部署覆盖前备份 + backed 条目 ──

  it('stage-46：含标记文件内容变化 → 覆盖前备份落 global 分区 + backed 条目（command=update）', () => {
    updateProject(tmpDir); // 首次部署（created，无备份）
    const feelPath = join(globalAgentsDir(), 'feel.md');
    const original = readFileSync(feelPath, 'utf-8');
    const tampered = original.replace('<!-- openfeel:begin -->\n', '<!-- openfeel:begin -->\nTAMPER\n');
    writeFileSync(feelPath, tampered, 'utf-8');

    const result = updateProject(tmpDir);
    expect(result.updated).toContain(feelPath);

    const backupRootPath = join(mockHome.dir, '.openfeel', 'backup');
    expect(existsSync(backupRootPath)).toBe(true);
    const tsDirs = readdirSync(backupRootPath);
    const rel = join('global', relative(mockHome.dir, feelPath));
    expect(tsDirs.some((d) => existsSync(join(backupRootPath, d, rel)))).toBe(true);

    const infos = readFileSync(updateInfosPath(), 'utf-8');
    expect(infos).toContain('## 备份');
    expect(infos).toContain('来源: update');
    expect(infos).toContain(feelPath);
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('stage-46：全新 HOME 的 created 路径不产生备份', () => {
    updateProject(tmpDir);
    expect(existsSync(join(mockHome.dir, '.openfeel', 'backup'))).toBe(false);
    if (existsSync(updateInfosPath())) {
      expect(readFileSync(updateInfosPath(), 'utf-8')).not.toContain('## 备份');
    }
  });

  it('stage-46：全局 opencode.jsonc 已存在 → 覆盖前备份 + backed（command=update）', () => {
    updateProject(tmpDir); // 首次：jsonc 不存在，无备份
    updateProject(tmpDir); // 二次：jsonc 存在 → 备份
    const infos = readFileSync(updateInfosPath(), 'utf-8');
    expect(infos).toContain('## 备份');
    expect(infos).toContain('来源: update');
    expect(infos).toContain(globalJsoncPath());
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('stage-46：备份失败 → 目标未写入 + anomaly(backup_failed) + skipped', () => {
    updateProject(tmpDir);
    const feelPath = join(globalAgentsDir(), 'feel.md');
    const original = readFileSync(feelPath, 'utf-8');
    const tampered = original.replace('<!-- openfeel:begin -->\n', '<!-- openfeel:begin -->\nTAMPER\n');
    writeFileSync(feelPath, tampered, 'utf-8');

    backupMock.failFor = feelPath;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = updateProject(tmpDir);
      expect(result.skipped).toContain(feelPath);
      expect(result.updated).not.toContain(feelPath);
      // 目标文件未被覆盖
      expect(readFileSync(feelPath, 'utf-8')).toBe(tampered);
      const infos = readFileSync(updateInfosPath(), 'utf-8');
      expect(infos).toContain('## 异常');
      expect(infos).toContain('原因: backup_failed');
    } finally {
      warnSpy.mockRestore();
    }
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('stage-47/REV-011：全局 jsonc 备份失败 → 跳过 jsonc 写 + anomaly(backup_failed) + 继续其余步骤', () => {
    updateProject(tmpDir);
    const jsoncPath = globalJsoncPath();
    const custom = '{\n  "$schema": "https://opencode.ai/config.json",\n  "user_field": "keep-me"\n}\n';
    writeFileSync(jsoncPath, custom, 'utf-8');

    backupMock.failFor = jsoncPath;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      updateProject(tmpDir); // 不应抛错（备份失败被捕获，命令继续）
      expect(readFileSync(jsoncPath, 'utf-8')).toBe(custom); // jsonc 未被写入
      const infos = readFileSync(updateInfosPath(), 'utf-8');
      expect(infos).toContain('原因: backup_failed');
      expect(infos).toContain('opencode.jsonc');
      // 其余步骤继续：全局 agent 仍部署
      expect(existsSync(join(globalAgentsDir(), 'feel.md'))).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('无标记 + 无 state 记录 → 追加受管区 + update_infos.md；二次 update 幂等（N2）', () => {
    const feelPath = join(globalAgentsDir(), 'feel.md');
    mkdirSync(globalAgentsDir(), { recursive: true });
    writeFileSync(feelPath, 'user only content\n', 'utf-8');

    const result = updateProject(tmpDir);
    expect(result.appended).toContain(feelPath);
    const content = readFileSync(feelPath, 'utf-8');
    expect(content.startsWith('user only content')).toBe(true);
    expect(content).toContain('<!-- openfeel:begin -->');
    expect(readFileSync(updateInfosPath(), 'utf-8')).toContain(feelPath);

    // 幂等：追加即建区，二次 update 不再重复追加
    const result2 = updateProject(tmpDir);
    expect(result2.appended).not.toContain(feelPath);
    expect(readFileSync(feelPath, 'utf-8').match(/<!-- openfeel:begin -->/g)?.length).toBe(1);
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('malformed（两对标记）→ 不写盘不追加，记 anomaly，结果 skipped（REV-1001）', () => {
    const feelPath = join(globalAgentsDir(), 'feel.md');
    mkdirSync(globalAgentsDir(), { recursive: true });
    const malformed =
      '<!-- openfeel:begin -->\na\n<!-- openfeel:end -->\n<!-- openfeel:begin -->\nb\n<!-- openfeel:end -->\n';
    writeFileSync(feelPath, malformed, 'utf-8');

    const result = updateProject(tmpDir);
    expect(result.skipped).toContain(feelPath);
    expect(result.appended).not.toContain(feelPath);
    expect(readFileSync(feelPath, 'utf-8')).toBe(malformed);
    const infos = readFileSync(updateInfosPath(), 'utf-8');
    expect(infos).toContain('## 异常');
    expect(infos).toContain(feelPath);

    // 二次 update 幂等：仍不写盘、不追加
    const result2 = updateProject(tmpDir);
    expect(readFileSync(feelPath, 'utf-8')).toBe(malformed);
    expect(result2.appended).not.toContain(feelPath);

    // 手动修复为单对完整标记 → 第三次走含标记正常路径（updated），不再 skipped
    writeFileSync(feelPath, '<!-- openfeel:begin -->\nold\n<!-- openfeel:end -->\n', 'utf-8');
    const result3 = updateProject(tmpDir);
    expect(result3.skipped).not.toContain(feelPath);
    expect(result3.updated).toContain(feelPath);
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('conflicts 恒空（三态下无标记 hash 不匹配改为追加）', () => {
    const result = updateProject(tmpDir);
    expect(result.conflicts).toHaveLength(0);
    expect(Array.isArray(result.appended)).toBe(true);
  });

  it('REV-911：全局 state 损坏 + 存量无标记全局文件 → 全量追加（不覆盖用户内容）', () => {
    updateProject(tmpDir);
    // 去除全部全局受管文件标记（模拟 stage-37 存量无标记文件）
    stripAllGlobalMarkers();
    const feelPath = join(globalAgentsDir(), 'feel.md');
    const before = readFileSync(feelPath, 'utf-8');

    // 损坏全局 state（非法 JSON）
    writeFileSync(join(mockHome.dir, '.openfeel', 'update_state.json'), '{ not valid json', 'utf-8');

    const result = updateProject(tmpDir);
    expect(result.appended.length).toBeGreaterThan(10);
    expect(result.appended).toContain(feelPath);
    // 用户原内容保留在追加区之前
    const after = readFileSync(feelPath, 'utf-8');
    expect(after.startsWith(before)).toBe(true);
    expect(after).toContain('<!-- openfeel:begin -->');
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('含标记 agent 文件：框架字段覆盖 + 用户自定义字段保留（frontmatter 合并）', () => {
    updateProject(tmpDir);
    const plannerPath = join(globalAgentsDir(), 'openfeel-planner.md');
    const c = readFileSync(plannerPath, 'utf-8');
    // 用户自定义字段 model（框架无）应保留；用户篡改框架字段 description 应被框架值覆盖
    const tampered = c.replace(/^description:.*$/m, 'model: user/custom-model\ndescription: OLD-USER-DESCRIPTION');
    writeFileSync(plannerPath, tampered, 'utf-8');

    const result = updateProject(tmpDir);
    expect(result.updated).toContain(plannerPath);
    const after = readFileSync(plannerPath, 'utf-8');
    // 用户自定义字段 passthrough 保留
    expect(after).toContain('model: user/custom-model');
    // 框架字段覆盖用户篡改值
    expect(after).not.toContain('OLD-USER-DESCRIPTION');
    expect(after).toMatch(/^description: openfeel-planner/m);
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('存量项目 AGENTS.md 不纳入 update state（update 不再管理项目 AGENTS.md）', () => {
    writeFileSync(join(tmpDir, 'AGENTS.md'), '# 用户项目约束\n', 'utf-8');

    updateProject(tmpDir, ['opencode'], 'zh-CN', {});

    const projectState = JSON.parse(readFileSync(join(tmpDir, '.openfeel', 'update_state.json'), 'utf-8'));
    expect(projectState.files['AGENTS.md']).toBeUndefined();
    // 项目 opencode.jsonc 仍纳入项目 state
    expect(projectState.files['opencode.jsonc']).toBeDefined();
  });

  // ── stage-94/T2.3：部署非破坏性（用户主权键 `model`）──

  it('stage-94/v1.6.3：模板无 model 键 → 部署不写；用户手工插入的 model 行再部署保留', () => {
    updateProject(tmpDir);
    const p = join(globalAgentsDir(), 'openfeel-executor.md');
    const before = readFileSync(p, 'utf-8');
    expect(before, '模板无 model → 部署不写').not.toMatch(/^model:/m);

    // 模拟用户主权键：手工插入 model 行（位置与历史模板一致，便于幂等判定）
    const tampered = before.replace(/^reasoning_effort:/m, 'model: user/custom-model\nreasoning_effort:');
    writeFileSync(p, tampered, 'utf-8');

    const result = updateProject(tmpDir);

    const after = readFileSync(p, 'utf-8');
    expect(after, '用户设置的 model 必须保留').toContain('model: user/custom-model');
    expect(after, '框架不再写入任何 model 默认值').not.toContain('model: deepseek/deepseek-flash');
    // model 未被覆盖 ⇒ 内容无变化 ⇒ skipped（无多余写盘/备份）
    expect(result.skipped).toContain(p);
    expect(result.updated).not.toContain(p);
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('stage-94：claude 侧 agent 已有 model 键 → 再部署保留（正文随模板更新仍生效）', () => {
    updateProject(tmpDir, ['claude'], 'zh-CN', {});
    const p = join(getClaudeAgentsDir(), 'openfeel-planner.md');
    const before = readFileSync(p, 'utf-8');
    // 模拟用户手工设置异族模型（本仓场景：reviewer 用 GLM）
    const tampered = before.replace(/^model: inherit$/m, 'model: ccs-claude-zhipu--glm-5.3-flash[1M]')
      .replace(/^description:.*$/m, 'description: 用户篡改描述');
    writeFileSync(p, tampered, 'utf-8');

    const result = updateProject(tmpDir, ['claude'], 'zh-CN', {});

    const after = readFileSync(p, 'utf-8');
    // frontmatter 判定（正文「模型选择」节含字面 `model: inherit` 叙述，故不可整文件 substring 判定）
    const fm = splitFrontmatter(after)!.frontmatter;
    expect(fm.model, '用户 model 保留').toBe('ccs-claude-zhipu--glm-5.3-flash[1M]');
    // 框架主权键 description 仍被模板覆盖 ⇒ 保留用户 model 与正文/键更新并存
    expect(fm.description, 'description 仍为模板值').toContain('计划官');
    expect(fm.description, '用户篡改描述被覆盖').not.toBe('用户篡改描述');
    // 正文随模板更新仍生效（受管区在位）
    expect(after).toContain('<!-- openfeel:begin -->');
    expect(result.updated).toContain(p);
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('stage-94/v1.6.3：模板无 model 键 → 再部署不补写（键级「无则创建」退化为「不创建」）', () => {
    updateProject(tmpDir);
    const p = join(globalAgentsDir(), 'openfeel-utility.md');
    const before = readFileSync(p, 'utf-8');
    expect(before, '部署不带 model').not.toMatch(/^model:/m);

    const result = updateProject(tmpDir);

    const after = readFileSync(p, 'utf-8');
    expect(after, '框架不补写 model').not.toMatch(/^model:/m);
    expect(after).toBe(before);
    expect(result.skipped).toContain(p);
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('stage-94/v1.6.3：opencode agent 既有部署文件不含 model（框架默认值不传播）+ 幂等 skipped', () => {
    updateProject(tmpDir);
    const p = join(globalAgentsDir(), 'openfeel-vision.md');
    const before = readFileSync(p, 'utf-8');
    expect(before, '部署不带 model').not.toMatch(/^model:/m);
    expect(before, '框架不再注入 deepseek 默认').not.toContain('model: deepseek/deepseek-flash');

    const result = updateProject(tmpDir);

    const after = readFileSync(p, 'utf-8');
    expect(after).toBe(before);
    expect(result.skipped).toContain(p);
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('stage-94 阴性：白名单外键（description）用户篡改仍被框架覆盖', () => {
    updateProject(tmpDir);
    const p = join(globalAgentsDir(), 'openfeel-schemer.md');
    const before = readFileSync(p, 'utf-8');
    writeFileSync(p, before.replace(/^description:.*$/m, 'description: OLD-USER-DESCRIPTION'), 'utf-8');

    updateProject(tmpDir);

    const after = readFileSync(p, 'utf-8');
    expect(after, '框架主权键仍覆盖').not.toContain('OLD-USER-DESCRIPTION');
    expect(after).toMatch(/^description: openfeel-schemer/m);
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('stage-94/v1.6.3 阴性：default 层写入路径已移除，用户主权键保护只在部署白名单面成立', () => {
    // 对照取证：default 层的框架源写入 helper（frontmatter / opencode-config.ts）已在 v1.6.3 / REQ-070 删除；
    // 用户主权键（model）的「无则创建、有则不覆盖」只由部署路径 mergeFrontmatter(existing, incoming, USER_SOVEREIGN_KEYS) 承担。
    updateProject(tmpDir);
    const modelCfg = readFileSync(join(process.cwd(), 'src', 'core', 'model-config.ts'), 'utf-8');
    expect(modelCfg, 'default 层 frontmatter 写 helper 已移除').not.toContain('writeFrontmatterModel');
    expect(modelCfg, 'default 层 frontmatter 合并写路径已移除').not.toContain('mergeFrontmatter(split.frontmatter, { model })');
    expect(modelCfg, '不得引入 USER_SOVEREIGN_KEYS').not.toContain('USER_SOVEREIGN_KEYS');
    // 部署路径仍以白名单保护用户主权键
    const upd = readFileSync(join(process.cwd(), 'src', 'core', 'update.ts'), 'utf-8');
    expect(upd, '部署路径仍传用户主权键白名单').toContain('mergeFrontmatter(existingFm, incomingFm, USER_SOVEREIGN_KEYS)');
  });

  // ── stage-66/D-A：写入侧刷新 openfeel_version ──

  it('stage-66/T4.2：既有全局 state（旧 openfeel_version）→ update 后刷新为当前 CLI 版本（files 哈希不回归）', () => {
    const statePath = join(mockHome.dir, '.openfeel', 'update_state.json');
    mkdirSync(join(mockHome.dir, '.openfeel'), { recursive: true });
    writeFileSync(statePath, JSON.stringify({
      version: '1.0', last_update: '', openfeel_version: '0.0.1', files: {},
    }, null, 2) + '\n', 'utf-8');

    updateProject(tmpDir);

    const after = JSON.parse(readFileSync(statePath, 'utf-8'));
    expect(after.openfeel_version).toBe(getOpenfeelVersion());
    expect(after.openfeel_version).not.toBe('0.0.1');
    // 全局资产部署后 hash 已入 state（证明 files 更新逻辑未被破坏）
    expect(Object.keys(after.files).length).toBeGreaterThan(0);
  });

  it('REV-911 命令层：appended > 10 时输出大量追加警告', async () => {
    // 首次部署生成全局文件 → 去标记 → 损坏 state
    updateProject(tmpDir);
    stripAllGlobalMarkers();
    writeFileSync(join(mockHome.dir, '.openfeel', 'update_state.json'), '{ broken', 'utf-8');
    // 项目已初始化（避免命令层 auto-init）
    mkdirSync(join(tmpDir, '.openfeel'), { recursive: true });

    const { Command } = await import('commander');
    const { registerUpdateCommand } = await import('../../src/commands/update.js');
    const program = new Command();
    program.exitOverride();
    registerUpdateCommand(program);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await program.parseAsync(['node', 'openfeel', 'update', tmpDir]);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('追加'));
    } finally {
      warnSpy.mockRestore();
      logSpy.mockRestore();
    }
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  // ── stage-71/T4：supportedTools 正式化 + R-5 守卫 ──

  it('stage-71/T4：supportedTools 含 claude(enabled:false)，opencode 仍 enabled:true', () => {
    expect(supportedTools.find((t) => t.id === 'claude')?.enabled).toBe(false);
    expect(supportedTools.find((t) => t.id === 'opencode')?.enabled).toBe(true);
  });

  it('v1.3.0：supportedTools 含 dsh（enabled:false，projectDeployable:false）', () => {
    const dsh = supportedTools.find((t) => t.id === 'dsh');
    expect(dsh).toBeDefined();
    expect(dsh?.enabled).toBe(false);
    expect(dsh?.projectDeployable).toBe(false);
  });

  it('stage-71/R-5：updateProject 默认（opencode）不触 ~/.claude', () => {
    updateProject(tmpDir);
    expect(existsSync(join(homeDir, '.claude'))).toBe(false);
  });

  // ── stage-71/T3：claude 分支 + CLAUDE.md 受管区三态 ──

  it('stage-71/T3：updateProject([claude]) 部署 34 文件且不触 opencode', () => {
    const r = updateProject(tmpDir, ['claude']);
    // 1 CLAUDE.md + 10 agents + 22 skills + 1 settings.json = 34
    expect(r.created).toHaveLength(34);
    expect(existsSync(getClaudeMdPath())).toBe(true);
    expect(readdirSync(getClaudeAgentsDir()).filter((f) => f.endsWith('.md'))).toHaveLength(10);
    expect(readdirSync(getClaudeSkillsDir(), { withFileTypes: true }).filter((d) => d.isDirectory())).toHaveLength(22);
    // opencode 未触
    expect(existsSync(globalAgentsMdPath())).toBe(false);
    // settings.json 于 stage-73 落地
    expect(existsSync(getClaudeSettingsPath())).toBe(true);
  });

  it('stage-71/T3：默认 updateProject 不触 ~/.claude（零触）', () => {
    updateProject(tmpDir);
    expect(existsSync(join(homeDir, '.claude'))).toBe(false);
  });

  it('stage-71/T3：用户已有 CLAUDE.md（无标记）→ appended，用户内容逐字保留', () => {
    mkdirSync(join(homeDir, '.claude'), { recursive: true });
    const userContent = '# 我的 CLAUDE.md\n用户自定义内容\n';
    writeFileSync(getClaudeMdPath(), userContent, 'utf-8');

    const r = updateProject(tmpDir, ['claude']);
    expect(r.appended).toContain(getClaudeMdPath());
    const after = readFileSync(getClaudeMdPath(), 'utf-8');
    expect(after.startsWith(userContent)).toBe(true);
    expect(after).toContain('<!-- openfeel:begin -->');
  });

  it('stage-71/T3：含标记 CLAUDE.md 篡改区内 → updated，区外逐字保留', () => {
    updateProject(tmpDir, ['claude']);
    const outside = '# 用户区外内容\n';
    const c = readFileSync(getClaudeMdPath(), 'utf-8');
    const tampered = outside + c.replace('<!-- openfeel:begin -->\n', '<!-- openfeel:begin -->\nTAMPER\n');
    writeFileSync(getClaudeMdPath(), tampered, 'utf-8');

    const r = updateProject(tmpDir, ['claude']);
    expect(r.updated).toContain(getClaudeMdPath());
    const after = readFileSync(getClaudeMdPath(), 'utf-8');
    expect(after.startsWith(outside)).toBe(true);
    expect(after).not.toContain('TAMPER');
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('stage-71/T3：CLAUDE.md malformed（两对标记）→ skipped + anomaly，不写盘', () => {
    updateProject(tmpDir, ['claude']);
    const original = readFileSync(getClaudeMdPath(), 'utf-8');
    const malformed = original.replace(
      '<!-- openfeel:end -->',
      '<!-- openfeel:end -->\n<!-- openfeel:begin -->\nX\n<!-- openfeel:end -->',
    );
    writeFileSync(getClaudeMdPath(), malformed, 'utf-8');

    const r = updateProject(tmpDir, ['claude']);
    expect(r.skipped).toContain(getClaudeMdPath());
    expect(readFileSync(getClaudeMdPath(), 'utf-8')).toBe(malformed);
    const infos = readFileSync(updateInfosPath(), 'utf-8');
    expect(infos).toContain('CLAUDE.md');
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  it('stage-71/T3：二次 updateProject([claude]) → skipped === 34 幂等', () => {
    updateProject(tmpDir, ['claude']);
    const r2 = updateProject(tmpDir, ['claude']);
    expect(r2.created).toHaveLength(0);
    expect(r2.updated).toHaveLength(0);
    expect(r2.skipped.length).toBe(34);
  }, SLOW_UPDATE_TEST_TIMEOUT_MS);

  // ── stage-73/T6：settings.json 注入（update 侧） ──

  it('stage-73/T6.5：默认 updateProject（opencode）→ ~/.claude 零触（含 settings）', () => {
    updateProject(tmpDir);                       // 默认 ['opencode']
    expect(existsSync(join(homeDir, '.claude'))).toBe(false);
  });

  it('stage-73/T6.8：updateProject([claude]) 后 agent==="feel" 且 defaultMode==="auto"；预置用户键保留', () => {
    mkdirSync(join(homeDir, '.claude'), { recursive: true });
    writeFileSync(getClaudeSettingsPath(), '{"model":"m","permissions":{"deny":["WebFetch"]}}\n', 'utf-8');
    const r = updateProject(tmpDir, ['claude']);
    const obj = JSON.parse(readFileSync(getClaudeSettingsPath(), 'utf-8'));
    expect(obj.agent).toBe('feel');
    expect(obj.permissions.defaultMode).toBe('auto');
    expect(obj.model).toBe('m');
    expect(obj.permissions.deny).toEqual(['WebFetch']);
    expect(r.updated).toContain(getClaudeSettingsPath());
  });

  it('stage-73/T6.7(update)：CLAUDE_CONFIG_DIR 越界 → updateProject([claude]) 可写回', () => {
    const ext = mkdtempSync(join(tmpdir(), 'openfeel-claude-ext-u-'));
    try {
      process.env.CLAUDE_CONFIG_DIR = ext;
      updateProject(tmpDir, ['claude']);
      expect(existsSync(join(ext, 'settings.json'))).toBe(true);
      expect(JSON.parse(readFileSync(join(ext, 'settings.json'), 'utf-8')).agent).toBe('feel');
    } finally {
      // A72.3：恢复成本用例的隔离基线（不是 delete —— 否则后续用例的 CLAUDE_CONFIG_DIR
      // 会临时为空、与本文件 beforeEach 钉住的值不一致）。
      process.env.CLAUDE_CONFIG_DIR = join(homeDir, '.claude');
      rmSync(ext, { recursive: true, force: true });
    }
  });

  it('A72.3：全局路径完全隔离（CLAUDE_CONFIG_DIR 钉临时 home；真实用户全局文件零变化）', () => {
    // ① 三条 env 都指向本轮临时 home（env 分支与 mock homedir 同向）
    expect(process.env.CLAUDE_CONFIG_DIR).toBe(join(homeDir, '.claude'));
    expect(process.env.USERPROFILE).toBe(homeDir);
    // ② 全局路径解析结果全在临时 home 下
    expect(globalAgentsMdPath().startsWith(homeDir)).toBe(true);
    expect(getClaudeMdPath().startsWith(homeDir)).toBe(true);
    expect(getClaudeSettingsPath().startsWith(homeDir)).toBe(true);
    // ③ 真跑一次全局部署，临时 home 内确实落了文件（证明写路径被执行）
    updateProject(tmpDir);
    expect(existsSync(globalAgentsMdPath())).toBe(true);
    // ④ 真实用户全局文件逐字节不变（隔离失效时在这里红）
    const realJsonc = REAL_GLOBAL_FILES[0];
    if (realJsonc !== undefined) {
      expect(realJsonc.startsWith(homeDir)).toBe(false);
      expect(fileHash(realJsonc)).toBe(realGlobalBefore.get(realJsonc));
    }
    assertRealGlobalFilesUnchanged('inline');
  });
});
