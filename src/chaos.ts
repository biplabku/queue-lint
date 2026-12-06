// Builds the `queue-chaos check` command line for a Celery or rq file. No vscode import.
export type ChaosKind = 'celery' | 'rq';

export function chaosKind(text: string): ChaosKind | undefined {
  if (/^\s*(?:from|import)\s+celery\b/m.test(text) || /\bCelery\s*\(/.test(text)) return 'celery';
  if (/^\s*(?:from|import)\s+rq\b/m.test(text)) return 'rq';
  return undefined;
}

// Best-effort guess of module:attr. rel is the file path relative to the workspace root.
export function chaosCommand(rel: string, text: string): string | undefined {
  const kind = chaosKind(text);
  if (!kind) return undefined;
  if (kind === 'rq') return 'queue-chaos check rq --quick';
  const m = /^\s*(\w+)\s*(?::[^=]+)?=\s*Celery\s*\(/m.exec(text);
  let mod = rel.replace(/\\/g, '/').replace(/\.py$/, '').replace(/\/__init__$/, '').split('/').filter(Boolean).join('.');
  if (!m || !/^[\w.]+$/.test(mod)) return 'queue-chaos check celery --app <module:attr> --quick';
  return `queue-chaos check celery --app ${mod}:${m[1]} --quick`;
}
