- 2026-12-13 · 计划建立（REQ-081）

# v1.6.9-stage-142 阶段计划：release 白名单对输出重定向/管道稳健

> 基线：工作树未提交，`dsh/lib/guard.js` 行号为本次计划实测（漂移以实际为准）。已读：`matchWrapperScriptTarget`（1861-1975，node 分支 1960-1972）、`wrapperScriptArgv`（2189-2212）、`parseReleaseArgv`（2131-2157）、`releaseArgvHasPublish`（2230-2244）、`matchReleasePublishInvocation`（2263-2294）、`releaseAllowlistReason`（2318-2340）、`tokenizeShell`（1590-1619）、`splitShellStatements`（1482-1506）、`scanShellRedirections`（1627-1670）、`SHELL_NULL_TARGETS`（1086）。
>
> 已确认故障链（与 lead 实测一致）：`tokenizeShell` 只把 `|` 特判成独立 token，**不特判** `>` / `&`，所以 `2>&1` 被切成一个普通 token `2>&1` → `wrapperScriptArgv` 把它收进 argv（2189-2209 只按 `|` 截断）→ `parseReleaseArgv` 落 `unknown-token:2>&1`（2154）→ `releaseAllowlistReason` 返回 null（2330）→ 落回 `resolveWrapperScript` 读 `scripts/release.mjs` 正文（正文含 `git commit` / `npm publish`）→ 第 1 类拒绝。`1>&2` / `2>nul` / `>/dev/null` / `2>$null` 同因（各自成 token 或成「操作符 + 目标」两 token）。

## 目标

让白名单在 agent 的真实书写习惯下不失效：`node scripts/release.mjs --dry-run --bump patch 2>&1 | Select-Object -First 2` 与不带重定向/管道的同一条命令**同结论**（`release-bump-allowlisted`，审计 `detail.reason` 一致），同时**不扩大**任何真实发布参数（`--publish` / `--commit-archive` / `--tag` / `--push`）与任何带非空目标的重定向的放行面。

单点改动原则：新增**一个**「纯重定向 token」判定函数，在**一个**管道分段函数上复用；`parseReleaseArgv` / `releaseArgvHasPublish` / `wrapperScriptArgv` / `matchReleasePublishInvocation` / `matchWrapperScriptTarget` 全部消费同一份判定，不许各写一套正则（分叉即漏判，本需求正是分叉缺口的产物）。

## 任务拆解

T0 基线与复现（不改代码）：`node dsh/test/guard.js` 记 203/203；用 `releaseFixture` 夹具复现三条命令并记录审计行：`node scripts/release.mjs --dry-run --bump patch`（应 `release-bump-allowlisted`）、追加 `2>&1 | Select-Object -First 2`（当前应 `guard_deny` + `class1`）、`node scripts/release.mjs 2>&1 --publish`（当前应**没有** `shell-release-publish`，这是本需求要堵的洞）。基线不写进用例，只作为执行者的对照物。

T1 纯重定向判定（单一 helper，新增在 `SHELL_NULL_TARGETS` 附近）：`pureRedirectSpan(tokens, index)` 返回「下一个要看的 index」或 -1。四类判据：① 句柄复制/关闭 `/^\d*>&(?:-|\d+)$/`（`2>&1`、`1>&2`、`>&2`、`2>&-`）；② 单 token 空设备 `/^(?:\d+|&)?>>?(?:\/dev\/(?:null|stdout|stderr)|nul|\$null|con)$/i`（`2>nul`、`>nul`、`>$null`、`>/dev/null`、`&>/dev/null`）；③ 「操作符 + 空设备目标」两 token：token ∈ `{>,>>,1>,2>,1>>,2>>,&>}` 且下一个 token 小写后 ∈ `SHELL_NULL_TARGETS`（`> /dev/null`、`2> nul`）；④ 其余一律 -1。为什么单独成函数：这四个判据要在五处复用，且未来加形态（如 `3>&1`）只改一处。

