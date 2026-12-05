import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// The universal distribution package is built on Windows x64, with the native guard embedded.
// Other hosts can build locally; ComputerUse is unavailable without a native guard.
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
// A Mac preview is deliberately local-only. The universal release verifier
// rejects this banner; normal macOS builds do not expose ComputerUse.
const macPreview = process.env.DEVBRIDGE_CUA_MAC_PREVIEW === '1';
let macGuardBase64 = '';
if (macPreview) {
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch))
    throw Error('Cua macOS preview requires a native macOS build host');
  const temporary = mkdtempSync(join(tmpdir(), 'devbridge-cua-mac-build-'));
  try {
    const output = join(temporary, 'cua-macos-guard');
    const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    execFileSync(
      '/usr/bin/xcrun',
      [
        'swiftc',
        '-parse-as-library',
        '-swift-version',
        '5',
        '-O',
        '-target',
        arch + '-apple-macos13.0',
        '-o',
        output,
        resolve('src/core/automation/cua-macos-guard.swift'),
      ],
      { stdio: 'inherit' },
    );
    // Local development signature, not a distribution/notarization claim.
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', output], { stdio: 'inherit' });
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', output], { stdio: 'inherit' });
    macGuardBase64 = readFileSync(output).toString('base64');
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
await build({
  define: {
    __DEVBRIDGE_CUA_GUARD__: JSON.stringify(guardBase64),
    __DEVBRIDGE_CUA_MAC_GUARD__: JSON.stringify(macGuardBase64),
  },
  banner: {
    js: macGuardBase64
      ? '/* DevBridge local macOS Cua preview: background-only */'
      : guardBase64
        ? '/* DevBridge universal build: compiled Cua guard included */'
        : '/* DevBridge local build: ComputerUse unavailable */',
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
