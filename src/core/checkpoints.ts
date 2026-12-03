import { randomUUID } from 'node:crypto';
import type { RetentionBudget } from './retention';
export interface ChangeSnapshot {
  path: string;
  before: string;
  beforeHash: string;
  afterHash: string;
  kind?: 'directory';
  mode?: number;
}
interface Checkpoint {
  id: string;
  owner: string;
  time: number;
  changes: ChangeSnapshot[];
  bytes: number;
  restored: boolean;
  operation?: string;
  release?: () => void;
}
/** Session-local, bounded, workspace-scoped snapshots. Never return source text in history metadata. */
export class Checkpoints {
  private entries: Checkpoint[] = [];
  constructor(private budget?: RetentionBudget) {}
  private remove(id: string) {
    const i = this.entries.findIndex((e) => e.id === id);
    if (i >= 0) {
      const [entry] = this.entries.splice(i, 1);
      entry.release?.();
    }
  }
  add(owner: string, changes: ChangeSnapshot[], operation?: string) {
    const bytes = changes.reduce((n, c) => n + Buffer.byteLength(c.before), 0);
    if (!changes.length || bytes > 8_000_000) return undefined;
    const entry: Checkpoint = {
      id: randomUUID(),
      owner,
      time: Date.now(),
      changes,
      bytes,
      restored: false,
      operation,
    };
    entry.release = this.budget?.reserve(
      changes.reduce((n, c) => n + c.before.length * 2 + c.path.length * 2 + 256, 0),
      () => this.remove(entry.id),
    );
    this.entries.push(entry);
    while (this.entries.length > 24 || this.entries.reduce((n, e) => n + e.bytes, 0) > 16_000_000)
      this.remove(this.entries[0].id);
    return entry.id;
  }
  list(owner: string) {
    return this.entries
      .filter((e) => e.owner === owner)
      .map((e) => ({
        id: e.id,
        time: e.time,
        restored: e.restored,
        operation: e.operation,
        restoreOperation: e.changes.some((c) => !c.beforeHash || !c.afterHash || c.kind)
          ? 'checkpoint.restoreChanges'
          : 'checkpoint.restore',
        files: e.changes.map((c) => ({
          path: c.path,
          beforeHash: c.beforeHash,
          afterHash: c.afterHash,
          ...(c.kind ? { kind: c.kind } : {}),
        })),
      }))
      .reverse();
  }
  get(owner: string, id: string) {
    const e = this.entries.find((e) => e.id === id && e.owner === owner && !e.restored);
    if (!e) throw Error('Checkpoint unavailable');
    return e;
  }
  clear(owner?: string) {
    for (const e of [...this.entries]) if (!owner || e.owner === owner) this.remove(e.id);
  }
}
/** Strict unified diff hunks for one existing file. No filename directives, fuzzy offsets or newline markers.
 * The caller supplies an authorized path and exact version hash separately.
 */
export function applyHunks(original: string, patch: string) {
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  if (original.replace(/\r\n/g, '').includes('\r')) throw Error('Unsupported line endings');
  const trailing = original.endsWith('\n');
  const source = original ? original.split(/\r?\n/) : [];
  if (trailing) source.pop();
  const endings = Array.from(original.matchAll(/\r?\n/g), (m) => m[0]);
  const sourceLine = (i: number) => ({ value: source[i], ending: endings[i] || '' });
  const lines = patch.replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  let cursor = 0,
    i = 0,
    hunks = 0;
  const result: { value: string; ending: string }[] = [];
  const copy = (end: number) => {
    for (; cursor < end; cursor++) result.push(sourceLine(cursor));
  };
  while (i < lines.length) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(lines[i++]);
    if (!header) throw Error('Expected unified diff hunk header');
    if (++hunks > 100) throw Error('Too many hunks');
    const oldCount = Number(header[2] ?? 1),
      newCount = Number(header[4] ?? 1);
    const start = Number(header[1]) - (oldCount === 0 ? 0 : 1);
    if (
      start < cursor ||
      start > source.length ||
      Number(header[3]) !== result.length + start - cursor + (newCount === 0 ? 0 : 1)
    )
      throw Error('Invalid hunk position');
    copy(start);
    const insertedEnding = endings[start] || endings[start - 1] || eol;
    let consumed = 0,
      produced = 0;
    while (i < lines.length && !lines[i].startsWith('@@ ')) {
      const l = lines[i++],
        prefix = l[0],
        value = l.slice(1);
      if (prefix === ' ' || prefix === '-') {
        if (source[cursor] !== value) throw Error('Patch context does not match');
        if (prefix === ' ') {
          result.push(sourceLine(cursor));
          produced++;
        }
        cursor++;
        consumed++;
      }
      if (prefix === '+') {
        result.push({ value, ending: insertedEnding });
        produced++;
      }
      if (![' ', '-', '+'].includes(prefix)) throw Error('Unsupported patch directive');
    }
    if (consumed !== oldCount || produced !== newCount)
      throw Error('Patch hunk line counts do not match');
  }
  if (!hunks) throw Error('No patch hunks');
  copy(source.length);
  const value = result
    .map((l, i) => l.value + (i === result.length - 1 && !trailing ? '' : l.ending || eol))
    .join('');
  if (Buffer.byteLength(value) > 2_000_000) throw Error('Patched file exceeds limit');
  return value;
}
