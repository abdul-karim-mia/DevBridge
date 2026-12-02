import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
const exec = promisify(execFile);
export interface Identity {
  pid: number;
  birth: string;
}
export interface NgrokProcess extends Identity {
  marker: string;
  domain?: string;
  port?: number;
}
export interface DomainProcess extends Identity {
  domain: string;
  port: number;
  marked: boolean;
}
export function normalizeDomain(input: string) {
  try {
    const u = new URL(input.includes('://') ? input : 'https://' + input);
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      u.pathname !== '/' ||
      u.search ||
      u.hash
    )
      return undefined;
    return u.hostname.toLowerCase();
  } catch {
    return undefined;
  }
}
export interface Inventory {
  owner?: Identity;
  processes: NgrokProcess[];
}
export interface Lease {
  owner: Identity;
  marker: string;
  created: number;
}
export interface ProcessInspector {
  inventory(ownerPid: number): Promise<Inventory>;
  terminate(process: NgrokProcess, owner: Identity, allowCurrentOwner: boolean): Promise<void>;
  domainProcesses?(domain: string): Promise<DomainProcess[]>;
  terminateDomain?(process: DomainProcess): Promise<void>;
}
const markerPattern = /^devbridge-[a-f0-9]{32}$/;
const birthPattern = /^\d{1,20}$/;
const pidValid = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 4294967295;
const same = (a: Identity | undefined, b: Identity) => a?.pid === b.pid && a.birth === b.birth;
function validLease(value: unknown): value is Lease {
  if (!value || typeof value !== 'object') return false;
  const v = value as Lease;
  return (
    !!v.owner &&
    pidValid(v.owner.pid) &&
    birthPattern.test(v.owner.birth) &&
    markerPattern.test(v.marker) &&
    Number.isSafeInteger(v.created) &&
    v.created > 0
  );
}
async function powershell(script: string) {
  // Fixed local scripts only; never expose process command lines to clients or logs.
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const result = await exec(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { windowsHide: true, timeout: 8000, maxBuffer: 128000 },
  );
  return result.stdout.trim();
}
export const windowsInspector: ProcessInspector = {
  async inventory(ownerPid) {
    if (!pidValid(ownerPid)) throw Error('Invalid process identity');
    const output = await powershell(`
$ErrorActionPreference='Stop'
$owner=Get-CimInstance Win32_Process -Filter "ProcessId = ${ownerPid}"
$items=@(Get-CimInstance Win32_Process -Filter "Name = 'ngrok.exe'" | ForEach-Object {
  if($_.CommandLine -match '(?:^|\\s)--metadata(?:=|\\s+)"?(devbridge-[a-f0-9]{32})"?(?:\\s|$)'){
    @{pid=[int64]$_.ProcessId;birth=$_.CreationDate.ToUniversalTime().Ticks.ToString();marker=$Matches[1]}
  }
})
$o=$null
if($owner){$o=@{pid=[int64]$owner.ProcessId;birth=$owner.CreationDate.ToUniversalTime().Ticks.ToString()}}
@{owner=$o;processes=$items}|ConvertTo-Json -Compress -Depth 4
`);
    const value = JSON.parse(output) as Inventory;
    if (!Array.isArray(value.processes)) throw Error('Process ownership inspection unavailable');
    return value;
  },
  async terminate(target, owner, allowCurrentOwner) {
    if (
      !pidValid(target.pid) ||
      !pidValid(owner.pid) ||
      !birthPattern.test(target.birth) ||
      !birthPattern.test(owner.birth) ||
      !markerPattern.test(target.marker)
    )
      throw Error('Invalid tunnel ownership record');
    // Re-check BOTH identities at termination time. A PID alone never authorizes killing.
    await powershell(`
$ErrorActionPreference='Stop'
$owner=Get-CimInstance Win32_Process -Filter "ProcessId = ${owner.pid}"
if($owner -and $owner.CreationDate.ToUniversalTime().Ticks.ToString() -eq '${owner.birth}' -and ${allowCurrentOwner ? '$false' : '$true'}){throw 'Tunnel owner is still running'}
$p=Get-CimInstance Win32_Process -Filter "ProcessId = ${target.pid}"
if(!$p){exit 0}
if($p.Name -ne 'ngrok.exe' -or $p.CreationDate.ToUniversalTime().Ticks.ToString() -ne '${target.birth}' -or $p.CommandLine -notmatch '(?:^|\\s)--metadata(?:=|\\s+)"?${target.marker}"?(?:\\s|$)'){throw 'Tunnel identity changed'}
$proc=Get-Process -Id ${target.pid} -ErrorAction Stop
try{
  # Acquire and retain the handle, then confirm its creation time matches the inspected process.
  $null=$proc.Handle
  if($proc.StartTime.ToUniversalTime().Ticks.ToString() -ne '${target.birth}'){
    # WMI timestamps have microsecond precision; compare after truncation.
    if([math]::Abs($proc.StartTime.ToUniversalTime().Ticks - [int64]'${target.birth}') -ge 10){throw 'Tunnel process changed'}
  }
  $proc.Kill()
  if(!$proc.WaitForExit(5000)){throw 'Tunnel did not exit'}
}finally{$proc.Dispose()}
`);
  },
};
interface UnixProcess extends Identity {
  executable: string;
  args: string[];
}
const missingProcess = (e: unknown) =>
  ['ENOENT', 'ESRCH'].includes((e as NodeJS.ErrnoException).code || '');
