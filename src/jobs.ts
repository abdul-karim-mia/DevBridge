/** Owner-scoped child process lifecycle and bounded output retention. Cancellation waits for observed exit where possible. */
import { spawn, ChildProcess } from 'node:child_process';
import { terminateProcessTree, executeBounded, type ExecutionOptions } from './core/execution';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { redactSlice } from './policy';
import { diagnosticText } from './core/activity';
import { currentTask } from './core/request-task';
import { RetentionBudget } from './core/retention';
import {
  advertisedPorts,
  verifiedListenerAddress,
  localHttp,
  type LocalHttpInput,
} from './core/local-server';
interface Job {
  id: string;
  owner: string;
  child: ChildProcess;
  output: string;
  dropped: number;
  streams: Record<'stdout' | 'stderr', { text: string; dropped: number }>;
  ports: Set<number>;
  verifiedHosts: Map<number, '127.0.0.1' | '::1'>;
  health: Map<number, { status: number; checkedAt: number }>;
  exitCode: number | null;
  state: 'running' | 'stopping' | 'done' | 'failed' | 'cancelled';
  started: number;
  settled: boolean;
  label: string;
  taskLabel?: string;
  requestId?: string;
  revision: number;
  resource?: string;
  done: Promise<void>;
  stopTask?: Promise<void>;
  releaseRetention?: () => void;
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
  readonly retention = new RetentionBudget();
  constructor(
    private limit = 4,
    private environment: () => NodeJS.ProcessEnv = () => process.env,
    private onSettled?: (job: {
      id: string;
      state: Job['state'];
      taskLabel?: string;
      duration: number;
      exitCode: number | null;
    }) => void,
  ) {}
  commandEnvironment() {
    return this.environment();
  }
  execute(executable: string, args: string[], options: ExecutionOptions) {
    return executeBounded(executable, args, { ...options, env: this.environment() });
  }
  get maxRunning() {
    return this.limit;
  }
  get running() {
    return [...this.jobs.values()].filter((j) => !j.settled).length;
  }
  /** Collaboration guards must survive cancellation until the managed process actually settles. */
  hasActiveOwner(owner: string) {
    return [...this.jobs.values()].some((j) => j.owner === owner && !j.settled);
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
          j.releaseRetention?.();
          j.releaseRetention = undefined;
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
      streams: { stdout: { text: '', dropped: 0 }, stderr: { text: '', dropped: 0 } },
      ports: new Set(),
      verifiedHosts: new Map(),
      health: new Map(),
      exitCode: null,
      state: 'running',
      started: Date.now(),
      settled: false,
      resource,
      done,
      label: diagnosticText(executable + ' ' + args.join(' ')).slice(0, 160),
      taskLabel: currentTask()?.label,
      requestId: currentTask()?.requestId,
      revision: 0,
    };
    this.jobs.set(job.id, job);
    const outDec = new StringDecoder('utf8'),
      errDec = new StringDecoder('utf8');
    const append = (text: string, stream: 'stdout' | 'stderr' = 'stderr') => {
      if (!text) return;
      const tail = job.streams[stream];
      tail.text += text;
      if (tail.text.length > 100000) {
        tail.dropped += tail.text.length - 100000;
        tail.text = tail.text.slice(-100000);
      }
      job.output += text;
      for (const port of advertisedPorts(
        job.output.slice(-Math.min(job.output.length, text.length + 256)),
      )) {
        job.ports.add(port);
        if (job.ports.size > 16) {
          const oldest = job.ports.values().next().value!;
          job.ports.delete(oldest);
          job.verifiedHosts.delete(oldest);
          job.health.delete(oldest);
        }
      }
      job.revision++;
      if (job.output.length > 100_000) {
        job.dropped += job.output.length - 100_000;
        job.output = job.output.slice(-100_000);
      }
      this.syncRetention(job);
    };
    child.stdout?.on('data', (c: Buffer) => append(outDec.write(c), 'stdout'));
    child.stderr?.on('data', (c: Buffer) => append(errDec.write(c)));
    child.stdin?.on('error', () => {});
    const timer = setTimeout(() => {
      void this.stop(owner, job.id).catch(() => {});
    }, timeout);
    const finish = () => {
      if (job.settled) return;
      append(outDec.end(), 'stdout');
      append(errDec.end(), 'stderr');
      job.settled = true;
      job.revision++;
      clearTimeout(timer);
      settle();
      try {
        this.onSettled?.({
          id: job.id,
          state: job.state,
          taskLabel: job.taskLabel,
          duration: Date.now() - job.started,
          exitCode: job.exitCode,
        });
      } catch {}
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
      taskLabel: j.taskLabel,
      requestId: j.requestId,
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
  private syncRetention(job: Job) {
    job.releaseRetention?.();
    job.releaseRetention = undefined;
    const chars =
      job.output.length + job.streams.stdout.text.length + job.streams.stderr.text.length;
    if (!chars) return;
    const maxChars = Math.floor(this.retention.limit / 2);
    if (maxChars <= 0) {
      this.evictJobOutput(job);
      return;
    }
    if (chars > maxChars) {
      const cap = Math.max(0, Math.floor(maxChars / 3));
      if (job.output.length > cap) {
        job.dropped += job.output.length - cap;
        job.output = job.output.slice(-cap);
      }
      for (const stream of ['stdout', 'stderr'] as const) {
        const tail = job.streams[stream];
        if (tail.text.length > cap) {
          tail.dropped += tail.text.length - cap;
          tail.text = tail.text.slice(-cap);
        }
      }
    }
    const boundedChars =
      job.output.length + job.streams.stdout.text.length + job.streams.stderr.text.length;
    if (!boundedChars) return;
    job.releaseRetention = this.retention.reserve(boundedChars * 2, () => {
      this.evictJobOutput(job);
    });
  }
  private evictJobOutput(job: Job) {
    job.releaseRetention = undefined;
    let changed = false;
    if (job.output.length) {
      job.dropped += job.output.length;
      job.output = '';
      changed = true;
    }
    for (const stream of ['stdout', 'stderr'] as const) {
      const tail = job.streams[stream];
      if (tail.text.length) {
        tail.dropped += tail.text.length;
        tail.text = '';
        changed = true;
      }
    }
    if (changed) job.revision++;
  }
  servers(owner: string) {
    return [...this.jobs.values()]
      .filter((j) => j.owner === owner && j.state === 'running' && !j.settled)
      .flatMap((j) =>
        [...j.ports].map((port) => ({
          jobId: j.id,
          port,
          address: j.verifiedHosts.get(port) || '127.0.0.1',
          status: 'candidate' as const,
          ...(j.health.has(port) ? { lastHealth: j.health.get(port) } : {}),
        })),
      );
  }
  async verifyServer(owner: string, id: string, port: number) {
    const job = this.get(owner, id);
    if (job.state !== 'running' || job.settled || !job.child.pid || !job.ports.has(port))
      throw Error('No running managed server candidate');
    const pid = job.child.pid;
    const address = await verifiedListenerAddress(pid, port, job.started);
    if (!address || job.state !== 'running' || job.settled || job.child.pid !== pid)
      throw Error('Listener ownership could not be verified');
    job.verifiedHosts.set(port, address);
    return { jobId: id, port, address, status: 'verified' as const };
  }
  async requestServer(
    owner: string,
    id: string,
    input: LocalHttpInput,
    check: () => void,
    signal?: AbortSignal,
  ) {
    const verified = await this.verifyServer(owner, id, input.port);
    check();
    signal?.throwIfAborted();
    const result = await localHttp({ ...input, host: verified.address }, signal, async () => {
      const current = await this.verifyServer(owner, id, input.port);
      if (current.address !== verified.address) throw Error('Listener changed');
      check();
      signal?.throwIfAborted();
    });
    const job = this.get(owner, id);
    if (job.state === 'running' && job.ports.has(input.port))
      job.health.set(input.port, { status: result.status, checkedAt: Date.now() });
    return result;
  }
  output(
    owner: string,
    id: string,
    offset = 0,
    stream: 'combined' | 'stdout' | 'stderr' = 'combined',
    tailLines?: number,
  ) {
    const j = this.get(owner, id);
    const { text, dropped } =
      stream === 'combined' ? { text: j.output, dropped: j.dropped } : j.streams[stream];
    if (tailLines !== undefined) {
      let pos = text.length;
      if (text.endsWith('\n')) pos--;
      for (let n = 0; n < tailLines; n++) {
        pos = pos > 0 ? text.lastIndexOf('\n', pos - 1) : -1;
        if (pos < 0) break;
      }
      const rel = Math.max(pos + 1, text.length - 8000, 0);
      return {
        id,
        state: j.state,
        exitCode: j.exitCode,
        output: redactSlice(text, rel, text.length),
        nextOffset: dropped + text.length,
        dropped,
        stream,
        tail: true,
      };
    }
    const start = Math.min(Math.max(offset, dropped), dropped + text.length);
    const rel = start - dropped;
    let end = Math.min(text.length, rel + 8000);
    if (end < text.length) {
      const nl = text.lastIndexOf('\n', end - 1);
      if (nl >= Math.max(rel, end - 512)) end = nl + 1;
    }
    const safe = redactSlice(text, rel, end);
    return {
      id,
      state: j.state,
      exitCode: j.exitCode,
      output: safe,
      nextOffset: start + (end - rel),
      dropped,
      ...(stream === 'combined' ? {} : { stream }),
    };
  }
  input(owner: string, id: string, text: string) {
    const j = this.get(owner, id);
    if (j.state !== 'running' || j.settled) throw Error('Job is not running');
    if (!j.child.stdin) throw Error('Job input unavailable');
    if (j.child.stdin.writableLength + Buffer.byteLength(text) > 65536)
      throw Error('Job input buffer full; retry later');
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
    if (j.state === 'running' || (j.state === 'stopping' && !j.settled)) {
      if (j.state === 'running') {
        j.state = 'stopping';
        j.revision++;
      }
      if (!j.stopTask)
        j.stopTask = terminateProcessTree(j.child).finally(() => {
          j.stopTask = undefined;
        });
      await j.stopTask;
    }
    if (!j.settled) await this.wait(owner, id, 5000);
    return { id, state: j.state, settled: j.settled, exitCode: j.exitCode };
  }
  async stopOwner(owner: string) {
    const pending = [];
    for (const [id, j] of this.jobs)
      if (j.owner === owner) {
        j.releaseRetention?.();
        j.releaseRetention = undefined;
        j.output = '';
        j.streams = { stdout: { text: '', dropped: 0 }, stderr: { text: '', dropped: 0 } };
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
