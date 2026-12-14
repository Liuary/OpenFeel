/**
 * req 命令组集成测试（v1.2.0-stage-82）
 * 测试段 A（op-001）：隔离骨架 + add / list / show。
 *
 * 隔离声明：全程 fixture tmpDir + 隔离 HOME；**严禁**触碰本仓真实 `.openfeel/flow.json`
 *          与真实 `.openfeel/requirements/`（afterEach REAL_CWD 反守卫）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// N4 单点隔离：homedir → 临时目录（initProject 的全局配置写入不触碰真实 ~/.openfeel/）
const mockHome = vi.hoisted(() => ({ dir: '' }));
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: () => mockHome.dir };
});

// mock child_process：owner 缺省链用例共用（避免真实 git 调用）
// v1.8.0 / REQ-076 B2：`req verify/complete --command` 走真实 spawnSync，必须保留 actual（只替换 exec*）
const mockedChild = vi.hoisted(() => ({ execSync: vi.fn(), execFileSync: vi.fn() }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execSync: mockedChild.execSync, execFileSync: mockedChild.execFileSync };
});

import { Command, CommanderError } from 'commander';
import { registerReqCommand } from '../../src/commands/req.js';
import { setJsonMode, resetJsonModeForTest } from '../../src/commands/shared/json-output.js';
import { applyHelpI18n, program as rootProgram } from '../../src/cli/index.js';
import { initProject } from '../../src/core/init.js';
import { hasKey, t } from '../../src/core/i18n.js';
import { FlowManager, FlowConcurrentModificationError } from '../../src/core/flow-manager.js';
import { getAllowedNextStatuses } from '../../src/core/req/requirement-ops.js';
import { extractSection, isRequirementBodyFilled, isRequirementPlanFilled } from '../../src/core/plan/filled.js';
import { makeRequirementPlan } from '../fixtures/requirements.js';
import { REQ_STATUSES } from '../../src/core/req/types.js';
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, sep, dirname } from 'node:path';
import { tmpdir } from 'node:os';

// 模块顶层捕获真实工作区基线（REAL_CWD 反守卫用）
const REAL_CWD = process.cwd();
const REAL_FLOW_PATH = join(REAL_CWD, '.openfeel', 'flow.json');
const REAL_FLOW_RAW = existsSync(REAL_FLOW_PATH) ? readFileSync(REAL_FLOW_PATH, 'utf-8') : null;
const REAL_REQ_DIR = join(REAL_CWD, '.openfeel', 'requirements');

/**
 * 捕获需求层目录快照：目录不存在返回 null；存在则递归收集
 * 文件相对路径（统一 `/` 分隔）与内容，按相对路径排序。
 * 用于「真实工作区零触碰」反守卫——覆盖新增 / 修改 / 删除三类触碰，
 * 且允许仓库合法存在 .openfeel/requirements/（REQ-001 常态）。
 */
function snapshotReqDir(dir: string): { rel: string; content: string }[] | null {
  if (!existsSync(dir)) {
    return null;
  }
  const files: { rel: string; content: string }[] = [];
  const walk = (abs: string): void => {
    const entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const childAbs = join(abs, entry.name);
      if (entry.isDirectory()) {
        walk(childAbs);
      } else if (entry.isFile()) {
        // 相对路径统一使用 `/` 分隔，避免跨平台差异
        files.push({ rel: relative(dir, childAbs).split(sep).join('/'), content: readFileSync(childAbs, 'utf-8') });
      }
    }
  };
  walk(dir);
  return files.sort((a, b) => a.rel.localeCompare(b.rel));
}

// 真实需求层基线快照（存在性 + 文件相对路径集合 + 文件内容）
const REAL_REQ_SNAPSHOT = snapshotReqDir(REAL_REQ_DIR);

// ═══ v1.6.0-stage-132 T4 / T7 夹具：写实正文与写实需求级计划 ═══
/** 写实正文的两个必备小节（≥40 非空白字符；`目标与验收` 至少一条判据行） */
const FILLED_BODY_SECTIONS: Array<[string, string]> = [
  ['摘要', '本需求要解决的问题与现状证据、交付物边界，以及本次改动的判定口径，供后续审查与验收逐条复述。'],
  ['目标与验收', '- A2：空壳正文不得流转（exit 1 body_empty）；补写正文后 exit 0，`--force` 留痕放行。'],
];

/** 写实的需求级计划（`## 目标` / `## 任务拆解` / `## 验收判据` 三节均写实） */
const FILLED_REQ_PLAN = [
  '## 目标',
  '让需求级计划在开工前具备可机器校验的写实判据，避免在没有计划的情况下直接进入执行相位，并为后续偏差回写留出可比对的指纹。',
  '## 任务拆解',
  '- 在 in_progress 前校验 `.openfeel/plan/reqs/REQ-NNN.plan.md` 存在且前三节写实。',
  '## 验收判据',
  '- A8：缺计划 exit 1 `plan_missing`；补写写实计划后 exit 0。',
].join('\n');

/** 落一段写实的需求级计划（全局固定路径 `.openfeel/plan/reqs/<id>.plan.md`） */
function writeReqPlan(root: string, id = 'REQ-001', content: string = FILLED_REQ_PLAN): void {
  const abs = join(root, '.openfeel', 'plan', 'reqs', `${id}.plan.md`);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
}

/** 经 CLI 写实需求正文两个必备小节（T4 正文门的前置动作） */
async function fillReqBody(program: Command, id: string): Promise<void> {
  for (const [section, text] of FILLED_BODY_SECTIONS) {
    try {
      await program.parseAsync(['req', 'body', id, '--section', section, '--text', text], { from: 'user' });
    } catch (err) {
      if (!(err instanceof CommanderError)) { throw err; }
    }
  }
}

