# CLI results (2026-11-30)

Command: `node out/src/cli.js ../asyncq ../queue-chaos/{adapters,examples,repros}` (skips node_modules, target, .venv, results-*). 4 hits.

| hit | rule | judgment |
|---|---|---|
| queue-chaos/adapters/apalis/Cargo.toml:12 | QL002 | True positive as a dependency notice (harness uses apalis-postgres; it sets its own Config so the default-window text is only partly applicable). Info only. |
| queue-chaos/adapters/celery/adapter.py:23 | QL004 | True positive: the adapter's "reliable" mode on Redis is exactly this setup. |
| queue-chaos/repros/apalis-pg-heartbeat/Cargo.toml:11 | QL002 | True positive: this is the repro for the finding. |
| queue-chaos/repros/apalis-redis-restart/src/main.rs:92 | QL001 | True positive: this is the repro for the finding. |

asyncq: 0 hits (expected; it is not apalis and has no Celery config). Celery `visibility_timeout` in adapter.py is a variable (`stuck_s`), so QL003 does not fire: a known false negative. 0 false positives; the sample is tiny and 3 of 4 hits are the study's own repros, so this says little about precision on third-party code.

# CLI results (2026-12-06, 0.1.0, 8 rules)

Command: `node out/src/cli.js ../queue-chaos/adapters ../queue-chaos/examples`. 3 hits.

| hit | rule | judgment |
|---|---|---|
| queue-chaos/adapters/agenda/package.json:1 | QL006 | True positive: the adapter pins `agenda` 6.2.8, the version the study measured the duplicate-run bug on. |
| queue-chaos/adapters/agenda/package-lock.json:54 | QL006 | True positive, same dependency (locked 6.2.8). |
| queue-chaos/adapters/celery/adapter.py:23 | QL004 | True positive (unchanged from 2026-11-30). |

No hits for QL005, QL007, QL008 here. The rq adapter passes `retry=Retry(max=25)` to `enqueue`, so QL007 correctly stays quiet (a negative, not a miss). The Celery adapter sets both `acks_late` and `reject_on_worker_lost`, so QL008 does not fire. No kombu pin in any requirements file. `examples/` has no matching files. 0 false positives, but the sample is the study's own harness and says little about precision on third-party code; QL005, QL007 and QL008 have not been run on any third-party repo yet.
