/** Pinned Cua Driver installer; runtime activation requires a verified operator guard. */
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, posix, win32 } from 'node:path';
import { promisify } from 'node:util';
import type { InstalledEngine } from './installer';
import { cuaVersion, cuaArtifactFor, cuaReleaseBase, type CuaArtifact } from './cua-artifacts';
export { cuaVersion, cuaArtifactFor, type CuaArtifact } from './cua-artifacts';

export * from './cua-contract';

const windowsArtifact = cuaArtifactFor('win32', 'x64')!;
export const cuaArchiveUrl = cuaReleaseBase + windowsArtifact.archive;
const hash = (value: Buffer) => createHash('sha256').update(value).digest('hex');
const exec = promisify(execFile);
export async function verifyCuaArchive(bytes: Buffer, artifact = windowsArtifact) {
  if (bytes.length !== artifact.size || hash(bytes) !== artifact.sha256)
    throw Error('Cua release archive checksum mismatch');
}
// VS Code's fsPath and native realpath can disagree on Windows path casing.
export function sameCuaPath(a: string, b: string, platform = process.platform) {
  const path = platform === 'win32' ? win32 : posix;
  const normalizedA = path.normalize(a);
  const normalizedB = path.normalize(b);
  return platform === 'win32'
    ? normalizedA.toLowerCase() === normalizedB.toLowerCase()
    : normalizedA === normalizedB;
}

export async function canonicalCuaDirectory(dir: string): Promise<string> {
  const canonical = await realpath(dir);
  if (!sameCuaPath(canonical, dir)) throw Error('Cua installation directory is relocated');
  // Check every component, even when a link resolves to a case-equivalent name.
  for (let current = dir; ; current = dirname(current)) {
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw Error('Cua installation directory is relocated');
    if (dirname(current) === current) break;
  }
  return canonical;
}

/** Verify the entire pinned tree, including nested assets. Never follow links
 * or accept extra files; installer scripts in upstream archives are not run. */
export async function verifiedCuaDirectory(dir: string, artifact: CuaArtifact) {
  try {
    await canonicalCuaDirectory(dir);
    const remaining = new Set(Object.keys(artifact.files));
    const directories = new Set<string>();
    for (const name of remaining) {
      for (let parent = posix.dirname(name); parent !== '.'; parent = posix.dirname(parent))
        directories.add(parent);
    }
    const walk = async (folder: string, prefix: string): Promise<boolean> => {
      for (const name of await readdir(folder)) {
        const rel = prefix + name;
        const file = join(folder, name);
        const info = await lstat(file);
        if (info.isSymbolicLink()) return false;
        if (info.isDirectory()) {
          if (!directories.delete(rel) || !(await walk(file, rel + '/'))) return false;
        } else {
          if (
            !remaining.delete(rel) ||
            !info.isFile() ||
            info.nlink !== 1 ||
            info.size > 128_000_000
          )
            return false;
          if (
            process.platform !== 'win32' &&
            ((info.mode & 0o022) !== 0 || (rel === artifact.entry && (info.mode & 0o100) === 0))
          )
            return false;
          if (hash(await readFile(file)) !== artifact.files[rel]) return false;
        }
      }
      return true;
    };
    return (await walk(dir, '')) && remaining.size === 0 && directories.size === 0;
  } catch {
    return false;
  }
}
/** Permit slow but progressing downloads; bound idle stalls, total time and bytes.
 * Only a complete archive matching the pinned SHA-256 may reach extraction. */
