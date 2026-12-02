import { spawn, execFile, type ChildProcess } from 'node:child_process';
/** Stop only the process tree started by DevBridge. Descendants that deliberately detach remain outside this best-effort boundary. */
export async function terminateProcessTree(child: ChildProcess) {
  const pid = child.pid;
  if (!pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) =>
      execFile(
        'taskkill.exe',
        ['/PID', String(pid), '/T', '/F'],
        { windowsHide: true, timeout: 5000 },
        () => {
          if (child.exitCode === null && child.signalCode === null) child.kill();
          resolve();
        },
      ),
    );
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
  }
}
export interface ExecutionOptions {
  cwd: string;
  timeout: number;
  maxBuffer: number;
  windowsHide?: boolean;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}
/** Direct bounded commands share the same process-tree lifecycle as managed jobs. */
export function executeBounded(
  executable: string,
  args: string[],
  options: ExecutionOptions,
): Promise<{ stdout: string; stderr: string }> {
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: options.env || process.env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [],
      stderr: Buffer[] = [];
    let outBytes = 0,
      errBytes = 0,
      finished = false,
      failure: Error | undefined,
      watchdog: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (watchdog) clearTimeout(watchdog);
      options.signal?.removeEventListener('abort', abort);
      const result = {
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      };
      if (error) reject(Object.assign(error, result));
      else resolve(result);
    };
    const fail = (message: string, code: string) => {
      if (failure || finished) return;
      failure = Object.assign(Error(message), { code });
      watchdog = setTimeout(() => finish(failure), 8000);
      void terminateProcessTree(child).catch(() => {});
    };
    const abort = () => fail('Request cancelled', 'ABORT_ERR');
    const timer = setTimeout(() => fail('Command timed out', 'ETIMEDOUT'), options.timeout);
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    child.stdout.on('data', (chunk: Buffer) => {
      if (failure) return;
      outBytes += chunk.length;
      if (outBytes > options.maxBuffer) {
        fail('Command stdout exceeds limit', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER');
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (failure) return;
      errBytes += chunk.length;
      if (errBytes > options.maxBuffer) {
        fail('Command stderr exceeds limit', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER');
        return;
      }
      stderr.push(chunk);
    });
    child.once('error', (e) => finish(failure || e));
    child.once('close', (code, signal) => {
      if (failure) finish(failure);
      else if (code === 0) finish();
      else
        finish(
          Object.assign(Error('Command failed: ' + executable + ' (' + (code ?? signal) + ')'), {
            code: code ?? signal,
          }),
        );
    });
  });
}
