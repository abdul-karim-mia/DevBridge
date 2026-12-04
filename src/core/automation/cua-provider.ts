/** Verified Cua Driver provider for Windows x64. */
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, posix, win32 } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { InstalledEngine } from './installer';

declare const __DEVBRIDGE_CUA_GUARD__: string;
export const cuaVersion = '0.73.0';
export const cuaSupportedPlatform = (platform = process.platform, arch = process.arch) =>
  platform === 'win32' && arch === 'x64';
export const selectCuaProvider = (
  hasGuard: boolean,
  platform = process.platform,
  arch = process.arch,
) => hasGuard && cuaSupportedPlatform(platform, arch);
export const cuaEnabled = selectCuaProvider(
  typeof __DEVBRIDGE_CUA_GUARD__ !== 'undefined' && !!__DEVBRIDGE_CUA_GUARD__,
);

const release = 'cua-driver-rs-0.73.0-windows-x86_64-binary.zip';
export const cuaArchiveUrl =
  'https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.73.0/' + release;
const archiveSize = 33120362;
const archiveHash = '39302a75c925a7ac842d9b9941f23415d50b8a3151d6d8f69997300902d41b37';
const files: Record<string, string> = {
  'cua-cursor-theme.exe': 'c6a6dd96c5278b4104699530cc320b2efb5ec0e371d72c2c74ddb074a85d53bb',
  'cua-driver-uia.exe': '14baa2bf5e4ceedf4ad7134f9993001d313857c531f1517d2f8b567e942595d3',
  'cua-driver.exe': '3319d19e0f4b0278cd739850cd45c2992e59114c4b52cb792113921737a061ac',
  'cua_driver_abi.h': 'c17169f41da321baa5e7e953323c3ad660b00790176ba381e93189fba3506587',
  'cua_driver_node_runtime.node':
    '0808d782d3a2460555c4918caa059eb6a65124a927cbfb99a9058014dc38d80a',
  'cua_driver_sdk.dll': 'a6ad3f7d499b447210bc51f87747adf4298fb03dba2a16f5662a69062b305099',
};
const hash = (value: Buffer) => createHash('sha256').update(value).digest('hex');
const exec = promisify(execFile);
export async function verifyCuaArchive(bytes: Buffer) {
  if (bytes.length !== archiveSize || hash(bytes) !== archiveHash)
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

async function verifiedDirectory(dir: string) {
  try {
    await canonicalCuaDirectory(dir);
    const entries = await readdir(dir);
    if (entries.length !== Object.keys(files).length) return false;
    for (const name of entries) {
      if (!Object.hasOwn(files, name)) return false;
      const file = join(dir, name);
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 40_000_000)
        return false;
      if (hash(await readFile(file)) !== files[name]) return false;
    }
    return true;
  } catch {
    return false;
  }
}
async function downloadPinnedArchive() {
  const res = await fetch(cuaArchiveUrl, {
    redirect: 'follow',
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok || !res.body) throw Error('Cua release download failed: ' + res.status);
  const reader = res.body.getReader();
  let length = 0;
  const parts: Buffer[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > archiveSize) throw Error('Cua release archive exceeds pinned size');
      parts.push(Buffer.from(value));
    }
    return Buffer.concat(parts, length);
  } finally {
    await reader.cancel().catch(() => {});
  }
}
/** Private verified native installation, no user-global daemon, installer script or npm lifecycle. */
export async function prepareCua(
  storage: string,
  download = downloadPinnedArchive,
): Promise<InstalledEngine> {
  if (!cuaSupportedPlatform()) throw Error('Cua Driver integration supports Windows x64 only');
  if (!isAbsolute(storage)) throw Error('Cua storage must be absolute');
  const parent = join(storage, 'cua-driver', cuaVersion);
  await mkdir(parent, { recursive: true });
  // Never launch from a relocated or symlinked engine path.
  const root = await canonicalCuaDirectory(parent);
  const directory = join(root, 'bin');
  if (!(await verifiedDirectory(directory))) {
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
    await mkdir(staging);
    try {
      const archive = await download();
      await verifyCuaArchive(archive);
      const zip = join(staging, release);
      const extracted = join(staging, 'bin');
      await writeFile(zip, archive, { flag: 'wx' });
      await mkdir(extracted);
      const tar = join(
        process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows',
        'System32',
        'tar.exe',
      );
      if (!isAbsolute(tar)) throw Error('System archive extractor unavailable');
      await exec(tar, ['-xf', zip, '-C', extracted], {
        cwd: staging,
        windowsHide: true,
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      });
      if (!(await verifiedDirectory(extracted)))
        throw Error('Extracted Cua binaries did not match the pinned manifest');
      try {
        await rename(extracted, directory);
      } catch (error) {
        if (!(await verifiedDirectory(directory))) throw error;
      }
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => {});
    }
  }
  const entry = join(directory, 'cua-driver.exe');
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
