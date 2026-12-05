/** Windows Cua operator guard. The job and global hotkey are independent
 * of the JS host and the untrusted MCP connection. No target or content comes
 * from remote arguments; the native process receives metadata only. */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cardAgentLabel } from './operator-label';
import { createMacCuaSocketRoot, macCuaProxyArgs } from './cua-macos';

declare const __DEVBRIDGE_CUA_GUARD__: string;
const compiledGuard = typeof __DEVBRIDGE_CUA_GUARD__ === 'undefined' ? '' : __DEVBRIDGE_CUA_GUARD__;
declare const __DEVBRIDGE_CUA_MAC_GUARD__: string;
const compiledMacGuard =
  typeof __DEVBRIDGE_CUA_MAC_GUARD__ === 'undefined' ? '' : __DEVBRIDGE_CUA_MAC_GUARD__;

export interface CuaOperatorState {
  guardPid: number;
  hwnd: number;
  driverPid: number;
  mode: 'running' | 'paused' | 'stopped';
  epoch: number;
  seq: number;
  visible: boolean;
  hotkey: boolean;
  affinity: boolean;
  at: number;
  error: string;
  rect: number[];
}
/** Contract for a platform-native operator. Implementations must independently
 * stop their owned engine, acknowledge each operation, and latch unclean exits.
 * A transport proxy must not substitute for the owned runtime identity. */
