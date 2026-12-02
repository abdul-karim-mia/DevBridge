import { randomUUID } from 'node:crypto';
export interface ChangeSnapshot {
  path: string;
  before: string;
  beforeHash: string;
  afterHash: string;
}
interface Checkpoint {
  id: string;
  owner: string;
  time: number;
  changes: ChangeSnapshot[];
  bytes: number;
  restored: boolean;
}
/** Session-local, bounded, workspace-scoped snapshots. Never return source text in history metadata. */
export class Checkpoints {
  private entries: Checkpoint[] = [];
  add(owner: string, changes: ChangeSnapshot[]) {
    const bytes = changes.reduce((n, c) => n + Buffer.byteLength(c.before), 0);
    if (!changes.length || bytes > 8_000_000) return undefined;
    const entry = { id: randomUUID(), owner, time: Date.now(), changes, bytes, restored: false };
    this.entries.push(entry);
    while (this.entries.length > 24 || this.entries.reduce((n, e) => n + e.bytes, 0) > 16_000_000)
      this.entries.shift();
    return entry.id;
  }
  list(owner: string) {
    return this.entries
      .filter((e) => e.owner === owner)
      .map((e) => ({
        id: e.id,
        time: e.time,
        restored: e.restored,
        files: e.changes.map((c) => ({
          path: c.path,
          beforeHash: c.beforeHash,
          afterHash: c.afterHash,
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
    this.entries = owner ? this.entries.filter((e) => e.owner !== owner) : [];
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
  const lines = patch.replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  let cursor = 0,
    i = 0,
    hunks = 0;
  const result: string[] = [];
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
    result.push(...source.slice(cursor, start));
    cursor = start;
    let consumed = 0,
      produced = 0;
    while (i < lines.length && !lines[i].startsWith('@@ ')) {
      const l = lines[i++],
        prefix = l[0],
        value = l.slice(1);
      if (prefix === ' ' || prefix === '-') {
        if (source[cursor] !== value) throw Error('Patch context does not match');
        cursor++;
        consumed++;
      }
      if (prefix === ' ' || prefix === '+') {
        result.push(value);
        produced++;
      }
      if (![' ', '-', '+'].includes(prefix)) throw Error('Unsupported patch directive');
    }
    if (consumed !== oldCount || produced !== newCount)
      throw Error('Patch hunk line counts do not match');
  }
  if (!hunks) throw Error('No patch hunks');
  result.push(...source.slice(cursor));
  const value = result.join(eol) + (trailing && result.length ? eol : '');
  if (Buffer.byteLength(value) > 2_000_000) throw Error('Patched file exceeds limit');
  return value;
}
