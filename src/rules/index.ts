// Pure rule engine: no vscode import. Used by the extension and the CLI.
export type Severity = 'error' | 'warning' | 'info';
export interface Finding {
  rule: string; severity: Severity; message: string;
  line: number; // 0-based
  col: number; endCol: number;
}
export type FileKind = 'rust' | 'cargo' | 'python' | 'manifest';

const MANIFEST_RE = /(^|[\\/])(requirements[\w.-]*\.txt|pyproject\.toml|poetry\.lock|Pipfile\.lock|uv\.lock|package\.json|package-lock\.json)$/;

export function kindOf(path: string): FileKind | undefined {
  if (path.endsWith('.rs')) return 'rust';
  if (/(^|[\\/])Cargo\.toml$/.test(path)) return 'cargo';
  if (path.endsWith('.py')) return 'python';
  if (MANIFEST_RE.test(path)) return 'manifest';
  return undefined;
}

function stripComment(l: string, kind: FileKind): string {
  if (kind === 'manifest') return l;
  const i = l.indexOf(kind === 'rust' ? '//' : '#');
  return i < 0 ? l : l.slice(0, i);
}

function mk(rule: string, severity: Severity, message: string, line: number, m: RegExpExecArray): Finding {
  return { rule, severity, message, line, col: m.index, endCol: m.index + m[0].length };
}

export interface ProjectFile { path: string; rel: string; text: string; }
export interface Unresolved { path: string; line: number; expr: string; }
export interface ProjectContext {
  redisDep: boolean;
  pgDep: boolean;
  pgAnchor?: { path: string; line: number }; // first non-test Cargo.toml dep line
  orphanConfigured: boolean;
  rustFns: Map<string, string[]>;
  consts: Map<string, number>;
  unresolved: Unresolved[];
}

const TESTY = /(^|[\\/])(tests?|fixtures?|examples?|__tests__)([\\/]|$)/;
export const isTestPath = (rel: string) => TESTY.test(rel);
const ORPHAN_RE = /\b(?:set_)?reenqueue_orphaned_after\b|\bset_keep_alive\b|\bheartbeat_interval\b|\bmissed_heartbeats\b|\borphaned_duration\b/;
const depRe = (n: string) => new RegExp(`^\\s*(?:${n}\\s*[=.]|\\[[\\w.-]*dependencies\\.${n}\\])`);

function balanced(t: string, open: number, o: string, c: string): string {
  let d = 0;
  for (let i = open; i < t.length; i++) {
    if (t[i] === o) d++;
    else if (t[i] === c && --d === 0) return t.slice(open + 1, i);
  }
  return t.slice(open + 1);
}

function stripAll(text: string, kind: FileKind): string[] {
  return text.split(/\r?\n/).map(l => stripComment(l, kind));
}

const NUMEXPR = /^[\d\s+*\-/().]+$/;
function evalNum(e: string): number | undefined {
  e = e.replace(/(?<=\d)_(?=\d)/g, '').trim();
  if (!e || !NUMEXPR.test(e)) return undefined;
  try { const v = Function(`"use strict";return (${e})`)(); return typeof v === 'number' && isFinite(v) ? v : undefined; } catch { return undefined; }
}

export function emptyContext(): ProjectContext {
  return { redisDep: false, pgDep: false, orphanConfigured: false, rustFns: new Map(), consts: new Map(), unresolved: [] };
}

