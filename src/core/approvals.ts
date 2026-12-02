import { randomUUID } from 'node:crypto';
export type ApprovalDecision = boolean | 'always';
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
    if (this.entries.size >= this.max || signal?.aborted || !active())
      return Promise.resolve(false);
    return new Promise<ApprovalDecision>((resolve) => {
      const controller = new AbortController();
      const created = Date.now(),
        id = randomUUID(),
        item = { ...info, id, created, expires: created + timeout, reviewing: false };
      const cancel = () => finish(false);
      const finish = (allow: ApprovalDecision) => {
        if (!this.entries.delete(id)) return;
        controller.abort();
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        resolve(
          allow && !signal?.aborted && Date.now() < item.expires && active()
            ? allow === 'always' && !item.rememberable
              ? false
              : allow
            : false,
        );
        this.changed();
      };
      const timer = setTimeout(cancel, timeout);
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
      entry.finish(false);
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
      entry.finish(false);
    }
  }
  deny(id: string) {
    this.entries.get(id)?.finish(false);
  }
  cancelAgent(agentId: string) {
    for (const e of [...this.entries.values()]) if (e.item.agentId === agentId) e.finish(false);
  }
  clear() {
    for (const e of [...this.entries.values()]) e.finish(false);
  }
}
