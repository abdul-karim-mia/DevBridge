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
  list() {
    return this.records.map((r) => ({ ...r })).reverse();
  }
  record(value: AuditEntry) {
    const entry = recordSchema.safeParse(value);
    if (!entry.success) return;
    this.records = [...this.records.slice(-999), entry.data];
    this.dirty = true;
    void this.flush().catch(() => this.failed());
  }
  flush() {
    if (!this.writing)
      this.writing = Promise.resolve()
        .then(async () => {
          while (this.dirty) {
            this.dirty = false;
            await this.save(this.records.map((r) => ({ ...r })));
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
