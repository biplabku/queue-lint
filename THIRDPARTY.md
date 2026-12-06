# Third-party validation

Date: 2026-11-30. Tool: queue-lint 0.0.1 (CLI, `node out/src/cli.js <dir>`), 4 rules (QL001-QL004).

## Method
- Candidates from `gh search code` (Cargo.toml containing apalis-redis / apalis-postgres; Python files with `visibility_timeout`, `broker_transport_options`, `acks_late reject_on_worker_lost`). Own repos excluded.
- 32 repos picked from ~134 candidates (top by stars plus every 5th-6th for smaller ones); `git clone --depth 1`. Code was never built or run, only scanned.
- Each hit judged by opening the lines. TP = rule's stated condition holds in real configuration. FP = condition does not hold in context. Uncertain = rule fires on a dependency line and context cannot settle it.
- Stars are as of the search (2026-11-30). Candidates were found by code search, so many were not Celery/apalis users in a meaningful way (SQS clients, examples); 50 Cargo.toml mention apalis, only a few Python repos configure a Celery visibility_timeout.

## Hits (after fixes; 17 findings)
| repo | stars | sha | rule | file:line | verdict | reason |
|---|---|---|---|---|---|---|
| SlimBeji/Fullstack | 5 | 5f4a61a7 | QL001 | backend-axum/src/background/handlers/mod.rs:44 | TP (low impact) | apalis-redis workers, `should_restart` with `attempt <= 5`, no backoff, same names; bounded to 5 restarts |
| rcaelers/guardrail | 2 | 39d7e1cb | QL001 | src/backend/curator/src/app.rs:302 | FP | callback `worker_failed` always returns false, so no restart happens |
| rcaelers/guardrail | 2 | 39d7e1cb | QL001 | src/backend/processor/src/app.rs:167 | FP | same, returns false |
| ImShyMike/rustytime | 35 | 8e722ba4 | QL002 | rustytime/Cargo.toml:64 | Uncertain | custom `Config::new(...).with_poll_interval`; orphan window not set (default), job duration unknown |
| apalis-dev/apalis-board | 76 | 56924412 | QL002 | Cargo.toml:54 | Uncertain | dashboard crate; dependency only |
| apalis-dev/apalis-board | 76 | 56924412 | QL002 | examples/axum-email-service/Cargo.toml:15 | TP (demo) | `Config::default()`; example, short jobs |
| apalis-dev/examples | 7 | a8f43200 | QL002 | tcpstream-postgres/Cargo.toml:13 | TP (demo) | `Config::default()`; example |
| constructorfabric/gears-rust | 47 | b0bd4710 | QL002 | Cargo.toml:365 | Uncertain | workspace dep, config in other files not checked |
| cronwatchdev/cronwatch | 26 | 3e53c645 | QL002 | packages/rust/cronwatch-apalis/Cargo.toml:44 | Uncertain | default config seen only in tests/postgres.rs |
| forklaunch/forklaunch | 29 | db188483 | QL002 | cli/tests/fixtures/.../Cargo.toml:46 | FP (context) | test fixture, not a deployed worker |
| forklaunch/forklaunch | 29 | db188483 | QL002 | framework-rs/parity/fixtures/.../Cargo.toml:46 | FP (context) | test fixture |
| moeru-ai/plast-mem | 76 | 61110345 | QL002 | Cargo.toml:44 | Uncertain | default config not confirmed, job length unknown |
| summer-rs/summer-rs | 1039 | 9485d3e9 | QL002 | Cargo.toml:46 | Uncertain | framework workspace dep, feature-gated |
| summer-rs/summer-rs | 1039 | 9485d3e9 | QL002 | summer-apalis/Cargo.toml:31 | Uncertain | library re-export, user config decides |
| useindelible/indelible | 70 | 43f7aa32 | QL002 | backend/Cargo.toml:113 | FP | bootstrap.rs:45 sets `set_reenqueue_orphaned_after` and `set_keep_alive`; default window not in use |
| useindelible/indelible | 70 | 43f7aa32 | QL002 | backend/apps/ind-worker/Cargo.toml:35 | FP | same |
| useindelible/indelible | 70 | 43f7aa32 | QL002 | backend/crates/ind-persistence/Cargo.toml:12 | FP | same |

One earlier QL003 hit was a rule bug (fixed, see below): Hopetree/izone (1229 stars, 5adcda71) settings.py:323 `{'visibility_timeout': 12 * 3600}`, reported as 12 s.

## Totals
- Repos scanned: 32. Repos with at least one hit: 10 (after fix). Hits: 17 (18 before the QL003 fix).
- QL001: 3 hits: 1 TP, 2 FP, 0 uncertain. Precision 1/3 = 33%.
- QL002: 14 hits: 2 TP (demos), 5 FP (3 same-repo with explicit orphan config, 2 test fixtures), 7 uncertain. Precision 2/14 = 14% strict; 2/9 = 22% excluding uncertain.
- QL003: 0 hits after fix (1 pre-fix FP, rule bug). No short literal found in the repos scanned.
- QL004: 0 hits. No repo scanned sets both flags in settings.
- Overall: 3 TP, 7 FP, 7 uncertain of 17 hits.

