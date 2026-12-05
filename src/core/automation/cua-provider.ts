/** Pinned Cua Driver installer; runtime activation requires a verified operator guard. */
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, posix, win32 } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { InstalledEngine } from './installer';
import { cuaVersion, cuaArtifactFor, cuaReleaseBase, type CuaArtifact } from './cua-artifacts';
export { cuaVersion, cuaArtifactFor, type CuaArtifact } from './cua-artifacts';

declare const __DEVBRIDGE_CUA_GUARD__: string;
declare const __DEVBRIDGE_CUA_MAC_GUARD__: string;
const nativeMac = (platform: string, arch: string) =>
  platform === 'darwin' && (arch === 'arm64' || arch === 'x64');
// Only an explicitly compiled native development package can enter this preview.
// Production/universal packages never contain the macOS guard yet.
export const cuaMacPreview =
  nativeMac(process.platform, process.arch) &&
  typeof __DEVBRIDGE_CUA_MAC_GUARD__ !== 'undefined' &&
  !!__DEVBRIDGE_CUA_MAC_GUARD__;
export const cuaSupportedPlatform = (
  platform = process.platform,
  arch = process.arch,
  macPreview = cuaMacPreview,
) => (platform === 'win32' && arch === 'x64') || (macPreview && nativeMac(platform, arch));
export const selectCuaProvider = (
  hasGuard: boolean,
  platform = process.platform,
  arch = process.arch,
  macPreview = false,
) =>
  (hasGuard && platform === 'win32' && arch === 'x64') || (macPreview && nativeMac(platform, arch));
export const cuaEnabled = selectCuaProvider(
  typeof __DEVBRIDGE_CUA_GUARD__ !== 'undefined' && !!__DEVBRIDGE_CUA_GUARD__,
  process.platform,
  process.arch,
  cuaMacPreview,
);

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

const positiveInt = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const pixel = z.number().finite().min(0).max(16384);
const exactWindow = z.object({ pid: positiveInt, window_id: positiveInt });
const token = z.string().regex(/^db[0-9a-f]{16}_s[0-9a-f]{1,32}:\d{1,8}$/i);
const revision = positiveInt.optional();
const input = exactWindow.extend({
  delivery_mode: z.enum(['background', 'foreground']).default('background'),
  element_token: token.optional(),
  ui_tree_revision: revision,
  x: pixel.optional(),
  y: pixel.optional(),
});
const validPoint = (a: { element_token?: string; x?: number; y?: number }) =>
  a.element_token ? a.x === undefined && a.y === undefined : a.x !== undefined && a.y !== undefined;
const readWindow = exactWindow
  .extend({
    include_accessibility_tree: z.boolean().default(true),
    include_screenshot: z.boolean().default(true),
    max_elements: z.number().int().min(1).max(250).default(150),
    max_depth: z.number().int().min(1).max(25).optional(),
    max_image_dimension: z.number().int().min(320).max(1536).default(1024),
    timeout_ms: z.number().int().min(100).max(5000).default(2000),
    query: z.string().max(200).optional(),
    tree_format: z.literal('markdown').default('markdown'),
  })
  .strict()
  .refine(
    (a) => a.include_screenshot || a.include_accessibility_tree,
    'Select at least one observation',
  );
const schemas = {
  list_apps: z.object({}).strict(),
  list_windows: z
    .object({
      pid: positiveInt.optional(),
      app: z.string().min(1).max(150).optional(),
      on_screen_only: z.boolean().optional(),
    })
    .strict(),
  check_permissions: z.object({}).strict(),
  get_screen_size: z.object({}).strict(),
  get_cursor_position: z.object({}).strict(),
  get_window_state: readWindow,
  click: input
    .extend({
      button: z.enum(['left', 'right', 'middle']).default('left'),
      count: z.number().int().min(1).max(3).default(1),
    })
    .strict()
    .refine(validPoint, 'Supply a snapshot element token or both window-local pixel coordinates'),
  type_text: input
    .extend({ text: z.string().min(1).max(2000), literal: z.literal(true).default(true) })
    .strict()
    .refine(validPoint, 'Supply a snapshot element token or both window-local pixel coordinates'),
  set_value: exactWindow
    .extend({
      delivery_mode: z.enum(['background', 'foreground']).default('background'),
      element_token: token,
      ui_tree_revision: revision,
      value: z.string().max(2000),
    })
    .strict(),
  press_key: input
    .extend({
      key: z.string().min(1).max(50),
      modifiers: z
        .array(z.enum(['ctrl', 'alt', 'shift', 'cmd', 'control', 'meta', 'win']))
        .max(4)
        .optional(),
    })
    .strict()
    .refine(validPoint, 'Supply a snapshot element token or both window-local pixel coordinates'),
  scroll: input
    .extend({
      direction: z.enum(['up', 'down', 'left', 'right']),
      by: z.enum(['line', 'page']).optional(),
      amount: z.number().int().min(1).max(10).default(1),
    })
    .strict()
    .refine(validPoint, 'Supply a snapshot element token or both window-local pixel coordinates'),
} as const;
export type CuaOperation = keyof typeof schemas;
export const cuaOperations = Object.keys(schemas) as CuaOperation[];
export const cuaInputs = new Set<string>([
  'click',
  'type_text',
  'set_value',
  'press_key',
  'scroll',
]);
export function isCuaOperation(name: string): name is CuaOperation {
  return Object.hasOwn(schemas, name);
}
export function cuaForeground(name: string, args?: Record<string, unknown>) {
  return cuaInputs.has(name) && args?.delivery_mode === 'foreground';
}
export function normalizeCuaArgs(
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (!isCuaOperation(name)) throw Error('Unreviewed Cua operation');
  const parsed = schemas[name].safeParse(args);
  if (!parsed.success)
    throw Error(
      'Invalid Cua arguments: ' +
        parsed.error.issues
          .map((i) => i.path.join('.') + ': ' + i.message)
          .join('; ')
          .slice(0, 900),
    );
  return parsed.data as Record<string, unknown>;
}
/** Upstream defense-in-depth. Host additionally validates exact targets, snapshots and approvals. */
export function cuaPolicy() {
  return 'allow:\n  tools:\n' + cuaOperations.map((name) => '    - ' + name + '\n').join('');
}
/** Use local strict schemas in discovery, not the broader upstream schema. */
export function cuaSchema(name: CuaOperation) {
  // Zod v4 outputs plain JSON Schema, defaults included. The host also applies refinements.
  const schema = z.toJSONSchema(schemas[name], { io: 'input' });
  return { ...schema, additionalProperties: false };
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
