import * as vscode from 'vscode';
import * as p from 'node:path';
import { statSync } from 'node:fs';
import { Workspace } from './workspace';
/** Request-bound, local-only virtual documents for VS Code's diff editor. */
import { randomUUID } from 'node:crypto';
import { applyHunks } from './core/checkpoints';
const previews = new Map<string, string>();
export function registerEditPreview(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider('devbridge-preview', {
      provideTextDocumentContent(uri) {
        return previews.get(uri.toString()) || '';
      },
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === 'devbridge-preview') previews.delete(doc.uri.toString());
    }),
    { dispose: () => previews.clear() },
  );
}
export const previewableEdits = new Set([
  'file.write',
  'file.replace',
  'file.replaceMany',
  'file.editMany',
  'file.append',
  'file.patch',
]);
export async function showEditPreview(
  w: Workspace,
  op: string,
  args: unknown,
  active: () => boolean,
) {
  if (!previewableEdits.has(op) || !active()) throw Error('Preview unavailable');
  // Arguments have already been validated by the operation registry.
  const a = args as {
    path: string;
    hash: string;
    oldText: string;
    newText: string;
    replaceAll?: boolean;
    content: string;
    edits: { oldText: string; newText: string }[];
    files: {
      path: string;
      hash: string;
      patch: string;
      edits: { oldText: string; newText: string }[];
    }[];
  };
  const files = op === 'file.editMany' || op === 'file.patch' ? a.files : [a];
  const prepared = [] as Awaited<ReturnType<Workspace['prepareContent']>>[];
  for (const f of files) {
    if (!active()) throw Error('Review expired');
    if (op === 'file.patch')
      prepared.push(
        await w.prepareContent(f.path, f.hash, (t) =>
          applyHunks(t, (f as (typeof a.files)[number]).patch),
        ),
      );
    else if (op === 'file.write')
      prepared.push(await w.prepareContent(f.path, f.hash, () => a.content));
    else if (op === 'file.append')
      prepared.push(await w.prepareContent(f.path, f.hash, (t) => t + a.content));
    else
      prepared.push(
        await w.prepareEdit(
          f.path,
          f.hash,
          op === 'file.replace'
            ? [{ oldText: a.oldText, newText: a.newText, replaceAll: a.replaceAll }]
            : f.edits,
        ),
      );
  }
  return showPreparedPreview(prepared, active);
}
export async function showPreparedPreview(
  prepared: Awaited<ReturnType<Workspace['prepareContent']>>[],
  active: () => boolean,
) {
  if (prepared.reduce((n, f) => n + f.original.length + Buffer.byteLength(f.result), 0) > 8_000_000)
    throw Error('Preview exceeds size limit');
  for (const f of prepared) {
    if (!active()) throw Error('Review expired');
    const id = randomUUID(),
      name = p.basename(f.path);
    const before = vscode.Uri.from({
      scheme: 'devbridge-preview',
      path: '/' + id + '/before/' + name,
    });
    const after = vscode.Uri.from({
      scheme: 'devbridge-preview',
      path: '/' + id + '/after/' + name,
    });
    previews.set(before.toString(), f.text);
    previews.set(after.toString(), f.result);
    while (previews.size > 16) previews.delete(previews.keys().next().value!);
    await vscode.commands.executeCommand(
      'vscode.diff',
      before,
      after,
      'DevBridge preview: ' + f.path,
      { preview: false, preserveFocus: true },
    );
  }
}

