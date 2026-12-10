/**
 * 工具调用计数开关单测（v1.8.0 / REQ-077 B3a）
 *
 * 契约：`OPENFEEL_TOOL_METRICS=1` 时，每次 CLI 调用完成后向
 * `<cwd>/.openfeel/log/tool-calls.jsonl` 追加一行 `{ts, argv, code, durationMs}`
 * （`argv` = 业务参数前 2 项）；未开启时**文件不存在**（默认关闭、零行为变化）。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { FeelCli } from '../../dsh/lib/adapters/cli.js';

const REPO_ROOT = process.cwd();
const BIN_PATH = join(REPO_ROOT, 'bin', 'openfeel.js');

/** 新建临时 cwd（不预建 .openfeel：度量侧应自己 mkdir -p）。 */
function makeTempCwd(): string {
  return mkdtempSync(join(tmpdir(), 'openfeel-tool-metrics-'));
}

/** 以本仓 `bin/openfeel.js` 为可执行目标的适配器。 */
function makeCli(cwd: string, metricFlag: string | undefined): FeelCli {
  return new FeelCli({
    command: process.execPath,
    commandPrefix: [BIN_PATH],
    cwd,
    env: metricFlag === undefined ? {} : { OPENFEEL_TOOL_METRICS: metricFlag },
  });
}

/** 读 tool-calls.jsonl 的行（文件不存在 → 空数组）。 */
function metricEntries(cwd: string): Array<Record<string, any>> {
  const file = join(cwd, '.openfeel', 'log', 'tool-calls.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf-8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

describe('OPENFEEL_TOOL_METRICS 开关（REQ-077 B3a）', () => {
  let cwd: string;
  const savedEnv = process.env.OPENFEEL_TOOL_METRICS;

  beforeEach(() => {
    cwd = makeTempCwd();
    // 隔离外部环境：本文件所有用例都由 FeelCli.env 显式给开关值。
    delete process.env.OPENFEEL_TOOL_METRICS;
  });

  afterEach(() => {
    if (savedEnv === undefined) delete process.env.OPENFEEL_TOOL_METRICS;
    else process.env.OPENFEEL_TOOL_METRICS = savedEnv;
    rmSync(cwd, { recursive: true, force: true });
  });

  it('=1：跑一次真实 CLI（--version）→ 恰 1 行，argv[0] 正确', async () => {
    const cli = makeCli(cwd, '1');
    const result = await cli.run(['--version']);
    expect(result.code).toBe(0);

    const entries = metricEntries(cwd);
    expect(entries).toHaveLength(1);
    expect(entries[0].argv).toEqual(['--version']);
    expect(entries[0].code).toBe(0);
    expect(typeof entries[0].durationMs).toBe('number');
    expect(typeof entries[0].ts).toBe('string');
    // ts 必须是可解析的 ISO 时间
    expect(Number.isFinite(Date.parse(entries[0].ts))).toBe(true);
  });

  it('=1：多次调用逐次追加（计数而非覆盖）', async () => {
    const cli = makeCli(cwd, '1');
    await cli.run(['--version']);
    await cli.run(['--version']);
    expect(metricEntries(cwd)).toHaveLength(2);
  });

  it('未开启（无环境变量 / 非 1）→ 文件不存在', async () => {
    await makeCli(cwd, undefined).run(['--version']);
    expect(existsSync(join(cwd, '.openfeel', 'log', 'tool-calls.jsonl'))).toBe(false);
    await makeCli(cwd, '0').run(['--version']);
    expect(existsSync(join(cwd, '.openfeel', 'log', 'tool-calls.jsonl'))).toBe(false);
  });

  it('度量写盘失败不阻断调用（`.openfeel/log` 被占位成文件）', async () => {
    mkdirSync(join(cwd, '.openfeel'), { recursive: true });
    writeFileSync(join(cwd, '.openfeel', 'log'), 'not-a-dir', 'utf-8');
    const result = await makeCli(cwd, '1').run(['--version']);
    // 写失败被 try/catch 吞掉：CLI 结果照常返回
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).not.toBe('');
  });
});
