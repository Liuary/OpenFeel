/**
 * 验证命令执行器（v1.8.0 / REQ-076 B2「证据可重放」）
 *
 * 职责：真跑一条验证命令，返回**可机判**的证据三件套（`exitCode` / `digest` / 输出尾部），
 * 供 `req verify --command` / `req complete --command` 写入 `verification` 记录。
 * 不接任何测试框架——命令由调用方给，本模块只负责执行、量时长、算稳定摘要。
 *
 * 摘要口径（与 `RequirementVerificationRecord.digest` 的 `sha256:<64hex>` 同源）：
 * **最后 8KB 的 stdout+stderr**（先拼接再截尾）。截尾让「巨大输出」不会撑大 flow.json，
 * 也让同一条安静命令的摘要可复现；输出更长的命令只保证尾部稳定。
 *
 * **边界（勿误读）**：`digest` 是**同一证据的快速比对**（同命令重跑是否产出相同尾部），
 * **不是**全量输出的防篡改指纹——8KB 之前的输出不参与摘要，且命令本身与退出码是独立字段。
 * 要证明「某条命令确实跑过且整体未被改动」需另配全量哈希/签名（本批不做）。
 *
 * 边界：只依赖 node 内建（child_process / crypto），不 import src 内任何模块（保持叶子地位，
 * 允许 requirement-ops 反向引用本模块的校验正则而不成环）。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

/** 验证证据 digest 格式（单一来源：`requirement-ops` 的入参校验复用本正则） */
export const VERIFY_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

/** 摘要 / 输出尾部的字节窗口（最后 8KB） */
export const VERIFY_OUTPUT_TAIL_BYTES = 8 * 1024;

/** 验证命令执行的默认超时（15 分钟；单个需求验收通常远小于此） */
export const VERIFY_COMMAND_TIMEOUT_MS = 900_000;

/** 验证命令执行结果（`stdoutTail` 仅供人读/排错，不进 digest 判定） */
export interface VerificationCommandRun {
  /** 进程退出码（被信号杀死 / spawn 失败 → 1；超时 → 1） */
  exitCode: number;
  /** 输出稳定摘要（`sha256:<64hex>`；最后 8KB stdout+stderr） */
  digest: string;
  /** 墙钟耗时（毫秒） */
  durationMs: number;
  /** 最后 8KB 输出（stdout+stderr，UTF-8 解码；仅排错用） */
  stdoutTail: string;
  /** 是否命中超时（spawnSync 的 ETIMEDOUT） */
  timedOut: boolean;
}

/** 输出 → 稳定摘要（`sha256:` + 小写 hex；只取最后 8KB） */
export function digestVerificationOutput(output: Buffer | string): string {
  const buf = typeof output === 'string' ? Buffer.from(output, 'utf-8') : output;
  const tail = buf.length > VERIFY_OUTPUT_TAIL_BYTES
    ? buf.subarray(buf.length - VERIFY_OUTPUT_TAIL_BYTES)
    : buf;
  return `sha256:${createHash('sha256').update(tail).digest('hex')}`;
}

/**
 * 执行验证命令（`shell: true`：支持 `&&` / 引号等 shell 形态）。
 *
 * @param projectPath 工作目录（项目根；命令相对项目根解析）
 * @param command 单条命令字符串（空串 → 抛错，属编程错误；CLI 层已先按 `invalid_field` 拒绝）
 * @param options.timeoutMs 超时覆盖（缺省 900_000；仅测试/嵌入方使用）
 * @returns 证据三件套 + 耗时 + 输出尾部
 */
export function runVerificationCommand(
  projectPath: string,
  command: string,
  options: { timeoutMs?: number } = {},
): VerificationCommandRun {
  const cmd = typeof command === 'string' ? command.trim() : '';
  if (cmd === '') { throw new Error('验证命令不能为空'); }
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0
    ? options.timeoutMs
    : VERIFY_COMMAND_TIMEOUT_MS;

  const startedAt = Date.now();
  const result = spawnSync(cmd, {
    shell: true,
    cwd: projectPath,
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  const durationMs = Date.now() - startedAt;

  const toBuffer = (value: Buffer | string | null | undefined): Buffer => {
    if (Buffer.isBuffer(value)) { return value; }
    return Buffer.from(typeof value === 'string' ? value : '', 'utf-8');
  };
  const combined = Buffer.concat([toBuffer(result.stdout), toBuffer(result.stderr)]);
  const tail = combined.length > VERIFY_OUTPUT_TAIL_BYTES
    ? combined.subarray(combined.length - VERIFY_OUTPUT_TAIL_BYTES)
    : combined;
  const timedOut = (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';

  return {
    // 被信号杀死 / spawn 失败时 status 为 null → 统一按「非 0」处理（证据不可视为通过）
    exitCode: typeof result.status === 'number' ? result.status : 1,
    digest: digestVerificationOutput(combined),
    durationMs,
    stdoutTail: tail.toString('utf-8'),
    timedOut,
  };
}