async function unixProcess(pid: number): Promise<UnixProcess | undefined> {
  if (!pidValid(pid) || !process.getuid) return;
  const uid = process.getuid();
  if (process.platform === 'linux') {
    try {
      const root = '/proc/' + pid;
      const st = await fs.stat(root);
      if (st.uid !== uid) return;
      const statText = await fs.readFile(root + '/stat', 'utf8');
      const fields = statText
        .slice(statText.lastIndexOf(')') + 2)
        .trim()
        .split(/\s+/);
      if (fields[0] === 'Z' || !/^\d+$/.test(fields[19] || '')) return;
      const boot = /^btime (\d+)$/m.exec(await fs.readFile('/proc/stat', 'utf8'))?.[1];
      if (!boot) throw Error('Cannot establish Linux boot identity');
      const birth = String(BigInt(boot) * 1000000000n + BigInt(fields[19]));
      const executable = await fs.readlink(root + '/exe');
      const args = (await fs.readFile(root + '/cmdline', 'utf8')).split('\0').filter(Boolean);
      return { pid, birth, executable, args };
    } catch (e) {
      if (missingProcess(e) || (e as NodeJS.ErrnoException).code === 'EACCES') return;
      throw e;
    }
  }
  // BSD ps exposes start time at second precision. Reject ambiguous command lines.
  const options = {
    timeout: 5000,
    maxBuffer: 128000,
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
  };
  try {
    const { stdout } = await exec(
      '/bin/ps',
      ['-ww', '-p', String(pid), '-o', 'uid=', '-o', 'lstart=', '-o', 'comm='],
      options,
    );
    const m = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d\d:\d\d:\d\d\s+\d{4})\s+(.+?)\s*$/.exec(
      stdout,
    );
    if (!m || Number(m[1]) !== uid) return;
    const birth = Date.parse(m[2] + ' UTC');
    if (!Number.isSafeInteger(birth) || birth <= 0) return;
    const executable = m[3];
    let args: string[] = [];
    if (path.basename(executable) === 'ngrok') {
      const command = (
        await exec('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command='], options)
      ).stdout.trim();
      // Only parse the exact CLI form we launch; refuse quoted or ambiguous argv.
      if (command.startsWith(executable + ' '))
        args = [executable, ...command.slice(executable.length + 1).split(/\s+/)];
      else if (command.startsWith('ngrok ')) args = command.split(/\s+/);
      else if (executable === 'ngrok') {
        // Some BSD ps implementations expose only the executable basename.
        const absolute =
          /^(\/[^"\r\n]+?\/ngrok) (http http:\/\/127\.0\.0\.1:\d{1,5}(?:\s.*)?)$/.exec(command);
        if (absolute) args = [absolute[1], ...absolute[2].split(/\s+/)];
      }
    }
    return { pid, birth: String(birth), executable, args };
  } catch (e) {
    if ((e as { code?: unknown }).code === 1) return;
    throw e;
  }
}
function option(args: string[], name: string) {
  const found: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name) found.push(args[i + 1] || '');
    else if (args[i].startsWith(name + '=')) found.push(args[i].slice(name.length + 1));
  }
  return found.length === 1 ? found[0] : undefined;
}
function tunnelIdentity(p: UnixProcess): NgrokProcess | undefined {
  if (path.basename(p.executable) !== 'ngrok' || p.args[1] !== 'http') return;
  const marker = option(p.args, '--metadata');
  if (!marker || !markerPattern.test(marker)) return;
  return { pid: p.pid, birth: p.birth, marker };
}
function domainIdentity(p: UnixProcess, domain: string): DomainProcess | undefined {
  if (path.basename(p.executable) !== 'ngrok' || p.args[1] !== 'http') return;
  const port = /^http:\/\/127\.0\.0\.1:(\d{1,5})$/.exec(p.args[2] || '')?.[1];
  const url = option(p.args, '--url');
  if (!port || Number(port) < 1 || Number(port) > 65535 || !url || normalizeDomain(url) !== domain)
    return;
  return { pid: p.pid, birth: p.birth, domain, port: Number(port), marked: !!tunnelIdentity(p) };
}
async function unixCandidates() {
  // Node 24 and other executables may change their Linux comm/thread name.
  // Use the kernel executable link, not the mutable process display name.
  if (process.platform === 'linux') {
    const entries = (await fs.readdir('/proc')).filter((x) => /^\d+$/.test(x));
    if (entries.length > 8192) throw Error('Too many processes; inspect manually');
    const found: UnixProcess[] = [];
    for (let i = 0; i < entries.length; i += 32) {
      const batch = await Promise.all(
        entries.slice(i, i + 32).map(async (entry) => {
          const root = '/proc/' + entry;
          try {
            if ((await fs.stat(root)).uid !== process.getuid?.()) return;
            if (path.basename(await fs.readlink(root + '/exe')) !== 'ngrok') return;
            return unixProcess(Number(entry));
          } catch (e) {
            if (
              missingProcess(e) ||
              ['EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException).code || '')
            )
              return;
            throw e;
          }
        }),
      );
      for (const p of batch) if (p) found.push(p);
      if (found.length > 128) throw Error('Too many ngrok processes; inspect manually');
    }
    return found;
  }
  const { stdout } = await exec('/bin/ps', ['-axww', '-o', 'pid=', '-o', 'comm='], {
    timeout: 8000,
    maxBuffer: 2000000,
  });
  const pids = stdout.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    return m && path.basename(m[2]) === 'ngrok' ? [Number(m[1])] : [];
  });
  if (pids.length > 128) throw Error('Too many ngrok processes; inspect manually');
  const found = await Promise.all(pids.map(unixProcess));
  return found.filter((p): p is UnixProcess => !!p);
}
async function stopUnix(target: Identity, match: (p: UnixProcess) => boolean) {
  const p = await unixProcess(target.pid);
  if (!p) return;
  if (!same(p, target) || !match(p)) throw Error('Tunnel identity changed');
  // POSIX kill is PID-based; revalidate immediately before signalling.
  try {
    process.kill(target.pid, 'SIGTERM');
  } catch (e) {
    if (!missingProcess(e)) throw e;
  }
  for (let i = 0; i < 25; i++) {
    await delay(200);
    const current = await unixProcess(target.pid);
    if (!same(current, target)) return;
  }
  throw Error('Tunnel did not exit; stop it manually');
}
export const unixInspector: ProcessInspector = {
  async inventory(ownerPid) {
    const owner = await unixProcess(ownerPid);
    const processes = (await unixCandidates())
      .map(tunnelIdentity)
      .filter((p): p is NgrokProcess => !!p);
    return { owner: owner && { pid: owner.pid, birth: owner.birth }, processes };
  },
  async terminate(target, owner, allowCurrentOwner) {
    if (
      !pidValid(target.pid) ||
      !pidValid(owner.pid) ||
      !birthPattern.test(target.birth) ||
      !birthPattern.test(owner.birth) ||
      !markerPattern.test(target.marker)
    )
      throw Error('Invalid tunnel ownership record');
    if (!allowCurrentOwner && same(await unixProcess(owner.pid), owner))
      throw Error('Tunnel owner is still running');
    await stopUnix(target, (p) => tunnelIdentity(p)?.marker === target.marker);
  },
  async domainProcesses(domain) {
    return (await unixCandidates())
      .map((p) => domainIdentity(p, domain))
      .filter((p): p is DomainProcess => !!p);
  },
  async terminateDomain(target) {
    await stopUnix(target, (p) => domainIdentity(p, target.domain)?.port === target.port);
  },
};
const platformInspector = process.platform === 'win32' ? windowsInspector : unixInspector;
/** Track ngrok ownership by process creation time and unique marker rather than executable name alone. */
export class NgrokLeases {
  constructor(
    private directory: string,
    private inspector: ProcessInspector = platformInspector,
    private ownerPid = process.pid,
  ) {}
  private file(marker: string) {
    return path.join(this.directory, marker + '.json');
  }
  private async read(file: string): Promise<Lease | undefined> {
    try {
      const st = await fs.lstat(file);
      if (!st.isFile() || st.size > 2048) return;
      const value: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
      if (validLease(value) && path.basename(file) === value.marker + '.json') return value;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e;
    }
  }
  async owns(lease: Lease) {
    try {
      await fs.access(this.file(lease.marker));
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw e;
    }
  }
  /** Explicit Connect may replace a live recorded owner; unattended recovery cannot. */
  async reclaim(signal?: AbortSignal, takeover = false) {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const entries = (await fs.readdir(this.directory)).filter((n) =>
      /^devbridge-[a-f0-9]{32}\.json$/.test(n),
    );
    if (entries.length > 64)
      throw Error('Too many tunnel ownership records; inspect DevBridge storage');
    let reclaimed = 0;
    for (const name of entries) {
      signal?.throwIfAborted();
      const file = path.join(this.directory, name),
        lease = await this.read(file);
      if (!lease) continue;
      const snapshot = await this.inspector.inventory(lease.owner.pid);
      signal?.throwIfAborted();
      const matches = snapshot.processes.filter((p) => p.marker === lease.marker);
      const live = same(snapshot.owner, lease.owner);
      // Explicit Connect may replace the same workspace's recorded tunnel, including a surviving live host after extension replacement. Automatic recovery may not preempt a live owner.
      if (
        live &&
        ((!matches.length && Date.now() - lease.created < 60000) || (matches.length && !takeover))
      )
        throw Error(
          'A DevBridge tunnel is already owned by a running VS Code window. Disconnect that window first.',
        );
      if (matches.length) {
        // Remove the active lease BEFORE killing so newer old hosts cannot automatically restart a superseded tunnel.
        const retired = file + '.replacing';
        await fs.rename(file, retired);
        try {
          for (const target of matches) {
            signal?.throwIfAborted();
            await this.inspector.terminate(target, lease.owner, live && takeover);
            reclaimed++;
          }
          if (
            (await this.inspector.inventory(lease.owner.pid)).processes.some(
              (p) => p.marker === lease.marker,
            )
          )
            throw Error('Previous DevBridge tunnel did not stop');
        } catch (e) {
          await fs.rename(retired, file).catch(() => {});
          throw e;
        }
        await fs.unlink(retired).catch((e) => {
          if (e.code !== 'ENOENT') throw e;
        });
      } else
        await fs.unlink(file).catch((e) => {
          if (e.code !== 'ENOENT') throw e;
        });
    }
    return reclaimed;
  }
  async create(): Promise<Lease> {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const { owner } = await this.inspector.inventory(this.ownerPid);
    if (!owner || owner.pid !== this.ownerPid || !birthPattern.test(owner.birth))
      throw Error('Cannot establish DevBridge process ownership');
    const lease = {
      owner,
      marker: 'devbridge-' + randomUUID().replace(/-/g, ''),
      created: Date.now(),
    };
    await fs.writeFile(this.file(lease.marker), JSON.stringify(lease), { flag: 'wx', mode: 0o600 });
    return lease;
  }
  async stopMatching(lease: Lease) {
    const snapshot = await this.inspector.inventory(lease.owner.pid);
    if (lease.owner.pid !== this.ownerPid || !same(snapshot.owner, lease.owner))
      throw Error('Tunnel ownership changed; cleanup refused');
    for (const target of snapshot.processes.filter((p) => p.marker === lease.marker))
      await this.inspector.terminate(target, lease.owner, true);
    if (
      (await this.inspector.inventory(lease.owner.pid)).processes.some(
        (p) => p.marker === lease.marker,
      )
    )
      throw Error('DevBridge-owned ngrok process did not stop');
  }
  async release(lease: Lease) {
    await this.stopMatching(lease);
    await fs.unlink(this.file(lease.marker)).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
  }
}
export async function retryDomainConflict<T>(
  work: () => Promise<T>,
  signal?: AbortSignal,
  report?: (message: string) => void,
  waits = [1500, 3500, 7000],
  recover?: (error: unknown) => Promise<void>,
) {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await work();
    } catch (e) {
      if ((e as { code?: string })?.code !== 'ERR_NGROK_334' || attempt >= waits.length) throw e;
      if (attempt === 0) await recover?.(e);
      signal?.throwIfAborted();
      report?.('Waiting for ngrok domain release; retry ' + (attempt + 1) + '/' + waits.length);
      await delay(waits[attempt], undefined, { signal });
    }
  }
}

