/** Dispatch operations through the active root grant and generation; never infer access from a workspace name. */
import { createHash, randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { Agent, WorkspaceGrant, ScopedAgent } from './policy';
import { Registry } from './registry';
import { z } from 'zod';
const listSchema = z
  .object({
    offset: z.number().int().min(0).max(1000).default(0),
    limit: z.number().int().min(1).max(32).default(20),
  })
  .strict();
import { Workspace } from './workspace';
import { Jobs } from './jobs';
import { Media, isMedia } from './media';
export interface Root {
  id: string;
  name: string;
  workspace: Workspace;
  registry: Registry;
  kind?: 'editor' | 'folder' | 'peer';
  peerId?: string;
  generation?: string;
}
/** Derive a stable identifier from the normalized workspace path. */
export function rootId(root: string) {
  return createHash('sha256')
    .update(process.platform === 'win32' ? root.toLowerCase() : root)
    .digest('hex')
    .slice(0, 24);
}
export function overlaps(a: string, b: string, platform = process.platform) {
  const inside = (x: string, y: string) => {
    // Fail closed for case aliases on commonly case-insensitive macOS volumes.
    // Do not fold paths for filesystem authorization itself.
    if (platform === 'darwin') {
      x = x.normalize('NFC').toLowerCase();
      y = y.normalize('NFC').toLowerCase();
    }
    const rel = path.relative(x, y);
    return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
  };
  return inside(a, b) || inside(b, a);
}
/** Route calls through explicit workspace grants and registration generations. */
export class WorkspaceRouter {
  private roots = new Map<string, Root>();
  constructor(
    private jobs: Jobs,
    private active: (agent: Agent) => boolean,
  ) {}
  add(root: Root, generation?: string) {
    if (this.roots.size >= 32) throw Error('Maximum 32 authorized roots');
    if ([...this.roots.values()].some((r) => overlaps(r.workspace.root, root.workspace.root)))
      throw Error('Overlapping workspace roots are not supported');
    root.generation = generation || randomUUID();
    this.roots.set(root.id, root);
  }
  remove(id: string) {
    const root = this.roots.get(id);
    if (root) {
      root.registry.clearResults();
      this.roots.delete(id);
    }
    return root;
  }
  grants(ids: string[], rules: WorkspaceGrant['rules']) {
    return Object.fromEntries(
      ids.map((id) => {
        const root = this.roots.get(id);
        if (!root?.generation) throw Error('Workspace unavailable');
        return [id, { generation: root.generation, rules: { ...rules } }];
      }),
    ) as Record<string, WorkspaceGrant>;
  }
  all() {
    return [...this.roots.values()];
  }
  list(agent: Agent) {
    if (!this.active(agent)) throw Error('Session revoked or expired');
    return this.all()
      .filter(
        (r) =>
          Object.hasOwn(agent.workspaces || {}, r.id) &&
          agent.workspaces![r.id].generation === r.generation,
      )
      .map((r) => ({ id: r.id, name: r.name.slice(0, 100), kind: r.kind || 'editor' }));
  }
  /** Select an authorized root and bind work to the exact grant object and generation. */
  resolve(agent: Agent, id?: string) {
    const allowed = this.list(agent);
    const selected = id ?? (allowed.length === 1 ? allowed[0].id : undefined);
    if (!selected) throw Error('Specify workspace ID; use context workspace.list');
    if (!allowed.some((r) => r.id === selected))
      throw Error('Workspace unavailable or not authorized');
    const root = this.roots.get(selected)!;
    const grant = agent.workspaces![selected];
    const scoped: ScopedAgent = {
      ...agent,
      id: agent.id + ':' + selected,
      rules: grant.rules,
      toolRules: grant.toolRules,
      overrides: grant.overrides,
      scope: { parent: agent, workspace: selected, grant },
    };
    return { root, scoped };
  }
  /** Check grant identity as well as root generation so replaced grants cannot authorize stale work. */
  isActive(agent: Agent) {
    const scope = (agent as ScopedAgent).scope;
    return (
      !!scope &&
      this.active(scope.parent) &&
      this.roots.get(scope.workspace)?.generation === scope.grant.generation &&
      scope.parent.workspaces?.[scope.workspace] === scope.grant
    );
  }
  discover(agent: Agent, query = '', operation?: string, offset = 0, workspace?: string) {
    const global = {
      id: 'workspace.list',
      tool: 'context',
      description: 'List authorized workspace IDs.',
      permission: 'allow',
      ...(operation ? { schema: z.toJSONSchema(listSchema) } : {}),
    };
    if (operation === 'workspace.list') {
      this.list(agent);
      return [global];
    }
    const allowed = this.list(agent);
    if (!workspace && allowed.length !== 1) {
      if (operation) throw Error('Specify workspace ID');
      return !query || 'workspace.list list authorized workspace ids'.includes(query.toLowerCase())
        ? [global]
        : [];
    }
    const { root, scoped } = this.resolve(agent, workspace);
    const includeGlobal =
      !operation &&
      (!query || 'workspace.list list authorized workspace ids'.includes(query.toLowerCase()));
    if (includeGlobal) {
      if (offset === 0)
        return [global, ...root.registry.discover(scoped, query, operation, 0).slice(0, 19)];
      return root.registry.discover(scoped, query, operation, offset - 1);
    }
    return root.registry.discover(scoped, query, operation, offset);
  }
  /** Dispatch in the resolved scope and recheck it before returning the result. */
  async call(
    agent: Agent,
    category: Parameters<Registry['invoke']>[1],
    id: string,
    args: unknown,
    max: number,
    workspace?: string,
    signal?: AbortSignal,
  ): Promise<string | Media> {
    if (id === 'workspace.list' && category === 'context') {
      const { offset, limit } = listSchema.parse(args);
      const all = this.list(agent);
      const workspaces = all.slice(offset, offset + limit);
      let result = JSON.stringify({
        workspaces,
        nextOffset: offset + workspaces.length < all.length ? offset + workspaces.length : null,
      });
      while (result.length > max && workspaces.length > 1) {
        workspaces.pop();
        result = JSON.stringify({ workspaces, nextOffset: offset + workspaces.length });
      }
      return result;
    }
    const { root, scoped } = this.resolve(agent, workspace);
    const value = await root.registry.invoke(scoped, category, id, args, signal);
    if (!this.isActive(scoped) || signal?.aborted)
      throw Error('Session changed or request cancelled');
    if (isMedia(value)) return value;
    return root.registry.format(scoped, id, value, max);
  }
  catalog(id: string) {
    return this.roots.get(id)?.registry.catalog() || [];
  }
  /** Remove owner-scoped state for the specified root or all roots. */
  clearOwner(agent: Agent, id?: string, keepCheckpoints = false) {
    for (const root of this.all()) {
      if (id && root.id !== id) continue;
      const owner = agent.id + ':' + root.id;
      root.registry.clearResults(owner, keepCheckpoints);
      this.jobs.stopOwner(owner);
    }
  }
  clear() {
    for (const root of this.all()) root.registry.clearResults();
    this.roots.clear();
  }
}
