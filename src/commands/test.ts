/**
 * test 命令（v1.8.0 / REQ-077 B3b）— 影响面回归选择
 *
 * `openfeel test plan [--since <ref>] [--files a,b] [--json]`：
 * 把 diff 路径集按 `.openfeel/impact.yaml` 映射成应跑的测试命令并集。
 * 只读；**恒 exit 0**（映射缺失 / 无命中 / 空 diff 都是合法结果，兜底信息走 `fallbackFull`）。
 *
 * 出口 #53（`--json`）：5 键固定序 `schemaVersion,changedFiles,commands,fallbackFull,source`。
 * 不做 diff 哈希缓存（缓存会制造假绿，REQ-077 计划明确拒绝）。
 */
import { spawnSync } from 'node:child_process';
import { Command } from 'commander';

import { getCliLang, t } from '../core/i18n.js';
import {
  FALLBACK_COMMAND,
  IMPACT_MAP_REL_PATH,
  computeAffected,
  loadImpactMap,
  type ImpactPlan,
} from '../core/test-impact.js';
import { emitJson, withSchemaVersion } from './shared/json-output.js';

/** `test plan` 选项（commander 解析结果）。 */
interface TestPlanOptions {
  since?: string;
  files?: string;
  json?: boolean;
}

/**
 * 读取 git diff 的改动文件集。
 *
 * `git diff --name-only <ref>` 覆盖「工作区（含暂存）相对 ref」的差异；未跟踪文件不在内
 * （要带未跟踪文件请用 `--files`）。git 不可用 / 非仓库 / ref 非法 → 返回原因，由调用方兜底。
 *
 * @param cwd 项目根
 * @param ref 基线 ref（空 → HEAD）
 * @returns 成功文件集，或失败原因
 */
function readGitDiff(cwd: string, ref: string): { ok: true; files: string[] } | { ok: false; reason: string } {
  const target = ref.trim() === '' ? 'HEAD' : ref.trim();
  const result = spawnSync('git', ['diff', '--name-only', target], {
    cwd,
    encoding: 'utf-8',
    windowsHide: true,
    timeout: 30_000,
  });
  if (result.error !== undefined) {
    return { ok: false, reason: result.error.message };
  }
  if (result.status !== 0) {
    const stderr = (result.stderr ?? '').trim().split(/\r?\n/)[0] ?? '';
    return { ok: false, reason: `git diff --name-only ${target} 退出码 ${String(result.status)}${stderr === '' ? '' : `：${stderr}`}` };
  }
  return { ok: true, files: (result.stdout ?? '').split(/\r?\n/).filter((line) => line.trim() !== '') };
}

/**
 * 构造最终结论；git 读取失败时直接兜底全量（读不到 diff 就不能假装「没改动」）。
 *
 * @param projectPath 项目根
 * @param files 显式路径集（给了就不跑 git）
 * @param since 基线 ref
 * @returns 出口 #53 的结论 + 可解释的辅助信息
 */
function planFor(projectPath: string, files: string[] | null, since: string): {
  plan: ImpactPlan;
  mapLoaded: boolean;
  mapReason: string;
  gitFailure: string | null;
} {
  const loaded = loadImpactMap(projectPath);
  let candidates = files;
  let gitFailure: string | null = null;
  if (candidates === null) {
    const diff = readGitDiff(projectPath, since);
    if (diff.ok) {
      candidates = diff.files;
    } else {
      gitFailure = diff.reason;
      candidates = [];
    }
  }
  const plan = gitFailure !== null
    ? {
      changedFiles: [],
      commands: [FALLBACK_COMMAND],
      fallbackFull: true,
      source: 'fallback' as const,
    }
    : computeAffected(candidates, loaded.ok ? loaded.map : null);
  return {
    plan,
    mapLoaded: loaded.ok,
    mapReason: loaded.ok ? '' : loaded.reason,
    gitFailure,
  };
}

export function registerTestCommand(program: Command): void {
  const test = program
    .command('test')
    .description('测试相关命令（影响面回归选择）');

  test
    .command('plan')
    .description('按影响面给出应跑的测试集（只读、恒 exit 0）')
    .option('--since <ref>', '基线 ref（缺省 HEAD；git diff --name-only <ref>）')
    .option('--files <list>', '直接给改动文件列表（逗号分隔；给了就跳过 git diff）')
    .option('--json', '以 JSON 输出 { schemaVersion, changedFiles, commands, fallbackFull, source }')
    .action((options: TestPlanOptions) => {
      const projectPath = process.cwd();
      const lang = getCliLang(projectPath);
      const explicitFiles = typeof options.files === 'string' && options.files.trim() !== ''
        ? options.files.split(/[,\n]+/)
        : null;
      const { plan, mapLoaded, mapReason, gitFailure } = planFor(
        projectPath,
        explicitFiles,
        typeof options.since === 'string' ? options.since : 'HEAD',
      );

      if (options.json === true) {
        // 出口 #53：5 键固定序（schemaVersion 恒首键）。只增不改：既有出口零变化。
        emitJson(withSchemaVersion({
          changedFiles: plan.changedFiles,
          commands: plan.commands,
          fallbackFull: plan.fallbackFull,
          source: plan.source,
        }));
        return;
      }

      // 人类输出：命令一行一条，可直接复制执行。
      if (gitFailure !== null) {
        console.log(t('test.plan.gitFailedTmpl', lang, { reason: gitFailure }));
      }
      if (plan.fallbackFull) {
        if (!mapLoaded) {
          console.log(t('test.plan.noMapTmpl', lang, { path: IMPACT_MAP_REL_PATH, reason: mapReason }));
        }
        console.log(t('test.plan.fallbackTmpl', lang));
      } else if (plan.changedFiles.length === 0) {
        console.log(t('test.plan.emptyTmpl', lang));
      } else {
        console.log(t('test.plan.changedTmpl', lang, {
          count: String(plan.changedFiles.length),
          source: plan.source,
        }));
        console.log(t('test.plan.commandsTmpl', lang));
      }
      for (const command of plan.commands) console.log(command);
    });
}
