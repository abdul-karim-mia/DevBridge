import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { Workspace } from '../workspace';
import { rootId, overlaps } from '../router';
const record = z
  .object({
    id: z.string().regex(/^[a-f0-9]{24}$/),
    generation: z.string().uuid(),
    name: z.string().min(1).max(512),
    kind: z.enum(['editor', 'folder']),
    path: z.string().max(4096).refine(isAbsolute),
    root: z.string().max(4096).refine(isAbsolute),
    identity: z.string().regex(/^\d+:\d+:-?\d+$/),
  })
  .strict();
export type SavedWorkspaceRoot = z.infer<typeof record>;
const snapshot = z.object({ version: z.literal(1), roots: z.array(record).max(32) }).strict();
export function parseWorkspaceRoots(raw: unknown): SavedWorkspaceRoot[] | undefined {
  if (raw === undefined) return;
  const parsed = snapshot.parse(raw).roots;
  if (
    parsed.some(
      (r, i) =>
        rootId(r.root) !== r.id || parsed.slice(0, i).some((other) => overlaps(other.root, r.root)),
    )
  )
    throw Error('Invalid or overlapping saved workspace registrations');
  return parsed;
}
async function identity(root: string) {
  const info = await stat(root, { bigint: true });
  if (!info.isDirectory()) throw Error('Workspace is not a directory');
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
}
export async function describeWorkspaceRoot(
  workspace: Workspace,
  path: string,
  name: string,
  kind: SavedWorkspaceRoot['kind'],
  generation: string,
): Promise<SavedWorkspaceRoot> {
  return record.parse({
    id: rootId(workspace.root),
    generation,
    name,
    kind,
    path,
    root: workspace.root,
    identity: await identity(workspace.root),
  });
}
export async function reopenWorkspaceRoot(
  saved: SavedWorkspaceRoot,
  openEditors: readonly string[],
) {
  if (saved.kind === 'editor' && !openEditors.includes(saved.path))
    throw Error('Editor folder no longer open');
  const workspace = await Workspace.open(saved.path);
  if (
    workspace.root !== saved.root ||
    rootId(workspace.root) !== saved.id ||
    (await identity(workspace.root)) !== saved.identity
  )
    throw Error('Workspace identity changed');
  return workspace;
}
