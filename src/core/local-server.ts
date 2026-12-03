import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { request } from 'node:http';
import { diagnosticText } from './activity';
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
  host?: '127.0.0.1' | '::1';
  method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  body?: string;
  contentType?: string;
  timeoutMs: number;
}
export async function localHttp(input: LocalHttpInput, signal?: AbortSignal) {
  const host = input.host ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== '::1') throw Error('Invalid local request host');
  if (!input.path.startsWith('/') || input.path.startsWith('//') || /[\r\n\x00]/.test(input.path))
    throw Error('Invalid local request path');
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
    const req = request(
      {
        hostname: host,
        port: input.port,
        path: input.path,
        method: input.method,
        agent: false,
        headers: {
          Accept: 'application/json, text/plain, */*',
          ...(input.contentType ? { 'Content-Type': input.contentType } : {}),
          ...(input.body ? { 'Content-Length': Buffer.byteLength(input.body) } : {}),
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
    req.end(input.body);
  });
}