describe('req 命令组（stage-82）', () => {
  let tmpDir: string;
  let program: Command;
  let logMock: ReturnType<typeof vi.fn>;
  let errorMock: ReturnType<typeof vi.fn>;
  let cwdMock: ReturnType<typeof vi.fn>;
  let exitMock: ReturnType<typeof vi.fn>;
  let prevExitCode: number | string | undefined;

  beforeEach(async () => {
    mockHome.dir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-req-home-'));
    tmpDir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-req-test-'));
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
    rmSync(mockHome.dir, { recursive: true, force: true });
    logMock.mockRestore();
    errorMock.mockRestore();
    cwdMock.mockRestore();
    exitMock.mockRestore();
    process.exitCode = prevExitCode;

    // REAL_CWD 反守卫：真实工作区逐字零触碰
    const realRaw = existsSync(REAL_FLOW_PATH) ? readFileSync(REAL_FLOW_PATH, 'utf-8') : null;
    expect(realRaw).toBe(REAL_FLOW_RAW);
    expect(snapshotReqDir(REAL_REQ_DIR)).toEqual(REAL_REQ_SNAPSHOT);
  });

  /** 安全解析命令，捕获 CommanderError 不使测试中断 */
  async function safeParse(args: string[]): Promise<void> {
    try {
      await program.parseAsync(args, { from: 'user' });
    } catch (err) {
      if (!(err instanceof CommanderError)) {
        throw err;
      }
    }
  }

  /** stdout 汇总 */
  function out(): string {
    return logMock.mock.calls.map((c) => c[0] as string).join('\n');
  }

  /** stderr 汇总 */
  function err(): string {
    return errorMock.mock.calls.map((c) => c[0] as string).join('\n');
  }

  /** 清空捕获（子用例复用） */
  function resetCapture(): void {
    logMock.mockClear();
    errorMock.mockClear();
    process.exitCode = 0;
  }

  /** 读取 fixture flow.json（解析后） */
  function readFlow(): any {
    return JSON.parse(readFileSync(join(tmpDir, '.openfeel', 'flow.json'), 'utf-8'));
  }

  /** 读取 fixture flow.json 原文（逐字节比对用） */
  function flowRaw(): string {
    return readFileSync(join(tmpDir, '.openfeel', 'flow.json'), 'utf-8');
  }

  /** 写回 fixture flow.json（就地变更后序列化） */
  function writeFlow(mutate: (d: any) => void): void {
    const d = readFlow();
    mutate(d);
    writeFileSync(join(tmpDir, '.openfeel', 'flow.json'), JSON.stringify(d, null, 2) + '\n', 'utf-8');
  }

  /** 构造需求条目（v1.5.8 / REQ-027：默认补齐 pass 的审查 + 验证——done 门要求两者均 pass；
   * 负向用例显式传 `review: undefined` / `verification: undefined` 覆盖） */
  function req_(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id,
      title: `需求 ${id}`,
      status: 'draft',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      review: { result: 'pass', by: 'reviewer', at: '2026-01-01T00:00:00.000Z', note: 'ok', independent: true },
      verification: { result: 'pass', kind: 'test', by: 'tester', at: '2026-01-01T00:00:00.000Z', note: 'ok' },
      ...overrides,
    };
  }

  // ═══ T-A1 add 成功 ═══

  it('T-A1 add 成功：落库 + 正文骨架 + 审计 + revision +1', async () => {
    const before = readFlow().meta.revision;
    await safeParse(['req', 'add', '我的需求', '--target-version', 'v1.3.0', '--priority', 'P1']);

    expect(process.exitCode).toBe(0);
    const d = readFlow();
    expect(d.meta.revision).toBe(before + 1);
    expect(Array.isArray(d.requirements)).toBe(true);
    expect(d.requirements).toHaveLength(1);
    const r = d.requirements[0];
    expect(r.id).toBe('REQ-001');
    expect(r.title).toBe('我的需求');
    expect(r.status).toBe('draft');
    expect(r.target_version).toBe('v1.3.0');
    expect(r.priority).toBe('P1');
    expect(typeof r.created_at).toBe('string');
    expect(typeof r.updated_at).toBe('string');
    expect(r.body_path).toBe('.openfeel/requirements/REQ-001.md');
    // 审计
    expect(d.log.some((e: any) => e.action === 'requirement_add')).toBe(true);
    // 正文骨架文件
    const bodyFile = join(tmpDir, '.openfeel', 'requirements', 'REQ-001.md');
    expect(existsSync(bodyFile)).toBe(true);
    expect(readFileSync(bodyFile, 'utf-8')).toContain('# REQ-001：我的需求');
    // 输出
    expect(out()).toContain('已创建 REQ-001');
    expect(out()).toContain('正文骨架');
  });

  // ═══ T-A1b v1.5.17：归档需求参与 ID 下限（禁复用归档 ID）═══

  it('v1.5.17 add：归档已有 REQ-042 → 新需求分配 REQ-043，且 last_req_seq 抬升', async () => {
    const archiveDir = join(tmpDir, '.openfeel', 'flow-archive');
    mkdirSync(archiveDir, { recursive: true });
    writeFileSync(join(archiveDir, 'v0.0.1.json'), JSON.stringify({
      schemaVersion: 1,
      version: 'v0.0.1',
      archived_at: '',
      stages: {},
      reviews: [],
      log: [],
      requirements: [req_('REQ-042', { status: 'done' })],
      counts: { stages: 0, reviews: 0, log: 0, requirements: 1 },
    }), 'utf-8');

    await safeParse(['req', 'add', '归档后新需求']);

    expect(process.exitCode).toBe(0);
    const d = readFlow();
    expect(d.requirements).toHaveLength(1);
    expect(d.requirements[0].id).toBe('REQ-043');
    expect(d.meta.last_req_seq).toBeGreaterThanOrEqual(43);
    expect(existsSync(join(tmpDir, '.openfeel', 'requirements', 'REQ-043.md'))).toBe(true);
  });

  // ═══ T-A2 add 抛错分流（三径：空 title / 非法 priority / 空 target_version）═══

  it('T-A2 add 抛错分流：三径 → stderr errorTmpl + exit 1 + flow.json 逐字节零变更', async () => {
    const cases: string[][] = [
      ['req', 'add', ''],
      ['req', 'add', 'x', '--priority', 'P9'],
      ['req', 'add', 'x', '--target-version', ''],
    ];
    for (const args of cases) {
      resetCapture();
      const raw = flowRaw();
      await safeParse(args);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain('错误');
      expect(flowRaw()).toBe(raw);          // 零写盘
      expect(readFlow().requirements ?? []).toHaveLength(0);
    }
  });

  // ═══ T-A4 命令层「损坏数据不崩」（BUG-001 承接回归）═══

  it('T-A4 requirements 非数组（{}）→ req add 不崩、exit 0、容器化为数组', async () => {
    writeFlow((d) => { d.requirements = {}; });
    await safeParse(['req', 'add', '损坏数据']);
    expect(process.exitCode).toBe(0);
    const d = readFlow();
    expect(Array.isArray(d.requirements)).toBe(true);
    expect(d.requirements).toHaveLength(1);
    expect(d.requirements[0].id).toBe('REQ-001');
    expect(d.requirements[0].title).toBe('损坏数据');
  });

  // ═══ T-A5 list ═══

  it('T-A5 list：全量 / 单过滤 / AND 组合 / --status 非法 exit 1 + 只读', async () => {
    writeFlow((d) => {
      d.requirements = [
        req_('REQ-001', { status: 'draft', target_version: 'v1.3.0', owner: 'Alice' }),
        req_('REQ-002', { status: 'scheduled', target_version: 'v1.4.0', owner: 'Bob' }),
        req_('REQ-003', { status: 'scheduled', target_version: 'v1.3.0', owner: 'Alice' }),
      ];
    });
    const revBefore = readFlow().meta.revision;

    // 全量
    resetCapture();
    await safeParse(['req', 'list']);
    expect(out()).toContain('REQ-001');
    expect(out()).toContain('REQ-002');
    expect(out()).toContain('REQ-003');

    // --status
    resetCapture();
    await safeParse(['req', 'list', '--status', 'scheduled']);
    expect(out()).toContain('REQ-002');
    expect(out()).toContain('REQ-003');
    expect(out()).not.toContain('REQ-001');

    // --owner
    resetCapture();
    await safeParse(['req', 'list', '--owner', 'Alice']);
    expect(out()).toContain('REQ-001');
    expect(out()).toContain('REQ-003');
    expect(out()).not.toContain('REQ-002');

    // AND 组合：status=scheduled + target_version=v1.3.0 → REQ-003
    resetCapture();
    await safeParse(['req', 'list', '--status', 'scheduled', '--target-version', 'v1.3.0']);
    expect(out()).toContain('REQ-003');
    expect(out()).not.toContain('REQ-002');
    expect(out()).not.toContain('REQ-001');

    // 非法 status → exit 1 + 合法值提示
    resetCapture();
    await safeParse(['req', 'list', '--status', 'foo']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('非法状态过滤值');
    expect(err()).toContain('draft');

    // 只读：revision 不变
    expect(readFlow().meta.revision).toBe(revBefore);

    // 空过滤结果 → req.list.empty
    resetCapture();
    await safeParse(['req', 'list', '--owner', 'Nobody']);
    expect(out()).toContain('（无匹配需求）');
  });

  // ═══ T-A6 list --json ═══

  it('T-A6 list --json：纯单文档 / 空态 [] / 失败纯 JSON + stderr 零输出', async () => {
    writeFlow((d) => {
      d.requirements = [req_('REQ-001', { status: 'draft' })];
    });
    resetCapture();
    await safeParse(['req', 'list', '--json']);
    const obj = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(obj.schemaVersion).toBe(1);
    expect(Array.isArray(obj.requirements)).toBe(true);
    expect(obj.requirements).toHaveLength(1);
    expect(out()).not.toMatch(/\u001b\[/);    // 无 ANSI

    // 空态
    resetCapture();
    await safeParse(['req', 'list', '--owner', 'Nobody', '--json']);
    expect(JSON.parse(logMock.mock.calls[0][0] as string).requirements).toEqual([]);

    // 失败路径：invalid-argument 纯 JSON + exit 1 + stderr 零输出
    resetCapture();
    await safeParse(['req', 'list', '--status', 'foo', '--json']);
    expect(process.exitCode).toBe(1);
    const fail = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(fail.schemaVersion).toBe(1);
    expect(fail.error).toBe('invalid-argument');
    expect(fail.field).toBe('status');
    expect(fail.value).toBe('foo');
    // v1.6.1 / REQ-063 A63.1：allowed 取自 REQ_STATUSES（review_pending 已入值域）
    expect(fail.allowed).toEqual(['draft', 'scheduled', 'in_progress', 'review_pending', 'done', 'blocked', 'cancelled', 'rejected']);
    expect(errorMock).not.toHaveBeenCalled();
  });

  // ═══ stage-97 op-003：list --json 关联阶段与进度 ═══

  it('T-97-3 list --json：末位追加 linkedStages/progress（多阶段部分 done / 零关联 / 悬空 / 键序）', async () => {
    writeFlow((d) => {
      d.requirements = [req_('REQ-001'), req_('REQ-002')];
      d.stages = {
        'v1.0.0-stage-01': { name: 'S1', phase: 'done', status: 'done', deps: [], ops: {}, requirement_id: 'REQ-001' },
        'v1.0.0-stage-02': { name: 'S2', phase: 'exec_running', status: 'running', deps: [], ops: {}, requirement_id: 'REQ-001' },
        'v1.0.0-stage-03': { name: 'S3', phase: 'done', status: 'done', deps: [], ops: {}, requirement_id: 'REQ-999' },
      };
    });
    const before = flowRaw();

    resetCapture();
    await safeParse(['req', 'list', '--json']);
    expect(process.exitCode).toBe(0);

    const obj = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(Object.keys(obj)).toEqual(['schemaVersion', 'requirements']);
    const byId = new Map(obj.requirements.map((r: any) => [r.id, r]));

    // 有关联 + 部分 done：linkedStages 键序 = data.stages 键序；progress = {done,total}
    const r1 = byId.get('REQ-001') as any;
    expect(r1.linkedStages).toEqual([
      { id: 'v1.0.0-stage-01', phase: 'done' },
      { id: 'v1.0.0-stage-02', phase: 'exec_running' },
    ]);
    expect(r1.progress).toEqual({ done: 1, total: 2 });
    // 末位两键（既有 RequirementData 键序零改）
    expect(Object.keys(r1).slice(-2)).toEqual(['linkedStages', 'progress']);
    expect(r1).toMatchObject({ id: 'REQ-001', title: '需求 REQ-001', status: 'draft' });

    // 零关联（悬空 requirement_id 归 REQ-999，不落到 REQ-002）
    const r2 = byId.get('REQ-002') as any;
    expect(r2.linkedStages).toEqual([]);
    expect(r2.progress).toEqual({ done: 0, total: 0 });

    // 只读：flow.json 逐字节不变
    expect(flowRaw()).toBe(before);
    expect(errorMock).not.toHaveBeenCalled();
  });

  it('T-97-3 list --json：linkedStages 与 req show --json.stages 一致', async () => {
    writeFlow((d) => {
      d.requirements = [req_('REQ-001')];
      d.stages = {
        'v1.0.0-stage-02': { name: 'S2', phase: 'plan_pending', status: 'planned', deps: [], ops: {}, requirement_id: 'REQ-001' },
        'v1.0.0-stage-01': { name: 'S1', phase: 'done', status: 'done', deps: [], ops: {}, requirement_id: 'REQ-001' },
      };
    });

    resetCapture();
    await safeParse(['req', 'list', '--json']);
    const listed = JSON.parse(logMock.mock.calls[0][0] as string).requirements[0];

    resetCapture();
    await safeParse(['req', 'show', 'REQ-001', '--json']);
    const shown = JSON.parse(logMock.mock.calls[0][0] as string);

    expect(listed.linkedStages.map((s: any) => s.id)).toEqual(shown.stages);
    expect(shown.stages).toEqual(['v1.0.0-stage-02', 'v1.0.0-stage-01']);
  });

  // ═══ T-A7 show ═══

  it('T-A7 show：详情 + 关联阶段仅 id 枚举；notFound / invalidId 两失败路径', async () => {
    writeFlow((d) => {
      d.requirements = [req_('REQ-001', { title: '我的需求', status: 'draft', target_version: 'v1.3.0', priority: 'P0', owner: 'Alice', claimed_at: '2026-02-01T00:00:00.000Z', body_path: '.openfeel/requirements/REQ-001.md' })];
      d.stages = {
        'v1.0.0-stage-01': { name: 'S1', phase: 'plan_pending', status: 'planned', deps: [], ops: {}, requirement_id: 'REQ-001' },
        'v1.0.0-stage-02': { name: 'S2', phase: 'plan_pending', status: 'planned', deps: [], ops: {} },
      };
    });
    resetCapture();
    await safeParse(['req', 'show', 'REQ-001']);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('REQ-001');
    expect(out()).toContain('我的需求');
    expect(out()).toContain('draft');
    expect(out()).toContain('v1.0.0-stage-01');
    // 仅 id 枚举：不得出现聚合 / 进度字样
    expect(out()).not.toContain('进度');
    expect(out()).not.toContain('done');

    // notFound
    resetCapture();
    await safeParse(['req', 'show', 'REQ-999']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('需求 REQ-999 不存在');

    // invalidId
    resetCapture();
    await safeParse(['req', 'show', 'foo']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('非法需求 ID');
  });

  // ═══ T-A8 show --json ═══

  it('T-A8 show --json：成功载荷 / not_found / invalid-argument 均纯 JSON + exit 非 0', async () => {
    writeFlow((d) => {
      d.requirements = [req_('REQ-001')];
      d.stages = {
        'v1.0.0-stage-01': { name: 'S1', phase: 'plan_pending', status: 'planned', deps: [], ops: {}, requirement_id: 'REQ-001' },
      };
    });
    resetCapture();
    await safeParse(['req', 'show', 'REQ-001', '--json']);
    const ok = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(ok.schemaVersion).toBe(1);
    expect(ok.requirement.id).toBe('REQ-001');
    expect(ok.stages).toEqual(['v1.0.0-stage-01']);

    // not_found
    resetCapture();
    await safeParse(['req', 'show', 'REQ-999', '--json']);
    expect(process.exitCode).toBe(1);
    const nf = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(nf.error).toBe('not_found');
    expect(nf.id).toBe('REQ-999');
    // stage-95 op-002：legacy 载荷末尾追加 errorKind（error 恒 string、既有键序不变）
    expect(nf.errorKind).toBe('refusal');
    expect(Object.keys(nf).pop()).toBe('errorKind');
    expect(errorMock).not.toHaveBeenCalled();

    // invalid-argument
    resetCapture();
    await safeParse(['req', 'show', 'foo', '--json']);
    expect(process.exitCode).toBe(1);
    const ia = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(ia.error).toBe('invalid-argument');
    expect(ia.field).toBe('id');
    expect(ia.value).toBe('foo');
    expect(ia.errorKind).toBe('refusal');
    expect(Object.keys(ia).pop()).toBe('errorKind');
    expect(errorMock).not.toHaveBeenCalled();
  });

  // ═══ T-A9 / T-A10 未初始化分流 ═══

  it('T-A9 list 未初始化分流：human errorNoInit / json no-init，均 exit 1', async () => {
    rmSync(join(tmpDir, '.openfeel', 'flow.json'), { force: true });
    rmSync(join(tmpDir, '.openfeel', 'flow.json.bak'), { force: true });

    resetCapture();
    await safeParse(['req', 'list']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('flow.json 未初始化');

    resetCapture();
    await safeParse(['req', 'list', '--json']);
    expect(process.exitCode).toBe(1);
    const obj = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(obj.schemaVersion).toBe(1);
    expect(obj.error).toBe('no-init');
    // stage-95 op-002：errorKind 恒为末尾键
    expect(obj.errorKind).toBe('refusal');
    expect(Object.keys(obj).pop()).toBe('errorKind');
  });

  it('T-A10 add 未初始化：errorNoInit + exit 1', async () => {
    rmSync(join(tmpDir, '.openfeel', 'flow.json'), { force: true });
    resetCapture();
    await safeParse(['req', 'add', 'x']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('flow.json 未初始化');
  });

  // ═══ T-A12 help 键命中（op-001 段）═══

  it('T-A12 help 键命中：description 被替换 + arg/option 键 hasKey 全真', async () => {
    applyHelpI18n(program);
    const reqCmd = program.commands.find((c) => c.name() === 'req')!;
    expect(reqCmd).toBeTruthy();
    expect(reqCmd.description()).toContain('需求管理');
    const addCmd = reqCmd.commands.find((c) => c.name() === 'add')!;
    expect(addCmd.description()).toContain('创建需求');
    const showCmd = reqCmd.commands.find((c) => c.name() === 'show')!;
    expect(showCmd.description()).toContain('查看需求详情');
    const listCmd = reqCmd.commands.find((c) => c.name() === 'list')!;
    expect(listCmd.description()).toContain('列出需求');

    const op001HelpKeys = [
      'help.req', 'help.req.add', 'help.req.add.argtitle', 'help.req.add.targetVersion', 'help.req.add.priority',
      'help.req.list', 'help.req.list.status', 'help.req.list.targetVersion', 'help.req.list.owner', 'help.req.list.json',
      'help.req.show', 'help.req.show.argid', 'help.req.show.json',
      'help.req.split', 'help.req.split.argid', 'help.req.split.into', 'help.req.split.json',
    ];
    for (const k of op001HelpKeys) {
      expect(hasKey(k, 'zh-CN')).toBe(true);
      expect(hasKey(k, 'en')).toBe(true);
    }
  });

  // ═══ 测试段 B（op-002）：写命令 ═══

  /** 写 fixture .info.json */
  function writeInfo(obj: Record<string, unknown>): void {
    writeFileSync(join(tmpDir, '.openfeel', '.info.json'), JSON.stringify(obj, null, 2) + '\n', 'utf-8');
  }

  /** 构造阶段条目 */
  function stage_(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return { name: 'S', phase: 'plan_pending', status: 'planned', deps: [], ops: {}, ...overrides };
  }

  it('T-B1 claim 成功：owner/claimed_at 落库 + 审计 + revision +1', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    const before = readFlow().meta.revision;
    resetCapture();
    await safeParse(['req', 'claim', 'REQ-001', '--owner', 'Alice']);
    expect(process.exitCode).toBe(0);
    const d = readFlow();
    expect(d.meta.revision).toBe(before + 1);
    expect(d.requirements[0].owner).toBe('Alice');
    expect(typeof d.requirements[0].claimed_at).toBe('string');
    expect(d.log.some((e: any) => e.action === 'requirement_claim')).toBe(true);
    expect(out()).toContain('已认领 REQ-001');
  });

  it('T-B2 claim 四码：not_found / already_claimed / invalid_field / invalid_status（均 exit 1 零写盘）', async () => {
    // not_found
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    resetCapture();
    let raw = flowRaw();
    await safeParse(['req', 'claim', 'REQ-999', '--owner', 'Alice']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('需求 REQ-999 不存在');
    expect(flowRaw()).toBe(raw);

    // already_claimed（Bob 已占；Alice 再认领 → 数据零变更零审计）
    writeFlow((d) => { d.requirements = [req_('REQ-001', { owner: 'Bob', claimed_at: '2026-02-01T00:00:00.000Z' })]; });
    const logLen = readFlow().log.length;
    resetCapture();
    raw = flowRaw();
    await safeParse(['req', 'claim', 'REQ-001', '--owner', 'Alice']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('已被他人认领');
    expect(err()).toContain('openfeel req release REQ-001');
    expect(flowRaw()).toBe(raw);
    expect(readFlow().requirements[0].owner).toBe('Bob');
    expect(readFlow().log.length).toBe(logLen);

    // invalid_field（显式 --owner "" 直通引擎，零校验）
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    resetCapture();
    raw = flowRaw();
    await safeParse(['req', 'claim', 'REQ-001', '--owner', '']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('字段取值非法');
    expect(flowRaw()).toBe(raw);

    // invalid_status（终态需求）
    writeFlow((d) => { d.requirements = [req_('REQ-001', { status: 'done' })]; });
    resetCapture();
    raw = flowRaw();
    await safeParse(['req', 'claim', 'REQ-001', '--owner', 'Alice']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('已是终态');
    expect(err()).toContain('done');
    expect(flowRaw()).toBe(raw);
  });

  it('T-B3 claim 幂等：同 owner 二次 → exit 0 + 无审计追加 + revision 不变', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001', { owner: 'Alice', claimed_at: '2026-02-01T00:00:00.000Z' })]; });
    const d0 = readFlow();
    resetCapture();
    await safeParse(['req', 'claim', 'REQ-001', '--owner', 'Alice']);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('no-op');
    const d1 = readFlow();
    expect(d1.meta.revision).toBe(d0.meta.revision);
    expect(d1.log.length).toBe(d0.log.length);
  });

  it('T-B4 --owner 缺省链四路径：info 命中 / git 命中 / 哨兵拒绝 / 显式不读链', async () => {
    // A：.info.json user 命中
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    writeInfo({ user: 'Alice', lang: 'zh-CN' });
    resetCapture();
    await safeParse(['req', 'claim', 'REQ-001']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].owner).toBe('Alice');

    // B：.info.json 无 user + git config 命中
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    writeInfo({ lang: 'zh-CN' });
    mockedChild.execSync.mockReturnValue('Bob\n');
    resetCapture();
    await safeParse(['req', 'claim', 'REQ-001']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].owner).toBe('Bob');

    // B2（REQ-023 回归锚）：.info.json user 为哨兵 'unknown' + git config 命中 → 仍回落 git
    for (const sentinel of ['unknown', 'Unknown', '  unknown  ']) {
      writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
      writeInfo({ user: sentinel, lang: 'zh-CN' });
      mockedChild.execSync.mockReturnValue('Bob\n');
      resetCapture();
      await safeParse(['req', 'claim', 'REQ-001']);
      expect(process.exitCode, sentinel).toBe(0);
      expect(readFlow().requirements[0].owner, sentinel).toBe('Bob');
    }

    // C：两源皆无（哨兵 'unknown'）→ 拒绝 + 提示显式 --owner
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    writeInfo({ lang: 'zh-CN' });
    mockedChild.execSync.mockImplementation(() => { throw new Error('no git'); });
    resetCapture();
    const raw = flowRaw();
    await safeParse(['req', 'claim', 'REQ-001']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('无法解析当前用户名');
    expect(err()).toContain('--owner');
    expect(flowRaw()).toBe(raw);
    expect(readFlow().requirements[0].owner).toBeUndefined();

    // D：显式 --owner 不读链
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    resetCapture();
    await safeParse(['req', 'claim', 'REQ-001', '--owner', 'Carol']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].owner).toBe('Carol');
  });

  it('T-B5 release：占用 → 解除 + 审计；未占用 → no-op exit 0 revision 不变', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001', { owner: 'Alice', claimed_at: '2026-02-01T00:00:00.000Z' })]; });
    const before = readFlow().meta.revision;
    resetCapture();
    await safeParse(['req', 'release', 'REQ-001']);
    expect(process.exitCode).toBe(0);
    const d = readFlow();
    expect(d.meta.revision).toBe(before + 1);
    expect(d.requirements[0].owner).toBeUndefined();
    expect(d.requirements[0].claimed_at).toBeUndefined();
    expect(d.log.some((e: any) => e.action === 'requirement_release')).toBe(true);
    expect(out()).toContain('已释放 REQ-001');

    // 未占用 → no-op
    writeFlow((d2) => { d2.requirements = [req_('REQ-002')]; });
    const rev = readFlow().meta.revision;
    resetCapture();
    await safeParse(['req', 'release', 'REQ-002']);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('no-op');
    expect(readFlow().meta.revision).toBe(rev);
  });

  it('T-B6 set：字段更新 / 合法流转 / 无字段 / 非法值 / 非法流转 / 同值 no-op', async () => {
    // 多字段更新
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    const before = readFlow().meta.revision;
    resetCapture();
    await safeParse(['req', 'set', 'REQ-001', '--title', '新标题', '--target-version', 'v1.4.0', '--priority', 'P2']);
    expect(process.exitCode).toBe(0);
    const d = readFlow();
    expect(d.meta.revision).toBe(before + 1);
    expect(d.requirements[0].title).toBe('新标题');
    expect(d.requirements[0].target_version).toBe('v1.4.0');
    expect(d.requirements[0].priority).toBe('P2');
    expect(d.log.some((e: any) => e.action === 'requirement_update')).toBe(true);

    // 合法流转 draft→scheduled
    writeFlow((d2) => { d2.requirements = [req_('REQ-001')]; });
    resetCapture();
    await safeParse(['req', 'set', 'REQ-001', '--status', 'scheduled']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].status).toBe('scheduled');

    // 无字段 → noFields exit 1
    writeFlow((d3) => { d3.requirements = [req_('REQ-001')]; });
    resetCapture();
    let raw = flowRaw();
    await safeParse(['req', 'set', 'REQ-001']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('未提供任何字段');
    expect(flowRaw()).toBe(raw);

    // 非法值 --priority P9 → invalidField exit 1 零写盘
    resetCapture();
    raw = flowRaw();
    await safeParse(['req', 'set', 'REQ-001', '--priority', 'P9']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('字段取值非法');
    expect(flowRaw()).toBe(raw);

    // 非法流转 draft→done → invalidStatus exit 1 零写盘 + 文案含引擎 targets
    resetCapture();
    raw = flowRaw();
    await safeParse(['req', 'set', 'REQ-001', '--status', 'done']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('被拒');
    expect(err()).toContain(getAllowedNextStatuses('draft').join(', '));
    expect(flowRaw()).toBe(raw);

    // 同值 --status draft → exit 0 无写盘
    const rev = readFlow().meta.revision;
    resetCapture();
    await safeParse(['req', 'set', 'REQ-001', '--status', 'draft']);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('no-op');
    expect(readFlow().meta.revision).toBe(rev);
  });

  it('T-B7 set/advance 零校验证据：--status foo / --to foo 的 targets = 引擎导出派生', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001', { status: 'draft' })]; });
    const expectedTargets = getAllowedNextStatuses('draft').join(', ');

    resetCapture();
    await safeParse(['req', 'set', 'REQ-001', '--status', 'foo']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('目标状态 foo 被拒');
    expect(err()).toContain(`合法目标：${expectedTargets}`);

    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'foo']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('目标状态 foo 被拒');
    expect(err()).toContain(`合法目标：${expectedTargets}`);
  });

  it('T-B8 link：多值追加 / 两径归一 / 单解绑 / 全解绑 / stage_not_found / not_found / invalid_status / 参数守卫 / 幂等', async () => {
    const seed = (d: any): void => {
      d.requirements = [
        req_('REQ-001'),
        req_('REQ-002'),
        req_('REQ-003', { status: 'done' }),
      ];
      d.stages = {
        'v1.0.0-stage-01': stage_(),
        'v1.0.0-stage-02': stage_(),
      };
    };

    // 短名归一 + 首次关联写 requirements[]（不写旧 requirement_id）
    writeFlow(seed);
    resetCapture();
    await safeParse(['req', 'link', '--stage', 'stage-01', '--requirement', 'REQ-001']);
    expect(process.exitCode).toBe(0);
    const d = readFlow();
    expect(d.stages['v1.0.0-stage-01'].requirements).toEqual([{ id: 'REQ-001', order: 0 }]);
    expect(d.stages['v1.0.0-stage-01'].requirement_id).toBeUndefined();
    expect(d.log.some((e: any) => e.action === 'requirement_link')).toBe(true);
    expect(out()).toContain('已将 v1.0.0-stage-01 关联到 REQ-001');

    // 同值幂等（全名径）
    const rev = d.meta.revision;
    resetCapture();
    await safeParse(['req', 'link', '--stage', 'v1.0.0-stage-01', '--requirement', 'REQ-001']);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('no-op');
    expect(readFlow().meta.revision).toBe(rev);

    // 同一 stage 追加第二个需求（REQ-028 多值语义；不再 already_linked）
    resetCapture();
    await safeParse(['req', 'link', '--stage', 'stage-01', '--requirement', 'REQ-002']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().stages['v1.0.0-stage-01'].requirements.map((l: any) => l.id))
      .toEqual(['REQ-001', 'REQ-002']);

    // --unlink --requirement：只解绑指定需求
    resetCapture();
    await safeParse(['req', 'link', '--stage', 'stage-01', '--requirement', 'REQ-001', '--unlink']);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('已解除 v1.0.0-stage-01 与 REQ-001 的关联');
    expect(readFlow().stages['v1.0.0-stage-01'].requirements.map((l: any) => l.id)).toEqual(['REQ-002']);

    // --unlink（无 requirement）：清空全部
    resetCapture();
    await safeParse(['req', 'link', '--stage', 'stage-01', '--unlink']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().stages['v1.0.0-stage-01'].requirements).toBeUndefined();
    expect(readFlow().stages['v1.0.0-stage-01'].requirement_id).toBeUndefined();

    // 未关联解绑 → no-op exit 0
    resetCapture();
    await safeParse(['req', 'link', '--stage', 'stage-02', '--unlink']);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('no-op');

    // 未关联需求单解绑 → no-op exit 0
    resetCapture();
    await safeParse(['req', 'link', '--stage', 'stage-02', '--requirement', 'REQ-001', '--unlink']);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('no-op');

    // stage_not_found
    resetCapture();
    const raw = flowRaw();
    await safeParse(['req', 'link', '--stage', 'v9.9.9-stage-99', '--requirement', 'REQ-001']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('阶段 v9.9.9-stage-99 不存在');
    expect(flowRaw()).toBe(raw);

    // not_found
    resetCapture();
    await safeParse(['req', 'link', '--stage', 'stage-02', '--requirement', 'REQ-999']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('需求 REQ-999 不存在');

    // invalid_status（终态需求）
    resetCapture();
    await safeParse(['req', 'link', '--stage', 'stage-02', '--requirement', 'REQ-003']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('已是终态');

    // 参数守卫：neither（两者同用 = 只解绑该需求，已在上方覆盖）
    resetCapture();
    await safeParse(['req', 'link', '--stage', 'stage-02']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('必须提供');
  });

  it('T-B9 advance：合法目标全表 + done 门两态 + 同值 no-op + 终态拒绝', async () => {
    // v1.6.0 / stage-132 T7：零关联阶段需求进入 in_progress 前必须有写实需求级计划
    writeReqPlan(tmpDir);
    const seed = (from: string, stages: Record<string, unknown> = {}): void => {
      writeFlow((d) => {
        d.requirements = [req_('REQ-001', { status: from })];
        d.stages = stages as any;
      });
    };

    // draft→scheduled
    seed('draft');
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'scheduled']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].status).toBe('scheduled');
    expect(out()).toContain('已推进 REQ-001：draft → scheduled');

    // scheduled→in_progress
    seed('scheduled');
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'in_progress']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].status).toBe('in_progress');

    // blocked 两出口
    seed('blocked');
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'scheduled']);
    expect(readFlow().requirements[0].status).toBe('scheduled');

    seed('blocked');
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'in_progress']);
    expect(readFlow().requirements[0].status).toBe('in_progress');

    // draft→blocked（非终态任意 → blocked）
    seed('draft');
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'blocked']);
    expect(readFlow().requirements[0].status).toBe('blocked');

    // --to done 仍有阶段在 plan_pending → exit 1 专用 done 门文案（v1.5.7 解耦后仍拒绝 plan/scheme 相位）
    // （stage-93 BUG-002 判类改写：静态表放行 done 而完成门拒绝，改用专用键 req.err.doneGateTmpl；
    //   v1.5.7 / REQ-023 起文案改为「关联阶段仍在计划/方案相位」语义，exit 1 与零写盘不变）
    // v1.6.1 / REQ-063 A63.1：done 门前置状态改为 review_pending（in_progress→done 直连已移除），
    // 断言与语义逐字保留。
    seed('review_pending', { 'v1.0.0-stage-01': stage_({ requirement_id: 'REQ-001', phase: 'plan_pending' }) });
    resetCapture();
    let raw = flowRaw();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'done']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('尚未完成');
    expect(err()).toContain('关联阶段仍在计划/方案相位');
    expect(err()).toContain('exec_running');
    expect(err()).not.toContain('合法目标：done');
    expect(flowRaw()).toBe(raw);

    // 阶段仍在执行（exec_running）→ 需求可完成（v1.5.7 解耦；阶段不关闭）
    seed('review_pending', { 'v1.0.0-stage-01': stage_({ requirement_id: 'REQ-001', phase: 'exec_running' }) });
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'done']);
    expect(process.exitCode).toBe(0);
    let d = readFlow();
    expect(d.requirements[0].status).toBe('done');
    expect(d.stages['v1.0.0-stage-01'].phase).toBe('exec_running');        // 阶段未关闭
    expect(d.log.some((e: any) => e.action === 'requirement_status')).toBe(true);

    // 全 done → 成功 + 审计 requirement_status
    seed('review_pending', { 'v1.0.0-stage-01': stage_({ requirement_id: 'REQ-001', phase: 'done' }) });
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'done']);
    expect(process.exitCode).toBe(0);
    d = readFlow();
    expect(d.requirements[0].status).toBe('done');
    expect(d.log.some((e: any) => e.action === 'requirement_status')).toBe(true);

    // 同值 → no-op exit 0
    seed('scheduled');
    const rev = readFlow().meta.revision;
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'scheduled']);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('no-op');
    expect(readFlow().meta.revision).toBe(rev);

    // 终态 → exit 1
    seed('done');
    resetCapture();
    raw = flowRaw();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'scheduled']);
    expect(process.exitCode).toBe(1);
    expect(flowRaw()).toBe(raw);
  });

  it('T6.5 advance --to done：计划改动未回写 → exit 1 plan_deviation + 零写盘；未盖章放行+warn；--force → deviations=1', async () => {
    const planRel = '.openfeel/plan/reqs/REQ-001.plan.md';
    const planAbs = join(tmpDir, ...planRel.split('/'));
    const basePlan = [
      '## 目标',
      '让需求级计划在执行前具备机器可校验的指纹，执行后被改动必须留下可复读的偏差记录。',
      '## 任务拆解',
      '- 阶段计划门放行时盖章；done 前比对 sha256 并判 `## 偏差与回写` 是否写实。',
      '## 验收判据',
      '- A5：计划改动未回写时 exit 1，补写后 exit 0。',
    ].join('\n');
    const sha = createHash('sha256').update(basePlan, 'utf-8').digest('hex').slice(0, 12);
    mkdirSync(dirname(planAbs), { recursive: true });
    writeFileSync(planAbs, basePlan, 'utf-8');

    /** 盖章 + done 门齐全的在办需求（plan 指纹 = basePlan；v1.6.1：done 门前置状态 = review_pending） */
    const seedStamped = (): void => {
      writeFlow((d) => {
        d.requirements = [req_('REQ-001', {
          status: 'review_pending',
          plan: { path: planRel, sha256: sha, recorded_at: '2026-11-24T00:00:00.000Z' },
        })];
      });
    };

    // ① 执行后计划被改动且未回写 → exit 1 + 专用文案 + 零写盘（status / 审计零变更）
    seedStamped();
    writeFileSync(planAbs, basePlan + '\n\n## 执行补充\n- 执行中改了计划。', 'utf-8');
    const raw = flowRaw();
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'done']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('偏差与回写');
    expect(flowRaw()).toBe(raw);

    // ② 未盖章历史需求 → 放行 + warn + done 审计记 plan_unstamped
    writeFlow((d) => { d.requirements = [req_('REQ-001', { status: 'review_pending' })]; });   // 无 plan
    const warnMock = vi.spyOn(console, 'warn').mockImplementation(() => {});
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'done']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].status).toBe('done');
    expect(warnMock.mock.calls.some((c) => String(c[0]).includes('plan_unstamped'))).toBe(true);
    expect(readFlow().log.some((e: any) => e.action === 'requirement_plan_unstamped'
      && e.detail?.plan_unstamped === true)).toBe(true);
    warnMock.mockRestore();

    // ③ --force → 留痕放行：deviations=1 + 审计 requirement_plan_deviation_forced
    seedStamped();
    writeFileSync(planAbs, basePlan + '\n\n## 执行补充\n- 执行中改了计划。', 'utf-8');
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'done', '--force']);
    expect(process.exitCode).toBe(0);
    const d = readFlow();
    expect(d.requirements[0].status).toBe('done');
    expect(d.requirements[0].plan.deviations).toBe(1);
    expect(d.log.some((e: any) => e.action === 'requirement_plan_deviation_forced' && e.detail?.deviations === 1)).toBe(true);
  });

  it('T-B10 退出码矩阵 0/1/2：并发冲突 exit 2 + 零写盘', async () => {
    // 成功 0
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    resetCapture();
    await safeParse(['req', 'claim', 'REQ-001', '--owner', 'Alice']);
    expect(process.exitCode).toBe(0);

    // 失败 1
    resetCapture();
    await safeParse(['req', 'claim', 'REQ-999', '--owner', 'Alice']);
    expect(process.exitCode).toBe(1);

    // 并发 2
    writeFlow((d) => { d.requirements = [req_('REQ-002')]; });
    const raw = flowRaw();
    const saveSpy = vi.spyOn(FlowManager.prototype, 'save').mockImplementationOnce(() => {
      throw new FlowConcurrentModificationError(1, 2);
    });
    resetCapture();
    await safeParse(['req', 'claim', 'REQ-002', '--owner', 'Alice']);
    expect(exitMock).toHaveBeenCalledWith(2);
    expect(err()).toContain('并发冲突');
    expect(flowRaw()).toBe(raw);
    saveSpy.mockRestore();
  });

  it('T-B11 写命令 --json 闭集（v1.6.1 / REQ-063）：claim/advance/complete 接受，其余写命令仍报未知选项', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    // ① 新增三命令接受 --json（A63.3）：stdout 恰一个 JSON 文档
    resetCapture();
    await safeParse(['req', 'claim', 'REQ-001', '--owner', 'Alice', '--json']);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('schemaVersion');

    // ② 其余写命令仍无 --json → commander 未知选项（边界逐字保留：只有 A63.3 三命令扩容）
    resetCapture();
    let threw: unknown = null;
    try {
      await program.parseAsync(['req', 'release', 'REQ-001', '--json'], { from: 'user' });
    } catch (e) {
      threw = e;
    }
    expect(threw).toBeInstanceOf(CommanderError);
    expect(out()).not.toContain('schemaVersion');
  });

  // ═══ 测试段 C（op-003）：board / next / help 全覆盖 / 正交 ═══

  it('T-C1 board：8 组固定顺序 + 恒含空组；--target-version 过滤；--json 8 键；no-init 分流', async () => {
    writeFlow((d) => {
      d.requirements = [
        req_('REQ-001', { status: 'draft', target_version: 'v1.3.0' }),
        req_('REQ-002', { status: 'scheduled', target_version: 'v1.3.0' }),
        req_('REQ-003', { status: 'done', target_version: 'v1.4.0' }),
      ];
    });
    resetCapture();
    await safeParse(['req', 'board']);
    expect(process.exitCode).toBe(0);
    const text = out();
    for (const s of REQ_STATUSES) {
      expect(text).toContain(`${s}（`);
    }
    // 固定顺序：draft 组行先于 scheduled 组行
    expect(text.indexOf('draft（')).toBeLessThan(text.indexOf('scheduled（'));

    // --target-version 过滤
    resetCapture();
    await safeParse(['req', 'board', '--target-version', 'v1.4.0']);
    const filtered = out();
    expect(filtered).toContain('done（1）');
    expect(filtered).toContain('draft（0）');

    // --json：groups 恒 8 键 + 空组 []
    resetCapture();
    await safeParse(['req', 'board', '--json']);
    const obj = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(obj.schemaVersion).toBe(1);
    expect(Object.keys(obj.groups)).toEqual([...REQ_STATUSES]);
    expect(obj.groups.rejected).toEqual([]);
    expect(obj.groups.draft).toHaveLength(1);
    expect(out()).not.toMatch(/\u001b\[/);

    // no-init 分流
    rmSync(join(tmpDir, '.openfeel', 'flow.json'), { force: true });
    resetCapture();
    await safeParse(['req', 'board']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('flow.json 未初始化');

    resetCapture();
    await safeParse(['req', 'board', '--json']);
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(logMock.mock.calls[0][0] as string).error).toBe('no-init');
  });

  it('T-C2 next：排序 / 筛选 / --owner 扩候选 / 空态 / --json / no-init', async () => {
    // 排序：target_version 升序 + 未指定最后 + created_at 兜底
    writeFlow((d) => {
      d.requirements = [
        req_('REQ-010', { status: 'scheduled', target_version: 'v1.3.0', created_at: '2026-01-02T00:00:00.000Z' }),
        req_('REQ-011', { status: 'scheduled', target_version: 'v1.3.0', created_at: '2026-01-01T00:00:00.000Z' }),
        req_('REQ-012', { status: 'scheduled', created_at: '2026-01-01T00:00:00.000Z' }),
      ];
    });
    resetCapture();
    await safeParse(['req', 'next']);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('下一项：REQ-011');

    // id 兜底（同 target_version / 同 created_at）
    writeFlow((d) => {
      d.requirements = [
        req_('REQ-021', { status: 'scheduled', target_version: 'v1.3.0', created_at: '2026-01-01T00:00:00.000Z' }),
        req_('REQ-020', { status: 'scheduled', target_version: 'v1.3.0', created_at: '2026-01-01T00:00:00.000Z' }),
      ];
    });
    resetCapture();
    await safeParse(['req', 'next']);
    expect(out()).toContain('下一项：REQ-020');

    // 筛选：已认领默认排除
    writeFlow((d) => {
      d.requirements = [
        req_('REQ-001', { status: 'scheduled', target_version: 'v1.4.0' }),
        req_('REQ-002', { status: 'scheduled', target_version: 'v1.3.0', owner: 'Alice' }),
        req_('REQ-003', { status: 'draft', target_version: 'v1.0.0' }),
      ];
    });
    resetCapture();
    await safeParse(['req', 'next']);
    expect(out()).toContain('下一项：REQ-001');

    // --owner 扩候选（含该 owner 已认领的 scheduled）
    resetCapture();
    await safeParse(['req', 'next', '--owner', 'Alice']);
    expect(out()).toContain('下一项：REQ-002');
    expect(out()).toContain('已认领：Alice');

    // 空态
    writeFlow((d) => { d.requirements = [req_('REQ-001', { status: 'draft' })]; });
    resetCapture();
    await safeParse(['req', 'next']);
    expect(out()).toContain('（无可接取需求）');

    resetCapture();
    await safeParse(['req', 'next', '--json']);
    const nil = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(nil.schemaVersion).toBe(1);
    expect(nil.requirement).toBeNull();

    // --json 有值载荷
    writeFlow((d) => { d.requirements = [req_('REQ-001', { status: 'scheduled', target_version: 'v1.3.0' })]; });
    resetCapture();
    await safeParse(['req', 'next', '--json']);
    const ok = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(ok.requirement.id).toBe('REQ-001');

    // no-init
    rmSync(join(tmpDir, '.openfeel', 'flow.json'), { force: true });
    resetCapture();
    await safeParse(['req', 'next']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('flow.json 未初始化');
  });

  it('T-C3 help 键双向逐键断言（117 键）：正向 hasKey + 反向命令树 ⊆ 期望 + applyHelpI18n 生效', async () => {
    const EXPECTED = [
      'help.req',
      'help.req.add', 'help.req.add.argtitle', 'help.req.add.targetVersion', 'help.req.add.priority', 'help.req.add.workflowMode',
      'help.req.add.claim', 'help.req.add.stage', 'help.req.add.start',
      // v1.6.0 / stage-132 T2：req add 正文小节
      'help.req.add.problem', 'help.req.add.goal', 'help.req.add.acceptance', 'help.req.add.plan',
      // v1.6.0 / REQ-061：req add --summary（建单即写摘要）
      'help.req.add.summary',
      'help.req.list', 'help.req.list.status', 'help.req.list.targetVersion', 'help.req.list.owner', 'help.req.list.json',
      'help.req.show', 'help.req.show.argid', 'help.req.show.json',
      'help.req.claim', 'help.req.claim.argid', 'help.req.claim.owner',
      // v1.6.0 / stage-132 T4：正文门 --force 留痕放行
      'help.req.claim.force',
      // v1.6.1 / REQ-063 A63.3：claim --json
      'help.req.claim.json',
      'help.req.release', 'help.req.release.argid',
      'help.req.set', 'help.req.set.argid', 'help.req.set.status', 'help.req.set.title', 'help.req.set.targetVersion', 'help.req.set.priority', 'help.req.set.workflowMode',
      'help.req.link', 'help.req.link.stage', 'help.req.link.requirement', 'help.req.link.unlink',
      'help.req.advance', 'help.req.advance.argid', 'help.req.advance.to',
      // v1.6.0 / stage-132 T6：计划偏差门 --force 留痕放行
      'help.req.advance.force',
      // v1.6.1 / REQ-063 A63.3：advance --json
      'help.req.advance.json',
      'help.req.board', 'help.req.board.targetVersion', 'help.req.board.json',
      'help.req.next', 'help.req.next.owner', 'help.req.next.json', 'help.req.next.limit',
      'help.req.split', 'help.req.split.argid', 'help.req.split.into', 'help.req.split.json',
      // v1.5.8 / REQ-027：req review / req verify
      'help.req.review', 'help.req.review.argid', 'help.req.review.result', 'help.req.review.by',
      'help.req.review.note', 'help.req.review.independent', 'help.req.review.self',
      'help.req.verify', 'help.req.verify.argid', 'help.req.verify.result', 'help.req.verify.kind',
      'help.req.verify.by', 'help.req.verify.note', 'help.req.verify.evidence',
      // v1.8.0 / REQ-076 B2：--command（真跑验证命令）
      'help.req.verify.command',
      // v1.5.8 / REQ-030：需求随版本归档 + 发布门 / 顺延
      'help.req.list.includeArchived',
      'help.req.release-check', 'help.req.release-check.argversion', 'help.req.release-check.json',
      'help.req.rollover', 'help.req.rollover.from', 'help.req.rollover.to', 'help.req.rollover.id', 'help.req.rollover.all',
      // v1.5.23 / REQ-043：豁免 / trivial / 一次收口
      'help.req.waive', 'help.req.waive.argid', 'help.req.waive.reason', 'help.req.waive.by', 'help.req.waive.revoke',
      'help.req.trivial', 'help.req.trivial.argid', 'help.req.trivial.reason', 'help.req.trivial.by', 'help.req.trivial.revoke',
      'help.req.complete', 'help.req.complete.argid', 'help.req.complete.result', 'help.req.complete.kind',
      'help.req.complete.note', 'help.req.complete.by', 'help.req.complete.evidence',
      'help.req.complete.independent', 'help.req.complete.self',
      // v1.6.0 / stage-132 T4 · T7：正文门 / 计划门 --force 留痕放行
      'help.req.complete.force',
      // v1.6.1 / REQ-063 A63.3：complete --json
      'help.req.complete.json',
      // v1.8.0 / REQ-076 B2：--command（真跑验证命令）
      'help.req.complete.command',
      // v1.6.0 / stage-132 T2：req body（需求正文唯一写入口）
      'help.req.body', 'help.req.body.argid', 'help.req.body.section', 'help.req.body.text',
      'help.req.body.file', 'help.req.body.append', 'help.req.body.replace', 'help.req.body.json',
      // v1.6.1 / REQ-064：req body --from（多节导入）与 req plan（需求级计划生成）
      'help.req.body.from',
      'help.req.plan', 'help.req.plan.argid', 'help.req.plan.text', 'help.req.plan.file',
      'help.req.plan.force', 'help.req.plan.json',
    ];
    expect(EXPECTED).toHaveLength(117);

    // ① 正向：zh / en 双侧 hasKey
    for (const k of EXPECTED) {
      expect(hasKey(k, 'zh-CN'), k).toBe(true);
      expect(hasKey(k, 'en'), k).toBe(true);
    }

    // ② 反向：命令树生成键 ⊆ 期望（双向锁）
    const toCamel = (flag: string): string =>
      flag.replace(/^--?/, '').replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
    const actual: string[] = [];
    const walk = (cmd: Command, path: string[]): void => {
      const prefix = 'help.' + path.join('.');
      if (cmd.description()) { actual.push(prefix); }
      for (const arg of cmd.registeredArguments ?? []) { actual.push(`${prefix}.arg${arg.name()}`); }
      for (const opt of cmd.options) {
        if ((opt as { negate?: boolean }).negate) { continue; }
        const flag = opt.long || opt.short;
        if (!flag) { continue; }
        actual.push(`${prefix}.${toCamel(flag)}`);
      }
      for (const sub of cmd.commands) { walk(sub, [...path, sub.name()]); }
    };
    const reqCmd = program.commands.find((c) => c.name() === 'req')!;
    walk(reqCmd, ['req']);
    for (const k of actual) {
      expect(EXPECTED, `命令树生成键未登记: ${k}`).toContain(k);
    }
    expect(new Set(actual).size).toBe(EXPECTED.length);

    // ③ applyHelpI18n 生效：description === t(键) 且 ≠ 原占位（子命令逐个）
    applyHelpI18n(program);
    const check = (path: string[], cmd: Command): void => {
      expect(cmd.description()).toBe(t('help.' + path.join('.'), 'zh-CN'));
      expect(cmd.description()).not.toBe('');
    };
    check(['req'], reqCmd);
    for (const sub of reqCmd.commands) {
      check(['req', sub.name()], sub);
    }
  });

  it('T-C4 既有命令零破坏：cli/index.ts 仅两行 + 顶层命令组共 21 个（含 req / chore / dev / dashboard / test）', () => {
    const cliSrc = readFileSync(new URL('../../src/cli/index.ts', import.meta.url), 'utf-8');
    // 仅两行（import + register）→ 该标识符恰出现 2 次
    expect(cliSrc.split('registerReqCommand').length - 1).toBe(2);
    const names = rootProgram.commands.map((c) => c.name());
    for (const old of ['init', 'flow', 'plan', 'view', 'archive', 'roadmap', 'instructions', 'update',
      'knowledge', 'stage', 'project', 'config', 'lint', 'migrate', 'model', 'setup']) {
      expect(names, `既有命令组缺失: ${old}`).toContain(old);
    }
    expect(names).toContain('req');
    expect(names).toContain('chore');
    expect(names).toContain('dev');
    expect(names).toContain('dashboard');
    expect(names).toContain('test');
    expect(rootProgram.commands.length).toBe(21);
  });

  it('T-C5′ 越界静态断言（stage-90；REQ-030 起解禁归档读依赖）：6 禁止串零命中 + 7 正控命中', () => {
    const src = readFileSync(new URL('../../src/commands/req.ts', import.meta.url), 'utf-8');
    expect(src.length).toBeGreaterThan(0);
    const FORBIDDEN = [
      'ALLOWED_TRANSITIONS', 'resolveStageWorkflowMode', 'getValidTargets',
      '.phase', 'allLinkedStagesDone', 'padStart',
    ];
    expect(FORBIDDEN.length).toBe(6);
    for (const n of FORBIDDEN) {
      expect(src.includes(n), `禁止串命中: ${n}`).toBe(false);
    }
    // REQ-030 新边界（正向）：`req list --include-archived` / `req show` 已归档回退**允许**命令层读归档层
    expect(src).toContain('flow-archive');
    const POSITIVE = [
      'getAllowedNextStatuses', 'REQ_STATUSES', 'REQ_ID_PATTERN',
      'linkRequirement', 'writeRequirementBodySkeleton', 'listRequirements',
      '--workflow-mode',
    ];
    expect(POSITIVE.length).toBe(7);
    for (const n of POSITIVE) {
      expect(src).toContain(n);
    }
  });
});

