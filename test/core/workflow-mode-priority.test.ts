/**
 * B1 / REQ-075：模式裁决优先级反转（`req.workflow_mode > status.md > config.yaml > builtin`）
 *
 * 契约（施工方案 §2.2）：需求层为第 1 层，status.md 降为「需求无 mode」时的第 2 层；
 * 无关联需求（或需求无 mode / 悬空）时存量阶段行为逐字不变。
 *
 * 隔离声明：全程 fixture tmpDir + 隔离 HOME（vi.mock node:os homedir），
 * 严禁触碰本仓真实 `.openfeel/`；第 5 条用例经真实 CLI 面（registerReqCommand）验证 `req add` 播种。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// 隔离全局画像读写（避免真实 ~/.config/openfeel/profile.yaml 参与级联）
const mockHome = vi.hoisted(() => ({ dir: '' }));
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: () => mockHome.dir };
});

// req add 播种用例：mock child_process（owner 缺省链 / init 内部 git 调用零真实执行）
const mockedChild = vi.hoisted(() => ({ execSync: vi.fn(), execFileSync: vi.fn() }));
vi.mock('node:child_process', () => ({
  execSync: mockedChild.execSync,
  execFileSync: mockedChild.execFileSync,
}));

import { Command, CommanderError } from 'commander';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  FlowManager, type FlowData, type StageData, type PipelinePhase, type MetaPhase,
} from '../../src/core/flow-manager.js';
import type { RequirementData } from '../../src/core/req/types.js';
import { registerReqCommand } from '../../src/commands/req.js';
import { initProject } from '../../src/core/init.js';

const STAGE = 'v1.0.0-stage-01';

// ═══════════════════════════════════════
// 1–4：解析链（FlowManager 纯读面）
// ═══════════════════════════════════════

describe('B1：模式裁决优先级（req > status.md > config.yaml > builtin）', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'openfeel-modeprio-'));
    mkdirSync(join(tmpDir, '.openfeel'), { recursive: true });
    mockHome.dir = join(tmpDir, 'no-such-home');
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    mockHome.dir = '';
  });

  /** 写阶段 status.md（mode 为 undefined = 无「工作流模式」行） */
  function writeStatus(mode?: string): void {
    const dir = join(tmpDir, '.openfeel', 'plan', 'v1', 'stage-01');
    mkdirSync(dir, { recursive: true });
    const modeLine = mode ? `- **工作流模式**：${mode}\n` : '';
    writeFileSync(join(dir, 'status.md'), `# ${STAGE} 状态\n\n- **执行模式**：manual\n${modeLine}- **状态**：planned\n`, 'utf-8');
  }

  /** 写项目 config.yaml（defaults 块） */
  function writeProjectConfig(content: string): void {
    writeFileSync(join(tmpDir, '.openfeel', 'config.yaml'), content, 'utf-8');
  }

  /** 构造 manager：阶段关联需求列表按声明序（空数组 = 未关联） */
  function makeMgr(linkedIds: string[], reqs: Array<{ id: string; mode?: string }> = []): FlowManager {
    const stage: StageData = {
      name: STAGE,
      phase: 'plan_pending' as PipelinePhase,
      status: 'planned',
      deps: [],
      ops: {},
    };
    if (linkedIds.length > 0) {
      stage.requirements = linkedIds.map((id) => ({ id }));
    }
    const data: FlowData = {
      meta: { version: '1.0', project: 'T', updated: '2026-01-01T00:00:00Z', revision: 0 },
      pipeline: { phase: 'active' as MetaPhase, current: { stage: STAGE, op: 'op-001' }, retry: 0 },
      stages: { [STAGE]: stage },
      requirements: reqs.map((r): RequirementData => {
        const req: RequirementData = {
          id: r.id,
          title: `需求 ${r.id}`,
          status: 'scheduled',
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z',
        };
        if (r.mode !== undefined) { req.workflow_mode = r.mode as NonNullable<RequirementData['workflow_mode']>; }
        return req;
      }),
      reviews: [],
      log: [],
    };
    const mgr = new FlowManager(tmpDir);
    mgr.setData(data);
    return mgr;
  }

  it('B1-1：需求 fast + status.md full → fast / requirement（需求层压过 status.md）', () => {
    writeStatus('full');
    writeProjectConfig('defaults:\n  workflow_mode: full\n');
    const r = makeMgr(['REQ-001'], [{ id: 'REQ-001', mode: 'fast' }]).resolveStageWorkflowMode(STAGE);
    expect(r).toEqual({ value: 'fast', source: 'requirement' });
  });

  it('B1-2：需求无 mode + status.md full → full / status.md（第二层不被跳过，非回退破坏）', () => {
    writeStatus('full');
    writeProjectConfig('defaults:\n  workflow_mode: fast\n');
    const r = makeMgr(['REQ-001'], [{ id: 'REQ-001' }]).resolveStageWorkflowMode(STAGE);
    expect(r).toEqual({ value: 'full', source: 'status.md' });
  });

  it('B1-3：悬空需求 id → 回落 status.md / config.yaml（读侧宽容零报错）', () => {
    writeStatus('full');
    writeProjectConfig('defaults:\n  workflow_mode: fast\n');
    expect(makeMgr(['REQ-999']).resolveStageWorkflowMode(STAGE)).toEqual({ value: 'full', source: 'status.md' });

    // status.md 无模式行 → 落到 config.yaml（悬空关联不产生任何层）
    writeStatus();
    writeProjectConfig('defaults:\n  workflow_mode: full\n');
    expect(makeMgr(['REQ-999']).resolveStageWorkflowMode(STAGE)).toEqual({ value: 'full', source: 'config.yaml' });
  });

  it('B1-4：多需求混模式 → 按 stageRequirementIds 声明序取首个携带合法模式的需求', () => {
    writeStatus('fast');
    writeProjectConfig('defaults:\n  workflow_mode: fast\n');
    // 声明序 REQ-001（full）在 REQ-002（fast）之前 → full；status.md 的 fast 不是第一名
    expect(makeMgr(['REQ-001', 'REQ-002'], [{ id: 'REQ-001', mode: 'full' }, { id: 'REQ-002', mode: 'fast' }])
      .resolveStageWorkflowMode(STAGE)).toEqual({ value: 'full', source: 'requirement' });

    // 首个未携带模式 → 跳过它取下一个（仍是 requirement 层，不落到 status.md）
    expect(makeMgr(['REQ-001', 'REQ-002'], [{ id: 'REQ-001' }, { id: 'REQ-002', mode: 'general' }])
      .resolveStageWorkflowMode(STAGE)).toEqual({ value: 'general', source: 'requirement' });
  });
});

