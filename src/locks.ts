/** In-process coordination only; other editors and programs do not participate. */
export class Locks {
  private tails = new Map<string, Promise<void>>();
  /** Acquire unique keys in deterministic order to avoid lock-order deadlocks. */
  async withMany<T>(keys: string[], work: () => Promise<T> | T): Promise<T> {
    const ordered = [...new Set(keys)].sort();
    const acquire = (i: number): Promise<T> =>
      i === ordered.length
        ? Promise.resolve().then(work)
        : this.with(ordered[i], () => acquire(i + 1));
    return acquire(0);
  }
  /** Release the key in finally even when protected work fails. */
  async with<T>(key: string, work: () => Promise<T> | T): Promise<T> {
    const previous = this.tails.get(key) || Promise.resolve();
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => hold);
    this.tails.set(key, tail);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}
