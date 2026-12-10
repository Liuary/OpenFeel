/**
 * DSH `feel_req complete` 数据面回归（v1.8.0 / REQ-076 T2）。
 *
 * 背景：complete 为读回 `changed` 而改带 `--json`，导致 data 丢掉与其余 20+ action 同形的
 * `output`（人读输出）。本测试用假 cli 直接驱动 `feelReq.execute`，锁定「文档键 + output 并存」。
 *
 * 隔离：临时工作区 + 假 cli（不执行真实 CLI、不触真实 flow.json）。
 */
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTools } from '../../dsh/lib/tools/index.js';

function makeWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'openfeel-dsh-req-complete-'));
  mkdirSync(join(dir, '.openfeel'), { recursive: true });
  writeFileSync(join(dir, '.openfeel', 'flow.json'), JSON.stringify({ meta: {}, pipeline: {}, stages: {}, reviews: [], requirements: [], log: [] }), 'utf-8');
  return dir;
}

function fakeExec(cwd: string): never {
  return { agent: { session: { header: { cwd } } }, signal: undefined } as never;
}

/** createTools 返回工具数组；取 feel_req */
function feelReqOf(cli: { cwd: string; write: unknown }): { execute: (args: Record<string, unknown>, exec: never) => Promise<unknown> } {
  const tools = createTools({ cli }) as Array<{ name: string; execute: (args: Record<string, unknown>, exec: never) => Promise<unknown> }>;
  const tool = tools.find((t) => t.name === 'feel_req');
  if (tool === undefined) { throw new Error('feel_req 未注册'); }
  return tool;
}

describe('dsh feel_req complete 数据面（v1.8.0 / REQ-076 T2）', () => {
  it('data 同时保留 CLI JSON 文档与 output（与其余 action 同形）', async () => {
    const dir = makeWorkspace();
    try {
      const text = JSON.stringify({
        schemaVersion: 1, id: 'REQ-001', from: 'done', to: 'done', status: 'done', changed: false,
      });
      const write = vi.fn(async () => ({ ok: true, text, durationMs: 1 }));
      const tools = feelReqOf({ cwd: dir, write });

      const wire = await tools.execute(
        { action: 'complete', id: 'REQ-001', result: 'pass', note: 'n', kind: 'test', independent: true },
        fakeExec(dir),
      ) as { ok: boolean; summary: string; details: string };

      expect(wire.ok).toBe(true);
      const data = JSON.parse(wire.details) as Record<string, unknown>;
      expect(data.changed).toBe(false);
      expect(data.output).toBe(text);
      expect(wire.summary).toContain('重放 no-op');

      const argv = (write.mock.calls[0] as unknown[])[0] as string[];
      expect(argv).toContain('--json');
      expect(argv).toContain('--result');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // ═══ v1.8.0 / REQ-077 B4：无 flag 收口不得在适配器层被写成显式自审 ═══
  it('independent 缺省 → argv 两个旗标都不传；true → --independent；false → --self', async () => {
    const dir = makeWorkspace();
    try {
      const run = async (extra: Record<string, unknown>): Promise<string[]> => {
        const write = vi.fn(async () => ({
          ok: true, text: JSON.stringify({ schemaVersion: 1, id: 'REQ-001', from: 'in_progress', to: 'done', status: 'done' }), durationMs: 1,
        }));
        const tools = feelReqOf({ cwd: dir, write });
        await tools.execute({ action: 'complete', id: 'REQ-001', result: 'pass', note: 'n', ...extra }, fakeExec(dir));
        return (write.mock.calls[0] as unknown[])[0] as string[];
      };
      const absent = await run({});
      expect(absent).not.toContain('--independent');
      expect(absent).not.toContain('--self');
      expect(await run({ independent: true })).toContain('--independent');
      const self = await run({ independent: false });
      expect(self).toContain('--self');
      expect(self).not.toContain('--independent');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('--command 透传到 CLI argv（不送 --result）', async () => {
    const dir = makeWorkspace();
    try {
      const write = vi.fn(async () => ({
        ok: true, text: JSON.stringify({ schemaVersion: 1, id: 'REQ-001', from: 'in_progress', to: 'done', status: 'done' }), durationMs: 1,
      }));
      const tools = feelReqOf({ cwd: dir, write });

      const wire = await tools.execute(
        { action: 'complete', id: 'REQ-001', command: 'node -v', note: 'n', kind: 'test', independent: true },
        fakeExec(dir),
      ) as { ok: boolean; details: string };

      expect(wire.ok).toBe(true);
      const argv = (write.mock.calls[0] as unknown[])[0] as string[];
      expect(argv).toContain('--command');
      expect(argv[argv.indexOf('--command') + 1]).toBe('node -v');
      expect(argv).not.toContain('--result');
      const data = JSON.parse(wire.details) as Record<string, unknown>;
      expect(data.output).toContain('"status":"done"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