// ═══════════════════════════════════════
// 5：`req add` 播种（未显式 --workflow-mode → 解析值落盘）
// ═══════════════════════════════════════

describe('B1：req add 播种 `workflow_mode`', () => {
  let tmpDir: string;
  let homeDir: string;
  let program: Command;
  let logMock: ReturnType<typeof vi.spyOn>;
  let errorMock: ReturnType<typeof vi.spyOn>;
  let cwdMock: ReturnType<typeof vi.spyOn>;
  let exitMock: ReturnType<typeof vi.spyOn>;
  let prevExitCode: number | string | undefined;

  beforeEach(async () => {
    homeDir = mkdtempSync(join(tmpdir(), 'openfeel-modeprio-home-'));
    mockHome.dir = homeDir;
    tmpDir = mkdtempSync(join(tmpdir(), 'openfeel-modeprio-cli-'));
    mockedChild.execSync.mockReset();
    mockedChild.execFileSync.mockReset();
    await initProject(tmpDir);

    logMock = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorMock = vi.spyOn(console, 'error').mockImplementation(() => {});
    cwdMock = vi.spyOn(process, 'cwd').mockReturnValue(tmpDir);
    exitMock = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    prevExitCode = process.exitCode;
    process.exitCode = 0;

    program = new Command();
    program.exitOverride();
    registerReqCommand(program);
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    rmSync(homeDir, { recursive: true, force: true });
    logMock.mockRestore();
    errorMock.mockRestore();
    cwdMock.mockRestore();
    exitMock.mockRestore();
    process.exitCode = prevExitCode;
    mockHome.dir = '';
  });

  /** 安全解析命令（CommanderError 不外泄） */
  async function safeParse(args: string[]): Promise<void> {
    try {
      await program.parseAsync(args, { from: 'user' });
    } catch (err) {
      if (!(err instanceof CommanderError)) { throw err; }
    }
  }

  function readFlow(): FlowData {
    return JSON.parse(readFileSync(join(tmpDir, '.openfeel', 'flow.json'), 'utf-8')) as FlowData;
  }

  it('B1-5：`req add` 不带 --workflow-mode → 落盘值 = 该阶段解析值（status.md full 而非内置 fast）', async () => {
    // 阶段注册（flow.json）+ status.md 显式 full（config.yaml 由 init 写为 fast）
    const mgr = new FlowManager(tmpDir);
    mgr.registerStage(STAGE);
    mgr.save();
    const statusDir = join(tmpDir, '.openfeel', 'plan', 'v1', 'stage-01');
    mkdirSync(statusDir, { recursive: true });
    writeFileSync(
      join(statusDir, 'status.md'),
      `# ${STAGE} 状态\n\n- **执行模式**：manual\n- **自动推进**：disabled\n- **工作流模式**：full\n- **状态**：planned\n`,
      'utf-8',
    );
    const resolved = new FlowManager(tmpDir).resolveStageWorkflowMode(STAGE);
    expect(resolved).toEqual({ value: 'full', source: 'status.md' });   // 前置：解析值非内置默认

    await safeParse(['req', 'add', '播种需求', '--stage', STAGE]);

    expect(process.exitCode).toBe(0);
    const req = readFlow().requirements![0];
    expect(req.id).toBe('REQ-001');
    expect(req.workflow_mode).toBe(resolved.value);   // 落盘值 = 解析值
    expect(req.workflow_mode).toBe('full');
  });
});
