/** Owner-scoped child process lifecycle and bounded output retention. Cancellation waits for observed exit where possible. */
import { spawn, ChildProcess, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { redactSlice } from './policy';
import { diagnosticText } from './core/activity';
import { advertisedPorts, ownsListener, localHttp, type LocalHttpInput } from './core/local-server';
interface Job {
  id: string;
  owner: string;
  child: ChildProcess;
  output: string;
  dropped: number;
  exitCode: number | null;
  state: 'running' | 'stopping' | 'done' | 'failed' | 'cancelled';
  started: number;
  settled: boolean;
  label: string;
  revision: number;
  resource?: string;
  done: Promise<void>;
}
export function shellInvocation(script: string, preference = 'auto', platform = process.platform) {
  const shell = preference === 'auto' ? (platform === 'win32' ? 'powershell' : 'sh') : preference;
  switch (shell) {
    case 'powershell':
      return {
        executable: 'powershell.exe',
        args: ['-NoProfile', '-NonInteractive', '-Command', script],
      };
    case 'pwsh':
      return { executable: 'pwsh', args: ['-NoProfile', '-NonInteractive', '-Command', script] };
    case 'cmd':
      return { executable: 'cmd.exe', args: ['/d', '/s', '/c', script] };
    case 'sh':
      return { executable: '/bin/sh', args: ['-c', script] };
    case 'bash':
    case 'zsh':
    case 'fish':
      return { executable: shell, args: ['-c', script] };
    default:
      throw Error('Unsupported shell preference');
  }
}
export class Jobs {
  private jobs = new Map<string, Job>();
  constructor(
    private limit = 4,
    private environment: () => NodeJS.ProcessEnv = () => process.env,
  ) {}
  get maxRunning() {
    return this.limit;
  }
  get running() {
    return [...this.jobs.values()].filter((j) => !j.settled).length;
  }
  hasResource(resource: string) {
    return [...this.jobs.values()].some((j) => !j.settled && j.resource === resource);
  }
  setLimit(limit: number) {
    this.limit = limit;
  }
  start(
    owner: string,
    executable: string,
    args: string[],
    cwd: string,
    timeout: number,
    resource?: string,
  ) {
    return this.spawnJob(owner, executable, args, cwd, timeout, resource);
  }
  /** Explicit reviewed shell mode; the script is one argument, never concatenated into a shell string. */
  startShell(owner: string, script: string, cwd: string, timeout: number, preference = 'auto') {
    const { executable, args } = shellInvocation(script, preference);
    return this.spawnJob(owner, executable, args, cwd, timeout);
  }
  /** Start an owner-scoped job and retain a bounded tail of combined process output. */
  private spawnJob(
    owner: string,
    executable: string,
    args: string[],
    cwd: string,
    timeout: number,
    resource?: string,
  ) {
    if (this.running >= this.limit) throw Error('Concurrent job limit reached');
    if (resource && this.hasResource(resource)) throw Error('Repository operation already running');
    if (this.jobs.size >= 100) {
      for (const [id, j] of this.jobs) {
        if (j.settled) {
          this.jobs.delete(id);
          break;
        }
      }
    }
    const child = spawn(executable, args, {
      cwd,
      env: this.environment(),
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let settle!: () => void;
    const done = new Promise<void>((resolve) => (settle = resolve));
    const job: Job = {
      id: randomUUID(),
      owner,
      child,
      output: '',
      dropped: 0,
      exitCode: null,
      state: 'running',
      started: Date.now(),
      settled: false,
      resource,
      done,
      label: diagnosticText(executable + ' ' + args.join(' ')).slice(0, 160),
      revision: 0,
    };
    this.jobs.set(job.id, job);
    const outDec = new StringDecoder('utf8'),
      errDec = new StringDecoder('utf8');
    const append = (text: string) => {
      if (!text) return;
      job.output += text;
      job.revision++;
      if (job.output.length > 100_000) {
        job.dropped += job.output.length - 100_000;
        job.output = job.output.slice(-100_000);
      }
    };
    child.stdout?.on('data', (c: Buffer) => append(outDec.write(c)));
    child.stderr?.on('data', (c: Buffer) => append(errDec.write(c)));
    child.stdin?.on('error', () => {});
    const timer = setTimeout(() => {
      void this.stop(owner, job.id);
    }, timeout);
    const finish = () => {
      if (job.settled) return;
      append(outDec.end() + errDec.end());
      job.settled = true;
      job.revision++;
      clearTimeout(timer);
      settle();
    };
    child.on('error', (e) => {
      append(e.message);
      job.state = 'failed';
      finish();
    });
    child.on('close', (code) => {
      job.exitCode = code;
      if (job.state === 'stopping') job.state = 'cancelled';
      else if (job.state === 'running') job.state = code === 0 ? 'done' : 'failed';
      finish();
    });
    return { id: job.id, state: job.state };
  }
  /** Check ownership before exposing job state or output. */
  get(owner: string, id: string) {
    const j = this.jobs.get(id);
    if (!j || j.owner !== owner) throw Error('Unknown job');
    return j;
  }
  snapshot() {
    return [...this.jobs.values()].map((j) => ({
      id: j.id,
      owner: j.owner,
      state: j.state,
      started: j.started,
      exitCode: j.exitCode,
      label: j.label,
      revision: j.revision,
      characters: j.output.length + j.dropped,
    }));
  }
  /** Expose the bounded process-log tail to the local control center. */
  localLog(id: string) {
    const j = this.jobs.get(id);
    if (!j) return;
    const start = Math.max(0, j.output.length - 32000);
    return {
      id: j.id,
      state: j.state,
      exitCode: j.exitCode,
      revision: j.revision,
      text: diagnosticText(redactSlice(j.output, start, j.output.length)).slice(-32000),
      dropped: j.dropped + start,
      characters: j.dropped + j.output.length,
    };
  }
  stopLocal(id: string) {
    const j = this.jobs.get(id);
    if (j) return this.stop(j.owner, id);
  }
  list(owner: string) {
    return [...this.jobs.values()]
      .filter((j) => j.owner === owner)
      .map((j) => ({ id: j.id, state: j.state, exitCode: j.exitCode }));
  }
  servers(owner: string) {
    return [...this.jobs.values()]
      .filter((j) => j.owner === owner && j.state === 'running' && !j.settled)
      .flatMap((j) =>
        advertisedPorts(j.output).map((port) => ({
          jobId: j.id,
          port,
          address: '127.0.0.1',
          status: 'candidate' as const,
        })),
      );
  }
  async verifyServer(owner: string, id: string, port: number) {
    const job = this.get(owner, id);
    if (
      job.state !== 'running' ||
      job.settled ||
      !job.child.pid ||
      !advertisedPorts(job.output).includes(port)
    )
      throw Error('No running managed server candidate');
    const pid = job.child.pid;
    if (
      !(await ownsListener(pid, port, job.started)) ||
      job.state !== 'running' ||
      job.settled ||
      job.child.pid !== pid
    )
      throw Error('Listener ownership could not be verified');
    return { jobId: id, port, status: 'verified' as const };
  }
  async requestServer(
    owner: string,
    id: string,
    input: LocalHttpInput,
    check: () => void,
    signal?: AbortSignal,
  ) {
    await this.verifyServer(owner, id, input.port);
    check();
    signal?.throwIfAborted();
    return localHttp(input, signal);
  }
  output(owner: string, id: string, offset = 0) {
    const j = this.get(owner, id);
    const start = Math.max(offset, j.dropped);
    const rel = start - j.dropped;
    let end = Math.min(j.output.length, rel + 8000);
    if (end < j.output.length) {
      const nl = j.output.lastIndexOf('\n', end - 1);
      if (nl >= Math.max(rel, end - 512)) end = nl + 1;
    }
    const safe = redactSlice(j.output, rel, end);
    return {
      id,
      state: j.state,
      exitCode: j.exitCode,
      output: safe,
      nextOffset: start + (end - rel),
      dropped: j.dropped,
    };
  }
  input(owner: string, id: string, text: string) {
    const j = this.get(owner, id);
    if (j.state !== 'running' || j.settled) throw Error('Job is not running');
    if (!j.child.stdin) throw Error('Job input unavailable');
    j.child.stdin.write(text);
    return { id, written: true };
  }
  /** Wait for observed completion within the budget; timeout does not imply process exit. */
  async wait(owner: string, id: string, ms: number, signal?: AbortSignal) {
    const j = this.get(owner, id);
    if (ms <= 0 || j.settled || signal?.aborted) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      await Promise.race([
        j.done,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, ms);
          onAbort = () => {
            resolve();
          };
          signal?.addEventListener('abort', onAbort, { once: true });
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  }
  /** Request termination and report actual settlement; stopping is distinct from confirmed closure. */
  async stop(owner: string, id: string) {
    const j = this.get(owner, id);
    if (j.state === 'running') {
      j.state = 'stopping';
      j.revision++;
      const pid = j.child.pid;
      if (pid && j.child.exitCode === null && j.child.signalCode === null) {
        if (process.platform === 'win32') {
          await new Promise<void>((resolve) =>
            execFile(
              'taskkill.exe',
              ['/PID', String(pid), '/T', '/F'],
              { windowsHide: true, timeout: 5000 },
              () => {
                if (j.child.exitCode === null && j.child.signalCode === null) j.child.kill();
                resolve();
              },
            ),
          );
        } else {
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {
            j.child.kill();
          }
        }
      }
    }
    if (!j.settled) await this.wait(owner, id, 5000);
    return { id, state: j.state, settled: j.settled, exitCode: j.exitCode };
  }
  async stopOwner(owner: string) {
    const pending = [];
    for (const [id, j] of this.jobs)
      if (j.owner === owner) {
        j.output = '';
        pending.push(this.stop(owner, id));
        if (j.settled) this.jobs.delete(id);
        else void j.done.then(() => this.jobs.delete(id));
      }
    return Promise.allSettled(pending);
  }
  async stopAll() {
    return Promise.all(
      [...new Set([...this.jobs.values()].map((j) => j.owner))].map((owner) =>
        this.stopOwner(owner),
      ),
    );
  }
}