const domainInventoryScript =
  'function Get-DomainProcess($p) {\n  if($p.Name -ne \'ngrok.exe\'){return}\n  $c=$p.CommandLine\n  if(!$c){return}\n  if($c -notmatch \'^(?:"[^"]+"|\\S+)\\s+http\\s+"?http://127\\.0\\.0\\.1:(\\d{1,5})"?(?:\\s|$)\'){return}\n  $port=[int]$Matches[1]\n  if($port -lt 1 -or $port -gt 65535){return}\n  if($c -notmatch \'(?:^|\\s)--url(?:=|\\s+)"?https://([a-zA-Z0-9.-]+)/?"?(?:\\s|$)\'){return}\n  $domain=$Matches[1].ToLowerInvariant()\n  if($domain -ne $wanted){return}\n  @{pid=[int64]$p.ProcessId;birth=$p.CreationDate.ToUniversalTime().Ticks.ToString();domain=$domain;port=$port;marked=($c -match \'(?:^|\\s)--metadata(?:=|\\s+)"?devbridge-[a-f0-9]{32}"?(?:\\s|$)\')}\n}';
/** Return sanitized process identities for supported local tunnel commands claiming the exact hostname. */
export async function findDomainProcesses(domain: string): Promise<DomainProcess[]> {
  const name = normalizeDomain(domain);
  if (!name || !/^[a-z0-9.-]+$/.test(name)) return [];
  if (process.platform !== 'win32') return unixInspector.domainProcesses!(name);
  const output = await powershell(
    "$ErrorActionPreference='Stop'\n$wanted='" +
      name +
      "'\n" +
      domainInventoryScript +
      '\n$items=@(Get-CimInstance Win32_Process -Filter "Name = \'ngrok.exe\'" | ForEach-Object {Get-DomainProcess $_}); ConvertTo-Json -InputObject $items -Compress',
  );
  const items: unknown = JSON.parse(output);
  if (!Array.isArray(items)) throw Error('Domain process inspection unavailable');
  return items as DomainProcess[];
}
export async function stopDomainProcess(target: DomainProcess) {
  if (
    !pidValid(target.pid) ||
    !birthPattern.test(target.birth) ||
    !Number.isInteger(target.port) ||
    target.port < 1 ||
    target.port > 65535 ||
    normalizeDomain(target.domain) !== target.domain ||
    !/^[a-z0-9.-]+$/.test(target.domain)
  )
    throw Error('Invalid domain process identity');
  if (process.platform !== 'win32') return unixInspector.terminateDomain!(target);
  await powershell(
    "$ErrorActionPreference='Stop'\n$wanted='" +
      target.domain +
      "'\n" +
      domainInventoryScript +
      `
$p=Get-CimInstance Win32_Process -Filter "ProcessId = ${target.pid}"
if(!$p){exit 0}
$m=Get-DomainProcess $p
if(!$m -or $m.birth -ne '${target.birth}' -or $m.port -ne ${target.port}){throw 'Conflicting tunnel identity changed'}
$proc=Get-Process -Id ${target.pid} -ErrorAction Stop
try{
  $null=$proc.Handle
  if([math]::Abs($proc.StartTime.ToUniversalTime().Ticks - [int64]'${target.birth}') -ge 10){throw 'Tunnel process changed'}
  $proc.Kill()
  if(!$proc.WaitForExit(5000)){throw 'Conflicting tunnel did not exit'}
}finally{$proc.Dispose()}
`,
  );
}
/** Require local consent before stopping an untracked matching endpoint; verify exit before retrying. */
export async function recoverDomainConflict(
  domain: string,
  confirm: (targets: DomainProcess[]) => Promise<boolean>,
  signal?: AbortSignal,
  inspect = findDomainProcesses,
  terminate = stopDomainProcess,
) {
  signal?.throwIfAborted();
  const candidates = await inspect(domain);
  signal?.throwIfAborted();
  if (!candidates.length) return 0;
  if (!(await confirm(candidates))) throw Error('Domain takeover cancelled');
  for (const target of candidates) {
    signal?.throwIfAborted();
    await terminate(target);
  }
  signal?.throwIfAborted();
  if ((await inspect(domain)).length)
    throw Error('Conflicting tunnel is still running; restart blocked');
  return candidates.length;
}
