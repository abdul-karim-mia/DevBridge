import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { request } from 'node:http';
import { request as requestHttps } from 'node:https';
import { diagnosticText } from './activity';
import { z } from 'zod';
const headerValue = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[\x20-\x7e]+$/);
export const safeHttpHeaders = z
  .object({
    accept: headerValue.optional(),
    'accept-language': headerValue.optional(),
    'cache-control': headerValue.optional(),
    'if-none-match': headerValue.optional(),
    'if-modified-since': headerValue.optional(),
  })
  .strict();
const exec = promisify(execFile);
const opts = { timeout: 4000, maxBuffer: 512000, windowsHide: true };
export function advertisedPorts(text: string) {
  const ports = new Set<number>();
  for (const m of text.matchAll(
    /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d{1,5})(?!\d)/gi,
  )) {
    const n = Number(m[1]);
    if (n > 0 && n <= 65535) ports.add(n);
  }
  return [...ports].slice(-16);
}
/** Require OS evidence for the listening process, not simply a port printed in stdout. */
export async function verifiedListenerAddress(
  pid: number,
  port: number,
  started?: number,
): Promise<'127.0.0.1' | '::1' | undefined> {
  if (!Number.isSafeInteger(pid) || pid < 1 || !Number.isInteger(port) || port < 1 || port > 65535)
    return undefined;
  try {
    if (process.platform === 'win32') {
      const { stdout } = await exec('netstat.exe', ['-ano'], {
        ...opts,
        timeout: 8000,
      });
      const v4Ids: number[] = [];
      const v6Ids: number[] = [];
      for (const line of stdout.split(/\r?\n/)) {
        const [proto, local, , state, owner] = line.trim().split(/\s+/);
        if ((proto !== 'TCP' && proto !== 'TCPv6') || state !== 'LISTENING') continue;
        if (['127.0.0.1:' + port, '0.0.0.0:' + port].includes(local)) v4Ids.push(Number(owner));
        else if (['[::1]:' + port, '[::]:' + port].includes(local)) v6Ids.push(Number(owner));
      }
      if (!v4Ids.length && !v6Ids.length) return undefined;
      // Check creation time even for a direct listener. Check parent chain and creation time; refuse stale/reused PIDs and ambiguous results.
      if (started === undefined || !Number.isFinite(started)) return undefined;
      const candidates: Array<{ family: '127.0.0.1' | '::1'; ids: number[] }> = [];
      if (v4Ids.length) candidates.push({ family: '127.0.0.1', ids: v4Ids });
      if (v6Ids.length) candidates.push({ family: '::1', ids: v6Ids });
      let processTable: { pid: number; parent: number; created: number }[] | undefined;
      for (const { family, ids } of candidates) {
        // Direct listeners only need the root creation time; avoid enumerating every process through CIM.
        if (ids.every((id) => id === pid)) {
          const { stdout: created } = await exec(
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              `$ErrorActionPreference='Stop'; ([DateTimeOffset](Get-Process -Id ${pid} -ErrorAction Stop).StartTime).ToUnixTimeMilliseconds()`,
            ],
            { ...opts, timeout: 15000 },
          );
          const timestamp = Number(created.trim());
          if (
            /^\d+$/.test(created.trim()) &&
            Number.isFinite(timestamp) &&
            Math.abs(timestamp - started) <= 10000
          )
            return family;
          continue;
        }
        if (!processTable) {
          const { stdout: table } = await exec(
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              'Get-CimInstance Win32_Process | ForEach-Object { [PSCustomObject]@{pid=[int]$_.ProcessId;parent=[int]$_.ParentProcessId;created=([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()} } | ConvertTo-Json -Compress',
            ],
            { ...opts, timeout: 15000 },
          );
          const decoded = JSON.parse(table);
          if (!Array.isArray(decoded)) return undefined;
          processTable = decoded;
        }
        if (windowsDescendants(processTable, pid, started, ids)) return family;
      }
      return undefined;
    }
    const families = new Set<'127.0.0.1' | '::1'>();
    let ids: number[] = [];
    if (process.platform === 'linux') {
      const { stdout } = await exec('ss', ['-H', '-ltnp', 'sport = :' + port], opts);
      const rows = stdout.trim().split(/\r?\n/).filter(Boolean);
      if (!rows.length) return undefined;
      for (const row of rows) {
        const cols = row.trim().split(/\s+/);
        const local = cols[3] || '';
        families.add(local.startsWith('[::') ? '::1' : '127.0.0.1');
        const matches = [...row.matchAll(/pid=(\d+)/g)];
        if (!matches.length) return undefined;
        ids.push(...matches.map((m) => Number(m[1])));
      }
    } else if (process.platform === 'darwin') {
      const { stdout } = await exec(
        '/usr/sbin/lsof',
        ['-nP', '-a', '-iTCP:' + port, '-sTCP:LISTEN', '-F', 'pn'],
        opts,
      );
      for (const line of stdout.trim().split(/\r?\n/).filter(Boolean)) {
        if (line.startsWith('p')) ids.push(Number(line.slice(1)));
        else if (line.startsWith('n'))
          families.add(line.slice(1).startsWith('[::') ? '::1' : '127.0.0.1');
      }
    } else return undefined;
    if (!ids.length || ids.some((x) => !Number.isSafeInteger(x) || x < 1)) return undefined;
    // DevBridge starts detached POSIX jobs in a dedicated process group.
    for (const id of new Set(ids)) {
      const { stdout } = await exec('ps', ['-o', 'pgid=', '-p', String(id)], opts);
      if (Number(stdout.trim()) !== pid) return undefined;
    }
    return families.has('127.0.0.1') ? '127.0.0.1' : families.has('::1') ? '::1' : '127.0.0.1';
  } catch {
    return undefined;
  }
}
export async function ownsListener(pid: number, port: number, started?: number): Promise<boolean> {
  return (await verifiedListenerAddress(pid, port, started)) !== undefined;
}
export function windowsDescendants(
  rows: { pid: number; parent: number; created: number }[],
  pid: number,
  started: number,
  listeners: number[],
) {
  const map = new Map(rows.map((r) => [r.pid, r]));
  const root = map.get(pid);
  if (!root || !Number.isFinite(root.created) || Math.abs(root.created - started) > 10000)
    return false;
  return (
    listeners.length > 0 &&
    listeners.every((id) => {
      const seen = new Set<number>();
      let current = map.get(id);
      while (current && current.pid !== pid) {
        if (seen.has(current.pid) || !Number.isFinite(current.created)) return false;
        seen.add(current.pid);
        const parent = map.get(current.parent);
        if (!parent || parent.created > current.created) return false;
        current = parent;
      }
      return current?.pid === pid;
    })
  );
}
export interface LocalHttpInput {
  port: number;
  protocol?: 'http' | 'https';
  host?: '127.0.0.1' | '::1';
  method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  body?: string;
  contentType?: string;
  headers?: z.infer<typeof safeHttpHeaders>;
  timeoutMs: number;
}
export async function localHttp(
  input: LocalHttpInput,
  signal?: AbortSignal,
  verifyConnected?: () => Promise<void>,
) {
  const host = input.host ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== '::1') throw Error('Invalid local request host');
  if (!input.path.startsWith('/') || input.path.startsWith('//') || /[\r\n\x00]/.test(input.path))
    throw Error('Invalid local request path');
  const customHeaders = Object.fromEntries(
    Object.entries(safeHttpHeaders.parse(input.headers ?? {})).filter(
      ([, value]) => value !== undefined,
    ),
  ) as Record<string, string>;
  const started = Date.now();
  return new Promise<{
    status: number;
    headers: Record<string, string>;
    body: string;
    durationMs: number;
    truncated: boolean;
  }>((resolve, reject) => {
    let done = false,
      size = 0;
    const chunks: Buffer[] = [];
    const finish = (err?: Error, value?: Parameters<typeof resolve>[0]) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (err) reject(err);
      else resolve(value!);
    };
    const req = (input.protocol === 'https' ? requestHttps : request)(
      {
        hostname: host,
        port: input.port,
        path: input.path,
        method: input.method,
        agent: false,
        ...(input.protocol === 'https' ? { rejectUnauthorized: true } : {}),
        headers: {
          accept: 'application/json, text/plain, */*',
          ...customHeaders,
          ...(input.contentType ? { 'content-type': input.contentType } : {}),
          ...(input.body ? { 'content-length': Buffer.byteLength(input.body) } : {}),
        },
      },
      (res) => {
        const headers: Record<string, string> = {};
        for (const key of ['content-type', 'content-length', 'cache-control'])
          if (typeof res.headers[key] === 'string')
            headers[key] = diagnosticText(res.headers[key] as string);
        const result = (truncated: boolean) => ({
          status: res.statusCode || 0,
          headers,
          body: diagnosticText(Buffer.concat(chunks).toString('utf8')),
          durationMs: Date.now() - started,
          truncated,
        });
        res.on('data', (chunk: Buffer) => {
          const left = 128000 - size;
          if (left > 0) {
            const part = chunk.subarray(0, left);
            chunks.push(part);
            size += part.length;
          }
          if (chunk.length > left) {
            finish(undefined, result(true));
            res.destroy();
            req.destroy();
          }
        });
        res.on('end', () => finish(undefined, result(false)));
        res.on('error', () => finish(Error('Local response interrupted')));
      },
    );
    const abort = () => {
      finish(Error('Local HTTP request cancelled'));
      req.destroy();
    };
    const timer = setTimeout(() => {
      finish(Error('Local HTTP request timed out'));
      req.destroy();
    }, input.timeoutMs);
    req.on('error', () => finish(Error('Local HTTP request failed')));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }
    if (!verifyConnected) req.end(input.body);
    else
      req.once('socket', (socket) => {
        const send = async () => {
          try {
            await verifyConnected();
            if (done || signal?.aborted || socket.destroyed) return;
            req.end(input.body);
          } catch {
            finish(Error('Local listener ownership changed'));
            req.destroy();
          }
        };
        if (socket.connecting)
          socket.once(input.protocol === 'https' ? 'secureConnect' : 'connect', () => void send());
        else void send();
      });
  });
}

