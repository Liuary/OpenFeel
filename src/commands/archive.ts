/**
 * archive 命令注册
 * openfeel archive <stage>  — 阶段归档（openfeel-archiver 操作）
 * openfeel archive delete <version> — 版本分片删除（v1.6.7 / REQ-078；误归档清理）
 */
import { Command } from 'commander';
import { archiveStage, ArchiveExistsError, InvalidSkillSlugError } from '../core/archive/merge.js';
import { join } from 'node:path';
import { t, getCliLang } from '../core/i18n.js';
import { withSchemaVersion, emitJson } from './shared/json-output.js';
import { failRefusal, failInternal, failCli, handleConcurrentConflict } from './shared/errors.js';
import { FlowManager, isFlowConcurrentError } from '../core/flow-manager.js';
import {
  addArchivedVersion,
  deleteArchiveFile,
  getArchiveFilePath,
  maxRequirementSeq,
  normalizeArchiveVersion,
  readArchiveFile,
  readArchiveShardStrict,
  removeArchivedVersion,
  writeArchiveFile,
} from '../core/flow-archive/archive-ops.js';
import { evaluateArchiveDelete, type ArchiveDeleteReason } from '../core/flow-archive/archive-delete.js';
import { mergeArchiveShards } from '../core/flow-archive/archive-merge.js';
import type { ArchiveFile } from '../core/flow-archive/archive-file.js';
import { raiseRequirementSeqFloor } from '../core/req/requirement-ops.js';

