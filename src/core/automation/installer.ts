import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, delimiter, isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { prepareWindowsCard } from './windows-card';
import { cuaEnabled, prepareCua } from './cua-provider';

const exec = promisify(execFile);
export type Engine = 'browser' | 'computer';
export const enginePackages = {
  browser: { name: '@playwright/mcp', version: '0.0.86', bin: 'playwright-mcp' },
  computer: { name: '@zavora-ai/computer-use-mcp', version: '7.8.0', bin: 'computer-use-mcp' },
} as const;
export interface InstalledEngine {
  engine: Engine;
  node: string;
  entry: string;
  directory: string;
  source: 'managed' | 'global';
  provider?: 'cua';
  version: string;
}
export interface Runtime {
  node: string;
  npm: string;
}
export type Command = (
  file: string,
  args: string[],
  cwd: string,
  signal?: AbortSignal,
) => Promise<string>;
const command: Command = async (file, args, cwd, signal) =>
  (
    await exec(file, args, {
      cwd,
      signal,
      timeout: 240_000,
      windowsHide: true,
      maxBuffer: 2_000_000,
    })
  ).stdout;

async function exists(path: string) {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}
async function findOnPath(name: string): Promise<string[]> {
  const results: string[] = [];
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    // Never search the current workspace or relative PATH entries.
    if (!isAbsolute(dir)) continue;
    const path = join(dir, name);
    if (await exists(path)) results.push(path);
  }
  return results;
}
export async function resolveRuntime(cwd: string, run: Command = command): Promise<Runtime> {
  for (const path of await findOnPath(process.platform === 'win32' ? 'node.exe' : 'node')) {
    const node = await realpath(path);
    const version = await run(node, ['--version'], cwd).catch(() => '');
    if (Number(/^v(\d+)\./.exec(version.trim())?.[1]) >= 20) {
      const candidates = [
        join(dirname(path), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
        join(dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
        join(dirname(node), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      ];
      if (process.platform !== 'win32') {
        for (const npm of await findOnPath('npm')) {
          const resolved = await realpath(npm).catch(() => '');
          if (resolved.endsWith('npm-cli.js')) candidates.push(resolved);
        }
      }
      for (const npm of candidates) {
        if (!(await exists(npm))) continue;
        if ((await run(node, [npm, '--version'], cwd).catch(() => '')).trim()) return { node, npm };
      }
    }
  }
  throw Error('Automation requires a local Node.js 20+ installation with npm available on PATH.');
}
type Manifest = { name?: string; version?: string; bin?: string | Record<string, string> };
async function findPackage(root: string, name: string, bin: string, version?: string) {
  try {
    const directory = await realpath(join(root, ...name.split('/')));
    const manifest = JSON.parse(
      await readFile(join(directory, 'package.json'), 'utf8'),
    ) as Manifest;
    if (manifest.name !== name || (version && manifest.version !== version)) return;
    const script = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[bin];
    if (!script || isAbsolute(script)) return;
    const entry = await realpath(join(directory, script));
    const rel = relative(directory, entry);
    if (rel.startsWith('..') || isAbsolute(rel) || !rel) return;
    return { directory, entry, version: manifest.version || '' };
  } catch {
    return;
  }
}

/** Private per-user installation root supplied by the extension host, never the workspace. */
export class EngineInstaller {
  private pending = new Map<Engine, Promise<InstalledEngine>>();
  constructor(
    private readonly storage: string,
    private readonly run: Command = command,
    private readonly runtime: (cwd: string, run: Command) => Promise<Runtime> = resolveRuntime,
    private readonly useCua = cuaEnabled,
  ) {
    if (!isAbsolute(storage)) throw Error('Automation storage must be an absolute local path');
  }
  /** Called only after explicit local enablement. Concurrent callers share one installation. */
  ensure(engine: Engine): Promise<InstalledEngine> {
    const existing = this.pending.get(engine);
    if (existing) return existing;
    const next = this.prepare(engine).finally(() => this.pending.delete(engine));
    this.pending.set(engine, next);
    return next;
  }
  private async prepare(engine: Engine): Promise<InstalledEngine> {
    if (engine === 'computer' && this.useCua) return prepareCua(this.storage);
    const spec = enginePackages[engine];
    if (!spec) throw Error('Unknown automation engine');
    const root = join(this.storage, engine, spec.version);
    await mkdir(root, { recursive: true });
    const { node, npm } = await this.runtime(root, this.run);
    const managed = join(root, 'node_modules');
    let found = await findPackage(managed, spec.name, spec.bin, spec.version);
    let source: InstalledEngine['source'] = 'managed';
    if (!found) {
      const global = (await this.run(node, [npm, 'root', '-g'], root).catch(() => '')).trim();
      if (isAbsolute(global)) {
        found = await findPackage(global, spec.name, spec.bin, spec.version);
        if (found) source = 'global';
      }
    }
    if (!found) {
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify({ private: true, name: 'devbridge-automation-' + engine }),
        { flag: 'wx' },
      ).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'EEXIST') throw e;
      });
      await this.run(
        node,
        [
          npm,
          'install',
          '--prefix',
          root,
          '--save-exact',
          '--include=optional',
          '--ignore-scripts',
          '--no-audit',
          '--no-fund',
          spec.name + '@' + spec.version,
        ],
        root,
      );
      found = await findPackage(managed, spec.name, spec.bin, spec.version);
      if (!found) throw Error('Automation package installation could not be verified');
    }
    const installation: InstalledEngine = { engine, node, source, ...found };
    await prepareWindowsCard(installation, managed);
    return installation;
  }
}
export async function prepareBrowser(
  installation: InstalledEngine,
  storage: string,
  run: Command = command,
) {
  // Prefer an existing supported browser binary, without attaching to its logged-in profile.
  const env = process.env;
  const candidates: { channel: 'chrome' | 'msedge'; path: string }[] = [];
  if (process.platform === 'win32') {
    for (const base of [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]) {
      if (!base || !isAbsolute(base)) continue;
      candidates.push({
        channel: 'chrome',
        path: join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      });
      candidates.push({
        channel: 'msedge',
        path: join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      });
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      { channel: 'chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
      { channel: 'msedge', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
    );
  } else if (process.platform === 'linux') {
    candidates.push(
      { channel: 'chrome', path: '/opt/google/chrome/chrome' },
      { channel: 'msedge', path: '/opt/microsoft/msedge/msedge' },
    );
  }
  for (const candidate of candidates) {
    if (await exists(candidate.path)) return { executablePath: candidate.path };
  }
  // Resolve the exact Playwright dependency used by the installed MCP server.
  const { createRequire } = await import('node:module');
  const require = createRequire(join(installation.directory, 'package.json'));
  const manifest = require.resolve('playwright/package.json');
  const pkg = JSON.parse(await readFile(manifest, 'utf8')) as Manifest;
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.playwright;
  if (!bin) throw Error('Playwright browser installer is missing');
  await mkdir(storage, { recursive: true });
  await run(installation.node, [join(dirname(manifest), bin), 'install', 'chromium'], storage);
  return {};
}
