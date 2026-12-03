import { createRequire } from 'node:module';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

export const nativeNgrokVersion = '1.8.1';
type Listener = { url(): string | null; close(): Promise<void> };
export type NativeSdk = { forward(options: Record<string, unknown>): Promise<Listener> };
export function outsideRoots(path: string, roots: string[]) {
  return roots.every((root) => {
    const r = relative(root.toLowerCase().normalize('NFC'), path.toLowerCase().normalize('NFC'));
    return r === '..' || r.startsWith('..' + sep) || isAbsolute(r);
  });
}
/** Load only the explicitly selected, separately installed machine-trusted official package. */
export async function loadNativeNgrok(directory: string, roots: string[]): Promise<NativeSdk> {
  if (!isAbsolute(directory)) throw Error('Native ngrok requires an absolute package directory');
  const root = await realpath(directory);
  if (!outsideRoots(root, roots))
    throw Error('Native ngrok SDK must be outside exposed workspace roots');
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  if (manifest.name !== '@ngrok/ngrok' || manifest.version !== nativeNgrokVersion)
    throw Error('Install the supported official @ngrok/ngrok@' + nativeNgrokVersion + ' package');
  const localRequire = createRequire(join(root, 'package.json'));
  const entry = await realpath(localRequire.resolve(root));
  if (outsideRoots(entry, [root])) throw Error('SDK entry is outside the selected package');
  const sdk = localRequire(entry) as NativeSdk;
  if (typeof sdk.forward !== 'function') throw Error('Unsupported native ngrok SDK');
  return sdk;
}
async function bounded<T>(work: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        abort = () => reject(Error('Native ngrok setup cancelled'));
        timer = setTimeout(() => reject(Error('Native ngrok operation timed out')), ms);
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (abort) signal?.removeEventListener('abort', abort);
  }
}
/** One listener, never a global SDK disconnect. Retain unsettled cleanup and block replacement. */
export class NativeNgrok {
  private pending?: Promise<Listener>;
  private closing?: Promise<void>;
  constructor(
    private load = loadNativeNgrok,
    private timeout = 45000,
  ) {}
  async start(
    directory: string,
    roots: string[],
    port: number,
    domain: string,
    token: string,
    signal?: AbortSignal,
  ) {
    await this.stop();
    signal?.throwIfAborted();
    const expected = new URL(domain);
    if (
      expected.protocol !== 'https:' ||
      expected.username ||
      expected.password ||
      expected.pathname !== '/' ||
      expected.search ||
      expected.hash ||
      expected.port
    )
      throw Error('Native ngrok requires a stable HTTPS hostname');
    if (!token) throw Error('Save an ngrok authtoken before using the native SDK');
    const sdk = await this.load(directory, roots);
    signal?.throwIfAborted();
    const work = Promise.resolve()
      .then(() =>
        sdk.forward({
          addr: 'http://127.0.0.1:' + port,
          domain: expected.hostname,
          authtoken: token,
          authtoken_from_env: false,
          force_new_session: true,
          metadata: 'devbridge-' + randomUUID(),
          proto: 'http',
          schemes: ['https'],
        }),
      )
      .catch(() => {
        throw Error(
          'Native ngrok connection failed; check the configured token, hostname and provider status',
        );
      });
    this.pending = work;
    try {
      const listener = await bounded(work, this.timeout, signal);
      const actual = new URL(listener.url() || '');
      if (
        actual.origin !== expected.origin ||
        actual.pathname !== '/' ||
        actual.username ||
        actual.password ||
        actual.search ||
        actual.hash
      )
        throw Error('Native ngrok returned an unexpected public hostname');
      signal?.throwIfAborted();
      return actual.origin + '/mcp';
    } catch (error) {
      // Arrange closure even if SDK startup resolves after cancellation. Keep the pending
      // handle until closure finishes; a failed close can be retried, never silently ignored.
      try {
        await this.stop();
      } catch {}
      throw error;
    }
  }
  async stop() {
    if (!this.pending) return;
    const pending = this.pending;
    if (!this.closing) {
      const closing = pending.then(
        (listener) => listener.close(),
        () => {},
      );
      this.closing = closing
        .then(() => {
          if (this.pending === pending) this.pending = undefined;
        })
        .finally(() => {
          this.closing = undefined;
        });
    }
    await bounded(this.closing, Math.min(this.timeout, 10000));
  }
}