// ═══════════════════════════════════════
// stage-87 op-001：req split / req show 父子展示 / 零回归 golden
// ═══════════════════════════════════════
describe('stage-87 op-001 拆分与父子展示', () => {
  let tmpDir: string;
  let program: Command;
  let logMock: ReturnType<typeof vi.fn>;
  let errorMock: ReturnType<typeof vi.fn>;
  let cwdMock: ReturnType<typeof vi.fn>;
  let exitMock: ReturnType<typeof vi.fn>;
  let prevExitCode: number | string | undefined;

  beforeEach(async () => {
    mockHome.dir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-split-home-'));
    tmpDir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-split-test-'));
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
    rmSync(mockHome.dir, { recursive: true, force: true });
    logMock.mockRestore();
    errorMock.mockRestore();
    cwdMock.mockRestore();
    exitMock.mockRestore();
    process.exitCode = prevExitCode;

    const realRaw = existsSync(REAL_FLOW_PATH) ? readFileSync(REAL_FLOW_PATH, 'utf-8') : null;
    expect(realRaw).toBe(REAL_FLOW_RAW);
    expect(snapshotReqDir(REAL_REQ_DIR)).toEqual(REAL_REQ_SNAPSHOT);
  });

  async function safeParse(args: string[]): Promise<void> {
    try {
      await program.parseAsync(args, { from: 'user' });
    } catch (err) {
      if (!(err instanceof CommanderError)) { throw err; }
    }
  }

  function out(): string { return logMock.mock.calls.map((c) => c[0] as string).join('\n'); }
  function err(): string { return errorMock.mock.calls.map((c) => c[0] as string).join('\n'); }
  function resetCapture(): void { logMock.mockClear(); errorMock.mockClear(); process.exitCode = 0; }
  function readFlow(): any { return JSON.parse(readFileSync(join(tmpDir, '.openfeel', 'flow.json'), 'utf-8')); }
  function flowRaw(): string { return readFileSync(join(tmpDir, '.openfeel', 'flow.json'), 'utf-8'); }
  function writeFlow(mutate: (d: any) => void): void {
    const d = readFlow();
    mutate(d);
    writeFileSync(join(tmpDir, '.openfeel', 'flow.json'), JSON.stringify(d, null, 2) + '\n', 'utf-8');
  }
  function req_(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id,
      title: `需求 ${id}`,
      status: 'draft',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      ...overrides,
    };
  }

  // ═══ T-D1 split 成功（human）═══

  it('T-D1 split 成功：落库 3 条 + parent_id + scheduled + 两正文骨架 + 审计 + revision +1 + 父零副作用', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    const revBefore = readFlow().meta.revision;
    const parentBefore = { ...readFlow().requirements[0] };

    resetCapture();
    await safeParse(['req', 'split', 'REQ-001', '--into', 'A', '--into', 'B']);

    expect(process.exitCode).toBe(0);
    const d = readFlow();
    expect(d.meta.revision).toBe(revBefore + 1);
    expect(d.requirements).toHaveLength(3);
    expect(d.requirements[1].id).toBe('REQ-002');
    expect(d.requirements[2].id).toBe('REQ-003');
    for (const c of [d.requirements[1], d.requirements[2]]) {
      expect(c.parent_id).toBe('REQ-001');
      expect(c.status).toBe('scheduled');
      expect(c.body_path).toBe(`.openfeel/requirements/${c.id}.md`);
    }
    // 父零副作用（逐字不变）
    expect(d.requirements[0]).toEqual(parentBefore);
    // 审计
    const splitLogs = d.log.filter((e: any) => e.action === 'requirement_split');
    expect(splitLogs).toHaveLength(1);
    expect(splitLogs[0].detail.children).toEqual(['REQ-002', 'REQ-003']);
    // 两正文骨架文件
    const body1 = join(tmpDir, '.openfeel', 'requirements', 'REQ-002.md');
    const body2 = join(tmpDir, '.openfeel', 'requirements', 'REQ-003.md');
    expect(existsSync(body1)).toBe(true);
    expect(existsSync(body2)).toBe(true);
    expect(readFileSync(body1, 'utf-8')).toContain('## 父需求\n\nREQ-001');
    // 输出
    expect(out()).toContain('REQ-002');
    expect(out()).toContain('REQ-003');
  });

  // ═══ T-D2 split --json 成功（单文档 / stderr 零输出）═══

  it('T-D2 split --json 成功：单文档 { schemaVersion, parent, children } + 元素含 body_path + stderr 零输出', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    resetCapture();
    await safeParse(['req', 'split', 'REQ-001', '--into', 'A', '--into', 'B', '--json']);

    expect(process.exitCode).toBe(0);
    expect(logMock.mock.calls.length).toBe(1);                    // stdout 纯单文档
    const obj = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(obj.schemaVersion).toBe(1);
    expect(obj.parent).toBe('REQ-001');
    expect(obj.children).toHaveLength(2);
    expect(obj.children[0].id).toBe('REQ-002');
    expect(obj.children[0].body_path).toBe('.openfeel/requirements/REQ-002.md');
    expect(err()).toBe('');
  });

  // ═══ T-D3 失败分流零写盘（四径 × human / --json）═══

  it('T-D3 失败四径：human exit 1 + 文案 + 零写盘；--json 纯 JSON error 码 + stderr 零输出', async () => {
    const cases: Array<{ args: string[]; setup?: () => void; code: string; humanMsg: string }> = [
      { args: ['req', 'split', 'REQ-001'], code: 'invalid-argument', humanMsg: '未提供 --into' },
      { args: ['req', 'split', 'REQ-999', '--into', 'A'], code: 'not_found', humanMsg: '需求 REQ-999 不存在' },
      {
        args: ['req', 'split', 'REQ-001', '--into', 'A'],
        setup: () => { writeFlow((dd) => { dd.requirements = [req_('REQ-001', { status: 'done' })]; }); },
        code: 'invalid_status',
        humanMsg: '已是终态',
      },
      { args: ['req', 'split', 'REQ-001', '--into', '   '], code: 'invalid_field', humanMsg: '子需求取值非法' },
    ];

    for (const c of cases) {
      // human 径
      writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
      c.setup?.();
      resetCapture();
      const raw = flowRaw();
      await safeParse(c.args);
      expect(process.exitCode, c.code).toBe(1);
      expect(err()).toContain(c.humanMsg);
      expect(flowRaw()).toBe(raw);                                 // 零写盘
      expect(logMock.mock.calls.length).toBe(0);

      // --json 径
      resetCapture();
      const raw2 = flowRaw();
      await safeParse([...c.args, '--json']);
      expect(process.exitCode, c.code).toBe(1);
      expect(logMock.mock.calls.length).toBe(1);
      const obj = JSON.parse(logMock.mock.calls[0][0] as string);
      expect(obj.schemaVersion).toBe(1);
      expect(obj.error).toBe(c.code);
      expect(err()).toBe('');                                      // stderr 零输出
      expect(flowRaw()).toBe(raw2);
    }
  });

  // ═══ T-D4 并发冲突 exit 2（契约边界：走统一 stderr 出口）═══

  it('T-D4 split 并发冲突：exit 2 + 并发文案 + flow.json 逐字不变', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    const raw = flowRaw();
    const saveSpy = vi.spyOn(FlowManager.prototype, 'save').mockImplementationOnce(() => {
      throw new FlowConcurrentModificationError(1, 2);
    });
    resetCapture();
    await safeParse(['req', 'split', 'REQ-001', '--into', 'A']);
    expect(exitMock).toHaveBeenCalledWith(2);
    expect(err()).toContain('并发冲突');
    expect(flowRaw()).toBe(raw);
    saveSpy.mockRestore();
  });

  // ═══ T-D5 show 父子展示（human + --json 只增不改）═══

  it('T-D5 show 父子：父视图 / 子视图 human 插入式 + --json 新键追加在既有三键之后', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    resetCapture();
    await safeParse(['req', 'split', 'REQ-001', '--into', 'A', '--into', 'B']);
    expect(process.exitCode).toBe(0);

    // 父视图
    resetCapture();
    await safeParse(['req', 'show', 'REQ-001']);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('父需求: （无）');
    expect(out()).toContain('子需求:');
    expect(out()).toContain('  - REQ-002 [scheduled] A');
    expect(out()).toContain('  - REQ-003 [scheduled] B');

    // 子视图
    resetCapture();
    await safeParse(['req', 'show', 'REQ-002']);
    expect(out()).toContain('父需求: REQ-001');
    expect(out()).toContain('子需求: （无）');
    expect(out()).not.toContain('  - REQ-002 [scheduled] A');

    // --json 只增不改
    resetCapture();
    await safeParse(['req', 'show', 'REQ-001', '--json']);
    const obj = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(Object.keys(obj)).toEqual(['schemaVersion', 'requirement', 'stages', 'parent', 'children']);
    expect(obj.schemaVersion).toBe(1);
    expect(obj.requirement.id).toBe('REQ-001');
    expect(Array.isArray(obj.stages)).toBe(true);
    expect(obj.parent).toBeNull();
    expect(obj.children).toEqual(['REQ-002', 'REQ-003']);
    expect(err()).toBe('');
  });

  // ═══ T-D6 悬空 parent_id（REV-87-004①）═══

  it('T-D6 悬空 parent_id：原样回显、不报错、exit 0', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001', { parent_id: 'REQ-999' })]; });
    resetCapture();
    await safeParse(['req', 'show', 'REQ-001']);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('REQ-999');
    expect(err()).toBe('');
  });

  // ═══ T-D7 零回归取证（golden 内联 + 正控）═══

  it('T-D7 零回归 golden：add 逐字 + show（无父无子）逐字 + 正控 + 二次执行一致', async () => {
    // ① req add（未受影响写命令）
    resetCapture();
    await safeParse(['req', 'add', '金标准']);
    expect(process.exitCode).toBe(0);
    const addGolden = [
      '已创建 REQ-001：金标准（状态 draft）',
      `正文骨架：${join(tmpDir, '.openfeel', 'requirements', 'REQ-001.md')}`,
    ].join('\n');
    expect(out()).toBe(addGolden);

    // ② req show（无父无子）—— 含新增两行（有意增量 golden）
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    resetCapture();
    await safeParse(['req', 'show', 'REQ-001']);
    const showGolden = [
      'REQ-001：需求 REQ-001',
      '状态: draft ｜ 预估版本: (无) ｜ 优先级: (无)',
      '认领人: （无）',
      '创建: 2026-01-01T00:00:00.000Z ｜ 更新: 2026-01-01T00:00:00.000Z',
      '正文: (无)',
      '父需求: （无）',
      '子需求: （无）',
      '关联阶段: （无）',
    ].join('\n');
    expect(out()).toBe(showGolden);

    // ③ 正控：golden 非空 + 唯一哨兵 + 二次执行逐字相同
    expect(addGolden.length).toBeGreaterThan(0);
    expect(showGolden.length).toBeGreaterThan(0);
    expect(addGolden).toContain('已创建 REQ-001');
    expect(showGolden).toContain('创建: ');
    resetCapture();
    await safeParse(['req', 'show', 'REQ-001']);
    expect(out()).toBe(showGolden);
  });
});

