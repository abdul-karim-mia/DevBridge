import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, stat } from 'node:fs/promises';
import { Workspace } from '../workspace';
const exec = promisify(execFile);
export type ProjectAction = 'test' | 'build' | 'lint' | 'typecheck' | 'dev';
export interface CommandPlan {
  executable: string;
  args: string[];
}
export async function detectProject(w: Workspace, cwd = '.') {
  const base = await w.resolve(cwd);
  if (!(await stat(base)).isDirectory()) throw Error('Working directory is not a directory');
  const prefix = cwd === '.' ? '' : cwd.replace(/[/\\]$/, '') + '/';
  async function file(name: string) {
    try {
      const target = await w.resolve(prefix + name);
      const info = await stat(target);
      if (!info.isFile()) return undefined;
      return name === 'package.json' && info.size < 262144 ? await readFile(target, 'utf8') : '';
    } catch {
      return undefined;
    }
  }
  const names = [
    'package.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'bun.lock',
    'bun.lockb',
    'package-lock.json',
    'Cargo.toml',
    'go.mod',
    'pyproject.toml',
    'pytest.ini',
    'pom.xml',
    'build.gradle',
    'build.gradle.kts',
    'gradlew',
    'gradlew.bat',
  ];
  const found = await Promise.all(names.map(async (n) => [n, await file(n)] as const));
  const markers = new Map(found.filter(([, v]) => v !== undefined));
  const plans: Partial<Record<ProjectAction, CommandPlan>> = {};
  const add = (action: ProjectAction, executable: string, args: string[]) => {
    plans[action] = { executable, args };
  };
  let kind = 'unknown',
    manager: string | undefined;
  if (markers.has('package.json')) {
    kind = 'node';
    let pkg: { packageManager?: unknown; scripts?: Record<string, unknown> } = {};
    try {
      pkg = JSON.parse(markers.get('package.json')!);
      if (!pkg || typeof pkg !== 'object') pkg = {};
    } catch {}
    const explicit = typeof pkg.packageManager === 'string' ? pkg.packageManager.split('@')[0] : '';
    manager = ['npm', 'pnpm', 'yarn', 'bun'].includes(explicit)
      ? explicit
      : markers.has('pnpm-lock.yaml')
        ? 'pnpm'
        : markers.has('yarn.lock')
          ? 'yarn'
          : markers.has('bun.lock') || markers.has('bun.lockb')
            ? 'bun'
            : 'npm';
    for (const action of ['test', 'build', 'lint', 'typecheck', 'dev'] as const) {
      const script =
        action === 'typecheck'
          ? ['typecheck', 'type-check', 'check:types'].find(
              (k) => typeof pkg.scripts?.[k] === 'string',
            )
          : typeof pkg.scripts?.[action] === 'string'
            ? action
            : undefined;
      if (script) add(action, manager, ['run', script]);
    }
  } else if (markers.has('Cargo.toml')) {
    kind = 'rust';
    manager = 'cargo';
    add('test', 'cargo', ['test']);
    add('build', 'cargo', ['build']);
    add('typecheck', 'cargo', ['check']);
  } else if (markers.has('go.mod')) {
    kind = 'go';
    manager = 'go';
    add('test', 'go', ['test', './...']);
    add('build', 'go', ['build', './...']);
    add('lint', 'go', ['vet', './...']);
  } else if (markers.has('pyproject.toml') || markers.has('pytest.ini')) {
    kind = 'python';
    manager = 'python';
    add('test', 'python', ['-m', 'pytest']);
  } else if (markers.has('pom.xml')) {
    kind = 'maven';
    manager = 'mvn';
    add('test', 'mvn', ['test']);
    add('build', 'mvn', ['package']);
  } else if (markers.has('build.gradle') || markers.has('build.gradle.kts')) {
    kind = 'gradle';
    manager = 'gradle';
    add('test', 'gradle', ['test']);
    add('build', 'gradle', ['build']);
  }
  return { kind, manager, markers: [...markers.keys()], plans };
}
/** No environment variable values or project-controlled PATH entries in this read-only report. */
export async function runtimeInfo() {
  const probes = [
    'git',
    'node',
    'npm',
    'pnpm',
    'yarn',
    'bun',
    'python',
    'python3',
    'cargo',
    'rustc',
    'go',
    'java',
    'mvn',
    'gradle',
    'docker',
    'pwsh',
  ];
  const versions = await Promise.all(
    probes.map(async (name) => {
      try {
        const { stdout, stderr } = await exec(
          name,
          [name === 'java' ? '-version' : name === 'go' ? 'version' : '--version'],
          {
            cwd: process.platform === 'win32' ? process.env.SystemRoot || 'C:\\Windows' : '/',
            timeout: 1800,
            maxBuffer: 4096,
            windowsHide: true,
            env: {
              PATH: process.env.PATH,
              Path: process.env.Path,
              SystemRoot: process.env.SystemRoot,
              LANG: 'C',
            },
          },
        );
        return [name, (stdout || stderr).trim().split(/\r?\n/)[0].slice(0, 160)];
      } catch {
        return [name, null];
      }
    }),
  );
  return {
    os: process.platform,
    arch: process.arch,
    extensionNode: process.version,
    runtimes: Object.fromEntries(versions),
  };
}
