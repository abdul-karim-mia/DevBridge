import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
export type ApprovalFailure =
  'timeout' | 'cancelled' | 'revoked' | 'busy' | 'unavailable' | 'invalid';
export type ApprovalDecision = boolean | 'always' | ApprovalFailure;
const scriptInterpreters =
  /^(?:node|python|python3|py|ruby|perl|php|lua|deno|bun|wsl|java|dotnet)(?:\.exe|\.cmd|\.bat)?$/i;
export function formatApprovalDetail(
  agentName: string,
  workspaceName: string,
  workspaceRoot: string,
  toolName: string,
  op: string,
  args: unknown,
  checkpointFiles?: unknown,
): string {
  const payload =
    ['checkpoint.restore', 'checkpoint.restoreChanges', 'directory.delete'].includes(op) &&
    checkpointFiles !== undefined
      ? { ...(args as object), files: checkpointFiles }
      : args;
  let note = '';
  if (op === 'command.run') {
    const exe = path.basename(String((args as { executable?: unknown })?.executable || ''));
    note = scriptInterpreters.test(exe)
      ? '\nScript interpreters execute arbitrary code as your OS user and may access files outside the workspace.'
      : '\nCommands and Git hooks run as your OS user and may access files outside the workspace.';
  } else if (
    op.startsWith('command.') ||
    op.startsWith('git.') ||
    [
      'project.test',
      'project.build',
      'project.lint',
      'project.typecheck',
      'project.dev',
      'environment.info',
    ].includes(op)
  ) {
    note =
      '\nCommands and Git hooks run as your OS user and may access files outside the workspace.';
  } else if (op === 'checkpoint.restore' || op === 'checkpoint.restoreChanges') {
    note = '\nRestore affects only the checkpoint files whose current hashes match.';
  } else if (op === 'http.request' || op === 'http.authorizedRequest') {
    note = '\nThe request can affect the verified local service.';
  }
  return (
    'Access → ' +
    agentName +
    ' → ' +
    workspaceName +
    ' → ' +
    toolName +
    ' → ' +
    op +
    '\n' +
    workspaceRoot +
    '\n' +
    JSON.stringify(payload, null, 2) +
    note
  );
}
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
  label?: string;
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
