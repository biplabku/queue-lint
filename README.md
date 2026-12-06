# queue-lint

**Catch job-queue settings that lose or duplicate jobs, while you type.** Celery, rq, apalis, Agenda and kombu,
with every warning backed by a fault-injection measurement or the library's own docs.

![queue-lint CLI output flagging a Celery config and a kombu pin](images/screenshot.png)

- Warns on settings that lose or double-run jobs: measured in fault runs (`visibility_timeout` too short, reliable
  mode on Redis, apalis restart/orphan windows) or documented by the library (`acks_late` without
  `reject_on_worker_lost`). Each rule says which.
- Flags dependency versions with known delivery bugs (kombu 5.7.0, Agenda <= 6.2.8) until fixed releases ship.
- One click from a Celery or rq config: **queue-lint: Run queue-chaos on this config** opens a terminal with the
  matching fault test.
- Same checks as a CLI and a pre-commit hook, so they also run in CI.

Background: these are job-queue misconfigurations I hit while fault-testing queues (kill, pause, broker restart, partitions) in the queue-chaos study. It has eight rules, each tied to a measured result. It does not try to be general.

Checks Rust (`.rs`, `Cargo.toml`), Python (Celery, rq) files and dependency manifests (requirements*.txt, pyproject.toml, poetry.lock, Pipfile.lock, uv.lock, package.json, package-lock.json). Diagnostics appear on open and save. The same engine runs as a CLI.

| rule | what | evidence |
|---|---|---|
| QL001 | apalis-redis `should_restart` (same-name restart hot loop) | queue-chaos FINDINGS.md, apalis 1.2.0 table |
| QL002 | apalis-postgres default 300 s orphan window | FINDINGS.md, D10 triage |
| QL003 | Celery `visibility_timeout` literal under 60 s | FINDINGS.md, Retracted 2026-11-26 |
| QL004 | Celery reliable mode on Redis: ~100 s redelivery | FINDINGS.md, v0.3 section |
| QL005 | kombu 5.7.0: worker exits on Redis broker restart | [celery#11054](https://github.com/celery/celery/issues/11054), [kombu#2839](https://github.com/celery/kombu/pull/2839), queue-chaos D12b row 18 |
| QL006 | npm agenda <= 6.2.8: waiting jobs can run twice | [agenda#1824](https://github.com/agenda/agenda/issues/1824), [PR #1825](https://github.com/agenda/agenda/pull/1825), queue-chaos D12b flag 2 |
| QL007 | rq `enqueue` without `retry=` (info, heuristic) | rq docs behavior, not measured |
| QL008 | Celery `acks_late` without `reject_on_worker_lost` | [Celery docs](https://docs.celeryq.dev/en/stable/userguide/configuration.html#std-setting-task_reject_on_worker_lost), not measured |

Details, numbers and fixes: [RULES.md](RULES.md). Results on real repos: [RESULTS.md](RESULTS.md).

## Install

Search **queue-lint** in the VS Code Extensions view ([Marketplace page](https://marketplace.visualstudio.com/items?itemName=biplabku.queue-lint)), or download `queue-lint-0.1.1.vsix` from the [latest release](https://github.com/biplabku/queue-lint/releases/latest), then in VS Code: Extensions view → `⋯` → **Install from VSIX…** (or `code --install-extension queue-lint-0.1.1.vsix`).

## Build from source

    npm install && npm test
    node out/src/cli.js <path>...      # exit 1 on any warning; info findings print but pass
    npm run package                    # builds a .vsix
    code --install-extension queue-lint-0.1.1.vsix

Disable rules with the `queue-lint.disabledRules` setting.

On Celery and rq files there is a code action and a command, "queue-lint: Run queue-chaos on this config". It opens a terminal with `queue-chaos check celery --app <module:attr> --quick` or `queue-chaos check rq --quick`. The `module:attr` is a guess from `app = Celery(` and the file path; if it cannot guess, the placeholder is left in the terminal for you to edit and the line is not run.

## Limitations

- Regex on single lines, comments stripped. No parsing, no cross-file analysis.
- It cannot know job runtime, so QL002 is only a notice on the dependency.
- QL003 ignores non-literal values; the 60 s threshold is a judgment, only 2 s and 10 s were measured.
- Findings were measured on specific versions (apalis 1.2.0/1.3.0, Celery 5.4.0, kombu 5.6.2) and may not hold on others.
- QL005 and QL006 are version advisories and will go stale once fixes are released. QL007 is a heuristic; QL008 is documented behavior, not measured.
- Only 8 rules; other queues in the study had findings that need runtime state to detect and are not covered.

## Publishing

The `publisher` in package.json (`biplabku`) and the repository URLs (`https://github.com/biplabku/queue-lint`) are placeholders I assumed. The Marketplace publisher id has to be created by the author first, and both fields changed to match.

    npm test && npm run package
    npx @vscode/vsce publish        # VS Code Marketplace; needs a publisher and a PAT
    npx ovsx publish queue-lint-0.1.1.vsix -p <token>   # Open VSX; namespace must exist (npx ovsx create-namespace <publisher>)

### pre-commit

`.pre-commit-hooks.yaml` runs the CLI on staged files. In another repo:

    repos:
      - repo: https://github.com/biplabku/queue-lint
        rev: v0.1.0
        hooks:
          - id: queue-lint

The hook runs `node out/src/cli.js`, so `out/` must exist in the tagged revision (run `npm run build` and commit it, or change the entry to build first).
