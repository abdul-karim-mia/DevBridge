import { z } from 'zod';
const recordSchema = z
  .object({
    time: z.number().int().nonnegative(),
    agent: z.string().regex(/^[a-f0-9]{16}$/),
    root: z.string().regex(/^[a-f0-9]{24}$/),
    operation: z.string().regex(/^[a-z][a-zA-Z0-9.]{0,99}$/),
    status: z.enum([
      'ok',
      'error',
      'blocked',
      'denied',
      'revoked',
      'cancelled',
      'timeout',
      'invalid-args',
      'no-match',
      'stale-hash',
    ]),
    duration: z.number().int().nonnegative(),
  })
  .strict();
export type AuditEntry = z.infer<typeof recordSchema>;
export class SavedAudit {
  private records: AuditEntry[];
  private dirty = false;
  private writing?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(
    initial: unknown,
    private save: (entries: AuditEntry[]) => Promise<void>,
    private failed: () => void,
  ) {
    this.records = Array.isArray(initial)
      ? initial.slice(-1000).flatMap((v) => {
          const p = recordSchema.safeParse(v);
          return p.success ? [p.data] : [];
        })
      : [];
  }
  get count() {
    return this.records.length;
  }
  list() {
    return this.records.map((r) => ({ ...r })).reverse();
  }
  record(value: AuditEntry) {
    const entry = recordSchema.safeParse(value);
    if (!entry.success) return;
    this.records.push(entry.data);
    if (this.records.length > 1000) this.records.shift();
    this.dirty = true;
    if (!this.timer && !this.writing) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.flush().catch(() => this.failed());
      }, 250);
      this.timer.unref?.();
    }
  }
  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (!this.writing)
      this.writing = Promise.resolve()
        .then(async () => {
          while (this.dirty) {
            this.dirty = false;
            try {
              await this.save(this.records.map((r) => ({ ...r })));
            } catch (e) {
              this.dirty = true;
              throw e;
            }
          }
        })
        .finally(() => {
          this.writing = undefined;
        });
    return this.writing;
  }
  async clear() {
    this.records = [];
    this.dirty = true;
    await this.flush();
  }
}
