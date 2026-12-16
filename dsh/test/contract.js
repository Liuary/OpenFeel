/**
 * OpenFeel × DSH 适配器 — DSH 契约一致性验证
 *
 * 用 **DSH 真实的** `assertSupportedJsonSchema` 校验适配器产出的工具定义。
 *
 * 为什么必须单独测：本插件直接调用 `ctx.tools.register()`（不经 `defineTool`），
 * 注册表既不编译也不校验 `parameters`，而 `output.schema` 只按**裸 JSON Schema**
 * 校验。因此两道约束都必须在交给注册表前满足，否则插件**加载即失败**：
 *
 * 1. `parameters` 与 `output.schema` 都必须落在 `assertSupportedJsonSchema`
 *    接受的子集内（无属性级 `required`、`type` 只能是具体类型）。
 * 2. 任何节点都必须有具体 `type`（或 `oneOf`）——无类型节点会被 provider
 *    桥接层转成 `type: null`，API 随后拒绝整个工具。
 *
 * 依赖：DSH 运行时包（从宿主 asar 提取）。缺失时跳过并说明。
 *
 * 用法：node test/contract.js [<@deepseek-ai 目录>]
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { FeelCli } from '../lib/adapters/cli.js';
import { compactStatusSnapshot, createTools } from '../lib/tools/index.js';
import { assertRealGuardUntouched, installIsolatedGuardEnv, snapshotRealGuardState } from './guard-isolation.js';

/** 默认的 DSH 包目录（宿主 asar 提取位置）。 */
const DEFAULT_DSH_MODULES = join(process.env.TEMP ?? '/tmp', 'dsh-asar', 'dsh', 'node_modules', '@deepseek-ai');

let passed = 0;
let failed = 0;
/** @type {string[]} */
const failures = [];

/**
 * @param {string} name
 * @param {() => any} fn
 */
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    process.stdout.write(`  ✓ ${name}\n`);
  } catch (error) {
    failed += 1;
    const message = error instanceof Error ? error.message : String(error);
    failures.push(`${name}: ${message}`);
    process.stdout.write(`  ✗ ${name}\n      ${message.split('\n').join('\n      ')}\n`);
  }
}

/**
 * @param {unknown} condition
 * @param {string} message
 */
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/**
 * 递归收集「既无 type 也无 oneOf」的 schema 节点。
 *
 * 这类节点正是线上报错 `got 'type: null'` 的来源。
 *
 * @param {any} node
 * @param {string} path
 * @returns {string[]}
 */
function collectTypeless(node, path) {
  /** @type {string[]} */
  const out = [];
  if (typeof node !== 'object' || node === null) return out;
  if (!Object.hasOwn(node, 'type') && !Object.hasOwn(node, 'oneOf')) out.push(path);
  if (Object.hasOwn(node, 'properties') && typeof node.properties === 'object' && node.properties !== null) {
    for (const [key, child] of Object.entries(node.properties)) {
      out.push(...collectTypeless(child, `${path}.properties.${key}`));
    }
  }
  if (Object.hasOwn(node, 'items')) out.push(...collectTypeless(node.items, `${path}.items`));
  if (Array.isArray(node.oneOf)) {
    node.oneOf.forEach((child, index) => out.push(...collectTypeless(child, `${path}.oneOf[${index}]`)));
  }
  return out;
}