// ═══════════════════════════════════════
// stage-87 op-002：接取视图（next --limit / board owner 后缀）与并行接取
// ═══════════════════════════════════════
describe('stage-87 op-002 接取视图与并行接取', () => {
  let tmpDir: string;
  let program: Command;
  let logMock: ReturnType<typeof vi.fn>;
  let errorMock: ReturnType<typeof vi.fn>;
  let cwdMock: ReturnType<typeof vi.fn>;
  let prevExitCode: number | string | undefined;

  beforeEach(async () => {
    mockHome.dir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-next-home-'));
    tmpDir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-next-test-'));
    mockedChild.execSync.mockReset();
    mockedChild.execFileSync.mockReset();
    await initProject(tmpDir);

    logMock = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorMock = vi.spyOn(console, 'error').mockImplementation(() => {});
    cwdMock = vi.spyOn(process, 'cwd').mockReturnValue(tmpDir);
    prevExitCode = process.exitCode;
    process.exitCode = 0;

    program = new Command();
    program.exitOverride();
    registerReqCommand(program);
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    rmSync(mockHome.dir, { recursive: true, force: true });
    logMock.mockRestore();
    errorMock.mockRestore();
    cwdMock.mockRestore();
    process.exitCode = prevExitCode;

    const realRaw = existsSync(REAL_FLOW_PATH) ? readFileSync(REAL_FLOW_PATH, 'utf-8') : null;
    expect(realRaw).toBe(REAL_FLOW_RAW);
    expect(snapshotReqDir(REAL_REQ_DIR)).toEqual(REAL_REQ_SNAPSHOT);
  });

  async function safeParse(args: string[]): Promise<void> {
    try {
      await program.parseAsync(args, { from: 'user' });
    } catch (err) {
      if (!(err instanceof CommanderError)) { throw err; }
    }
  }

  function out(): string { return logMock.mock.calls.map((c) => c[0] as string).join('\n'); }
  function err(): string { return errorMock.mock.calls.map((c) => c[0] as string).join('\n'); }
  function resetCapture(): void { logMock.mockClear(); errorMock.mockClear(); process.exitCode = 0; }
  function readFlow(): any { return JSON.parse(readFileSync(join(tmpDir, '.openfeel', 'flow.json'), 'utf-8')); }
  function flowRaw(): string { return readFileSync(join(tmpDir, '.openfeel', 'flow.json'), 'utf-8'); }
  function writeFlow(mutate: (d: any) => void): void {
    const d = readFlow();
    mutate(d);
    writeFileSync(join(tmpDir, '.openfeel', 'flow.json'), JSON.stringify(d, null, 2) + '\n', 'utf-8');
  }
  function req_(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id,
      title: `需求 ${id}`,
      status: 'draft',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      ...overrides,
    };
  }

  // ═══ T-E1 端到端并行接取 ═══

  it('T-E1 端到端并行接取：split 父（2 子）→ 两 owner 各 claim → revision +2 → next 双视角', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    resetCapture();
    await safeParse(['req', 'split', 'REQ-001', '--into', 'A', '--into', 'B']);
    expect(process.exitCode).toBe(0);
    // v1.6.0 / stage-132 T4（A2c）：子需求正文是骨架 → 认领前先写实（认领门）
    for (const child of ['REQ-002', 'REQ-003']) {
      resetCapture();
      await fillReqBody(program, child);
      expect(process.exitCode).toBe(0);
    }
    const revAfterSplit = readFlow().meta.revision;

    resetCapture();
    await safeParse(['req', 'claim', 'REQ-002', '--owner', 'Alice']);
    expect(process.exitCode).toBe(0);
    resetCapture();
    await safeParse(['req', 'claim', 'REQ-003', '--owner', 'Bob']);
    expect(process.exitCode).toBe(0);

    const d = readFlow();
    expect(d.meta.revision).toBe(revAfterSplit + 2);              // 两写命令各 +1
    expect(d.requirements.find((r: any) => r.id === 'REQ-002').owner).toBe('Alice');
    expect(d.requirements.find((r: any) => r.id === 'REQ-003').owner).toBe('Bob');
    expect(d.log.filter((e: any) => e.action === 'requirement_claim')).toHaveLength(2);

    // --owner Alice 视角 → REQ-002 在候选
    resetCapture();
    await safeParse(['req', 'next', '--owner', 'Alice']);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('REQ-002');

    // 无 --owner → 两子均已认领 → 空态
    resetCapture();
    await safeParse(['req', 'next']);
    expect(out()).toBe('（无可接取需求）');
  });

  // ═══ T-E2 board owner 后缀 ═══

  it('T-E2 board owner 后缀：有 owner 追加后缀、无 owner 逐字；--json groups 键集与值逐字', async () => {
    writeFlow((d) => {
      d.requirements = [
        req_('REQ-001', { owner: 'Alice', claimed_at: '2026-02-01T00:00:00.000Z' }),
        req_('REQ-002'),
      ];
    });
    resetCapture();
    await safeParse(['req', 'board']);
    expect(process.exitCode).toBe(0);
    const lines = out().split('\n');
    expect(lines).toContain('  - REQ-001 需求 REQ-001（已认领：Alice）');
    expect(lines).toContain('  - REQ-002 需求 REQ-002');           // 无 owner：逐字（无后缀）
    expect(lines.filter((l) => l.startsWith('  - REQ-002 '))).toHaveLength(1);

    resetCapture();
    await safeParse(['req', 'board', '--json']);
    const obj = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(Object.keys(obj)).toEqual(['schemaVersion', 'groups']);   // 无 key 变化
    expect(Object.keys(obj.groups)).toEqual([...REQ_STATUSES]);
    expect(obj.groups.draft).toHaveLength(2);
    expect(obj.groups.draft[0].owner).toBe('Alice');                 // 元素本已含 owner
    expect('owner' in obj.groups.draft[1]).toBe(false);
  });

  // ═══ T-E3 --limit 矩阵 ═══

  it('T-E3 req next --limit 矩阵：缺省 / 显式 1 / 2 / 5 / 非法 / 空候选 + 只读零写盘', async () => {
    writeFlow((d) => {
      d.requirements = [
        req_('REQ-001', { status: 'scheduled', target_version: 'v1.3.0', created_at: '2026-01-01T00:00:00.000Z' }),
        req_('REQ-002', { status: 'scheduled', target_version: 'v1.3.0', created_at: '2026-01-02T00:00:00.000Z' }),
        req_('REQ-003', { status: 'scheduled', target_version: 'v1.4.0', created_at: '2026-01-03T00:00:00.000Z' }),
      ];
    });
    const revBefore = readFlow().meta.revision;
    const logLenBefore = readFlow().log.length;

    // ① 缺省（未传）→ human 单行 golden
    resetCapture();
    await safeParse(['req', 'next']);
    expect(process.exitCode).toBe(0);
    const defaultOut = out();
    expect(defaultOut).toBe('下一项：REQ-001 [scheduled] 需求 REQ-001');

    // ② 缺省 --json → 两键逐字（不含 candidates）
    resetCapture();
    await safeParse(['req', 'next', '--json']);
    const j0 = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(Object.keys(j0)).toEqual(['schemaVersion', 'requirement']);
    expect(j0.requirement.id).toBe('REQ-001');

    // ③ 显式 --limit 1（REV-87-004②）→ 与缺省逐字相同；键集相同（正控）
    resetCapture();
    await safeParse(['req', 'next', '--limit', '1']);
    expect(out()).toBe(defaultOut);
    resetCapture();
    await safeParse(['req', 'next', '--limit', '1', '--json']);
    const j1 = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(Object.keys(j1)).toEqual(Object.keys(j0));

    // ④ --limit 2（候选 ≥3）→ label + 2 行；--json 既有两键 + candidates（长度 2，顺序 = 冻结排序前 2）
    resetCapture();
    await safeParse(['req', 'next', '--limit', '2']);
    expect(out()).toBe([
      '可接取需求（2）:',
      '  - REQ-001 [scheduled] 需求 REQ-001',
      '  - REQ-002 [scheduled] 需求 REQ-002',
    ].join('\n'));
    resetCapture();
    await safeParse(['req', 'next', '--limit', '2', '--json']);
    const j2 = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(Object.keys(j2)).toEqual(['schemaVersion', 'requirement', 'candidates']);
    expect(j2.candidates.map((c: any) => c.id)).toEqual(['REQ-001', 'REQ-002']);

    // ⑤ --limit 5（候选恰 3）→ 3 行 / candidates 长度 3（不补空行）
    resetCapture();
    await safeParse(['req', 'next', '--limit', '5']);
    expect(out().split('\n')).toHaveLength(4);                     // label + 3 行
    expect(out()).toContain('可接取需求（3）:');
    expect(out()).not.toContain('可接取需求（5）:');
    resetCapture();
    await safeParse(['req', 'next', '--limit', '5', '--json']);
    expect(JSON.parse(logMock.mock.calls[0][0] as string).candidates).toHaveLength(3);

    // ⑥ 非法值（0 / -1 / abc / 1.5）→ exit 1 + 零写盘；--json → invalid-argument + stderr 零输出
    for (const bad of ['0', '-1', 'abc', '1.5']) {
      resetCapture();
      const raw = flowRaw();
      await safeParse(['req', 'next', '--limit', bad]);
      expect(process.exitCode, `human ${bad}`).toBe(1);
      expect(err()).toContain('非法 --limit 值');
      expect(flowRaw()).toBe(raw);

      resetCapture();
      await safeParse(['req', 'next', '--limit', bad, '--json']);
      expect(process.exitCode, `json ${bad}`).toBe(1);
      expect(logMock.mock.calls.length).toBe(1);
      const jb = JSON.parse(logMock.mock.calls[0][0] as string);
      expect(jb.schemaVersion).toBe(1);
      expect(jb.error).toBe('invalid-argument');
      expect(err()).toBe('');
      expect(flowRaw()).toBe(raw);
    }

    // ⑦ --limit > 1 且候选 0（REV-87-006 组合）→ 空态优先于多行 label
    writeFlow((d) => { d.requirements = [req_('REQ-001', { status: 'draft' })]; });
    resetCapture();
    await safeParse(['req', 'next', '--limit', '2']);
    expect(process.exitCode).toBe(0);
    expect(out()).toBe('（无可接取需求）');
    resetCapture();
    await safeParse(['req', 'next', '--limit', '2', '--json']);
    const jEmpty = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(jEmpty.requirement).toBeNull();
    expect(jEmpty.candidates).toEqual([]);

    // ⑧ 认证只读：上述全部路径 revision / log 长度逐字不变（零 save / 零审计）
    expect(readFlow().meta.revision).toBe(revBefore);
    expect(readFlow().log.length).toBe(logLenBefore);
  });

  // ═══ T-E4 零回归 golden（含正控）═══

  it('T-E4 零回归 golden：board（无 owner 数据）逐字 + next（缺省）逐字 + 正控 + 二次执行一致', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001', { status: 'scheduled' })]; });

    resetCapture();
    await safeParse(['req', 'board']);
    const boardGolden = [
      'draft（0）',
      'scheduled（1）',
      '  - REQ-001 需求 REQ-001',
      'in_progress（0）',
      // v1.6.1 / REQ-063 A63.1：值域新增 review_pending（旧 7 组一个不删，新档插在 in_progress 与 done 之间）
      'review_pending（0）',
      'done（0）',
      'blocked（0）',
      'cancelled（0）',
      'rejected（0）',
    ].join('\n');
    expect(out()).toBe(boardGolden);

    resetCapture();
    await safeParse(['req', 'next']);
    const nextGolden = '下一项：REQ-001 [scheduled] 需求 REQ-001';
    expect(out()).toBe(nextGolden);

    // 正控：非空 + 唯一哨兵 + 二次执行逐字相同
    expect(boardGolden.length).toBeGreaterThan(0);
    expect(nextGolden.length).toBeGreaterThan(0);
    expect(boardGolden).toContain('draft（0）');
    expect(nextGolden).toContain('下一项：');
    resetCapture();
    await safeParse(['req', 'board']);
    expect(out()).toBe(boardGolden);
    resetCapture();
    await safeParse(['req', 'next']);
    expect(out()).toBe(nextGolden);
  });
});