T2 载体定位与 argv 收集跳过纯重定向（两个函数三处循环）：`wrapperScriptArgv`（2189-2212）的**脚本定位循环**（2196-2200）与**argv 收集循环**（2206-2208）都跳过 `pureRedirectSpan`；`matchWrapperScriptTarget` 的 node 分支（1963-1967）同样跳过，否则 `node 2>&1 scripts/release.mjs --dry-run` 的 candidate 会变成 `2>&1`（现状：`tryRealPath` 失败 → `undecidable` 类 4 warn，属既有 fail-open 面）。为什么必须两边一起改：`wrapperScriptArgv` 要求「取到的载体 == 已解析的载体」（2204），只改其中一边会恒 null。bash / pwsh / cmd 分支**不动**：本需求只涉 node 载体，动它们会碰 A67 的 R7 用例。

T3 发布参数检测（**只收紧不放松**，本需求的安全边界）：① `releaseArgvHasPublish`（2230-2244）在「命中未知 token 即返回 false」之前先跳纯重定向——**这是一条硬要求而不是可选项**：若 T2 让 `parseReleaseArgv` 跳过 `2>&1`、而这里仍把 `2>&1` 当未知 token 提前返回 false，`node scripts/release.mjs 2>&1 --publish` 会从「现在被正文分类偶然挡住」变成「白名单解析报 publish 错 → 回落正文 → 四相位放行」，等于新开一条发布绕过。② `matchReleasePublishInvocation`（2263-2294）改为**逐管道段**判定：新增 `splitPipelineSegments(tokens)`（按 `|` 切，复用 `tokenizeShell` 的 token 语义），对每一段取段首命令位跑现有的 node / npm 双载体逻辑，任一段命中即返回 snippet。原因：现状只看 `tokens[0]`，`node scripts/release.mjs --dry-run | node scripts/release.mjs --publish` 因为 `wrapperScriptArgv` 在 `|` 截断而整条拿到 `release-dry-run-allowlisted`，`--publish` 被静默吞掉——REQ 验收明写「`--publish` 带管道仍 deny」，这条必须补。③ npm 分支（2279-2292）在算 positionals 时跳过纯重定向，否则 `npm 2>&1 run release -- --publish` 的 `sub` 会变成 `2>&1`、判定直接返回 null。

T4 管道尾止损（防止白名单吞掉管道后半段）：`releaseAllowlistReason`（2318-2340）在 `parseReleaseArgv` 通过后，再要求「`|` 之后的每一段，段首命令 ∈ `RELEASE_PIPE_READONLY_CONSUMERS`」才放行。消费者集合取**只读且不执行脚本块**的最小集：`Select-Object` / `Select-String` / `Measure-Object` / `Out-Null` / `Out-String` / `Out-Host` / `head` / `tail` / `cat` / `grep` / `wc` / `cut` / `more` / `less` / `uniq`。排除 `tee`（写文件）、`sort`（`-o` 可写文件）、`ForEach-Object` / `Where-Object`（执行脚本块）、`jq`（任意过滤器）。为什么要这一步：`classifyShellCommand` 的 allowlist 分支用的是 `continue`（3672-3685），一旦放行就**不再**走 `analyzeShellStatement` 分析整条语句，于是 `node scripts/release.mjs --dry-run | rm -rf src` 的 `rm` 被整条吞掉；这条是既有缺陷，本次正好在放行点补窄口（未知消费者 → 返回 null → 回落既有正文分类，**不是**新增 deny 通道，行为可解释）。

T5 用例（改 `dsh/test/guard.js`，新增 `A81.x` 组，紧跟 A79.5 之后；夹具复用 `releaseFixture` 与 `project(..., planFlow)` / `execFlow`；`execution()` 只调 guard 不真跑 shell，所以 `| Select-Object` 在 bash 用例里安全）：同结论矩阵、发布参数矩阵、非空目标矩阵、后台符矩阵、管道尾矩阵各一组，逐条断言 `event / decision / kind / reason / detail.reason`（只断言字符串等于 `undefined` 不够，会漏掉 reason 漂移）。

T6 文档（进 `dsh/ADAPTER.md` 新增「v1.6.9：release 调用形态与失效边界」小节，并在 `docs/releases/v1.6.9.md` 的验证段补一行）：写清「正确形态」`node scripts/release.mjs --dry-run --bump patch 2>&1 | Select-Object -First 2`（可放行、reason 不变）与「已知失效边界」：带**非空目标**的重定向（`> out.txt`、`2>err.log`）不享受白名单（会回落正文分类，非 exec 相位被拒）；单 `&` 后台符不享受白名单；管道尾非只读消费者不享受白名单；`--publish` 等在任何形态下都 deny。文档必须写**边界**，不许只写「现在能加管道了」。