async function main() {
  // v1.5.12 / stage-127 §3-B：先把 guard 状态与宿主 marker 指到临时目录，绝不可改写真实状态。
  const iso = installIsolatedGuardEnv();
  const realGuardBefore = snapshotRealGuardState();
  const dshModules = process.argv[2] ?? DEFAULT_DSH_MODULES;
  const toolsEntry = join(dshModules, 'dsh-tools', 'lib', 'index.js');

  process.stdout.write('\nOpenFeel × DSH — 契约一致性验证\n');
  process.stdout.write('='.repeat(60) + '\n\n');

  if (!existsSync(toolsEntry)) {
    process.stdout.write(`跳过：未找到 DSH 运行时包（${toolsEntry}）。\n`);
    process.stdout.write('先提取宿主 asar，或把 @deepseek-ai 目录作为第一个参数传入。\n');
    return;
  }

  process.stdout.write(`DSH 运行时：${dshModules}\n\n`);

  const { assertSupportedJsonSchema, validateJsonSchemaValue } = await import(pathToFileURL(toolsEntry).href);
  assert(typeof assertSupportedJsonSchema === 'function', '未能从 dsh-tools 载入 assertSupportedJsonSchema');

  const cli = new FeelCli({});
  const tools = createTools({ cli });
  assert(tools.length > 0, '工具集为空');

  process.stdout.write('[1] 工具名与唯一性\n');
  await check('工具名唯一', () => {
    const names = new Set();
    for (const tool of tools) {
      assert(!names.has(tool.name), `重复工具名 ${tool.name}`);
      names.add(tool.name);
    }
  });
  await check('不占用 DSH 保留名 run_code', () => {
    for (const tool of tools) assert(tool.name !== 'run_code', '工具名不得为 run_code');
  });
  await check('工具名合法（小写 + 数字 + 下划线）', () => {
    for (const tool of tools) assert(/^[a-z][a-z0-9_]*$/.test(tool.name), `非法工具名 ${tool.name}`);
  });
  await check('工具数量符合设计（15）', () => {
    assert(tools.length === 15, `期望 15 个工具，实际 ${tools.length}`);
  });

  process.stdout.write('\n[2] parameters 落在 DSH 强制 schema 子集内\n');
  for (const tool of tools) {
    await check(`${tool.name} parameters 合法`, () => {
      assertSupportedJsonSchema(tool.parameters);
      assert(tool.parameters.type === 'object', `parameters 根类型应为 object，实际 ${tool.parameters.type}`);
    });
  }
  await check('parameters 不含无类型节点', () => {
    for (const tool of tools) {
      const offenders = collectTypeless(tool.parameters, 'parameters');
      assert(offenders.length === 0, `${tool.name} 存在无 type 的参数节点: ${offenders.join(', ')}`);
    }
  });
  await check('参数不带属性级 required（子集不允许）', () => {
    for (const tool of tools) {
      for (const [key, spec] of Object.entries(tool.parameters.properties ?? {})) {
        assert(!Object.hasOwn(spec, 'required'), `${tool.name}.${key} 仍带属性级 required`);
      }
    }
  });

  process.stdout.write('\n[3] output.schema 落在 DSH 强制 schema 子集内\n');
  for (const tool of tools) {
    await check(`${tool.name} output.schema 合法`, () => {
      assert(tool.output !== undefined, '缺少 output');
      assert(typeof tool.output.render === 'function', '缺少 output.render');
      assertSupportedJsonSchema(tool.output.schema);
    });
  }
  await check('output.schema 不含无类型节点（防 provider 转 type:null）', () => {
    for (const tool of tools) {
      const offenders = collectTypeless(tool.output.schema, 'schema');
      assert(
        offenders.length === 0,
        `${tool.name} 存在无 type 的节点（会被 provider 桥接为 type:null）: ${offenders.join(', ')}`,
      );
    }
  });

  process.stdout.write('\n[4] 参数契约自洽\n');
  await check('每个工具都有必填参数', () => {
    for (const tool of tools) {
      const required = tool.parameters.required ?? [];
      assert(required.length > 0, `${tool.name} 没有任何必填参数（模型无法判断调用契约）`);
    }
  });
  await check('required 只引用已声明属性', () => {
    for (const tool of tools) {
      const props = new Set(Object.keys(tool.parameters.properties ?? {}));
      for (const key of tool.parameters.required ?? []) {
        assert(props.has(key), `${tool.name}.required 指向未声明属性 ${key}`);
      }
    }
  });
  await check('枚举参数 enum 非空且去重', () => {
    for (const tool of tools) {
      for (const [key, spec] of Object.entries(tool.parameters.properties ?? {})) {
        if (spec.enum === undefined) continue;
        assert(Array.isArray(spec.enum), `${tool.name}.${key} enum 非数组`);
        assert(spec.enum.length > 0, `${tool.name}.${key} enum 为空`);
        assert(new Set(spec.enum).size === spec.enum.length, `${tool.name}.${key} enum 有重复值`);
      }
    }
  });
  await check('描述非空且不含占位', () => {
    for (const tool of tools) {
      assert(typeof tool.description === 'string' && tool.description.trim() !== '', `${tool.name} 缺少描述`);
      assert(!tool.description.includes('TODO'), `${tool.name} 描述含 TODO`);
      for (const [key, spec] of Object.entries(tool.parameters.properties ?? {})) {
        assert(typeof spec.description === 'string' && spec.description.trim() !== '', `${tool.name}.${key} 缺少描述`);
      }
    }
  });

  process.stdout.write('\n[5] 渲染函数可执行\n');
  await check('renderEnvelope 输出文本块（wire 形态）', () => {
    for (const tool of tools) {
      const blocks = tool.output.render({}, {
        ok: true,
        action: 'test',
        summary: '摘要',
        details: JSON.stringify({ a: 1 }),
        next: { tool: 'feel_status', arguments: '{}', why: '因为' },
      });
      assert(Array.isArray(blocks) && blocks.length === 1, `${tool.name} render 应返回单文本块`);
      assert(blocks[0].type === 'text', `${tool.name} render 块类型应为 text`);
      assert(blocks[0].text.includes('摘要'), `${tool.name} render 应含 summary`);
      assert(blocks[0].text.includes('下一步建议'), `${tool.name} render 应含下一步`);
      assert(blocks[0].text.includes('{"a":1}'), `${tool.name} render 应含 details 内容`);
    }
  });
  await check('renderEnvelope 处理失败与空 details', () => {
    for (const tool of tools) {
      const blocks = tool.output.render({}, { ok: false, action: 'x', summary: '失败' });
      assert(blocks[0].text.includes('FAIL'), `${tool.name} 应标记 FAIL`);
      assert(!blocks[0].text.includes('undefined'), `${tool.name} 不应打印 undefined`);
    }
  });

  process.stdout.write('\n[6] 参数校验器按契约接受/拒绝\n');
  await check('缺少必填参数被拒绝', () => {
    for (const tool of tools) {
      const required = tool.parameters.required ?? [];
      assert(required.length > 0, `${tool.name} 无必填参数`);
      const violations = validateJsonSchemaValue(tool.parameters, {}, '');
      assert(violations.length > 0, `${tool.name} 空参数应被拒绝（缺少 ${required.join('/')}）`);
    }
  });
  await check('提供必填参数后通过校验', () => {
    for (const tool of tools) {
      /** @type {Record<string, unknown>} */
      const valid = {};
      for (const key of tool.parameters.required ?? []) {
        const spec = tool.parameters.properties[key];
        if (spec.const !== undefined) valid[key] = spec.const;
        else if (Array.isArray(spec.enum)) valid[key] = spec.enum[0];
        else if (spec.type === 'string') valid[key] = 'x';
        else if (spec.type === 'boolean') valid[key] = true;
        else if (spec.type === 'integer') valid[key] = 1;
        else if (spec.type === 'array') valid[key] = ['x'];
        else valid[key] = 'x';
      }
      const violations = validateJsonSchemaValue(tool.parameters, valid, '');
      assert(violations.length === 0, `${tool.name} 合法参数被误拒：${violations.join('; ')}（输入 ${JSON.stringify(valid)}）`);
    }
  });
  await check('未知属性被拒绝（additionalProperties 行为正常）', () => {
    for (const tool of tools) {
      /** @type {Record<string, unknown>} */
      const valid = {};
      for (const key of tool.parameters.required ?? []) {
        const spec = tool.parameters.properties[key];
        if (spec.const !== undefined) valid[key] = spec.const;
        else if (Array.isArray(spec.enum)) valid[key] = spec.enum[0];
        else if (spec.type === 'string') valid[key] = 'x';
        else if (spec.type === 'boolean') valid[key] = true;
        else if (spec.type === 'integer') valid[key] = 1;
        else if (spec.type === 'array') valid[key] = ['x'];
        else valid[key] = 'x';
      }
      valid.__unknown__ = 1;
      const violations = validateJsonSchemaValue(tool.parameters, valid, '');
      // 不强制工具关闭 additionalProperties，但若关闭则必须真的拒绝。
      if (tool.parameters.additionalProperties === false) {
        assert(violations.length > 0, `${tool.name} 关闭了 additionalProperties 却接受未知属性`);
      }
    }
  });

  await check('feel_status 默认 compact：去转移表 / 交接全文 / 观测副本', () => {
    /** 代表真实快照形态的最小样本（含会被 compact 丢弃的三块冗余）。 */
    const sample = {
      schemaVersion: 1,
      project: { root: '/tmp/p', initialized: true },
      pipeline: { phase: 'active', currentStage: 'v1.0.0-stage-01', activeStageCount: 1, doneStageCount: 0, totalStages: 1 },
      focus: {
        stage: 'v1.0.0-stage-01', phase: 'exec_running', phaseLabel: '执行中', status: 'planned', deps: [],
        workflowMode: 'fast', reviewTier: 'lean', effectiveReviewTier: 'full',
        legalNextPhases: ['review_pending'], suggestedCommand: 'openfeel flow advance --stage v1.0.0-stage-01 --to review_pending',
        responsibleAgent: 'openfeel-executor', guards: [], blockingReviews: [],
      },
      mode: {
        current: 'fast', source: 'status.md', skippedPhases: ['scheme_pending'],
        transitionsByMode: { full: { plan_pending: ['plan_review'] }, fast: {}, general: {} },
      },
      stages: [],
      statusSync: { due: false, lastSync: 'x', intervalMinutes: 30 },
      workflowGate: { required: false },
      // v1.5.17：feel_mode 顶层键（compact 档必须保留）
      feelMode: { value: 'disabled', source: 'config.yaml' },
      preflight: { ok: true, at: 'x', ageMs: 5, mode: 'warn' },
      recovery: {
        stage: null, phase: null, requirement: null, lastTransition: null, lastError: null,
        handoff: '## 公共交接区（大段全文）', hasDevLast: true, nextAction: null,
      },
      observability: { schemaVersion: 1, summary: 'x' },
      revision: 3,
      snapshotAt: 'x',
      stale: false,
    };
    const compact = compactStatusSnapshot(sample);
    assert(compact.mode.transitionsByMode === undefined, 'compact 不应含 mode.transitionsByMode');
    assert(compact.recovery.handoff === undefined, 'compact 不应含 recovery.handoff 全文');
    assert(compact.observability === undefined, 'compact 不应含 observability 副本');
    assert(compact.focus.legalNextPhases[0] === 'review_pending', 'compact 必须保留 legalNextPhases');
    assert(compact.mode.current === 'fast' && compact.mode.source === 'status.md', 'compact 必须保留 mode.current/source');
    assert(compact.recovery.hasDevLast === true, 'compact 必须保留 hasDevLast');
    assert(compact.preflight.ok === true, 'compact 必须保留 preflight');
    assert(compact.revision === 3 && compact.stale === false, 'compact 必须保留 revision/stale');
    assert(compact.requirements === undefined, 'compact 未请求需求时不应含 requirements');
    // v1.5.17：feel_mode（value + source）必须进 compact 档
    assert(
      compact.feelMode && compact.feelMode.value === 'disabled' && compact.feelMode.source === 'config.yaml',
      'compact 必须保留 feelMode（value/source）',
    );
    assert(compactStatusSnapshot({}).feelMode === null, '缺 feelMode 时应显式 null（形状稳定）');
    // v1.6.0 / T10：动作型 next 进 compact 档（缺省 null 保持形状稳定）
    assert(compact.nextAction === null, 'compact 缺 nextAction 时应显式 null');
    const withAction = compactStatusSnapshot({ ...sample, nextAction: { kind: 'idle', tool: null, reason: 'x' } });
    assert(withAction.nextAction.kind === 'idle', 'compact 必须保留 nextAction（动作型 next）');
  });

  await check('feel_status 暴露 detail=compact|full 开关', () => {
    const status = tools.find((tool) => tool.name === 'feel_status');
    assert(status, '缺少 feel_status 工具');
    const detail = status.parameters.properties.detail;
    assert(detail && detail.type === 'string' && Array.isArray(detail.enum), 'detail 参数 schema 缺失');
    assert(detail.enum.includes('compact') && detail.enum.includes('full'), 'detail 枚举应为 compact|full');
  });

  await check('v1.5.8 / REQ-027：review / verify 新 action 与参数枚举合法', () => {
    const reqTool = tools.find((tool) => tool.name === 'feel_req');
    assert(reqTool, '缺少 feel_req 工具');
    const reqActions = reqTool.parameters.properties.action.enum;
    for (const action of ['review', 'verify']) {
      assert(reqActions.includes(action), `feel_req.action 缺枚举值 ${action}`);
    }
    for (const [key, allowed] of [
      ['result', ['pass', 'fail']],
      ['kind', ['test', 'manual', 'build']],
    ]) {
      const spec = reqTool.parameters.properties[key];
      assert(spec && Array.isArray(spec.enum), `feel_req.${key} 应为枚举参数`);
      assert(JSON.stringify(spec.enum) === JSON.stringify(allowed), `feel_req.${key} 枚举应为 ${allowed.join('|')}`);
    }
    for (const key of ['by', 'note', 'evidence']) {
      assert(reqTool.parameters.properties[key]?.type === 'string', `feel_req.${key} 应为 string`);
    }
    assert(reqTool.parameters.properties.independent?.type === 'boolean', 'feel_req.independent 应为 boolean');

    const stageTool = tools.find((tool) => tool.name === 'feel_stage');
    assert(stageTool, '缺少 feel_stage 工具');
    assert(stageTool.parameters.properties.action.enum.includes('verify'), 'feel_stage.action 缺枚举值 verify');
    assert(JSON.stringify(stageTool.parameters.properties.kind.enum) === JSON.stringify(['test', 'manual', 'build']), 'feel_stage.kind 枚举非法');
    assert(stageTool.parameters.properties.result.enum.includes('pass'), 'feel_stage.result 缺 pass');
  });

  await check('v1.5.8 / REQ-030：发布门 / 顺延 / 归档软门参数合法', () => {
    const reqTool = tools.find((tool) => tool.name === 'feel_req');
    assert(reqTool, '缺少 feel_req 工具');
    const reqActions = reqTool.parameters.properties.action.enum;
    for (const action of ['release-check', 'rollover']) {
      assert(reqActions.includes(action), `feel_req.action 缺枚举值 ${action}`);
    }
    for (const key of ['version', 'from', 'to']) {
      assert(reqTool.parameters.properties[key]?.type === 'string', `feel_req.${key} 应为 string`);
    }
    for (const key of ['all', 'include_archived']) {
      assert(reqTool.parameters.properties[key]?.type === 'boolean', `feel_req.${key} 应为 boolean`);
    }
    assert(/release-check/.test(reqTool.description ?? ''), 'feel_req.description 应提到 release-check');
    const archiveTool = tools.find((tool) => tool.name === 'feel_archive');
    assert(archiveTool, '缺少 feel_archive 工具');
    assert(archiveTool.parameters.properties.allow_unfinished?.type === 'boolean', 'feel_archive.allow_unfinished 应为 boolean');
    assert(/allow_unfinished/.test(archiveTool.description ?? ''), 'feel_archive.description 应提到 allow_unfinished');
  });

  await check('v1.6.7 / REQ-078：feel_archive 扩 delete（工具数仍 15）', () => {
    const archiveTool = tools.find((tool) => tool.name === 'feel_archive');
    assert(archiveTool, '缺少 feel_archive 工具');
    const actions = archiveTool.parameters.properties.action.enum;
    for (const action of ['list', 'show', 'create', 'delete', 'stage_summary']) {
      assert(actions.includes(action), `feel_archive.action 缺枚举值 ${action}`);
    }
    assert(archiveTool.parameters.properties.version?.type === 'string', 'feel_archive.version 应为 string');
    assert(archiveTool.parameters.properties.dry_run?.type === 'boolean', 'feel_archive.dry_run 应为 boolean');
    assert(archiveTool.parameters.properties.force?.type === 'boolean', 'feel_archive.force 应为 boolean');
    assert(archiveTool.parameters.properties.confirm?.type === 'boolean', 'feel_archive.confirm 应为 boolean（破坏性确认，工具层自动传 --confirm <version>）');
    assert(/action=delete/.test(archiveTool.description ?? ''), 'feel_archive.description 应提到 action=delete');
    // 只扩 action 与参数，**不新增工具**（工具数仍 15）
    assert(tools.length === 15, `工具数应保持 15，实际 ${tools.length}`);
  });

  await check('REQ-087：feel_archive 扩 merge（工具数仍 15）', () => {
    const archiveTool = tools.find((tool) => tool.name === 'feel_archive');
    assert(archiveTool, '缺少 feel_archive 工具');
    const actions = archiveTool.parameters.properties.action.enum;
    assert(actions.includes('merge'), 'feel_archive.action 缺枚举值 merge');
    assert(
      archiveTool.parameters.properties.from?.type === 'array'
        && archiveTool.parameters.properties.from?.items?.type === 'string',
      'feel_archive.from 应为 array<string>',
    );
    assert(archiveTool.parameters.properties.into?.type === 'string', 'feel_archive.into 应为 string');
    assert(/action=merge/.test(archiveTool.description ?? ''), 'feel_archive.description 应提到 action=merge');
    // 只扩 action 与参数，**不新增工具**（工具数仍 15）
    assert(tools.length === 15, `工具数应保持 15，实际 ${tools.length}`);
  });

  await check('v1.6.0 / REQ-055+REQ-059：feel_dev 与 feel_req action=body 参数合法', () => {
    const devTool = tools.find((tool) => tool.name === 'feel_dev');
    assert(devTool, '缺少 feel_dev 工具');
    assert(
      JSON.stringify(devTool.parameters.properties.action.enum) === JSON.stringify(['sync', 'status']),
      'feel_dev.action 枚举应为 sync|status',
    );
    assert(devTool.parameters.properties.project?.type === 'string', 'feel_dev.project 应为 string');
    assert(/dev sync|dev status/.test(devTool.description ?? ''), 'feel_dev.description 应提到 dev sync / dev status');
    assert(/wrote\[\]/.test(devTool.description ?? ''), 'feel_dev.description 应写明返回形状（含 wrote[]）');

    const reqTool = tools.find((tool) => tool.name === 'feel_req');
    assert(reqTool, '缺少 feel_req 工具');
    const reqActions = reqTool.parameters.properties.action.enum;
    assert(reqActions.includes('body'), 'feel_req.action 缺枚举值 body');
    for (const key of ['section', 'text', 'file']) {
      assert(reqTool.parameters.properties[key]?.type === 'string', `feel_req.${key} 应为 string`);
    }
    for (const key of ['append', 'replace']) {
      assert(reqTool.parameters.properties[key]?.type === 'boolean', `feel_req.${key} 应为 boolean`);
    }
    assert(/feel_req action=body/.test(reqTool.description ?? ''), 'feel_req.description 应提到 action=body');

    // v1.6.0-stage-132 / T13：`add` 一步写正文小节（CLI `req add --summary/--problem/--goal/--acceptance/--plan`）。
    // 正文门要求 `## 摘要` 与 `## 目标与验收` 都写实，五个参数必须都是可选的 string。
    for (const key of ['summary', 'problem', 'goal', 'acceptance', 'plan']) {
      assert(reqTool.parameters.properties[key]?.type === 'string', `feel_req.${key} 应为 string`);
      assert(!(reqTool.parameters.required ?? []).includes(key), `feel_req.${key} 不应是必填`);
    }
    assert(/add 时写入正文/.test(reqTool.parameters.properties.summary?.description ?? ''), 'feel_req.summary 的说明应点明 add 时写正文');
    assert(/summary/.test(reqTool.description ?? ''), 'feel_req.description 应提到 add 的 summary 参数');
  });

  await check('v1.6.9 / REQ-083：feel_req action=plan 参数合法（工具数仍 15）', () => {
    const reqTool = tools.find((tool) => tool.name === 'feel_req');
    assert(reqTool, '缺少 feel_req 工具');
    const actions = reqTool.parameters.properties.action.enum;
    assert(actions.includes('plan'), 'feel_req.action 缺枚举值 plan');
    assert(reqTool.parameters.properties.force?.type === 'boolean', 'feel_req.force 应为 boolean');
    assert(reqTool.parameters.properties.text?.type === 'string', 'feel_req.text 应为 string');
    assert(reqTool.parameters.properties.file?.type === 'string', 'feel_req.file 应为 string');
    assert(/action=plan| plan /.test(reqTool.description ?? ''), 'feel_req.description 应提到 action=plan');
    assert(
      !(reqTool.parameters.required ?? []).includes('force'),
      'feel_req.force 不应是必填',
    );
    // 只扩 action 与参数，**不新增工具**（工具数仍 15）
    assert(tools.length === 15, `工具数应保持 15，实际 ${tools.length}`);
  });

  await check('v1.6.0 / REQ-057：compact 快照保留 dispatch 段（含 records）', () => {
    const compact = compactStatusSnapshot({
      focus: {},
      dispatch: { required: true, total: 2, sincePhase: 1, missingRoles: [], records: [{ dispatchId: 'd-0001' }] },
    });
    assert(compact.dispatch?.required === true, 'compact.dispatch 缺失或 required 不为 true');
    assert(compact.dispatch.total === 2 && compact.dispatch.sincePhase === 1, 'compact.dispatch 计数被裁剪');
    assert(Array.isArray(compact.dispatch.records) && compact.dispatch.records.length === 1, 'compact.dispatch.records 应保留');
  });

  await check('v1.6.1 / REQ-066：feel_dispatch finish 与 feel_verify adherence（action 不是新工具）', () => {
    const dispatchTool = tools.find((tool) => tool.name === 'feel_dispatch');
    assert(dispatchTool, '缺少 feel_dispatch 工具');
    assert(
      JSON.stringify(dispatchTool.parameters.properties.action.enum) === JSON.stringify(['record', 'finish', 'list']),
      'feel_dispatch.action 枚举应为 record|finish|list',
    );
    for (const key of ['dispatch_id', 'summary']) {
      assert(dispatchTool.parameters.properties[key]?.type === 'string', `feel_dispatch.${key} 应为 string`);
    }
    assert(
      JSON.stringify(dispatchTool.parameters.properties.status.enum) === JSON.stringify(['done', 'failed']),
      'feel_dispatch.status 枚举应为 done|failed',
    );
    assert(dispatchTool.parameters.properties.artifacts?.type === 'array', 'feel_dispatch.artifacts 应为 array');
    assert(/action=finish/.test(dispatchTool.description ?? ''), 'feel_dispatch.description 应提到 action=finish');

    const verifyTool = tools.find((tool) => tool.name === 'feel_verify');
    assert(verifyTool, '缺少 feel_verify 工具');
    assert(
      verifyTool.parameters.properties.action.enum.includes('adherence'),
      'feel_verify.action 缺枚举值 adherence（出口约定：不新增 CLI 子命令 / 不新增工具）',
    );
    // finish / adherence 都是 action，不是新工具：计数锁不放宽
    assert(tools.length === 15, `工具数应保持 15，实际 ${tools.length}`);
  });

  await check('v1.6.5 / REQ-073：feel_verify config_unset 只扩 action（工具数仍 15）', () => {
    const verifyTool = tools.find((tool) => tool.name === 'feel_verify');
    assert(verifyTool, '缺少 feel_verify 工具');
    assert(
      verifyTool.parameters.properties.action.enum.includes('config_unset'),
      'feel_verify.action 缺枚举值 config_unset（出口约定：不新增工具 / 不新增 CLI 子命令）',
    );
    assert(/config_unset/.test(verifyTool.description ?? ''), 'feel_verify.description 应提到 config_unset');
    assert(tools.length === 15, `工具数应保持 15，实际 ${tools.length}`);
  });

  // v1.5.12 / stage-127 §3-B（V4）：真实 guard 状态未被本测试改写。
  await check('guard 测试隔离：真实 marker 与全局目录未被改写（V4）', () => {
    const verdict = assertRealGuardUntouched(realGuardBefore, iso);
    assert(verdict === 'PASS' || verdict === 'skip: host-active', `未知判定：${verdict}`);
    if (verdict !== 'PASS') process.stdout.write(`    (${verdict})\n`);
  });

  process.stdout.write('\n' + '='.repeat(60) + '\n');
  process.stdout.write(`通过 ${passed} / ${passed + failed}\n`);
  if (failed > 0) {
    process.stdout.write(`\n失败项：\n${failures.map((item) => `  - ${item}`).join('\n')}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write('全部通过：工具定义与 DSH 契约一致。\n');
  }
}

main().catch((error) => {
  console.error('\n契约验证崩溃：', error);
  process.exitCode = 1;
});
