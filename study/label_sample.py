#!/usr/bin/env python3
"""Seeded sample of up to 20 hits per rule (PROTOCOL.md, validation) with code context."""
import json, os, random, sys
SEED = 20261213
recs = [json.loads(l) for l in open("data/scan.jsonl")]
hits = {}
for r in recs:
    for h in r.get("hits", []):
        hits.setdefault(h["rule"], []).append((r["repo"], h["file"], h["line"]))
out = {}
for rule in sorted(hits):
    hs = sorted(hits[rule])
    out[rule] = random.Random(f"{SEED}-{rule}").sample(hs, min(20, len(hs)))
json.dump(out, open("data/label_sample.json", "w"), indent=1)
rule_filter = sys.argv[1:] or sorted(out)
ctx = 4
for rule in rule_filter:
    print(f"##### {rule}: {len(out[rule])} sampled of {len(hits[rule])} hits")
    for i, (repo, f, ln) in enumerate(out[rule]):
        p = os.path.join("repos", repo.replace("/", "__"), f)
        L = open(p, errors="ignore").read().splitlines()
        print(f"--- {rule}#{i} {repo} {f}:{ln}")
        for j in range(max(0, ln - 1 - ctx), min(len(L), ln + ctx)):
            print(f"{'>' if j == ln - 1 else ' '}{j+1}: {L[j][:150]}")
