import * as vscode from 'vscode';
import * as fs from 'fs';
import { chaosCommand } from './chaos';
import { lintText, kindOf, buildContext, ProjectContext, ProjectFile } from './rules';

export function activate(ctx: vscode.ExtensionContext) {
  const dc = vscode.languages.createDiagnosticCollection('queue-lint');
  ctx.subscriptions.push(dc);
  const sev = { error: vscode.DiagnosticSeverity.Error, warning: vscode.DiagnosticSeverity.Warning, info: vscode.DiagnosticSeverity.Information };
  let pctx: ProjectContext | undefined; // workspace-level context; undefined -> single-file fallback

  const rebuild = async () => {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) { pctx = undefined; return; }
    try {
      const uris = await vscode.workspace.findFiles('**/{Cargo.toml,*.rs,*.py,requirements*.txt,pyproject.toml,poetry.lock,Pipfile.lock,uv.lock,package.json,package-lock.json}', '**/{node_modules,target,.git,.venv,venv,dist,out,__pycache__}/**', 5000);
      const files: ProjectFile[] = [];
      for (const u of uris) {
        if (!kindOf(u.fsPath)) continue;
        try { files.push({ path: u.fsPath, rel: vscode.workspace.asRelativePath(u, false), text: fs.readFileSync(u.fsPath, 'utf8') }); } catch { /* skip */ }
      }
      pctx = buildContext(files);
    } catch { pctx = undefined; }
  };
  const run = (doc: vscode.TextDocument) => {
    if (doc.uri.scheme !== 'file' || !kindOf(doc.uri.fsPath)) return;
    const off = vscode.workspace.getConfiguration('queue-lint').get<string[]>('disabledRules', []);
    dc.set(doc.uri, lintText(doc.uri.fsPath, doc.getText(), off, pctx).map(f => {
      const d = new vscode.Diagnostic(new vscode.Range(f.line, f.col, f.line, f.endCol), f.message, sev[f.severity]);
      d.source = 'queue-lint'; d.code = f.rule; return d;
    }));
  };
  const runAll = () => vscode.workspace.textDocuments.forEach(run);
  const cmdFor = (doc: vscode.TextDocument) =>
    chaosCommand(vscode.workspace.asRelativePath(doc.uri, false), doc.getText());
  rebuild().then(runAll);
  ctx.subscriptions.push(
    vscode.commands.registerCommand('queue-lint.runQueueChaos', (cmd?: string) => {
      const doc = vscode.window.activeTextEditor?.document;
      const line = cmd ?? (doc && cmdFor(doc));
      if (!line) { vscode.window.showInformationMessage('queue-lint: no Celery or rq usage found in this file.'); return; }
      const t = vscode.window.createTerminal('queue-chaos');
      t.show();
      t.sendText(line, !line.includes('<')); // placeholder present: leave unexecuted so the user can edit it
    }),
    vscode.languages.registerCodeActionsProvider({ language: 'python', scheme: 'file' }, {
      provideCodeActions(doc) {
        const cmd = cmdFor(doc);
        if (!cmd) return [];
        const a = new vscode.CodeAction('queue-lint: Run queue-chaos on this config', vscode.CodeActionKind.Empty);
        a.command = { command: 'queue-lint.runQueueChaos', title: a.title, arguments: [cmd] };
        return [a];
      }
    }),
    vscode.workspace.onDidOpenTextDocument(run),
    vscode.workspace.onDidSaveTextDocument(d => { rebuild().then(runAll); run(d); }),
    vscode.workspace.onDidCloseTextDocument(d => dc.delete(d.uri)));
}
export function deactivate() {}
