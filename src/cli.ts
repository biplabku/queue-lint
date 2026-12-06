#!/usr/bin/env node
import * as fs from 'fs';
import * as path from 'path';
import { lintText, kindOf, buildContext, ProjectFile } from './rules';

const SKIP = new Set(['node_modules', 'target', '.git', '.venv', 'venv', 'out', 'dist', '__pycache__', 'results']);
function* walk(p: string): Generator<string> {
  let st: fs.Stats;
  try { st = fs.statSync(p); } catch { return; } // broken symlink / unreadable
  if (st.isFile()) { yield p; return; }
  let es: string[];
  try { es = fs.readdirSync(p); } catch { return; }
  for (const e of es) {
    if (SKIP.has(e) || e.startsWith('results-')) continue;
    yield* walk(path.join(p, e));
  }
}
const argv = process.argv.slice(2);
const includeTests = argv.includes('--include-tests'), verbose = argv.includes('--verbose');
const args = argv.filter(a => !a.startsWith('--'));
if (!args.length) { console.error('usage: queue-lint [--include-tests] [--verbose] <path>...'); process.exit(2); }
let n = 0, warnings = 0;
for (const a of args) {
  const files: ProjectFile[] = [];
  for (const f of walk(a)) {
    if (!kindOf(f)) continue;
    try { files.push({ path: f, rel: path.relative(a, f) || path.basename(f), text: fs.readFileSync(f, 'utf8') }); } catch { /* unreadable */ }
  }
  const ctx = buildContext(files, includeTests);
  for (const f of files) for (const x of lintText(f.path, f.text, [], ctx)) {
    n++; if (x.severity === 'warning') warnings++;
    console.log(`${f.path}:${x.line + 1}:${x.col + 1} ${x.severity} ${x.rule} ${x.message}`);
  }
  if (verbose) for (const u of ctx.unresolved) console.log(`${u.path}:${u.line + 1} unresolved QL003 visibility_timeout=${u.expr}`);
}
console.error(`${n} finding(s), ${warnings} warning(s)`);
process.exit(warnings ? 1 : 0);
