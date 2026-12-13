# queue-lint exposure study: protocol (fixed 2026-12-13, before any data was collected)

Question: how many open-source applications that use these job-queue libraries have the risky
configurations or versions that queue-lint flags?

## Populations (one per library family)
| family | rules | candidate search (GitHub code search) | inclusion check after clone |
|---|---|---|---|
| celery | QL003, QL004, QL005, QL008 | `celery` in requirements*.txt / pyproject.toml | a manifest declares `celery` |
| rq | QL007 | `rq` in requirements*.txt / pyproject.toml | a manifest declares `rq` (not `rq-*`) |
| agenda | QL006 | `"agenda"` in package.json | package.json dependencies contain `agenda` |
| apalis | QL001, QL002 | `apalis` in Cargo.toml | a Cargo.toml depends on `apalis*` |

## Eligibility (from the GitHub API, before cloning)
- not a fork, not archived, at least 10 stars, pushed on or after 2025-01-01, repo size under 300 MB
- not the library's own repo or org, not my own repos
- deduplicated by repo

## Sampling
- From the eligible candidates, a seeded random sample (seed 20261213) of up to 150 repos per family
  (all, if fewer). Code search returns at most 1,000 results per query, ranked by GitHub, so the
  candidate pool is not a random sample of all users: report it as "public repos found by code search".
- Shallow clone (depth 1) of the default branch.

## Measurement
- Run queue-lint (`node out/src/cli.js <repo>`, default options, tests/fixtures/examples skipped) once per repo.
- A rule counts only in repos of its family that pass the inclusion check.
- Report per rule: eligible repos, repos with at least one hit, share with a 95% Wilson interval.

## Validation
- Manually label a random sample of hits (up to 20 per rule, seed 20261213) as true or false
  positive, by reading the flagged code. Report precision per rule. Labels are written before
  computing totals.
- QL005 and QL006 are version advisories; label them by checking the pinned or locked version only.

## Not done
- No contact with any repo owner, no issues or PRs from this study.
- Results describe configuration in public code, not runtime failures in those apps.
