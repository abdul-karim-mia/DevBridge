import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { diagnosticText } from './activity';
const text = (max: number) => z.string().max(max);
const taskSchema = z
  .object({
    id: z.string().uuid(),
    title: text(500),
    status: z.enum(['pending', 'in_progress', 'done']),
    details: text(2000),
  })
  .strict();
const decisionSchema = z
  .object({
    id: z.string().uuid(),
    title: text(500),
    reason: text(3000),
    time: z.number().int().nonnegative(),
  })
  .strict();
const historySchema = z
  .object({
    revision: z.number().int().positive(),
    time: z.number().int().nonnegative(),
    actor: text(100),
    change: text(100),
  })
  .strict();
const stateSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    summary: text(6000),
    objective: text(2000),
    architecture: text(10000),
    conventions: text(6000),
    knownIssues: z.array(text(1000)).max(40),
    handoff: text(6000),
    tasks: z.array(taskSchema).max(60),
    decisions: z.array(decisionSchema).max(60),
    archivedTasks: z.array(taskSchema).max(60).default([]),
    archivedDecisions: z.array(decisionSchema).max(60).default([]),
    history: z.array(historySchema).max(100),
  })
  .strict();
export type ProjectState = z.infer<typeof stateSchema>;
export const blankProject = (): ProjectState => ({
  revision: 0,
  summary: '',
  objective: '',
  architecture: '',
  conventions: '',
  knownIssues: [],
  handoff: '',
  tasks: [],
  decisions: [],
  archivedTasks: [],
  archivedDecisions: [],
  history: [],
});
export const memoryPatch = z
  .object({
    summary: text(6000).optional(),
    objective: text(2000).optional(),
    architecture: text(10000).optional(),
    conventions: text(6000).optional(),
    knownIssues: z.array(text(1000)).max(40).optional(),
    handoff: text(6000).optional(),
  })
  .strict()
  .refine((p) => Object.keys(p).length > 0, 'No changes');
export const taskPatch = taskSchema
  .omit({ id: true })
  .extend({ id: z.string().uuid().optional() })
  .strict();
export const decisionPatch = decisionSchema.pick({ title: true, reason: true }).strict();
export const revisionSchema = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER - 1);
function clean<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_k, v) => (typeof v === 'string' ? diagnosticText(v) : v)),
  ) as T;
}
/** One serialized store per authorized root. Reject stale writes; history never stores prior text. */
export class ProjectMemory {
  private queue = Promise.resolve();
  constructor(
    private load: () => unknown,
    private save: (state: ProjectState) => Promise<void>,
  ) {}
  read(): ProjectState {
    const value = this.load();
    return value === undefined ? blankProject() : stateSchema.parse(value);
  }
  private mutate(
    revision: number,
    actor: string,
    change: string,
    active: () => boolean,
    apply: (s: ProjectState) => ProjectState,
  ) {
    const work = this.queue.then(async () => {
      if (!active()) throw Error('Session revoked');
      const current = this.read();
      if (current.revision !== revision)
        throw Error('Project memory changed; read current revision');
      const next = stateSchema.parse({
        ...apply(current),
        revision: revision + 1,
        history: [
          ...current.history,
          {
            revision: revision + 1,
            time: Date.now(),
            actor: diagnosticText(actor).slice(0, 100),
            change,
          },
        ].slice(-100),
      });
      if (Buffer.byteLength(JSON.stringify(next)) > 200000)
        throw Error('Project memory exceeds size limit');
      if (!active()) throw Error('Session revoked');
      await this.save(next);
      return next;
    });
    this.queue = work.then(
      () => {},
      () => {},
    );
    return work;
  }
  update(revision: number, actor: string, patch: unknown, active: () => boolean) {
    const p = clean(memoryPatch.parse(patch));
    return this.mutate(revision, actor, 'memory updated', active, (s) => ({ ...s, ...p }));
  }
  task(revision: number, actor: string, patch: unknown, active: () => boolean) {
    const p = clean(taskPatch.parse(patch));
    return this.mutate(revision, actor, 'task updated', active, (s) => {
      const id = p.id || randomUUID();
      if (p.id && !s.tasks.some((t) => t.id === id)) throw Error('Unknown task');
      return { ...s, tasks: [...s.tasks.filter((t) => t.id !== id), { ...p, id }] };
    });
  }
  archive(
    revision: number,
    actor: string,
    kind: 'task' | 'decision',
    id: string,
    restore: boolean,
    active: () => boolean,
  ) {
    return this.mutate(
      revision,
      actor,
      (restore ? 'restored ' : 'archived ') + kind,
      active,
      (s) => {
        if (kind === 'task') {
          const from = restore ? s.archivedTasks : s.tasks;
          const item = from.find((x) => x.id === id);
          if (!item) throw Error('Unknown task');
          return {
            ...s,
            tasks: restore ? [...s.tasks, item] : s.tasks.filter((x) => x.id !== id),
            archivedTasks: restore
              ? s.archivedTasks.filter((x) => x.id !== id)
              : [...s.archivedTasks, item],
          };
        }
        const from = restore ? s.archivedDecisions : s.decisions;
        const item = from.find((x) => x.id === id);
        if (!item) throw Error('Unknown decision');
        return {
          ...s,
          decisions: restore ? [...s.decisions, item] : s.decisions.filter((x) => x.id !== id),
          archivedDecisions: restore
            ? s.archivedDecisions.filter((x) => x.id !== id)
            : [...s.archivedDecisions, item],
        };
      },
    );
  }
  decision(revision: number, actor: string, patch: unknown, active: () => boolean) {
    const p = clean(decisionPatch.parse(patch));
    return this.mutate(revision, actor, 'decision recorded', active, (s) => ({
      ...s,
      decisions: [...s.decisions, { ...p, id: randomUUID(), time: Date.now() }],
    }));
  }
}
