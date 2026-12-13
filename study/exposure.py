#!/usr/bin/env python3
"""queue-lint exposure study (see PROTOCOL.md). Steps are resumable; each writes a file in data/.

  python3 -I exposure.py collect   # code search -> data/candidates.json
  python3 -I exposure.py enrich    # repo metadata -> data/meta.json
  python3 -I exposure.py sample    # eligibility + seeded sample -> data/sample.json
  python3 -I exposure.py scan      # shallow clone + inclusion check + queue-lint -> data/scan.jsonl
  python3 -I exposure.py report    # per-rule table -> data/report.md
"""
import json, math, os, random, re, shutil, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "data")
REPOS = os.path.join(HERE, "repos")
CLI = os.path.join(os.path.dirname(HERE), "out", "src", "cli.js")
SEED = 20261213
CAP = 150
ME = "biplabku"

FAMILIES = {
    "celery": {"rules": ["QL003", "QL004", "QL005", "QL008"],
               "queries": ["celery filename:requirements.txt", "celery filename:pyproject.toml"],
               "exclude_owners": {"celery"}},
    "rq": {"rules": ["QL007"],
           "queries": ["rq filename:requirements.txt", "rq filename:pyproject.toml"],
           "exclude_owners": {"rq"}},
    "agenda": {"rules": ["QL006"], "queries": ['"agenda" filename:package.json'],
               "exclude_owners": {"agenda"}},
    "apalis": {"rules": ["QL001", "QL002"], "queries": ["apalis filename:Cargo.toml"],
               "exclude_owners": {"apalis-dev", "geofmureithi"}},
}


def gh(args, retries=5):
    for i in range(retries):
        r = subprocess.run(["gh"] + args, capture_output=True, text=True, timeout=300)
        if r.returncode == 0:
            return json.loads(r.stdout or "null")
        if "rate limit" in (r.stderr or "").lower() or "403" in (r.stderr or ""):
            time.sleep(60 * (i + 1))
            continue
        sys.stderr.write(r.stderr[-300:] + "\n")
        return None
    return None


def path(name):
    os.makedirs(DATA, exist_ok=True)
    return os.path.join(DATA, name)


def collect():
    out = {}
    for fam, f in FAMILIES.items():
        repos = set()
        for q in f["queries"]:
            res = gh(["search", "code", q, "--limit", "1000", "--json", "repository"]) or []
            repos |= {x["repository"]["nameWithOwner"] for x in res}
            time.sleep(7)  # code search: 10 requests/min
        out[fam] = sorted(repos)
        print(fam, len(out[fam]))
    json.dump(out, open(path("candidates.json"), "w"), indent=1)


def enrich():
    cand = json.load(open(path("candidates.json")))
    mp = path("meta.json")
    meta = json.load(open(mp)) if os.path.exists(mp) else {}
    todo = sorted({r for v in cand.values() for r in v} - set(meta))
    for i, r in enumerate(todo):
        d = gh(["api", f"repos/{r}", "--jq",
                "{stars:.stargazers_count,fork:.fork,archived:.archived,pushed:.pushed_at,size:.size,branch:.default_branch}"])
        meta[r] = d or {"missing": True}
        if i % 50 == 0:
            json.dump(meta, open(mp, "w"))
            print(f"{i}/{len(todo)}")
    json.dump(meta, open(mp, "w"))
    print("meta", len(meta))


def eligible(repo, m, fam):
    owner = repo.split("/")[0].lower()
    return (not m.get("missing") and not m["fork"] and not m["archived"] and m["stars"] >= 10
            and (m["pushed"] or "") >= "2025-01-01" and m["size"] < 300_000 and owner != ME
            and owner not in FAMILIES[fam]["exclude_owners"])


def sample():
    cand = json.load(open(path("candidates.json")))
    meta = json.load(open(path("meta.json")))
    out, summary = {}, {}
    for fam, repos in cand.items():
        el = sorted(r for r in repos if eligible(r, meta.get(r, {"missing": True}), fam))
        rnd = random.Random(f"{SEED}-{fam}")
        out[fam] = sorted(rnd.sample(el, min(CAP, len(el))))
        summary[fam] = {"candidates": len(repos), "eligible": len(el), "sampled": len(out[fam])}
    json.dump(out, open(path("sample.json"), "w"), indent=1)
    json.dump(summary, open(path("sample_summary.json"), "w"), indent=1)
    print(json.dumps(summary))


