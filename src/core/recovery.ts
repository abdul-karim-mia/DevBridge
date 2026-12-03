import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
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

/** Versioned fingerprint of the approved remote exposure; order of workspace selection is irrelevant. */
export function remoteConsentKey(configuration: readonly unknown[], roots: readonly string[]) {
  return createHash('sha256')
    .update(JSON.stringify([1, configuration, [...new Set(roots)].sort()]))
    .digest('hex');
}
/** Only reuse a previously selected subset when the complete open-folder set is unchanged. */
export function approvedStartupFolders(
  open: string[],
  savedOpen: unknown,
  savedSelected: unknown,
): string[] {
  if (
    !Array.isArray(savedOpen) ||
    !Array.isArray(savedSelected) ||
    !savedOpen.every((v) => typeof v === 'string') ||
    !savedSelected.every((v) => typeof v === 'string') ||
    !sameSet(open, savedOpen) ||
    new Set(savedSelected).size !== savedSelected.length ||
    !savedSelected.every((v) => open.includes(v))
  )
    return [];
  return open.filter((v) => savedSelected.includes(v));
}
export function hasRemoteConsent(saved: unknown, key: string) {
  return typeof saved === 'string' && /^[a-f0-9]{64}$/.test(saved) && saved === key;
}
