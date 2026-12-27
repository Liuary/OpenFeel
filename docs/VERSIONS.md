# 版本能力概览 — OpenFeel

> 本文是**面向用户的版本能力概览**：每个版本「是什么、能做什么、如何升级」。
> 逐版本完整明细（Added / Changed / Fixed、技术细节、阶段 ID）见 [CHANGELOG.md](../CHANGELOG.md)。
> 两者分工：**VERSIONS = 用户视角摘要；CHANGELOG = Keep a Changelog 明细**。本文不记录测试计数与内部审查编号。
> 覆盖范围：README 曾展示的版本（v1.1.2 起）；更早版本（v1.0.0 / v1.1.0 / v1.1.1）见 [CHANGELOG.md](../CHANGELOG.md)。

## 发布节奏（批次发布，v1.5.3 起）

- **小功能与补丁合并到同一批次**：一个版本只做一组相关改动，完成后统一 push + CI publish；禁止「做完一个小功能就发一版」。
- **发布由 CI 自动执行**：push 到 master、且 `package.json` 版本与 npm 已发版本不同时，CI 的 publish job 自动 `npm publish`（以 `.github/workflows/ci.yml` 为准）；**tag / release 不触发**，**不要手动 `npm publish`**；本地 `npm run release` 默认只做版本校验 + build，推送 commit 用 `--push`；紧急兜底才 `npm run release -- --publish` 并在提交信息 / 日志记录原因。
- **批次开始时锁定范围**：REQ + 阶段任务即范围；中途新增项记入下一批次（紧急缺陷除外）。
- **版本号**：批次默认 `patch`；含用户可见新能力/契约变更时 `minor`；发布前必须全门禁通过（测试 / dsh / tsc / i18n / kb / build ×2）。
- **紧急例外**：安装/发布/安全类阻断可单独 patch，但需在 CHANGELOG 标注并评估同批次未完成项。

### AI 执行纪律（v1.6.5 起机制化）

上面四条以前只是文档规则，AI 仍按「完成即发布」的惯性推进（1.6.0—1.6.4 = 5 个版本 / 17 个 REQ / 约 50 小时，其中两版归档相隔 32 秒且同属一个主题，本应合并为 1 版）。v1.6.5 把它们变成可执行机制，AI 必须照此执行：

- **版本是发布信号，不是开发里程碑**：开发期**不改版本号**；版本只在发布窗口由 `npm run release -- --bump patch|minor|major` 推进（`minor` / `major` 必须给 `--reason`）。
- **一次发布 = 一个批次**：同批需求拆阶段、**不拆版本**；同一批多个需求放进同一阶段的 `requirements[]`。
- **同批不连发 patch（v1.6.6 起硬拒）**：距上次发布不足 24 小时再发 patch → `scripts/release.mjs` 直接 exit 1 零写盘（`--confirm-twice` 保留兼容但已废弃、不再能绕过）；`--dry-run` 预演一律可用；真实 bump 在**发布窗口内**（存在活跃阶段处于 `exec_running` / `review_passed` / `test_passed` / `archiving` 之一）可由 agent 经仓库自身 `node scripts/release.mjs --bump …` 或项目根 `npm run release -- --bump …` 执行（guard allow，审计 `reason=shell-release-bump-window`），窗口外仍以 `shell-release-bump` 拒绝（v1.6.8 / REQ-089）；`--publish` / `--tag` / `--commit-archive` / `--push` 仍任何相位硬拒。
- **新想法进 backlog**：执行中冒出的发散需求记 `draft` + 下一版本 `target_version`，不塞进当前批次。
- **发布前打印本批次清单**：`--bump` 输出只含「`target_version` = 目标版本 或 关联 `<目标版本>-stage-*` 阶段」的 done REQ（旧 done 被过滤）、阶段与改动文件数；清单为空说明本批次没有可发布的 REQ。

## 发布指标定义（v1.6.5 / A74.5）

> **只定义口径，不实现采集**。dashboard / metrics 采集与展示、批次锁 `BATCH_LOCKED` 仍登记为后续需求；`<24h` 硬门已在 v1.6.6 / REQ-084 实现（patch 连发 exit 1 零写盘）。本节与 `openfeel flow metrics`（进程健康：resumed 比例 / `plan_pending → plan_review` 停留 / 最近 preflight 年龄）**严格区分**——后者不读发布数据。

| 指标 | 公式 / 口径 | 数据源 | 空样本 |
|---|---|---|---|
| `releasesLast7d` | 近 7 天发布次数：`count(archived_at ≥ now-7d)`，同一 `version` 只计一次 | `.openfeel/flow-archive/*.json` 的 `archived_at` | `0`（真的没有发布） |
| `medianIntervalHours` | 相邻发布间隔中位数：`median(archived_at[i] − archived_at[i−1])`（小时） | 同上（按 `archived_at` 升序） | `null`（样本 < 2，不是 0） |
| `reqsPerVersion` | 每版 done 需求数：该版本归档 `requirements.length`（或 `target_version` = 该版本的 done REQ 数）；跨版本另报均值 / 中位数 | flow-archive 的 `requirements` + `flow.json` | `null` |
| `patchPerMinor` | `patch 发布数 ÷ minor 发布数`（按 SemVer 第二段是否变化判档；`major` 不计入分母） | 版本号序列 | `null`（分母 0） |
| `outOfBatchRatio` | 批次外改动占比：`不属于本批次 REQ / 阶段允许改动清单的改动文件数 ÷ 本批次改动文件总数` | 本批次清单（`--bump` 输出）+ `git diff --name-only` | `null`（0 文件） |

> 判读：`releasesLast7d` 高而 `reqsPerVersion` 低、`patchPerMinor` 偏大 → 典型的「一需求一发版」；`outOfBatchRatio` > 0 表示执行期出现了计划外改动（reviewer 应已按 A74.4 落 blocking REV）。

## English highlights

OpenFeel is a CLI for AI-agent development process governance. Recent releases:

- **v1.6.9** — Empty-project bootstrap fix: an uninitialized (empty) workspace under the default `enforce=always` now allows a single clean `openfeel init` — bare `openfeel` or `npx [-y|--yes] openfeel` (bare names only, case / `.cmd` / `.exe` normalized), with only `--workspace-only` / `--non-interactive` / `--lang zh-CN|en` (including the two exact `--lang=` spellings), `workdir` equal to the session workspace root and `isProjectWorkspace === false` — through a narrow shell bootstrap channel (audit `guard_allow` / `reason=shell-openfeel-init-bootstrap` / `kind=openfeel-write`, `lastDecision` updated); it is independent of `enforce` and `shellGate` levels. Still denied: `openfeel init` in initialized workspaces (with a hint to keep using the `feel_*` tools), non-init write subcommands, `--demo` / positional paths / unknown options / `--`, compound commands, pipes, redirects, substitutions, grouping, wrappers, env prefixes, `node .../bin/openfeel.js`, and an out-of-root `workdir`. Four init shapes that previously relied on class-4 warnings (`npx -c` / `--call`, `npx openfeel@<version>`, grouping) are narrowly tightened to deny only in uninitialized workspaces; in initialized workspaces they still follow the original class-4 warning path (known residue), and unclosed quotes misclassified as non-executable are a low-risk observation. Docs: `dsh/ADAPTER.md` gains a new v1.6.9 / REQ-095 section cross-referencing REQ-079 and `dsh/README.md` known limitations 8/9 are updated; prompt / i18n untouched. It requires a DSH host restart (or plugin reload) to load the new guard and publishing `openfeel-dsh` for it to take effect. Also recorded: PR #26838 to awesome-dsh-plugin adding `data/plugins/Liuary__OpenFeel--dsh.yml` has been merged (MERGED, 2026-12-26), with no runtime change in this repo. Two packages are 1.6.9 lockstep, `openfeel.requiresCli >=1.6.9`.

- **v1.6.8** — The release gate becomes restrained but automatable: when an active stage sits in the release window (`exec_running` / `review_passed` / `test_passed` / `archiving`), an agent may run the repo's own `node scripts/release.mjs --bump <kind> --confirm` or the project-root `npm|pnpm|yarn|bun run release -- --bump …`, and the guard records `guard_allow` / `reason=shell-release-bump-window` / `kind=release-bump`; outside the window (no active stage, or plan / scheme / review / test pending or failed) the same call is still denied as `shell-release-bump`. Only a single clean invocation of the project's own script qualifies — pre-script options, `NODE_OPTIONS` / leading assignments / `env` / `sudo` wrappers, nested wrappers, compound commands, pipes or redirects, and out-of-repo copies never get the window, while `--publish` / `--tag` / `--commit-archive` / `--push` stay hard-denied in every phase and `scripts/release.mjs` keeps its restraint (baseline-derived target, `--confirm`, `<24h` patch cooldown, `--reason`, batch list, no-op); clean `--dry-run` previews still work, and the new guard requires a host restart. Four guard fixes (REQ-092): inline node evaluation such as `node --eval=1 … scripts/release.mjs --dry-run` in the same statement as the release script is now hard-denied as `shell-indirect-exec` / `indirect`; `hasWriteHint` counts interpreters only at command position (bare `node` in arguments of `grep` / `Get-Content` / `Select-String` is no longer a write hint, while class-4 auditing stays unconditional); PowerShell `Out-File` to null devices (`NUL` / `$null` / `/dev/null` / `con`) is not a write while real files still are; and whole-tree `git checkout -- .` / `git checkout .` / `git restore .` are denied in every phase as `shell-git-restore-whole-tree` / `git-restore-whole-tree` (single-file restores, branch switches and existing whole-tree writes keep their semantics). Tests become stable (REQ-091): the guard-suite test runs an asynchronous child process with 240s / 300s timeouts and slow or multi-write `update.test.ts` cases get an explicit 30s timeout. The stale generated release notes were removed; historical note: `v1.6.10-stage-143` is a historical stage name, not a released version, and v1.6.10 was never published to npm. Two packages are 1.6.8 lockstep, `openfeel.requiresCli >=1.6.8`.

- **v1.6.7** — Archive shards get a real merge entry: `openfeel archive merge <from...> --into <version> [--dry-run] [--json]` folds one or more archived version shards into a target shard (merging `stages` / `requirements` / `reviews` / `log`), updates `meta.archived_versions` (drops the merged versions, keeps the target), deletes the merged source shards, and appends `archive_merge` to `flow.json.log` while leaving requirement fields such as `target_version` untouched. `--dry-run` runs every check and reports the projected `counts` with zero writes (no `save()`, no shard writes or deletes, no log entry), and `--json` adds exit **#55** with the fixed six-key order `schemaVersion,into,from,dryRun,counts,removed` (`counts` in `stages,reviews,log,requirements` order; `removed` is `[]` on a dry run and `from` on a real run). Two new refusal codes, `ARCHIVE_SHARD_CORRUPT` and `ARCHIVE_ID_CONFLICT`, take the error table from 26 to **28 rows** and the JSON contract to **55/56**, with no change to existing exits. DSH `feel_archive action=merge` reuses `from` / `into` / `dry_run`, keeps the tool count at **15**, and needs a host restart to appear. Dogfood: this repo merged its local shards v1.6.7 / v1.6.8 / v1.6.9 into v1.6.6 without losing any REQ-075..081 record; a real run deletes the source shards, so dry-run first. Two packages are 1.6.7 lockstep, `openfeel.requiresCli >=1.6.7`.