export function registerArchiveCommand(program: Command): void {
  const archiveCmd = program
    .command('archive')
    .description('归档指定阶段（汇总产出、生成摘要、提取知识、生成发布说明与 skill）')
    .argument('<stage>', '阶段名称（如 stage-06）')
    .option('--json', t('help.archive.json', getCliLang(process.cwd())))
    .option('--force', t('help.archive.force', getCliLang(process.cwd())))
    .option('--skill <slug>', t('help.archive.skill', getCliLang(process.cwd())))
    .action((stage: string, options: { json?: boolean; force?: boolean; skill?: string }) => {
      const lang = getCliLang(process.cwd());
      const asJson = options.json === true;
      try {
        const result = archiveStage(process.cwd(), stage, {
          force: options.force === true,
          ...(options.skill !== undefined ? { skill: options.skill } : {}),
        });

        if (!result) {
          // 业务拒绝（阶段不存在 / 未初始化）：JSON envelope ARCHIVE_FAILED / refusal / 1
          if (asJson) {
            failRefusal({
              code: 'ARCHIVE_FAILED',
              message: t('archive.errorArchiveFailedTmpl', lang, { stage }),
              detail: { stage },
            });
            return;
          }
          console.error(t('archive.errorArchiveFailedTmpl', lang, { stage }));
          process.exit(1);
        }

        const archivePath = join(process.cwd(), '.openfeel', 'log', `archive-${stage}.md`);
        if (asJson) {
          // 成功 6 键（D-97-03-05）：stage 为输入原值；archivePath 与人类输出同源
          // v1.5.8：`generated` 为**追加键**（既有 6 键键序/语义零改动）
          emitJson(withSchemaVersion({
            stage,
            archivePath,
            opsCount: result.opsCount,
            reviewsCount: result.reviewsCount,
            knowledgeExtracts: result.knowledgeExtracts,
            generated: result.generated,
          }));
          return;
        }

        // 输出归档结果
        console.log(t('archive.okTmpl', lang, { stage }));
        console.log(`  ${t('archive.opsCount', lang)}: ${result.opsCount}`);
        console.log(`  ${t('archive.reviewsCount', lang)}: ${result.reviewsCount}`);
        console.log(`  ${t('archive.completedRequirements', lang)}: ${result.generated.requirements.length > 0 ? result.generated.requirements.join(', ') : t('archive.noneLabel', lang)}`);

        // 输出知识提取列表（如有）
        if (result.knowledgeExtracts.length > 0) {
          console.log(`  ${t('archive.knowledgeExtracts', lang)}:`);
          for (const entry of result.knowledgeExtracts) {
            console.log(`    - ${entry}`);
          }
        }

        // 输出归档文件路径
        console.log(`  ${t('archive.archivePath', lang)}: ${archivePath}`);

        // v1.5.8 生成物：发布说明草稿 + 按 harness 生成的 skill
        if (result.generated.releaseNotes) {
          console.log(`  ${t('archive.releaseNotes', lang)}: ${result.generated.releaseNotes}`);
        }
        for (const skillPath of result.generated.skills) {
          console.log(`  ${t('archive.generatedSkill', lang)}: ${skillPath}`);
        }
        if (options.skill !== undefined && result.generated.skills.length === 0) {
          console.log(`  ${t('archive.skillSkippedTmpl', lang, { skill: options.skill })}`);
        }
      } catch (err) {
        // v1.5.8：非法 skill slug → 预期拒绝（零写盘；JSON envelope INVALID_ARGUMENT / 人类 stderr + exit 1）
        if (err instanceof InvalidSkillSlugError) {
          failRefusal({
            code: 'INVALID_ARGUMENT',
            message: t('archive.errorInvalidSkillTmpl', lang, { skill: err.skill }),
            detail: { stage, skill: err.skill },
          });
          return;
        }
        // A1：已有归档且未显式 --force → 预期拒绝（JSON envelope / 人类 stderr 单行 + exit 1）
        // archiveStage 的检查先于任何写盘，此分支保证零写盘
        if (err instanceof ArchiveExistsError) {
          failRefusal({
            code: 'ARCHIVE_EXISTS',
            message: t('archive.errorArchiveExistsTmpl', lang, { stage, path: err.archivePath }),
            detail: { stage, archivePath: err.archivePath },
          });
          return;
        }
        // 异常：JSON → INTERNAL_ERROR / internal / 3；人类保持既有 exit 1 文案
        if (asJson) {
          const msg = err instanceof Error ? err.message : String(err);
          failInternal(err, { stderrLines: [t('common.errorTmpl', lang, { msg })] });
          return;
        }
        console.error(t('common.errorTmpl', lang, { msg: err instanceof Error ? err.message : String(err) }));
        process.exit(1);
      }
    });

  // openfeel archive delete <version> — 版本分片删除（v1.6.7 / REQ-078）
  // 与 `flow archive <version>`（创建）对称：同路径单点、同归档锁、同 save() 原子写 + .bak。
  // 写序固定「先 save()（索引移除 + 审计落盘）后删分片」——反了会丢数据且留下无法自愈的索引残留。
  archiveCmd
    .command('delete <version>')
    .description(t('help.archive.delete', getCliLang(process.cwd())))
    .option('--dry-run', t('help.archive.delete.dryRun', getCliLang(process.cwd())))
    .option('--force', t('help.archive.delete.force', getCliLang(process.cwd())))
    .option('--confirm <version>', t('help.archive.delete.confirm', getCliLang(process.cwd())))
    .option('--json', t('help.archive.delete.json', getCliLang(process.cwd())))
    .action(function (
      this: Command,
      versionInput: string,
      options: { dryRun?: boolean; force?: boolean; confirm?: string; json?: boolean },
    ) {
      const projectPath = process.cwd();
      const lang = getCliLang(projectPath);
      // ⚠️ Commander 14 实测（REQ-078 计划 §决策 / 测试 13）：父子同名 `--json` / `--force`
      // 写在 `delete` 之后时由**父命令**消费，子命令 opts 里为 undefined →
      // 一律「子命令 === true || 父命令 === true」合并。`--confirm` / `--dry-run` 只声明在
      // 子命令上，直接读子命令 opts（不会被父命令吞掉）。
      const parentOpts = (this.parent?.opts() ?? {}) as { json?: boolean; force?: boolean };
      const asJson = options.json === true || parentOpts.json === true;
      const force = options.force === true || parentOpts.force === true;
      const dryRun = options.dryRun === true;

      // ① 版本归一（与 flow archive 同一函数；非法 → INVALID_ARGUMENT envelope + 零写盘）
      const version = normalizeArchiveVersion(versionInput);
      if (!version) {
        const message = t('flow.archive.invalidVersionTmpl', lang, { input: versionInput });
        failRefusal({
          code: 'INVALID_ARGUMENT',
          message,
          detail: { input: versionInput },
          stderrLines: [message],
        });
        return;
      }
      const filePath = getArchiveFilePath(projectPath, version);

      // ② 加载 flow.json（构造即 load；未初始化 → NO_INIT envelope + 零写盘）
      const mgr = new FlowManager(projectPath);
      if (!mgr.isLoaded()) {
        const message = t('common.errorNoInit', lang);
        failRefusal({
          code: 'NO_INIT',
          message,
          detail: { version },
          stderrLines: [message],
        });
        return;
      }

      // ③ 破坏性确认：`--confirm <version>` 取**版本回显字符串**（不是布尔开关）；
      //    dry-run 只读，免确认。
      if (!dryRun) {
        if (options.confirm === undefined) {
          const message = t('archive.delete.confirmRequiredTmpl', lang, { version });
          failRefusal({
            code: 'INVALID_ARGUMENT',
            message,
            detail: { version, confirm: null },
            stderrLines: [message],
          });
          return;
        }
        if (normalizeArchiveVersion(options.confirm) !== version) {
          const message = t('archive.delete.confirmMismatchTmpl', lang, { version, confirm: options.confirm });
          failRefusal({
            code: 'INVALID_ARGUMENT',
            message,
            detail: { version, confirm: options.confirm },
            stderrLines: [message],
          });
          return;
        }
      }

      // ④ 读分片 + 判定（纯函数；分片缺失/损坏 → NOT_FOUND，不做内容判定）
      const data = mgr.getData()!;
      const file = readArchiveFile(projectPath, version);
      const verdict = evaluateArchiveDelete(data, file, version, { force });

      // #54 单文档：成功 4 键固定序 `schemaVersion,version,removed,path`；
      // 拒绝时**末位**追加条件键 `reason`（对齐 #52 config unset 先例）。
      const emit = (removed: boolean, reason?: ArchiveDeleteReason): void => {
        emitJson(withSchemaVersion({
          version,
          removed,
          path: filePath,
          ...(reason === undefined ? {} : { reason }),
        }));
      };

      const rejectionLine = (reason: ArchiveDeleteReason): string => {
        switch (reason) {
          case 'ARCHIVE_NOT_FOUND':
            return t('archive.delete.notFoundTmpl', lang, { version, path: filePath });
          case 'ARCHIVE_STAGE_ACTIVE':
            return t('archive.delete.stageActiveTmpl', lang, { version });
          case 'ARCHIVE_STAGE_UNFINISHED':
            return t('archive.delete.stageUnfinishedTmpl', lang, { version });
          case 'ARCHIVE_BLOCKING_REVIEW':
            return t('archive.delete.blockingReviewTmpl', lang, { version });
          case 'requirements_present':
          default:
            return t('archive.delete.requirementsTmpl', lang, { version, n: String(verdict.requirements) });
        }
      };

      // ⑤ 拒绝：exit 1 且零写盘（置 process.exitCode 后返回，不 process.exit —— 防 Windows 管道截断）
      if (verdict.reason !== null) {
        if (asJson) {
          emit(false, verdict.reason);
        } else {
          console.error(rejectionLine(verdict.reason));
        }
        process.exitCode = 1;
        return;
      }

      // ⑥ dry-run：exit 0 + `removed:false` + 无 `reason`；不 save、不删分片、不 appendLog
      if (dryRun) {
        const stages = Object.keys(file?.stages ?? {}).length;
        const reviews = (file?.reviews ?? []).length;
        const log = (file?.log ?? []).length;
        if (asJson) {
          emit(false);
          return;
        }
        console.log(t('archive.delete.dryRunTmpl', lang, {
          version,
          stages: String(stages),
          reviews: String(reviews),
          log: String(log),
        }));
        return;
      }

      // ⑦ 写序：先索引 + 审计 + save()（原子写 + .bak），后删分片
      try {
        // 被删分片里的需求序号并入下限：删掉归档后这些 ID 不得被后续新建复用
        raiseRequirementSeqFloor(data, maxRequirementSeq(file?.requirements));
        removeArchivedVersion(data, version);
        mgr.appendLog({
          time: '',
          agent: 'cli',
          action: 'archive_delete',
          detail: { version, requirements: verdict.requirements },
        });
        mgr.save();
      } catch (err) {
        if (isFlowConcurrentError(err)) {
          handleConcurrentConflict(err, lang); // exit 2（分片仍在；重跑幂等收敛）
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        failInternal(err, { stderrLines: [t('common.errorTmpl', lang, { msg })] });
        return;
      }

      // ⑧ 分片删除（独立归档锁；失败时 flow.json 已收敛 → 报告并提示重跑收尾）
      try {
        deleteArchiveFile(projectPath, version);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const message = t('archive.delete.shardDeleteFailedTmpl', lang, { version, msg });
        failCli({
          code: 'ARCHIVE_WRITE_FAILED',
          message,
          detail: { version, error: msg },
          stderrLines: [message],
        });
        return;
      }

      if (asJson) {
        emit(true);
        return;
      }
      console.log(t('archive.delete.okTmpl', lang, { version }));
    });

  // openfeel archive merge <from...> --into <version> — 未发布分片并入目标分片（REQ-087）
  // 写序固定「先 save()（索引收敛 + 审计落盘）→ 写目标分片 → 删源分片」；拒绝一律零写盘。
  archiveCmd
    .command('merge <from...>')
    .description(t('help.archive.merge', getCliLang(process.cwd())))
    .option('--into <version>', t('help.archive.merge.into', getCliLang(process.cwd())))
    .option('--dry-run', t('help.archive.merge.dryRun', getCliLang(process.cwd())))
    .option('--json', t('help.archive.merge.json', getCliLang(process.cwd())))
    .action(function (
      this: Command,
      fromInputs: string[],
      options: { into?: string; dryRun?: boolean; json?: boolean },
    ) {
      const projectPath = process.cwd();
      const lang = getCliLang(projectPath);
      // 父子同名 `--json` 合并判定（同 delete：Commander 14 子命令之后的同名选项由父命令消费）
      const parentOpts = (this.parent?.opts() ?? {}) as { json?: boolean };
      const asJson = options.json === true || parentOpts.json === true;
      const dryRun = options.dryRun === true;

      // ① --into 必需（缺失/空 → INVALID_ARGUMENT）
      if (options.into === undefined || options.into.trim() === '') {
        const message = t('archive.merge.intoRequiredTmpl', lang);
        failRefusal({
          code: 'INVALID_ARGUMENT',
          message,
          detail: { field: 'into' },
          stderrLines: [message],
        });
        return;
      }
      // ② 版本归一（into 与每个 from；任一非法 → INVALID_ARGUMENT）
      const into = normalizeArchiveVersion(options.into);
      if (!into) {
        const message = t('flow.archive.invalidVersionTmpl', lang, { input: options.into });
        failRefusal({
          code: 'INVALID_ARGUMENT',
          message,
          detail: { field: 'into', input: options.into },
          stderrLines: [message],
        });
        return;
      }
      const rawFrom: string[] = [];
      for (const input of fromInputs) {
        const normalized = normalizeArchiveVersion(input);
        if (!normalized) {
          const message = t('flow.archive.invalidVersionTmpl', lang, { input });
          failRefusal({
            code: 'INVALID_ARGUMENT',
            message,
            detail: { field: 'from', input },
            stderrLines: [message],
          });
          return;
        }
        rawFrom.push(normalized);
      }
      // ③ from 按首次出现去重保序；含 into（from==into）→ INVALID_ARGUMENT
      const fromVersions: string[] = [];
      for (const version of rawFrom) {
        if (!fromVersions.includes(version)) {
          fromVersions.push(version);
        }
      }
      if (fromVersions.includes(into)) {
        const message = t('archive.merge.sameVersionTmpl', lang, { into, version: into });
        failRefusal({
          code: 'INVALID_ARGUMENT',
          message,
          detail: { field: 'from', into, version: into },
          stderrLines: [message],
        });
        return;
      }
      // ④ 加载 flow.json（未初始化 → NO_INIT）
      const mgr = new FlowManager(projectPath);
      if (!mgr.isLoaded()) {
        const message = t('common.errorNoInit', lang);
        failRefusal({
          code: 'NO_INIT',
          message,
          detail: { into },
          stderrLines: [message],
        });
        return;
      }
      // ⑤ 严格读分片（into → from CLI 顺序）：missing → ARCHIVE_NOT_FOUND；corrupt → ARCHIVE_SHARD_CORRUPT
      const shards: Array<{ version: string; role: 'into' | 'from'; file: ArchiveFile }> = [];
      const roles: Array<[string, 'into' | 'from']> = [[into, 'into']];
      for (const version of fromVersions) {
        roles.push([version, 'from']);
      }
      for (const [version, role] of roles) {
        const read = readArchiveShardStrict(projectPath, version);
        if (read.status === 'missing') {
          const message = t('archive.merge.notFoundTmpl', lang, { version, role });
          failRefusal({
            code: 'ARCHIVE_NOT_FOUND',
            message,
            detail: { version, role },
            stderrLines: [message],
          });
          return;
        }
        if (read.status === 'corrupt') {
          const message = t('archive.merge.corruptTmpl', lang, { version, role, issue: read.issue });
          failRefusal({
            code: 'ARCHIVE_SHARD_CORRUPT',
            message,
            detail: { version, role, issue: read.issue },
            stderrLines: [message],
          });
          return;
        }
        shards.push({ version, role, file: read.file });
      }
      // ⑥ 合并 + 冲突检测（stage / requirement / review → ARCHIVE_ID_CONFLICT）
      const targetShard = shards[0];
      const sourceShards = shards.slice(1).map((shard) => ({ version: shard.version, file: shard.file }));
      const merged = mergeArchiveShards({ into, target: targetShard.file, sources: sourceShards });
      if (!merged.ok) {
        const { kind, id, source, into: conflictInto } = merged.conflict;
        const message = t('archive.merge.conflictTmpl', lang, { kind, id, source, into: conflictInto });
        failRefusal({
          code: 'ARCHIVE_ID_CONFLICT',
          message,
          detail: { kind, id, source, into: conflictInto },
          stderrLines: [message],
        });
        return;
      }
      const counts = merged.counts;
      const requirementsCount = counts.requirements ?? 0;

      // ⑦ dry-run：全部校验已过 → 只输出预览，零写盘（不 save / 不写分片 / 不删 / 不记日志）
      if (dryRun) {
        if (asJson) {
          emitJson(withSchemaVersion({
            into,
            from: fromVersions,
            dryRun: true,
            counts,
            removed: [],
          }));
          return;
        }
        console.log(t('archive.merge.dryRunTmpl', lang, {
          into,
          from: fromVersions.join(', '),
          stages: String(counts.stages),
          reviews: String(counts.reviews),
          log: String(counts.log),
          requirements: String(requirementsCount),
        }));
        return;
      }

      // ⑧ 写序①：内存索引收敛（去 from、保 into）+ 审计日志 + save()（原子写 + .bak）
      try {
        const data = mgr.getData()!;
        for (const version of fromVersions) {
          removeArchivedVersion(data, version);
        }
        addArchivedVersion(data, into);
        mgr.appendLog({
          time: '',
          agent: 'cli',
          action: 'archive_merge',
          detail: {
            into,
            from: fromVersions,
            stages: counts.stages,
            reviews: counts.reviews,
            log: counts.log,
            requirements: requirementsCount,
          },
        });
        mgr.save();
      } catch (err) {
        if (isFlowConcurrentError(err)) {
          handleConcurrentConflict(err, lang); // exit 2（分片零改，源分片仍在，可重试）
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        failInternal(err, { stderrLines: [t('common.errorTmpl', lang, { msg })] });
        return;
      }

      // ⑨ 写序②：写合并后的目标分片（失败 → 索引已收敛，直接重跑 merge 收敛）
      try {
        writeArchiveFile(projectPath, merged.file);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const message = t('archive.merge.writeFailedTmpl', lang, { into, msg });
        failCli({
          code: 'ARCHIVE_WRITE_FAILED',
          message,
          detail: { into },
          stderrLines: [message],
        });
        return;
      }

      // ⑩ 写序③：逐个删除源分片（失败 → 索引已收敛、目标已合并，提示用 archive delete 清理残留）
      for (const version of fromVersions) {
        try {
          deleteArchiveFile(projectPath, version);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const message = t('archive.merge.shardDeleteFailedTmpl', lang, { into, version, msg });
          failCli({
            code: 'ARCHIVE_WRITE_FAILED',
            message,
            detail: { into, version },
            stderrLines: [message],
          });
          return;
        }
      }

      // ⑪ 成功输出（JSON 固定键序：schemaVersion,into,from,dryRun,counts,removed）
      if (asJson) {
        emitJson(withSchemaVersion({
          into,
          from: fromVersions,
          dryRun: false,
          counts,
          removed: fromVersions,
        }));
        return;
      }
      console.log(t('archive.merge.okTmpl', lang, {
        into,
        from: fromVersions.join(', '),
        stages: String(counts.stages),
        reviews: String(counts.reviews),
        log: String(counts.log),
        requirements: String(requirementsCount),
      }));
    });
}