export interface CuaOperatorControl {
  readonly directory: string;
  embeddedConnection?(): Promise<{ state: CuaOperatorState; args: string[] } | undefined>;
  running(): CuaOperatorState;
  transitioned(epoch: number): boolean;
  attach(pid: number, startedAt: number, epoch: number): Promise<CuaOperatorState>;
  begin(operation: string, delivery: string, signal?: AbortSignal): Promise<CuaOperatorState>;
  finish(epoch: number, operation: string, failed: boolean): void;
  stop(): void;
  dispose(orderly?: boolean): Promise<boolean>;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
/** A guard stays alive across a locally initiated Pause/Resume; driver sessions do not. */
export class CuaOperator implements CuaOperatorControl {
  private child?: ChildProcess;
  private terminal = false;
  private stopping = false;
  private seq = 0;
  private attached?: { pid: number; startedAt: number; epoch: number };
  private recent: string[] = [];
  private exiting?: Promise<void>;
  private constructor(
    readonly directory: string,
    private readonly exe: string,
    private readonly macSocketRoot?: string,
  ) {}
  private bindChild(child: ChildProcess) {
    this.child = child;
    this.exiting = new Promise<void>((resolve) => {
      const ended = () => {
        this.terminal = true;
        resolve();
      };
      child.once('exit', ended);
      child.once('error', ended);
    });
  }
  static async startMac(storage: string, exe: string, env: Record<string, string>, label: string) {
    if (process.platform !== 'darwin' || !compiledMacGuard)
      throw Error('Native macOS preview guard is unavailable');
    await mkdir(storage, { recursive: true, mode: 0o700 });
    const directory = await mkdtemp(join(storage, 'operator-'));
    let operator: CuaOperator | undefined;
    try {
      const root = await createMacCuaSocketRoot();
      operator = new CuaOperator(directory, exe, root);
      const helper = join(directory, 'cua-macos-guard');
      await writeFile(helper, Buffer.from(compiledMacGuard, 'base64'), { flag: 'wx', mode: 0o700 });
      const child = spawn(helper, [directory, exe, root], {
        cwd: directory,
        env: { ...env, DEVBRIDGE_CARD_AGENT: cardAgentLabel(label) },
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      operator.bindChild(child);
      // The guard owns the daemon; the JS host keeps only the liveness pipe.
      child.stdin?.on('error', () => operator?.stop());
      const ready = await operator.waitFor(
        (state) =>
          state.mode === 'running' &&
          state.hotkey &&
          state.affinity &&
          state.visible &&
          state.driverPid > 0,
        25000,
      );
      if (ready.guardPid !== child.pid) throw Error('Unexpected native operator identity');
      await macCuaProxyArgs(root, ready.epoch);
      return operator;
    } catch (error) {
      if (operator) await operator.dispose();
      else await rm(directory, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }
  async embeddedConnection() {
    if (!this.macSocketRoot) return undefined;
    const initial = this.running();
    const state = await this.waitFor(
      (s) => s.mode === 'running' && s.epoch === initial.epoch && s.driverPid > 0,
      25000,
      initial.epoch,
    );
    const args = await macCuaProxyArgs(this.macSocketRoot, state.epoch);
    const current = this.running();
    if (current.epoch !== state.epoch || current.driverPid !== state.driverPid)
      throw Error('Embedded Cua daemon changed before connection');
    return { state, args };
  }
  static async start(
    storage: string,
    exe: string,
    env: Record<string, string>,
    label: string,
    testModifiers?: 7,
  ) {
    await mkdir(storage, { recursive: true });
    const directory = await mkdtemp(join(storage, 'operator-'));
    const operator = new CuaOperator(directory, exe);
    try {
      if (!compiledGuard) throw Error('Compiled Cua operator is missing from this build');
      const helper = join(directory, 'cua-guard.exe');
      await writeFile(helper, Buffer.from(compiledGuard, 'base64'), { flag: 'wx' });
      const child = spawn(
        helper,
        [directory, String(process.pid), exe, String(testModifiers ?? 3)],
        {
          cwd: directory,
          env: { ...env, DEVBRIDGE_CARD_AGENT: cardAgentLabel(label) },
          windowsHide: true,
          stdio: 'ignore',
        },
      );
      operator.bindChild(child);
      const ready = await operator.waitFor(
        (s) => s.mode === 'running' && s.hotkey && s.affinity && s.visible,
        15000,
      );
      if (ready.guardPid !== child.pid) throw Error('Unexpected operator identity');
      return operator;
    } catch (error) {
      await operator.dispose();
      throw error;
    }
  }
  private read(): CuaOperatorState | undefined {
    if (
      this.terminal ||
      !this.child?.pid ||
      this.child.exitCode !== null ||
      this.child.signalCode !== null
    )
      return;
    try {
      const s = JSON.parse(
        readFileSync(join(this.directory, 'ready.json'), 'utf8'),
      ) as CuaOperatorState;
      if (
        s.guardPid !== this.child.pid ||
        !Number.isSafeInteger(s.epoch) ||
        !Number.isSafeInteger(s.seq) ||
        !Number.isSafeInteger(s.driverPid) ||
        !['running', 'paused', 'stopped'].includes(s.mode) ||
        s.hotkey !== true ||
        s.affinity !== true ||
        !Number.isFinite(s.at) ||
        Math.abs(Date.now() - s.at) > 4000 ||
        typeof s.visible !== 'boolean'
      )
        return;
      return s;
    } catch {
      return;
    }
  }
  state() {
    const s = this.read();
    if (!s) {
      this.stop();
      throw Error('Cua operator is unavailable; reauthorize ComputerUse locally');
    }
    return s;
  }
  running() {
    const s = this.state();
    if (s.mode !== 'running')
      throw Error('Cua Driver is ' + s.mode + ' by the operator; resume or reauthorize locally');
    return s;
  }
  transitioned(epoch: number) {
    const s = this.read();
    return !!s && (s.epoch !== epoch || s.mode !== 'running');
  }
  private async waitFor(
    predicate: (s: CuaOperatorState) => boolean,
    timeout: number,
    epoch?: number,
  ) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline && !this.terminal) {
      const s = this.read();
      if (s && predicate(s)) return s;
      if (
        s?.mode === 'stopped' ||
        (s && epoch !== undefined && (s.epoch !== epoch || s.mode !== 'running'))
      )
        break;
      await sleep(50);
    }
    throw Error('Cua operator did not acknowledge safe readiness');
  }
  private publish(data: Record<string, unknown>) {
    const target = join(this.directory, 'request.json'),
      temp = target + '.tmp';
    try {
      writeFileSync(temp, JSON.stringify(data), { flag: 'w' });
      renameSync(temp, target);
    } catch (error) {
      this.stop();
      throw error;
    } finally {
      try {
        rmSync(temp, { force: true });
      } catch {}
    }
  }
  async attach(pid: number, startedAt: number, epoch: number) {
    const s = this.running();
    if (s.epoch !== epoch || (s.driverPid !== 0 && s.driverPid !== pid))
      throw Error('Cua operator session changed');
    const seq = ++this.seq;
    this.publish({ seq, epoch, driverPid: pid, startedAt, active: false, recent: this.recent });
    const ack = await this.waitFor(
      (a) => a.mode === 'running' && a.epoch === epoch && a.seq === seq && a.driverPid === pid,
      10000,
      epoch,
    );
    this.attached = { pid, startedAt, epoch };
    return ack;
  }
  async begin(operation: string, delivery: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const s = this.running(),
      a = this.attached;
    if (!a || a.epoch !== s.epoch || a.pid !== s.driverPid)
      throw Error('Cua session changed; rediscover the window');
    const seq = ++this.seq;
    this.publish({
      seq,
      epoch: a.epoch,
      driverPid: a.pid,
      startedAt: a.startedAt,
      active: true,
      operation,
      delivery,
      recent: this.recent,
    });
    const ack = await this.waitFor(
      (v) =>
        v.mode === 'running' &&
        v.epoch === a.epoch &&
        v.seq === seq &&
        v.driverPid === a.pid &&
        v.visible,
      4000,
      a.epoch,
    );
    signal?.throwIfAborted();
    return ack;
  }
  finish(epoch: number, operation: string, failed: boolean) {
    const s = this.read(),
      a = this.attached;
    if (
      !s ||
      s.mode !== 'running' ||
      !a ||
      s.epoch !== epoch ||
      a.epoch !== epoch ||
      s.driverPid !== a.pid
    )
      return;
    this.recent = [(failed ? 'Failed · ' : 'Done · ') + operation, ...this.recent].slice(0, 3);
    this.publish({
      seq: ++this.seq,
      epoch,
      driverPid: a.pid,
      startedAt: a.startedAt,
      active: false,
      recent: this.recent,
    });
  }
  stop() {
    this.terminal = true;
    if (this.stopping) return;
    this.stopping = true;
    // Windows releases its kill-on-close Job Object. macOS receives EOF and
    // stops its owned child, whose own liveness pipe also closes on guard death.
    try {
      const child = this.child;
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      if (this.macSocketRoot) {
        child.stdin?.end();
        const fallback = setTimeout(() => {
          try {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          } catch {}
        }, 2500);
        fallback.unref();
        child.once('exit', () => clearTimeout(fallback));
      } else child.kill();
    } catch {}
  }
  async dispose(orderly = false): Promise<boolean> {
    let clean = false;
    if (orderly && this.read()?.mode === 'running') {
      try {
        await writeFile(join(this.directory, 'shutdown-request'), '1', { flag: 'wx' });
        if (this.exiting) await Promise.race([this.exiting, sleep(2000)]);
        clean =
          this.child?.exitCode === 0 &&
          readFileSync(join(this.directory, 'shutdown-clean'), 'utf8') === '1';
      } catch {
        /* Missing or failed acknowledgement remains latched. */
      }
    }
    this.stop();
    if (this.exiting) {
      await Promise.race([this.exiting, sleep(4000)]);
      if (this.child?.pid && this.child.exitCode === null && this.child.signalCode === null)
        throw Error('Cua operator termination not confirmed');
    }
    await rm(this.directory, { recursive: true, force: true }).catch(() => {});
    if (this.macSocketRoot)
      await rm(this.macSocketRoot, { recursive: true, force: true }).catch(() => {});
    return clean;
  }
}