- **v1.6.6** — One release gathers four batches (the former local-only 1.6.7–1.6.9 were never pushed or published and are folded into this single 1.6.6). Process tax turns into mechanism: workflow mode resolves **requirement > `status.md` > config**, so `fast` requirements finally use the fast transition table; closing evidence becomes replayable (`req verify` / `req complete --command` records `{command, exitCode, digest}`), `req complete` is idempotent (`changed:false`), `STAGE_PLAN_GATE` narrows to the stage's linked requirements, and `flow advance --dry-run` previews the gates; the write guard's class-4 audit is unconditional while noise reduction targets stderr only, and interpreter scripts count as write hints. `openfeel archive delete <version>` adds a real delete entry for mis-archived versions (four hard refusals, `--confirm <version>` echo, `--dry-run`, exit #54, error table to 26 rows, DSH `feel_archive action=delete`, still 15 tools) and cleaned up the historical ghost `v1.7.0`. Guard write paths are unified: `openfeel` write subcommands are denied (`kind=openfeel-write`), `node <script> --check` no longer skips body inspection, real publish flags (`--publish` / `--tag` / `--push` / `--commit-archive`) are denied in every phase, `--bump` writes five version fields including `requiresCli`, quoted `$()` / backticks / PowerShell `@()` are fail-closed, and the guard suite is back to 203/203 then 212/212. The release allowlist now tolerates pure redirects (`2>&1`, `2>nul`, `>/dev/null`) and read-only pipe tails, publish-flag detection scans every pipe segment, and grouping / command-substitution wrappers are normalized before matching. Read-only allowlist gaps (REQ-082: `flow archive list/show`, `lint fill`, `dashboard --json`, `flow health --fix --dry-run`; `npx -p/--package`) are fixed without relaxing write forms; `req plan --text/--file` + `feel_req action=plan` close the agent plan gap (REQ-083). The version line is converged to a single 1.6.6 and the release gate is hardened (REQ-084): agents may only run `--dry-run` — `--bump … --confirm` and `npm run release -- --bump … --confirm` are denied as `release-bump` — real bumps are human-terminal only, and re-releasing a patch within 24h is a hard exit 1 with zero writes (`--confirm-twice` is deprecated and no longer bypasses). Two packages are 1.6.6 lockstep, `openfeel.requiresCli >=1.6.6`.

- **v1.6.5** — Restraint becomes mechanism, plus a real delete entry for config: `openfeel config unset <key>` removes either a `defaults.X` key or a whole top-level section (e.g. the retired `models:`) from `.openfeel/config.yaml`, keeping comments and key order, with `--json` `{schemaVersion,key,removed,path}` (exit 1 + `reason` when absent; `--global` unsupported) and DSH `feel_verify action=config_unset` (still 15 tools, 52 success exits / 53 registered `--json` options). `npm run release -- --bump patch|minor|major` is now the only place a version moves: the target is derived from the last release baseline, it prints the batch list (done requirements filtered by target version / this version's stages — stale entries excluded) before writing the four version fields, is a no-op when already at the target, needs `--confirm` (bump only) and an extra `--confirm-twice` when re-releasing a patch < 24h after the previous release (warn only, not a hard gate). The feel-mode prompt gains a version-discipline checkpoint (patch/minor/major, one batch per release, ideas to backlog) inside the 1200-char / 25-line budget, reviewer templates gain five over-design criteria plus mandatory blocking REVs for out-of-plan changes, and `docs/VERSIONS.md` documents the release-cadence rules and five release metrics (definitions only). The write guard allowlists the repo's own `node scripts/release.mjs` dry-run only (realpath-bound to a project root containing `.openfeel/`, so a same-named script in TEMP is still denied), and the global-config migrate/update tests are isolated from the real home directory. Two packages are 1.6.5 lockstep, `openfeel.requiresCli >=1.6.5`.

- **v1.6.4** — Cleanup release with **zero behavior change**: the unreachable `model.get.inconsistent` / `model.get.shadowed` i18n strings and their three dead branches in `model.ts` are gone, while the internal `byScope.default` / `inconsistent` fields and every `model --json` key stay put — `dsh/docs/compat/commands.md` now says the branches were removed in v1.6.4. The adapter's verification counts are refreshed to five suites (snapshot dated 2026-11-26) across `dsh/ADAPTER.md`, `dsh/README.md` and `dsh/ACTION-GUIDE.md`; `docs/GETTING_STARTED.md` explains how to drop the stale, non-effective `models:` block from an old project's `.openfeel/config.yaml` (manual edit only — the file is guard-protected — then restart the session). Two packages are 1.6.4 lockstep, `openfeel.requiresCli >=1.6.4`.

- **v1.6.3** — No preset models, part 2: the opencode agent templates no longer carry a `model` frontmatter key (10 files), the framework no longer injects `agent.*.model` into your `opencode.jsonc`, and the constraint layer / agent bodies no longer name a vendor model (`deepseek-flash` / `DeepSeek V4 Pro` → "platform-provided" / "the model you choose"). `openfeel model` keeps only the global / project scopes: `set --scope default` is rejected with a hint, `get --scope default` returns null, and the resolution chain is `project > global > platform default` (the `byScope.default` key and the JSON `source` field stay for contract stability). Two packages are 1.6.3 lockstep, `openfeel.requiresCli >=1.6.3`, and the DSH `feel_model` scope enum drops `default`.

- **v1.6.2** — No preset models: the default config template no longer hardcodes any `models` block (previously `deepseek-v4-pro` / `deepseek-flash` / `glm-5.1`); agents use whatever model you select in your platform (DSH, Claude, etc.). The `models` section stays optional and read-compatible for awareness only, and `openfeel init` generates a model-free config.

- **v1.6.1** — Release chain, write whitelist and measurable adherence: `npm run release` runs the whole six-step chain (version → build → publish → market → archive-commit → tag) with **zero real publish by default** (the only real-publish switch is `--publish`, guarded by `npm whoami`; `--dry-run`, `--skip-build`, `--with-market`, `--notes-only`, `--commit-archive`, `--tag`); `review_passed` / `test_passed` now allow doc/fixture writes (`docs/**`, root `*.md`, `test/fixtures/**`, `dsh/test/fixtures/**`) while source stays denied; requirements gain a `review_pending` state (`in_progress → review_pending → done`, old direct transition removed, `--force` recorded) with `req claim/advance/complete --json`; `req plan` generates the requirement-level plan in one command, `req body --from` imports many sections, `lint fill --fix-plan` fills only missing plans, and multi-line `--text` round-trips byte-for-byte; the dashboard adds four flow-debt buckets; the DSH adapter closes the dispatch loop (`feel_dispatch action=finish`, `open[]`/`closedRatio`) and exposes adherence metrics via `feel_verify action=adherence`; the write guard statically classifies wrapper scripts (`pwsh -File`, `cmd /c`, `bash <script>`) with undecidable/encoding-audited fallbacks. JSON contract moves to 51 success exits / 52 registered `--json` options, error-code table to 20 rows.
- **v1.6.0** — Trustworthy process: requirement bodies now have a single write entry point (`req body`, JSON exit #45) and a real-content gate (`REQ_BODY_GATE`) on `scheduled` / `in_progress` / `done` transitions (not on claim; `req claim --force` is a compatibility no-op); entering `exec_running` requires a filled stage plan **and** a filled `.openfeel/plan/reqs/REQ-NNN.plan.md` for every in-flight requirement (`STAGE_PLAN_GATE`, same rule for `flow stage reset`), with a `REQ_PLAN_DEVIATION` check before `done`. `general` requirements (and zero-stage `fast`/`full` ones) follow the same plan gate at the requirement level while the stage-level `general` table stays empty. The DSH adapter grows to 15 tools (`feel_dispatch` ledger, `feel_dev`), the prompt is rewritten to ≤1200 chars / ≤25 lines with a per-turn reminder (downgrade path documented), and JSON counts move to 46 success exits / 47 registered `--json` options.
- **v1.5.22** — Documentation: the `openfeel-dsh` npm page now leads with OpenFeel itself (what it is, the two problems, stages/requirements, the two modes, where records live) and then states that this package is OpenFeel's adapter for DeepSeek Harness; adapter internals moved under an "Adapter details" section. Behavior is unchanged.
- **v1.5.21** — Documentation: the README and the DSH adapter page (`openfeel-dsh` on npm) are rewritten in plain language for non-programmers — pain points first (losing context, jumping steps), then stages/requirements, the two modes, and where records live. Behavior is unchanged.
- **v1.5.20** — Distribution: the DSH adapter (`dsh/`) is now also published as its own npm package **`openfeel-dsh`**, released in lockstep with the CLI and declaring its CLI floor via `requiresCli`, so community plugin markets (which require an npm identity) can list and install it via `dsh plugin add openfeel-dsh`. The CLI remains required (`npm i -g openfeel`); market installs should *not* also run `openfeel setup --tools dsh` (it rewrites the dependency to a local `link:`). Publishing uses `npm publish ./dsh` from the monorepo — no mirror repository, single source of truth.
- **v1.5.19** — Naming & distribution: the two `feel_mode` states are now called **Feel Mode** (`enabled`, full process enforcement) and **Free Mode** (`disabled`, relaxed); the README gains a two-mode comparison (and clarifies that `feel_mode` is orthogonal to `workflow_mode`), the DSH prompt uses the same names, and the repo now ships an official format-1 DSH market index (`docs/market/index.json`, git source pinned to a commit with `path:/dsh`) that users can add as an index source in DSH's Discover page; community-market paths and their npm-identity requirement are documented.
- **v1.5.18** — Relaxed by default: `feel_mode` now defaults to `disabled`, so a fresh install / new user starts relaxed (no forced requirement/stage, `preflight` warns instead of blocking, the DSH prompt renders "free mode"), while an explicit `enabled` in the project config or the global profile still pins strict mode (project-over-global). Resolution, immediate effect, and every hard gate (state machine, `done` gate, stage verification, archive criteria, blocking-REV gate, write guard) are unchanged — only the unconfigured default flips; existing projects that already set `feel_mode` are unaffected.
- **v1.5.17** — Feel-mode switch: `feel_mode: enabled|disabled` (default `enabled` = unchanged). `disabled` softens **process enforcement** only — no forced requirement/stage, `preflight` downgrades from strict to warn, and the DSH prompt switches to "free mode" — while the state machine, `done` gate, stage verification, archive criteria, blocking-REV gate and the write guard stay in force. Resolution is project-over-global (`.openfeel/config.yaml` `defaults.feel_mode` > global `~/.config/openfeel/profile.yaml` `preferences.feel_mode` > builtin `enabled`) and takes effect immediately (the adapter re-reads it on every turn). Also fixes requirement-ID reuse: `flow archive` now raises `meta.last_req_seq`, and `req add` / `req split` fold the archived maximum in before allocating.
- **v1.5.16** — Consistency polish: `attempt` now keeps `checkpoints.exec.attempts` in sync with the top-level counter, `flow ops list` stops warning about empty templates on `done`/`failed` ops (the `fill` value stays truthful; `flow health` still reports them as data hygiene), and docs now state that `req claim` only records the owner fields (use `req advance` to change status), that the fourth shell-gate class is a non-blocking warning with `OPENFEEL_SHELL_ALLOW` as the exact-command allowlist, and that removing a `done` op needs `--force`.
- **v1.5.15** — Owner-resolution fix: a persisted `"user": "unknown"` sentinel in `.openfeel/.info.json` no longer blocks the fallback to `git config user.name`, so `feel_req claim` works without an explicit `--owner` again; `ensureInfoJson` also heals such existing files when a git identity is available (never writes `unknown` as a result).
- **v1.5.14** — Feedback-fix batch from a two-day external session: op results actually land now (`flow attempt` / `flow retry` accept short op IDs, and mismatch/ambiguity fails loudly with candidates instead of a silent no-op), the preflight window is configurable (`OPENFEEL_PREFLIGHT_MAX_AGE_MS`) and the DSH adapter self-heals a stale ledger once before a write, an archive-idle `git commit` channel (`git-commit-idle`) covers the post-archive cleanup commit, `flow next` prefers the pass path (`review_passed` / `test_passed`) and warns before `archiving → done` (run `stage verify`) and when all linked requirements are terminal, `OPENFEEL_SHELL_ALLOW` whitelists exact undecidable shell commands, and guard audit/`lastDecision` commands keep 500 chars instead of 200.
- **v1.5.13** — Commit-phase widening: `git commit` is now allowed in `exec_running|review_passed|test_passed|archiving`, so you can commit right after review or test pass instead of first advancing to `archiving` (the write side is unchanged — source writes still require `exec_running`, and `review_pending` / `test_pending` / `*_failed` / `plan_*` / `scheme_*` / `done` stay rejected, with a commit-specific denial message that lists the four allowed phases). Also fixes the `openfeel-cli-usage` skill frontmatter being truncated at a bare `#` ("exit #43" → "exit No.43"): the parsed `description` grows from 2455 to 2766 chars, so the v1.5.10 / v1.5.11 / v1.5.12 capability chains finally appear in the skill's frontmatter, with a new S6 regression test using the production `splitFrontmatter` and a frontmatter-only `/\s#/` check.
- **v1.5.12** — Guard recovery & git boundaries (fixes the `guard.stale`-never-recovers bug reported by an external project): the guard marker's identity keys (`pid` / `hostStartedAt` / `loaded_hash`) now come only from the current runtime and `stale` is decided by `pid` + `loaded_hash` alone (the `host-started-at` false positive is gone; an HMAC mismatch downgrades to `hmacWarn` instead of `stale`) — **deleting `guard-state.json` is no longer needed**. Supported self-heal repairs only dead-pid states (live foreign pids and `loaded_hash` mismatches stay untouched) and is also available explicitly on the DSH side via `feel_verify action=health fix=true` (missing/incomplete marker → `marker-incomplete`, zero writes). Also: dsh test isolation via `OPENFEEL_GUARD_DIR`, a seven-condition allowance for pure bookkeeping `git commit` (all pending paths under `.openfeel/**`), a whitelist for the git external-execution surface (`-c` / `--config-env` and `GIT_*`), a multi-profile notice for `setup --tools dsh`, and `feel_status` / `feel_next` headlines that no longer say "no active stage" for guard reasons.
- **v1.5.11** — Write-gate hardening (shipped together with v1.5.10 as npm **1.5.11**; `1.5.10` was not published on its own): shell tools (`bash` / `pwsh`) are now gated with four outcomes — hard-deny protected paths and `openfeel` write commands, judge source / git-workspace writes by target, exempt build artifacts (`npx vitest` / `npm run build` / `git status` keep working), and warn when undecidable; the protected-path list grows (`chore.json`, `dev/.preflight.json`, `dev/sessions.json`, `dev/guard-state.json`, `pipeline.yaml`, `config.yaml`, `metrics.json`, `flow-archive/**`, `checkpoints/**`, `requirements/*.md`, `log/guard-audit.jsonl`, `dsh/cordis.patch.yml`); doc/asset exemptions no longer apply inside code directories; Win32 path normalization (trailing dots / ADS / 8.3 short names); six-link cwd resolution with fail-closed and a `guard-state.json` self-check (`pid` / `loaded_hash` / HMAC) surfaced as `feel_status.guard`; `chore` shrinks to a human-only channel (30-minute cap, `--source` required for source writes, `--ttl-min 1..30`).
- **v1.5.10** — Project dashboard: `openfeel dashboard [--json] [--out] [--open]` aggregates requirements / stages / release gates / archives / blocking REVs / health / metrics into a single self-contained HTML file (default `.openfeel/tmp/dashboard.html`; zero external links, zero network, zero executable scripts); `dashboard --json` is JSON exit #43 (contract at 43 success exits / 44 registered `--json` options).
- **v1.5.9** — Cleanup batch: manual/template/skill snapshots refreshed to v1.5.8, eslint errors cleared (35 → 0), v1.5.7 version archive backfilled, and pitfalls fixed (README capability text, adapter `sessions.stage` clearing semantics, `chore.json` ignored).
- **v1.5.8** — Requirement-first batch: archiver gathers completed requirements, writes `docs/releases/<version>.md` and harness-aware skills; stages hold multiple requirements (`requirements[]`); multi-session P0 (sessions registry, auto-commit pollution guard, current-stage rule, `feel_status.sessions`); completion requires review + verification evidence at both requirement and stage level; completed requirements travel into version archives with a monotonic `last_req_seq` counter, plus `req release-check` / `req rollover` (carried_from) and an `--allow-unfinished` archive gate.
- **v1.5.7** — Requirement-first release: a stage is a long-lived **version container** (stays in `exec_running`, holds many requirements); requirement completion is decoupled from stage closure (`req advance --to done` works with zero linked stages, or while linked stages are at/after `exec_running`); stages are archived/released only after the user confirms. Adapter prompt and gates now say so, and `feel_status` defaults to a compact snapshot (`detail: "full"` for the full one). Also: `plan stage add` / `flow stage add` refuse to silently reuse an archived stage's plan directory.
- **v1.5.6** — Batch release: preflight now covers all state-write commands (34 commands / 36 gate sites in one shared helper), `--dry-run` is never gated (10 commands), `flow repair` / `flow checkpoint restore` stay usable when `flow.json` is unreadable, and strict rejections are zero-write (including `flow.json.bak` and `config.yaml`). Also new: `openfeel lint req` (JSON exit #41) validates command names in requirement bodies against the real command tree (A-class blocking / B-class advisory), with in-line and region suppression markers. Process-health proxies (`flow metrics`): resumed ratio / `plan_pending → plan_review` dwell / last-preflight age in the human block only (`--json` unchanged), plus adapter `observability` (`feel_status`/`feel_next`), with zero runtime overhead and no self-measurement.
- **v1.5.5** — Batch release: CLI preflight ledger (`flow next` / `flow status` record `.preflight.json`; write commands check a 10-minute window), adapter defaults to strict preflight (`feel_status`/`feel_next` expose `preflight`), prompt bans shell state-write commands and requires independent review (self-review must be marked).
- **v1.5.4** — Batch release: stage log summaries (`flow log`: last transition / last error / resume count), adapter snapshot `revision` / `stale`, observability metrics (`flow metrics`: log entries/bytes), and a gate-abuse hint when a stage sits in `plan_pending` for more than 10 minutes. No JSON contract changes.
- **v1.5.3** — Batch release: dispatch/return contract (`feel_next.dispatch`: goal/context/boundaries/returnFormat; subagents never read state files, return ≤10 lines), recovery bundle (`feel_status.recovery`: lastTransition / handoff / nextAction), structured handoff (`done / next / block`) and no-op sync when state is unchanged. Release cadence is now batched (see "发布节奏").
- **v1.5.2** — Workflow entry gate: `feel_status`/`feel_next` expose `workflowGate` when no stage is active; `docs/research/**` writes are rejected without an active stage (chore cannot bypass), with a denial audit event. Includes the dispatch/persistence research doc and the 1.5.3/1.5.4 iteration plan.
- **v1.5.1** — Release hotfix: the v1.5.0 release script accidentally rewrote `natural-compare` in `package-lock.json` to a non-existent `1.5.0`, breaking CI `npm ci`; the lock is repaired (functionality identical to v1.5.0).
- **v1.5.0** — Workflow slimming: only Feel writes state (`dev_last*` / `dev/current.md` / `status.md` / `flow.json`); subagents never read or write them; logs are no longer mandatory (brief records only, flow log capped at 200); status records update at start / turning point / end or every 30 minutes via `openfeel dev sync` (CLI auto-syncs on `flow advance`); `feel_next`/`feel_status` expose `statusSync.due`.
- **v1.4.0** — Write-gate tiering + `chore` micro-change channel: static presentational assets (`.css/.scss/.html/.svg/.png/.jpg/.jpeg/.webp`, `assets/**`, `public/**`) are writable in any phase like docs (mixed targets stay strict); `openfeel chore "<note>"` opens a 1-step, 60-minute write window without creating a stage (no `flow.json.stages` entry; `--end`/`--status`), and guard writes an audit line for every exemption.
- **v1.3.5** — Unified shell-tool guidance: on Windows prefer `bash` (Git Bash), then `pwsh` (PowerShell 7); macOS/Linux use `bash`; avoid defaulting to `cmd.exe`. Added to the DSH Feel system prompt and the OpenFeel global constraint templates (`agents-md` / `claude` constraint / `openfeel-tool-usage` skill).
- **v1.3.4** — Distribution-chain fixes: the DSH `feel_flow review_add` now forwards `--stage` (stage-level REVs work without ops); `openfeel setup --check` gains a `restart-required` state (adapter fingerprint deployed vs loaded) so upgrades no longer loop; `setup --tools dsh` now refreshes `update_state.json` even when profiles are already up to date.
- **v1.3.3** — Fast-mode structural fixes from field feedback: stage-level review entries (`flow review add --stage`) so reviews work without ops; rework edge `review_passed → exec_running` (`flow advance --reason`); risk-tiered write guard (new files in an uninitialized workspace, `docs/**` and doc/note paths allowed; source still requires `exec_running`); `plan stage add` focuses atomically; status.md becomes a derived view; stage-ID ↔ plan-directory mapping documented.
- **v1.3.2** — DSH activation + write guard: `ctx.tools.guard()` denies `edit` / `write` / `apply_patch` / `str_replace_editor`; non-OpenFeel workspaces get a bootstrap prompt, and `enforce=always` blocks writes until `openfeel init` (`project` / `off` opt-out).
- **v1.3.1** — DSH deploy hotfix: `setup --tools dsh` now runs `pnpm install` with `--no-frozen-lockfile`, so stale profile lockfiles no longer block deployment.
- **v1.3.0** — The DSH adapter now ships inside the `openfeel` package; `openfeel setup --tools dsh` installs it into DSH profiles. README was slimmed: version notes moved here.
- **v1.2.4** — Data-safe `archive <stage>` overwrite protection (`ARCHIVE_EXISTS` / `--force`), JSON output for the remaining read commands, and `config get --all`.
- **v1.2.2 / v1.2.3** — Machine-readable JSON contract (`flow next`, error envelopes, exit codes 0/1/2/3) and its concurrency/test-seam fixes.
- **v1.2.1** — Requirement intake/splitting (`req`), three workflow modes (`full` / `fast` / `general`), review tiers.
- **v1.2.0** — Version-shard archiving (`flow archive`) and requirement flow (`req`).
- Upgrade: `npm i -g openfeel@latest` → `openfeel setup` → restart the harness.

## v1.6.9 — 空项目 init bootstrap 修复 + awesome-dsh-plugin 收录 PR 提交

- **空项目 `openfeel init` 自锁修复（REQ-095）**：v1.6.8 / REQ-079 引入的回归 —— 未初始化（空）工作区在默认 `enforce=always` 下，shell 的 `openfeel init` 被 `shell-openfeel-write` 无条件拒绝，文件工具写 `.openfeel/**` 又被未初始化 bootstrap 例外排除，文案却提示「先运行 openfeel init」。本版开一条极窄的 bootstrap 通道：**未初始化**工作区 + `workdir` 等于会话工作区根 + 单条干净命令，允许裸 `openfeel`（含大小写 / `.cmd` / `.exe`，不含路径）或 `npx [-y|--yes] openfeel` + `init`，参数仅 `--workspace-only` / `--non-interactive` / `--lang zh-CN|en`（含 `--lang=` 两种精确拼写）；`enforce=always` / `project` 与任意 `shellGate` 档位下均放行，审计 `reason=shell-openfeel-init-bootstrap`、`kind` 仍为 `openfeel-write`。**仍拒**：已初始化工作区的 `openfeel init`、非 init 写子命令、`--demo` / 位置参数 / 未知选项 / `--`、复合 / 管道 / 重定向 / 替换 / 包装器 / env 前缀 / `node .../bin/openfeel.js` / 越界 `workdir`；拒绝文案首句保留，已初始化时指向 `feel_*` 工具。原由 class-4 告警放行的 4 个越界 init 形态（`npx -c` / `--call`、`npx openfeel@<version>`、分组）仅在未初始化工作区窄收紧为 deny；已初始化工作区仍按原 class-4 告警放行（已知残留）；未闭合引号误判为不可执行为低危观察。`dsh/ADAPTER.md` 与 `dsh/README.md` 已同步，prompt / i18n 未改。**修复需重启 DSH 宿主（或重载插件）**才加载新 guard，对外需发布 `openfeel-dsh` 才生效。
- **社区插件列表收录 PR #26838 已合并（REQ-094）**：向 awesome-dsh-plugin/awesome-dsh-plugin 提交的收录 PR **#26838** 已合并（MERGED，2026-12-26），新增条目文件 `data/plugins/Liuary__OpenFeel--dsh.yml`；不涉及本仓运行时代码改动。
- 版本 1.6.9（root / dsh lockstep、package-lock.json 同步、`requiresCli >=1.6.9`）。升级：`npm i -g openfeel@latest` → `openfeel setup` → 重启 harness。

## v1.6.8 — 发布闸放宽：窗口内克制发布 + guard 误判收口 + 测试稳定性

- **发布窗口内可自动化真实 bump（REQ-089）**：发布闸从「真实 bump 只能由人在外部终端执行」改为「克制但可自动化」—— 存在活跃阶段处于 `exec_running` / `review_passed` / `test_passed` / `archiving` 之一（发布窗口）时，agent 可经仓库自身的 `node scripts/release.mjs --bump <kind> --confirm` 或项目根 `npm|pnpm|yarn|bun run release -- --bump …` 执行真实 bump 并留审计（`guard_allow` / `reason=shell-release-bump-window` / `kind=release-bump`）；窗口外（无活跃阶段或处于计划 / 收口相位）仍拒绝 `shell-release-bump`。仅限单条干净调用与仓库自身脚本：脚本前选项、`NODE_OPTIONS` / 前导赋值 / `env` / `sudo` 等包装、嵌套包装 / 复合命令 / 管道重定向、仓外同名脚本一律不享受窗口放行；`--publish` / `--tag` / `--commit-archive` / `--push` 仍任何相位硬拒；`scripts/release.mjs` 的机制克制不变（基线推导、`--confirm`、`<24h` 连发 patch 硬拒、`--reason`、批次清单、no-op）；干净 `--dry-run` 预演仍可用。**需重启宿主**使新 guard 生效。
- **guard 四项收口（REQ-092）**：① `node --eval=1 … scripts/release.mjs --dry-run` 等 node 内联求值与 release 脚本同句 → 硬拒 `shell-indirect-exec` / `indirect`（不再第 4 类告警放行）；② `hasWriteHint` 的解释器写特征只认命令位（`grep node …` / `Get-Content node` / `Select-String -Pattern node` 等参数位裸词不再算写特征，第 4 类审计仍无条件落盘）；③ `Out-File NUL` / `Out-File $null` 等空设备目标不算写，真实文件仍算写；④ `git checkout -- .` / `git checkout .` / `git restore .` 等整树还原在任何相位（含 `exec_running`）硬拒 `shell-git-restore-whole-tree` / `git-restore-whole-tree`，单文件还原 / 分支切换 / 既有整树写语义保持。
- **测试稳定性（REQ-091）**：`dsh-guard-suite` 守护测试改为异步子进程并放宽余量（子进程 240s / 用例 300s，仍不 skip、不改断言）；`update.test.ts` 慢 / 多次写盘用例加显式 30s 超时，其余保持 5s 默认。
- **历史残留清理（REQ-093）**：清理过期自动生成的残留发布说明；**历史说明**：`v1.6.10-stage-143` 是历史阶段名、不是发布版本，v1.6.10 从未发布到 npm，`.openfeel/log/archive-v1.6.10-stage-143.md` 与归档分片保留不动。
- 版本 1.6.8（root / dsh lockstep、package-lock.json 同步、requiresCli >=1.6.8）。升级：npm i -g openfeel@latest → openfeel setup → 重启 harness。

## v1.6.7 — archive merge：把未发布分片并入目标分片

- **`openfeel archive merge <from...> --into <version>`（REQ-087）**：给 `flow-archive` 分片一个正规的合并入口 —— 把一个或多个已归档版本分片并入目标分片，合并 `stages` / `requirements` / `reviews` / `log`，更新 `meta.archived_versions`（去掉被并版本、保留目标版本），删除被并分片，`flow.json.log` 记 `archive_merge`；需求的 `target_version` 等字段与历史 stage 键名不改写。DSH 侧以 `feel_archive action=merge`（参数 `from` / `into` / `dry_run`）复用，**工具数仍 15**，需重启宿主才出现在工具面。
- **先预演再执行（`--dry-run` 零写盘）**：`--dry-run` 跑全部校验、输出合并后预计 `counts`，不写 `flow.json`、不写 / 不删分片、不记日志（成功时 `dryRun:true, removed:[]`）；真实执行会删除被并的源分片，属于破坏性操作，务必先预演核对再执行。
- **契约变化**：`--json` 新增出口 **#55**，固定 6 键 `schemaVersion,into,from,dryRun,counts,removed`（`counts` 键序 `stages,reviews,log,requirements`）；新增两个拒绝错误码 `ARCHIVE_SHARD_CORRUPT` / `ARCHIVE_ID_CONFLICT`（refusal / exit 1 / 零写盘），错误码表 26 → **28 行**；JSON 契约计数 54/55 → **55/56**；既有出口的键集 / 键序 / 类型零改动。
- **本仓自用（dogfood）**：已用该能力把 `v1.6.7` / `v1.6.8` / `v1.6.9` 三个未发布的本地中间版本分片并入 `v1.6.6` 分片，REQ-075..081 记录一条不丢；这三个版本从未发布到 npm（本次发布的是 `openfeel@1.6.7` 与 `openfeel-dsh@1.6.7`）。
- 版本 1.6.7（root / dsh lockstep、package-lock.json 同步、requiresCli >=1.6.7）。升级：npm i -g openfeel@latest → openfeel setup → 重启 harness。

## v1.6.6 — 一次发布收齐四个批次：流程税机制化 + `archive delete` + guard 写路径统一 + release 白名单稳健

- **模式裁决反转（REQ-075）**：工作流模式的层序改为 **`req.workflow_mode` > `status.md` > `config.yaml` > `profile.yaml` > `builtin`**，无关联需求或需求无 mode 时 `status.md` 照旧生效。`req add` 未显式给 `--workflow-mode` 时播种解析值；`stage status --json` 的 `workflowMode` 改取「工作流模式」。**这是行为变化**：既有项目里标了 `fast` 的需求升级后会真的走 fast 转移表。
- **收口证据可重放 + 幂等（REQ-076）**：`req verify` / `req complete --command <cmd>` 真跑命令并记录 `{command, exitCode, digest}`（`digest` = 输出末 8KB 的 sha256，只做快速比对、**不是**全量防篡改指纹，非 0 退出拒绝记录且零写盘）；`req complete` 同载荷重放 `changed:false` / exit 0、异载荷 `REQ_ALREADY_DONE` / exit 1 零写盘；`STAGE_PLAN_GATE` 只扫本阶段关联的在办需求；`flow advance --dry-run` 预演计划门 / done 门、零写盘。错误码表 20 → 22 行。
- **守卫与适配器（REQ-077）**：第 4 类 `undecidable` 的审计与判定无条件（`guard_shell_unresolved` 一律落盘），降噪只作用于 stderr；解释器脚本 / 内联代码纳入写特征（`node --check` 与 `node bin/openfeel.js` 纯读诊断除外）；`openfeel test plan [--json]` 出口 **#53** 按 `.openfeel/impact.yaml` 选测试集（无命中 `fallbackFull:true`，不做 diff 哈希缓存）；`feel_dispatch action=finish` 的 `closing.summary` 首行须以 `done:` / `failed:` / `blocked:` 开头；`OPENFEEL_TOOL_METRICS=1` 开启行为计数（默认关）；收口不覆盖已有独立复核证据。
- **归档版本的正规删除入口（REQ-078）**：`openfeel archive delete <version>` 删分片并收敛 `meta.archived_versions`（同一归档锁、原子写 + `.bak`，先索引后分片，删分片失败 exit 3 后重跑幂等）；四类硬拒绝 `ARCHIVE_NOT_FOUND`（不存在或不可解析）/ `ARCHIVE_STAGE_ACTIVE` / `ARCHIVE_STAGE_UNFINISHED` / `ARCHIVE_BLOCKING_REVIEW`（固定顺序、exit 1 零写盘）+ 软门 `requirements_present`（`--force` 放行）；`--confirm <version>` 必须原样复述版本号、`--dry-run` 免确认且跑全部判定；`--json` 出口 **#54**；错误码表 22 → 26 行；DSH `feel_archive action=delete`（**工具数仍 15**，需重启宿主）。同批用该命令清掉历史误归档的 `v1.7.0` 分片并收敛 54 项索引。
- **guard 写路径统一 + 回归修复（REQ-079 / REQ-080）**：`openfeel` 写子命令按子命令判定（默认档 deny，`kind=openfeel-write` / `reason=shell-openfeel-write`；裸 / `npx` / `node bin/openfeel.js` 三载体同判定，未登记动词仍 fail-open，新增写型子命令须同步改三张表）；`node <脚本> --check` 与不带 `--check` 同结论；`--publish` / `--tag` / `--push` / `--commit-archive` 全相位硬拒（`npm run release -- --publish` 同拒）；`--bump` 自己写 **5** 个版本字段（含 `dsh/package.json` 的 `requiresCli`），`checkVersionConsistency` 对缺失 / 旧值点名报错；`node dsh/test/guard.js` 从 198/203 恢复 **203/203**（修 B3 回归，5 条断言一字未改），引号内 `$()` / 反引号与 PowerShell `@()` 子表达式 fail-closed；新增 `test/core/dsh-guard-suite.test.ts` 守护 guard 套件。
- **release 白名单稳健 + 发布参数收口（REQ-081）**：`2>&1` / `1>&2` / `2>nul` / `>$null` / `>/dev/null` 等纯重定向与 `| Select-Object` / `| head` / `| cat` / `| grep` 等只读管道尾不再让 `parseReleaseArgv` 报错，与裸命令同结论（`release-bump-allowlisted`，审计五字段全等）；`--publish` 等检测逐管道段扫描；分组符 / 命令替换 / 反引号包装归一化后再判；非命令位 `node -e` 不再零审计放行；guard 套件 **212/212**。带非空目标的重定向、输入重定向、单 `&`、非只读管道尾照旧不享受白名单。
- **只读白名单补漏（REQ-082）**：`openfeel flow archive list/show`、`lint fill`（无 `--fix-plan` 时只读）、`dashboard --json`、`flow health --fix --dry-run` 判只读；写形态（`archive <stage>` / `archive delete` / `config set` / `lint fill --fix-plan` / `health --fix` 非 dry-run）照旧判写；`npx -p/--package` 包名不再当程序位 / 载体。
- **`req plan` 通道 + 文档口径（REQ-083）**：`openfeel req plan --text/--file` 与 `feel_req action=plan`（支持 text 或 file，写不实/失败 exit 非 0 零写盘，**工具数仍 15**）；文档声明「人类终端 CLI 写命令 vs DSH agent 只用 `feel_*` 工具」通道，修掉 ADAPTER 的旧版本号 / guard 计数、`dev sync` 口径矛盾与 release 示例只写 PowerShell 尾的问题。
- **版本线收敛 + 发布闸硬化（REQ-084）**：原 1.6.6–1.6.9 四个未 push / 未发布中间版本收敛为唯一一次 1.6.6（四个 `flow-archive` 版本分片保留）；agent 只能 `node scripts/release.mjs --dry-run` 预演，`--bump … --confirm` 与 `npm run release -- --bump … --confirm` 均被 guard 以 `release-bump` / `shell-release-bump` 硬拒（「版本 bump 只能由人在外部终端执行；agent 只能 `--dry-run` 预演」），真实 bump 由人在外部终端执行；距上次发布 `< 24h` 再发 patch 硬拒 **exit 1 零写盘**（`--confirm-twice` 保留兼容但已废弃、不再能绕过）。
- 版本 1.6.6（root / dsh lockstep、`package-lock.json` 同步、`requiresCli >=1.6.6`）。升级：`npm i -g openfeel@latest` → `openfeel setup` → 重启 harness。

## v1.6.5 — 克制机制：版本只在发布窗口动 + `config unset` 配置删除入口

- **`openfeel config unset <key>`**：项目配置终于有了**删除入口**（此前只能手改、而 `config.yaml` 受 guard 保护 —— agent 改不了）。支持 `defaults.X` 单键（不限 schema，退役键也能删）、`defaults` 整段、无点号的**顶层段**（如旧项目的退役 `models:`）；同一 YAML Document 删除后原子写回，**注释、行内注释与其它键序全部保留**。键不存在 → exit 1；`--json` = `{schemaVersion,key,removed,path}`（不存在时末位追加 `reason`）；`--global` 不支持（不覆盖 profile 键域）。DSH 侧以 `feel_verify action=config_unset` 复用，**工具数仍 15**。
- **`npm run release -- --bump patch|minor|major`**：版本**只在发布窗口动** —— 目标版本由上次发布基线递增（不取当前 `package.json`），已等于目标时打印 `no-op` 且零写盘（不会顺手变成下一个补丁）；真实 bump 写 4 个版本字段、必须 `--confirm`（**只约束 `--bump`**，`--publish` / `--push` 语义不变），`minor` / `major` 必须给 `--reason`。
- **发布前看得见本批次**：`--bump` 先打印「REQ / 阶段 / 改动文件」清单，只含 `target_version` = 目标版本或关联该版本阶段的 done 需求（**旧的 done 被过滤**）；距上次发布 < 24h 再发 patch 会明确 warn，并要求 `--confirm-twice` 二次确认（本版只 warn，硬门登记后续）。
- **提示词里的版本纪律**：版本是发布信号不是开发里程碑、一次发布=一个批次（同批需求拆阶段不拆版本）、新想法进 backlog、同批不连发 patch、结构性才 minor、破坏性才 major —— 写进 feel_mode 提示段（仍在 1200 字符 / 25 行预算内）与 `DEV_CORE` 规则，`docs/VERSIONS.md` 同步给出五条发布指标口径（只定义、不采集）。
- **审查与计划模板加「克制」判据**：reviewer 新增过度设计五条（不必要抽象 / 新依赖 / 兼容层 / IO 分支 / REQ 外公开契约），计划外改动必须落 blocking REV；planner 计划结构新增「不做清单」与「允许改动」两节。
- **发布预演不再被门禁拦死**：guard 只放行仓库自身 `node scripts/release.mjs` 的纯 dry-run（`--dry-run` / `--skip-build`），且绑定「含 `.openfeel/` 的项目根」—— 真实发布参数、TEMP / 仓外同名脚本照旧拒绝；migrate / update 的全局配置测试与真实 home 隔离（真实文件零写入）。
- 版本 1.6.5（root / dsh lockstep、`requiresCli >=1.6.5`）。升级：`npm i -g openfeel@latest` → `openfeel setup` → 重启 harness。

## v1.6.4 — 清理债：model 死文案/死分支、验证计数与 config models 迁移提示

- **model 死文案与死分支清理**：`model.get.inconsistent` / `model.get.shadowed` 两条 i18n 文案（中英各 2 行）与 `src/commands/model.ts` 的三段不可达分支删除；`GetModelResult` 的 `inconsistent` / `byScope.default` 字段与所有 `model --json` 键保留（契约稳定），`dsh/docs/compat/commands.md` 同步为「两分支已在 v1.6.4 删除（字段保留）」。
- **验证计数刷新**：DSH 适配器验证改为五套（契约 / 行为 / 门禁 / 写前自愈 / 真实注册表），`dsh/ADAPTER.md` / `dsh/README.md` / `dsh/ACTION-GUIDE.md` 三处同源旧值一次修正，并标注 2026-11-26 快照。
- **旧项目 config 迁移提示**：`docs/GETTING_STARTED.md` 说明旧项目 `.openfeel/config.yaml` 的 `models:` 段不生效、可整段手动删除（受 guard 保护只能人工改），删除后重启会话；`openfeel init` 新项目已无该段。
- 版本 1.6.4（root / dsh lockstep、`requiresCli >=1.6.4`）。升级：`npm i -g openfeel@latest` → `openfeel setup` → 重启 harness。

## v1.6.3 — 彻底不预设模型：移除 opencode agent 默认、框架注入与厂商名残留

- **opencode agent 模板去 `model`**：10 份（executor / explorer / reviewer / utility / vision × 双语）frontmatter 删掉 `model: deepseek/deepseek-flash`；部署到 `~/.config/opencode/agents/` 的副本同样不带 `model`，你的 global / project 设置不再被框架默认遮蔽。
- **框架不再注入 agent 模型**：`buildGlobalOpencodeFrameworkObj()` 只剩 `$schema` / `default_agent`，不再向你的 `opencode.jsonc` 补 `openfeel-vision` / `openfeel-reviewer` 的 `{ model }`；你已写的 `agent.*.model` 原样保留（深度合并不清理）。
- **`openfeel model` 两层语义**：`set --scope default` 明确拒绝（exit 1，提示改用 global / project）；`get --scope default` 恒「未显式设置」（`model:null,source:null`）；生效链 `project > global > 平台默认`。`byScope.default` 键与 JSON `source` 字段保留（契约稳定）。
- **文案面去厂商名**：`agents-md` / `claude constraint` 的视觉行改为「多模态模型（由平台提供）」；8 处 agent 正文「（如 DeepSeek V4 Pro）」改为「（例如你选择的模型）」；4 个 skill 不再把 deepseek 系列当默认 / 主力 / 异种，`openfeel-cli-usage` 正文改按两层叙述。
- **DSH 适配器**：`feel_model` 的 `scope` 枚举去掉 `default`（两层级），`requiresCli` 抬到 `>=1.6.3`；`dsh/docs/compat/commands.md` 的 `model` 小节同步。
- 版本 1.6.3（root / dsh lockstep、`requiresCli >=1.6.3`）。升级：`npm i -g openfeel@latest` → `openfeel setup` → 重启 harness。

## v1.6.2 — 默认不预设模型（平台/会话选什么就用什么）

- 默认配置模板不再写死 `models`（此前 `deepseek-v4-pro` / `deepseek-flash` / `glm-5.1`）；打开 DSH 选 deepseek-flash、打开 Claude 选 sonnet，就用所选模型。
- `models` 段保留为可选 Awareness（读兼容，仍不生效）；`openfeel init` 生成无模型配置。
- 规则登记到 `dev_core`、`DEV_CORE` 模板与 README/命令文档；版本 1.6.2（`requiresCli >=1.6.2`）。

## v1.6.1 — 发布链路一条命令 + 可信增量（审查相位 / 需求计划 / 遵守率）

- **一条命令发版**：`npm run release` 串起 version → build → publish → market → archive-commit → tag；**默认零真实发布**，唯一真实发布开关是 `--publish`（先 `npm whoami`，失败早停并提示 `npm login`，不打印 token）；`--dry-run` 本地预演、`--notes-only` 只生成 CHANGELOG 草稿（**不覆盖 `CHANGELOG.md`**，人工确认后手工合并）、`--commit-archive` 只提交归档产物白名单、`--tag` 才打 tag。
- **审后仍可改文档与夹具**：`review_passed` / `test_passed` 相位放行 `docs/**`、根级 `*.md`、`test/fixtures/**`、`dsh/test/fixtures/**`（审计 `doc-asset-phase`），`src/**` 与 `test/core/**` 仍拒；`--force` 统一为一份 `GateOverride` 审计（含 `from`/`to`）。
- **需求审查相位**：新增 `review_pending`（`in_progress → review_pending → done`，可回退；旧直连移除，`--force` 留痕）；`req claim/advance/complete --json` 落地，缺审 / 缺验分别返回 `REQ_REVIEW_REQUIRED` / `REQ_VERIFY_REQUIRED`。
- **需求级计划一条命令**：`req plan`（固定路径 + 四节骨架，写实判据复用 `filled.ts`，已存在默认拒绝、`--force` 才覆盖）；`req body --from` 一次导入多节（元信息小节受保护）；`lint fill --fix-plan` 只补缺失计划（`created[]`/`skipped[]`，仍恒 exit 0）；`--text` 多行 / CRLF / `###` 字节保真，DSH 适配器改走临时文件。
- **流程债看板**：`dashboard --json.flowDebt` 四键 `emptyBody` / `missingPlan` / `unstamped` / `devStale`，与 `lint fill` 同源。
- **派发闭环与遵守率**：`feel_dispatch action=finish` 按 `dispatchId` 原地补写 `closing{status,artifacts,durationMs,summary}` + `closedAt`（幂等）；`feel_status.dispatch` 增 `open[]` / `closedRatio`；`feel_verify action=adherence` 输出四指标（`main_write_ratio` / `subagent_per_req` / `sync_gap` / `violation_rate`，每项 `{value,definition}`，样本不足 `null`）。
- **guard wrapper 静态分类**：`pwsh -File` / `cmd /c` / `bash <脚本>` 读脚本内容后按同一套分类递归判定；UTF-16LE+BOM 解码命中；GBK 不解码 → `undecidable`（warn，`strict` 仍拒）并写审计含 `wrapper` / `scriptPath`。
- **JSON 契约**：51 个成功出口 / 52 个注册 `--json` 选项（新增 #47~#51）；错误码表 20 行。`release` 脚本的 `--json` **不计入** CLI 出口表。
- **升级**：`npm i -g openfeel@latest`；`openfeel-dsh` 与本包 lockstep 到 1.6.1（`requiresCli >=1.6.1`）。

## v1.6.0 — 流程可信：正文写实、执行前计划、主会话只调度

- **需求正文有唯一写入口**：`openfeel req body <id> --section 摘要|目标与验收 (--text|--file)`（`--json` 出口 #45）；空壳需求在**状态流转**（`→scheduled` / `→in_progress` / `→done`）时被 `REQ_BODY_GATE` 拦住（认领不校验正文；`--force` 由 `advance` / `complete` 写 waiver + 审计留痕）。`openfeel lint fill`（出口 #46）列出空壳正文 / 缺计划 / 空阶段文档，**恒 exit 0**（advisory）。
- **执行前必须有计划**：进入 `exec_running` 要阶段 `plan.md` 与每个在办需求的 `.openfeel/plan/reqs/REQ-NNN.plan.md` **存在且写实**（`STAGE_PLAN_GATE`；`flow stage reset --to exec_running` 同口径）；`→done` 前计划被改动须写实 `## 偏差与回写`（`REQ_PLAN_DEVIATION`）。
- **全模式强制 plan → exec → review**：`general` 需求与零关联阶段需求在 `→in_progress` 前也要有计划（`REQ_PLAN_GATE`）；阶段级 `general` 转移表仍为空（阶段级 general 依旧不合法），改的是**需求生命周期**，不是转移表。
- **DSH 适配器**：工具 13 → **15**（`feel_dispatch` 派发台账 + `feel_dev`），提示词压到 ≤1200 字符 / ≤25 行并加每轮提醒（降级档已落地）；`openfeel.requiresCli` → `>=1.6.0`。
- **JSON 契约**：46 个成功出口 / 47 个注册 `--json` 选项（补登 #44 `dev clean`，新增 #45/#46）；错误码表 15 行（`STAGE_PLAN_GATE` / `DEV_SYNC_STALE`）。
- **升级**：`npm i -g openfeel@latest` → 重启 DSH；存量 48 份空壳不批量回填，首次流转补正文或 `--force`。

## v1.5.25 — 按数据提速（需求记账合并 + 等待改事件）

- **一条命令开单**：`req add --claim --stage --start` 直接到 `in_progress`；配合 `req complete`，一个需求 2 条命令收口。
- **等待不再轮询**：`feel_next` 给出 `waitStrategy`，系统提示新增「效率」节（等待用完成通知 / `wait_agent`，批量优先，记账合并）。
- **研究结论**：`feel_*` 只占墙钟 3.9%（CulaHub）/ 0.6%（本仓）；提速真正靠减少后台等待与构建/测试粒度，见 `docs/research/workflow-speed-2026-11-20.md`。
- **明确不做**：写工具自带快照 / 去掉 preflight 读（收益约 1 分钟，风险是盲写）。

## v1.5.24 — 状态可信 + 收口提速

- **状态类文件自动维护**：`dev/current.md` 与 `dev_last.md` 同吃受管块（不再停留模板）；块内列出全部关联需求与完成度；`stage.status` 按相位投影（`planned/coding/testing/...`），`health --fix` 可迁移存量。
- **一条命令收口**：`req complete` 支持从 `draft` 直接跑完 `scheduled → in_progress → review → verify → done`。
- **归档自动提交**：`flow archive` 结束自动提交归档产物（范围化暂存 `.openfeel/**`，不卷 WIP）；`--no-commit` 可关。
- **误导修正**：`--by` 缺省 = 项目用户（记录里另存 `session`）；DSH 回显改 `bySource`；阶段收口提示改为「可继续加需求」。
- **历史清理**：`dev clean --legacy --include-archive --yes` 清理旧模板与陈旧轮换归档（默认关闭、需确认）。

## v1.5.23 — 六期反馈落地（CulaHub 66 轮实践）

- **记账变轻**：`req complete`（review + verify + done 一次收口）、`req add --claim --stage`（开单+认领+关联一次完成）、`--by` 可省（缺省写会话标识）。
- **仓库卫生**：新增 `openfeel dev clean`——运行态文件（`.sync.json` / `sessions.json` / `guard-state.json` / `.preflight.json` / `guard-audit.jsonl`）默认不入库；`init` 为新项目补 ignore；门禁放行 `git rm --cached` 这类纯索引操作。
- **终止语义**：`req waive`（显式放弃，移出阶段 done 门并留痕）、`req trivial`（docs/文案类免审验标记）。
- **看得见**：`stage status` 新增 `progress`（需求完成度 / 最老进行中 / 相位进入时间）；`feel_next.example` 按相位给一条最小示例；`feel_status.recovery` 给出交接摘要位置与失败提示。
- **纠错**：`feel_req` 的 done 门描述不再要求「全部关联阶段 done」（实际只需阶段进入 `exec_running` 及之后）；删除 `feel_flow.result` 死字段；`metrics.json` 的失败数不再恒为 0。
- **未做**：`feel_next` 的 `goal` 上下文（依赖 DSH 宿主 API）、`criteria` 升级为 done 门判据（会拒绝存量阶段）。

## v1.5.22 — 适配器页面以 OpenFeel 为主

- **`openfeel-dsh` 页面重排**：先介绍 OpenFeel 本身（是什么、解决两个问题、版本与阶段、待办清单、两种模式、记录位置），然后说明「这是 OpenFeel 在 DeepSeek Harness 上的适配版本」；安装章节后移。
- **适配细节后置**：工具面、命令面、系统提示、写入门禁、验证、目录结构和已知限制统一放进「适配细节」，普通用户不需要读。
- **无行为变化**：纯文案与页面结构改动。

## v1.5.21 — 文档通俗化

- **README 重写**：开头先讲两个实际问题（AI 聊久了会忘事、做事容易跳步骤），再讲版本与阶段、待办清单、两种使用方式，以及记录保存在项目文件夹；命令与适配器细节保留在后半部分。
- **适配器页面同步**：`openfeel-dsh` 的 npm 页面（`dsh/README.md`）改成同样的通俗说明，讲清它做什么、不做什么，以及两种安装方式。
- **无行为变化**：配置值、解析层级和门禁都不变，按原方式升级即可。

## v1.5.20 — 适配器独立发 npm（社区市场可安装）

- **`openfeel-dsh` 独立包**：适配器 `dsh/` 随 CLI 同步发布为独立 npm 包（版本 lockstep、`requiresCli` 声明所需 CLI 下限），社区插件市场可凭 npm 身份收录并一键安装；单仓打包发布（`npm publish ./dsh`），不需要镜像子仓库。
- **安装方式二选一**：`dsh plugin add openfeel-dsh`（市场/npm）或 `openfeel setup --tools dsh`（本地 link）；两者都会写 profile 依赖，**不要叠加**（setup 会覆盖为 link）。CLI 始终需要全局安装（门禁在 CLI 内）。
- **市场两条路径**：DSH 官方「发现」页用 `docs/market/index.json`（git 源，索引固定 commit）；社区市场（awesome-dsh-plugin / dshmarket / 1024Store / dshbase / dsh.market）用 npm 包 `openfeel-dsh`。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup` → 重启宿主。

## v1.5.19 — 术语定名 + DSH 市场索引

- **两种模式的正式称呼**：`feel_mode: enabled` = **Feel Mode（流程模式）**，`disabled` = **Free Mode（自由模式）**。配置值、解析层级与门禁行为不变；DSH 提示词状态行改用这两个称呼。
- **README 重订**：新增「两种模式」对照（行为 / 适合场景 / 默认 / 切换命令），并说明 `feel_mode` 与 `workflow_mode` 是两个正交开关——前者决定是否强制流程，后者决定走流程时的关卡密度。
- **DSH 市场索引**：新增官方 format 1 索引 `docs/market/index.json`（git 源 + 固定 commit + `path:/dsh`，版本随每次发布生成），配合 GitHub Pages 即可在 DSH「发现 → 添加索引源」中添加；dsh.market 等社区市场的收录方式与限制见 `docs/research/dsh-plugin-market-landscape.md`。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup` → 重启宿主。

## v1.5.18 — 默认宽松（feel_mode 默认值 enabled → disabled）

- **默认值翻转**：全新安装 / 全新用户未做任何配置时，`feel_mode` 有效值为 `disabled`（宽松）：不强制建需求/阶段、`preflight` 只提示、DSH 提示词渲染「自由模式」；是否建需求/工作流由 AI 自行判断。
- **显式钉死仍可用**：项目 `.openfeel/config.yaml` 的 `defaults.feel_mode: enabled` 或全局 `preferences.feel_mode: enabled` 仍优先（项目 > 全局），严格门禁与提示词行为不变；`init` 模板默认仍**不写键**，注释说明如何钉死严格。
- **边界不变**：解析层级、即时生效、状态机 / `done` 门 / 阶段验证门 / 归档判据 / blocking REV / 写入门禁全部保持；已显式配置 `feel_mode` 的项目行为完全不变。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup` → 重启宿主。

## v1.5.17 — feel_mode 开关（默认按门禁走流程，可软关闭）+ 需求 ID 归档感知

- **新开关 `feel_mode: enabled|disabled`**：`enabled`（默认）= 现状（要求/催促创建需求与阶段、`preflight` 先读后写严格生效）。`disabled` = **软关闭流程强制**：不强制建需求/阶段（`workflowGate` 的 `no-active-stage` 换为 `feel-mode-off`，不催办、无标题告警）、`preflight` 从 `strict` 降为 `warn`、DSH `<feel_mode>` 提示切「自由模式」——是否建需求/工作流由 AI 自行判断。
- **`disabled` 的边界（刻意保留）**：状态机合法性、`done` 门、阶段验证门、版本归档判据、blocking REV 门、写入门禁（禁止手改 `flow.json` / `status.md` / `pipeline.yaml` / `config.yaml`）、`guard-*` 门禁失活告警。归档 / 发布仍需用户确认。
- **配置层级与即时生效**：项目 `.openfeel/config.yaml` 的 `defaults.feel_mode` > 全局 `~/.config/openfeel/profile.yaml` 的 `preferences.feel_mode` > `builtin=enabled`；`config get --all` 变五键、`config get --global` 变七键、`config effective feel_mode` 带来源；适配器每轮现读，改完当轮生效（`feel_status` / `feel_next` 输出 `feelMode`）。该键**无阶段级字段**（`--sync-stages` 会报 `skipped-no-field`）。
- **配套修复**：`meta.last_req_seq` 原不感知归档，归档过的需求 ID 会被复用（本仓 v1.5.8 归档 REQ-025~030 后计数器仍为 24）。现在 `flow archive` 在移除需求前抬升计数器，`req add` / `req split` 分配前并入 `.openfeel/flow-archive/*.json` 的最大号。

## v1.5.16 — 一致性收尾（checkpoint 计数 / done op 告警降噪 / 文档明确）

- **`checkpoints.exec.attempts` 同步**：`attempt` 后不再出现「顶层 `attempts=1`、`checkpoints.exec.attempts=0`」的漂移；pass / fail / 重试耗尽三条路径一致。
- **done/failed op 不再报空模板告警**：`flow ops list` 只对可推进状态提示「模板未填充」；`fill` 仍如实反映模板填充度（不伪装已填充）；`flow health` 的空模板项保留数据卫生口径（含 done）。
- **`plan scheme remove` 保护收紧**：尝试过一次（`exec.attempts>0`）的 op 默认拒绝注销（`--force` 可越过）——此前该子句因计数恒 0 是死代码。
- **文档澄清**：`req claim` 只写 `owner`/`claimed_at`，**不改状态**（推进用 `req advance`）；第 4 类 shell 判定是**非阻断告警**（审计 + 一行 stderr），已知安全命令用 `OPENFEEL_SHELL_ALLOW`（`||` 分隔、整条全等）白名单；`plan scheme remove` 删除 `done` 或存在 checkpoint 进展的 op 需 `--force`。

## v1.5.15 — owner 缺省链修复（unknown 哨兵回落 git config）

- **问题**：`.openfeel/.info.json` 一旦持久化成 `{"user":"unknown"}`（init 时 git 未配置），`getUserName` 会把它当真实用户名直接返回，**不再回落 `git config user.name`**，于是 `feel_req claim` 永远要求显式 `--owner`。
- **修复**：`unknown`（trim + 大小写不敏感）与空串都视为「未解析」，继续读 `git config user.name`；两源皆无时才返回哨兵 `unknown`，`req claim` 仍给出「请显式传 --owner」的可操作提示。
- **自愈**：`ensureInfoJson` 遇到已存在的 `user` 为空/`unknown` 且 git 身份可用时写回真实用户名（`lang` 与正常用户值不覆盖；git 不可用时不写 `unknown`）。

## v1.5.14 — 外部长会话反馈修复（op 落盘 / preflight / 归档收尾 / 门禁体验）

- **op 结果真正落盘（OF-02）**：`flow attempt --op op-001` / `flow retry --op op-001` 支持当前阶段短 ID（当前阶段优先 → 全 stages 唯一命中）；未找到或歧义会列出候选并非 0 退出，不再「打印成功但什么都没写」。`flow advance --op` 回显解析后的 `stage.op`。
- **归档前可见性**：`flow archive` 人类模式会在写盘前提示候选阶段内未完成的 op 与工作区未提交改动；`--json` 载荷不变。
- **长任务不再被 preflight 打断（OF-03）**：窗口可用 `OPENFEEL_PREFLIGHT_MAX_AGE_MS` 放宽（缺省仍 10 分钟），CLI / `flow health` / 适配器同源；适配器写命令前若账本过期，会先真实读一次状态再写。
- **归档后可以收尾提交（OF-04）**：新增 `git-commit-idle`——无活跃阶段（`stages` 空或 `pipeline.phase=done`）时，单条直连且无仓库改写的 `git commit` 可提交 docs/源码收尾（纯 `.openfeel/**` 仍走书账窄口）。
- **建议命令与提醒更准（OF-05 ~ OF-08）**：`flow next` 建议改走通过路径（`review_passed` / `test_passed`），`archiving` 前提示先 `stage verify`，关联需求全部终态时提示阶段可收口；`OPENFEEL_SHELL_ALLOW` 可白名单**整条**不可判定命令；门禁审计命令截断 200 → 500 字符。

## v1.5.13 — 提交相位放宽与 skill frontmatter 修复

- **`git commit` 允许相位扩展**：`exec_running|archiving` → **`exec_running|review_passed|test_passed|archiving`**。审查通过或测试通过后即可提交，**不必先推进到 `archiving`**；写侧未放宽（源码写与整树 git 写仍只认 `exec_running`），未通过相位（`review_pending` / `test_pending` / `*_failed` / `plan_*` / `scheme_*` / `done`）仍拒，拒绝时会按 commit 分叉并列出四个允许相位。
- **`openfeel-cli-usage` skill frontmatter 修复**：`SKILL.md` 的 `description` 是未加引号 YAML 标量，`出口 #43` 里的裸 `#` 被当成注释起点，解析值停在 2455 字符——v1.5.10 / v1.5.11 / v1.5.12 三段能力串与触发末句全部丢失。改为 `出口 No.43` 后解析长度回到 **2766**，能力串全部可见；并新增 S6 回归测试（生产 `splitFrontmatter` + 2766 长度锚 + frontmatter 段专属 `/\s#/` 阴性断言 + 注入副本同步）。

## v1.5.12 — 门禁自愈与 git 边界（`guard-stale` 修复）

- **修复 `guard.stale` 重启后永久为 true**（外部项目报告的缺陷）：`guard-state.json` 的身份三键（`pid` / `hostStartedAt` / `loaded_hash`）只来自当前运行时，不再继承旧文件；`stale` 判定只认 `pid` + `loaded_hash`，删除 `host-started-at` 误报（多 profile / 多宿主下时间比较必然误报），HMAC 失配只降级为 `hmacWarn` 可见提示、不再判 stale。**此刻起不再需要删掉 `.openfeel/dev/guard-state.json` 来恢复门禁。**
- **受支持自愈**：重启后首次任意 `feel_*` 自动修复（只针对 `pid` 缺失 / `pid` 已死的陈旧状态；活异 pid 与 `loaded_hash` 失配保持不动——前者防多宿主互写，后者是「适配器已更新但宿主未重启」的信号）；DSH 侧显式入口 `feel_verify action=health fix=true`（`dry_run` 零写盘，结果见 `data.health.guardRepair`）；marker 缺失 / 不完整 → 明确报 `marker-missing` / `marker-incomplete` 且零写盘；`OPENFEEL_GUARD_SELF_HEAL=off` 可关闭自动自愈。
- **dsh 测试隔离**：新增 `OPENFEEL_GUARD_DIR`（沿用 `OPENFEEL_ADAPTER_HOST_PATH`），四套 dsh 测试不再覆写真实宿主的 marker / guard-state。
- **`git commit` 纯书账放行**：单语句、直连 git、无重定向与进程替换、无 `-c` / `-C` / `--git-dir` / `--work-tree`、无改写仓库的 env、无不可判定形态、且待提交路径全在 `.openfeel/**` —— 七条件全满足才放行。
- **git 外部执行白名单**：`-c` / `--config-env` 与 `GIT_*` 环境前缀改为白名单（只放 `user.name` / `user.email` / `color.*` / `core.quotepath` / `core.autocrlf` / `core.safecrlf` / `i18n.*` 与 `GIT_AUTHOR_*` / `GIT_COMMITTER_*` 六项），其余硬拒。
- **可读性修复**：`setup --tools dsh` 在显式 `--dsh-profile` 且还有其他 profile 时于 stderr 提示「其余保持原样」，`SetupResult.dsh.profileScope` 记录 deployed / skipped；`feel_status` / `feel_next` 不再把 `guard-stale` 等门禁原因误报成「无活跃阶段」。

## v1.5.11 — 写入门禁加固（shell 守卫 / 受保护路径 / fail-closed / chore 收窄）

- **与 v1.5.10 同批发布**：npm 上线版本为 **1.5.11**，`1.5.10` 未单独发布。
- **shell 纳入守卫**：`bash` / `pwsh` 四类判定——受保护路径与 `openfeel` 写命令**硬拒**；源码与 git 工作区写按目标判定；构建产物（`dist` / `build` / `out` / `target` / `.next` 等）豁免；不可判定只告警。`npx vitest` / `npm run build` / `git status` 不误杀。
- **受保护路径扩展**：`chore.json`、`dev/.preflight.json`、`dev/sessions.json`、`dev/guard-state.json`、`pipeline.yaml`、`config.yaml`、`metrics.json`、`flow-archive/**`、`checkpoints/**`、`requirements/*.md`、`log/guard-audit.jsonl`、`dsh/cordis.patch.yml` 只能经 CLI 写入，堵住 agent 手写状态文件自提权。
- **豁免收窄**：代码目录（`src` / `test` / `scripts` / `dsh` / `bin`）内 `.md` / `.css` / `assets/*` 不再按文档放行——先判目录、再判扩展名。
- **cwd 六环 + fail-closed**：解析不到工作区时显式拒绝并自我暴露（`guard-state.json` 落 `os.tmpdir()` 全局路径 + stderr 告警），不再静默放行；`.openfeel/dev/guard-state.json` 记录 `pid` / `loaded_hash` / HMAC，`feel_status` / `feel_next` 的 `guard` 段对不上即 `stale`。
- **Win32 路径归一化**：尾点 / ADS / 8.3 短名在判定前归一，路径别名不再绕过。
- **`chore` 收窄为纯人类通道**：窗口上限 30 分钟（`--ttl-min 1..30`），源码写入须显式 `--source`。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup` → **完全退出并重启宿主**（guard 只在宿主重启时重新注册）。详见 [CHANGELOG](../CHANGELOG.md#1511---2026-11-04)。

## v1.5.10 — 项目看板（dashboard）

- **新增 `openfeel dashboard [--json] [--out <file>] [--open]`**：聚合需求看板（7 状态）/ 阶段进度 / 版本发布门与归档历史 / 阻塞 REV 与流程健康，默认生成**单文件自包含 HTML**（`.openfeel/tmp/dashboard.html`），零外链、零网络请求、零可执行脚本，双击 `file://` 即可打开。
- **`dashboard --json`（成功出口 #43）**：10 键固定序；与 `--out` / `--open` 互斥；**快照命令**（`health.ok=false` 仍 exit 0）。
- **兼容性**：JSON 契约升为 **43 成功出口 / 44 注册 `--json` 选项**；既有 42 个出口零改动。
- **与 v1.5.11 同批发布**：`1.5.10` 未单独发布。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup`。详见 [CHANGELOG](../CHANGELOG.md#1510---2026-11-04)。

## v1.5.7 — 需求导向：阶段长期开启 + 需求完成与阶段关闭解耦

- **阶段 = 版本容器**：默认按当前小版本开一个阶段并**保持 `exec_running`**，一个阶段容纳多个需求；不再「每做一个需求就建/推进/关闭阶段」。无开启阶段时才开新阶段。
- **需求完成与阶段关闭解耦**：`req advance --to done` 在零关联阶段时可直接完成，或关联阶段已进入 `exec_running` 及之后相位（`plan_*` / `scheme_*` 仍拒绝）；聚合自动收口语义不变（零关联仍不误判）。
- **归档 / 发布只在用户确认后**：只有用户明确「归档/发布这个版本」时才推进阶段到 review/test/archiving/done 并 `feel_archive create`；AI 可在需求规模足够时**建议**归档，但不得自行归档或发布。
- **适配器**：提示段、`workflowGate` 与写入门禁文案改为需求导向；`feel_status` 默认 compact（`detail:"full"` 取全量，转移表用 `feel_flow action=phases|mode` 现取）。
- **阶段目录防复用**：`plan stage add` / `flow stage add` 目标目录已被其它阶段（完整 stageId）占用或该阶段已归档时拒绝，并给出建议新编号。

## v1.5.6 — 批次：preflight 写命令全覆盖 + 需求正文命令名校验

- **需求正文命令名校验（新增）**：`openfeel lint req [--json]` 扫 `.openfeel/requirements/*.md` 里的行内反引号命令名，剥 `openfeel` 前缀后沿**真实命令树**解析。**A 类**（命令路径无法解析，如 `stage deps` / `flow review_add`）→ 报错并 **exit 1**；**B 类**（疑似命令组 / 参数写成命令名，如 `op create` / `archive create`）→ 只提示、**exit 0**（advisory 永不阻塞）。带位置参数的正常写法**不会误报**（`openfeel stage set stage-01` / `config get workflow_mode` / `model get openfeel-executor`）。`--json` 恒七键（比其它 lint 出口多 `suspects` / `unknownCount` / `suspectCount`）。
- **抑制标记（两档）**：行内 `<!-- lint-req:ignore -->`、区间 `<!-- lint-req:ignore-start -->` … `<!-- lint-req:ignore-end -->`；**只用于正文按定义要引用错误命令名**的场合（bug 例证 / 历史差异记录），不用于掩盖真实错误名。漏写 `ignore-end` 会在 **stderr** 告警（不静默、不改退出码），人类输出首行显示「抑制 N 行」。
- **覆盖到全部状态写命令**：34 个命令 / 36 个门位统一收敛到单一 helper（`src/commands/shared/preflight-gate.ts`）；`src/core/preflight.ts` 判定源零改动。
- **顺序约定**：参数校验先于 preflight（非法 `REV-999` / `op-999` / 阶段 ID / `--to` 先报参数错误）；`stage task --add` 与 `flow review update` 等此前不可达 / 被遮蔽的门位补齐。
- **dry-run 免门（10 处）**：`--dry-run` 永不被门拒绝，保住「试探 → `flow next` → 真执行」路径；其中 `flow repair --dry-run --backup` 会**跳过备份**（预览模式不写任何文件，也避免用损坏的 `flow.json` 覆盖原本可用的 `.bak`）。
- **恢复通道（2 处）**：`flow repair` / `flow checkpoint restore` 在 `flow.json` 不可读时放行（否则 strict 永久死锁）；状态可读时仍受门。
- **零写盘**：strict 拒绝时 `flow.json` / `status.md` / `config.yaml` / 归档与 `.bak` 全部不落盘（含 `repair --backup`、`config set --sync-stages`）。
- **流程健康（新增，零运行时开销）**：`flow metrics` **人类输出**追加「流程健康」三行——resumed 比例（分母只含带布尔 `resumed` 的 `advance_stage_phase`，`reset_stage_phase` 不计入）、`plan_pending → plan_review` 平均停留（窗口内逐事件配对，锚点复用唯一实现）、最近 preflight 年龄（只读账本，**不刷新**账本）。窗口 = 最近 200 条日志；0 样本输出「无数据 / 无样本」而非 `0.0%`（「没测到」≠「测到为零」），resumed 行恒外显「另有 N 条不可判定」。
- **适配器 `observability`（只增不改）**：`feel_status` / `feel_next` 追加 `observability`（`stale` + `preflightAgeMs` / `preflightOk` 复制副本 + `statusSync` 三键 + 一句摘要）。`preflight` 账本在 snapshot **之前**读取，年龄反映「上一次读状态 → 现在」，不会被本次调用刷成 ~0。
- **兼容性**：无新增错误码；**JSON 契约新增出口 #41 `lint req`（41 成功出口 / 42 注册选项）**，既有 40 个出口键集/键序/类型零改动、错误码表恒 13 行；`flow metrics --json` 键集恒 `schemaVersion,agents`（健康块仅人类输出）；适配器既有字段全部保留、新字段尾部追加。36 个门位中 4 个所属命令注册了 `--json`（`flow advance` / `flow archive` / `req split` / `flow health --fix`；后两者为 legacy 三键，拒绝值 `preflight-required`）；`chore` / `dev sync` / `config set-lang` / 顶层 `archive <stage>` / 顶层 `migrate` 不在接入面（排除清单见 [commands.md](commands.md#preflight-写命令闸v156)）。
- **已评估、显式降级到 1.5.7**：`preflight` 拒绝次数 / `feel_next` 调用次数 / 主会话直写与自审占比——都需要新增埋点或写盘计数器，违反「零运行时开销」边界，本批次不做。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup` → **完全退出并重启宿主**。详见 [CHANGELOG](../CHANGELOG.md#156---2026-10-31)。

## v1.5.5 — 批次：preflight 账本 + 适配器补闸 + 禁止 shell 写状态 + 审查独立性

- **preflight 账本**：`flow next` / `flow status` 记录 `.openfeel/dev/.preflight.json`；`flow advance` / `plan stage add` / `req add` / `req claim` 写前校验 10 分钟窗口。
- **默认策略**：用户 shell `warn`（仅 TTY 提示，不破坏脚本）；DSH 适配器 `strict`（未读状态拒绝，`detail.reason=preflight-required`）。
- **提示段**：状态写操作只能用 `feel_*`；禁止 shell 跑 `openfeel flow/stage/req` 写命令；fast 单轮审查也应由独立 reviewer，自审标 `self-review`。
- **兼容性**：无 JSON 契约变更（拒绝走既有 `INVALID_ARGUMENT`）；`feel_status`/`feel_next` 新增 `preflight` 字段。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup` → **完全退出并重启宿主**。详见 [CHANGELOG](../CHANGELOG.md#155---2026-10-31)。

## v1.5.4 — 批次：日志摘要 + 快照 revision/stale + 指标 + 闸门滥用提示

- **阶段日志摘要**：`flow log` 人类输出追加当前阶段的最近转换 / 最近失败 / resume 次数（从最近 200 条日志派生，不新增存储）。
- **快照 revision/stale**：`feel_status` / `feel_next` 返回 `revision` / `snapshotAt` / `stateUpdatedAt` / `stale`；`flow next` 缺失降级时明确提示。
- **观测指标**：`flow metrics` 人类输出追加 `flow.log` 条目/字节与活跃阶段数。
- **闸门滥用提示**：`plan_pending` 停留 >10 分钟时提示推进或合并/取消，避免为过闸建空阶段。
- **兼容性**：`flow next --json` / `flow metrics --json` 键集不变。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup` → **完全退出并重启宿主**。详见 [CHANGELOG](../CHANGELOG.md#154---2026-10-31)。

## v1.5.3 — 批次：派发契约 + 恢复包 + 结构化交接 + 同步去重

- **派发/返回契约**：`feel_next.dispatch` 给出 goal/context/boundaries/returnFormat；子 agent 禁读 `dev_last*` / `current.md` / `status.md` / `flow.json`，返回 ≤10 行；主会话只保留摘要。
- **恢复包**：`feel_status.recovery` 聚合 lastTransition、交接摘要（≤600 字）、nextAction；新会话一次调用即可恢复，无需先读全文。
- **结构化交接**：`dev_last` 交接摘要使用 `done: / next: / block:` 固定键；恢复包直接读取。
- **同步去重**：AUTO 状态未变时不重写 `dev_last`，只刷新同步时间，减少无意义写。
- **发布节奏**：改为批次发布（见文首「发布节奏」），本版为 1.5.3 批次统一发布。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup` → **完全退出并重启宿主**。详见 [CHANGELOG](../CHANGELOG.md#153---2026-10-31)。

## v1.5.2 — 流程入口闸（研究/方案不得跳过阶段）

- **违规根因**：把「调研」当纯只读任务，跳过 `feel_status` 与阶段创建；`docs/**` 原本任意相位可写，研究/方案产物没有阶段要求，写入门禁也无摩擦。
- **入口闸**：`feel_status` / `feel_next` 在无活跃阶段时返回 `workflowGate`（required/reason/message/actions），summary 前置警告。
- **研究产物守卫**：无活跃阶段写 `docs/research/**` 被拒；错误信息给出建阶段命令；chore 不能绕过；拒绝事件写 `guard-audit.jsonl`（`event=guard_deny`）。
- **提示段**：新增「流程入口」硬规则（先 `feel_status`；不得以调研/只读为由跳过阶段；纯只读问答例外）。
- **调研**：`docs/research/dispatch-persistence-2026-10-31.md` 给出 1.5.3（统一派发/返回契约 + 恢复包）与 1.5.4（结构化交接 + 日志索引）顺序。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup` → **完全退出并重启宿主**（适配器为 host module）。详见 [CHANGELOG](../CHANGELOG.md#152---2026-10-31)。

## v1.5.1 — 发布链路热修（package-lock）

- v1.5.0 发版脚本误把 `package-lock.json` 中 `natural-compare` 的 `1.4.0` 替换为不存在的 `1.5.0`，CI `npm ci` 失败。
- 本版仅修复锁文件三处；功能与 v1.5.0 完全一致。升级方式同 v1.5.0。

## v1.5.0 — 工作流瘦身（Only-Feel 写状态 / 日志降级 / 30 分钟 CLI 同步）

- **只有 Feel 写状态**：`dev_last*`、`dev/current.md`、`status.md`、`flow.json` 只由 Feel（主会话）更新；子 agent 一律不读不写，上下文由派发 prompt / 交接文档提供。
- **日志降级**：日志不强制；`flow.json.log` 由 CLI 自动维护（最近 200 条）。跨会话信息写 ≤5 行交接摘要；`openfeel-logging` / `openfeel-memory` 不再要求逐操作 / 会话结束写档。
- **节点 + 30 分钟同步**：`openfeel dev sync` 写 `dev_last.md` 的 CLI 受管简要状态块；`flow advance` 在首次 / 超过 30 分钟 / 节点相位自动同步；适配器 `feel_next` / `feel_status` 返回 `statusSync.due`，到期时只提示更新交接摘要。
- **兼容性**：不改相位机 / 审查 / 归档语义；无新增 JSON 出口；`dev_last.md` 手写内容保留。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup` → **完全退出并重启宿主**。详见 [CHANGELOG](../CHANGELOG.md#150---2026-10-31)。

## v1.4.0 — 写入门禁分层 + chore 微变更通道

- **静态展示资源与 doc 同层**：`.css/.scss/.html/.svg/.png/.jpg/.jpeg/.webp` 与 `assets/**`、`public/**` 在任意相位（含全部阶段 done）可写，不要求活跃阶段；**混合目标从严**（同时含源码与静态资源 → 按源码规则）。
- **源码底线不变**：`.rs/.ts/.js/.py` 等仍严格要求 `exec_running`；`.openfeel/flow.json` 与 `**/status.md` 仍禁止手改。
- **审计**：豁免放行与 chore 放行写 `.openfeel/log/guard-audit.jsonl`（谁、何时、写了哪些路径、相位/原因）。
- **`openfeel chore "<说明>"`**：承认「单文件、无接口变化、可肉眼验证」的微变更——无活跃阶段时开启 60 分钟写窗口（源码也可写），`--end` 收口、`--status` 查看；**不写入 `flow.json` 的阶段列表**，只留日志与 ephemeral `chore.json`；存在活跃阶段时拒绝（不绕过相位门）。
- **兼容性**：无新增 JSON 出口（`chore` 无 `--json`）；注册选项 41 → 43；相位机 / REV / 归档语义不变。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup` → **完全退出并重启宿主**（DSH 的 host module 不热加载）。详见 [CHANGELOG](../CHANGELOG.md#140---2026-10-30)。

## v1.3.5 — 统一 shell 工具推荐（Windows：Git Bash → PowerShell 7）

- **推荐口径**：Windows 下优先 `bash`（Git Bash），其次 `pwsh`（PowerShell 7）；macOS / Linux 使用 `bash`；默认不用 `cmd.exe`；同一任务内保持同一 shell，路径与转义按该 shell 书写。
- **落点**：① DSH Feel 系统提示（`<feel_mode>` 中文/英文各新增「命令执行」节）；② OpenFeel 全局约束模板（`agents-md` 与 `claude/constraint` 的跨 Agent 工具使用约束第 5 条）；③ `openfeel-tool-usage` skill 的工具名映射表注记。
- **边界**：仅提示与文档层；不改任何 CLI 命令、相位机、写入门禁或审查/归档语义。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup`（刷新全局约束）→ **完全退出并重启宿主**（DSH 的 host module 不热加载）。详见 [CHANGELOG](../CHANGELOG.md#135---2026-10-30)。

## v1.3.4 — 分发链路修复（适配器透传 / setup --check 三态 / 部署标记）

- **`feel_flow review_add` 透传 `--stage`**：DSH 适配器此前只透传 `--op`，导致 `feel_flow action=review_add --stage <id>` 始终报「请提供 --op 或 --stage」。v1.3.4 起 `op` / `stage` 二选一（皆缺 → `FEEL_BAD_USAGE`），fast 无 op 场景可直接在工具层挂阶段级 REV。
- **`setup --check` 三态化**：新增 `restart-required`——区分「适配器文件旧」（`mismatch`，重跑 `setup`）与「文件已新但宿主仍加载旧适配器」（`restart-required`，只需**完全退出并重启宿主**）。检测方式：`setup` 把适配器 `lib/**` 指纹写入 `update_state.adapters.dsh`，适配器在宿主启动时把实际加载指纹写入 `~/.openfeel/adapter-host-dsh.json`，`check` 比对两者。
- **部署版本标记修复**：`setup --tools dsh`（含「已是最新、跳过」分支）部署成功后刷新 `openfeel_version` / `last_update` 并写入 `adapters.dsh`，消除「setup 成功但 check 永远 mismatch」的死循环。
- **兼容性**：`update_state.json` 仅追加可选 `adapters` 字段（旧文件零迁移）；`setup --check --json` 键集/键序不变（`status` 取值扩展）；CLI 相位机 / REV 语义 / 写入门禁不变。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup`（会刷新部署标记）→ **完全退出并重启宿主**；若 `setup --check` 报 `restart-required`，重启即可，无需重跑 `setup`。详见 [CHANGELOG](../CHANGELOG.md#134---2026-10-30)。

## v1.3.3 — fast 模式结构性修复（反馈 13 项）

- **审查挂载点下沉**：`flow review add --op` 改可选，新增 `--stage <id>`；fast 阶段没有 op 时挂**阶段级 REV**（`op = stageId`，新增 `ReviewItem.stage`），blocking 门与 `archive <stage>` 摘要都能正确归属。
- **fast 返工边**：`review_passed → exec_running` 成为合法转移（`flow advance --reason "<整改原因>"` 落审计）；`review_pending → exec_running` 的同深度多义有显式 tie-break（仍优先经 `review_failed`，行为不回归）。full 表不变。
- **写入门禁按风险分层**：空工作区、全部为新增文件（`apply_patch` 须全部 `*** Add File:`）→ 放行并提示补账本；`docs/**` 与文档类扩展（`.md/.mdx/.txt/.rst/.adoc`）在无活跃阶段 / 非 `exec_running` 也可写（混合目标从严）；源码仍要求 `exec_running`。
- **聚焦与单一真源**：`plan stage add` 注册后原子设置 `pipeline.current.stage`；`flow next` 在 current 为空时从 `stages` 只读派生；`advance` 将受管字段（状态 / 责任 Agent / 更新时间）派生写入 `status.md`；DSH 序列化器只对真环标记 `[循环引用]`（重复引用正常输出）。
- **模板 / 配置 / 档位**：`instructions` 增加包内置 schema 回退（空白项目可用）且 `--change` 可选；`execution_mode=auto + auto_advance=disabled` 的静默无效组合在 `flow advance` / `flow next` 告警；`flow advance` 成功输出回显生效审查档位。
- **体验**：`init` 目录惰性化（核心 4 + dev 2，其余按需创建）；阶段 ID 归一化与 `plan/` 目录映射文档化，`plan stage add` 回显实际目录；归档时非 git 仓库显式告警（不再静默「跳过 commit」）。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup`；已有项目无需迁移（`ReviewItem.stage` 为可选字段，旧 REV 照常）。详见 [CHANGELOG](../CHANGELOG.md#133---2026-10-30)。

## v1.3.2 — DSH 激活与写入门禁

- **`ctx.tools.guard` 写入门禁**：同步拒绝 `edit` / `write` / `apply_patch` / `str_replace_editor`。`.openfeel/**` 流程产物任意阶段可写（`flow.json` / `status.md` 除外）；外部源码要求 `exec_running`；无活跃阶段拒绝（general 需求例外）。
- **非项目 bootstrap**：`activation=auto` 时未初始化工作区注入短提示（只读可进行；写文件按 `enforce` 说明），不再静默。
- **默认 `enforce=always`**：无 `.openfeel` 时也拒绝文件写入，防止绕过 `openfeel init`；`project` / `off` opt-out。
- **边界**：`pwsh` / `bash` 默认不守，仍是显式逃生通道；`apply_patch` 混合/无头保守拒绝。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup --tools dsh` → 重启 DSH。详见 [CHANGELOG](../CHANGELOG.md#132---2026-10-24)。

## v1.3.1 — DSH 部署热修复（frozen-lockfile）

- **`setup --tools dsh` 修复**：profile 的 `openfeel-dsh` `link:` 目标变化会使 `pnpm-lock.yaml` 过期；内部 `pnpm install` 增加 `--no-frozen-lockfile`，不再被 `ERR_PNPM_OUTDATED_LOCKFILE` 阻断。
- **行为边界**：保留写前备份、失败回滚 `package.json`、幂等跳过与多 profile fail-fast；失败时 lockfile / `node_modules` 可能保留部分更新，下一次 `setup` 收敛。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup --tools dsh` → 重启 DSH。详见 [CHANGELOG](../CHANGELOG.md#131---2026-10-17)。

## v1.3.0 — DSH 适配器单包分发 + README 重构

- **DSH 适配器随包分发**：`openfeel` npm 包现已包含 `dsh/` 运行文件；不再需要单独的 `openfeel-dsh` 包。
- **`openfeel setup --tools dsh`**：把适配器以 `link:` 依赖写入 DSH profile、追加 `dsh.profile.bundles`、按需执行 `pnpm install`，并提示重启 DSH 宿主。支持 `--dsh-profile <name>` 窄化；默认部署全部已检测 profile。
- **`openfeel update --tools dsh`**：明确拒绝并指引使用 `setup`（DSH 是全局部署，不属于项目 update）。
- **适配器位置参数修复**：修复 6 处把空字符串当 flag 的问题（`feel_op create` / `register`、`checkpoint list`、`config effective`、`scheme list`、`roadmap show` 带位置参数时不再错误）。
- **README 瘦身**：版本能力章节迁出至本文件，由 README 索引；新增 DSH 安装说明与「需求 + 快速迭代」推荐用法。
- **升级**：`npm i -g openfeel@latest` → `openfeel setup --tools dsh`（可选 `--tools opencode,dsh`）→ 重启 DSH。详见 [CHANGELOG](../CHANGELOG.md#130---2026-10-17)。

## v1.2.4 — 归档覆盖保护 + 读命令 JSON 收口

- **归档覆盖保护（数据安全）**：`openfeel archive <stage>` 对已存在的归档文件默认拒绝覆盖（`ARCHIVE_EXISTS`、零写盘），显式 `--force` 才覆盖。
- **`plan stage list --json`**：阶段调度视图（七键）。
- **`model list|get --json`**：模型配置的 provider / model / 生效来源。
- **`flow retry` / `lint i18n|kb` / `roadmap show --json`**：低频只读面结构化。
- **`config get --all --json`**：一次取全量项目配置，不再要求 key。
- **升级**：`npm i -g openfeel@latest`；JSON 契约与退出码语义保持兼容。详见 [CHANGELOG](../CHANGELOG.md#124---2026-10-17)。

## v1.2.3 — 补丁：并发 JSON 退出与测试 seam

- **并发 JSON 退出统一**：冲突时输出 envelope 并置退出码 2，避免 Windows 管道截断。
- **`--review-tier` help 文案订正**：缺省 = `full`（零裁剪）。
- **`req` 过滤单点化**：行为不变，减少双实现。
- **锁超时 E2E 测试钩子**：仅测试环境生效，生产超时默认值不变。
- **升级**：补丁版本，直接升级即可。详见 [CHANGELOG](../CHANGELOG.md#123---2026-10-17)。

## v1.2.2 — 机器可读 JSON 契约与调度决策下沉

- **`flow next --json`**：负责 Agent、合法下一相位、建议命令、守卫与阻塞审查。
- **全局 `--project <path>`**：任意命令锚定项目。
- **13 个读命令 `--json`**：结构化输出全面补全。
- **错误封装**：`{schemaVersion,error:{code,kind,message,detail}}`；退出码 0/1/2/3。
- **`--version --json`**、`flow archive --dry-run --json`、`reviewTier` 消歧。
- **升级**：既有 JSON 字段只增不改，人类输出不变。详见 [CHANGELOG](../CHANGELOG.md#122---2026-10-17)。

## v1.2.1 — 需求拆分、三模式与审查档位

- **三模式 `full` / `fast` / `general`**：`general` 仅需求级；模式可逐阶段覆盖与切回。
- **需求接取与拆分**：`req split` 拆分即发布；并行认领；需求与版本解绑。
- **审查档位 `--review-tier`**：与模式正交，裁剪审查关但恒保留代码审查 / 测试 / 归档关。
- **新 agent `openfeel-explorer`**：只读调研路由。
- **模型默认值统一 + 部署非破坏性**：用户主权 `model` 键不被覆盖。
- **升级**：旧项目零迁移；`general` 仅需求级合法。详见 [CHANGELOG](../CHANGELOG.md#121---2026-10-15)。

## v1.2.0 — 版本分片归档与需求流转

- **`flow archive`**：按版本把 `flow.json` 切分到 `.openfeel/flow-archive/{version}.json`；判据 = 全部阶段 done 且无 blocking REV。
- **`openfeel req`**：需求 7 状态与 10 子命令；全部关联阶段 done 时自动收口；认领无 TTL。
- **兼容**：旧 `flow.json` 无需迁移。
- **升级**：直接升级；归档命令按需使用。详见 [CHANGELOG](../CHANGELOG.md#120---2026-10-13)。

## v1.1.2 — 自描述、阶段治理与结构化输出

- **自描述**：`flow phases [--json]` 输出合法相位与转移表。
- **阶段治理**：`flow stage remove`、`plan stage add --deps`、stageId 校验与冲突检测。
- **配置有效值**：`config effective` 输出来源链。
- **结构化输出**：`flow status/current/health/metrics/overview --json`。
- **纠正 / 清理命令面**：scheme remove/rename/publish、ops list、health --fix、knowledge dedup、lint 非 0 退出。
- **部署与备份**：覆盖前自动备份；输出编码自适应；运行日志。
- **升级**：直接升级。详见 [CHANGELOG](../CHANGELOG.md#112---2026-10-11)。

---

> 更早版本（v1.0.x / v1.1.0 / v1.1.1 等）见 [CHANGELOG.md](../CHANGELOG.md) 与 [docs/index.md](index.md)。

