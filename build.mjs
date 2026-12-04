import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// The universal distribution package is built on Windows x64, with the native guard embedded.
// Other hosts can build locally with the existing Zavora backend, without a Windows compiler.
const embedCuaGuard = process.platform === 'win32' && process.arch === 'x64';
let guardBase64 = '';
if (embedCuaGuard) {
  const temporary = mkdtempSync(join(tmpdir(), 'devbridge-cua-build-'));
  try {
    const output = join(temporary, 'cua-guard.exe');
    const compiler = join(
      process.env.SystemRoot || 'C:\\Windows',
      'Microsoft.NET',
      'Framework64',
      'v4.0.30319',
      'csc.exe',
    );
    execFileSync(
      compiler,
      [
        '/nologo',
        '/target:winexe',
        '/platform:x64',
        '/optimize+',
        `/out:${output}`,
        '/reference:System.Windows.Forms.dll',
        '/reference:System.Drawing.dll',
        '/reference:System.Web.Extensions.dll',
        resolve('src/core/automation/cua-guard.cs'),
      ],
      { stdio: 'inherit', windowsHide: true },
    );
    guardBase64 = readFileSync(output).toString('base64');
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
await build({
  define: {
    __DEVBRIDGE_CUA_GUARD__: JSON.stringify(guardBase64),
  },
  banner: {
    js: guardBase64
      ? '/* DevBridge universal build: compiled Cua guard included */'
      : '/* DevBridge local build: Zavora backend */',
  },
  entryPoints: ['src/extension.ts'],
  outfile: 'dist/extension.cjs',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['vscode'],
  minify: true,
  legalComments: 'linked',
});
await build({
  entryPoints: ['src/ui/client.ts'],
  outfile: 'dist/sidebar.js',
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'iife',
  minify: true,
  legalComments: 'none',
});
