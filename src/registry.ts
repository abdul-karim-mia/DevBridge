/** Operation catalog and permission enforcement. Validate inputs and recheck agent scope before performing side effects. */
import { z } from 'zod';
import { stat } from 'node:fs/promises';
import {
  Agent,
  Decision,
  Group,
  redact,
  sensitive,
  rememberedCallKey,
  type ScopedAgent,
} from './policy';
import * as nodePath from 'node:path';
import { approvalError, type ApprovalDecision } from './core/approvals';
import {
  agentShellDecision,
  effectiveRule,
  withDependencies,
  operationDependencies,
} from './core/access-model';
import { Workspace, type Mutation } from './workspace';
import { Jobs } from './jobs';
import { ProjectReminders } from './core/project-reminders';
import { Advisor, combineHints } from './core/guidance';
import { Locks } from './locks';
import { Results } from './results';
import { detectProject, runtimeInfo } from './core/developer';
import { Checkpoints, applyHunks } from './core/checkpoints';
import { AuthorizedServers, safeHttpHeaders } from './core/local-server';
import { diagnosticsFilter, type DiagnosticsFilter } from './core/diagnostics-filter';
import {
  ProjectMemory,
  memoryPatch,
  taskPatch,
  decisionPatch,
  revisionSchema,
} from './core/project-memory';
const path = z.string().min(1).max(1024);
const line = z.number().int().min(1).max(1000000);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const empty = z.object({}).strict();
export interface Host {
  workspace: Workspace;
  jobs: Jobs;
  approve: (
    agent: Agent,
    op: string,
    args: unknown,
    signal?: AbortSignal,
    rememberable?: boolean,
  ) => Promise<ApprovalDecision>;
  rememberApproval?: (agent: Agent, op: string, key: string, signal?: AbortSignal) => Promise<void>;
  active: (agent: Agent) => boolean;
  audit: (agent: Agent, op: string, status: string, ms: number) => void;
  diagnostics?: (filter: DiagnosticsFilter) => unknown;
  activeEditor?: () => Promise<unknown>;
  symbols?: (path: string) => Promise<unknown>;
  intelligence?: (
    kind: 'definition' | 'references' | 'hover',
    path: string,
    line: number,
    column: number,
  ) => Promise<unknown>;
  beforeWrite?: (path: string) => Promise<void>;
  outputLimit?: () => number;
  shellPermission?: () => Decision;
  shellPreference?: () => string;
  memory?: ProjectMemory;
  projectGet?: () => unknown;
  projectSet?: (notes: string, agent: Agent, signal?: AbortSignal) => Promise<void>;
}
type Category = 'context' | 'read' | 'search' | 'edit' | 'run' | 'process' | 'inspect' | 'action';
interface Operation {
  category: Category;
  description: string;
  group: Group;
  schema: z.ZodType;
  handler: (a: any, agent: Agent, signal?: AbortSignal) => unknown;
  forceAsk?: boolean;
}
export class Registry {
  private operations = new Map<string, Operation>();
  private projectReminders = new ProjectReminders();
  private advisor = new Advisor();
  /** Resolve exact effective permissions without generating JSON schemas. */
  guidanceCapability(agent: Agent, id: string) {
    const op = this.operations.get(id);
    if (!op || !this.host.active(agent)) return;
    const permission = this.decision(agent, id, op);
    if (permission !== 'block') return { id, tool: op.category, permission };
  }
  agentGuidance(agent: Agent, operation: string, value: unknown, args?: unknown) {
    if (!this.host.active(agent) || operation === 'result.read') return;
    const preview = !!(
      args &&
      typeof args === 'object' &&
      'preview' in args &&
      args.preview === true
    );
    const data = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
    const failed =
      data.ok === false ||
      data.success === false ||
      ['failed', 'cancelled', 'timeout'].includes(String(data.state)) ||
      (typeof data.exitCode === 'number' && data.exitCode !== 0);
    const project = preview ? undefined : this.projectReminder(agent, operation, value);
    const hint = failed
      ? undefined
      : this.advisor.observe((agent as ScopedAgent).scope?.grant || agent, operation, (id) =>
          this.guidanceCapability(agent, id),
        );
    return combineHints(project, hint);
  }
  /** Generate advisory text only after successful dispatch, using the exact live scoped grant. */
  projectReminder(agent: Agent, operation: string, value: unknown) {
    if (!this.host.memory || !this.host.active(agent)) return;
    const allowed = (id: string) => {
      const op = this.operations.get(id);
      return !!op && this.decision(agent, id, op) === 'allow';
    };
    const read = allowed('project.brief')
      ? 'project.brief'
      : allowed('project.memory')
        ? 'project.memory'
        : undefined;
    if (!read) return;
    return this.projectReminders.observe(
      (agent as ScopedAgent).scope?.grant || agent,
      operation,
      value,
      {
        read,
        update: allowed('project.memory.update'),
        task: allowed('project.task'),
        handoff: allowed('project.handoff'),
      },
    );
  }
  private results: Results;
  private checkpoints: Checkpoints;
  private authorizedServers = new AuthorizedServers();
  /** Local editor actions only; the remote registry never grants network targets. */
  authorizeServer(agent: Agent, pid: number, port: number, protocol: 'http' | 'https') {
    return this.authorizedServers.authorize(agent.id, pid, port, protocol, () =>
      this.host.active(agent),
    );
  }
  listAuthorizedServers(agent: Agent) {
    return this.authorizedServers.list(agent.id);
  }
  revokeServer(agent: Agent, id: string) {
    this.authorizedServers.revoke(agent.id, id);
  }
  private locks = new Locks();
  private repoKey: string;
  clearResults(owner?: string, keepCheckpoints = false) {
    this.authorizedServers.clear(owner);
    this.results.clear(owner);
    if (!keepCheckpoints) this.checkpoints.clear(owner);
  }
  checkpointDetails(agent: Agent, id: string) {
    const cp = this.checkpoints.get(agent.id, id);
    return cp.changes.map((f) => ({
      path: f.path,
      beforeHash: f.beforeHash,
      afterHash: f.afterHash,
      ...(f.kind ? { kind: f.kind } : {}),
    }));
  }
  async prepareCheckpointPreview(agent: Agent, id: string) {
    const op = this.operations.get('checkpoint.restore')!;
    if (!this.host.active(agent) || this.decision(agent, 'checkpoint.restore', op) === 'block')
      throw Error('Checkpoint unavailable');
    const cp = this.checkpoints.get(agent.id, id);
    if (cp.changes.some((c) => !c.beforeHash || !c.afterHash || c.kind))
      throw Error('Use checkpoint.restoreChanges');
    return Promise.all(
      cp.changes.map((f) =>
        this.host.workspace.prepareContent(f.path, f.afterHash, () => f.before),
      ),
    );
  }
  format(agent: Agent, id: string, value: unknown, max: number) {
    return id === 'result.read'
      ? JSON.stringify(value)
      : this.results.format(agent.id, id, value, max);
  }
  constructor(private host: Host) {
    const w = host.workspace,
      j = host.jobs;
    const exec = j.execute.bind(j);
    this.repoKey = 'git:' + w.root;
    this.results = new Results(j.retention);
    this.checkpoints = new Checkpoints(j.retention);
    const add = <T extends z.ZodType>(
      id: string,
      category: Category,
      description: string,
      group: Group,
      schema: T,
      handler: (a: z.infer<T>, agent: Agent, signal?: AbortSignal) => unknown,
      forceAsk = false,
    ) => this.operations.set(id, { category, description, group, schema, handler, forceAsk });
    for (const category of ['read', 'search', 'inspect'] as const)
      add(
        category + '.batch',
        category,
        'Run up to eight same-category read-only operations with independent permission checks.',
        'read',
        z
          .object({
            operations: z
              .array(
                z
                  .object({
                    operation: z.string().min(1).max(100),
                    args: z.record(z.string(), z.unknown()).default({}),
                  })
                  .strict(),
              )
              .min(1)
              .max(8),
          })
          .strict(),
        async (a, agent, signal) => {
          const results = [];
          for (const item of a.operations) {
            signal?.throwIfAborted();
            if (!host.active(agent)) throw Error('Session revoked');
            if (
              item.operation.endsWith('.batch') ||
              item.operation === 'file.readMedia' ||
              item.operation === 'result.read'
            ) {
              results.push({
                operation: item.operation,
                ok: false,
                code: 'UNSUPPORTED_BATCH_OPERATION',
              });
              continue;
            }
            try {
              const value = await this.invoke(agent, category, item.operation, item.args, signal);
              results.push({ operation: item.operation, ok: true, result: value });
            } catch (e) {
              results.push({
                operation: item.operation,
                ok: false,
                code: errorTag(e).toUpperCase().replace(/-/g, '_'),
                error: e instanceof Error ? e.message : 'Operation failed',
              });
            }
          }
          return { results };
        },
      );
    add(
      'workspace.info',
      'context',
      'Current authorized workspace and limits.',
      'read',
      empty,
      () => ({
        workspace: w.root,
        limits: { fileBytes: 2000000, concurrentJobs: j.maxRunning },
        execution: 'Commands run as the local OS user; not sandboxed.',
      }),
    );
    if (host.projectGet && host.projectSet) {
      add(
        'project.get',
        'context',
        'Read local shared project notes for agent handoffs.',
        'read',
        empty,
        () => host.projectGet!(),
      );
      add(
        'project.update',
        'edit',
        'Replace local shared project notes; do not store secrets.',
        'edit',
        z.object({ notes: z.string().max(12000) }).strict(),
        async (a, agent, signal) => {
          await host.projectSet!(redact(a.notes), agent, signal);
          return { updated: true };
        },
      );
    }
    if (host.memory) {
      const memory = host.memory;
      add(
        'project.memory',
        'context',
        'Read structured project memory including its revision, tasks, decisions and handoff notes.',
        'read',
        empty,
        () => memory.publicState(),
      );
      add(
        'project.brief',
        'context',
        'Read compact project context for onboarding: objective, summary, handoff, conventions, issues and task counts. Read full memory when needed.',
        'read',
        empty,
        () => {
          const s = memory.publicState();
          return {
            revision: s.revision,
            summary: s.summary.slice(0, 1500),
            objective: s.objective,
            handoff: s.handoff.slice(0, 2000),
            conventions: s.conventions.slice(0, 1200),
            knownIssues: s.knownIssues.slice(0, 8).map((v) => v.slice(0, 200)),
            taskCounts: {
              pending: s.tasks.filter((t) => t.status === 'pending').length,
              inProgress: s.tasks.filter((t) => t.status === 'in_progress').length,
              done: s.tasks.filter((t) => t.status === 'done').length,
            },
          };
        },
      );
      add(
        'project.history',
        'context',
        'Read revision history metadata.',
        'read',
        empty,
        () => memory.read().history,
      );
      add(
        'project.memory.update',
        'edit',
        'Update selected project memory fields at the expected revision. Never store credentials.',
        'edit',
        z.object({ revision: revisionSchema, patch: memoryPatch }).strict(),
        (a, agent, signal) =>
          memory.update(
            a.revision,
            agent.name,
            a.patch,
            () => host.active(agent) && !signal?.aborted,
          ),
      );
      add(
        'project.task',
        'edit',
        'Create or update a project task using the expected revision.',
        'edit',
        z.object({ revision: revisionSchema, task: taskPatch }).strict(),
        (a, agent, signal) =>
          memory.task(a.revision, agent.name, a.task, () => host.active(agent) && !signal?.aborted),
      );
      add(
        'project.decision',
        'edit',
        'Create or update an architecture or project decision at the expected revision; include an existing decision ID to edit.',
        'edit',
        z.object({ revision: revisionSchema, decision: decisionPatch }).strict(),
        (a, agent, signal) =>
          memory.decision(
            a.revision,
            agent.name,
            a.decision,
            () => host.active(agent) && !signal?.aborted,
          ),
      );
      add(
        'project.archive',
        'edit',
        'Archive or restore a project task or decision at an expected revision.',
        'edit',
        z
          .object({
            revision: revisionSchema,
            kind: z.enum(['task', 'decision']),
            id: z.string().uuid(),
            restore: z.boolean().default(false),
          })
          .strict(),
        (a, agent, signal) =>
          memory.archive(
            a.revision,
            agent.name,
            a.kind,
            a.id,
            a.restore,
            () => host.active(agent) && !signal?.aborted,
          ),
      );
      add(
        'project.handoff',
        'edit',
        'Save a shared handoff summary for another agent using the expected revision.',
        'edit',
        z.object({ revision: revisionSchema, summary: z.string().max(6000) }).strict(),
        (a, agent, signal) =>
          memory.update(
            a.revision,
            agent.name,
            { handoff: a.summary },
            () => host.active(agent) && !signal?.aborted,
          ),
      );
    }
    add(
      'result.read',
      'read',
      'Continue a truncated result using its ID and next offset.',
      'read',
      z.object({ id: z.string().uuid(), offset: z.number().int().min(0) }).strict(),
      (a, agent) => {
        const id = this.results.operation(agent.id, a.id);
        const op = this.operations.get(id);
        if (op && this.decision(agent, id, op) === 'block')
          throw Error('Original operation blocked');
        return this.results.page(agent.id, a.id, a.offset, host.outputLimit?.() ?? 12000);
      },
    );
    add(
      'file.list',
      'read',
      'List a directory without sensitive paths.',
      'read',
      z
        .object({ path: path.default('.'), limit: z.number().int().min(1).max(200).default(100) })
        .strict(),
      (a) => w.list(a.path, a.limit),
    );
    add(
      'file.read',
      'read',
      'Read text lines and file version hash.',
      'read',
      z
        .object({
          path,
          start: line.default(1),
          count: z.number().int().min(1).max(500).default(200),
        })
        .strict(),
      (a) => w.read(a.path, a.start, a.count),
    );
    add(
      'file.readMany',
      'read',
      'Read up to eight bounded file ranges with individual permission checks.',
      'read',
      z
        .object({
          files: z
            .array(
              z
                .object({
                  path,
                  start: line.default(1),
                  count: z.number().int().min(1).max(200).default(80),
                })
                .strict(),
            )
            .min(1)
            .max(8),
        })
        .strict(),
      async (a, agent, signal) => {
        const results = [];
        for (const f of a.files) {
          signal?.throwIfAborted();
          try {
            results.push(await this.invoke(agent, 'read', 'file.read', f, signal));
          } catch (e) {
            results.push({ path: f.path, error: String(e) });
          }
        }
        return results;
      },
    );
    add(
      'file.stat',
      'read',
      'Get file metadata and version hash without reading text.',
      'read',
      z.object({ path }).strict(),
      (a) => w.stat(a.path),
    );
    add(
      'file.readMedia',
      'read',
      'Read an image, audio, PDF or video file as MCP media content.',
      'read',
      z.object({ path }).strict(),
      (a) => w.media(a.path),
    );
    add(
      'file.find',
      'search',
      'Find project files by glob pattern or path substring.',
      'read',
      z
        .object({
          pattern: z.string().min(1).max(256),
          path: path.default('.'),
          limit: z.number().int().min(1).max(200).default(100),
          sort: z.enum(['path', 'name', 'modified']).default('path'),
        })
        .strict(),
      (a) => w.find(a.pattern, a.path, a.limit, a.sort),
    );
    add(
      'file.search',
      'search',
      'Find literal text or regex matches in project files.',
      'read',
      z
        .object({
          query: z.string().min(1).max(256),
          path: path.default('.'),
          limit: z.number().int().min(1).max(100).default(40),
          regex: z.boolean().default(false),
          caseSensitive: z.boolean().default(false),
          glob: z.string().min(1).max(256).optional(),
          excludeGlob: z.string().min(1).max(256).optional(),
        })
        .strict(),
      (a, _agent, signal) =>
        w.search(
          a.query,
          a.path,
          a.limit,
          {
            regex: a.regex,
            caseSensitive: a.caseSensitive,
            glob: a.glob,
            excludeGlob: a.excludeGlob,
          },
          signal,
        ),
    );
    add(
      'file.write',
      'edit',
      'Replace an entire existing text file with exact SHA-256 validation. Review by default; records a checkpoint.',
      'edit',
      z.object({ path, hash: digest, content: z.string().max(200000) }).strict(),
      async (a, agent) => {
        await host.beforeWrite?.(await w.resolve(a.path));
        if (!host.active(agent)) throw Error('Session revoked');
        return w.write(a.path, a.hash, a.content);
      },
      true,
    );
    add(
      'file.replace',
      'edit',
      'Replace one exact match using a version hash.',
      'edit',
      z
        .object({
          path,
          hash: digest,
          oldText: z.string().min(1).max(100000),
          newText: z.string().max(100000),
          replaceAll: z.boolean().default(false),
        })
        .strict(),
      async (a, agent) => {
        await host.beforeWrite?.(await w.resolve(a.path));
        if (!host.active(agent)) throw Error('Session revoked');
        return w.replace(a.path, a.hash, a.oldText, a.newText, a.replaceAll);
      },
    );
    add(
      'file.replaceMany',
      'edit',
      'Apply several exact replacements to one versioned file atomically.',
      'edit',
      z
        .object({
          path,
          hash: digest,
          edits: z
            .array(
              z
                .object({
                  oldText: z.string().min(1).max(100000),
                  newText: z.string().max(100000),
                  replaceAll: z.boolean().default(false),
                })
                .strict(),
            )
            .min(1)
            .max(20),
        })
        .strict(),
      async (a, agent) => {
        await host.beforeWrite?.(await w.resolve(a.path));
        if (!host.active(agent)) throw Error('Session revoked');
        return w.replaceMany(a.path, a.hash, a.edits);
      },
    );
    const batchEditSchema = z
      .object({
        files: z
          .array(
            z
              .object({
                path,
                hash: digest,
                edits: z
                  .array(
                    z
                      .object({
                        oldText: z.string().min(1).max(100000),
                        newText: z.string().max(100000),
                        replaceAll: z.boolean().default(false),
                      })
                      .strict(),
                  )
                  .min(1)
                  .max(20),
              })
              .strict(),
          )
          .min(1)
          .max(8),
        preview: z.boolean().default(false),
      })
      .strict();
    add(
      'file.editMany',
      'edit',
      'Validate and edit up to eight existing files; preview validates without writing. Best-effort conflict-aware rollback.',
      'edit',
      batchEditSchema,
      async (a, agent, signal) => {
        const keys = await Promise.all(
          a.files.map(async (f) => this.lockKey(await w.resolve(f.path))),
        );
        if (new Set(keys).size !== keys.length) throw Error('Duplicate file in batch');
        const replace = this.operations.get('file.replaceMany')!;
        const permission = this.decision(agent, 'file.replaceMany', replace);
        if (permission === 'block') throw Error('Blocked by local permission policy');
        if (
          permission === 'ask' &&
          this.decision(agent, 'file.editMany', this.operations.get('file.editMany')!) !== 'ask' &&
          !(await host.approve(agent, 'file.editMany', a, signal))
        )
          throw Error('Permission denied');
        return this.locks.withMany([this.lockKey(w.root), ...keys], async () => {
          const check = async () => {
            signal?.throwIfAborted();
            if (
              !host.active(agent) ||
              this.decision(agent, 'file.replaceMany', replace) !== permission
            )
              throw Error('Session or permissions changed; retry');
            for (const f of a.files) await host.beforeWrite?.(await w.resolve(f.path));
          };
          return w.editMany(a.files, a.preview, check, (files) =>
            this.checkpoints.add(
              agent.id,
              files.map((f) => ({
                path: f.path,
                before: f.text,
                beforeHash: f.expected,
                afterHash: f.hash,
              })),
              'file.editMany',
            ),
          );
        });
      },
    );
    const preparePatchSchema = z
      .object({
        files: z
          .array(z.object({ path, hash: digest, patch: z.string().min(1).max(200000) }).strict())
          .min(1)
          .max(8),
        preview: z.boolean().default(false),
      })
      .strict();
    const batchChange = async (
      agent: Agent,
      signal: AbortSignal | undefined,
      files: { path: string; hash: string; transform: (text: string) => string }[],
      preview: boolean,
      record: boolean,
    ) => {
      const replace = this.operations.get('file.replaceMany')!;
      const permission = this.decision(agent, 'file.replaceMany', replace);
      if (permission === 'block') throw Error('Blocked by local permission policy');
      const keys = await Promise.all(files.map(async (f) => this.lockKey(await w.resolve(f.path))));
      if (new Set(keys).size !== keys.length) throw Error('Duplicate file in batch');
      return this.locks.withMany([this.lockKey(w.root), ...keys], async () => {
        const check = async () => {
          signal?.throwIfAborted();
          if (
            !host.active(agent) ||
            this.decision(agent, 'file.replaceMany', replace) !== permission
          )
            throw Error('Session or permissions changed; retry');
          for (const f of files) await host.beforeWrite?.(await w.resolve(f.path));
        };
        await check();
        const prepared = await Promise.all(
          files.map((f) => w.prepareContent(f.path, f.hash, f.transform)),
        );
        return w.applyPrepared(
          prepared,
          preview,
          check,
          record
            ? (items) =>
                this.checkpoints.add(
                  agent.id,
                  items.map((f) => ({
                    path: f.path,
                    before: f.text,
                    beforeHash: f.expected,
                    afterHash: f.hash,
                  })),
                  'file.patch',
                )
            : undefined,
        );
      });
    };
    add(
      'file.patch',
      'edit',
      'Apply strict unified diff hunks to up to eight existing versioned text files. No create/delete or fuzzy matches; review by default.',
      'edit',
      preparePatchSchema,
      (a, agent, signal) =>
        batchChange(
          agent,
          signal,
          a.files.map((f) => ({ ...f, transform: (text: string) => applyHunks(text, f.patch) })),
          a.preview,
          true,
        ),
      true,
    );
    const mutationCheck = (agent: Agent, operation: string, signal?: AbortSignal) => {
      const op = this.operations.get(operation)!;
      const decision = this.decision(agent, operation, op);
      return async (mutations: Mutation[]) => {
        signal?.throwIfAborted();
        if (
          !host.active(agent) ||
          decision === 'block' ||
          this.decision(agent, operation, op) !== decision
        )
          throw Error('Session or permissions changed; retry');
        for (const m of mutations) await host.beforeWrite?.(await w.resolve(m.path, true, true));
      };
    };
    add(
      'file.changeSet',
      'edit',
      'Create, patch or delete up to eight text files as a conflict-checked change set. Existing files require SHA-256; create requires absence. Existing parents only. Review by default.',
      'edit',
      z
        .object({
          files: z
            .array(
              z.discriminatedUnion('kind', [
                z
                  .object({
                    kind: z.literal('create'),
                    path,
                    content: z
                      .string()
                      .max(200000)
                      .refine((v) => !v.includes('\0'), 'Text only'),
                  })
                  .strict(),
                z
                  .object({
                    kind: z.literal('update'),
                    path,
                    hash: digest,
                    patch: z.string().min(1).max(200000),
                  })
                  .strict(),
                z.object({ kind: z.literal('delete'), path, hash: digest }).strict(),
              ]),
            )
            .min(1)
            .max(8),
          preview: z.boolean().default(false),
        })
        .strict(),
      async (a, agent, signal) =>
        this.locks.with(this.lockKey(w.root), async () => {
          const check = mutationCheck(agent, 'file.changeSet', signal);
          const mutations: Mutation[] = [];
          for (const f of a.files) {
            if (f.kind === 'create') {
              await w.resolve(f.path, true);
              mutations.push({ path: f.path, expected: '', result: f.content });
            } else if (f.kind === 'delete')
              mutations.push({ path: f.path, expected: f.hash, result: null });
            else {
              const prepared = await w.prepareContent(f.path, f.hash, (text) =>
                applyHunks(text, f.patch),
              );
              mutations.push({ path: f.path, expected: f.hash, result: prepared.result });
            }
          }
          return w.applyMutations(
            mutations,
            a.preview,
            () => check(mutations),
            (items) => this.checkpoints.add(agent.id, items, 'file.changeSet'),
          );
        }),
      true,
    );
    add(
      'directory.planDelete',
      'inspect',
      'Preview recursive deletion of a directory; returns a bounded text-only manifest and SHA-256. Protected paths, links and oversized trees are rejected.',
      'read',
      z.object({ path }).strict(),
      async (a) => {
        const plan = await w.planDirectoryDelete(a.path);
        return {
          hash: plan.hash,
          files: plan.mutations.map(({ path, expected, kind }) => ({
            path,
            hash: expected,
            kind: kind ?? 'file',
          })),
        };
      },
    );
    add(
      'directory.delete',
      'action',
      'Delete a bounded text-only directory tree using its exact directory.planDelete manifest hash. Rejects protected paths and links; records a checkpoint. Review by default.',
      'delete',
      z.object({ path, hash: digest }).strict(),
      async (a, agent, signal) =>
        this.locks.with(this.lockKey(w.root), async () => {
          const check = mutationCheck(agent, 'directory.delete', signal);
          const plan = await w.planDirectoryDelete(a.path);
          if (plan.hash !== a.hash) throw Error('Directory changed; preview again');
          return w.applyMutations(
            plan.mutations,
            false,
            () => check(plan.mutations),
            (items) => this.checkpoints.add(agent.id, items, 'directory.delete'),
          );
        }),
      true,
    );
    add(
      'checkpoint.restoreChanges',
      'edit',
      'Restore a created/deleted file or directory checkpoint or mixed change set. Refuses changed hashes, existing paths or nonempty created directories. Review by default.',
      'edit',
      z.object({ id: z.string().uuid() }).strict(),
      async (a, agent, signal) =>
        this.locks.with(this.lockKey(w.root), async () => {
          const check = mutationCheck(agent, 'checkpoint.restoreChanges', signal);
          const cp = this.checkpoints.get(agent.id, a.id);
          const mutations: Mutation[] = [...cp.changes].reverse().map((c) => ({
            path: c.path,
            expected: c.afterHash,
            result: c.beforeHash ? c.before : null,
            kind: c.kind,
            mode: c.mode,
          }));
          const result = await w.applyMutations(mutations, false, () => check(mutations));
          cp.restored = true;
          return result;
        }),
      true,
    );
    add(
      'checkpoint.list',
      'inspect',
      'List your session edit checkpoints (metadata only), optionally filtered by exact file path, time and restoration status.',
      'read',
      z
        .object({
          path: path.optional(),
          since: z.number().int().nonnegative().optional(),
          operation: z.string().min(1).max(100).optional(),
          restored: z.boolean().optional(),
          limit: z.number().int().min(1).max(24).default(24),
        })
        .strict(),
      (a, agent) =>
        this.checkpoints
          .list(agent.id)
          .filter(
            (c) =>
              (a.since === undefined || c.time >= a.since) &&
              (a.restored === undefined || c.restored === a.restored) &&
              (!a.operation || c.operation === a.operation) &&
              (!a.path || c.files.some((f) => f.path === a.path)),
          )
          .slice(0, a.limit),
    );
    add(
      'checkpoint.restore',
      'edit',
      'Restore your existing-file checkpoint only when every current hash matches. Review by default.',
      'edit',
      z.object({ id: z.string().uuid() }).strict(),
      async (a, agent, signal) => {
        const cp = this.checkpoints.get(agent.id, a.id);
        if (cp.changes.some((c) => !c.beforeHash || !c.afterHash || c.kind))
          throw Error('Use checkpoint.restoreChanges');
        const result = await batchChange(
          agent,
          signal,
          cp.changes.map((f) => ({ path: f.path, hash: f.afterHash, transform: () => f.before })),
          false,
          false,
        );
        cp.restored = true;
        return result;
      },
      true,
    );
    add(
      'file.editLines',
      'edit',
      'Replace a versioned whole-line range; replacement text includes any desired trailing newline.',
      'edit',
      z
        .object({
          path,
          hash: digest,
          start: line,
          count: z.number().int().min(1).max(5000),
          newText: z.string().max(200000),
        })
        .strict(),
      async (a, agent, signal) => {
        const base = this.decision(
          agent,
          'file.replaceMany',
          this.operations.get('file.replaceMany')!,
        );
        if (base === 'block') throw Error('Blocked by local permission policy');
        if (
          base === 'ask' &&
          this.decision(agent, 'file.editLines', this.operations.get('file.editLines')!) !==
            'ask' &&
          !(await host.approve(agent, 'file.editLines', a, signal))
        )
          throw Error('Permission denied');
        await host.beforeWrite?.(await w.resolve(a.path));
        signal?.throwIfAborted();
        if (
          !host.active(agent) ||
          this.decision(agent, 'file.replaceMany', this.operations.get('file.replaceMany')!) !==
            base
        )
          throw Error('Session or permissions changed; retry');
        return w.editLines(a.path, a.hash, a.start, a.count, a.newText);
      },
    );
    add(
      'file.create',
      'edit',
      'Create a new text file without overwriting.',
      'edit',
      z
        .object({ path, content: z.string().max(200000), parents: z.boolean().default(false) })
        .strict(),
      async (a, agent) => {
        await host.beforeWrite?.(await w.resolve(a.path, true, a.parents));
        if (!host.active(agent)) throw Error('Session revoked');
        return w.create(a.path, a.content, a.parents);
      },
    );
    add(
      'file.append',
      'edit',
      'Append text using a version hash.',
      'edit',
      z.object({ path, hash: digest, content: z.string().min(1).max(200000) }).strict(),
      async (a, agent) => {
        await host.beforeWrite?.(await w.resolve(a.path));
        if (!host.active(agent)) throw Error('Session revoked');
        return w.append(a.path, a.hash, a.content);
      },
    );
    add(
      'directory.create',
      'edit',
      'Create a directory under an existing parent.',
      'edit',
      z.object({ path }).strict(),
      (a) => w.mkdir(a.path),
    );
    add(
      'file.delete',
      'action',
      'Delete a file using a version hash.',
      'delete',
      z.object({ path, hash: digest }).strict(),
      async (a, agent) => {
        await host.beforeWrite?.(await w.resolve(a.path));
        if (!host.active(agent)) throw Error('Session revoked');
        return w.remove(a.path, a.hash);
      },
    );
    add(
      'environment.info',
      'context',
      'Report host OS, architecture and installed runtime versions (runs bounded version probes; review by default).',
      'execute',
      empty,
      (_a, _agent, signal) => runtimeInfo(signal, j.commandEnvironment()),
      true,
    );
    add(
      'project.detect',
      'context',
      'Detect project markers, package manager and available test/build/lint/typecheck/dev commands without running them.',
      'read',
      z.object({ cwd: path.default('.') }).strict(),
      (a) => detectProject(w, a.cwd),
    );
    for (const action of ['test', 'build', 'lint', 'typecheck', 'dev'] as const) {
      add(
        'project.' + action,
        'run',
        'Run the detected project ' +
          action +
          ' command. Project scripts execute as your OS user; review by default.',
        'execute',
        z
          .object({
            cwd: path.default('.'),
            timeoutMs: z.number().int().min(1000).max(600000).default(120000),
            waitMs: z.number().int().min(0).max(30000).default(0),
          })
          .strict(),
        async (a, agent, signal) => {
          const cwd = await w.resolve(a.cwd);
          if (!(await stat(cwd)).isDirectory()) throw Error('Working directory is not a directory');
          const plan = (await detectProject(w, a.cwd)).plans[action];
          if (!plan) throw Error('No detected ' + action + ' command; use project.detect');
          signal?.throwIfAborted();
          if (!host.active(agent)) throw Error('Session revoked');
          const windowsShim =
            process.platform === 'win32' &&
            ['npm', 'pnpm', 'yarn', 'mvn', 'gradle'].includes(plan.executable);
          // Only internally generated, constant executable and arguments are passed to cmd.
          const job = windowsShim
            ? j.start(
                agent.id,
                'cmd.exe',
                ['/d', '/s', '/c', plan.executable + ' ' + plan.args.join(' ')],
                cwd,
                a.timeoutMs,
              )
            : j.start(agent.id, plan.executable, plan.args, cwd, a.timeoutMs);
          if (!a.waitMs) return { ...job, plan };
          await j.wait(agent.id, job.id, a.waitMs, signal);
          if (!host.active(agent)) throw Error('Session revoked');
          return { ...j.output(agent.id, job.id, 0), plan };
        },
        true,
      );
    }
    if (host.activeEditor)
      add(
        'editor.active',
        'inspect',
        'Report the active editor file and cursor/selection bounds in this authorized workspace.',
        'read',
        empty,
        () => host.activeEditor!(),
      );
    add(
      'command.run',
      'run',
      'Start a command with explicit arguments; review by default.',
      'execute',
      z
        .object({
          executable: z.string().min(1).max(1024),
          args: z.array(z.string().max(10000)).max(100).default([]),
          cwd: path.default('.'),
          timeoutMs: z.number().int().min(1000).max(600000).default(120000),
          waitMs: z.number().int().min(0).max(30000).default(0),
        })
        .strict(),
      async (a, agent, signal) => {
        const cwd = await w.resolve(a.cwd);
        if (!(await stat(cwd)).isDirectory()) throw Error('Working directory is not a directory');
        if (!host.active(agent)) throw Error('Session revoked');
        const job = j.start(agent.id, a.executable, a.args, cwd, a.timeoutMs);
        if (!a.waitMs) return job;
        await j.wait(agent.id, job.id, a.waitMs, signal);
        if (!host.active(agent)) throw Error('Session revoked');
        return j.output(agent.id, job.id, 0);
      },
      true,
    );
    add(
      'command.shell',
      'run',
      'Run a shell script; requires dedicated Shell execution policy.',
      'execute',
      z
        .object({
          script: z.string().min(1).max(10000),
          cwd: path.default('.'),
          timeoutMs: z.number().int().min(1000).max(600000).default(120000),
          waitMs: z.number().int().min(0).max(30000).default(0),
        })
        .strict(),
      async (a, agent, signal) => {
        const cwd = await w.resolve(a.cwd);
        if (!(await stat(cwd)).isDirectory()) throw Error('Working directory is not a directory');
        if (!host.active(agent)) throw Error('Session revoked');
        const job = j.startShell(agent.id, a.script, cwd, a.timeoutMs, host.shellPreference?.());
        if (!a.waitMs) return job;
        await j.wait(agent.id, job.id, a.waitMs, signal);
        if (!host.active(agent)) throw Error('Session revoked');
        return j.output(agent.id, job.id, 0);
      },
    );
    add('job.list', 'process', 'List your command jobs.', 'execute', empty, (_, agent) =>
      j.list(agent.id),
    );
    add(
      'server.list',
      'process',
      'List candidate localhost servers advertised by your running jobs; not yet verified.',
      'execute',
      empty,
      (_, agent) => j.servers(agent.id),
    );
    const serverTarget = z
      .object({ id: z.string().uuid(), port: z.number().int().min(1).max(65535) })
      .strict();
    add(
      'server.inspect',
      'process',
      'Verify that a running job owns a listening local TCP port.',
      'execute',
      serverTarget,
      (a, agent) => j.verifyServer(agent.id, a.id, a.port),
      true,
    );
    add(
      'server.stop',
      'process',
      'Stop your verified managed development server job.',
      'execute',
      serverTarget,
      async (a, agent, signal) => {
        const stop = this.operations.get('job.stop')!;
        if (this.decision(agent, 'job.stop', stop) === 'block')
          throw Error('Blocked by local permission policy');
        await j.verifyServer(agent.id, a.id, a.port);
        signal?.throwIfAborted();
        if (!host.active(agent)) throw Error('Session revoked');
        if (this.decision(agent, 'job.stop', stop) === 'block')
          throw Error('Blocked by local permission policy');
        return j.stop(agent.id, a.id);
      },
      true,
    );
    add(
      'http.request',
      'run',
      'Send a bounded HTTP or TLS-verified HTTPS request to a verified loopback port (127.0.0.1 or ::1) of your own managed job. No redirects, cookies or arbitrary hosts. Review by default.',
      'execute',
      serverTarget
        .extend({
          protocol: z.enum(['http', 'https']).default('http'),
          method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
          path: z
            .string()
            .min(1)
            .max(2048)
            .refine((v) => v.startsWith('/') && !v.startsWith('//') && !/[\r\n\x00]/.test(v)),
          body: z.string().max(64000).optional(),
          contentType: z
            .enum(['application/json', 'text/plain', 'application/x-www-form-urlencoded'])
            .optional(),
          headers: safeHttpHeaders.optional(),
          timeoutMs: z.number().int().min(500).max(10000).default(5000),
        })
        .strict(),
      (a, agent, signal) =>
        j.requestServer(
          agent.id,
          a.id,
          a,
          () => {
            if (!host.active(agent)) throw Error('Session revoked');
          },
          signal,
        ),
      true,
    );
    add(
      'server.authorizedList',
      'inspect',
      'List existing loopback development services explicitly granted to this agent in this workspace.',
      'read',
      empty,
      (_, agent) => this.authorizedServers.list(agent.id),
    );
    add(
      'http.authorizedRequest',
      'run',
      'Make a bounded HTTP or TLS-verified HTTPS request to an explicitly authorized existing local service. No arbitrary hosts, ports or headers; only an allowlisted header set. Review by default.',
      'execute',
      z
        .object({
          id: z.string().uuid(),
          method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
          path: z
            .string()
            .min(1)
            .max(2048)
            .refine((v) => v.startsWith('/') && !v.startsWith('//') && !/[\r\n\x00]/.test(v)),
          body: z.string().max(64000).optional(),
          contentType: z
            .enum(['application/json', 'text/plain', 'application/x-www-form-urlencoded'])
            .optional(),
          headers: safeHttpHeaders.optional(),
          timeoutMs: z.number().int().min(500).max(10000).default(5000),
        })
        .strict(),
      (a, agent, signal) =>
        this.authorizedServers.call(agent.id, a.id, a, () => host.active(agent), signal),
      true,
    );
    add(
      'job.output',
      'process',
      'Read a bounded output segment from your job.',
      'execute',
      z
        .object({
          id: z.string().uuid(),
          offset: z.number().int().min(0).default(0),
          stream: z.enum(['combined', 'stdout', 'stderr']).default('combined'),
          tailLines: z.number().int().min(1).max(200).optional(),
        })
        .strict(),
      (a, agent) => j.output(agent.id, a.id, a.offset, a.stream, a.tailLines),
    );
    add(
      'job.input',
      'process',
      'Send stdin to your running job; review by default.',
      'execute',
      z.object({ id: z.string().uuid(), text: z.string().min(1).max(8000) }).strict(),
      (a, agent) => j.input(agent.id, a.id, a.text),
      true,
    );
    add(
      'job.stop',
      'process',
      'Cancel your job.',
      'execute',
      z.object({ id: z.string().uuid() }).strict(),
      (a, agent) => j.stop(agent.id, a.id),
    );
    if (host.diagnostics)
      add(
        'editor.diagnostics',
        'inspect',
        'Get current VS Code diagnostics, optionally filtered by workspace path, severity and source.',
        'read',
        diagnosticsFilter,
        (a) => host.diagnostics!(a),
      );
    if (host.symbols)
      add(
        'code.symbols',
        'inspect',
        'Get document symbols from VS Code language providers.',
        'read',
        z.object({ path }).strict(),
        async (a) => host.symbols!(await w.resolve(a.path)),
      );
    if (host.intelligence)
      for (const kind of ['definition', 'references', 'hover'] as const)
        add(
          'code.' + kind,
          'inspect',
          'VS Code ' + kind + ' at a source position.',
          'read',
          z.object({ path, line, column: line }).strict(),
          async (a) => host.intelligence!(kind, await w.resolve(a.path), a.line, a.column),
        );
    const gitOptions = () => ({
      cwd: w.root,
      timeout: 10000,
      maxBuffer: 128000,
      windowsHide: true,
      env: j.commandEnvironment(),
    });
    const ensureGit = async (signal?: AbortSignal) => {
      const { stdout } = await exec('git', ['rev-parse', '--show-toplevel'], {
        ...gitOptions(),
        signal,
      });
      const resolved = await Workspace.open(stdout.trim());
      if (
        process.platform === 'win32'
          ? resolved.root.toLowerCase() !== w.root.toLowerCase()
          : resolved.root !== w.root
      )
        throw Error('Open the repository root to use Git');
    };
    const git = async (args: string[], signal?: AbortSignal) => {
      await ensureGit(signal);
      const result = await exec(
        'git',
        [
          '--no-optional-locks',
          '-c',
          'core.fsmonitor=false',
          '-c',
          'core.hooksPath=/dev/null',
          ...args,
        ],
        { ...gitOptions(), timeout: 15000, maxBuffer: 2_000_000, signal },
      );
      return { output: result.stdout };
    };
    const safeRevision = z
      .string()
      .min(1)
      .max(160)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/)
      .refine(
        (v) => !v.includes('..') && !v.endsWith('/') && !v.includes('//'),
        'Use HEAD, a commit SHA or a named ref',
      );
    const resolveRevision = async (revision: string, signal?: AbortSignal) => {
      const value = (
        await git(['rev-parse', '--verify', '--end-of-options', revision + '^{commit}'], signal)
      ).output.trim();
      if (!/^[a-f0-9]{40,64}$/i.test(value)) throw Error('Invalid commit reference');
      return value;
    };
    const explicitGitFiles = async (files: string[], signal?: AbortSignal) => {
      await ensureGit(signal);
      const normalized: string[] = [];
      for (const file of files) {
        const target = await w.resolve(file, true, true);
        const rel = nodePath.relative(w.root, target).split(nodePath.sep).join('/');
        if (!rel || sensitive(rel)) throw Error('Use explicit non-sensitive files');
        try {
          if (!(await stat(target)).isFile()) throw Error('Use explicit files');
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        }
        normalized.push(rel);
      }
      const allowed = new Set(normalized);
      const listed = (
        await git(['--literal-pathspecs', 'ls-files', '-z', '--', ...normalized], signal)
      ).output
        .split('\0')
        .filter(Boolean);
      const exists = await exec('git', ['rev-parse', '--verify', 'HEAD'], {
        ...gitOptions(),
        signal,
      }).then(
        () => true,
        (e) => {
          if (e.code === 128) return false;
          throw e;
        },
      );
      const head = exists
        ? (
            await git(
              [
                '--literal-pathspecs',
                'ls-tree',
                '-r',
                '--name-only',
                '-z',
                'HEAD',
                '--',
                ...normalized,
              ],
              signal,
            )
          ).output
            .split('\0')
            .filter(Boolean)
        : [];
      if ([...listed, ...head].some((p) => !allowed.has(p) || sensitive(p)))
        throw Error('Use explicit non-sensitive files');
      return [...allowed];
    };
    const gitStatus = async (signal?: AbortSignal) => {
      const { output } = await git(
        ['status', '--porcelain=v1', '-z', '--branch', '--no-renames', '--untracked-files=all'],
        signal,
      );
      const visible = output.split('\0').filter((entry) => {
        if (entry.startsWith('## ')) return true;
        return /^[ MADRCU?!]{2} /.test(entry) && !sensitive(entry.slice(3));
      });
      return {
        output:
          visible
            .map((entry) => {
              if (entry.startsWith('## ')) return entry;
              const file = entry.slice(3);
              return (
                entry.slice(0, 3) + (/[\x00-\x20\x7f"\\]/.test(file) ? JSON.stringify(file) : file)
              );
            })
            .join('\n') + (visible.length ? '\n' : ''),
      };
    };
    add(
      'git.status',
      'inspect',
      'Inspect Git working tree and branch.',
      'read',
      empty,
      (_a, _agent, signal) => gitStatus(signal),
    );
    add(
      'git.branch',
      'inspect',
      'Read current Git branch and upstream tracking status.',
      'read',
      empty,
      (_a, _agent, signal) => gitStatus(signal),
    );
    add(
      'git.show',
      'inspect',
      'Show commit metadata (not file contents) for HEAD, a SHA or a named ref.',
      'read',
      z.object({ commit: safeRevision.default('HEAD') }).strict(),
      async (a, _agent, signal) =>
        git(
          [
            'show',
            '--no-patch',
            '--no-notes',
            '--format=fuller',
            await resolveRevision(a.commit, signal),
          ],
          signal,
        ),
    );
    add(
      'git.log',
      'inspect',
      'Read recent Git commit summaries.',
      'read',
      z.object({ count: z.number().int().min(1).max(50).default(10) }).strict(),
      (a, _agent, signal) => git(['log', '--oneline', '-n', String(a.count)], signal),
    );
    add(
      'git.diff',
      'inspect',
      'Read a working-tree, staged or historical two-commit diff for explicit non-sensitive file paths.',
      'read',
      z
        .object({
          paths: z.array(path).min(1).max(20),
          staged: z.boolean().default(false),
          from: safeRevision.optional(),
          to: safeRevision.optional(),
        })
        .strict(),
      async (a, _agent, signal) => {
        const paths = await explicitGitFiles(a.paths, signal);
        if (!!a.from !== !!a.to || (a.from && a.staged))
          throw Error('Historical diff requires from and to, without staged');
        const revisions: string[] = [];
        if (a.from && a.to) {
          const allowed = new Set(paths);
          for (const ref of [a.from, a.to]) {
            const commit = await resolveRevision(ref, signal);
            const entries = (
              await git(
                [
                  '--literal-pathspecs',
                  'ls-tree',
                  '-r',
                  '--name-only',
                  '-z',
                  commit,
                  '--',
                  ...paths,
                ],
                signal,
              )
            ).output
              .split('\0')
              .filter(Boolean);
            if (entries.some((p) => !allowed.has(p) || sensitive(p)))
              throw Error('Use explicit non-sensitive historical files');
            revisions.push(commit);
          }
        }
        return git(
          [
            '--literal-pathspecs',
            'diff',
            '--no-ext-diff',
            '--no-textconv',
            '--no-renames',
            ...(a.staged ? ['--cached'] : []),
            ...revisions,
            '--',
            ...paths,
          ],
          signal,
        );
      },
    );
    add(
      'git.commit',
      'action',
      'Commit explicit paths; may run repository hooks. Preserves pre-existing staged changes on failure.',
      'gitWrite',
      z
        .object({ paths: z.array(path).min(1).max(100), message: z.string().min(1).max(500) })
        .strict(),
      async (a, agent, signal) => {
        await ensureGit(signal);
        const paths = await explicitGitFiles(a.paths, signal);
        if (!host.active(agent)) throw Error('Session revoked');
        const options = { ...gitOptions(), timeout: 20000, maxBuffer: 512000 };
        // Existing tracked paths need no git add. New paths need intent-to-add only.
        const intent = new Map<string, string>();
        const indexEntry = async (file: string) =>
          (
            await exec(
              'git',
              ['--literal-pathspecs', 'ls-files', '--stage', '--debug', '--', file],
              options,
            )
          ).stdout;
        try {
          for (const file of new Set(paths)) {
            signal?.throwIfAborted();
            if (!host.active(agent)) throw Error('Session revoked');
            if (await indexEntry(file)) continue;
            await exec(
              'git',
              ['--literal-pathspecs', 'add', '--intent-to-add', '--', file],
              options,
            );
            intent.set(file, await indexEntry(file));
          }
          if (!host.active(agent)) throw Error('Session revoked');
          signal?.throwIfAborted();
          const result = await exec(
            'git',
            ['--literal-pathspecs', 'commit', '--only', '-m', a.message, '--', ...paths],
            { ...options, signal },
          );
          return { output: result.stdout };
        } catch (e) {
          const conflicts: string[] = [];
          for (const [file, entry] of intent) {
            try {
              if (!entry || (await indexEntry(file)) !== entry) {
                conflicts.push(file);
                continue;
              }
              await exec('git', ['--literal-pathspecs', 'reset', '-q', '--', file], options);
            } catch {
              conflicts.push(file);
            }
          }
          if (conflicts.length)
            throw Error(
              'Commit failed; new-path index cleanup needs review: ' + conflicts.join(', '),
            );
          throw e;
        }
      },
      true,
    );
    add(
      'git.push',
      'action',
      'Push the current branch to its configured upstream.',
      'external',
      empty,
      async (_, agent, signal) => {
        await ensureGit(signal);
        if (!host.active(agent)) throw Error('Session revoked');
        return j.start(agent.id, 'git', ['push'], w.root, 120000, this.repoKey);
      },
      true,
    );
  }
  /** Fold path case on Windows and macOS to coordinate common case-insensitive filesystems. */
  private lockKey(target: string) {
    return ['win32', 'darwin'].includes(process.platform) ? target.toLowerCase() : target;
  }
  /** Catalog from the same registration path, without executing operations or touching files. */
  static templateCatalog() {
    const unavailable = async (): Promise<never> => {
      throw Error('Catalog only');
    };
    return new Registry({
      workspace: { root: '' } as Workspace,
      jobs: new Jobs(),
      active: () => false,
      approve: async () => false,
      audit: () => {},
      memory: new ProjectMemory(() => undefined, unavailable),
      projectGet: () => undefined,
      projectSet: unavailable,
      diagnostics: () => undefined,
      activeEditor: unavailable,
      symbols: unavailable,
      intelligence: unavailable,
    }).catalog();
  }
  catalog() {
    return [...this.operations].map(([id, o]) => ({
      id,
      tool: o.category,
      group: o.group,
      forceAsk: !!o.forceAsk,
      description: o.description,
    }));
  }
  /** Apply hard group blocks first, then overrides and mandatory review. A separate shell policy cannot be weakened by an Allow override. */
  private decision(agent: Agent, id: string, op: Operation): Decision {
    return withDependencies(
      id,
      effectiveRule(
        {
          id,
          tool: op.category,
          group: op.group,
          forceAsk: !!op.forceAsk,
          description: op.description,
        },
        agent.overrides?.[id] ?? 'inherit',
        agent.rules[op.group],
        agentShellDecision(this.host.shellPermission?.() ?? 'ask', agent),
        agent.toolRules?.[op.category] ?? 'inherit',
        (agent as ScopedAgent).scope?.grant.rememberedPush === true,
        (agent as ScopedAgent).scope?.grant.reviewAllows?.includes(id) === true,
        agent.turbo === true,
      ),
      (dep) => {
        const underlying = this.operations.get(dep);
        return underlying ? this.decision(agent, dep, underlying) : 'block';
      },
    );
  }
  /** Expose only currently available operations; detailed schemas are returned on demand. */
  discover(agent: Agent, query = '', operation?: string, offset = 0) {
    const candidates = [...this.operations].filter(
      ([id, o]) =>
        this.decision(agent, id, o) !== 'block' &&
        (!operation || id === operation) &&
        (!query || (id + ' ' + o.description).toLowerCase().includes(query.toLowerCase())),
    );
    return candidates.slice(offset, offset + 20).map(([id, o]) => ({
      id,
      tool: o.category,
      description: o.description,
      permission: this.decision(agent, id, o),
      ...(operation ? { schema: z.toJSONSchema(o.schema) } : {}),
    }));
  }
  /** Read only task metadata for the collaboration coordinator; the router checks permissions. */
  collaborationTasks() {
    return this.host.memory?.read().tasks || [];
  }
  /** Validate arguments and permissions; recheck access after approval and inside the resource lock before side effects. */
  async invoke(
    agent: Agent,
    category: Category,
    id: string,
    args: unknown,
    signal?: AbortSignal,
    collaborationGuard?: (parsed: unknown) => Promise<() => void>,
  ) {
    const started = Date.now();
    let status = 'error';
    try {
      const op = this.operations.get(id);
      if (!op || op.category !== category) throw Error('Unknown operation; use discover');
      if (!this.host.active(agent)) throw Error('Session revoked or expired');
      signal?.throwIfAborted();
      const decision = this.decision(agent, id, op);
      if (decision === 'block') throw Error('Blocked by local permission policy');
      const parsed = op.schema.parse(args);
      // Arbitrary executables are not sandboxed. Direct invocation of common shell interpreters must use the dedicated shell operation.
      if (
        id === 'command.run' &&
        /^(?:cmd|powershell|pwsh|sh|bash|dash|zsh|fish|ksh|csh|tcsh)(?:\.exe|\.cmd|\.bat)?$/i.test(
          nodePath.basename(String((parsed as { executable: string }).executable)),
        )
      )
        throw Error('Use command.shell for shell interpreters');
      // Reject known collaboration conflicts before requesting approval; retain the guard across review and execution.
      const checkCollaboration = await collaborationGuard?.(parsed);
      signal?.throwIfAborted();
      if (!this.host.active(agent) || this.decision(agent, id, op) !== decision)
        throw Error('Session or permissions changed; retry');
      const jobControl =
        id.startsWith('job.') &&
        !op.forceAsk &&
        !agent.overrides?.[id] &&
        !agent.toolRules?.[op.category];
      const grant = (agent as ScopedAgent).scope?.grant;
      const approvalKey = decision === 'ask' && grant ? rememberedCallKey(id, parsed) : undefined;
      const canRemember =
        !!this.host.rememberApproval &&
        !!approvalKey &&
        (operationDependencies[id] || []).every(
          (dep) => this.decision(agent, dep, this.operations.get(dep)!) === 'allow',
        ) &&
        (id !== 'command.shell' ||
          agentShellDecision(this.host.shellPermission?.() ?? 'ask', agent) === 'allow');
      const remembered = !!(
        canRemember &&
        approvalKey &&
        grant?.rememberedCalls?.includes(approvalKey)
      );
      let remember = false;
      if (!jobControl && decision === 'ask' && !remembered) {
        const rememberable = canRemember;
        const approval = await this.host.approve(agent, id, parsed, signal, rememberable);
        const failure = approvalError(
          approval === 'always' && !rememberable ? 'invalid' : approval,
        );
        if (failure) throw failure;
        remember = approval === 'always';
      }
      if (!this.host.active(agent) || this.decision(agent, id, op) !== decision)
        throw Error('Session or permissions changed; retry');
      const execute = async () => {
        signal?.throwIfAborted();
        if (!this.host.active(agent) || this.decision(agent, id, op) !== decision)
          throw Error('Session or permissions changed; retry');
        if (remembered && (!approvalKey || !grant?.rememberedCalls?.includes(approvalKey)))
          throw Error('Remembered approval revoked; retry');
        checkCollaboration?.();
        return op.handler(parsed, agent, signal);
      };
      let value: unknown;
      if (id === 'git.commit' || id === 'git.push')
        value = await this.locks.with(this.repoKey, async () => {
          if (this.host.jobs.hasResource(this.repoKey))
            throw Error('Repository operation already running');
          return execute();
        });
      else if (
        [
          'file.write',
          'file.replace',
          'file.replaceMany',
          'file.editLines',
          'file.append',
          'file.create',
          'file.delete',
          'directory.create',
        ].includes(id)
      ) {
        const target = await this.host.workspace.resolve(
          (parsed as { path: string }).path,
          id === 'file.create' || id === 'directory.create',
          id === 'file.create' && !!(parsed as { parents?: boolean }).parents,
        );
        value = await this.locks.withMany(
          [this.lockKey(this.host.workspace.root), this.lockKey(target)],
          async () => {
            const a = parsed as { path: string; hash?: string };
            const versioned =
              [
                'file.write',
                'file.replace',
                'file.replaceMany',
                'file.editLines',
                'file.append',
              ].includes(id) && a.hash;
            const before = versioned
              ? await this.host.workspace.snapshotText(a.path, a.hash!)
              : id === 'file.delete' && a.hash
                ? await this.host.workspace.snapshotText(a.path, a.hash).catch((error) => {
                    if (
                      error instanceof Error &&
                      /Binary file|Invalid UTF-8 text/.test(error.message)
                    )
                      return undefined;
                    throw error;
                  })
                : undefined;
            const result = await execute();
            if (result && typeof result === 'object') {
              const change =
                id === 'file.create' && 'hash' in result && typeof result.hash === 'string'
                  ? { path: a.path, before: '', beforeHash: '', afterHash: result.hash }
                  : id === 'file.delete' && before
                    ? {
                        path: a.path,
                        before: before.text,
                        beforeHash: before.expected,
                        afterHash: '',
                        mode: before.mode,
                      }
                    : id === 'directory.create'
                      ? {
                          path: a.path,
                          before: '',
                          beforeHash: '',
                          afterHash: 'directory',
                          kind: 'directory' as const,
                        }
                      : undefined;
              if (change) {
                const checkpoint = this.checkpoints.add(agent.id, [change], id);
                return { ...result, ...(checkpoint ? { checkpoint } : {}) };
              }
            }
            if (
              before &&
              result &&
              typeof result === 'object' &&
              'hash' in result &&
              typeof result.hash === 'string'
            ) {
              const checkpoint = this.checkpoints.add(
                agent.id,
                [
                  {
                    path: a.path,
                    before: before.text,
                    beforeHash: before.expected,
                    afterHash: result.hash,
                  },
                ],
                id,
              );
              return { ...result, ...(checkpoint ? { checkpoint } : {}) };
            }
            return result;
          },
        );
      } else value = await execute();
      // Save only after the exact locally approved operation was accepted; the current call retains its original grant identity.
      if (
        remember &&
        !signal?.aborted &&
        this.host.active(agent) &&
        this.decision(agent, id, op) === decision
      ) {
        if (approvalKey) await this.host.rememberApproval?.(agent, id, approvalKey, signal);
      }
      status = 'ok';
      return value;
    } catch (e) {
      status = errorTag(e);
      throw e;
    } finally {
      this.host.audit(agent, id, status, Date.now() - started);
    }
  }
}
/** Map common failures to machine-readable categories for recovery. */
export function errorTag(e: unknown): string {
  if (e instanceof z.ZodError) return 'invalid-args';
  const msg = e instanceof Error ? e.message : '';
  if (/^Work session required or expired|^Multiple work sessions/i.test(msg))
    return 'work-session-required';
  if (/^Collaboration conflict:/i.test(msg)) return 'collaboration-conflict';
  if (/^Project memory changed; read current revision/i.test(msg)) return 'project-revision';
  if (/^Unknown operation; use discover/i.test(msg)) return 'unknown-operation';
  if (/File changed; read it again/i.test(msg)) return 'stale-hash';
  if (/must match exactly once/i.test(msg)) return 'no-match';
  if (/Permission denied/i.test(msg)) return 'denied';
  if (/Blocked|Path blocked|Unsafe path|Linked files|Outside workspace/i.test(msg))
    return 'blocked';
  if (/revoked|expired/i.test(msg)) return 'revoked';
  if (/abort|cancelled/i.test(msg)) return 'cancelled';
  if (/timed out/i.test(msg)) return 'timeout';
  return 'error';
}
export const descriptions: Record<Category, string> = {
  context: 'Workspace context.',
  read: 'Read files, media or list directories.',
  search: 'Search project text.',
  edit: 'Create, replace or append file content.',
  run: 'Start an approved local command or shell script.',
  process: 'Inspect, feed or cancel command jobs.',
  inspect: 'Read Git and editor information.',
  action: 'Perform approved Git or deletion operations.',
};
export function bounded(value: unknown, max: number) {
  const safe = JSON.stringify(value ?? null, (_key, v) => (typeof v === 'string' ? redact(v) : v));
  return safe.length <= max
    ? safe
    : JSON.stringify({ truncated: true, preview: safe.slice(0, max - 100) });
}
