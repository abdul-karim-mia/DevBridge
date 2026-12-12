/** Encrypted OAuth storage. Never store raw access tokens or client secrets. */
import { createHash } from 'node:crypto';
import { parseOAuthState, type OAuthState, type StoredSession } from './oauth';
import { serializePersistedAgent } from '../policy';
interface Secrets {
  get(key: string): Thenable<string | undefined>;
  store(key: string, value: string): Thenable<void>;
  delete(key: string): Thenable<void>;
}
/** Merge grants for the same public resource, preferring the newer rotated token. */
export function mergeOAuthStates(
  shared: OAuthState | undefined,
  legacy: OAuthState | undefined,
): OAuthState | undefined {
  if (!shared) return legacy ? parseOAuthState(legacy) : undefined;
  const current = parseOAuthState(shared);
  if (!legacy) return current;
  const previous = parseOAuthState(legacy);
  if (current.resource !== previous.resource) return current;

  const sessions = new Map<string, StoredSession>();
  for (const session of previous.sessions) sessions.set(session.agent.id, structuredClone(session));
  for (const session of current.sessions) {
    const old = sessions.get(session.agent.id);
    if (!old) {
      sessions.set(session.agent.id, structuredClone(session));
      continue;
    }
    const preferred = session.sequence >= old.sequence ? session : old;
    const fallback = preferred === session ? old : session;
    sessions.set(session.agent.id, {
      ...preferred,
      agent: {
        ...fallback.agent,
        ...preferred.agent,
        workspaces: { ...(fallback.agent.workspaces || {}), ...(preferred.agent.workspaces || {}) },
        deviceGrants: {
          ...(fallback.agent.deviceGrants || {}),
          ...(preferred.agent.deviceGrants || {}),
        },
      },
    });
  }
  return parseOAuthState({
    version: 1,
    resource: current.resource,
    sessions: [...sessions.values()].slice(0, 32),
  });
}

export class OAuthVault {
  readonly key: string;
  private tail: Promise<void> = Promise.resolve();
  private failed = false;
  constructor(
    private secrets: Secrets,
    storageIdentity: string,
    private onFailure: () => Promise<void>,
  ) {
    this.key = 'devbridge.oauth.v1.' + createHash('sha256').update(storageIdentity).digest('hex');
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
      const validated = parseOAuthState(snapshot);
      const data = JSON.stringify({
        ...validated,
        sessions: validated.sessions.map((s) => ({
          ...s,
          agent: serializePersistedAgent(s.agent),
        })),
      });
      if (data.length > 2_000_000) throw Error('OAuth storage limit exceeded');
      try {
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
