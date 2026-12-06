# Changelog

## 0.1.1
- CLI and pre-commit hook fail only on warnings; info findings (QL002, QL004, QL007) print but exit 0, so a correct Celery reliable-mode config no longer blocks a commit.
- QL003: clearer evidence label.

## 0.1.0
- QL005: warn on kombu 5.7.0 pinned or locked (requirements*.txt, pyproject.toml, poetry.lock, Pipfile.lock, uv.lock).
- QL006: warn on npm `agenda` <= 6.2.8 (package.json, package-lock.json).
- QL007: info, rq `enqueue`/`enqueue_call` without `retry=` (heuristic).
- QL008: warn on Celery `acks_late=True` without `reject_on_worker_lost=True` in the same file.
- Command and code action "queue-lint: Run queue-chaos on this config" for Celery and rq files.
- CLI and extension now read dependency manifests and lock files.
- Packaging for public release: icon, license file, repository metadata, `.pre-commit-hooks.yaml`.

## 0.0.2
- Initial rules QL001-QL004.
