import { randomUUID } from 'node:crypto';
export type ApprovalFailure =
  'timeout' | 'cancelled' | 'revoked' | 'busy' | 'unavailable' | 'invalid';
export type ApprovalDecision = boolean | 'always' | ApprovalFailure;
export function approvalError(result: ApprovalDecision): Error | undefined {
  if (result === true || result === 'always') return;
  const messages: Record<ApprovalFailure, string> = {
    timeout: 'Approval timed out; retry and review the local request',
    cancelled: 'Approval cancelled before a decision',
    revoked: 'Approval revoked because access changed',
    busy: 'Approval queue busy; retry later',
    unavailable: 'Approval UI unavailable; open DevBridge and retry',
    invalid: 'Invalid approval decision',
  };
  return Error(result === false ? 'Permission denied by local review' : messages[result]);
}
export interface ApprovalItem {
  rememberable?: boolean;
  id: string;
  agentId: string;
  agent: string;
  workspace: string;
  operation: string;
  created: number;
  expires: number;
  reviewing: boolean;
}
type Entry = {
  item: ApprovalItem;
  detail: string;
  preview?: () => Promise<void>;
  active: () => boolean;
  controller: AbortController;
  finish: (allow: ApprovalDecision) => void;
};
/** Bounded queue of expiring local reviews, not reusable authorization grants. */
export class ApprovalManager {
  private entries = new Map<string, Entry>();
  constructor(
    private changed: () => void,
    private max = 16,
  ) {}
  list() {
    return [...this.entries.values()].map((e) => ({ ...e.item }));
  }
  /** Fail closed on cancellation, expiry, saturation or revoked access. Recheck authorization even after approval. */
  request(
    info: Omit<ApprovalItem, 'id' | 'created' | 'expires' | 'reviewing'>,
    detail: string,
    active: () => boolean,
    signal?: AbortSignal,
    timeout = 120000,
    preview?: () => Promise<void>,
  ) {
    if (signal?.aborted) return Promise.resolve<ApprovalDecision>('cancelled');
    if (!active()) return Promise.resolve<ApprovalDecision>('revoked');
    if (timeout <= 0) return Promise.resolve<ApprovalDecision>('timeout');
    if (this.entries.size >= this.max) return Promise.resolve<ApprovalDecision>('busy');
    return new Promise<ApprovalDecision>((resolve) => {
      const controller = new AbortController();
      const created = Date.now(),
        id = randomUUID(),
        item = { ...info, id, created, expires: created + timeout, reviewing: false };
      const cancel = () => finish('cancelled');
      const finish = (allow: ApprovalDecision) => {
        if (!this.entries.delete(id)) return;
        controller.abort();
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        resolve(
          signal?.aborted
            ? 'cancelled'
            : !active()
              ? 'revoked'
              : Date.now() >= item.expires
                ? 'timeout'
                : allow === 'always' && !item.rememberable
                  ? 'invalid'
                  : allow,
        );
        this.changed();
      };
      const timer = setTimeout(() => finish('timeout'), timeout);
      this.entries.set(id, { item, detail, preview, active, controller, finish });
      signal?.addEventListener('abort', cancel, { once: true });
      this.changed();
    });
  }
  /** Bind the review to the original arguments and identity; prevent concurrent reviews of the same request. */
  async review(
    id: string,
    show: (
      title: string,
      detail: string,
      signal: AbortSignal,
      preview?: () => Promise<void>,
    ) => Promise<ApprovalDecision>,
  ) {
    const entry = this.entries.get(id);
    if (!entry || entry.item.reviewing) return;
    if (!entry.active() || Date.now() >= entry.item.expires) {
      entry.finish(entry.active() ? 'timeout' : 'revoked');
      return;
    }
    entry.item.reviewing = true;
    this.changed();
    try {
      const allowed = await show(
        entry.item.agent + ' requests ' + entry.item.operation + ' in ' + entry.item.workspace,
        entry.detail,
        entry.controller.signal,
        entry.preview
          ? async () => {
              if (
                !entry.active() ||
                entry.controller.signal.aborted ||
                Date.now() >= entry.item.expires
              )
                throw Error('Review expired');
              await entry.preview!();
            }
          : undefined,
      );
      entry.finish(allowed);
    } catch {
      entry.finish('unavailable');
    }
  }
  deny(id: string) {
    this.entries.get(id)?.finish(false);
  }
  cancelAgent(agentId: string) {
    for (const e of [...this.entries.values()]) if (e.item.agentId === agentId) e.finish('revoked');
  }
  clear() {
    for (const e of [...this.entries.values()]) e.finish('cancelled');
  }
}