export async function downloadPinnedArchive(
  artifact: CuaArtifact,
  request: typeof fetch = fetch,
  limits = { idleMs: 30_000, totalMs: 600_000 },
) {
  const controller = new AbortController();
  const total = setTimeout(
    () => controller.abort(Error('Cua download deadline exceeded')),
    limits.totalMs,
  );
  let idle: ReturnType<typeof setTimeout> | undefined;
  const progress = () => {
    clearTimeout(idle);
    idle = setTimeout(() => controller.abort(Error('Cua download stalled')), limits.idleMs);
  };
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const readWithAbort = async <T>(pending: Promise<T>): Promise<T> => {
    controller.signal.throwIfAborted();
    let onAbort!: () => void;
    try {
      return await Promise.race([
        pending,
        new Promise<never>((_, reject) => {
          onAbort = () => reject(controller.signal.reason);
          controller.signal.addEventListener('abort', onAbort, { once: true });
          if (controller.signal.aborted) onAbort();
        }),
      ]);
    } finally {
      controller.signal.removeEventListener('abort', onAbort);
    }
  };
  try {
    progress();
    const res = await readWithAbort(
      request(cuaReleaseBase + artifact.archive, {
        redirect: 'follow',
        signal: controller.signal,
      }),
    );
    if (!res.ok || !res.body) throw Error('Cua release download failed: ' + res.status);
    reader = res.body.getReader();
    progress();
    const archive = Buffer.alloc(artifact.size);
    let length = 0;
    while (true) {
      const { done, value } = await readWithAbort(reader.read());
      if (done) break;
      if (!value.byteLength) continue;
      if (length + value.byteLength > artifact.size)
        throw Error('Cua release archive exceeds pinned size');
      archive.set(value, length);
      length += value.byteLength;
      progress();
    }
    if (length !== artifact.size) throw Error('Cua release archive checksum mismatch');
    await verifyCuaArchive(archive, artifact);
    return archive;
  } finally {
    clearTimeout(total);
    clearTimeout(idle);
    controller.abort();
    void reader?.cancel().catch(() => {});
  }
}
/** Private verified native installation, no user-global daemon, installer script or npm lifecycle. */
export async function prepareCua(
  storage: string,
  download?: () => Promise<Buffer>,
): Promise<InstalledEngine> {
  const artifact = cuaArtifactFor();
  if (!artifact) throw Error('No pinned Cua binary for this platform');
  if (!isAbsolute(storage)) throw Error('Cua storage must be absolute');
  // Preserve the existing Windows x64 cache; other architectures have private trees.
  const versionRoot = join(storage, 'cua-driver', cuaVersion);
  const parent = artifact.id === 'win32-x64' ? versionRoot : join(versionRoot, artifact.id);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  // Never launch from a relocated or symlinked engine path.
  const root = await canonicalCuaDirectory(parent);
  const directory = join(root, 'bin');
  if (!(await verifiedCuaDirectory(directory, artifact))) {
    // Do not delete or silently repair an unknown existing installation.
    try {
      await lstat(directory);
      throw Error(
        'Cua installation checksum mismatch; remove the invalid managed installation locally',
      );
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    const staging = join(root, 'install-' + randomUUID());
    await mkdir(staging, { mode: 0o700 });
    try {
      const archive = await (download ? download() : downloadPinnedArchive(artifact));
      await verifyCuaArchive(archive, artifact);
      const archiveFile = join(staging, artifact.archive);
      const extracted = join(staging, 'bin');
      await writeFile(archiveFile, archive, { flag: 'wx', mode: 0o600 });
      await mkdir(extracted, { mode: 0o700 });
      const tar =
        process.platform === 'win32'
          ? join(
              process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows',
              'System32',
              'tar.exe',
            )
          : '/usr/bin/tar';
      if (!isAbsolute(tar)) throw Error('System archive extractor unavailable');
      await exec(tar, ['-xf', archiveFile, '-C', extracted], {
        cwd: staging,
        windowsHide: true,
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      });
      if (!(await verifiedCuaDirectory(extracted, artifact)))
        throw Error('Extracted Cua binaries did not match the pinned manifest');
      try {
        await rename(extracted, directory);
      } catch (error) {
        if (!(await verifiedCuaDirectory(directory, artifact))) throw error;
      }
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => {});
    }
  }
  const entry = join(directory, artifact.entry);
  return {
    engine: 'computer',
    source: 'managed',
    provider: 'cua',
    version: cuaVersion,
    directory,
    entry,
    node: entry,
  };
}

export function cuaEnvironment(
  base: Record<string, string>,
  home: string,
  policy: string,
): Record<string, string> {
  return {
    ...base,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'appdata'),
    LOCALAPPDATA: join(home, 'local'),
    XDG_CONFIG_HOME: join(home, 'config'),
    DO_NOT_TRACK: '1',
    CUA_DRIVER_PERMISSION_MODE: 'standard',
    CUA_DRIVER_POLICY_FILE: policy,
  };
}
