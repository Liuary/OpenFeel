/**
 * 影响面回归选择（v1.8.0 / REQ-077 B3b）
 *
 * 读项目根 `.openfeel/impact.yaml`（`routes:[{match, commands[]}]` 的 glob 映射），
 * 把一组改动路径（`git diff --name-only` 或 `--files`）映射成**应跑的测试命令并集**。
 *
 * 语义（与 `02-方案.md` §4/§6 一致）：
 * - 命中 → 按 routes 声明序取并集（去重，命令原样可执行）；
 * - 空 diff → `commands: []`（无事可做，**不是**全量）；
 * - 无命中 / 缺 map / YAML 非法 → `{ commands: ['npm test'], fallbackFull: true, source: 'fallback' }`
 *   ——**恒兜底全量**，绝不因「没匹配上」制造假绿；
 * - **不做结果缓存**：diff 哈希缓存会制造假绿（01 §7 明确拒绝），每次真实读 map + 计算。
 *
 * 只读：本模块不写任何文件。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

/** 影响面映射文件（项目根相对路径，POSIX 风格）。 */
export const IMPACT_MAP_REL_PATH = '.openfeel/impact.yaml';

/** 兜底全量命令（无命中时唯一输出）。 */
export const FALLBACK_COMMAND = 'npm test';

/** 映射来源标识（`test plan --json.source` 的取值域）。 */
export const IMPACT_SOURCE = 'impact.yaml';
export const FALLBACK_SOURCE = 'fallback';

/** 单条路由：glob 匹配 + 命中后应跑的命令。 */
export interface ImpactRoute {
  match: string;
  commands: string[];
}

/** 映射表（`default` 仅作显式声明，语义恒为「未命中即全量」）。 */
export interface ImpactMap {
  default: string;
  routes: ImpactRoute[];
}

/** 计算结论（出口 #53 的四个业务键）。 */
export interface ImpactPlan {
  changedFiles: string[];
  commands: string[];
  fallbackFull: boolean;
  source: typeof IMPACT_SOURCE | typeof FALLBACK_SOURCE;
}

/** 路由 schema（commands 缺省空数组；空 match 判非法）。 */
const impactRouteSchema = z.object({
  match: z.string().min(1),
  commands: z.array(z.string().min(1)).default([]),
});

/** 映射表 schema（顶层未知键容忍——投影数据，不让错别字把整张表废掉）。 */
const impactMapSchema = z.object({
  default: z.string().default('full'),
  routes: z.array(impactRouteSchema).default([]),
});

/**
 * 读影响面映射（只读；任何失败都返回结构化原因，由调用方兜底全量）。
 *
 * @param projectPath 项目根
 * @returns 成功 `{ ok:true, map }`；失败 `{ ok:false, reason }`
 */
export function loadImpactMap(projectPath: string): { ok: true; map: ImpactMap } | { ok: false; reason: string } {
  const file = join(projectPath, IMPACT_MAP_REL_PATH);
  let text: string;
  try {
    text = readFileSync(file, 'utf-8');
  } catch {
    return { ok: false, reason: 'missing' };
  }
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    return { ok: false, reason: `invalid-yaml: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (raw === null || raw === undefined) return { ok: true, map: { default: 'full', routes: [] } };
  const parsed = impactMapSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: `invalid-schema: ${parsed.error.issues[0]?.message ?? 'unknown'}` };
  return { ok: true, map: parsed.data };
}

/**
 * 归一化 diff 路径集：反斜杠转 `/`、去 `./` 前缀、去空去重（保持首次出现序）。
 *
 * @param files 原始路径集
 * @returns 归一化后的 POSIX 相对路径
 */
export function normalizeChangedFiles(files: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of files) {
    if (typeof raw !== 'string') continue;
    let path = raw.trim().replace(/\\/g, '/');
    while (path.startsWith('./')) path = path.slice(2);
    if (path === '' || seen.has(path)) continue;
    seen.add(path);
    out.push(path);
  }
  return out;
}

/**
 * 把 glob（`**` / `*` / `?`）编译成锚定正则。
 *
 * 只支持映射表需要的子集：`**` 跨目录、`*` 单段、`?` 单字符；其余字符字面转义。
 *
 * @param glob 映射表的 match 字符串
 * @returns 锚定正则
 */
export function globToRegExp(glob: string): RegExp {
  const source = glob.replace(/\\/g, '/');
  let out = '';
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '*') {
      if (source[index + 1] === '*') {
        index += 1;
        // `**/` 吃掉零到多级目录（`src/core/**` 也能匹配 `src/core` 自身）
        if (source[index + 1] === '/') {
          index += 1;
          out += '(?:.*/)?';
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
      continue;
    }
    if (char === '?') {
      out += '[^/]';
      continue;
    }
    out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

/**
 * 计算应跑的测试命令并集（纯函数，便于单测；不读盘、不缓存）。
 *
 * @param changedFiles 归一化前后皆可（内部再归一化一次）
 * @param map `loadImpactMap` 的结果；`null`/`undefined` = 映射缺失 → 兜底全量
 * @returns 出口 #53 的四键业务结论
 */
export function computeAffected(changedFiles: string[], map?: ImpactMap | null): ImpactPlan {
  const files = normalizeChangedFiles(changedFiles);
  if (map === undefined || map === null) {
    return { changedFiles: files, commands: [FALLBACK_COMMAND], fallbackFull: true, source: FALLBACK_SOURCE };
  }
  // 空 diff：没有改动就没有回归可跑（与「未命中」不同，不兜底全量）。
  if (files.length === 0) {
    return { changedFiles: [], commands: [], fallbackFull: false, source: IMPACT_SOURCE };
  }

  const commands: string[] = [];
  const seen = new Set<string>();
  for (const route of map.routes) {
    const pattern = globToRegExp(route.match);
    if (!files.some((file) => pattern.test(file))) continue;
    for (const command of route.commands) {
      if (seen.has(command)) continue;
      seen.add(command);
      commands.push(command);
    }
  }

  // 映射缺失 / 非法 / 无命中 / 命中但没声明任何命令 → 一律兜底全量（不接受假绿）。
  if (commands.length === 0) {
    return { changedFiles: files, commands: [FALLBACK_COMMAND], fallbackFull: true, source: FALLBACK_SOURCE };
  }
  return { changedFiles: files, commands, fallbackFull: false, source: IMPACT_SOURCE };
}