type ListenerAddress = '127.0.0.1' | '::1';
type ExternalListener = { pid: number; port: number; host: ListenerAddress; birth: string };
/** Exact local process identity, without reading command lines or environment values. */
async function localProcessBirth(pid: number): Promise<string | undefined> {
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > 4294967295 || pid === process.pid) return;
  try {
    if (process.platform === 'win32') {
      const { stdout } = await exec(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$ErrorActionPreference='Stop'; (Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks.ToString()`,
        ],
        { ...opts, timeout: 15000 },
      );
      return /^\d{1,20}$/.test(stdout.trim()) ? stdout.trim() : undefined;
    }
    if (process.platform === 'linux' && process.getuid) {
      const { stat, readFile } = await import('node:fs/promises');
      const root = '/proc/' + pid;
      if ((await stat(root)).uid !== process.getuid()) return;
      const line = await readFile(root + '/stat', 'utf8');
      const birth = line.slice(line.lastIndexOf(')') + 2).split(/\s+/)[19];
      return /^\d+$/.test(birth) ? birth : undefined;
    }
    if (process.platform === 'darwin' && process.getuid) {
      const { stdout } = await exec('ps', ['-p', String(pid), '-o', 'uid=', '-o', 'lstart='], opts);
      const match = stdout.trim().match(/^(\d+)\s+(.+)$/);
      if (match && Number(match[1]) === process.getuid()) return match[2];
    }
  } catch {}
  return undefined;
}
/** Verify every matching loopback listener belongs to the exact PID; never infer ownership from a port alone. */
export async function externalListener(
  pid: number,
  port: number,
): Promise<ExternalListener | undefined> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return;
  const birth = await localProcessBirth(pid);
  if (!birth) return;
  try {
    const rows: { host: ListenerAddress; pid: number }[] = [];
    const add = (address: string, owner: number) => {
      const v4 = ['127.0.0.1', '0.0.0.0', '*'].some((h) => address === h + ':' + port);
      const v6 = ['[::1]', '[::]'].some((h) => address === h + ':' + port);
      if (v4 || v6) rows.push({ host: v6 ? '::1' : '127.0.0.1', pid: owner });
    };
    if (process.platform === 'win32') {
      const { stdout } = await exec('netstat.exe', ['-ano'], { ...opts, timeout: 8000 });
      for (const line of stdout.split(/\r?\n/)) {
        const [proto, local, , state, owner] = line.trim().split(/\s+/);
        if ((proto === 'TCP' || proto === 'TCPv6') && state === 'LISTENING')
          add(local, Number(owner));
      }
    } else if (process.platform === 'linux') {
      const { stdout } = await exec('ss', ['-H', '-ltnp', 'sport = :' + port], opts);
      for (const line of stdout.trim().split(/\r?\n/).filter(Boolean)) {
        const local = line.trim().split(/\s+/)[3];
        const ids = [...line.matchAll(/pid=(\d+)/g)];
        if (!ids.length) return;
        for (const m of ids) add(local, Number(m[1]));
      }
    } else if (process.platform === 'darwin') {
      const { stdout } = await exec(
        '/usr/sbin/lsof',
        ['-nP', '-a', '-iTCP:' + port, '-sTCP:LISTEN', '-F', 'pn'],
        opts,
      );
      let owner = 0;
      for (const line of stdout.split(/\r?\n/)) {
        if (line.startsWith('p')) owner = Number(line.slice(1));
        else if (line.startsWith('n')) add(line.slice(1), owner);
      }
    } else return;
    if (!rows.length || rows.some((r) => r.pid !== pid)) return;
    if (birth !== (await localProcessBirth(pid))) return;
    return {
      pid,
      port,
      host: rows.some((r) => r.host === '127.0.0.1') ? '127.0.0.1' : '::1',
      birth,
    };
  } catch {
    return undefined;
  }
}

type ServiceGrant = ExternalListener & {
  id: string;
  owner: string;
  protocol: 'http' | 'https';
  controller: AbortController;
};
/** Session-local grants created by the editor UI only. No MCP operation may add a grant. */
export class AuthorizedServers {
  private grants = new Map<string, ServiceGrant>();
  constructor(
    private inspect = externalListener,
    private request = localHttp,
  ) {}
  async authorize(
    owner: string,
    pid: number,
    port: number,
    protocol: 'http' | 'https',
    active: () => boolean,
  ) {
    if (!active()) throw Error('Agent or workspace unavailable');
    if (this.grants.size >= 32) throw Error('Maximum 32 local service grants per workspace');
    const listener = await this.inspect(pid, port);
    if (!listener || !active()) throw Error('Exact listener ownership could not be verified');
    if (this.grants.size >= 32) throw Error('Maximum 32 local service grants per workspace');
    const grant = {
      ...listener,
      id: randomUUID(),
      owner,
      protocol,
      controller: new AbortController(),
    };
    this.grants.set(grant.id, grant);
    return grant.id;
  }
  list(owner: string) {
    return [...this.grants.values()]
      .filter((g) => g.owner === owner)
      .map(({ id, pid, port, host, protocol }) => ({ id, pid, port, host, protocol }));
  }
  revoke(owner: string, id: string) {
    const grant = this.grants.get(id);
    if (!grant || grant.owner !== owner) throw Error('Local service grant unavailable');
    grant.controller.abort();
    this.grants.delete(id);
  }
  clear(owner?: string) {
    for (const grant of [...this.grants.values()])
      if (!owner || grant.owner === owner) this.revoke(grant.owner, grant.id);
  }
  async call(
    owner: string,
    id: string,
    input: Omit<LocalHttpInput, 'host' | 'port' | 'protocol'>,
    active: () => boolean,
    signal?: AbortSignal,
  ) {
    const grant = this.grants.get(id);
    if (!grant || grant.owner !== owner || !active())
      throw Error('Local service grant unavailable');
    const combined = signal
      ? AbortSignal.any([signal, grant.controller.signal])
      : grant.controller.signal;
    combined.throwIfAborted();
    const listener = await this.inspect(grant.pid, grant.port);
    if (!listener || listener.birth !== grant.birth || listener.host !== grant.host) {
      if (this.grants.get(id) === grant) this.revoke(owner, id);
      throw Error('Listener changed; authorize the service again');
    }
    if (!active() || this.grants.get(id) !== grant) throw Error('Local service grant unavailable');
    combined.throwIfAborted();
    return this.request(
      { ...input, host: grant.host, port: grant.port, protocol: grant.protocol },
      combined,
      async () => {
        const current = await this.inspect(grant.pid, grant.port);
        if (
          !current ||
          current.birth !== grant.birth ||
          current.host !== grant.host ||
          !active() ||
          this.grants.get(id) !== grant
        ) {
          if (this.grants.get(id) === grant) this.revoke(owner, id);
          throw Error('Listener changed; authorize the service again');
        }
        combined.throwIfAborted();
      },
    );
  }
}
