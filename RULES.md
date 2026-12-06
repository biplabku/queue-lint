# Rules

Every rule comes from a confirmed finding in `projects/queue-chaos/FINDINGS.md`. Retracted items, harness artifacts and contaminated runs were skipped (e.g. "dead worker never recovered", GoodJob/Agenda/Sidekiq findings that need runtime state to detect).

| id | file types | severity | detects |
|---|---|---|---|
| QL001 | .rs | warning | `.should_restart(` callback that can return true with no restart cap/backoff, apalis-redis in project deps |
| QL002 | Cargo.toml | info | an `apalis-postgres` dep and no orphan/heartbeat window set anywhere in the project (tests/fixtures/examples skipped unless `--include-tests`; one hit per project) |
| QL003 | .py | warning | a Celery/kombu `visibility_timeout` value below 60 (literal, arithmetic, or same-project constant; env-based values listed as unresolved with `--verbose`) |
| QL004 | .py | info | Celery on Redis with both `task_acks_late=True` and `task_reject_on_worker_lost=True` |
| QL005 | requirements*.txt, pyproject.toml, poetry.lock, Pipfile.lock, uv.lock | warning | kombu 5.7.0 pinned or locked |
| QL006 | package.json, package-lock.json | warning | npm `agenda` at version <= 6.2.8 |
| QL007 | .py | info | rq `.enqueue(` / `.enqueue_call(` with no `retry=` (heuristic) |
| QL008 | .py | warning | Celery `acks_late=True` and no `reject_on_worker_lost=True` in the same file |

## QL001 apalis-redis same-name restart
- Evidence: FINDINGS.md, "2026-11-25 apalis 1.2.0" table. `Monitor::should_restart` restarts the worker under the same name; `register_worker.lua` rejects it for ~30 s ("worker is still active within threshold"), restarts have no backoff: 95,688 failed restarts in ~25 s (about 3.8k/s), Redis 14,281 ops/s vs 18 steady, worker CPU 34%. Reported as apalis-dev/apalis-redis#127. Workaround confirmed: new worker name per restart, recovers in <10 s (60/60 jobs completed).
- Fix: unique worker name per restart, or backoff inside the restart callback.

## QL002 apalis-postgres default orphan window
- Evidence: FINDINGS.md, "D10 triage" section. Heartbeat is only sent from `Persisted::poll_ready`, so `last_seen` goes stale on live workers (538 s sampled at defaults). With defaults (30 s x 10 = 300 s), apalis 1.3.0 + apalis-postgres 1.2.0, 12 jobs of 360 s: jobs restarted on other workers at t=300 s while still running (concurrent=10). With 60 s orphan and 8 s jobs: clean. Reported as apalis-dev/apalis#832. Standalone repro: `repros/apalis-pg-heartbeat`.
- Limits: tested only on those versions; the rule cannot see job duration, so it is info-only and fires on the dependency line.
- Fix: keep job runtime well below the orphan window; avoid long jobs until fixed upstream.

## QL003 short Celery visibility_timeout
- Evidence: FINDINGS.md, "Retracted 2026-11-26": 12-22% duplicates in reliable mode on broker restart were caused by `visibility_timeout`=2 s; with 10 s, 0.1%. This is a misconfiguration finding, not a Celery bug. The 60 s threshold is a judgment call; only 2 s and 10 s were measured, and those tasks were short.
- Fix: set it above the longest task runtime/ETA.
- Limits: only integer literals are checked; variables and expressions are ignored.

## QL004 Celery reliable mode on Redis: slow redelivery
- Evidence: FINDINGS.md, v0.3 section (2026-11-26). With `acks_late` + `reject_on_worker_lost` and `visibility_timeout`=10 s, killed in-flight tasks were redelivered ~90-100 s later (kombu 5.6.2 `maybe_restore_messages` every 10 s, `restore_visible` scans every 10th call). Delayed, not lost. Related: kombu PR #2755, celery#4976.
- Fix: none needed for correctness; size drain windows and alerts for ~100 s redelivery.

## QL005 kombu 5.7.0
- Evidence: https://github.com/celery/celery/issues/11054 (Celery worker exits when the Redis broker restarts on kombu 5.7.0) and the fix in https://github.com/celery/kombu/pull/2839 (merged, not released when this was written). queue-chaos D12b row 18 (https://github.com/biplabku/queue-chaos/blob/main/experiments/historical/D12b-results.md): 3 of 6 seeds lost jobs on kombu 5.7.0, 0 with the fix (7 runs). Small sample.
- Fix: pin `kombu<5.7.0` until a release contains the fix, then remove the pin.
- Limits: version advisory only. It matches an exact `5.7.0` pin or lock entry, not ranges that might resolve to it. Remove the rule once a fixed kombu is out.

## QL006 agenda <= 6.2.8
- Evidence: agenda/agenda#1824; fix in PR agenda/agenda#1825 (open). queue-chaos D12b flag 2 (https://github.com/biplabku/queue-chaos/blob/main/experiments/historical/D12b-results.md): 284 duplicate runs in 9,600 jobs without the fix, 0 with it.
- Fix: apply the PR or wait for a release containing it.
- Limits: package.json exact pins and `^`/`~` ranges are judged by their lower bound, so a `^6.0.0` that resolves to a newer release is a false positive; `package-lock.json` is the reliable signal. `>=`, `*` and tags are skipped. The PR is still open, so being above 6.2.8 does not mean the bug is fixed; this rule only fires on versions up to 6.2.8.

## QL007 rq enqueue without retry (heuristic)
- Evidence: documented rq behavior, not a queue-chaos measurement: a job whose worker is killed is moved to the FailedJobRegistry unless a `Retry` is set on the job.
- This is a heuristic and stays info. It checks the argument list of each `.enqueue(` / `.enqueue_call(` call (across lines, to avoid flagging a `retry=` on the next line) in files that import rq. It skips calls that pass `**kwargs`, cannot see queue-level or default retry settings, and many jobs are fine to fail, so expect noise. Disable with `queue-lint.disabledRules`.
- Fix: pass `retry=Retry(max=...)` if the job is safe to run again.

## QL008 Celery acks_late without reject_on_worker_lost
- Evidence: Celery docs, https://docs.celeryq.dev/en/stable/userguide/configuration.html#std-setting-task_reject_on_worker_lost: with `acks_late`, a task whose worker process is killed is still acked unless `task_reject_on_worker_lost` is set. This is documented behavior. It was not measured in queue-chaos: FINDINGS.md only measures the combination of both settings (see QL004) and Celery defaults.
- Limits: file-level check; the setting may be in another file (false positive). The docs also warn that rejecting can cause message loops for tasks that always kill the worker, so the fix is a trade-off, not a free win.
- Fix: set `task_reject_on_worker_lost=True` if tasks are idempotent.
