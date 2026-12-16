/**
 * archive 命令测试（v1.1.2-stage-52 op-010，L2）
 * 覆盖：参数解析 / 错误码 / i18n 输出。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Command, CommanderError } from 'commander';
import { registerArchiveCommand } from '../../src/commands/archive.js';
import { registerFlowCommand } from '../../src/commands/flow.js';
import { archiveStage } from '../../src/core/archive/merge.js';
import { FlowManager, FlowConcurrentModificationError, type FlowData } from '../../src/core/flow-manager.js';
import { t } from '../../src/core/i18n.js';
import { setJsonMode, resetJsonModeForTest } from '../../src/commands/shared/json-output.js';
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeArchiveFile } from '../../src/core/flow-archive/archive-ops.js';
import type { ArchiveFile } from '../../src/core/flow-archive/archive-file.js';

const mockHome = vi.hoisted(() => ({ dir: '' }));
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: () => mockHome.dir };
});

describe('archive 命令（op-010 L2）', () => {
  let tmpDir: string;
  let program: Command;
  let logMock: ReturnType<typeof vi.fn>;
  let errorMock: ReturnType<typeof vi.fn>;
  let cwdMock: ReturnType<typeof vi.fn>;
  let exitMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-archive-'));
    mockHome.dir = tmpDir;
    logMock = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorMock = vi.spyOn(console, 'error').mockImplementation(() => {});
    cwdMock = vi.spyOn(process, 'cwd').mockReturnValue(tmpDir);
    exitMock = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    process.exitCode = 0;
    program = new Command();
    program.exitOverride();
    registerArchiveCommand(program);
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    mockHome.dir = '';
    logMock.mockRestore();
    errorMock.mockRestore();
    cwdMock.mockRestore();
    exitMock.mockRestore();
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

  it('缺 <stage> → commander 报错（非 0）', async () => {
    await expect(program.parseAsync(['archive'], { from: 'user' })).rejects.toBeInstanceOf(CommanderError);
  });

  it('阶段不存在 / flow.json 未初始化 → exit 1 + 归档失败文案', async () => {
    errorMock.mockClear();
    exitMock.mockClear();
    await safeParse(['archive', 'stage-01']);
    expect(exitMock).toHaveBeenCalledWith(1);
    expect(errorMock.mock.calls.map((c) => c[0] as string).join('\n')).toContain('归档失败');
  });

  it('i18n：archive 文案 en 无 CJK', () => {
    expect(/[\u4e00-\u9fff]/.test(t('archive.errorArchiveFailedTmpl', 'en', { stage: 's' }))).toBe(false);
    expect(/[\u4e00-\u9fff]/.test(t('help.archive.argstage', 'en'))).toBe(false);
    expect(/[\u4e00-\u9fff]/.test(t('help.archive.json', 'en'))).toBe(false);
  });

  // ── stage-52/op-014：REV-009 archive 短名归一化 ──

  /** 构造阶段对象（含 ops） */
  function mkStageObj(name: string, opIds: string[]): Record<string, unknown> {
    const ops: Record<string, unknown> = {};
    for (const id of opIds) {
      ops[id] = {
        id, title: 't', state: 'pending', assignee: 'x', attempts: 0, max_attempts: 3,
        checkpoints: { plan: 'pending', scheme: 'pending', exec: { attempts: 0, self: 'pending' }, review: 'pending', test: 'pending' },
      };
    }
    return { name, phase: 'exec_running', status: 'done', deps: [], ops };
  }

  /** 构造审查条目（op 字段为 reviewOp） */
  function mkReview(id: string, reviewOp: string, status: 'closed' | 'resolved' | 'open'): Record<string, unknown> {
    return { id, op: reviewOp, status, priority: 'high', title: 'k', filed_by: 'r', filed_at: '2026-01-01T00:00:00Z' };
  }

  /** 写入 flow.json（注入数据；`requirements` 为 v1.5.8 需求汇总测试用，缺省空数组） */
  function setupFlow(
    stages: Record<string, unknown>,
    reviews: unknown[] = [],
    requirements: unknown[] = [],
  ): void {
    FlowManager.initFlow(tmpDir);
    const mgr = new FlowManager(tmpDir);
    mgr.setData({
      meta: { version: '1.0', project: 'Test', updated: new Date().toISOString() },
      pipeline: { phase: 'plan_pending', current: { stage: '', op: '' }, retry: 0 },
      stages,
      reviews,
      requirements,
      log: [],
    } as unknown as FlowData);
    mgr.save();
  }

  it('op-014/T1: archive 短名 → exit 0（此前「归档失败」exit 1）', async () => {
    setupFlow({ 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001']) });
    errorMock.mockClear();
    exitMock.mockClear();
    logMock.mockClear();

    await safeParse(['archive', 'stage-01']);

    expect(exitMock).not.toHaveBeenCalled();
    const out = logMock.mock.calls.map((c) => c[0] as string).join('\n');
    expect(out).toContain('阶段已归档');
    expect(errorMock.mock.calls.map((c) => c[0] as string).join('\n')).not.toContain('归档失败');
  });

  it('op-014/T1: archiveStage 短名与全名返回同构结果', () => {
    setupFlow(
      { 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001', 'op-002']) },
      [mkReview('REV-001', 'v1.0.0-stage-01.op-001', 'closed'), mkReview('REV-002', 'v1.0.0-stage-02.op-001', 'closed')],
    );

    const short = archiveStage(tmpDir, 'stage-01');
    const full = archiveStage(tmpDir, 'v1.0.0-stage-01');
    expect(short).not.toBeNull();
    expect(full).not.toBeNull();
    expect(short!.opsCount).toBe(2);
    expect(short!.reviewsCount).toBe(1);
    expect(full!.opsCount).toBe(short!.opsCount);
    expect(full!.reviewsCount).toBe(short!.reviewsCount);
    expect(full!.knowledgeExtracts).toEqual(short!.knowledgeExtracts);
  });

  it('op-014/T2: 双键并存 → archiveStage 归档全名键、短名键逐字节不变', () => {
    setupFlow({
      'stage-01': mkStageObj('stage-01', []),
      'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001', 'op-002']),
    });
    const before = new FlowManager(tmpDir).getData()!;
    const shortBefore = JSON.stringify(before.stages['stage-01']);

    const r = archiveStage(tmpDir, 'stage-01');
    expect(r).not.toBeNull();
    expect(r!.opsCount).toBe(2);

    const after = new FlowManager(tmpDir).getData()!;
    expect(JSON.stringify(after.stages['stage-01'])).toBe(shortBefore);
  });

  it('op-014/T2: 仅短名键 → 回退命中，审查条目双键归属计入', () => {
    setupFlow(
      { 'stage-01': mkStageObj('stage-01', ['op-001']) },
      [mkReview('REV-001', 'stage-01.op-001', 'resolved')],
    );
    const r = archiveStage(tmpDir, 'stage-01');
    expect(r).not.toBeNull();
    expect(r!.opsCount).toBe(1);
    expect(r!.reviewsCount).toBe(1);
  });

  it('op-014/T1: 不存在阶段短名/全名均返回 null（契约保持）', () => {
    setupFlow({ 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001']) });
    expect(archiveStage(tmpDir, 'stage-99')).toBeNull();
    expect(archiveStage(tmpDir, 'v1.0.0-stage-99')).toBeNull();
  });

  // ── stage-97 op-003：archive <stage> --json（D-97-03-05） ──

  it('op-003: --json 成功 → 6 键 + 追加 generated / archivePath 绝对 / 计数 / knowledgeExtracts 数组', async () => {
    setupFlow(
      { 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001', 'op-002']) },
      [mkReview('REV-001', 'v1.0.0-stage-01.op-001', 'closed')],
    );
    logMock.mockClear();
    errorMock.mockClear();

    await safeParse(['archive', 'stage-01', '--json']);

    expect(process.exitCode).toBe(0);
    expect(errorMock).not.toHaveBeenCalled();
    expect(logMock).toHaveBeenCalledTimes(1);
    const raw = logMock.mock.calls[0][0] as string;
    expect(raw).not.toMatch(/\u001b\[/);   // 无 ANSI
    const payload = JSON.parse(raw);
    expect(Object.keys(payload)).toEqual([
      'schemaVersion', 'stage', 'archivePath', 'opsCount', 'reviewsCount', 'knowledgeExtracts', 'generated',
    ]);
    expect(payload.schemaVersion).toBe(1);
    expect(payload.stage).toBe('stage-01');             // 用户输入原值
    expect(payload.archivePath).toBe(join(tmpDir, '.openfeel', 'log', 'archive-stage-01.md'));
    expect(payload.opsCount).toBe(2);
    expect(payload.reviewsCount).toBe(1);
    expect(Array.isArray(payload.knowledgeExtracts)).toBe(true);
    expect(payload.knowledgeExtracts).toContain('[REV-001] k');   // 已关闭审查 → 知识提取
    expect(payload.knowledgeExtracts.every((x: unknown) => typeof x === 'string')).toBe(true);
    // v1.5.8 生成物：无 --skill → skills 空；短名 stage-01 → 版本 v1.0.0
    expect(Object.keys(payload.generated)).toEqual(['releaseNotes', 'skills', 'requirements']);
    expect(payload.generated.releaseNotes).toBe(join('docs', 'releases', 'v1.0.0.md'));
    expect(payload.generated.skills).toEqual([]);
    expect(payload.generated.requirements).toEqual([]);

    // 空态：无审查条目 → knowledgeExtracts 为空数组（非 null / 非缺省）
    // v1.2.4 A1：同名归档文件已存在，须显式 --force 才允许覆盖
    setupFlow({ 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001']) });
    logMock.mockClear();
    await safeParse(['archive', 'stage-01', '--json', '--force']);
    const empty = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(empty.knowledgeExtracts).toEqual([]);
  });

  it('op-003: --json 失败（阶段不存在）→ ARCHIVE_FAILED / refusal / exit 1 纯 envelope', async () => {
    setupFlow({ 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001']) });
    logMock.mockClear();
    errorMock.mockClear();
    setJsonMode(true);
    try {
      await safeParse(['archive', 'stage-99', '--json']);
    } finally {
      resetJsonModeForTest();
    }

    expect(process.exitCode).toBe(1);
    expect(errorMock).not.toHaveBeenCalled();
    expect(logMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(Object.keys(payload)).toEqual(['schemaVersion', 'error']);
    expect(payload.schemaVersion).toBe(1);
    expect(payload.error).toMatchObject({ code: 'ARCHIVE_FAILED', kind: 'refusal', detail: { stage: 'stage-99' } });
    expect(typeof payload.error.message).toBe('string');
  });

  it('op-003: --json 异常（save 抛错）→ INTERNAL_ERROR / internal / exit 3', async () => {
    setupFlow({ 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001']) });
    const saveSpy = vi.spyOn(FlowManager.prototype, 'save').mockImplementationOnce(() => {
      throw new Error('boom');
    });
    logMock.mockClear();
    errorMock.mockClear();
    setJsonMode(true);
    try {
      await safeParse(['archive', 'stage-01', '--json']);
    } finally {
      resetJsonModeForTest();
      saveSpy.mockRestore();
    }

    expect(process.exitCode).toBe(3);
    expect(errorMock).not.toHaveBeenCalled();
    expect(logMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(payload.error).toMatchObject({ code: 'INTERNAL_ERROR', kind: 'internal' });
    expect(payload.error.detail).toMatchObject({ name: 'Error', message: 'boom' });
  });

  // ── v1.2.4 A1：归档覆盖保护 + --force（数据安全） ──

  /** 零写盘主判据快照：归档内容哈希 / flow.json revision / log[] 长度 / KB 条目数（mtime 仅辅助，不入断言） */
  function zeroWriteSnapshot(stageName: string): {
    archiveHash: string;
    revision: number | undefined;
    logLength: number;
    kbFiles: number;
    kbEntries: number;
  } {
    const archivePath = join(tmpDir, '.openfeel', 'log', `archive-${stageName}.md`);
    const mgr = new FlowManager(tmpDir);
    const data = mgr.getData()!;
    const kbDir = join(tmpDir, '.openfeel', 'kb');
    let kbFiles = 0;
    let kbEntries = 0;
    if (existsSync(kbDir)) {
      const files = readdirSync(kbDir).filter((f) => f.endsWith('.md'));
      kbFiles = files.length;
      for (const f of files) {
        const content = readFileSync(join(kbDir, f), 'utf-8');
        kbEntries += (content.match(/^## \[[+-]\]/gm) ?? []).length;
      }
    }
    return {
      archiveHash: createHash('sha256').update(readFileSync(archivePath)).digest('hex'),
      revision: data.meta.revision,
      logLength: data.log.length,
      kbFiles,
      kbEntries,
    };
  }

  it('A1: 人类模式已有归档 → 拒绝覆盖 + exit 1 + 零写盘', async () => {
    setupFlow(
      { 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001']) },
      [mkReview('REV-001', 'v1.0.0-stage-01.op-001', 'closed')],
    );
    // 首次归档（建立 KB 条目与归档文件）
    await safeParse(['archive', 'stage-01', '--json']);
    expect(process.exitCode).toBe(0);
    const before = zeroWriteSnapshot('stage-01');

    logMock.mockClear();
    errorMock.mockClear();
    exitMock.mockClear();
    await safeParse(['archive', 'stage-01']);

    expect(exitMock).toHaveBeenCalledWith(1);
    const stderr = errorMock.mock.calls.map((c) => c[0] as string).join('\n');
    expect(stderr).toContain('已存在');
    expect(stderr).toContain('--force');
    // 主判据：内容哈希 / revision / log 长度 / KB 条目数全部不变
    expect(zeroWriteSnapshot('stage-01')).toEqual(before);
  });

  it('A1: --json 已有归档 → ARCHIVE_EXISTS/refusal/exit 1 + 零写盘', async () => {
    setupFlow(
      { 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001']) },
      [mkReview('REV-001', 'v1.0.0-stage-01.op-001', 'closed')],
    );
    await safeParse(['archive', 'stage-01', '--json']);
    const before = zeroWriteSnapshot('stage-01');
    const archivePath = join(tmpDir, '.openfeel', 'log', 'archive-stage-01.md');

    logMock.mockClear();
    errorMock.mockClear();
    setJsonMode(true);
    try {
      await safeParse(['archive', 'stage-01', '--json']);
    } finally {
      resetJsonModeForTest();
    }

    expect(process.exitCode).toBe(1);
    expect(errorMock).not.toHaveBeenCalled();
    expect(logMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(Object.keys(payload)).toEqual(['schemaVersion', 'error']);
    expect(payload.error).toMatchObject({
      code: 'ARCHIVE_EXISTS',
      kind: 'refusal',
      detail: { stage: 'stage-01', archivePath },
    });
    expect(zeroWriteSnapshot('stage-01')).toEqual(before);
    process.exitCode = 0;
  });

  it('A1: --force 正控 → 真实覆盖（哈希变化 / revision 递增）+ #33 六键', async () => {
    setupFlow(
      { 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001']) },
      [mkReview('REV-001', 'v1.0.0-stage-01.op-001', 'closed')],
    );
    await safeParse(['archive', 'stage-01', '--json']);
    const before = zeroWriteSnapshot('stage-01');

    logMock.mockClear();
    errorMock.mockClear();
    await safeParse(['archive', 'stage-01', '--json', '--force']);

    expect(process.exitCode).toBe(0);
    expect(errorMock).not.toHaveBeenCalled();
    expect(logMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(Object.keys(payload)).toEqual([
      'schemaVersion', 'stage', 'archivePath', 'opsCount', 'reviewsCount', 'knowledgeExtracts', 'generated',
    ]);
    const after = zeroWriteSnapshot('stage-01');
    expect(after.archiveHash).not.toBe(before.archiveHash);
    expect(after.revision).toBeGreaterThan(before.revision as number);
    expect(after.logLength).toBe(before.logLength + 1);
  });

  it('A1: 别名边界 → v1.2.0-stage-78 与 stage-78 派生不同文件、互不触发', async () => {
    setupFlow({
      'v1.2.0-stage-78': mkStageObj('v1.2.0-stage-78', []),
      'stage-78': mkStageObj('stage-78', []),
    });
    const fullPath = join(tmpDir, '.openfeel', 'log', 'archive-v1.2.0-stage-78.md');
    const shortPath = join(tmpDir, '.openfeel', 'log', 'archive-stage-78.md');

    // 全名归档后，短名归档不应被全名文件触发保护
    await safeParse(['archive', 'v1.2.0-stage-78', '--json']);
    expect(process.exitCode).toBe(0);
    await safeParse(['archive', 'stage-78', '--json']);
    expect(process.exitCode).toBe(0);
    expect(existsSync(fullPath)).toBe(true);
    expect(existsSync(shortPath)).toBe(true);
    expect(fullPath).not.toBe(shortPath);

    // 反向：再归档全名 → 仅保护全名目标文件
    logMock.mockClear();
    errorMock.mockClear();
    setJsonMode(true);
    try {
      await safeParse(['archive', 'v1.2.0-stage-78', '--json']);
    } finally {
      resetJsonModeForTest();
    }
    expect(process.exitCode).toBe(1);
    const payload = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(payload.error.code).toBe('ARCHIVE_EXISTS');
    expect(payload.error.detail.archivePath).toBe(fullPath);
    expect(existsSync(shortPath)).toBe(true);
    process.exitCode = 0;
  });

  it('A1: i18n en 新键无 CJK', () => {
    expect(/[一-鿿]/.test(t('archive.errorArchiveExistsTmpl', 'en', { stage: 's', path: 'p' }))).toBe(false);
    expect(/[一-鿿]/.test(t('help.archive.force', 'en'))).toBe(false);
    // v1.5.8 新键
    expect(/[一-鿿]/.test(t('archive.errorInvalidSkillTmpl', 'en', { skill: 's' }))).toBe(false);
    expect(/[一-鿿]/.test(t('archive.completedRequirements', 'en'))).toBe(false);
    expect(/[一-鿿]/.test(t('archive.releaseNotes', 'en'))).toBe(false);
    expect(/[一-鿿]/.test(t('archive.generatedSkill', 'en'))).toBe(false);
    expect(/[一-鿿]/.test(t('archive.skillSkippedTmpl', 'en', { skill: 's' }))).toBe(false);
    expect(/[一-鿿]/.test(t('archive.noneLabel', 'en'))).toBe(false);
    expect(/[一-鿿]/.test(t('help.archive.skill', 'en'))).toBe(false);
    expect(/[一-鿿]/.test(t('help.archive.json', 'en'))).toBe(false);
  });

  // ── v1.5.8 / REQ-024：归档官增强（--skill / generated / 已完成需求） ──

  it('v1.5.8: 汇总该版本 done 需求到摘要与人类输出（未完成需求不入）', async () => {
    setupFlow(
      { 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001']) },
      [],
      [
        {
          id: 'REQ-001', title: '已完成A', status: 'done', target_version: 'v1.0.0',
          priority: 'P1', created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-30T00:00:00Z',
        },
        {
          id: 'REQ-002', title: '未完成B', status: 'in_progress', target_version: 'v1.0.0',
          priority: 'P2', created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-31T00:00:00Z',
        },
      ],
    );
    logMock.mockClear();
    errorMock.mockClear();

    await safeParse(['archive', 'stage-01']);

    expect(errorMock).not.toHaveBeenCalled();
    const out = logMock.mock.calls.map((c) => c[0] as string).join('\n');
    expect(out).toContain('已完成需求');
    expect(out).toContain('REQ-001');
    expect(out).not.toContain('REQ-002');

    const summary = readFileSync(join(tmpDir, '.openfeel', 'log', 'archive-stage-01.md'), 'utf-8');
    expect(summary).toContain('## 已完成需求');
    expect(summary).toContain('已完成A');
    expect(summary).not.toContain('REQ-002');
  });

  it('v1.5.8: --skill 透传 → 人类输出生成物行 + 按 harness 各写一份 SKILL.md', async () => {
    setupFlow({ 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001']) });
    mkdirSync(join(tmpDir, '.dsh'), { recursive: true });
    mkdirSync(join(tmpDir, '.claude'), { recursive: true });
    logMock.mockClear();
    errorMock.mockClear();
    exitMock.mockClear();

    await safeParse(['archive', 'stage-01', '--skill', 'openfeel-archive']);

    expect(exitMock).not.toHaveBeenCalled();
    const out = logMock.mock.calls.map((c) => c[0] as string).join('\n');
    expect(out).toContain('发布说明草稿');
    expect(out).toContain(join('.dsh', 'skills', 'openfeel-archive', 'SKILL.md'));
    expect(out).toContain(join('.claude', 'skills', 'openfeel-archive', 'SKILL.md'));
    expect(existsSync(join(tmpDir, '.dsh', 'skills', 'openfeel-archive', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(tmpDir, '.claude', 'skills', 'openfeel-archive', 'SKILL.md'))).toBe(true);
  });

  it('v1.5.8: --json --skill → generated 三键（既有键序前置不变）', async () => {
    setupFlow({ 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001']) });
    mkdirSync(join(tmpDir, '.dsh'), { recursive: true });
    logMock.mockClear();
    errorMock.mockClear();

    await safeParse(['archive', 'stage-01', '--json', '--skill', 'openfeel-archive']);

    expect(process.exitCode).toBe(0);
    const payload = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(Object.keys(payload)).toEqual([
      'schemaVersion', 'stage', 'archivePath', 'opsCount', 'reviewsCount', 'knowledgeExtracts', 'generated',
    ]);
    expect(payload.generated.releaseNotes).toBe(join('docs', 'releases', 'v1.0.0.md'));
    expect(payload.generated.skills).toEqual([join('.dsh', 'skills', 'openfeel-archive', 'SKILL.md')]);
    expect(payload.generated.requirements).toEqual([]);
    expect(existsSync(join(tmpDir, 'docs', 'releases', 'v1.0.0.md'))).toBe(true);
  });

  it('v1.5.8: 非法 slug 人类模式 → exit 1 + 文案 + 零写盘', async () => {
    setupFlow({ 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001']) });
    logMock.mockClear();
    errorMock.mockClear();
    exitMock.mockClear();

    await safeParse(['archive', 'stage-01', '--skill', 'Bad Slug']);

    expect(exitMock).toHaveBeenCalledWith(1);
    const stderr = errorMock.mock.calls.map((c) => c[0] as string).join('\n');
    expect(stderr).toContain('非法 skill slug');
    // 零写盘：归档文件 / 发布说明 / skill 目录均不存在
    expect(existsSync(join(tmpDir, '.openfeel', 'log', 'archive-stage-01.md'))).toBe(false);
    expect(existsSync(join(tmpDir, 'docs', 'releases', 'v1.0.0.md'))).toBe(false);
    expect(existsSync(join(tmpDir, '.dsh'))).toBe(false);
  });

  it('v1.5.8: 非法 slug --json → INVALID_ARGUMENT/refusal/1 + detail', async () => {
    setupFlow({ 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001']) });
    logMock.mockClear();
    errorMock.mockClear();
    setJsonMode(true);
    try {
      await safeParse(['archive', 'stage-01', '--json', '--skill', 'Bad_Slug']);
    } finally {
      resetJsonModeForTest();
    }

    expect(process.exitCode).toBe(1);
    expect(errorMock).not.toHaveBeenCalled();
    const payload = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(Object.keys(payload)).toEqual(['schemaVersion', 'error']);
    expect(payload.error).toMatchObject({
      code: 'INVALID_ARGUMENT',
      kind: 'refusal',
      detail: { stage: 'stage-01', skill: 'Bad_Slug' },
    });
    expect(existsSync(join(tmpDir, '.openfeel', 'log', 'archive-stage-01.md'))).toBe(false);
    process.exitCode = 0;
  });
});

// ═══════════════════════════════════════════════
// v1.5.8 / REQ-030：flow archive 发布软门（未完成需求）
// ═══════════════════════════════════════════════

describe('flow archive 发布软门（REQ-030）', () => {
  let tmpDir: string;
  let program: Command;
  let logMock: ReturnType<typeof vi.fn>;
  let errorMock: ReturnType<typeof vi.fn>;
  let cwdMock: ReturnType<typeof vi.fn>;
  let exitMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-flow-archive-'));
    mockHome.dir = tmpDir;
    logMock = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorMock = vi.spyOn(console, 'error').mockImplementation(() => {});
    cwdMock = vi.spyOn(process, 'cwd').mockReturnValue(tmpDir);
    exitMock = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    process.exitCode = 0;
    program = new Command();
    program.exitOverride();
    registerFlowCommand(program);
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    mockHome.dir = '';
    logMock.mockRestore();
    errorMock.mockRestore();
    cwdMock.mockRestore();
    exitMock.mockRestore();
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

  const flowPath = (): string => join(tmpDir, '.openfeel', 'flow.json');
  const archivePath = (v: string): string => join(tmpDir, '.openfeel', 'flow-archive', `${v}.json`);
  const stagesDir = (): string => join(tmpDir, '.openfeel', 'flow-archive');

  /** 构造阶段对象（含 1 个 op） */
  function mkStageObj(name: string, opIds: string[]): Record<string, unknown> {
    const ops: Record<string, unknown> = {};
    for (const id of opIds) {
      ops[id] = {
        id, title: 't', state: 'pending', assignee: 'x', attempts: 0, max_attempts: 3,
        checkpoints: { plan: 'pending', scheme: 'pending', exec: { attempts: 0, self: 'pending' }, review: 'pending', test: 'pending' },
      };
    }
    return { name, phase: 'done', status: 'done', deps: [], ops };
  }

  /** 可归档夹具：v1.0.0 阶段全 done + 终态需求 REQ-001 + 未完成需求 REQ-002 */
  function setupArchivable(): void {
    FlowManager.initFlow(tmpDir);
    const mgr = new FlowManager(tmpDir);
    mgr.setData({
      meta: { version: '1.0', project: 'Test', updated: new Date().toISOString() },
      pipeline: { phase: 'plan_pending', current: { stage: '', op: '' }, retry: 0 },
      stages: { 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001']) },
      reviews: [],
      requirements: [
        {
          id: 'REQ-001', title: '已完成', status: 'done', target_version: 'v1.0.0',
          created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z',
        },
        {
          id: 'REQ-002', title: '未完成', status: 'in_progress', target_version: 'v1.0.0',
          created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z',
        },
      ],
      log: [],
    } as unknown as FlowData);
    mgr.save();
  }

  it('未完成需求缺省拒绝（零写盘）+ 提示 rollover / --allow-unfinished', async () => {
    setupArchivable();
    const before = readFileSync(flowPath(), 'utf-8');

    logMock.mockClear();
    errorMock.mockClear();
    await safeParse(['flow', 'archive', 'v1.0.0']);

    expect(process.exitCode).toBe(1);
    const stderr = errorMock.mock.calls.map((c) => c[0] as string).join('\n');
    expect(stderr).toContain('未完成需求');
    expect(stderr).toContain('REQ-002');
    expect(stderr).toContain('--allow-unfinished');
    expect(stderr).toContain('req rollover');
    // 零写盘：flow.json 逐字节不变 + 归档文件不存在
    expect(readFileSync(flowPath(), 'utf-8')).toBe(before);
    expect(existsSync(stagesDir())).toBe(false);
  });

  it('--json 缺省拒绝 → error=unfinished-requirements + unfinished/counts（零写盘）', async () => {
    setupArchivable();
    const before = readFileSync(flowPath(), 'utf-8');

    logMock.mockClear();
    await safeParse(['flow', 'archive', 'v1.0.0', '--json']);

    expect(process.exitCode).toBe(1);
    expect(logMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(payload.error).toBe('unfinished-requirements');
    expect(payload.version).toBe('v1.0.0');
    expect(payload.unfinished).toEqual(['REQ-002']);
    expect(payload.counts).toEqual({ done: 1, unfinished: 1, other: 0, total: 2 });
    expect(payload.errorKind).toBe('refusal');
    expect(readFileSync(flowPath(), 'utf-8')).toBe(before);
    expect(existsSync(stagesDir())).toBe(false);
  });

  it('--allow-unfinished 放行：终态需求搬入归档 + 从 flow.json 删除 + 人类输出需求数', async () => {
    setupArchivable();
    const before = readFileSync(flowPath(), 'utf-8');

    logMock.mockClear();
    errorMock.mockClear();
    await safeParse(['flow', 'archive', 'v1.0.0', '--allow-unfinished']);

    expect(process.exitCode).toBe(0);
    expect(existsSync(archivePath('v1.0.0'))).toBe(true);
    const file = JSON.parse(readFileSync(archivePath('v1.0.0'), 'utf-8'));
    expect(file.requirements.map((r: { id: string }) => r.id)).toEqual(['REQ-001']);
    expect(file.counts).toMatchObject({ requirements: 1 });

    const after = JSON.parse(readFileSync(flowPath(), 'utf-8')) as FlowData;
    expect(after.requirements?.map((r) => r.id)).toEqual(['REQ-002']);   // 未完成需求保留
    expect(after.log[after.log.length - 1].action).toBe('archive_flow_version');
    expect(after.log[after.log.length - 1].detail).toMatchObject({ requirements: 1 });
    expect(before).not.toBe(readFileSync(flowPath(), 'utf-8'));

    const out = logMock.mock.calls.map((c) => c[0] as string).join('\n');
    expect(out).toContain('需求：1 条');
    // 显式放行时人类模式给出警告（stderr）
    expect(errorMock.mock.calls.map((c) => c[0] as string).join('\n')).toContain('警告');
  });

  it('--json --allow-unfinished → 既有 9 键保持序 + 末尾追加 requirements', async () => {
    setupArchivable();

    logMock.mockClear();
    await safeParse(['flow', 'archive', 'v1.0.0', '--json', '--allow-unfinished']);

    expect(process.exitCode).toBe(0);
    expect(logMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(logMock.mock.calls[0][0] as string);
    expect(Object.keys(payload)).toEqual([
      'schemaVersion', 'version', 'stages', 'reviews', 'log', 'dryRun',
      'eligible', 'unfinishedStages', 'blockingReviews', 'requirements',
    ]);
    expect(payload).toMatchObject({
      schemaVersion: 1, version: 'v1.0.0', dryRun: false, eligible: true,
      unfinishedStages: [], blockingReviews: [], requirements: 1,
    });
  });

  // v1.5.17：写侧根因修复——归档移走需求时抬升 meta.last_req_seq（否则后续新建复用归档 ID）
  it('v1.5.17：归档后 meta.last_req_seq 抬升到被归档需求最大号', async () => {
    FlowManager.initFlow(tmpDir);
    const mgr = new FlowManager(tmpDir);
    mgr.setData({
      meta: {
        version: '1.0', project: 'Test', updated: new Date().toISOString(),
        // 刻意压低：模拟历史缺陷（归档过 REQ-025~030 但计数器停在 24）
        last_req_seq: 1,
      } as FlowData['meta'],
      pipeline: { phase: 'plan_pending', current: { stage: '', op: '' }, retry: 0 },
      stages: { 'v1.0.0-stage-01': mkStageObj('v1.0.0-stage-01', ['op-001']) },
      reviews: [],
      requirements: [{
        id: 'REQ-042', title: '已归档需求', status: 'done', target_version: 'v1.0.0',
        created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z',
      }],
      log: [],
    } as unknown as FlowData);
    mgr.save();

    logMock.mockClear();
    await safeParse(['flow', 'archive', 'v1.0.0']);

    expect(process.exitCode).toBe(0);
    const after = JSON.parse(readFileSync(flowPath(), 'utf-8')) as FlowData;
    expect(after.meta.last_req_seq).toBe(42);
    expect(after.requirements ?? []).toEqual([]);
    const file = JSON.parse(readFileSync(archivePath('v1.0.0'), 'utf-8'));
    expect(file.requirements.map((r: { id: string }) => r.id)).toEqual(['REQ-042']);
  });
});

// ═══════════════════════════════════════════════
// v1.6.7 / REQ-078：archive delete（版本分片删除）
// ═══════════════════════════════════════════════

describe('archive delete（v1.6.7 / REQ-078）', () => {
  let tmpDir: string;
  let program: Command;
  let logMock: ReturnType<typeof vi.fn>;
  let errorMock: ReturnType<typeof vi.fn>;
  let cwdMock: ReturnType<typeof vi.fn>;
  let exitMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-archive-delete-'));
    mockHome.dir = tmpDir;
    logMock = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorMock = vi.spyOn(console, 'error').mockImplementation(() => {});
    cwdMock = vi.spyOn(process, 'cwd').mockReturnValue(tmpDir);
    exitMock = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    process.exitCode = 0;
    program = new Command();
    program.exitOverride();
    registerArchiveCommand(program);
  });

  afterEach(() => {
    resetJsonModeForTest();
    rmSync(tmpDir, { recursive: true, force: true });
    mockHome.dir = '';
    logMock.mockRestore();
    errorMock.mockRestore();
    cwdMock.mockRestore();
    exitMock.mockRestore();
    process.exitCode = 0;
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

  const flowPath = (): string => join(tmpDir, '.openfeel', 'flow.json');
  const shardPath = (v: string): string => join(tmpDir, '.openfeel', 'flow-archive', `${v}.json`);
  const sha256Of = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

  function mkStage(name: string, phase: string): Record<string, unknown> {
    return { name, phase, status: 'done', deps: [], ops: {} };
  }

  /**
   * 初始化项目 + 写入任意分片夹具。
   * @param shards 版本 → 分片覆盖字段（缺省 = 单 done 阶段、无审查/需求）
   * @param archived `meta.archived_versions` 内容
   * @param stages 活跃 flow.json 的阶段（STAGE_ACTIVE 夹具用）
   */
  function setupDelete(
    shards: Array<{ version: string; file?: Partial<ArchiveFile> }>,
    archived: string[],
    stages: Record<string, unknown> = {},
  ): void {
    FlowManager.initFlow(tmpDir);
    const mgr = new FlowManager(tmpDir);
    mgr.setData({
      meta: {
        version: '1.0', project: 'DeleteTest', updated: new Date().toISOString(),
        archived_versions: archived,
      } as FlowData['meta'],
      pipeline: { phase: 'plan_pending', current: { stage: '', op: '' }, retry: 0 },
      stages,
      reviews: [],
      requirements: [],
      log: [],
    } as unknown as FlowData);
    mgr.save();
    for (const { version, file } of shards) {
      writeArchiveFile(tmpDir, {
        schemaVersion: 1,
        version,
        archived_at: '2026-12-01T00:00:00.000Z',
        stages: { [`${version}-stage-01`]: mkStage(`${version}-stage-01`, 'done') },
        reviews: [],
        log: [],
        counts: { stages: 1, reviews: 0, log: 0 },
        ...file,
      } as ArchiveFile);
    }
  }

  /** 最近一份 stdout JSON */
  function lastDoc(): Record<string, unknown> {
    return JSON.parse(logMock.mock.calls[logMock.mock.calls.length - 1][0] as string) as Record<string, unknown>;
  }

  it('① 缺 <version> → CommanderError（非 0）', async () => {
    await expect(program.parseAsync(['archive', 'delete'], { from: 'user' })).rejects.toBeInstanceOf(CommanderError);
  });

  it('② 未初始化 → NO_INIT envelope + exit 1（零写盘）', async () => {
    setJsonMode(true);
    await safeParse(['archive', 'delete', 'v1.0.0', '--confirm', 'v1.0.0', '--json']);

    expect(process.exitCode).toBe(1);
    const payload = lastDoc();
    expect(Object.keys(payload)).toEqual(['schemaVersion', 'error']);
    expect(payload.error).toMatchObject({ code: 'NO_INIT', kind: 'refusal' });
    expect(existsSync(flowPath())).toBe(false);
  });

  it('③ 非法版本（../ 穿越 / vv1.2.3）→ INVALID_ARGUMENT + exit 1 + flow.json hash 不变', async () => {
    setupDelete([{ version: 'v1.0.0' }], ['v1.0.0']);
    const before = sha256Of(flowPath());
    for (const bad of ['../evil', 'vv1.2.3', 'not-a-version']) {
      logMock.mockClear();
      setJsonMode(true);
      await safeParse(['archive', 'delete', bad, '--confirm', bad, '--json']);
      resetJsonModeForTest();
      expect(process.exitCode).toBe(1);
      const payload = lastDoc();
      expect(payload.error).toMatchObject({ code: 'INVALID_ARGUMENT', kind: 'refusal' });
      expect(sha256Of(flowPath())).toBe(before);
      process.exitCode = 0;
    }
    expect(existsSync(shardPath('v1.0.0'))).toBe(true);
  });

  it('④ 缺 --confirm / --confirm 与版本不符 → INVALID_ARGUMENT + exit 1（零写盘）', async () => {
    setupDelete([{ version: 'v1.0.0' }], ['v1.0.0']);
    const before = sha256Of(flowPath());

    // 缺 --confirm（非 dry-run 必填）
    setJsonMode(true);
    await safeParse(['archive', 'delete', 'v1.0.0', '--json']);
    resetJsonModeForTest();
    expect(process.exitCode).toBe(1);
    expect(lastDoc().error).toMatchObject({
      code: 'INVALID_ARGUMENT',
      kind: 'refusal',
      detail: { version: 'v1.0.0', confirm: null },
    });

    // --confirm 不符
    logMock.mockClear();
    process.exitCode = 0;
    setJsonMode(true);
    await safeParse(['archive', 'delete', 'v1.0.0', '--confirm', 'v9.9.9', '--json']);
    resetJsonModeForTest();
    expect(process.exitCode).toBe(1);
    expect(lastDoc().error).toMatchObject({
      code: 'INVALID_ARGUMENT',
      detail: { version: 'v1.0.0', confirm: 'v9.9.9' },
    });

    // 零写盘：分片与 flow.json 均不变
    expect(sha256Of(flowPath())).toBe(before);
    expect(existsSync(shardPath('v1.0.0'))).toBe(true);
    process.exitCode = 0;
  });

  it('⑤ 分片不存在 → reason=ARCHIVE_NOT_FOUND、removed:false、exit 1（零写盘）', async () => {
    setupDelete([], ['v1.0.0']);
    const before = sha256Of(flowPath());

    await safeParse(['archive', 'delete', 'v9.9.9', '--confirm', 'v9.9.9', '--json']);

    expect(process.exitCode).toBe(1);
    const payload = lastDoc();
    expect(Object.keys(payload)).toEqual(['schemaVersion', 'version', 'removed', 'path', 'reason']);
    expect(payload.schemaVersion).toBe(1);
    expect(payload.version).toBe('v9.9.9');
    expect(payload.removed).toBe(false);
    expect(payload.path).toBe(shardPath('v9.9.9'));
    expect(payload.reason).toBe('ARCHIVE_NOT_FOUND');
    expect(sha256Of(flowPath())).toBe(before);
    process.exitCode = 0;
  });

  it('⑥ ARCHIVE_STAGE_ACTIVE：该版本仍在活跃 flow.json → 拒绝 + 零写盘', async () => {
    setupDelete(
      [{ version: 'v1.0.0' }],
      ['v1.0.0'],
      { 'v1.0.0-stage-02': mkStage('v1.0.0-stage-02', 'done') },
    );
    const before = sha256Of(flowPath());
    const shardBefore = readFileSync(shardPath('v1.0.0'), 'utf-8');

    await safeParse(['archive', 'delete', 'v1.0.0', '--confirm', 'v1.0.0', '--json']);

    expect(process.exitCode).toBe(1);
    expect(lastDoc().reason).toBe('ARCHIVE_STAGE_ACTIVE');
    expect(lastDoc().removed).toBe(false);
    expect(sha256Of(flowPath())).toBe(before);
    expect(readFileSync(shardPath('v1.0.0'), 'utf-8')).toBe(shardBefore);
    process.exitCode = 0;
  });

  it('⑦ ARCHIVE_STAGE_UNFINISHED：分片内 stage phase=running → 拒绝 + 零写盘', async () => {
    setupDelete(
      [{ version: 'v1.0.0', file: { stages: { 'v1.0.0-stage-01': mkStage('v1.0.0-stage-01', 'exec_running') } } }],
      ['v1.0.0'],
    );
    const before = sha256Of(flowPath());

    await safeParse(['archive', 'delete', 'v1.0.0', '--confirm', 'v1.0.0', '--json']);

    expect(process.exitCode).toBe(1);
    expect(lastDoc().reason).toBe('ARCHIVE_STAGE_UNFINISHED');
    expect(sha256Of(flowPath())).toBe(before);
    expect(existsSync(shardPath('v1.0.0'))).toBe(true);
    process.exitCode = 0;
  });

  it('⑧ ARCHIVE_BLOCKING_REVIEW：分片内 open+blocking REV → 拒绝；blocking:false 的 open REV 不拒绝', async () => {
    const blockingReview = {
      id: 'REV-900', op: 'v1.0.0-stage-01.op-001', status: 'open', priority: 'high',
      title: 'blocking', filed_by: 'reviewer', filed_at: '2026-12-01T00:00:00.000Z',
    };
    setupDelete(
      [{ version: 'v1.0.0', file: { reviews: [blockingReview] } }],
      ['v1.0.0'],
    );
    const before = sha256Of(flowPath());

    await safeParse(['archive', 'delete', 'v1.0.0', '--confirm', 'v1.0.0', '--json']);

    expect(process.exitCode).toBe(1);
    expect(lastDoc().reason).toBe('ARCHIVE_BLOCKING_REVIEW');
    expect(sha256Of(flowPath())).toBe(before);
    expect(existsSync(shardPath('v1.0.0'))).toBe(true);

    // 正控：同一分片但 blocking:false → dry-run 通过（无 reason）
    rmSync(shardPath('v1.0.0'), { force: true });
    writeArchiveFile(tmpDir, {
      schemaVersion: 1,
      version: 'v1.0.0',
      archived_at: '2026-12-01T00:00:00.000Z',
      stages: { 'v1.0.0-stage-01': mkStage('v1.0.0-stage-01', 'done') },
      reviews: [{ ...blockingReview, blocking: false }],
      log: [],
      counts: { stages: 1, reviews: 1, log: 0 },
    });
    logMock.mockClear();
    process.exitCode = 0;
    await safeParse(['archive', 'delete', 'v1.0.0', '--dry-run', '--json']);
    expect(process.exitCode).toBe(0);
    expect(Object.keys(lastDoc())).toEqual(['schemaVersion', 'version', 'removed', 'path']);
  });

  it('⑨ requirements_present：含需求且无 --force → 拒绝并报需求数；--force → 删除', async () => {
    const req = {
      id: 'REQ-900', title: '归档需求', status: 'done', target_version: 'v1.0.0',
      created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z',
    };
    const file = {
      requirements: [req],
      counts: { stages: 1, reviews: 0, log: 0, requirements: 1 },
    } as Partial<ArchiveFile>;
    setupDelete([{ version: 'v1.0.0', file }], ['v1.0.0']);
    const before = sha256Of(flowPath());

    // 人类模式：exit 1 + 报需求数 + 提示 --force
    await safeParse(['archive', 'delete', 'v1.0.0', '--confirm', 'v1.0.0']);
    expect(process.exitCode).toBe(1);
    const stderr = errorMock.mock.calls.map((c) => c[0] as string).join('\n');
    expect(stderr).toContain('1 条已归档需求');
    expect(stderr).toContain('--force');
    expect(sha256Of(flowPath())).toBe(before);
    expect(existsSync(shardPath('v1.0.0'))).toBe(true);

    // JSON 模式：reason=requirements_present + removed:false
    logMock.mockClear();
    process.exitCode = 0;
    await safeParse(['archive', 'delete', 'v1.0.0', '--confirm', 'v1.0.0', '--json']);
    expect(process.exitCode).toBe(1);
    expect(lastDoc()).toMatchObject({ removed: false, reason: 'requirements_present' });

    // --force：放行并删除
    logMock.mockClear();
    process.exitCode = 0;
    await safeParse(['archive', 'delete', 'v1.0.0', '--confirm', 'v1.0.0', '--force', '--json']);
    expect(process.exitCode).toBe(0);
    expect(lastDoc()).toMatchObject({ version: 'v1.0.0', removed: true });
    expect(existsSync(shardPath('v1.0.0'))).toBe(false);
  });

  it('⑩ dry-run：exit 0 + removed:false + 无 reason + flow.json sha256 与分片均不变', async () => {
    setupDelete([{ version: 'v1.0.0' }], ['v1.0.0']);
    const before = sha256Of(flowPath());
    const shardBefore = readFileSync(shardPath('v1.0.0'), 'utf-8');
    const logLenBefore = (JSON.parse(readFileSync(flowPath(), 'utf-8')) as FlowData).log.length;

    await safeParse(['archive', 'delete', 'v1.0.0', '--dry-run', '--json']);

    expect(process.exitCode).toBe(0);
    const payload = lastDoc();
    expect(Object.keys(payload)).toEqual(['schemaVersion', 'version', 'removed', 'path']);
    expect(payload.removed).toBe(false);
    expect(payload.reason).toBeUndefined();
    // 零写盘三证：flow.json 字节不变 / 分片内容不变 / 无 archive_delete 审计
    expect(sha256Of(flowPath())).toBe(before);
    expect(readFileSync(shardPath('v1.0.0'), 'utf-8')).toBe(shardBefore);
    const after = JSON.parse(readFileSync(flowPath(), 'utf-8')) as FlowData;
    expect(after.log.length).toBe(logLenBefore);
    expect(after.meta.archived_versions).toEqual(['v1.0.0']);
  });

  it('⑪ 成功：removed:true + 分片不存在 + meta 少一项 + 日志末条 archive_delete + .bak 保留旧版本', async () => {
    setupDelete([{ version: 'v1.0.0' }, { version: 'v1.1.0' }], ['v1.0.0', 'v1.1.0']);

    await safeParse(['archive', 'delete', 'v1.0.0', '--confirm', 'v1.0.0', '--json']);

    expect(process.exitCode).toBe(0);
    const payload = lastDoc();
    expect(Object.keys(payload)).toEqual(['schemaVersion', 'version', 'removed', 'path']);
    expect(payload.removed).toBe(true);
    expect(existsSync(shardPath('v1.0.0'))).toBe(false);
    // 未删除的版本保持原样
    expect(existsSync(shardPath('v1.1.0'))).toBe(true);

    const after = JSON.parse(readFileSync(flowPath(), 'utf-8')) as FlowData;
    expect(after.meta.archived_versions).toEqual(['v1.1.0']);
    const last = after.log[after.log.length - 1];
    expect(last.action).toBe('archive_delete');
    expect(last.detail).toMatchObject({ version: 'v1.0.0', requirements: 0 });

    // .bak 是删除前的旧版本（仍登记 v1.0.0）
    const bak = JSON.parse(readFileSync(`${flowPath()}.bak`, 'utf-8')) as FlowData;
    expect(bak.meta.archived_versions).toEqual(['v1.0.0', 'v1.1.0']);
  });

  it('⑫ 孤儿收敛：分片存在但索引未登记 → 允许删除，removed:true', async () => {
    setupDelete([{ version: 'v1.0.0' }], []);

    await safeParse(['archive', 'delete', 'v1.0.0', '--confirm', 'v1.0.0', '--json']);

    expect(process.exitCode).toBe(0);
    expect(lastDoc().removed).toBe(true);
    expect(existsSync(shardPath('v1.0.0'))).toBe(false);
    const after = JSON.parse(readFileSync(flowPath(), 'utf-8')) as FlowData;
    expect(after.meta.archived_versions).toEqual([]);
  });

  it('⑬ 选项位置：--force / --json 写在 delete 之后与之前（父命令绑定）行为一致', async () => {
    setupDelete([{ version: 'v1.0.0' }, { version: 'v1.1.0' }], ['v1.0.0', 'v1.1.0']);

    // 子命令之后
    await safeParse(['archive', 'delete', 'v1.0.0', '--force', '--json', '--confirm', 'v1.0.0']);
    expect(process.exitCode).toBe(0);
    const afterDoc = lastDoc();
    expect(Object.keys(afterDoc)).toEqual(['schemaVersion', 'version', 'removed', 'path']);
    expect(afterDoc.removed).toBe(true);

    // 父命令之前（Commander 14 会把同名 --force / --json 绑到父命令）
    logMock.mockClear();
    process.exitCode = 0;
    await safeParse(['archive', '--force', '--json', 'delete', 'v1.1.0', '--confirm', 'v1.1.0']);
    expect(process.exitCode).toBe(0);
    const beforeDoc = lastDoc();
    expect(Object.keys(beforeDoc)).toEqual(['schemaVersion', 'version', 'removed', 'path']);
    expect(beforeDoc.removed).toBe(true);
    expect(beforeDoc.version).toBe('v1.1.0');
    // 两种位置都真的删了分片
    expect(existsSync(shardPath('v1.0.0'))).toBe(false);
    expect(existsSync(shardPath('v1.1.0'))).toBe(false);
  });

  it('⑭ i18n en：delete 输出/帮助键无 CJK', () => {
    for (const [key, vars] of [
      ['archive.delete.okTmpl', { version: 'v1.0.0' }],
      ['archive.delete.dryRunTmpl', { version: 'v1.0.0', stages: '1', reviews: '0', log: '0' }],
      ['archive.delete.notFoundTmpl', { version: 'v1.0.0', path: 'p' }],
      ['archive.delete.stageActiveTmpl', { version: 'v1.0.0' }],
      ['archive.delete.stageUnfinishedTmpl', { version: 'v1.0.0' }],
      ['archive.delete.blockingReviewTmpl', { version: 'v1.0.0' }],
      ['archive.delete.requirementsTmpl', { version: 'v1.0.0', n: '1' }],
      ['archive.delete.confirmRequiredTmpl', { version: 'v1.0.0' }],
      ['archive.delete.confirmMismatchTmpl', { version: 'v1.0.0', confirm: 'v9.9.9' }],
      ['archive.delete.shardDeleteFailedTmpl', { version: 'v1.0.0', msg: 'm' }],
      ['help.archive.delete', {}],
      ['help.archive.delete.argversion', {}],
      ['help.archive.delete.dryRun', {}],
      ['help.archive.delete.force', {}],
      ['help.archive.delete.confirm', {}],
      ['help.archive.delete.json', {}],
    ] as Array<[string, Record<string, string>]>) {
      expect(/[\u4e00-\u9fff]/.test(t(key, 'en', vars))).toBe(false);
    }
  });
});

// ═══════════════════════════════════════════════════════════════
// REQ-087：archive merge（未发布分片并入目标分片）
// ═══════════════════════════════════════════════════════════════

describe('archive merge（REQ-087）', () => {
  let tmpDir: string;
  let program: Command;
  let logMock: ReturnType<typeof vi.fn>;
  let errorMock: ReturnType<typeof vi.fn>;
  let cwdMock: ReturnType<typeof vi.fn>;
  let exitMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'openfeel-cmd-archive-merge-'));
    mockHome.dir = tmpDir;
    logMock = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorMock = vi.spyOn(console, 'error').mockImplementation(() => {});
    cwdMock = vi.spyOn(process, 'cwd').mockReturnValue(tmpDir);
    exitMock = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    process.exitCode = 0;
    program = new Command();
    program.exitOverride();
    registerArchiveCommand(program);
  });

  afterEach(() => {
    resetJsonModeForTest();
    rmSync(tmpDir, { recursive: true, force: true });
    mockHome.dir = '';
    logMock.mockRestore();
    errorMock.mockRestore();
    cwdMock.mockRestore();
    exitMock.mockRestore();
    process.exitCode = 0;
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

  const flowPath = (): string => join(tmpDir, '.openfeel', 'flow.json');
  const shardPath = (v: string): string => join(tmpDir, '.openfeel', 'flow-archive', `${v}.json`);
  const sha256Of = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

  function mkStage(name: string, phase: string): Record<string, unknown> {
    return { name, phase, status: 'done', deps: [], ops: {} };
  }

  function mkReq(id: string): Record<string, unknown> {
    return {
      id, title: `需求 ${id}`, status: 'done', target_version: 'v1.6.6',
      created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z',
    };
  }

  /** 初始化项目 + 写入任意分片夹具（默认单 done 阶段 / 无需求 / 无审查 / 无日志） */
  function setupMerge(
    shards: Array<{ version: string; file?: Partial<ArchiveFile> }>,
    archived: string[],
    stages: Record<string, unknown> = {},
  ): void {
    FlowManager.initFlow(tmpDir);
    const mgr = new FlowManager(tmpDir);
    mgr.setData({
      meta: {
        version: '1.0', project: 'MergeTest', updated: new Date().toISOString(),
        archived_versions: archived,
      } as FlowData['meta'],
      pipeline: { phase: 'plan_pending', current: { stage: '', op: '' }, retry: 0 },
      stages,
      reviews: [],
      requirements: [],
      log: [],
    } as unknown as FlowData);
    mgr.save();
    for (const { version, file } of shards) {
      writeArchiveFile(tmpDir, {
        schemaVersion: 1,
        version,
        archived_at: '2026-12-01T00:00:00.000Z',
        stages: { [`${version}-stage-01`]: mkStage(`${version}-stage-01`, 'done') },
        reviews: [],
        log: [],
        counts: { stages: 1, reviews: 0, log: 0 },
        ...file,
      } as ArchiveFile);
    }
  }

  /** 标准三源夹具：v1.0.0 ← v1.0.1 / v1.0.2 */
  function setupStandard(): void {
    setupMerge(
      [
        {
          version: 'v1.0.0',
          file: {
            stages: { 'v1.0.0-stage-01': mkStage('v1.0.0-stage-01', 'done') },
            requirements: [mkReq('REQ-001')],
            log: [{ time: '', agent: 'test', action: 'a', detail: {} }],
            counts: { stages: 1, reviews: 0, log: 1, requirements: 1 },
          },
        },
        {
          version: 'v1.0.1',
          file: {
            stages: { 'v1.0.1-stage-01': mkStage('v1.0.1-stage-01', 'done') },
            requirements: [mkReq('REQ-002')],
            log: [{ time: '', agent: 'test', action: 'b', detail: {} }],
            counts: { stages: 1, reviews: 0, log: 1, requirements: 1 },
          },
        },
        {
          version: 'v1.0.2',
          file: {
            stages: { 'v1.0.2-stage-01': mkStage('v1.0.2-stage-01', 'done') },
            log: [{ time: '', agent: 'test', action: 'c', detail: {} }],
            counts: { stages: 1, reviews: 0, log: 1 },
          },
        },
      ],
      ['v1.0.0', 'v1.0.1', 'v1.0.2'],
    );
  }

  /** 最近一份 stdout JSON */
  function lastDoc(): Record<string, unknown> {
    return JSON.parse(logMock.mock.calls[logMock.mock.calls.length - 1][0] as string) as Record<string, unknown>;
  }

  /** 全部 flow.json + 分片哈希快照（零写盘取证） */
  function allHashes(): Record<string, string> {
    const hashes: Record<string, string> = { flow: sha256Of(flowPath()) };
    for (const v of ['v1.0.0', 'v1.0.1', 'v1.0.2']) {
      if (existsSync(shardPath(v))) hashes[v] = sha256Of(shardPath(v));
    }
    return hashes;
  }

  it('① 缺 <from> → CommanderError；缺 --into → INVALID_ARGUMENT + exit 1 + 零写盘', async () => {
    await expect(program.parseAsync(['archive', 'merge'], { from: 'user' })).rejects.toBeInstanceOf(CommanderError);

    setupStandard();
    const before = allHashes();
    setJsonMode(true);
    await safeParse(['archive', 'merge', 'v1.0.1', '--json']);
    resetJsonModeForTest();
    expect(process.exitCode).toBe(1);
    const payload = lastDoc();
    expect(Object.keys(payload)).toEqual(['schemaVersion', 'error']);
    expect(payload.error).toMatchObject({
      code: 'INVALID_ARGUMENT', kind: 'refusal', detail: { field: 'into' },
    });
    expect(allHashes()).toEqual(before);
  });

  it('② 非法版本（into / from 各测）与 from==into → INVALID_ARGUMENT + 零写盘', async () => {
    setupStandard();
    const before = allHashes();
    for (const bad of ['../evil', 'vv1.2.3', 'not-a-version']) {
      logMock.mockClear();
      setJsonMode(true);
      await safeParse(['archive', 'merge', 'v1.0.1', '--into', bad, '--json']);
      resetJsonModeForTest();
      expect(process.exitCode).toBe(1);
      expect(lastDoc().error).toMatchObject({
        code: 'INVALID_ARGUMENT', detail: { field: 'into', input: bad },
      });
      process.exitCode = 0;

      logMock.mockClear();
      setJsonMode(true);
      await safeParse(['archive', 'merge', bad, '--into', 'v1.0.0', '--json']);
      resetJsonModeForTest();
      expect(process.exitCode).toBe(1);
      expect(lastDoc().error).toMatchObject({
        code: 'INVALID_ARGUMENT', detail: { field: 'from', input: bad },
      });
      process.exitCode = 0;
    }
    // from==into
    logMock.mockClear();
    setJsonMode(true);
    await safeParse(['archive', 'merge', 'v1.0.0', 'v1.0.1', '--into', 'v1.0.0', '--json']);
    resetJsonModeForTest();
    expect(process.exitCode).toBe(1);
    expect(lastDoc().error).toMatchObject({
      code: 'INVALID_ARGUMENT',
      detail: { field: 'from', into: 'v1.0.0', version: 'v1.0.0' },
    });
    expect(allHashes()).toEqual(before);
    process.exitCode = 0;
  });

  it('③ 未初始化 → NO_INIT + exit 1，不写任何文件', async () => {
    setJsonMode(true);
    await safeParse(['archive', 'merge', 'v1.0.1', '--into', 'v1.0.0', '--json']);
    resetJsonModeForTest();
    expect(process.exitCode).toBe(1);
    expect(lastDoc().error).toMatchObject({ code: 'NO_INIT', kind: 'refusal', detail: { into: 'v1.0.0' } });
    expect(existsSync(flowPath())).toBe(false);
    process.exitCode = 0;
  });

  it('④ into 缺失 / from 缺失 → ARCHIVE_NOT_FOUND（带 role）+ 零写盘', async () => {
    setupStandard();
    const before = allHashes();

    logMock.mockClear();
    setJsonMode(true);
    await safeParse(['archive', 'merge', 'v1.0.1', '--into', 'v9.9.9', '--json']);
    resetJsonModeForTest();
    expect(process.exitCode).toBe(1);
    expect(lastDoc().error).toMatchObject({
      code: 'ARCHIVE_NOT_FOUND', detail: { version: 'v9.9.9', role: 'into' },
    });
    process.exitCode = 0;

    logMock.mockClear();
    setJsonMode(true);
    await safeParse(['archive', 'merge', 'v1.0.1', 'v9.9.8', '--into', 'v1.0.0', '--json']);
    resetJsonModeForTest();
    expect(process.exitCode).toBe(1);
    expect(lastDoc().error).toMatchObject({
      code: 'ARCHIVE_NOT_FOUND', detail: { version: 'v9.9.8', role: 'from' },
    });
    expect(allHashes()).toEqual(before);
    process.exitCode = 0;
  });

  it('⑤ 分片损坏（坏 JSON / 非对象 / version 不符 / stages 非对象）→ ARCHIVE_SHARD_CORRUPT + 零写盘', async () => {
    setupStandard();
    mkdirSync(join(tmpDir, '.openfeel', 'flow-archive'), { recursive: true });
    const cases: Array<[string, string]> = [
      ['{ not json', 'parse'],
      [JSON.stringify([]), 'not-object'],
      [JSON.stringify({ version: 'v9.9.9', stages: {}, reviews: [], log: [] }), 'version-mismatch'],
      [JSON.stringify({ version: 'v1.0.1', stages: [], reviews: [], log: [] }), 'shape'],
    ];
    for (const [raw, issue] of cases) {
      writeFileSync(shardPath('v1.0.1'), raw, 'utf-8');
      const before = allHashes();
      logMock.mockClear();
      setJsonMode(true);
      await safeParse(['archive', 'merge', 'v1.0.1', '--into', 'v1.0.0', '--json']);
      resetJsonModeForTest();
      expect(process.exitCode).toBe(1);
      expect(lastDoc().error).toMatchObject({
        code: 'ARCHIVE_SHARD_CORRUPT',
        kind: 'refusal',
        detail: { version: 'v1.0.1', role: 'from', issue },
      });
      expect(allHashes()).toEqual(before);
      process.exitCode = 0;
    }
  });

  it('⑥ stage / requirement 冲突 → ARCHIVE_ID_CONFLICT + 零写盘', async () => {
    setupStandard();
    // stage 冲突：把 v1.0.1 的阶段改名成目标已占用的 ID
    writeArchiveFile(tmpDir, {
      schemaVersion: 1,
      version: 'v1.0.1',
      archived_at: '2026-12-01T00:00:00.000Z',
      stages: { 'v1.0.0-stage-01': mkStage('v1.0.0-stage-01', 'done') },
      reviews: [],
      log: [],
      counts: { stages: 1, reviews: 0, log: 0 },
    });
    const beforeStage = allHashes();
    logMock.mockClear();
    setJsonMode(true);
    await safeParse(['archive', 'merge', 'v1.0.1', '--into', 'v1.0.0', '--json']);
    resetJsonModeForTest();
    expect(process.exitCode).toBe(1);
    expect(lastDoc().error).toMatchObject({
      code: 'ARCHIVE_ID_CONFLICT',
      kind: 'refusal',
      detail: { kind: 'stage', id: 'v1.0.0-stage-01', source: 'v1.0.1', into: 'v1.0.0' },
    });
    expect(allHashes()).toEqual(beforeStage);
    process.exitCode = 0;

    // requirement 冲突
    writeArchiveFile(tmpDir, {
      schemaVersion: 1,
      version: 'v1.0.1',
      archived_at: '2026-12-01T00:00:00.000Z',
      stages: { 'v1.0.1-stage-01': mkStage('v1.0.1-stage-01', 'done') },
      reviews: [],
      log: [],
      requirements: [mkReq('REQ-001')],
      counts: { stages: 1, reviews: 0, log: 0, requirements: 1 },
    });
    const beforeReq = allHashes();
    logMock.mockClear();
    setJsonMode(true);
    await safeParse(['archive', 'merge', 'v1.0.1', '--into', 'v1.0.0', '--json']);
    resetJsonModeForTest();
    expect(process.exitCode).toBe(1);
    expect(lastDoc().error).toMatchObject({
      code: 'ARCHIVE_ID_CONFLICT',
      detail: { kind: 'requirement', id: 'REQ-001', source: 'v1.0.1', into: 'v1.0.0' },
    });
    expect(allHashes()).toEqual(beforeReq);
    process.exitCode = 0;
  });

  it('⑦ dry-run 成功：6 键固定序、dryRun:true、removed:[]、counts 为合并后预计值；零写盘无日志', async () => {
    setupStandard();
    const before = allHashes();
    const logLenBefore = (JSON.parse(readFileSync(flowPath(), 'utf-8')) as FlowData).log.length;

    await safeParse(['archive', 'merge', 'v1.0.1', 'v1.0.2', '--into', 'v1.0.0', '--dry-run', '--json']);

    expect(process.exitCode).toBe(0);
    const payload = lastDoc();
    expect(Object.keys(payload)).toEqual(['schemaVersion', 'into', 'from', 'dryRun', 'counts', 'removed']);
    expect(payload.into).toBe('v1.0.0');
    expect(payload.from).toEqual(['v1.0.1', 'v1.0.2']);
    expect(payload.dryRun).toBe(true);
    expect(payload.counts).toEqual({ stages: 3, reviews: 0, log: 3, requirements: 2 });
    expect(payload.removed).toEqual([]);
    // 零写盘三证：flow.json 与全部分片字节不变、无 archive_merge 日志、meta 未变
    expect(allHashes()).toEqual(before);
    const after = JSON.parse(readFileSync(flowPath(), 'utf-8')) as FlowData;
    expect(after.log.length).toBe(logLenBefore);
    expect(after.log.some((e) => e.action === 'archive_merge')).toBe(false);
    expect(after.meta.archived_versions).toEqual(['v1.0.0', 'v1.0.1', 'v1.0.2']);
  });

  it('⑧ 真实成功：目标含合并内容、源分片删除、索引去 from 保 into、日志末条 archive_merge、.bak 保留旧版', async () => {
    setupStandard();

    await safeParse(['archive', 'merge', 'v1.0.1', 'v1.0.2', '--into', 'v1.0.0', '--json']);

    expect(process.exitCode).toBe(0);
    const payload = lastDoc();
    expect(Object.keys(payload)).toEqual(['schemaVersion', 'into', 'from', 'dryRun', 'counts', 'removed']);
    expect(payload.into).toBe('v1.0.0');
    expect(payload.from).toEqual(['v1.0.1', 'v1.0.2']);
    expect(payload.dryRun).toBe(false);
    expect(payload.counts).toEqual({ stages: 3, reviews: 0, log: 3, requirements: 2 });
    expect(payload.removed).toEqual(['v1.0.1', 'v1.0.2']);

    // 源分片已删除
    expect(existsSync(shardPath('v1.0.1'))).toBe(false);
    expect(existsSync(shardPath('v1.0.2'))).toBe(false);
    // 目标分片含合并内容与重算 counts
    const target = JSON.parse(readFileSync(shardPath('v1.0.0'), 'utf-8')) as ArchiveFile;
    expect(Object.keys(target.stages)).toEqual(['v1.0.0-stage-01', 'v1.0.1-stage-01', 'v1.0.2-stage-01']);
    expect(target.requirements?.map((r) => r.id)).toEqual(['REQ-001', 'REQ-002']);
    expect(target.log.map((e) => e.action)).toEqual(['a', 'b', 'c']);
    expect(target.counts).toEqual({ stages: 3, reviews: 0, log: 3, requirements: 2 });
    expect(target.version).toBe('v1.0.0');
    expect(target.archived_at).toBe('2026-12-01T00:00:00.000Z');

    // 索引：去掉 from、保留 into（保序）
    const after = JSON.parse(readFileSync(flowPath(), 'utf-8')) as FlowData;
    expect(after.meta.archived_versions).toEqual(['v1.0.0']);
    const last = after.log[after.log.length - 1];
    expect(last.action).toBe('archive_merge');
    expect(last.detail).toEqual({
      into: 'v1.0.0',
      from: ['v1.0.1', 'v1.0.2'],
      stages: 3,
      reviews: 0,
      log: 3,
      requirements: 2,
    });
    // .bak 是合并前的旧版本
    const bak = JSON.parse(readFileSync(`${flowPath()}.bak`, 'utf-8')) as FlowData;
    expect(bak.meta.archived_versions).toEqual(['v1.0.0', 'v1.0.1', 'v1.0.2']);
  });

  it('⑨ from 去重保序：重复给出同一源只处理一次', async () => {
    setupStandard();
    await safeParse(['archive', 'merge', '1.0.1', 'v1.0.1', 'v1.0.2', '--into', '1.0.0', '--json']);
    expect(process.exitCode).toBe(0);
    const payload = lastDoc();
    expect(payload.from).toEqual(['v1.0.1', 'v1.0.2']);
    expect(payload.removed).toEqual(['v1.0.1', 'v1.0.2']);
    expect(payload.counts).toEqual({ stages: 3, reviews: 0, log: 3, requirements: 2 });
  });

  it('⑩ 并发冲突（save 抛错）→ exit 2、目标分片未写、源分片仍在', async () => {
    setupStandard();
    const targetBefore = readFileSync(shardPath('v1.0.0'), 'utf-8');
    const saveSpy = vi.spyOn(FlowManager.prototype, 'save').mockImplementationOnce(() => {
      throw new FlowConcurrentModificationError(1, 2);
    });
    setJsonMode(true);
    try {
      await safeParse(['archive', 'merge', 'v1.0.1', '--into', 'v1.0.0', '--json']);
    } finally {
      resetJsonModeForTest();
      saveSpy.mockRestore();
    }
    expect(process.exitCode).toBe(2);
    expect(lastDoc().error).toMatchObject({
      code: 'FLOW_CONCURRENT_CONFLICT', kind: 'refusal',
    });
    expect(readFileSync(shardPath('v1.0.0'), 'utf-8')).toBe(targetBefore);
    expect(existsSync(shardPath('v1.0.1'))).toBe(true);
    const after = JSON.parse(readFileSync(flowPath(), 'utf-8')) as FlowData;
    expect(after.meta.archived_versions).toEqual(['v1.0.0', 'v1.0.1', 'v1.0.2']);
    expect(after.log.some((e) => e.action === 'archive_merge')).toBe(false);
    process.exitCode = 0;
  });

  it('⑪ 目标写盘失败 → ARCHIVE_WRITE_FAILED / exit 3、索引已收敛、重跑 merge 收敛成功', async () => {
    setupStandard();
    const ops = await import('../../src/core/flow-archive/archive-ops.js');
    const writeSpy = vi.spyOn(ops, 'writeArchiveFile').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    setJsonMode(true);
    try {
      await safeParse(['archive', 'merge', 'v1.0.1', '--into', 'v1.0.0', '--json']);
    } finally {
      resetJsonModeForTest();
      writeSpy.mockRestore();
    }
    expect(process.exitCode).toBe(3);
    expect(lastDoc().error).toMatchObject({
      code: 'ARCHIVE_WRITE_FAILED', kind: 'internal', detail: { into: 'v1.0.0' },
    });
    // 索引已收敛、目标仍旧、源分片仍在
    const mid = JSON.parse(readFileSync(flowPath(), 'utf-8')) as FlowData;
    expect(mid.meta.archived_versions).toEqual(['v1.0.0', 'v1.0.2']);
    expect(mid.log[mid.log.length - 1].action).toBe('archive_merge');
    const targetOld = JSON.parse(readFileSync(shardPath('v1.0.0'), 'utf-8')) as ArchiveFile;
    expect(Object.keys(targetOld.stages)).toEqual(['v1.0.0-stage-01']);
    expect(existsSync(shardPath('v1.0.1'))).toBe(true);
    process.exitCode = 0;

    // 直接重跑同一命令 → 收敛成功
    logMock.mockClear();
    await safeParse(['archive', 'merge', 'v1.0.1', '--into', 'v1.0.0', '--json']);
    expect(process.exitCode).toBe(0);
    const targetNew = JSON.parse(readFileSync(shardPath('v1.0.0'), 'utf-8')) as ArchiveFile;
    expect(Object.keys(targetNew.stages)).toEqual(['v1.0.0-stage-01', 'v1.0.1-stage-01']);
    expect(existsSync(shardPath('v1.0.1'))).toBe(false);
  });

  it('⑫ 删源失败 → ARCHIVE_WRITE_FAILED / exit 3、索引已收敛、目标已合并', async () => {
    setupStandard();
    const ops = await import('../../src/core/flow-archive/archive-ops.js');
    const deleteSpy = vi.spyOn(ops, 'deleteArchiveFile').mockImplementationOnce(() => {
      throw new Error('permission denied');
    });
    setJsonMode(true);
    try {
      await safeParse(['archive', 'merge', 'v1.0.1', 'v1.0.2', '--into', 'v1.0.0', '--json']);
    } finally {
      resetJsonModeForTest();
      deleteSpy.mockRestore();
    }
    expect(process.exitCode).toBe(3);
    expect(lastDoc().error).toMatchObject({
      code: 'ARCHIVE_WRITE_FAILED',
      kind: 'internal',
      detail: { into: 'v1.0.0', version: 'v1.0.1' },
    });
    const after = JSON.parse(readFileSync(flowPath(), 'utf-8')) as FlowData;
    expect(after.meta.archived_versions).toEqual(['v1.0.0']);
    const target = JSON.parse(readFileSync(shardPath('v1.0.0'), 'utf-8')) as ArchiveFile;
    expect(Object.keys(target.stages)).toEqual(['v1.0.0-stage-01', 'v1.0.1-stage-01', 'v1.0.2-stage-01']);
    // 残留的源分片仍在（可经 archive delete 清理）
    expect(existsSync(shardPath('v1.0.1'))).toBe(true);
    process.exitCode = 0;
  });

  it('⑬ 人类模式：dry-run / 成功留 stdout；拒绝 stderr 单行 + exit 1', async () => {
    setupStandard();
    await safeParse(['archive', 'merge', 'v1.0.1', '--into', 'v1.0.0', '--dry-run']);
    expect(process.exitCode).toBe(0);
    expect(String(logMock.mock.calls[logMock.mock.calls.length - 1][0])).toContain('[dry-run]');
    expect(existsSync(shardPath('v1.0.1'))).toBe(true);

    // 拒绝（目标缺失）：stderr 单行 + exit 1
    logMock.mockClear();
    errorMock.mockClear();
    process.exitCode = 0;
    await safeParse(['archive', 'merge', 'v1.0.1', '--into', 'v9.9.9']);
    expect(process.exitCode).toBe(1);
    expect(errorMock).toHaveBeenCalledTimes(1);
    expect(String(errorMock.mock.calls[0][0])).toContain('v9.9.9');

    // 成功（人类模式）
    logMock.mockClear();
    process.exitCode = 0;
    await safeParse(['archive', 'merge', 'v1.0.1', '--into', 'v1.0.0']);
    expect(process.exitCode).toBe(0);
    expect(String(logMock.mock.calls[logMock.mock.calls.length - 1][0])).toContain('v1.0.0');
    expect(existsSync(shardPath('v1.0.1'))).toBe(false);
  });

  it('⑭ 父命令 --json（写在子命令之前）同样产出 JSON', async () => {
    setupStandard();
    await safeParse(['archive', '--json', 'merge', 'v1.0.1', '--into', 'v1.0.0', '--dry-run']);
    expect(process.exitCode).toBe(0);
    const payload = JSON.parse(logMock.mock.calls[logMock.mock.calls.length - 1][0] as string) as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual(['schemaVersion', 'into', 'from', 'dryRun', 'counts', 'removed']);
    expect(payload.dryRun).toBe(true);
  });

  it('⑮ i18n en：merge 输出/帮助键无 CJK', () => {
    for (const [key, vars] of [
      ['archive.merge.okTmpl', { into: 'v1.0.0', from: 'v1.0.1', stages: '1', reviews: '0', log: '0', requirements: '0' }],
      ['archive.merge.dryRunTmpl', { into: 'v1.0.0', from: 'v1.0.1', stages: '1', reviews: '0', log: '0', requirements: '0' }],
      ['archive.merge.intoRequiredTmpl', {}],
      ['archive.merge.sameVersionTmpl', { into: 'v1.0.0', version: 'v1.0.0' }],
      ['archive.merge.notFoundTmpl', { version: 'v1.0.0', role: 'into' }],
      ['archive.merge.corruptTmpl', { version: 'v1.0.0', role: 'from', issue: 'parse' }],
      ['archive.merge.conflictTmpl', { kind: 'stage', id: 'x', source: 'v1.0.1', into: 'v1.0.0' }],
      ['archive.merge.writeFailedTmpl', { into: 'v1.0.0', msg: 'm' }],
      ['archive.merge.shardDeleteFailedTmpl', { into: 'v1.0.0', version: 'v1.0.1', msg: 'm' }],
      ['help.archive.merge', {}],
      ['help.archive.merge.into', {}],
      ['help.archive.merge.dryRun', {}],
      ['help.archive.merge.json', {}],
    ] as Array<[string, Record<string, string>]>) {
      expect(/[\u4e00-\u9fff]/.test(t(key, 'en', vars))).toBe(false);
    }
  });
});
