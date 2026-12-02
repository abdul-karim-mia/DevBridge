/** Shared bounded retention for all roots in one gateway. Payloads are counted conservatively. */
export class RetentionBudget {
  private entries = new Map<symbol, { bytes: number; evict: () => void }>();
  private used = 0;
  constructor(readonly limit = 64 * 1024 * 1024) {}
  get bytes() {
    return this.used;
  }
  reserve(bytes: number, evict: () => void): () => void {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.limit)
      throw Error('Invalid retention reservation');
    while (this.used + bytes > this.limit) {
      const oldest = this.entries.keys().next().value;
      if (!oldest) break;
      const entry = this.entries.get(oldest)!;
      this.entries.delete(oldest);
      this.used -= entry.bytes;
      entry.evict();
    }
    const key = Symbol();
    this.entries.set(key, { bytes, evict });
    this.used += bytes;
    return () => {
      const entry = this.entries.get(key);
      if (entry) {
        this.entries.delete(key);
        this.used -= entry.bytes;
      }
    };
  }
}