// ═══════════════════════════════════════
// stage-90 op-002：需求级模式属性（CLI 面：字段 / 下发 / 载体门 / 零注入）
// ═══════════════════════════════════════
describe('stage-90 op-002 需求级模式属性（CLI）', () => {
  let tmpDir: string;
  let program: Command;
  let logMock: ReturnType<typeof vi.fn>;
  let errorMock: ReturnType<typeof vi.fn>;
  let cwdMock: ReturnType<typeof vi.fn>;
  let exitMock: ReturnType<typeof vi.fn>;
  let prevExitCode: number | string | undefined;

  const STAGE = 'v1.0.0-stage-01';

  beforeEach(async () => {
    mockHome.dir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-req90-home-'));
    tmpDir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-req90-test-'));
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
    rmSync(mockHome.dir, { recursive: true, force: true });
    logMock.mockRestore();
    errorMock.mockRestore();
    cwdMock.mockRestore();
    exitMock.mockRestore();
    process.exitCode = prevExitCode;

    const realRaw = existsSync(REAL_FLOW_PATH) ? readFileSync(REAL_FLOW_PATH, 'utf-8') : null;
    expect(realRaw).toBe(REAL_FLOW_RAW);
    expect(snapshotReqDir(REAL_REQ_DIR)).toEqual(REAL_REQ_SNAPSHOT);
  });

  async function safeParse(args: string[]): Promise<void> {
    try {
      await program.parseAsync(args, { from: 'user' });
    } catch (err) {
      if (!(err instanceof CommanderError)) { throw err; }
    }
  }

  function out(): string { return logMock.mock.calls.map((c) => c[0] as string).join('\n'); }
  function err(): string { return errorMock.mock.calls.map((c) => c[0] as string).join('\n'); }
  function resetCapture(): void { logMock.mockClear(); errorMock.mockClear(); process.exitCode = 0; }
  function readFlow(): any { return JSON.parse(readFileSync(join(tmpDir, '.openfeel', 'flow.json'), 'utf-8')); }
  function flowRaw(): string { return readFileSync(join(tmpDir, '.openfeel', 'flow.json'), 'utf-8'); }
  function writeFlow(mutate: (d: any) => void): void {
    const d = readFlow();
    mutate(d);
    writeFileSync(join(tmpDir, '.openfeel', 'flow.json'), JSON.stringify(d, null, 2) + '\n', 'utf-8');
  }
  function req_(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id,
      title: `需求 ${id}`,
      status: 'scheduled',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      ...overrides,
    };
  }
  function statusPathOf(): string { return join(tmpDir, '.openfeel', 'plan', 'v1', 'stage-01', 'status.md'); }

  /** 建阶段：flow.json 注册（可选关联需求）+ status.md（无「工作流模式」行 = 插入语义） */
  function setupStage(requirementId?: string): string {
    const mgr = new FlowManager(tmpDir);
    mgr.registerStage(STAGE);
    mgr.save();
    writeFlow((d) => { d.stages[STAGE].requirement_id = requirementId ?? null; });
    const dir = join(tmpDir, '.openfeel', 'plan', 'v1', 'stage-01');
    mkdirSync(dir, { recursive: true });
    writeFileSync(statusPathOf(), `# ${STAGE} 状态\n\n- **执行模式**：manual\n- **自动推进**：disabled\n- **状态**：planned\n`, 'utf-8');
    return statusPathOf();
  }

  it('T90-REQ-7：req add --workflow-mode 合法写入 / 非法 exit 1 零写盘', async () => {
    await safeParse(['req', 'add', '带模式需求', '--workflow-mode', 'fast']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].workflow_mode).toBe('fast');

    resetCapture();
    const raw = flowRaw();
    await safeParse(['req', 'add', '非法模式需求', '--workflow-mode', 'bogus']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('需求工作流模式非法');
    expect(flowRaw()).toBe(raw);                                  // 零写盘
  });

  it('T90-REQ-8：req set --workflow-mode 值写入 + --json 含字段 + noFields 守卫已扩键', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    await safeParse(['req', 'set', 'REQ-001', '--workflow-mode', 'full']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].workflow_mode).toBe('full');

    resetCapture();
    await safeParse(['req', 'show', 'REQ-001', '--json']);
    expect(JSON.parse(out()).requirement.workflow_mode).toBe('full');

    resetCapture();
    await safeParse(['req', 'set', 'REQ-001']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('--workflow-mode');
  });

  it('T90-REQ-9：req link 下发（需求 fast → status.md 字段 + flow.json 冗余同批 + 提示文案）', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001', { workflow_mode: 'fast' })]; });
    const p = setupStage();
    expect(readFileSync(p, 'utf-8')).not.toContain('工作流模式');

    resetCapture();
    await safeParse(['req', 'link', '--stage', STAGE, '--requirement', 'REQ-001']);

    expect(process.exitCode).toBe(0);
    expect(readFileSync(p, 'utf-8')).toContain('- **工作流模式**：fast');     // status.md 字段
    expect(readFlow().stages[STAGE].workflow_mode).toBe('fast');            // flow.json 冗余同批
    expect(out()).toContain('已将需求工作流模式 fast 下发到阶段');
  });

  it('T90-REQ-10：无模式需求 link → 零下发（status.md 不含模式行 + 无提示）', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    const p = setupStage();

    resetCapture();
    await safeParse(['req', 'link', '--stage', STAGE, '--requirement', 'REQ-001']);

    expect(process.exitCode).toBe(0);
    expect(readFileSync(p, 'utf-8')).not.toContain('工作流模式');
    expect(readFlow().stages[STAGE].workflow_mode).toBeUndefined();
    expect(out()).not.toContain('下发');
  });

  it('T90-REQ-11：req set --workflow-mode 下发到已关联阶段（先落盘主变更 → 再下发）', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001', { workflow_mode: 'fast' })]; });
    const p = setupStage('REQ-001');

    await safeParse(['req', 'set', 'REQ-001', '--workflow-mode', 'full']);

    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].workflow_mode).toBe('full');
    expect(readFileSync(p, 'utf-8')).toContain('- **工作流模式**：full');
    expect(readFlow().stages[STAGE].workflow_mode).toBe('full');
    expect(out()).toContain('已将工作流模式 full 下发到 1 个关联阶段');
  });

  it('T90-REQ-12：需求侧载体门（有链接阶段 + general → exit 1 零写盘；零链接 general 成功）', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001', { workflow_mode: 'fast' })]; });
    setupStage('REQ-001');
    const raw = flowRaw();

    resetCapture();
    await safeParse(['req', 'set', 'REQ-001', '--workflow-mode', 'general']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('general（无流水线）仅限无关联阶段的需求');
    expect(flowRaw()).toBe(raw);                                            // 零变更零审计

    resetCapture();
    writeFlow((d) => { d.requirements.push(req_('REQ-002', { workflow_mode: 'general' })); });
    await safeParse(['req', 'link', '--stage', STAGE, '--requirement', 'REQ-002']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('工作流模式为 general（无流水线）——不接受阶段关联');

    resetCapture();
    await safeParse(['req', 'add', '零链接通用需求', '--workflow-mode', 'general']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements.find((r: any) => r.id === 'REQ-003').workflow_mode).toBe('general');
  });

  it('T90-REQ-13：零注入（C9）——旧 flow.json（无模式字段）load→save 字节级不变 + show --json 缺省无键', async () => {
    writeFlow((d) => { d.requirements = [req_('REQ-001')]; });
    const before = flowRaw();
    await safeParse(['req', 'show', 'REQ-001', '--json']);
    expect(flowRaw()).toBe(before);
    expect(JSON.parse(out()).requirement).not.toHaveProperty('workflow_mode');   // 缺省不出现该键

    resetCapture();
    await safeParse(['req', 'list', '--json']);
    expect(flowRaw()).toBe(before);
    expect(JSON.parse(out()).requirements[0]).not.toHaveProperty('workflow_mode');
  });

  it('T90-REQ-14：req show --json 行内描述含 parent, children（REV-88-010）', () => {
    const src = readFileSync(new URL('../../src/commands/req.ts', import.meta.url), 'utf-8');
    expect(src).toContain('{ schemaVersion, requirement, stages, parent, children }');
    expect(src).not.toContain('{ schemaVersion, requirement, stages }');
  });
});