export function buildContext(files: ProjectFile[], includeTests = false): ProjectContext {
  const ctx = emptyContext();
  const seen = new Map<string, number | null>();
  const anchors: { path: string; line: number; depth: number }[] = [];
  for (const f of files) {
    const kind = kindOf(f.path);
    if (!kind) continue;
    const lines = stripAll(f.text, kind);
    const testy = isTestPath(f.rel);
    if (kind === 'cargo') {
      lines.forEach((l, i) => {
        if (depRe('apalis[-_]redis').test(l)) ctx.redisDep = true;
        if (depRe('apalis[-_]postgres').test(l)) {
          ctx.pgDep = true;
          if (includeTests || !testy) anchors.push({ path: f.path, line: i, depth: f.rel.split(/[\\/]/).length });
        }
      });
    } else if (kind === 'rust') {
      const code = lines.join('\n');
      if ((includeTests || !testy) && ORPHAN_RE.test(code)) ctx.orphanConfigured = true;
      const re = /\bfn\s+(\w+)\s*(?:<[^{(]*>)?\s*\(/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(code))) {
        const open = code.indexOf('(', m.index + m[0].length - 1);
        const afterParams = open + balanced(code, open, '(', ')').length + 2;
        const b = code.indexOf('{', afterParams), semi = code.indexOf(';', afterParams);
        if (b < 0 || (semi >= 0 && semi < b)) continue;
        const arr = ctx.rustFns.get(m[1]) ?? []; arr.push(balanced(code, b, '{', '}')); ctx.rustFns.set(m[1], arr);
      }
    } else if (kind === 'python') {
      lines.forEach(l => {
        const m = /^\s*([A-Za-z_]\w*)\s*=\s*([\d\s+*\-/().]+?)\s*$/.exec(l);
        if (!m) return;
        const v = evalNum(m[2]);
        if (v === undefined) return;
        seen.set(m[1], seen.has(m[1]) && seen.get(m[1]) !== v ? null : v);
      });
    }
  }
  seen.forEach((v, k) => { if (v !== null) ctx.consts.set(k, v); });
  anchors.sort((a, b) => a.depth - b.depth || a.path.localeCompare(b.path));
  if (anchors.length) ctx.pgAnchor = { path: anchors[0].path, line: anchors[0].line };
  return ctx;
}

const CAP_RE = /\b\w*(?:attempt|retries|retry|restarts?|count|counter|run)\w*\s*(?:<=?|>=?|==)|(?:<=?|>=?)\s*\w*(?:max|limit)\w*|\bfetch_add\b|\bMAX_\w+/i;
const BACKOFF_RE = /\bsleep\b|backoff|\bdelay\b|\bDuration\b|\binterval\b/i;

// QL001: apalis-redis should_restart callback that can return true with no cap and no backoff.
function ql001(lines: string[], code: string, ctx: ProjectContext): Finding[] {
  if (!ctx.redisDep) return [];
  const out: Finding[] = [];
  const re = /\.should_restart\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const open = m.index + m[0].length - 1;
    const arg = balanced(code, open, '(', ')').trim();
    let body = arg;
    const cl = /^(?:move\s+)?\|[^|]*\|\s*/.exec(arg);
    if (cl) body = arg.slice(cl[0].length);
    const bodies = [body];
    const call = /^(?:\{\s*)?(?:[\w.]*\.)?(\w+)\s*\([^;]*\)\s*(?:\}\s*)?$/.exec(body);
    const bare = !cl && /^[\w:]+$/.test(arg) ? arg.split('::').pop()! : undefined;
    const callee = bare ?? (cl ? call?.[1] : undefined);
    if (callee) bodies.push(...(ctx.rustFns.get(callee) ?? []));
    const all = bodies.join('\n');
    const resolvedOnly = callee && bodies.length > 1 ? bodies.slice(1).join('\n') : all;
    if (callee && bodies.length === 1) continue; // unresolvable callback: cannot show it returns true
    if (!/\btrue\b/.test(resolvedOnly)) continue;
    if (CAP_RE.test(all) || BACKOFF_RE.test(all)) continue;
    const line = code.slice(0, m.index).split('\n').length - 1;
    const col = m.index - (code.lastIndexOf('\n', m.index - 1) + 1);
    out.push({ rule: 'QL001', severity: 'warning', line, col, endCol: col + m[0].length,
      message: 'apalis-redis: should_restart can return true with no restart cap and no backoff; the restart re-registers the worker under the same name, register_worker.lua rejects it while the old registration is active (hot loop, observed ~3.8k restarts/s). Cap restarts, add backoff, or use a unique worker name per restart. [queue-chaos FINDINGS.md, apalis 1.2.0 table]' });
  }
  return out;
}

// QL002: apalis-postgres dep, project never sets orphan/heartbeat window. One hit per project at the Cargo.toml dep line.
function ql002(path: string, lines: string[], ctx: ProjectContext): Finding[] {
  if (!ctx.pgDep || ctx.orphanConfigured || !ctx.pgAnchor || ctx.pgAnchor.path !== path) return [];
  const l = lines[ctx.pgAnchor.line] ?? '';
  return [{ rule: 'QL002', severity: 'info', line: ctx.pgAnchor.line, col: 0, endCol: l.trimEnd().length,
    message: 'apalis-postgres: the project never sets the orphan/heartbeat window (reenqueue_orphaned_after, keep_alive, heartbeat_interval, missed_heartbeats); with the default Config the orphan window is 300 s and heartbeats are only sent from poll_ready, so live workers can look stale and jobs running longer than the window were re-run concurrently (apalis 1.3.0 + apalis-postgres 1.2.0, 360 s jobs). Keep jobs well under the window, set the window explicitly, or avoid long jobs. Reported as apalis-dev/apalis#832. [queue-chaos FINDINGS.md, D10 triage]' }];
}

