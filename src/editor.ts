import * as vscode from 'vscode';
import * as p from 'node:path';
import { statSync } from 'node:fs';
import { Workspace } from './workspace';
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
    diagnostics: async () => {
      const result = [];
      for (const [uri, ds] of vscode.languages.getDiagnostics()) {
        if (!ds.length) continue;
        const loc = await location(uri, ds[0].range);
        if (!loc) continue;
        for (const d of ds.slice(0, 50)) {
          result.push({
            path: loc.path,
            line: d.range.start.line + 1,
            severity: SEVERITY_NAMES[d.severity] ?? String(d.severity),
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