MANIFEST = {
    "celery": (re.compile(r"(requirements[^/]*\.txt|pyproject\.toml|setup\.py|setup\.cfg|Pipfile)$"),
               re.compile(r"(?im)^\s*[\"']?celery\b(?![-_])")),
    "rq": (re.compile(r"(requirements[^/]*\.txt|pyproject\.toml|setup\.py|setup\.cfg|Pipfile)$"),
           re.compile(r"(?im)^\s*[\"']?rq\b(?![-_\w])")),
    "agenda": (re.compile(r"package\.json$"), re.compile(r'"agenda"\s*:')),
    "apalis": (re.compile(r"Cargo\.toml$"), re.compile(r"(?m)^\s*apalis(-[\w-]+)?\s*=|\"apalis")),
}
SKIPDIR = re.compile(r"/(node_modules|\.git|target|\.venv|venv|vendor|dist|build)(/|$)")


def includes(fam, root):
    fre, dre = MANIFEST[fam]
    for dp, dn, fn in os.walk(root):
        if SKIPDIR.search(dp):
            dn[:] = []
            continue
        for f in fn:
            if fre.search(f):
                try:
                    if dre.search(open(os.path.join(dp, f), errors="ignore").read()):
                        return True
                except OSError:
                    pass
    return False


def scan():
    smp = json.load(open(path("sample.json")))
    sp = path("scan.jsonl")
    done = set()
    if os.path.exists(sp):
        done = {(j["family"], j["repo"]) for j in map(json.loads, open(sp))}
    os.makedirs(REPOS, exist_ok=True)
    with open(sp, "a") as out:
        for fam, repos in smp.items():
            for r in repos:
                if (fam, r) in done:
                    continue
                dest = os.path.join(REPOS, r.replace("/", "__"))
                rec = {"family": fam, "repo": r}
                if not os.path.isdir(dest):
                    c = subprocess.run(["git", "clone", "-q", "--depth", "1", f"https://github.com/{r}.git", dest],
                                       capture_output=True, text=True, timeout=600,
                                       env=dict(os.environ, GIT_TERMINAL_PROMPT="0"))
                    if c.returncode != 0:
                        rec["error"] = "clone failed"
                        out.write(json.dumps(rec) + "\n"); out.flush()
                        continue
                rec["commit"] = subprocess.run(["git", "-C", dest, "rev-parse", "HEAD"], capture_output=True,
                                               text=True).stdout.strip()
                rec["included"] = includes(fam, dest)
                if rec["included"]:
                    q = subprocess.run(["node", CLI, dest], capture_output=True, text=True, timeout=600)
                    hits = []
                    for line in q.stdout.splitlines():
                        m = re.match(r"(.+?):(\d+):(\d+) (\w+) (QL\d{3}) ", line)
                        if m:
                            hits.append({"file": os.path.relpath(m.group(1), dest), "line": int(m.group(2)),
                                         "rule": m.group(5)})
                    rec["hits"] = hits
                    rec["lint_rc"] = q.returncode
                out.write(json.dumps(rec) + "\n"); out.flush()
                print(fam, r, "in" if rec.get("included") else "out", len(rec.get("hits", [])))


def wilson(k, n, z=1.96):
    if n == 0:
        return (0.0, 0.0)
    p = k / n
    d = 1 + z * z / n
    c = p + z * z / (2 * n)
    m = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return ((c - m) / d, (c + m) / d)


def report():
    recs = [json.loads(l) for l in open(path("scan.jsonl"))]
    summary = json.load(open(path("sample_summary.json")))
    L = ["| family | candidates | eligible | sampled | cloned | uses library |", "|---|---|---|---|---|---|"]
    for fam in FAMILIES:
        rs = [r for r in recs if r["family"] == fam]
        s = summary.get(fam, {})
        L.append(f"| {fam} | {s.get('candidates')} | {s.get('eligible')} | {s.get('sampled')} | "
                 f"{sum('error' not in r for r in rs)} | {sum(bool(r.get('included')) for r in rs)} |")
    L += ["", "| rule | family | repos using library | repos with a hit | share | 95% CI |", "|---|---|---|---|---|---|"]
    for fam, f in FAMILIES.items():
        inc = [r for r in recs if r["family"] == fam and r.get("included")]
        for rule in f["rules"]:
            k = sum(any(h["rule"] == rule for h in r["hits"]) for r in inc)
            lo, hi = wilson(k, len(inc))
            L.append(f"| {rule} | {fam} | {len(inc)} | {k} | {100 * k / len(inc) if inc else 0:.1f}% | "
                     f"{100 * lo:.1f}-{100 * hi:.1f}% |")
    open(path("report.md"), "w").write("\n".join(L) + "\n")
    print("\n".join(L))


if __name__ == "__main__":
    {"collect": collect, "enrich": enrich, "sample": sample, "scan": scan, "report": report}[sys.argv[1]]()