const CELERY_VT_MIN = 60;
// QL003: very short Celery visibility_timeout (Redis/SQS transport option); resolves literals, arithmetic and same-project constants.
function ql003(path: string, lines: string[], text: string, ctx: ProjectContext): Finding[] {
  if (!/celery|kombu/i.test(text)) return [];
  const out: Finding[] = [];
  lines.forEach((l, i) => {
    const m = /visibility_timeout['"]?\s*[:=]\s*([^,})\]\n"']+)/.exec(l);
    if (!m) return;
    const expr = m[1].trim();
    let v = evalNum(expr);
    if (v === undefined && /^[A-Za-z_]\w*$/.test(expr)) v = ctx.consts.get(expr);
    if (v === undefined) { ctx.unresolved.push({ path, line: i, expr }); return; }
    if (v < CELERY_VT_MIN) out.push({ rule: 'QL003', severity: 'warning', line: i, col: m.index, endCol: m.index + m[0].length,
      message: `Celery visibility_timeout=${v}s: messages not acked within this window are redelivered, so any task running longer gets duplicated. With 2 s the reliable-mode run showed 12-22% duplicates on broker restart; with 10 s, 0.1% (that matrix's tasks were short). Set it above your longest task runtime/ETA. [queue-chaos FINDINGS.md 2026-11-26: duplicates traced to this setting, not a Celery bug]` });
  });
  return out;
}

// QL004: acks_late + reject_on_worker_lost on a Redis broker: redelivery after a kill is slow.
function ql004(lines: string[], text: string): Finding[] {
  if (!/redis/i.test(text) || !/celery/i.test(text)) return [];
  const re1 = /task_acks_late['"]?\s*[:=]\s*True/, re2 = /task_reject_on_worker_lost['"]?\s*[:=]\s*True/;
  let a = -1, b = -1;
  lines.forEach((l, i) => { if (a < 0 && re1.test(l)) a = i; if (b < 0 && re2.test(l)) b = i; });
  if (a < 0 || b < 0) return [];
  const m = re1.exec(lines[a])!;
  return [mk('QL004', 'info',
    'Celery reliable mode on Redis (acks_late + reject_on_worker_lost): after a worker kill, unacked tasks were redelivered ~90-100 s later with visibility_timeout=10 s (kombu 5.6.2 restore sweep runs about every 100 s regardless of timeout). Redelivery is delayed, not lost; plan drain times accordingly. [queue-chaos FINDINGS.md, 2026-11-26 v0.3 matrix]',
    a, m)];
}

function lineOf(text: string, idx: number): { line: number; col: number } {
  const line = text.slice(0, idx).split('\n').length - 1;
  return { line, col: idx - (text.lastIndexOf('\n', idx - 1) + 1) };
}
function at(rule: string, severity: Severity, message: string, text: string, idx: number, len: number): Finding {
  const p = lineOf(text, idx);
  return { rule, severity, message, line: p.line, col: p.col, endCol: p.col + len };
}
function semver(v: string): number[] | undefined {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  return m ? [+m[1], +m[2], +m[3]] : undefined;
}
const leq = (a: number[], b: number[]) => a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] <= b[2];