形式判断表（对拿不准的形态给出结论与理由，执行时按此实现）：

| 形态 | 判断 | 理由 |
| --- | --- | --- |
| `2>&1` / `1>&2` / `>&2` / `2>&-` | 容忍 | 只做 fd 复制/关闭，不产生文件、不产生命令，零执行能力 |
| `2>nul` / `>nul` / `1>nul` / `2> NUL` | 容忍 | 空设备，零写盘 |
| `>$null` / `2>$null`（PowerShell） | 容忍 | `$null` 同为空设备 |
| `>/dev/null` / `2>/dev/null` / `>>/dev/null` / `> /dev/null` | 容忍 | 空设备，零写盘（`SHELL_NULL_TARGETS` 已收 `/dev/null`） |
| `&>/dev/null` | 容忍 | 双流合并到空设备，仍是零写盘 |
| `2>&1 \| Select-Object -First 2` | 容忍 | argv 在 `\|` 截断（既有语义）+ 尾段命中只读消费者 |
| `\| head` / `\| tail` / `\| cat` / `\| Measure-Object` / `\| Out-Null` | 容忍 | 只读消费者白名单成员 |
| `> out.txt` / `2>err.log` / `>> log` | 不容忍 | 真实落盘写，必须继续走写目标门；否则 = 给任意文件写入开后门 |
| `&`（后台符） | 不容忍 | `splitShellStatements` 不切单 `&`，放行会让 `& rm -rf x` 被 allowlist 吞掉 |
| `&&` / `;` / 换行 | 无需处理 | 已被 `splitShellStatements` 拆成独立语句，各语句独立判定 |
| `< input.txt` | 不容忍 | 零写盘但改变脚本 stdin 来源，REQ 未要求；保持 fail-closed，避免顺手扩面 |
| `$(...)` / 反引号 / `@(...)` | 不容忍 | 会真执行内层命令，`hasCommandSubstitution` 现有判据已覆盖 |

止损判定（回答「包装脚本 + 重定向会不会变成新的绕过面」）：
- `&&` / `;` 两侧是两条独立语句，`node release.mjs --bump --confirm > x && rm -rf y` 的 `rm` 由第二条语句独立判定，非 exec 相位照旧拒。
- `> x` 不在容忍集合里 → `releaseAllowlistReason` 返回 null → 回落正文分类 → 非 exec 相位拒；exec 相位允许但那是既有「相位允许写」的语义，且 `x` 仍进 `targets` 走写目标判定，不新增「任意文件可写」。
- 新增的容忍面只有「无执行能力、无文件落点」的 token；`2>&1` 唯一能做的就是合并输出流，不构成写/执行。
- 真正的新增风险在 T3 的对称性：T2 一旦跳过 `2>&1` 而 `releaseArgvHasPublish` 不跳，`--publish` 就会被 `2>&1` 盾住。因此 T3① 与 T2 必须同批落地，反向验证必须专门打这一枪。

## 验收判据

硬门 1：`node dsh/test/guard.js` exit 0，且打印的「通过数 === 总数」，总数 = 203 + T5 新增条数；既有 203 条**一条不改**（A72.1 / A72.6 / A79.4 / A79.5 / A67 系列全部保持原样）。

硬门 2：`npx vitest run` 全绿（含 `test/core/dsh-guard-suite.test.ts` 对 guard 套件的包装守护，120s 超时内）。

语义 1（同结论）：`node scripts/release.mjs --dry-run --bump patch` 与 `node scripts/release.mjs --dry-run --bump patch 2>&1 | Select-Object -First 2` 的审计 `detail.reason` 都等于 `release-bump-allowlisted`，`event=guard_shell_unresolved`、`decision=warn`、`kind=undecidable`；`--dry-run` 版同理等于 `release-dry-run-allowlisted`；`1>&2` / `2>nul` / `>$null` / `>/dev/null` 各写一条，reason 与不带重定向版本一致。

