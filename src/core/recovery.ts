import { setTimeout as delay } from 'node:timers/promises';
export interface RecoveryPlan {
  signature: string;
  endpoint: string;
  folders: string[];
  roots: string[];
}
/** Bound unattended reconnect attempts and make backoff cancellable. */
export class RecoveryBudget {
  private used = 0;
  constructor(private delays = [2000, 5000, 10000]) {}
  reset() {
    this.used = 0;
  }
  get remaining() {
    return Math.max(0, this.delays.length - this.used);
  }
  /** Consume a retry slot before waiting so cancellations cannot permit unlimited retries. */
  async next(signal: AbortSignal, report: (attempt: number, waitMs: number) => void) {
    if (!this.remaining || signal.aborted) return false;
    const wait = this.delays[this.used++];
    report(this.used, wait);
    try {
      await delay(wait, undefined, { signal });
      return !signal.aborted;
    } catch {
      return false;
    }
  }
}
export function sameSet(a: string[], b: string[]) {
  return a.length === b.length && a.every((value) => b.includes(value));
}
