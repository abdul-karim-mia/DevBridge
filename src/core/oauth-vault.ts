/** Workspace-scoped encrypted OAuth storage. Never store raw access tokens or client secrets. */
import { createHash } from 'node:crypto';
import { parseOAuthState, type OAuthState } from './oauth';
import { serializePersistedAgent } from '../policy';
interface Secrets {
  get(key: string): Thenable<string | undefined>;
  store(key: string, value: string): Thenable<void>;
  delete(key: string): Thenable<void>;
}
export class OAuthVault {
  readonly key: string;
  private tail: Promise<void> = Promise.resolve();
  private failed = false;
  constructor(
    private secrets: Secrets,
    workspaceIdentity: string,
    private onFailure: () => Promise<void>,
  ) {
    this.key = 'devbridge.oauth.v1.' + createHash('sha256').update(workspaceIdentity).digest('hex');
  }
  async load() {
    const raw = await this.secrets.get(this.key);
    if (raw === undefined) return;
    if (raw.length > 2_000_000) throw Error('Stored OAuth state too large');
    return parseOAuthState(JSON.parse(raw));
  }
  write(state: OAuthState) {
    // Capture the state at enqueue time; later edits must not mutate queued writes.
    const snapshot = structuredClone(state);
    const operation = this.tail.then(async () => {
      if (this.failed) throw Error('OAuth storage unavailable');
      try {
        const validated = parseOAuthState(snapshot);
        const data = JSON.stringify({
          ...validated,
          sessions: validated.sessions.map((s) => ({
            ...s,
            agent: serializePersistedAgent(s.agent),
          })),
        });
        if (data.length > 2_000_000) throw Error('OAuth storage limit exceeded');
        await this.secrets.store(this.key, data);
      } catch {
        this.failed = true;
        // Try to erase the old record and persist a fail-closed marker separately.
        // Never acknowledge issuance or rotation on a failed durable write.
        await Promise.allSettled([this.secrets.delete(this.key), this.onFailure()]);
        throw Error('OAuth storage unavailable');
      }
    });
    this.tail = operation.catch(() => {});
    return operation;
  }
  async flush() {
    await this.tail;
  }
}
