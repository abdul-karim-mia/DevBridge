export interface Limits {
  global: number;
  perAgent: number;
  queue: number;
  jobs: number;
}
export const profiles = {
  Lightweight: { global: 8, perAgent: 2, queue: 16, jobs: 2 },
  Balanced: { global: 16, perAgent: 4, queue: 32, jobs: 4 },
  Performance: { global: 32, perAgent: 8, queue: 64, jobs: 8 },
} satisfies Record<string, Limits>;
type Waiting = {
  owner: string;
  start: () => void;
  reject: (e: Error) => void;
  signal: AbortSignal;
  cancel: () => void;
  timer: ReturnType<typeof setTimeout>;
};
/** Bound total and per-owner concurrency and queue size; rotate eligible owners to reduce monopolization. */
export class Scheduler {
  private queue: Waiting[] = [];
  private active = new Map<string, number>();
  private total = 0;
  private rotation: string[] = [];
  private last = '';
  private closed = false;
  constructor(readonly limits: Limits) {}
  get perAgentQueue() {
    return Math.max(this.limits.perAgent, Math.ceil(this.limits.queue / 4));
  }
  get stats() {
    return { active: this.total, queued: this.queue.length };
  }
  /** Reject excess queued work and release capacity in finally regardless of outcome. */
  run<T>(owner: string, signal: AbortSignal, work: () => Promise<T> | T): Promise<T> {
    if (this.closed || signal.aborted) return Promise.reject(Error('Request cancelled'));
    if (
      this.queue.length >= this.limits.queue ||
      this.queue.filter((x) => x.owner === owner).length >= this.perAgentQueue
    )
      return Promise.reject(Error('Request queue full; retry later'));
    return new Promise<T>((resolve, reject) => {
      const remove = () => {
        const i = this.queue.indexOf(item);
        if (i >= 0) this.queue.splice(i, 1);
        if (!this.queue.some((x) => x.owner === owner))
          this.rotation = this.rotation.filter((x) => x !== owner);
        clearTimeout(item.timer);
        signal.removeEventListener('abort', item.cancel);
      };
      const item: Waiting = {
        owner,
        signal,
        reject,
        cancel: () => {
          remove();
          reject(Error('Request cancelled'));
          this.drain();
        },
        timer: setTimeout(() => {
          remove();
          reject(Error('Request queue timed out'));
          this.drain();
        }, 30000),
        start: () => {
          remove();
          this.total++;
          this.last = owner;
          this.active.set(owner, (this.active.get(owner) || 0) + 1);
          Promise.resolve()
            .then(() => {
              if (signal.aborted || this.closed) throw Error('Request cancelled');
              return work();
            })
            .then(resolve, reject)
            .finally(() => {
              this.total--;
              const count = (this.active.get(owner) || 1) - 1;
              if (count) this.active.set(owner, count);
              else this.active.delete(owner);
              this.drain();
            });
        },
      };
      signal.addEventListener('abort', item.cancel, { once: true });
      this.queue.push(item);
      if (!this.rotation.includes(owner)) this.rotation.push(owner);
      this.drain();
    });
  }
  /** Prefer an eligible owner other than the last scheduled owner, while permitting single-owner progress. */
  private drain() {
    while (!this.closed && this.total < this.limits.global) {
      const eligible = (owner: string) => (this.active.get(owner) || 0) < this.limits.perAgent;
      let i = this.rotation.findIndex((owner) => owner !== this.last && eligible(owner));
      if (i < 0) i = this.rotation.findIndex(eligible);
      if (i < 0) break;
      const owner = this.rotation.splice(i, 1)[0];
      const item = this.queue.find((x) => x.owner === owner);
      if (!item) continue;
      item.start();
      if (this.queue.some((x) => x.owner === owner)) this.rotation.push(owner);
    }
  }
  cancel(owner: string) {
    for (const item of [...this.queue]) if (item.owner === owner) item.cancel();
  }
  close() {
    this.closed = true;
    for (const item of [...this.queue]) item.cancel();
  }
}