export function samePath(a: string, b: string) {
  if (process.platform === 'win32')
    return p.resolve(a).toLowerCase() === p.resolve(b).toLowerCase();
  if (p.resolve(a) === p.resolve(b)) return true;
  if (process.platform !== 'darwin') return false;
  try {
    const left = statSync(a),
      right = statSync(b);
    return left.dev === right.dev && left.ino === right.ino;
  } catch {
    return false;
  }
}
function inside(root: string, target: string) {
  const rel = p.relative(root, target);
  return !p.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + p.sep);
}
/** Prevent native filesystem writes from overwriting unsaved editor buffers. */
export function rejectDirty(target: string) {
  if (
    vscode.workspace.textDocuments.some(
      (d) => d.uri.scheme === 'file' && samePath(d.uri.fsPath, target) && d.isDirty,
    )
  )
    throw Error('Save or discard the unsaved editor changes first');
}
const SEVERITY_NAMES = ['Error', 'Warning', 'Information', 'Hint'];
const SYMBOL_KINDS = [
  'File',
  'Module',
  'Namespace',
  'Package',
  'Class',
  'Method',
  'Property',
  'Field',
  'Constructor',
  'Enum',
  'Interface',
  'Function',
  'Variable',
  'Constant',
  'String',
  'Number',
  'Boolean',
  'Array',
  'Object',
  'Key',
  'Null',
  'EnumMember',
  'Struct',
  'Event',
  'Operator',
  'TypeParameter',
];
/** Adapt VS Code language services to the workspace-scoped operation interface. */
export function editorServices(workspace: Workspace) {
  const location = async (uri: vscode.Uri, range: vscode.Range) => {
    if (uri.scheme !== 'file' || !inside(workspace.root, uri.fsPath)) return;
    const relative = p.relative(workspace.root, uri.fsPath);
    try {
      await workspace.resolve(relative);
      return { path: relative, line: range.start.line + 1, column: range.start.character + 1 };
    } catch {
      return;
    }
  };
  const ensureOpen = async (uri: vscode.Uri) => {
    try {
      await vscode.workspace.openTextDocument(uri);
    } catch {}
  };
  return {
    beforeWrite: async (target: string) => rejectDirty(target),
    activeEditor: async () => {
      const e = vscode.window.activeTextEditor;
      if (!e) return null;
      const loc = await location(e.document.uri, e.selection);
      if (!loc) return null;
      return {
        ...loc,
        language: e.document.languageId,
        dirty: e.document.isDirty,
        cursor: { line: e.selection.active.line + 1, column: e.selection.active.character + 1 },
        selection: {
          start: { line: e.selection.start.line + 1, column: e.selection.start.character + 1 },
          end: { line: e.selection.end.line + 1, column: e.selection.end.character + 1 },
        },
      };
    },
    diagnostics: async (filter: import('./core/diagnostics-filter').DiagnosticsFilter = {}) => {
      const target = filter.path ? await workspace.resolve(filter.path) : undefined;
      const result = [];
      for (const [uri, ds] of vscode.languages.getDiagnostics()) {
        if (!ds.length) continue;
        const loc = await location(uri, ds[0].range);
        if (!loc || (target && !inside(target, uri.fsPath))) continue;
        let count = 0;
        for (const d of ds) {
          const severity = SEVERITY_NAMES[d.severity] ?? String(d.severity);
          if (filter.severity && severity.toLowerCase() !== filter.severity) continue;
          if (filter.source && d.source !== filter.source) continue;
          if (count++ >= 50) break;
          result.push({
            path: loc.path,
            line: d.range.start.line + 1,
            severity,
            source: d.source?.slice(0, 100),
            message: d.message.slice(0, 2000),
          });
          if (result.length >= 100) return result;
        }
      }
      return result;
    },
    intelligence: async (
      kind: 'definition' | 'references' | 'hover',
      target: string,
      line: number,
      column: number,
    ) => {
      const uri = vscode.Uri.file(target);
      await ensureOpen(uri);
      const pos = new vscode.Position(line - 1, column - 1);
      if (kind === 'hover') {
        const result = await vscode.commands.executeCommand<vscode.Hover[]>(
          'vscode.executeHoverProvider',
          uri,
          pos,
        );
        return (result || [])
          .flatMap((h) =>
            h.contents.map((c) => (typeof c === 'string' ? c : c.value).slice(0, 4000)),
          )
          .slice(0, 10);
      }
      const result = await vscode.commands.executeCommand<
        (vscode.Location | vscode.LocationLink)[]
      >(
        kind === 'definition'
          ? 'vscode.executeDefinitionProvider'
          : 'vscode.executeReferenceProvider',
        uri,
        pos,
      );
      const locations = [];
      for (const item of (result || []).slice(0, 100)) {
        const u = 'targetUri' in item ? item.targetUri : item.uri;
        const range =
          'targetUri' in item ? (item.targetSelectionRange ?? item.targetRange) : item.range;
        const loc = await location(u, range);
        if (loc) locations.push(loc);
      }
      return locations;
    },
    symbols: async (target: string) => {
      const uri = vscode.Uri.file(target);
      await ensureOpen(uri);
      const result = await vscode.commands.executeCommand<
        (vscode.DocumentSymbol | vscode.SymbolInformation)[]
      >('vscode.executeDocumentSymbolProvider', uri);
      const symbols: {
        name: string;
        kind: string;
        line: number;
        containerName?: string;
        path?: string;
        column?: number;
      }[] = [];
      const flatten = (
        items: readonly (vscode.DocumentSymbol | vscode.SymbolInformation)[],
        container?: string,
      ) => {
        for (const s of items) {
          if (symbols.length >= 250) return;
          const kind = SYMBOL_KINDS[s.kind] ?? String(s.kind);
          if ('range' in s) {
            symbols.push({
              name: s.name,
              kind,
              line: s.range.start.line + 1,
              ...(container ? { containerName: container } : {}),
            });
            if (s.children?.length)
              flatten(s.children, container ? container + '.' + s.name : s.name);
          } else {
            symbols.push({
              name: s.name,
              kind,
              line: s.location.range.start.line + 1,
              ...(s.containerName ? { containerName: s.containerName } : {}),
            });
          }
        }
      };
      if (result?.length) flatten(result);
      return symbols;
    },
  };
}