// QL005: kombu 5.7.0 pinned or locked (Python manifests and lock files).
const KOMBU_LINE = /(^|["'\s])kombu(?:\[[^\]]*\])?\s*==?\s*["']?(?:==)?\s*5\.7\.0(?![\d.])/;
const KOMBU_LOCKS: RegExp[] = [
  /name\s*=\s*"kombu"\s*\r?\n\s*version\s*=\s*"5\.7\.0"/g,                 // poetry.lock, uv.lock
  /"kombu"\s*:\s*\{[^}]*?"version"\s*:\s*"==5\.7\.0"/g,                    // Pipfile.lock
];
function ql005(text: string): Finding[] {
  const out: Finding[] = [];
  const msg = 'kombu 5.7.0: Celery worker exits on Redis broker restart (celery/celery#11054); fix merged in kombu PR #2839, not released yet; pin kombu<5.7.0. [queue-chaos D12b row 18; https://github.com/celery/celery/issues/11054]';
  const seen = new Set<number>();
  for (const re of KOMBU_LOCKS) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) { const i = m.index + m[0].indexOf('kombu'); seen.add(lineOf(text, i).line); out.push(at('QL005', 'warning', msg, text, i, 5)); }
  }
  text.split(/\r?\n/).forEach((l, i) => {
    const code = l.replace(/(^|\s)#.*$/, '');
    const m = KOMBU_LINE.exec(code);
    if (m && !seen.has(i)) { const c = m.index + m[1].length; out.push({ rule: 'QL005', severity: 'warning', message: msg, line: i, col: c, endCol: c + m[0].length - m[1].length }); }
  });
  return out;
}

// QL006: npm "agenda" at or below 6.2.8 (package.json declared version, package-lock.json resolved version).
const AGENDA_FIXED = [6, 2, 8];
function ql006(path: string, text: string): Finding[] {
  const out: Finding[] = [];
  const msg = 'agenda <= 6.2.8: jobs that wait in the local queue can run twice (agenda/agenda#1824); fixed in agenda 6.2.9 (agenda/agenda#1827); upgrade. [queue-chaos D12b flag 2: 284 duplicate runs in 9,600 jobs without the fix, 0 with it]';
  const lock = /package-lock\.json$/.test(path);
  const res = lock
    ? [/"node_modules\/agenda"\s*:\s*\{\s*"version"\s*:\s*"([^"]+)"/g, /"agenda"\s*:\s*\{\s*"version"\s*:\s*"([^"]+)"/g]
    : [/"agenda"\s*:\s*"([^"]+)"/g];
  const seen = new Set<number>();
  for (const re of res) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      // package.json: exact pins and ^/~ ranges are judged by their lower bound; >=, *, latest and tags are skipped.
      const v = /^[\^~=v\s]*(\d+\.\d+\.\d+.*)$/.exec(m[1]);
      const sv = v && semver(v[1]);
      if (!sv || !leq(sv, AGENDA_FIXED) || seen.has(m.index)) continue;
      seen.add(m.index);
      out.push(at('QL006', 'warning', msg, text, m.index + m[0].indexOf('agenda'), m[0].length - m[0].indexOf('agenda')));
    }
  }
  return out;
}

// QL007 (heuristic): rq enqueue()/enqueue_call() without retry= in the call arguments.
function ql007(code: string): Finding[] {
  if (!/^\s*(?:from|import)\s+rq\b/m.test(code)) return [];
  const out: Finding[] = [];
  const re = /\.(?:enqueue|enqueue_call)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const args = balanced(code, m.index + m[0].length - 1, '(', ')');
    if (/\bretry\s*=/.test(args) || /\*\*\s*\w/.test(args)) continue;
    out.push(at('QL007', 'info', 'rq moves jobs of killed workers to the FailedJobRegistry unless Retry is set. Heuristic: this call passes no retry=. [RULES.md QL007]', code, m.index, m[0].length));
  }
  return out;
}

// QL008: Celery acks_late=True with no reject_on_worker_lost=True in the same file.
function ql008(lines: string[], text: string): Finding[] {
  if (!/celery/i.test(text)) return [];
  const late = /\b(?:task_)?acks_late['"]?\s*[:=]\s*True/, rej = /\b(?:task_)?reject_on_worker_lost['"]?\s*[:=]\s*True/;
  if (rej.test(text)) return [];
  for (let i = 0; i < lines.length; i++) {
    const m = late.exec(lines[i]);
    if (m) return [mk('QL008', 'warning', 'with acks_late but without reject_on_worker_lost, a task whose worker process is killed is acked, not redelivered. [Celery docs: task_reject_on_worker_lost; documented behavior, not measured in queue-chaos]', i, m)];
  }
  return [];
}

export function lintText(path: string, text: string, disabled: string[] = [], ctx?: ProjectContext): Finding[] {
  const kind = kindOf(path);
  if (!kind) return [];
  const lines = stripAll(text, kind);
  const code = lines.join('\n');
  const c = ctx ?? buildContext([{ path, rel: path.split(/[\\/]/).pop()!, text }], true);
  let f: Finding[] = [];
  if (kind === 'rust') f = ql001(lines, code, c);
  if (kind === 'cargo') f = ql002(path, lines, c);
  if (kind === 'python') f = [...ql003(path, lines, code, c), ...ql004(lines, code), ...ql007(code), ...ql008(lines, code)];
  if (kind === 'manifest') {
    if (/package(-lock)?\.json$/.test(path)) f = ql006(path, text);
    else f = ql005(text);
  }
  return f.filter(x => !disabled.includes(x.rule));
}