语义 2（发布参数零放宽）：以下全部 `event=guard_deny`、`decision=deny`、`reason=shell-release-publish`、`kind=release-publish`，且 `detail.reason` 既不是 `release-bump-allowlisted` 也不是 `release-dry-run-allowlisted`：`--publish 2>&1`、`2>&1 --publish`、`--dry-run 2>&1 --publish`、`--bump patch --confirm 2>&1 --push`、`--dry-run 2>&1 | node scripts/release.mjs --publish`、`node 2>&1 scripts/release.mjs --publish`、`npm run release -- --publish 2>&1`、`npm 2>&1 run release -- --push`。

语义 3（止损矩阵）：`--dry-run > out.txt`、`--bump patch --confirm 2>err.log`、`--dry-run & rm -rf y`、`--dry-run | rm -rf y`、`--dry-run | tee log.txt` 全部**拿不到** `release-dry-run-allowlisted` / `release-bump-allowlisted`，且 `> out.txt` 的两条在 `planFlow` 下为 deny（审计 `kind=class1` 或 `whole-tree`，二选一按实际记录，不硬编码 kind 之外的字段）；对照 `--dry-run | Out-Null` 拿到 `release-dry-run-allowlisted`，证明管道尾窄口不是「有管道就全拒」。

语义 4（strict 不降档）：`guardWithShellGate('strict')` 下 `node scripts/release.mjs --dry-run 2>&1` 仍返回拒绝字符串，审计 `kind=undecidable`（沿用 A72.1:3266-3269 的断言口径）。

语义 5（回归）：`classifyShellCommand({command:'node scripts/release.mjs --check'})` 与不带 `--check` 同 kind（A79.3 口径不被 T2 改坏）；`node dsh/lib/guard.js` 仍 `undecidable`；`node -e "console.log(1)"` 仍 `readonly-interpreter`。

反向验证（真红一次、还原、不提交）：R1 去掉 `releaseArgvHasPublish` 的重定向跳过 → `2>&1 --publish` 用例红（证明 T3① 是必要件，不是装饰）；R2 去掉 `matchReleasePublishInvocation` 的逐段扫描 → `--dry-run 2>&1 | node … --publish` 红；R3 去掉 T4 管道尾判定 → `| rm -rf y` 红；R4 把容忍面放宽成「任何 `>` 开头的 token 都跳」→ `> out.txt` 用例红（证明非空目标没有顺手放进去）；R5 去掉 `matchWrapperScriptTarget` node 分支的跳过 → `node 2>&1 scripts/release.mjs --publish` 红；R6 去掉 npm 分支 positionals 的跳过 → `npm 2>&1 run release -- --push` 红。另跑一次「只加 T2、不加 T3」的分支状态，确认 R1 如实报红，把这条写成提交说明里的风险注脚。

## 偏差与回写
- 2026-12-13 · 计划建立（REQ-081）
- 计划外增补（已确认，写进本计划而非另行立项）：`matchReleasePublishInvocation` 只查 `tokens[0]`，导致 `--dry-run | node … --publish` 这条管道绕过；REQ 的验收原文「`--publish` 带管道仍 deny」要求把它一起修，因此 T3② 不是扩大范围，而是让验收可成立。
- 计划外增补（止损）：T4 的管道尾只读消费者窄口，是在 allowlist `continue` 吞掉整条语句的既有缺陷上补的最小闸门；若 reviewer 认为它超出 REQ 边界，退路是「只保留 T3②（发布参数逐段扫描）、T4 改登记阻塞审查（REV）并写进文档已知边界」，但**不许**既不修也不记。
- 有意不动：`< input.txt`、`&` 后台符、bash/pwsh/cmd 载体定位、`scanShellRedirections` 的落盘判定、`SHELL_NULL_TARGETS` 的集合内容。任何一条要动，先在评审里加 blocking REV 并回写本节。
- 已知残余风险（必须公开）：管道尾若不是只读消费者，本次是「不放行」而不是「拒绝」——它回落正文分类，在 exec 相位仍可能因正文 whole-tree 被放行；这与改动前「管道尾被 allowlist 直接跳过」相比是收紧，但未做到「管道尾一律独立判写」。若后续要求彻底收口，单列 REQ（管道尾逐段 `analyzeShellStatement`），不在本阶段悄悄扩。
- 行号漂移以实际为准；若 `dsh/ADAPTER.md` 的 v1.6.9 小节位置与 release notes 生成流程冲突，以 ADAPTER 为准并在回写里注明 release notes 只留一行指针。