// ═══════════════════════════════════════
// stage-93 op-001：BUG-002 完成路径（CLI 面：general 显式完成 / 同源放行 / 专用拒绝文案）
// ═══════════════════════════════════════
describe('stage-93 op-001 BUG-002 完成路径（CLI）', () => {
  let tmpDir: string;
  let program: Command;
  let logMock: ReturnType<typeof vi.fn>;
  let errorMock: ReturnType<typeof vi.fn>;
  let cwdMock: ReturnType<typeof vi.fn>;
  let exitMock: ReturnType<typeof vi.fn>;
  let prevExitCode: number | string | undefined;

  beforeEach(async () => {
    mockHome.dir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-req93-home-'));
    tmpDir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-req93-test-'));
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
    rmSync(mockHome.dir, { recursive: true, force: true });
    logMock.mockRestore();
    errorMock.mockRestore();
    cwdMock.mockRestore();
    exitMock.mockRestore();
    process.exitCode = prevExitCode;

    const realRaw = existsSync(REAL_FLOW_PATH) ? readFileSync(REAL_FLOW_PATH, 'utf-8') : null;
    expect(realRaw).toBe(REAL_FLOW_RAW);
    expect(snapshotReqDir(REAL_REQ_DIR)).toEqual(REAL_REQ_SNAPSHOT);
  });

  async function safeParse(args: string[]): Promise<void> {
    try {
      await program.parseAsync(args, { from: 'user' });
    } catch (err) {
      if (!(err instanceof CommanderError)) { throw err; }
    }
  }

  function out(): string { return logMock.mock.calls.map((c) => c[0] as string).join('\n'); }
  function err(): string { return errorMock.mock.calls.map((c) => c[0] as string).join('\n'); }
  function resetCapture(): void { logMock.mockClear(); errorMock.mockClear(); process.exitCode = 0; }
  function readFlow(): any { return JSON.parse(readFileSync(join(tmpDir, '.openfeel', 'flow.json'), 'utf-8')); }
  function flowRaw(): string { return readFileSync(join(tmpDir, '.openfeel', 'flow.json'), 'utf-8'); }
  function req_(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id,
      title: `需求 ${id}`,
      status: 'scheduled',
      created_at: '2026-01-01T00:00:00.000Z',
      // v1.5.8 / REQ-027：done 门前置（负向用例显式置 undefined 覆盖）
      review: { result: 'pass', by: 'reviewer', at: '2026-01-01T00:00:00.000Z', note: 'ok', independent: true },
      verification: { result: 'pass', kind: 'test', by: 'tester', at: '2026-01-01T00:00:00.000Z', note: 'ok' },
      ...overrides,
    };
  }
  function seedReq(overrides: Record<string, unknown>): void {
    const d = readFlow();
    d.requirements = [req_('REQ-001', overrides)];
    writeFileSync(join(tmpDir, '.openfeel', 'flow.json'), JSON.stringify(d, null, 2) + '\n', 'utf-8');
  }
  function seedStage(requirementId: string, phase: string): void {
    const d = readFlow();
    d.stages = {
      'v1.0.0-stage-01': { name: 'S', phase, status: 'planned', deps: [], ops: {}, requirement_id: requirementId },
    };
    writeFileSync(join(tmpDir, '.openfeel', 'flow.json'), JSON.stringify(d, null, 2) + '\n', 'utf-8');
  }

  it('T93.6：重现链转正——general 需求 advance --to done exit 0（零关联显式完成）', async () => {
    await safeParse(['req', 'add', '通用工作者需求', '--workflow-mode', 'general']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].workflow_mode).toBe('general');
    expect(readFlow().requirements[0].status).toBe('draft');

    // v1.6.0 / stage-132 T4 + T7：general 需求无阶段兜底 ⇒ 正文与需求级计划都是硬前置
    // （门本身的反向取证见「T4 正文门 / T7 需求级计划门（CLI）」段；此处只补前置，保持「转正链」语义）
    resetCapture();
    await fillReqBody(program, 'REQ-001');
    expect(process.exitCode).toBe(0);
    writeReqPlan(tmpDir, 'REQ-001');

    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'scheduled']);
    expect(process.exitCode).toBe(0);

    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'in_progress']);
    expect(process.exitCode).toBe(0);

    // v1.6.1 / REQ-063 A63.1：审查相位（in_progress → review_pending）不可跳过
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'review_pending']);
    expect(process.exitCode).toBe(0);

    // v1.5.8 / REQ-027：done 门要求审查 + 验证均 pass（先记录，再推进）
    resetCapture();
    await safeParse(['req', 'review', 'REQ-001', '--result', 'pass', '--by', 'reviewer', '--note', 'ok', '--independent']);
    expect(process.exitCode).toBe(0);
    resetCapture();
    await safeParse(['req', 'verify', 'REQ-001', '--result', 'pass', '--kind', 'test', '--by', 'tester', '--note', 'ok']);
    expect(process.exitCode).toBe(0);

    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'done']);
    expect(process.exitCode).toBe(0);                                        // 修复前恒 exit 1（死锁）
    expect(readFlow().requirements[0].status).toBe('done');
    expect(out()).toContain('已推进 REQ-001：review_pending → done');         // 成功文案在位
    expect(readFlow().log.some((e: any) => e.action === 'requirement_status')).toBe(true);
  });

  it('T93.7：req set --status done 同源放行（general）+ req board done 桶收纳', async () => {
    seedReq({ status: 'review_pending', workflow_mode: 'general' });
    resetCapture();
    await safeParse(['req', 'set', 'REQ-001', '--status', 'done']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].status).toBe('done');

    resetCapture();
    await safeParse(['req', 'board', '--json']);
    expect(process.exitCode).toBe(0);
    const groups = JSON.parse(out()).groups;
    expect(groups.done.map((r: any) => r.id)).toContain('REQ-001');
  });

  it('T93.8：零关联非 general 需求可显式完成（v1.5.7 解耦；advance / set 两路径 + 审计 / 写盘在位）', async () => {
    // v1.6.1 / REQ-063 A63.1：done 门前置状态 = review_pending（in_progress→done 直连已移除）
    // advance 路径：零关联 → 放行
    seedReq({ status: 'review_pending' });
    let raw = flowRaw();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'done']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].status).toBe('done');
    expect(readFlow().log.some((e: any) => e.action === 'requirement_status' && e.detail?.to === 'done')).toBe(true);
    expect(flowRaw()).not.toBe(raw);                                         // 落盘（非零写盘）

    // set 路径（同源放行）
    seedReq({ status: 'review_pending' });
    resetCapture();
    await safeParse(['req', 'set', 'REQ-001', '--status', 'done']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].status).toBe('done');

    // 关联阶段仍在 plan_pending → 仍拒绝（专用 done 门文案 + 零写盘）
    seedReq({ status: 'review_pending' });
    seedStage('REQ-001', 'plan_pending');
    resetCapture();
    raw = flowRaw();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'done']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('尚未完成');
    expect(err()).not.toContain('合法目标：done');
    expect(flowRaw()).toBe(raw);

    // 反向对照：done 不在合法集时仍走通用文案（逐字零回归）
    resetCapture();
    seedReq({ status: 'scheduled' });
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'done']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('合法目标：');                                     // 非法流转场景保持通用文案
    expect(err()).not.toContain('尚未完成');
  });

  // ═══════════════════════════════════════════════════════════════════
  // preflight 写命令闸（v1.5.6-stage-114）：strict + 无账本 → 拒绝且零写盘
  // ═══════════════════════════════════════════════════════════════════
  describe('preflight 写命令闸（v1.5.6-stage-114）', () => {
    /** preflight 文案的稳定子串（zh / en 模板共有） */
    const PREFLIGHT_HINT = 'flow next';

    /** strict + 删除账本（REQ-015 验收基线） */
    function armStrict(): void {
      vi.stubEnv('OPENFEEL_PREFLIGHT', 'strict');
      rmSync(join(tmpDir, '.openfeel', 'dev', '.preflight.json'), { force: true });
    }
    function expectRejected(): void {
      expect(process.exitCode).toBe(1);
      expect(err()).toContain(PREFLIGHT_HINT);
    }

    beforeEach(() => {
      process.exitCode = 0;
      // v1.5.18：产品默认 feel_mode=disabled 会把 strict 降级为 warn；
      // 本组断言「strict 仍拒绝」，故显式钉死项目级 enabled。
      writeFileSync(join(tmpDir, '.openfeel', 'config.yaml'), 'defaults:\n  feel_mode: enabled\n', 'utf-8');
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      process.exitCode = 0;
    });

    it('req add：strict + 无账本 → 拒绝且零写盘（收敛回归）', async () => {
      armStrict();
      const before = flowRaw();
      await safeParse(['req', 'add', '新需求']);
      expectRejected();
      expect(flowRaw()).toBe(before);
      expect(existsSync(join(tmpDir, '.openfeel', 'requirements', 'REQ-001.md'))).toBe(false);
    });

    it('req claim：strict + 无账本 → 拒绝且零写盘（收敛回归）', async () => {
      await safeParse(['req', 'add', '需求A']);
      resetCapture();
      armStrict();
      const before = flowRaw();
      await safeParse(['req', 'claim', 'REQ-001', '--owner', 'alice']);
      expectRejected();
      expect(flowRaw()).toBe(before);
    });

    it('req release：strict + 无账本 → 拒绝且 owner 不变', async () => {
      seedReq({ status: 'scheduled', owner: 'alice' });
      resetCapture();
      armStrict();
      const before = flowRaw();
      await safeParse(['req', 'release', 'REQ-001']);
      expectRejected();
      expect(flowRaw()).toBe(before);
    });

    it('req set：strict + 无账本 → 拒绝且字段不变', async () => {
      seedReq({ status: 'draft' });
      resetCapture();
      armStrict();
      const before = flowRaw();
      await safeParse(['req', 'set', 'REQ-001', '--title', '新标题']);
      expectRejected();
      expect(flowRaw()).toBe(before);
    });

    it('req link：strict + 无账本 → 拒绝且未关联', async () => {
      seedReq({ status: 'scheduled' });
      // 写入一个已注册阶段（link 的引擎前置）
      const d = readFlow();
      d.stages = { 'v1.0.0-stage-01': { name: 's', phase: 'exec_running', status: 'planned', deps: [], ops: {} } };
      writeFileSync(join(tmpDir, '.openfeel', 'flow.json'), JSON.stringify(d, null, 2) + '\n', 'utf-8');
      resetCapture();
      armStrict();
      const before = flowRaw();
      await safeParse(['req', 'link', '--stage', 'v1.0.0-stage-01', '--requirement', 'REQ-001']);
      expectRejected();
      expect(flowRaw()).toBe(before);
    });

    it('req advance：strict + 无账本 → 拒绝且状态不变', async () => {
      seedReq({ status: 'draft' });
      resetCapture();
      armStrict();
      const before = flowRaw();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'scheduled']);
      expectRejected();
      expect(flowRaw()).toBe(before);
    });

    it('B 组：req split --json 在 strict 拒绝下为三键单文档（无 hint —— REV-008）', async () => {
      seedReq({ status: 'scheduled' });
      resetCapture();
      armStrict();
      setJsonMode(true);
      try {
        const before = flowRaw();
        await safeParse(['req', 'split', 'REQ-001', '--into', '子需求A', '--json']);
        expect(process.exitCode).toBe(1);
        const doc = JSON.parse(out()) as Record<string, unknown>;
        expect(Object.keys(doc)).toEqual(['schemaVersion', 'error', 'errorKind']);
        expect(doc.error).toBe('preflight-required');
        expect(doc.errorKind).toBe('refusal');
        expect(err()).toBe('');
        expect(flowRaw()).toBe(before);
      } finally {
        resetJsonModeForTest();
      }
    });

    it('序位断言：req claim 非法 ID + strict → 先报 invalidId 而非 preflight', async () => {
      armStrict();
      await safeParse(['req', 'claim', 'REQ-XXX']);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain('REQ-XXX');
      expect(err()).not.toContain(PREFLIGHT_HINT);
    });

    it('req review / req verify：strict + 无账本 → 拒绝且零写盘', async () => {
      seedReq({ status: 'in_progress' });
      armStrict();
      let before = flowRaw();
      resetCapture();
      await safeParse(['req', 'review', 'REQ-001', '--result', 'pass', '--by', 'r', '--note', 'n']);
      expectRejected();
      expect(flowRaw()).toBe(before);

      before = flowRaw();
      resetCapture();
      await safeParse(['req', 'verify', 'REQ-001', '--result', 'pass', '--kind', 'test', '--by', 't', '--note', 'n']);
      expectRejected();
      expect(flowRaw()).toBe(before);
    });
  });

  // ═══ v1.5.8 / REQ-027：req review / req verify 命令面（三路径）═══
  describe('req review / req verify（REQ-027）', () => {
    it('review 成功：写 review 字段 + 审计 requirement_review + 人类输出', async () => {
      seedReq({ status: 'in_progress', review: undefined });
      resetCapture();
      await safeParse(['req', 'review', 'REQ-001', '--result', 'pass', '--by', 'reviewer', '--note', 'LGTM', '--independent']);
      expect(process.exitCode).toBe(0);
      const r = readFlow().requirements[0];
      expect(r.review).toMatchObject({ result: 'pass', by: 'reviewer', note: 'LGTM', independent: true });
      expect(readFlow().log.some((e: any) => e.action === 'requirement_review')).toBe(true);
      expect(out()).toContain('审查');
      expect(out()).not.toContain('self-review');
    });

    it('review --self：independent=false 且输出标注 self-review', async () => {
      seedReq({ status: 'in_progress', review: undefined });
      resetCapture();
      await safeParse(['req', 'review', 'REQ-001', '--result', 'pass', '--by', 'feel', '--note', '自审', '--self']);
      expect(process.exitCode).toBe(0);
      expect(readFlow().requirements[0].review.independent).toBe(false);
      expect(out()).toContain('self-review');
    });

    // v1.5.23 / REQ-042（六期反馈 #12）：--by 可省；v1.5.24 / REQ-049 缺省改为项目用户
    it('review 省略 --by → 缺省写项目用户（.info.json user）', async () => {
      writeFileSync(join(tmpDir, '.openfeel', '.info.json'), JSON.stringify({ user: 'tester' }, null, 2) + '\n', 'utf-8');
      seedReq({ status: 'in_progress', review: undefined });
      resetCapture();
      await safeParse(['req', 'review', 'REQ-001', '--result', 'pass', '--note', '免填署名']);
      expect(process.exitCode).toBe(0);
      expect(readFlow().requirements[0].review.by).toBe('tester');
    });

    // v1.5.24 / REQ-051：complete 自动补状态链
  describe('req complete（v1.5.24 / REQ-051）', () => {
    it('draft 直接收口 → 自动 scheduled → in_progress → review_pending → done（一条命令）', async () => {
      seedReq({ status: 'draft', review: undefined, verification: undefined });
      // v1.6.0 / stage-132 T7：自动补链同样过需求级计划门（不因「一条命令」而绕过）
      writeReqPlan(tmpDir);
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-001', '--result', 'pass', '--note', '一次收口']);
      expect(process.exitCode).toBe(0);
      const r = readFlow().requirements[0];
      expect(r.status).toBe('done');
      expect(r.review.result).toBe('pass');
      expect(r.verification.result).toBe('pass');
      const statusChanges = readFlow().log
        .filter((e: { action: string }) => e.action === 'requirement_status')
        .map((e: { detail: { to: string } }) => e.detail.to);
      // v1.6.1 / REQ-063 A63.1：收口链经过审查相位（review_pending）
      expect(statusChanges).toEqual(['scheduled', 'in_progress', 'review_pending', 'done']);
    });

    it('review_pending 直接收口 → done（审查窗口已挂起的需求可一次收口）', async () => {
      seedReq({ status: 'review_pending', review: undefined, verification: undefined });
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-001', '--result', 'pass', '--note', '窗口内收口']);
      expect(process.exitCode).toBe(0);
      const r = readFlow().requirements[0];
      expect(r.status).toBe('done');
      const statusChanges = readFlow().log
        .filter((e: { action: string }) => e.action === 'requirement_status')
        .map((e: { detail: { to: string } }) => e.detail.to);
      expect(statusChanges).toEqual(['done']);
    });

    it('blocked 状态拒绝且零写盘', async () => {
      seedReq({ status: 'blocked', review: undefined, verification: undefined });
      const before = JSON.stringify(readFlow());
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-001', '--result', 'pass', '--note', 'x']);
      expect(process.exitCode).toBe(1);
      expect(JSON.stringify(readFlow())).toBe(before);
      expect(err()).toContain('blocked');
    });

    // ═══ v1.8.0 / REQ-076 B2：--command 可重放证据 + 已 done 幂等重放 ═══

    /** 真跑走真实 spawnSync（本文件 mock 只替换 exec*，见顶部） */
    const nodeCmd = (code: string): string => `"${process.execPath}" -e "${code}"`;
    const CMD_OK = nodeCmd('process.exit(0)');
    const CMD_FAIL = nodeCmd('process.exit(1)');

    it('--command exit 0 → 收口 done 且 verification 记录 command/exitCode/digest', async () => {
      seedReq({ status: 'in_progress', review: undefined, verification: undefined });
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-001', '--command', CMD_OK, '--kind', 'test', '--note', '命令收口']);
      expect(process.exitCode).toBe(0);
      const r = readFlow().requirements[0];
      expect(r.status).toBe('done');
      expect(r.verification).toMatchObject({
        result: 'pass', kind: 'test', command: CMD_OK, exitCode: 0,
      });
      expect(r.verification.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(out()).toContain('已收口');
    });

    it('--command 非 0 退出 → exit 1 且零写盘（拒绝记录 pass）', async () => {
      seedReq({ status: 'in_progress', review: undefined, verification: undefined });
      const raw = flowRaw();
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-001', '--command', CMD_FAIL, '--kind', 'test', '--note', 'x']);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain('拒绝记录 pass');
      expect(flowRaw()).toBe(raw);                       // 逐字节零写盘
    });

    it('--result 与 --command 二选一：同给 / 都不给 → INVALID_ARGUMENT', async () => {
      seedReq({ status: 'in_progress', review: undefined, verification: undefined });
      let raw = flowRaw();
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-001', '--result', 'pass', '--command', CMD_OK, '--note', 'x']);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain('互斥');
      expect(flowRaw()).toBe(raw);

      raw = flowRaw();
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-001', '--note', 'x']);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain('互斥');
      expect(flowRaw()).toBe(raw);
    });

    it('已 done 同载荷重放 → changed:false + exit 0 + 逐字节零写盘；改 evidence → REQ_ALREADY_DONE + 零写盘', async () => {
      const note = '同载荷重放';
      const by = 'tester';
      seedReq({
        status: 'done',
        review: { result: 'pass', by, at: '2026-01-01T00:00:00.000Z', note, independent: true },
        verification: { result: 'pass', kind: 'test', by, at: '2026-01-01T00:00:00.000Z', note },
      });
      const replay = [
        'req', 'complete', 'REQ-001', '--result', 'pass', '--note', note,
        '--kind', 'test', '--by', by, '--independent', '--json',
      ];
      const raw = flowRaw();
      const hashBefore = createHash('sha256').update(raw).digest('hex');
      resetCapture();
      await safeParse(replay);
      expect(process.exitCode).toBe(0);
      const okDoc = JSON.parse(out()) as Record<string, unknown>;
      // 条件键 changed 为末位第 6 键
      expect(Object.keys(okDoc)).toEqual(['schemaVersion', 'id', 'from', 'to', 'status', 'changed']);
      expect(okDoc).toMatchObject({ id: 'REQ-001', from: 'done', to: 'done', status: 'done', changed: false });
      // 幂等分支不 save：flow.json 字节与 hash 均不变
      expect(flowRaw()).toBe(raw);
      expect(createHash('sha256').update(flowRaw()).digest('hex')).toBe(hashBefore);

      // 改 evidence（任一字段不同）→ REQ_ALREADY_DONE + exit 1 + 字节不变
      resetCapture();
      await safeParse([...replay.slice(0, -1), '--evidence', 'changed-evidence', '--json']);
      expect(process.exitCode).toBe(1);
      const failDoc = JSON.parse(out()) as Record<string, any>;
      expect(failDoc.error.code).toBe('REQ_ALREADY_DONE');
      expect(failDoc.error.detail.fields).toContain('verification.evidence');
      expect(flowRaw()).toBe(raw);
      expect(createHash('sha256').update(flowRaw()).digest('hex')).toBe(hashBefore);
    });

    // ═══ v1.8.0 / REQ-077 B4：收口不得覆盖已存在的独立复核证据 ═══

    it('B4 关键回归：review(independent) + verify(test) 后无 flag 收口 → review / verification 逐字段原样保留', async () => {
      seedReq({
        status: 'in_progress',
        review: { result: 'pass', by: 'reviewer-b4', at: '2026-01-01T00:00:00.000Z', note: '独立复核通过', independent: true },
        verification: { result: 'pass', kind: 'test', by: 'reviewer-b4', at: '2026-01-01T00:00:00.000Z', note: '实测通过', evidence: 'npx vitest run test/commands/req.test.ts' },
      });
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-001', '--result', 'pass', '--note', '收口（不带 flag）']);
      expect(process.exitCode).toBe(0);
      const r = readFlow().requirements[0];
      expect(r.status).toBe('done');
      // 修前：by 被替换成收口人、independent 降为 false、kind 由 test 变 manual、evidence 丢失
      expect(r.review).toMatchObject({
        result: 'pass', by: 'reviewer-b4', note: '独立复核通过', independent: true,
      });
      expect(r.verification).toMatchObject({
        result: 'pass', kind: 'test', by: 'reviewer-b4', note: '实测通过',
        evidence: 'npx vitest run test/commands/req.test.ts',
      });
      // 保留 = 一个字都没写：无 review / verification 审计，输出也不得谎称 self-review
      expect(readFlow().log.filter((e: any) => e.action === 'requirement_review' || e.action === 'requirement_verification')).toHaveLength(0);
      expect(out()).not.toContain('self-review');
      expect(out()).toContain('已保留既有独立复核记录');
    });

    it('B4 显式 --self：允许降级为自审并打一行 warn（warn 走 stderr，不吃 JSON 文档）', async () => {
      seedReq({
        status: 'in_progress',
        review: { result: 'pass', by: 'reviewer-b4', at: '2026-01-01T00:00:00.000Z', note: '独立复核通过', independent: true },
        verification: { result: 'pass', kind: 'test', by: 'reviewer-b4', at: '2026-01-01T00:00:00.000Z', note: '实测通过', evidence: 'npx vitest run' },
      });
      const warnMock = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        resetCapture();
        await safeParse(['req', 'complete', 'REQ-001', '--result', 'pass', '--note', '降级自审', '--self']);
        expect(process.exitCode).toBe(0);
        const r = readFlow().requirements[0];
        expect(r.review).toMatchObject({ result: 'pass', note: '降级自审', independent: false });
        expect(r.verification).toMatchObject({ result: 'pass', kind: 'manual', note: '降级自审' });
        const warned = warnMock.mock.calls.map((c) => String(c[0])).join('\n');
        expect(warned).toContain('降级为自审');
        expect(out()).toContain('self-review');
      } finally {
        warnMock.mockRestore();
      }
    });

    it('B4 无既有独立复核（从没过审）→ 维持旧行为：无 flag 收口仍写自审记录', async () => {
      seedReq({ status: 'in_progress', review: undefined, verification: undefined });
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-001', '--result', 'pass', '--note', '自审收口']);
      expect(process.exitCode).toBe(0);
      const r = readFlow().requirements[0];
      expect(r.review).toMatchObject({ result: 'pass', note: '自审收口', independent: false });
      expect(r.verification).toMatchObject({ result: 'pass', kind: 'manual', note: '自审收口' });
      expect(out()).toContain('self-review');
    });

    it('B4 幂等重放：保留态不误判为差异（changed:false）；改 review note 后重放 → REQ_ALREADY_DONE + 零写盘', async () => {
      // ① 保留态重放：独立证据被保留，同一条无 flag 收口再跑一次 = 真 no-op
      seedReq({
        status: 'in_progress',
        review: { result: 'pass', by: 'reviewer-b4', at: '2026-01-01T00:00:00.000Z', note: '独立复核通过', independent: true },
        verification: { result: 'pass', kind: 'test', by: 'reviewer-b4', at: '2026-01-01T00:00:00.000Z', note: '实测通过' },
      });
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-001', '--result', 'pass', '--note', '收口（不带 flag）', '--json']);
      expect(process.exitCode).toBe(0);
      const rawDone = flowRaw();
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-001', '--result', 'pass', '--note', '收口（不带 flag）', '--json']);
      expect(process.exitCode).toBe(0);
      expect(JSON.parse(out())).toMatchObject({ from: 'done', to: 'done', status: 'done', changed: false });
      expect(flowRaw()).toBe(rawDone);

      // ② 普通（自审）路径：改 review note → 载荷不同 → REQ_ALREADY_DONE
      const flowPath = join(tmpDir, '.openfeel', 'flow.json');
      const seeded = JSON.parse(readFileSync(flowPath, 'utf-8')) as any;
      seeded.requirements = [req_('REQ-002', {
        status: 'in_progress', review: undefined, verification: undefined,
      })];
      writeFileSync(flowPath, JSON.stringify(seeded, null, 2) + '\n', 'utf-8');
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-002', '--result', 'pass', '--note', '重放基线']);
      expect(process.exitCode).toBe(0);
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-002', '--result', 'pass', '--note', '重放基线', '--json']);
      expect(process.exitCode).toBe(0);
      expect(JSON.parse(out())).toMatchObject({ changed: false });

      const tampered = JSON.parse(readFileSync(flowPath, 'utf-8')) as any;
      tampered.requirements[0].review.note = '被外部改过的 note';
      writeFileSync(flowPath, JSON.stringify(tampered, null, 2) + '\n', 'utf-8');
      const raw = flowRaw();
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-002', '--result', 'pass', '--note', '重放基线', '--json']);
      expect(process.exitCode).toBe(1);
      const doc = JSON.parse(out()) as any;
      expect(doc.error.code).toBe('REQ_ALREADY_DONE');
      expect(doc.error.detail.fields).toContain('review.note');
      expect(flowRaw()).toBe(raw);
    });

    it('B4 显式 --evidence 仍照写 verification（新验证材料不丢），仅 review 保留', async () => {
      seedReq({
        status: 'in_progress',
        review: { result: 'pass', by: 'reviewer-b4', at: '2026-01-01T00:00:00.000Z', note: '独立复核通过', independent: true },
        verification: { result: 'pass', kind: 'test', by: 'reviewer-b4', at: '2026-01-01T00:00:00.000Z', note: '实测通过', evidence: 'old-evidence' },
      });
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-001', '--result', 'pass', '--note', '补证据', '--evidence', 'new-evidence']);
      expect(process.exitCode).toBe(0);
      const r = readFlow().requirements[0];
      expect(r.review).toMatchObject({ by: 'reviewer-b4', independent: true, note: '独立复核通过' });
      expect(r.verification).toMatchObject({ kind: 'manual', note: '补证据', evidence: 'new-evidence' });
    });

    it('v1.8.0 / REQ-076 T2：complete --json 成功路径仍执行开发账本同步（DEV_SYNC 回归）', async () => {
      seedReq({ status: 'in_progress', review: undefined, verification: undefined });
      const syncMeta = join(tmpDir, '.openfeel', 'dev', '.sync.json');
      expect(existsSync(syncMeta)).toBe(false);          // 夹具无账本 → 同步是 due
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-001', '--result', 'pass', '--note', 'json 收口', '--json']);
      expect(process.exitCode).toBe(0);
      const doc = JSON.parse(out()) as Record<string, unknown>;
      expect(doc.changed).toBeUndefined();               // 首次收口不是重放
      expect(existsSync(syncMeta)).toBe(true);           // syncDevAfterWrite 已在本分支执行
    });
  });

  // v1.5.25 / REQ-053：add --start 一条命令到 in_progress
  // v1.6.0 / REV-013：add --start 走真实状态流转 ⇒ 空壳正文被正文门拦（先补正文再开工）
  describe('req add --claim --stage --start（REQ-053 / REV-013）', () => {
    it('空壳 --start → exit 1 正文门 + flow.json 零写盘（原子，不留半成品需求/正文）', async () => {
      const flowPath = join(tmpDir, '.openfeel', 'flow.json');
      const seeded = JSON.parse(readFileSync(flowPath, 'utf-8')) as Record<string, unknown>;
      seeded.stages = {
        'v1.0.0-stage-01': { name: 'S', phase: 'exec_running', status: 'coding', deps: [], ops: {} },
      };
      writeFileSync(flowPath, JSON.stringify(seeded, null, 2) + '\n', 'utf-8');
      writeFileSync(
        join(tmpDir, '.openfeel', '.info.json'),
        JSON.stringify({ user: 'tester' }, null, 2) + '\n',
        'utf-8',
      );
      const raw = readFileSync(flowPath, 'utf-8');
      resetCapture();
      await safeParse([
        'req', 'add', '一条命令开单', '--claim', '--stage', 'v1.0.0-stage-01', '--start',
      ]);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain('未写实');                       // 正文门文案（点名补写命令）
      expect(readFileSync(flowPath, 'utf-8')).toBe(raw);       // 零写盘：需求 / 认领 / 关联都不落盘
      expect(readFlow().requirements ?? []).toHaveLength(0);
      // 本轮新建的正文骨架已清理（不把孤儿正文留给下一次同 ID 复用）
      expect(existsSync(join(tmpDir, '.openfeel', 'requirements', 'REQ-001.md'))).toBe(false);
    });
  });

  it('review 值域 / 互斥 / 缺参 / 终态：exit 1 + 零写盘；缺 requiredOption → CommanderError', async () => {
      seedReq({ status: 'in_progress', review: undefined });
      let raw = flowRaw();

      resetCapture();
      await safeParse(['req', 'review', 'REQ-001', '--result', 'ok', '--by', 'r', '--note', 'n']);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain('审查记录取值非法');
      expect(flowRaw()).toBe(raw);

      resetCapture();
      await safeParse(['req', 'review', 'REQ-001', '--result', 'pass', '--by', 'r', '--note', 'n', '--independent', '--self']);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain('不能同时使用');
      expect(flowRaw()).toBe(raw);

      seedReq({ status: 'done' });
      resetCapture();
      raw = flowRaw();
      await safeParse(['req', 'review', 'REQ-001', '--result', 'pass', '--by', 'r', '--note', 'n']);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain('终态');
      expect(flowRaw()).toBe(raw);

      // 缺 --note → commander 拒绝（错误路径不经 failCode）
      await expect(program.parseAsync(['req', 'review', 'REQ-001', '--result', 'pass', '--by', 'r'], { from: 'user' }))
        .rejects.toBeInstanceOf(CommanderError);
    });

    it('verify 成功：写 verification 字段（含 evidence）+ 审计 requirement_verification', async () => {
      seedReq({ status: 'in_progress', verification: undefined });
      resetCapture();
      await safeParse([
        'req', 'verify', 'REQ-001', '--result', 'pass', '--kind', 'test',
        '--by', 'tester', '--note', 'vitest 全绿', '--evidence', 'npx vitest run',
      ]);
      expect(process.exitCode).toBe(0);
      const r = readFlow().requirements[0];
      expect(r.verification).toMatchObject({ result: 'pass', kind: 'test', by: 'tester', note: 'vitest 全绿', evidence: 'npx vitest run' });
      expect(readFlow().log.some((e: any) => e.action === 'requirement_verification')).toBe(true);
      expect(out()).toContain('验证');
    });

    it('verify 值域 / 缺参：非法 kind → exit 1 零写盘；缺 --kind → CommanderError', async () => {
      seedReq({ status: 'in_progress', verification: undefined });
      const raw = flowRaw();
      resetCapture();
      await safeParse(['req', 'verify', 'REQ-001', '--result', 'pass', '--kind', 'e2e', '--by', 't', '--note', 'n']);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain('验证记录取值非法');
      expect(flowRaw()).toBe(raw);

      await expect(program.parseAsync(['req', 'verify', 'REQ-001', '--result', 'pass', '--by', 't', '--note', 'n'], { from: 'user' }))
        .rejects.toBeInstanceOf(CommanderError);
    });

    it('verify --command：exit 0 → 记录三字段；exit 1 → exit 1 零写盘；与 --result 互斥', async () => {
      const nodeCmd = (code: string): string => `"${process.execPath}" -e "${code}"`;
      const cmdOk = nodeCmd('process.exit(0)');
      const cmdFail = nodeCmd('process.exit(1)');
      seedReq({ status: 'in_progress', review: undefined, verification: undefined });
      resetCapture();
      await safeParse(['req', 'verify', 'REQ-001', '--command', cmdOk, '--kind', 'test', '--note', '命令验证']);
      expect(process.exitCode).toBe(0);
      const v = readFlow().requirements[0].verification;
      expect(v).toMatchObject({ result: 'pass', kind: 'test', command: cmdOk, exitCode: 0 });
      expect(v.digest).toMatch(/^sha256:[0-9a-f]{64}$/);

      // 非 0 退出 → 拒绝记录 pass，零写盘
      seedReq({ status: 'in_progress', review: undefined, verification: undefined });
      const raw = flowRaw();
      resetCapture();
      await safeParse(['req', 'verify', 'REQ-001', '--command', cmdFail, '--kind', 'test', '--note', 'n']);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain('拒绝记录 pass');
      expect(flowRaw()).toBe(raw);

      // --result 与 --command 同给 → INVALID_ARGUMENT
      resetCapture();
      await safeParse(['req', 'verify', 'REQ-001', '--result', 'pass', '--command', cmdOk, '--kind', 'test', '--note', 'n']);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain('互斥');
      expect(flowRaw()).toBe(raw);
    });

    it('done 门文案分流：未审 → 专用文案；未验 → 专用文案；齐全 → 成功', async () => {
      // 未审（v1.6.1 / REQ-063 A63.1：done 门前置状态 = review_pending）
      seedReq({ status: 'review_pending', review: undefined });
      let raw = flowRaw();
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'done']);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain('缺少通过的审查记录');
      expect(flowRaw()).toBe(raw);

      // 未验
      seedReq({
        status: 'review_pending',
        review: { result: 'pass', by: 'r', at: '2026-01-01T00:00:00.000Z', note: 'ok', independent: true },
        verification: undefined,
      });
      resetCapture();
      raw = flowRaw();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'done']);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain('缺少通过的验证记录');
      expect(flowRaw()).toBe(raw);

      // 齐全 → 成功
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'done']);
      expect(process.exitCode).toBe(1);   // 仍缺验证（上面未记录）——保持拒绝
      resetCapture();
      await safeParse(['req', 'verify', 'REQ-001', '--result', 'pass', '--kind', 'manual', '--by', 't', '--note', '手测']);
      expect(process.exitCode).toBe(0);
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'done']);
      expect(process.exitCode).toBe(0);
      expect(readFlow().requirements[0].status).toBe('done');
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // v1.6.1 / REQ-063 A63.1—A63.3：审查相位 + req 三命令 --json + 两码
  // ═══════════════════════════════════════════════════════════════════
  describe('v1.6.1 / REQ-063 审查相位与 req JSON 错误码', () => {
    it('A63.1 状态机：in_progress → review_pending → done 正向链 + 回退 in_progress', async () => {
      seedReq({ status: 'in_progress' });
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'review_pending']);
      expect(process.exitCode).toBe(0);
      expect(readFlow().requirements[0].status).toBe('review_pending');

      // 回退（审不过 / 补改代码）——回到 in_progress 仍受需求级计划门约束（零关联阶段）
      writeReqPlan(tmpDir);
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'in_progress']);
      expect(process.exitCode).toBe(0);
      expect(readFlow().requirements[0].status).toBe('in_progress');

      // 正向到 done（review / verification 齐全；零关联阶段无阶段前置）
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'review_pending']);
      expect(process.exitCode).toBe(0);
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'done']);
      expect(process.exitCode).toBe(0);
      expect(readFlow().requirements[0].status).toBe('done');
      const statusChanges = readFlow().log
        .filter((e: { action: string }) => e.action === 'requirement_status')
        .map((e: { detail: { from: string; to: string } }) => `${e.detail.from}→${e.detail.to}`);
      expect(statusChanges).toEqual([
        'in_progress→review_pending', 'review_pending→in_progress',
        'in_progress→review_pending', 'review_pending→done',
      ]);
    });

    it('A63.1 旧直连移除：in_progress --to done → exit 1 且文案含 review_pending', async () => {
      seedReq({ status: 'in_progress' });
      const raw = flowRaw();
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'done']);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain('review_pending');
      expect(flowRaw()).toBe(raw);            // 零写盘
    });

    it('A63.1 --force 跳链留痕：exit 0 + log 末条 gate_override.gate_overrides=[req_review]', async () => {
      seedReq({ status: 'in_progress' });
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'done', '--force']);
      expect(process.exitCode).toBe(0);
      const d = readFlow();
      expect(d.requirements[0].status).toBe('done');
      const last = d.log[d.log.length - 1];
      expect(last.action).toBe('requirement_status');
      expect(last.detail.gate_override.gate_overrides).toEqual(['req_review']);
      expect(last.detail.gate_override.from).toBe('in_progress');
      expect(last.detail.gate_override.to).toBe('done');
      for (const k of ['by', 'reason', 'at'] as const) {
        expect(typeof last.detail.gate_override[k]).toBe('string');
      }
      // A62.2 统一审计形状（v1.6.1 修复）：需求侧除嵌套外，同时写与 flow 侧一致的**平铺键**
      expect(last.detail.gate_overrides).toEqual(['req_review']);
      expect(last.detail.from).toBe('in_progress');
      expect(last.detail.to).toBe('done');
      for (const k of ['by', 'reason', 'at'] as const) {
        expect(typeof last.detail[k]).toBe('string');
      }
      expect(last.detail.by).toBe(last.detail.gate_override.by);
      expect(last.detail.at).toBe(last.detail.gate_override.at);
    });

    it('A63.1 --force 跳链 + 其它门叠加：跳链状态跨重试保持（正文门 + 计划偏差同轮放行）', async () => {
      // ① 跳链 + 正文门：空壳正文被 --force 留痕放行后，重试仍须续带 allowReviewSkip
      mkdirSync(join(tmpDir, '.openfeel', 'requirements'), { recursive: true });
      writeFileSync(join(tmpDir, '.openfeel', 'requirements', 'REQ-001.md'), [
        '# REQ-001：空壳', '', '## 摘要', '', '（待补充）', '', '## 目标与验收', '', '（待补充）', '',
      ].join('\n'), 'utf-8');
      seedReq({ status: 'in_progress', body_path: '.openfeel/requirements/REQ-001.md' });
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'done', '--force', '--json']);
      expect(process.exitCode).toBe(0);
      const json = JSON.parse(out());
      expect(json.status).toBe('done');
      expect(json.gates).toEqual(['req_review', 'req_body']);
      expect(readFlow().requirements[0].body_waiver).toBeDefined();
      expect(readFlow().log[readFlow().log.length - 1].detail.gate_override.gate_overrides)
        .toEqual(['req_review']);

      // ② 跳链 + 计划偏差：偏差 --force 放行时同样续带跳链
      const planAbs = join(tmpDir, '.openfeel', 'plan', 'reqs', 'REQ-001.plan.md');
      mkdirSync(dirname(planAbs), { recursive: true });
      const plan = ['## 目标', '目标写实内容足够长以满足写实判据（不少于四十个非空白字符）。', '## 任务拆解',
        '- 拆解项；', '## 验收判据', '- A1：可验收。'].join('\n');
      writeFileSync(planAbs, plan, 'utf-8');
      const sha = createHash('sha256').update(plan, 'utf-8').digest('hex').slice(0, 12);
      seedReq({ status: 'in_progress', plan: { path: '.openfeel/plan/reqs/REQ-001.plan.md', sha256: sha, recorded_at: '2026-11-24T00:00:00.000Z' } });
      writeFileSync(planAbs, plan + '\n\n## 执行补充\n- 改了计划。\n', 'utf-8');
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'done', '--force', '--json']);
      expect(process.exitCode).toBe(0);
      const json2 = JSON.parse(out());
      expect(json2.status).toBe('done');
      expect(json2.gates).toEqual(['req_review', 'req_plan']);
      expect(readFlow().requirements[0].plan.deviations).toBe(1);
    });

    it('A63.2 三态 + 两码：缺审 → REQ_REVIEW_REQUIRED / 缺验 → REQ_VERIFY_REQUIRED / 齐全 → exit 0', async () => {
      // ① 缺 review（有 verify）
      seedReq({ status: 'review_pending', review: undefined });
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'done', '--json']);
      expect(process.exitCode).toBe(1);
      let doc = JSON.parse(out());
      expect(doc.schemaVersion).toBe(1);
      expect(doc.error.code).toBe('REQ_REVIEW_REQUIRED');
      expect(doc.error.kind).toBe('refusal');
      expect(doc.errorKind).toBe('refusal');
      expect(err()).toBe('');                 // stdout 恰一个 JSON、stderr 零输出

      // ② 只有 review pass、缺 verify
      seedReq({ status: 'review_pending', verification: undefined });
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'done', '--json']);
      expect(process.exitCode).toBe(1);
      doc = JSON.parse(out());
      expect(doc.error.code).toBe('REQ_VERIFY_REQUIRED');

      // ③ 两者均 pass → exit 0 + 成功文档
      seedReq({ status: 'review_pending' });
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'done', '--json']);
      expect(process.exitCode).toBe(0);
      expect(JSON.parse(out())).toEqual({
        schemaVersion: 1, id: 'REQ-001', from: 'review_pending', to: 'done', status: 'done',
      });
    });

    it('A63.3 claim --json：成功文档（from=to=当前状态）+ 失败文档（error.code）', async () => {
      seedReq({ status: 'scheduled' });
      resetCapture();
      await safeParse(['req', 'claim', 'REQ-001', '--owner', 'Alice', '--json']);
      expect(process.exitCode).toBe(0);
      expect(JSON.parse(out())).toEqual({
        schemaVersion: 1, id: 'REQ-001', from: 'scheduled', to: 'scheduled', status: 'scheduled',
      });

      // 失败：他人已占用 → INVALID_ARGUMENT（能力域码，非门禁码）
      seedReq({ status: 'scheduled', owner: 'Bob' });
      resetCapture();
      await safeParse(['req', 'claim', 'REQ-001', '--owner', 'Alice', '--json']);
      expect(process.exitCode).toBe(1);
      const doc = JSON.parse(out());
      expect(doc.error.code).toBe('INVALID_ARGUMENT');
      expect(doc.errorKind).toBe('refusal');
      expect(err()).toBe('');
    });

    it('A63.3 advance --json：成功（无 gates）+ --force 跳链（gates=[req_review]）', async () => {
      seedReq({ status: 'in_progress' });
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'review_pending', '--json']);
      expect(process.exitCode).toBe(0);
      expect(JSON.parse(out())).toEqual({
        schemaVersion: 1, id: 'REQ-001', from: 'in_progress', to: 'review_pending', status: 'review_pending',
      });

      seedReq({ status: 'in_progress' });
      resetCapture();
      await safeParse(['req', 'advance', 'REQ-001', '--to', 'done', '--force', '--json']);
      expect(process.exitCode).toBe(0);
      const doc = JSON.parse(out());
      expect(doc.status).toBe('done');
      expect(doc.gates).toEqual(['req_review']);
    });

    it('A63.3 complete --json：计划门失败码 + 成功文档（to=done）', async () => {
      // 自动补链 scheduled → in_progress 撞需求级计划门（零关联阶段 + 无写实计划）→ REQ_PLAN_GATE
      seedReq({ status: 'scheduled', review: undefined, verification: undefined });
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-001', '--result', 'pass', '--note', '收口', '--json']);
      expect(process.exitCode).toBe(1);
      expect(JSON.parse(out()).error.code).toBe('REQ_PLAN_GATE');

      // 写实计划后成功
      writeReqPlan(tmpDir);
      resetCapture();
      await safeParse(['req', 'complete', 'REQ-001', '--result', 'pass', '--note', '收口', '--json']);
      expect(process.exitCode).toBe(0);
      const doc = JSON.parse(out());
      expect(Object.keys(doc)).toEqual(['schemaVersion', 'id', 'from', 'to', 'status']);
      expect(doc.from).toBe('scheduled');
      expect(doc.to).toBe('done');
      expect(doc.status).toBe('done');
    });

    it('A64.1 req plan 已存在 → legacy 形态补 code + errorKind（error 恒 string、零写盘）', async () => {
      seedReq({ status: 'draft' });
      const planAbs = join(tmpDir, '.openfeel', 'plan', 'reqs', 'REQ-001.plan.md');
      mkdirSync(dirname(planAbs), { recursive: true });
      const existing = FILLED_REQ_PLAN;
      writeFileSync(planAbs, existing, 'utf-8');

      resetCapture();
      await safeParse(['req', 'plan', 'REQ-001', '--json']);

      expect(process.exitCode).toBe(1);
      const doc = JSON.parse(out());
      // 兼容：error 仍是字符串（旧消费方逐字不变）
      expect(typeof doc.error).toBe('string');
      expect(doc.error).toBe('plan_exists');
      // 新增：机器可读 code + 拒绝分类（errorKind 是 failJson 的末尾键）
      expect(doc.code).toBe('plan_exists');
      expect(doc.errorKind).toBe('refusal');
      expect(Object.keys(doc).pop()).toBe('errorKind');
      expect(doc.path).toBe('.openfeel/plan/reqs/REQ-001.plan.md');
      expect(typeof doc.hint).toBe('string');
      // 零写盘：字节不变
      expect(readFileSync(planAbs, 'utf-8')).toBe(existing);
    });
  });
});