## Rule changes
- QL003: regex lookahead accepted `12 * 3600` as `12`. Fixed (`src/rules/index.ts`); two regression tests added in `test/rules.test.ts`. `npm test`: 18/18 pass (was 16).
- CLI: crashed with ENOENT on a broken symlink (TiBillet/Lespass). Now skips unreadable paths.
- No other rule loosened or added.

## False negatives noticed
- QL001: olivertgwalton/riven-rs (16 stars, 8783087a) `crates/riven-queue/src/workers.rs:347` `should_restart` returns `true` unconditionally with no backoff on apalis-redis, but the file does not import apalis_redis (workspace dep), so the file-scoped rule missed it. Likely TP.
- QL003: gobii-ai/gobii-platform (500 stars) `config/settings.py:944` sets visibility_timeout via `env.int(..., default=CELERY_TASK_TIME_LIMIT + 600)`; not checkable. xtdoor ndkale is SQS, not applicable.
- Celery repos found by search mostly use values >= 600 (Vulcan: 600, celery-exporter docs: 7200/18000).

## Limitations
- Small sample, search-biased; 32 of ~134 candidates scanned. Stars are not a precision signal.
- QL001 and QL002 are file-scoped and cannot see whether the callback returns false, whether config is customised in another file, or job duration. QL002 fires on any dependency line, so precision is low by design (info severity).
- Verdicts are from reading a few lines, not from running the code.

## Upstream-report candidates (not contacted)
- None strong. riven-rs `should_restart` (always true, no backoff) is the only plausible one; would need a runtime check that worker names are reused before reporting. SlimBeji/Fullstack is bounded to 5 restarts, low value.

## v0.2 rescan (queue-lint 0.0.2, same 32 repos, same shas)
Changes: project-wide context (deps from all Cargo.toml, rust fn bodies, config calls, Python constants); QL001 needs a `should_restart` callback that can return true with no cap/backoff and apalis-redis in project deps; QL002 needs an apalis-postgres dep and no `reenqueue_orphaned_after`/`set_keep_alive`/`heartbeat_interval`/`missed_heartbeats`/`orphaned_duration` anywhere, skips tests/fixtures/examples (`--include-tests` overrides), one hit per project; QL003 resolves same-project constants, env values listed as unresolved with `--verbose`. `npm test`: 31/31 (was 18), regression tests for guardrail, Fullstack, riven-rs, indelible, forklaunch.

Hits (7):
| repo | rule | location | verdict | reason |
|---|---|---|---|---|
| olivertgwalton/riven-rs | QL001 | crates/riven-queue/src/workers.rs:347 | TP | closure ends in `true`, no cap, no backoff; apalis-redis in workspace deps (previous FN, now caught) |
| ImShyMike/rustytime | QL002 | rustytime/Cargo.toml:64 | TP (config) | `Config::new(..).with_poll_interval`; no orphan window set; job duration unknown |
| moeru-ai/plast-mem | QL002 | Cargo.toml:44 | TP (config) | `PostgresStorage::new(pool)` default Config; job duration unknown |
| apalis-dev/examples | QL002 | tcpstream-postgres/Cargo.toml:13 | TP (demo) | `Config::default()` |
| apalis-dev/apalis-board | QL002 | Cargo.toml:54 | Uncertain | dashboard crate, dependency only; only the (now skipped) example builds a storage |
| cronwatchdev/cronwatch | QL002 | packages/rust/cronwatch-apalis/Cargo.toml:44 | Uncertain | default config seen only in tests/postgres.rs; library crate |
| summer-rs/summer-rs | QL002 | Cargo.toml:46 | Uncertain | framework workspace dep; user config decides |

Before / after:
| rule | v0.1 TP/FP/U | precision | v0.2 TP/FP/U | precision (strict) |
|---|---|---|---|---|
| QL001 | 1/2/0 | 33% | 1/0/0 | 100% (n=1) |
| QL002 | 2/5/7 | 14% | 3/0/3 | 50% (100% excl. uncertain) |
| QL003 | 0/0/0 | n/a | 0/0/0 | n/a (1 unresolved: gobii-ai/gobii-platform settings.py:944, env-based) |
| QL004 | 0 hits | n/a | 0 hits | n/a |
| all | 3/7/7 (17) | 18% | 4/0/3 (7) | 57% strict; 4/4 excl. uncertain |

Notes: SlimBeji/Fullstack (bounded to 5 restarts) and both rcaelers/guardrail hits (callee returns false) no longer fire. indelible and forklaunch FPs eliminated. One v0.1 demo TP (apalis-board example) is now skipped by design. Strict precision 57% is below the 70% release bar; the gap is 3 uncertain QL002 hits that need runtime or job-duration context.

Remaining FN: gobii-ai/gobii-platform env-derived visibility_timeout (unresolved, not flagged). QL002 cannot know job duration, so it will keep flagging default-config projects with short jobs. QL001 callee resolution is by fn name only (unresolved callbacks are not flagged). Sample is small (n=7 hits).
