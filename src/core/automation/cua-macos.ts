/** Trusted host configuration for the macOS embedded transport.
 * This is never populated from remote MCP arguments. */
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { cuaEnvironment } from './cua-provider';

export function macCuaEnvironment(base: Record<string, string>, home: string, policy: string) {
  const clean = Object.fromEntries(
    Object.entries(base).filter(([key]) => !key.toUpperCase().startsWith('CUA_DRIVER_')),
  );
  const env: Record<string, string> = {
    ...cuaEnvironment(clean, home, policy),
    CUA_DRIVER_EMBEDDED: '1',
    CUA_DRIVER_DISABLE_SCREENCAPTURE: '1',
  };
  // The native guard alone sets the liveness sentinel on its serve child.
  delete env.CUA_DRIVER_PARENT_LIVENESS_STDIN;
  delete env.CUA_DRIVER_DANGEROUSLY_BYPASS_APPROVALS;
  return env;
}

export function macCuaSocket(root: string, epoch: number) {
  if (!isAbsolute(root) || !Number.isSafeInteger(epoch) || epoch < 0)
    throw Error('Invalid embedded Cua socket generation');
  const socket = join(root, 'g' + epoch + '.sock');
  // Darwin sockaddr_un.sun_path is 104 bytes including the terminator.
  if (Buffer.byteLength(socket) >= 100) throw Error('Embedded Cua socket path is too long');
  return socket;
}

// Darwin's per-user TMPDIR may exceed sockaddr_un's short path limit.
// mkdtemp creates an owned 0700 child under the OS sticky temporary directory.
export async function createMacCuaSocketRoot(
  base = process.platform === 'darwin' ? '/tmp' : tmpdir(),
) {
  const root = await mkdtemp(join(await realpath(base), 'dbc-'));
  try {
    macCuaSocket(root, Number.MAX_SAFE_INTEGER);
    const stat = await lstat(root);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (stat.mode & 0o077) !== 0 ||
      stat.uid !== process.getuid?.()
    )
      throw Error('Embedded Cua socket directory is not private');
    return root;
  } catch (error) {
    await rm(root, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export async function macCuaProxyArgs(root: string, epoch: number) {
  const socket = macCuaSocket(root, epoch);
  const dir = await lstat(root);
  const stat = await lstat(socket);
  const uid = process.getuid?.();
  if (
    uid === undefined ||
    (await realpath(root)) !== root ||
    !dir.isDirectory() ||
    dir.isSymbolicLink() ||
    dir.uid !== uid ||
    (dir.mode & 0o077) !== 0 ||
    !stat.isSocket() ||
    stat.isSymbolicLink() ||
    stat.uid !== uid ||
    (stat.mode & 0o077) !== 0
  )
    throw Error('Embedded Cua endpoint is not an owned private socket');
  return ['mcp', '--embedded', '--socket', socket];
}