// ═══════════════════════════════════════
// v1.5.8 / REQ-030：发布门 / 顺延 / 需求随版本归档（命令层）
// ═══════════════════════════════════════

describe('REQ-030 发布门 / 顺延 / 已归档读取', () => {
  let tmpDir: string;
  let program: Command;
  let logMock: ReturnType<typeof vi.fn>;
  let errorMock: ReturnType<typeof vi.fn>;
  let cwdMock: ReturnType<typeof vi.fn>;
  let exitMock: ReturnType<typeof vi.fn>;
  let prevExitCode: number | string | undefined;

  beforeEach(async () => {
    mockHome.dir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-r30-home-'));
    tmpDir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-r30-test-'));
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
    rmSync(mockHome.dir, { recursive: true, force: true });
    logMock.mockRestore();
    errorMock.mockRestore();
    cwdMock.mockRestore();
    exitMock.mockRestore();
    process.exitCode = prevExitCode;
  });

  async function safeParse(args: string[]): Promise<void> {
    try {
      await program.parseAsync(args, { from: 'user' });
    } catch (err) {
      if (!(err instanceof CommanderError)) {
        throw err;
      }
    }
  }

  const out = (): string => logMock.mock.calls.map((c) => c[0] as string).join('\n');
  const err = (): string => errorMock.mock.calls.map((c) => c[0] as string).join('\n');
  const flowPath = (): string => join(tmpDir, '.openfeel', 'flow.json');
  const flowRaw = (): string => readFileSync(flowPath(), 'utf-8');
  const readFlow = (): any => JSON.parse(flowRaw());

  function writeFlow(mutate: (d: any) => void): void {
    const d = readFlow();
    mutate(d);
    writeFileSync(flowPath(), `${JSON.stringify(d, null, 2)}\n`, 'utf-8');
  }

  function reqRow(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id,
      title: `需求 ${id}`,
      status: 'draft',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      ...overrides,
    };
  }

  function resetCapture(): void {
    logMock.mockClear();
    errorMock.mockClear();
    process.exitCode = 0;
  }

  /** 写一份归档文件（含终态需求；用于 include-archived / show 回退） */
  function writeArchive(version: string, requirements: Array<Record<string, unknown>>): void {
    const dir = join(tmpDir, '.openfeel', 'flow-archive');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${version}.json`), `${JSON.stringify({
      schemaVersion: 1,
      version,
      archived_at: '2026-01-02T00:00:00.000Z',
      stages: {},
      reviews: [],
      log: [],
      requirements,
      counts: { stages: 0, reviews: 0, log: 0, requirements: requirements.length },
    }, null, 2)}\n`, 'utf-8');
  }

  it('req release-check：人类三桶 + 未完成提示 + exit 0（软门不阻断）', async () => {
    writeFlow((d) => {
      d.requirements = [
        reqRow('REQ-001', { status: 'done', target_version: 'v1.5.8' }),
        reqRow('REQ-002', { status: 'in_progress', target_version: 'v1.5.8' }),
        reqRow('REQ-003', { status: 'cancelled', target_version: 'v1.5.8' }),
        reqRow('REQ-004', { status: 'draft', target_version: 'v1.6.0' }),
      ];
    });
    resetCapture();
    await safeParse(['req', 'release-check', 'v1.5.8']);

    expect(process.exitCode).toBe(0);
    expect(errorMock).not.toHaveBeenCalled();
    expect(out()).toContain('发布检查 v1.5.8');
    expect(out()).toContain('已完成（1）');
    expect(out()).toContain('未完成（1）');
    expect(out()).toContain('其它（1）');
    expect(out()).toContain('REQ-002');
    expect(out()).toContain('done=1 unfinished=1 other=1 total=3');
    expect(out()).toContain('--allow-unfinished');
  });

  it('req release-check --json：四键 + 分桶/计数；零写盘', async () => {
    writeFlow((d) => {
      d.requirements = [
        reqRow('REQ-001', { status: 'done', target_version: 'v1.5.8' }),
        reqRow('REQ-002', { status: 'blocked', target_version: 'v1.5.8' }),
        reqRow('REQ-003', { status: 'rejected', target_version: '1.5.8' }),
      ];
    });
    const before = flowRaw();
    resetCapture();
    await safeParse(['req', 'release-check', 'v1.5.8', '--json']);

    expect(process.exitCode).toBe(0);
    const raw = logMock.mock.calls[0][0] as string;
    const payload = JSON.parse(raw);
    expect(Object.keys(payload)).toEqual(['schemaVersion', 'version', 'done', 'unfinished', 'counts']);
    expect(payload.schemaVersion).toBe(1);
    expect(payload.version).toBe('v1.5.8');
    expect(payload.done).toEqual(['REQ-001']);
    expect(payload.unfinished).toEqual(['REQ-002']);
    expect(payload.counts).toEqual({ done: 1, unfinished: 1, other: 1, total: 3 });
    expect(flowRaw()).toBe(before);            // 只读零写盘
  });

  it('req rollover --all：改 target_version + carried_from + requirement_rollover 审计', async () => {
    writeFlow((d) => {
      d.requirements = [
        reqRow('REQ-001', { status: 'in_progress', target_version: 'v1.5.8' }),
        reqRow('REQ-002', { status: 'draft', target_version: 'v1.5.8' }),
        reqRow('REQ-003', { status: 'done', target_version: 'v1.5.8' }),
        reqRow('REQ-004', { status: 'scheduled', target_version: 'v1.6.0' }),
      ];
    });
    resetCapture();
    await safeParse(['req', 'rollover', '--from', 'v1.5.8', '--to', 'v1.6.0', '--all']);

    expect(process.exitCode).toBe(0);
    expect(out()).toContain('已顺延 2 条需求');
    const d = readFlow();
    const byId = (id: string): any => d.requirements.find((r: any) => r.id === id);
    expect(byId('REQ-001').target_version).toBe('v1.6.0');
    expect(byId('REQ-001').carried_from).toEqual(['v1.5.8']);
    expect(byId('REQ-002').target_version).toBe('v1.6.0');
    expect(byId('REQ-003').target_version).toBe('v1.5.8');   // 终态不动
    expect(byId('REQ-003').carried_from).toBeUndefined();
    expect(byId('REQ-004').target_version).toBe('v1.6.0');   // 异版本不动
    const last = d.log[d.log.length - 1];
    expect(last.action).toBe('requirement_rollover');
    expect(last.detail).toMatchObject({ from: 'v1.5.8', to: 'v1.6.0', ids: ['REQ-001', 'REQ-002'], count: 2 });
  });

  it('req rollover --id：只动目标；互斥 / 终态 / 版本不匹配均拒绝且零写盘', async () => {
    writeFlow((d) => {
      d.requirements = [
        reqRow('REQ-001', { status: 'in_progress', target_version: 'v1.5.8' }),
        reqRow('REQ-002', { status: 'done', target_version: 'v1.5.8' }),
        reqRow('REQ-003', { status: 'scheduled', target_version: 'v1.6.0' }),
      ];
    });

    // 互斥守卫
    resetCapture();
    await safeParse(['req', 'rollover', '--from', 'v1.5.8', '--to', 'v1.6.0', '--id', 'REQ-001', '--all']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('--id 与 --all 必须且只能提供一个');

    const before = flowRaw();
    resetCapture();
    await safeParse(['req', 'rollover', '--from', 'v1.5.8', '--to', 'v1.6.0', '--id', 'REQ-002']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('终态');
    expect(flowRaw()).toBe(before);

    resetCapture();
    await safeParse(['req', 'rollover', '--from', 'v1.5.8', '--to', 'v1.6.0', '--id', 'REQ-003']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('无法顺延');
    expect(flowRaw()).toBe(before);

    // 成功路径
    resetCapture();
    await safeParse(['req', 'rollover', '--from', 'v1.5.8', '--to', 'v1.6.0', '--id', 'REQ-001']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements.find((r: any) => r.id === 'REQ-001').target_version).toBe('v1.6.0');
  });

  it('req list --include-archived：合并归档终态需求（archived 标记末位）；过滤与去重', async () => {
    writeFlow((d) => {
      d.requirements = [
        reqRow('REQ-001', { status: 'in_progress', target_version: 'v1.5.8' }),
        reqRow('REQ-002', { status: 'done', target_version: 'v1.5.8' }),
      ];
    });
    // 归档文件：REQ-002（与活跃重复 → 去重）+ REQ-900
    writeArchive('v1.0.0', [
      reqRow('REQ-002', { status: 'done', target_version: 'v1.5.8' }),
      reqRow('REQ-900', { status: 'done', target_version: 'v1.0.0' }),
    ]);

    resetCapture();
    await safeParse(['req', 'list', '--include-archived', '--json']);
    const payload = JSON.parse(logMock.mock.calls[0][0] as string);
    const ids = payload.requirements.map((r: any) => r.id);
    expect(ids).toEqual(['REQ-001', 'REQ-002', 'REQ-900']);
    const active = payload.requirements.find((r: any) => r.id === 'REQ-002');
    expect(active.archived).toBeUndefined();                    // 活跃需求不出现 archived 键
    const archived = payload.requirements.find((r: any) => r.id === 'REQ-900');
    expect(archived.archived).toBe(true);
    expect(Object.keys(archived).slice(-1)).toEqual(['archived']);

    // --status 过滤同样作用于归档需求
    resetCapture();
    await safeParse(['req', 'list', '--include-archived', '--status', 'done', '--json']);
    const doneOnly = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(doneOnly.requirements.map((r: any) => r.id)).toEqual(['REQ-002', 'REQ-900']);

    // 人类输出标注（已归档）
    resetCapture();
    await safeParse(['req', 'list', '--include-archived']);
    expect(out()).toContain('REQ-900');
    expect(out()).toContain('（已归档）');
  });

  it('req show 已归档回退：归档文件只读读取 + archived:true；未命中仍 not_found', async () => {
    writeFlow((d) => { d.requirements = []; });
    writeArchive('v1.0.0', [reqRow('REQ-900', { status: 'done', target_version: 'v1.0.0' })]);
    const before = flowRaw();

    resetCapture();
    await safeParse(['req', 'show', 'REQ-900', '--json']);
    expect(process.exitCode).toBe(0);
    const payload = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(Object.keys(payload)).toEqual(['schemaVersion', 'requirement', 'stages', 'parent', 'children', 'archived']);
    expect(payload.archived).toBe(true);
    expect(payload.requirement.id).toBe('REQ-900');
    expect(flowRaw()).toBe(before);                             // 只读零写盘

    resetCapture();
    await safeParse(['req', 'show', 'REQ-900']);
    expect(out()).toContain('已归档：随版本 v1.0.0');

    resetCapture();
    await safeParse(['req', 'show', 'REQ-999', '--json']);
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(logMock.mock.calls[0][0] as string).error).toBe('not_found');
  });

  it('req next 第三排序键为数值：REQ-999 在 REQ-1000 之前', async () => {
    writeFlow((d) => {
      d.requirements = [
        reqRow('REQ-1000', { status: 'scheduled', target_version: 'v1.5.8' }),
        reqRow('REQ-999', { status: 'scheduled', target_version: 'v1.5.8' }),
      ];
    });
    resetCapture();
    await safeParse(['req', 'next', '--limit', '2', '--json']);
    const payload = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(payload.candidates.map((r: any) => r.id)).toEqual(['REQ-999', 'REQ-1000']);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// v1.6.0-stage-132 / T4 正文门（claim + 流转）+ T7 需求级计划门（general / 零阶段）
// ═══════════════════════════════════════════════════════════════════════════

describe('v1.6.0-stage-132 T4 正文门 / T7 需求级计划门（CLI）', () => {
  let tmpDir: string;
  let program: Command;
  let logMock: ReturnType<typeof vi.fn>;
  let errorMock: ReturnType<typeof vi.fn>;
  let cwdMock: ReturnType<typeof vi.fn>;
  let exitMock: ReturnType<typeof vi.fn>;
  let prevExitCode: number | string | undefined;

  beforeEach(async () => {
    mockHome.dir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-req132-home-'));
    tmpDir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-req132-test-'));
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
    rmSync(mockHome.dir, { recursive: true, force: true });
    logMock.mockRestore();
    errorMock.mockRestore();
    cwdMock.mockRestore();
    exitMock.mockRestore();
    process.exitCode = prevExitCode;

    const realRaw = existsSync(REAL_FLOW_PATH) ? readFileSync(REAL_FLOW_PATH, 'utf-8') : null;
    expect(realRaw).toBe(REAL_FLOW_RAW);
    expect(snapshotReqDir(REAL_REQ_DIR)).toEqual(REAL_REQ_SNAPSHOT);
  });

  async function safeParse(args: string[]): Promise<void> {
    try {
      await program.parseAsync(args, { from: 'user' });
    } catch (err) {
      if (!(err instanceof CommanderError)) { throw err; }
    }
  }

  function out(): string { return logMock.mock.calls.map((c) => c[0] as string).join('\n'); }
  function err(): string { return errorMock.mock.calls.map((c) => c[0] as string).join('\n'); }
  function resetCapture(): void { logMock.mockClear(); errorMock.mockClear(); process.exitCode = 0; }
  function readFlow(): any { return JSON.parse(readFileSync(join(tmpDir, '.openfeel', 'flow.json'), 'utf-8')); }
  function flowRaw(): string { return readFileSync(join(tmpDir, '.openfeel', 'flow.json'), 'utf-8'); }
  function writeFlow(mutate: (d: any) => void): void {
    const d = readFlow();
    mutate(d);
    writeFileSync(join(tmpDir, '.openfeel', 'flow.json'), JSON.stringify(d, null, 2) + '\n', 'utf-8');
  }
  function req_(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id,
      title: `需求 ${id}`,
      status: 'draft',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      review: { result: 'pass', by: 'reviewer', at: '2026-01-01T00:00:00.000Z', note: 'ok', independent: true },
      verification: { result: 'pass', kind: 'test', by: 'tester', at: '2026-01-01T00:00:00.000Z', note: 'ok' },
      ...overrides,
    };
  }
  /** 空壳正文（`.openfeel/requirements/REQ-NNN.md`，两节都是占位行）+ 需求的 body_path 登记 */
  function seedEmptyBody(id = 'REQ-001'): string {
    const rel = `.openfeel/requirements/${id}.md`;
    const abs = join(tmpDir, ...rel.split('/'));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, [
      `# ${id} 需求`,
      '',
      '## 摘要',
      '',
      '- [ ] 待补充',
      '',
      '## 目标与验收',
      '',
      '- [ ] 待补充',
      '',
    ].join('\n'), 'utf-8');
    return rel;
  }

  it('A2 空壳正文 advance --to in_progress → exit 1 正文门 + 零写盘；--force 放行且 body_waiver 落盘', async () => {
    const bodyRel = seedEmptyBody('REQ-001');
    writeFlow((d) => { d.requirements = [req_('REQ-001', { status: 'scheduled', body_path: bodyRel })]; });
    const raw = flowRaw();

    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'in_progress']);
    expect(process.exitCode).toBe(1);
    // 文案分流：点名未写实小节 + 给出可复制的补写命令（不是泛化「非法流转」）
    expect(err()).toContain('未写实');
    expect(err()).toContain('摘要');
    expect(err()).toContain('openfeel req body REQ-001');
    expect(err()).not.toContain('合法目标');
    expect(flowRaw()).toBe(raw);                                   // 零写盘（revision / 审计零变更）

    // --force → 留痕放行：body_waiver + 审计 requirement_body_forced（gate=advance）
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'in_progress', '--force']);
    expect(process.exitCode).toBe(0);
    let d = readFlow();
    expect(d.requirements[0].status).toBe('in_progress');
    expect(d.requirements[0].body_waiver).toMatchObject({ reason: 'advance-force' });
    expect(typeof d.requirements[0].body_waiver.at).toBe('string');
    expect(d.log.some((e: any) => e.action === 'requirement_body_forced'
      && e.detail?.gate === 'advance' && e.detail?.id === 'REQ-001')).toBe(true);
    expect(out()).toContain('force 留痕放行');

    // 放行后再次同向流转不再拦（waiver 生效）：补正文后会比 waiver 更严格，故此处验证 waiver 语义
    writeFlow((dv) => { dv.requirements[0].status = 'scheduled'; });
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'in_progress']);
    expect(process.exitCode).toBe(0);
    d = readFlow();
    expect(d.requirements[0].status).toBe('in_progress');

    // A2b：写实正文放行（无 waiver 也过门）
    writeFlow((dv) => {
      dv.requirements[0].status = 'scheduled';
      delete dv.requirements[0].body_waiver;
    });
    resetCapture();
    await fillReqBody(program, 'REQ-001');
    expect(process.exitCode).toBe(0);
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'in_progress']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].status).toBe('in_progress');
    expect(readFlow().requirements[0].body_waiver).toBeUndefined();
  });

  it('A2c claim 不校验正文（REV-013）：空壳认领成功且不写 waiver；随后流转仍被正文门拦', async () => {
    const bodyRel = seedEmptyBody('REQ-001');
    writeFlow((d) => { d.requirements = [req_('REQ-001', { status: 'scheduled', body_path: bodyRel })]; });
    const raw = flowRaw();

    resetCapture();
    await safeParse(['req', 'claim', 'REQ-001', '--owner', 'Alice']);
    expect(process.exitCode).toBe(0);
    const d = readFlow();
    expect(d.requirements[0].owner).toBe('Alice');
    expect(typeof d.requirements[0].claimed_at).toBe('string');
    // 认领不再触发正文门 ⇒ 不写 body_waiver、不落 force 审计
    expect(d.requirements[0].body_waiver).toBeUndefined();
    expect(d.log.some((e: any) => e.action === 'requirement_body_forced')).toBe(false);

    // 门只在状态流转上：认领后 → in_progress 仍被正文门拦（零写盘）
    const afterClaim = flowRaw();
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'in_progress']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('未写实');
    expect(flowRaw()).toBe(afterClaim);
    // raw 基线（认领前）也确认只被认领改动一次，没有其它写盘
    expect(afterClaim).not.toBe(raw);
  });

  it('REV-013 add --claim 原子成功（显式传 projectPath）；add --start 空壳 → exit 1 零写盘；补正文后 advance → exit 0', async () => {
    // ① add --claim：认领不校验正文 ⇒ 一次命令原子成功
    resetCapture();
    await safeParse(['req', 'add', '一次开单认领', '--claim']);
    expect(process.exitCode).toBe(0);
    let d = readFlow();
    expect(d.requirements).toHaveLength(1);
    expect(d.requirements[0].status).toBe('draft');
    expect(d.requirements[0].owner).toBeTruthy();
    expect(typeof d.requirements[0].claimed_at).toBe('string');

    // ② add --start 空壳（新需求）：正文骨架先落盘 → scheduled 步被正文门拒绝
    const rawBefore = flowRaw();
    resetCapture();
    await safeParse(['req', 'add', '空壳直接开工', '--start']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('未写实');
    expect(flowRaw()).toBe(rawBefore);                       // 零写盘（保存点之前失败）
    const orphan = join(tmpDir, '.openfeel', 'requirements', 'REQ-002.md');
    expect(existsSync(orphan)).toBe(false);                  // 本轮新建正文已清理

    // ③ add（不带 start）→ 成功；补正文 + 计划后 advance --to in_progress → 成功
    resetCapture();
    await safeParse(['req', 'add', '正常开单']);
    expect(process.exitCode).toBe(0);
    d = readFlow();
    const created = d.requirements[d.requirements.length - 1] as { id: string; status: string };
    expect(created.status).toBe('draft');
    await fillReqBody(program, created.id);
    writeReqPlan(tmpDir, created.id);
    resetCapture();
    await safeParse(['req', 'advance', created.id, '--to', 'scheduled']);
    expect(process.exitCode).toBe(0);
    resetCapture();
    await safeParse(['req', 'advance', created.id, '--to', 'in_progress']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements.find((r: any) => r.id === created.id).status).toBe('in_progress');
  });

  // v1.6.0-stage-132 / REQ-061：add --summary 让「建需求即写实」一步完成
  it('REQ-061 add --summary（+--goal/--acceptance）正文写实 → advance --to in_progress 通过；缺 --summary 被正文门拒', async () => {
    // ① 正例：摘要 + 目标与验收 一次写实 ⇒ 正文门放行（零关联需求另补写实计划过 A8 计划门）
    resetCapture();
    await safeParse([
      'req', 'add', '建单即写实',
      '--summary', '建单时把摘要一次写实：说明现状、交付物边界与判定口径，避免先建需求再逐条 req body 补写而被正文门反复拦下。',
      '--goal', '让 add 一次命令即可写实摘要与验收判据，直接通过正文门进入执行相位。',
      '--acceptance', '- A1：add --summary --goal --acceptance 后 advance --to in_progress exit 0。\n- A2：缺 --summary 时摘要仍占位，in_progress 被正文门拒。',
    ]);
    expect(process.exitCode).toBe(0);
    const bodyMd = readFileSync(join(tmpDir, '.openfeel', 'requirements', 'REQ-001.md'), 'utf-8');
    expect(extractSection(bodyMd, '摘要')).toContain('建单时把摘要一次写实');
    expect(extractSection(bodyMd, '目标与验收')).toContain('### 验收');
    expect(isRequirementBodyFilled(bodyMd)).toBe(true);

    writeReqPlan(tmpDir, 'REQ-001');
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'scheduled']);
    expect(process.exitCode).toBe(0);
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'in_progress']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].status).toBe('in_progress');

    // ② 负例：只给 --goal/--acceptance（无 --summary）→ 摘要保持占位 ⇒ in_progress 被正文门拒 + 零写盘
    resetCapture();
    await safeParse([
      'req', 'add', '缺摘要开单',
      '--goal', '目标写实但不给摘要，正文不完整。',
      '--acceptance', '- A1：缺摘要时正文门拒绝进入 in_progress。',
    ]);
    expect(process.exitCode).toBe(0);
    expect(isRequirementBodyFilled(
      readFileSync(join(tmpDir, '.openfeel', 'requirements', 'REQ-002.md'), 'utf-8'),
    )).toBe(false);
    // 直接置 scheduled（夹具），把待判点收敛到 in_progress 的正文门
    writeFlow((d) => { d.requirements[1].status = 'scheduled'; });
    const raw = flowRaw();
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-002', '--to', 'in_progress']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('未写实');
    expect(err()).toContain('摘要');
    expect(flowRaw()).toBe(raw);
  });

  it('REQ-061 add --claim --stage --start --summary：一次命令开单+认领+关联+开工（正文写实）原子成功', async () => {
    writeFlow((d) => {
      d.stages = { 'v1.0.0-stage-01': { name: 'S', phase: 'exec_running', status: 'coding', deps: [], ops: {} } };
    });
    resetCapture();
    await safeParse([
      'req', 'add', '一次命令写实开工', '--claim', '--stage', 'v1.0.0-stage-01', '--start',
      '--summary', '一次命令建单即写实：摘要、目标与验收判据同步落盘，随后直接开工进入 in_progress。',
      '--goal', '验证 --summary 与 --start 组合的原子性（任一门失败则整体不落盘）。',
      '--acceptance', '- A1：add --claim --stage --start --summary exit 0 且状态 in_progress。',
    ]);
    expect(process.exitCode).toBe(0);
    const d = readFlow();
    const r = d.requirements[0];
    expect(r.status).toBe('in_progress');
    expect(r.owner).toBeTruthy();
    expect(d.stages['v1.0.0-stage-01'].requirements.map((x: any) => x.id)).toContain('REQ-001');
    expect(isRequirementBodyFilled(
      readFileSync(join(tmpDir, '.openfeel', 'requirements', 'REQ-001.md'), 'utf-8'),
    )).toBe(true);
  });

  it('A8 general 需求缺写实计划 → in_progress 拒绝；补计划放行；--force → plan_waiver + 审计', async () => {
    writeFlow((d) => {
      d.requirements = [req_('REQ-001', { status: 'scheduled', workflow_mode: 'general' })];
    });
    const raw = flowRaw();

    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'in_progress']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('.openfeel/plan/reqs/REQ-001.plan.md');   // 具体补写指引
    expect(err()).toContain('## 目标');
    expect(err()).not.toContain('合法目标');
    expect(flowRaw()).toBe(raw);                                     // 零写盘

    // 补写实计划 → 放行（A8-③）
    writeReqPlan(tmpDir, 'REQ-001');
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'in_progress']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].status).toBe('in_progress');

    // --force 路径：删计划文件后 plan_missing → plan_waiver + 审计
    rmSync(join(tmpDir, '.openfeel', 'plan', 'reqs', 'REQ-001.plan.md'), { force: true });
    writeFlow((d) => { d.requirements[0].status = 'scheduled'; });
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'in_progress', '--force']);
    expect(process.exitCode).toBe(0);
    const d = readFlow();
    expect(d.requirements[0].status).toBe('in_progress');
    expect(d.requirements[0].plan_waiver).toMatchObject({ reason: 'advance-force' });
    expect(d.log.some((e: any) => e.action === 'requirement_plan_forced' && e.detail?.id === 'REQ-001')).toBe(true);
  });

  it('A8 零关联阶段 fast 需求同样拒绝（不因「没有阶段」跳过）；有关联阶段的需求交阶段门', async () => {
    // 零关联 + 无 workflow_mode（fast/full 缺省）+ 无计划 → 本门生效
    writeFlow((d) => { d.requirements = [req_('REQ-001', { status: 'scheduled' })]; });
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'in_progress']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('.openfeel/plan/reqs/REQ-001.plan.md');

    // 有关联阶段（full/fast）→ 本门返回 null，放行（T5 阶段 exec 门负责阶段侧）
    writeFlow((d) => {
      d.stages = {
        'v1.0.0-stage-01': {
          name: 'S', phase: 'exec_running', status: 'coding', deps: [], ops: [],
          requirements: [{ id: 'REQ-001' }],
        },
      };
    });
    resetCapture();
    await safeParse(['req', 'advance', 'REQ-001', '--to', 'in_progress']);
    expect(process.exitCode).toBe(0);
    expect(readFlow().requirements[0].status).toBe('in_progress');
  });

  it('A8 general 需求 complete（零阶段）同样过计划门：缺计划 → exit 1 且零写盘', async () => {
    writeFlow((d) => {
      d.requirements = [req_('REQ-001', { status: 'scheduled', workflow_mode: 'general', review: undefined, verification: undefined })];
    });
    const raw = flowRaw();
    resetCapture();
    await safeParse(['req', 'complete', 'REQ-001', '--result', 'pass', '--note', '一次收口']);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain('.openfeel/plan/reqs/REQ-001.plan.md');
    expect(flowRaw()).toBe(raw);                                     // 审验记录也不落盘
    expect(readFlow().requirements[0].review).toBeUndefined();

    // --force → 跑通收口（plan_waiver + 审计）
    resetCapture();
    await safeParse(['req', 'complete', 'REQ-001', '--result', 'pass', '--note', '一次收口', '--force']);
    expect(process.exitCode).toBe(0);
    const d = readFlow();
    expect(d.requirements[0].status).toBe('done');
    expect(d.requirements[0].plan_waiver).toMatchObject({ reason: 'complete-force' });
    expect(d.log.some((e: any) => e.action === 'requirement_plan_forced')).toBe(true);
  });

  // ═══ REQ-083：req plan --text / --file（内容写入通道） ═══

  it('REQ-083 req plan --text / --file：成功、互斥、缺失、写实校验与 --json', async () => {
    await safeParse(['req', 'add', '计划内容写入']);
    expect(process.exitCode).toBe(0);
    resetCapture();
    const planPath = join(tmpDir, '.openfeel', 'plan', 'reqs', 'REQ-001.plan.md');

    // --text 成功：JSON 六键固定序 + 逐字落盘 + 写实判据为真
    await safeParse(['req', 'plan', 'REQ-001', '--text', FILLED_REQ_PLAN, '--json']);
    expect(process.exitCode).toBe(0);
    const doc = JSON.parse(out()) as Record<string, unknown>;
    expect(Object.keys(doc)).toEqual(['schemaVersion', 'id', 'path', 'created', 'overwritten', 'lines']);
    expect(doc.created).toBe(true);
    expect(doc.overwritten).toBe(false);
    expect(readFileSync(planPath, 'utf-8')).toBe(FILLED_REQ_PLAN);
    expect(isRequirementPlanFilled(readFileSync(planPath, 'utf-8'))).toBe(true);

    // --file 成功（相对项目根；--force 覆盖）：replaced:true 七键
    const fileContent = makeRequirementPlan('REQ-001', '文件写入');
    writeFileSync(join(tmpDir, 'req-plan-input.md'), fileContent, 'utf-8');
    resetCapture();
    await safeParse(['req', 'plan', 'REQ-001', '--file', 'req-plan-input.md', '--force', '--json']);
    expect(process.exitCode).toBe(0);
    const fileDoc = JSON.parse(out()) as Record<string, unknown>;
    expect(Object.keys(fileDoc)).toEqual([
      'schemaVersion', 'id', 'path', 'created', 'overwritten', 'lines', 'replaced',
    ]);
    expect(fileDoc.replaced).toBe(true);
    expect(readFileSync(planPath, 'utf-8')).toBe(fileContent);

    // --text 与 --file 互斥：exit 1 + 零写盘
    resetCapture();
    await safeParse([
      'req', 'plan', 'REQ-001', '--text', FILLED_REQ_PLAN, '--file', 'req-plan-input.md', '--force', '--json',
    ]);
    expect(process.exitCode).toBe(1);
    expect((JSON.parse(out()) as Record<string, unknown>).error).toBe('invalid_field');
    expect(readFileSync(planPath, 'utf-8')).toBe(fileContent);

    // --file 缺失：exit 1 + invalid_field + 零写盘
    resetCapture();
    await safeParse(['req', 'plan', 'REQ-001', '--file', 'missing-plan.md', '--force', '--json']);
    expect(process.exitCode).toBe(1);
    expect((JSON.parse(out()) as Record<string, unknown>).error).toBe('invalid_field');
    expect(readFileSync(planPath, 'utf-8')).toBe(fileContent);

    // 写实校验不过：--force 也拒绝 + plan_not_filled + 字节不变
    resetCapture();
    await safeParse(['req', 'plan', 'REQ-001', '--text', '## 目标\n\n（待补充）\n', '--force', '--json']);
    expect(process.exitCode).toBe(1);
    expect((JSON.parse(out()) as Record<string, unknown>).error).toBe('plan_not_filled');
    expect(readFileSync(planPath, 'utf-8')).toBe(fileContent);

    // 已存在且未 --force：plan_exists + 字节不变
    resetCapture();
    await safeParse(['req', 'plan', 'REQ-001', '--text', FILLED_REQ_PLAN, '--json']);
    expect(process.exitCode).toBe(1);
    expect((JSON.parse(out()) as Record<string, unknown>).error).toBe('plan_exists');
    expect(readFileSync(planPath, 'utf-8')).toBe(fileContent);
  });
});
