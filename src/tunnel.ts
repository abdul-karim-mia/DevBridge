/** Provider subprocess lifecycle and endpoint discovery. Await previous process cleanup before starting another tunnel. */
import { spawn, ChildProcess } from 'node:child_process';
import {
  NgrokLeases,
  Lease,
  retryDomainConflict,
  recoverDomainConflict,
  type DomainProcess,
} from './core/tunnel-ownership';
import { providerFailure } from './provider-errors';
import { ngrokEnvironment } from './credentials';
import { NativeNgrok } from './core/native-ngrok';
export type Provider =
  'Localhost' | 'Cloudflare Quick Tunnel' | 'ngrok' | 'Cloudflare Named Tunnel';
/** Extract the endpoint from recognized provider startup output. */
export function extractTunnelUrl(
  provider: Provider,
  buffer: string,
  domain?: string,
): string | undefined {
  if (provider === 'Cloudflare Quick Tunnel')
    return buffer.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i)?.[0];
  if (provider === 'Cloudflare Named Tunnel')
    return /Registered tunnel connection/i.test(buffer) && domain ? domain : undefined;
  if (provider === 'ngrok') {
    for (const line of buffer.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) continue;
      try {
        const entry = JSON.parse(trimmed) as { msg?: string; url?: string };
        if (
          entry.msg === 'started tunnel' &&
          typeof entry.url === 'string' &&
          entry.url.startsWith('https://')
        )
          return entry.url;
      } catch {}
    }
  }
  return undefined;
}
type TunnelOptions = {
  cloudflared: string;
  ngrok: string;
  ngrokToken?: string;
  ngrokConfig?: string;
  ngrokSdkPath?: string;
  workspaceRoots?: string[];
  domain?: string;
  named?: string;
  protocol?: 'auto' | 'http2' | 'quic';
  ownershipDirectory?: string;
  takeover?: boolean;
  confirmDomainTakeover?: (targets: DomainProcess[]) => Promise<boolean>;
  report?: (message: string) => void;
};
type Running = {
  child: ChildProcess;
  closed: Promise<void>;
  done: boolean;
  intentional: boolean;
  lease?: Lease;
  leases?: NgrokLeases;
};
export class Tunnel {
  private running?: Running;
  private stopping?: Promise<void>;
  private starting = false;
  private native = new NativeNgrok();
  constructor(private launchChild: typeof spawn = spawn) {}
  async start(
    provider: Provider,
    port: number,
    options: TunnelOptions,
    onExit: (superseded?: boolean) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    if (this.starting) throw Error('Tunnel startup already in progress');
    this.starting = true;
    try {
      return await this.startOwned(provider, port, options, onExit, signal);
    } finally {
      this.starting = false;
    }
  }
  /** Prepare ownership tracking and bounded conflict recovery before launching. */
  private async startOwned(
    provider: Provider,
    port: number,
    options: TunnelOptions,
    onExit: (superseded?: boolean) => void,
    signal?: AbortSignal,
  ) {
    await this.stop();
    signal?.throwIfAborted();
    if (provider === 'Localhost') return 'http://127.0.0.1:' + port + '/mcp';
    if (provider === 'ngrok' && options.ngrokSdkPath) {
      options.report?.('Using experimental native ngrok SDK');
      return this.native.start(
        options.ngrokSdkPath,
        options.workspaceRoots || [],
        port,
        options.domain || '',
        options.ngrokToken || '',
        signal,
      );
    }
    const leases =
      provider === 'ngrok' && options.ownershipDirectory
        ? new NgrokLeases(options.ownershipDirectory)
        : undefined;
    if (leases) {
      const count = await leases.reclaim(signal, options.takeover === true);
      if (count) options.report?.('Stopped ' + count + ' previous DevBridge ngrok process(es)');
    }
    const launch = async () => {
      signal?.throwIfAborted();
      const lease = await leases?.create();
      if (signal?.aborted) {
        if (lease) await leases!.release(lease);
        signal.throwIfAborted();
      }
      return this.launch(provider, port, options, onExit, signal, leases, lease);
    };
    return provider === 'ngrok'
      ? retryDomainConflict(launch, signal, options.report, undefined, async (error) => {
          if (!options.takeover || !options.confirmDomainTakeover) return;
          const domain = options.domain || (error as { conflictDomain?: string }).conflictDomain;
          if (!domain) return;
          const count = await recoverDomainConflict(domain, options.confirmDomainTakeover, signal);
          if (count)
            options.report?.(
              'Stopped ' + count + ' conflicting local ngrok process(es); restarting endpoint',
            );
        })
      : launch();
  }
  private async launch(
    provider: Provider,
    port: number,
    options: TunnelOptions,
    onExit: (superseded?: boolean) => void,
    signal?: AbortSignal,
    leases?: NgrokLeases,
    lease?: Lease,
  ): Promise<string> {
    const cloud = provider.startsWith('Cloudflare'),
      local = 'http://127.0.0.1:' + port;
    const args =
      provider === 'Cloudflare Quick Tunnel'
        ? ['tunnel', '--url', local, '--no-autoupdate']
        : provider === 'Cloudflare Named Tunnel'
          ? ['tunnel', '--no-autoupdate', '--url', local, 'run', options.named!]
          : [
              'http',
              local,
              '--log',
              'stdout',
              '--log-format',
              'json',
              '--inspect=false',
              ...(lease ? ['--metadata', lease.marker] : []),
              ...(options.ngrokConfig ? ['--config', options.ngrokConfig] : []),
              ...(options.domain ? ['--url', options.domain] : []),
            ];
    if (cloud && options.protocol && options.protocol !== 'auto')
      args.splice(1, 0, '--protocol', options.protocol);
    let child: ChildProcess;
    try {
      child = this.launchChild(cloud ? options.cloudflared : options.ngrok, args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(provider === 'ngrok' ? { env: ngrokEnvironment(process.env, options.ngrokToken) } : {}),
      });
    } catch (e) {
      if (lease) await leases!.release(lease);
      throw e;
    }
    let resolveClose!: () => void;
    const running: Running = {
      child,
      closed: new Promise<void>((r) => (resolveClose = r)),
      done: false,
      intentional: false,
      lease,
      leases,
    };
    this.running = running;
    child.once('close', () => {
      running.done = true;
      resolveClose();
    });
    return new Promise<string>((resolve, reject) => {
      let ready = false,
        settled = false,
        buffer = '',
        publicUrl: string | undefined,
        registered = false;
      const timeout = setTimeout(() => fail(providerFailure(provider, buffer, 'timeout')), 45000);
      const cleanup = () => {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', cancel);
      };
      const fail = (e: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        void this.stop().then(() => reject(e), reject);
      };
      const cancel = () => fail(Error('Tunnel setup cancelled'));
      signal?.addEventListener('abort', cancel, { once: true });
      const receive = (chunk: Buffer) => {
        if (settled) return;
        buffer = (buffer + chunk.toString()).slice(-16000);
        if (provider === 'ngrok' && /ERR_NGROK_334\b/.test(buffer) && /\r?\n$/.test(buffer)) {
          fail(providerFailure(provider, buffer));
          return;
        }
        const found = extractTunnelUrl(provider, buffer, options.domain);
        if (found) publicUrl = found;
        if (/Registered tunnel connection/i.test(buffer)) registered = true;
        if (publicUrl && (!cloud || registered)) {
          ready = true;
          settled = true;
          cleanup();
          resolve(publicUrl.replace(/\/$/, '') + '/mcp');
        }
      };
      child.stdout?.on('data', receive);
      child.stderr?.on('data', receive);
      child.once('error', () => fail(providerFailure(provider, buffer, 'spawn')));
      child.once('close', () => {
        if (!ready) fail(providerFailure(provider, buffer));
        else if (!running.intentional && this.running === running) {
          void (async () => {
            let superseded = false;
            try {
              superseded = !!running.lease && !(await running.leases!.owns(running.lease));
            } catch {}
            if (!running.intentional && this.running === running) onExit(superseded);
          })();
        }
      });
      if (signal?.aborted) cancel();
    });
  }
  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    const running = this.running;
    if (!running) return this.native.stop();
    running.intentional = true;
    const work = this.stopOwned(running);
    this.stopping = work.finally(() => {
      this.stopping = undefined;
    });
    return this.stopping;
  }
  /** Mark exit intentional and await owned process cleanup before allowing a replacement. */
  private async stopOwned(running: Running) {
    const child = running.child;
    if (!running.done) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      if (!(await this.waitClosed(running, 3000))) {
        // A Windows Store launcher can leave a marked descendant holding the pipes open.
        if (running.lease) await running.leases!.stopMatching(running.lease);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        if (!(await this.waitClosed(running, 3000)))
          throw Error('Previous tunnel did not exit; reconnect blocked');
      }
    }
    if (running.lease) await running.leases!.release(running.lease);
    if (this.running === running) this.running = undefined;
  }
  /** Wait for the tracked close event within the shutdown budget. */
  private async waitClosed(running: Running, ms: number) {
    if (running.done) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        running.closed.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
