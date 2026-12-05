// Do not inherit the extension host's Electron-as-Node mode in the isolated VS Code test.
delete process.env.ELECTRON_RUN_AS_NODE;
delete process.env.VSCODE_IPC_HOOK_CLI;
const { runTests } = require('@vscode/test-electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'devbridge-host-'));
  try {
    const workspace = path.join(root, 'workspace');
    await fs.mkdir(workspace);
    await runTests({
      extensionDevelopmentPath: path.resolve(__dirname, '..'),
      extensionTestsPath: path.resolve(
        __dirname,
        process.env.DEVBRIDGE_STARTUP_BENCHMARK === '1' ? 'startup.cjs' : 'host.cjs',
      ),
      ...(process.argv[2]
        ? { vscodeExecutablePath: process.argv[2] }
        : { version: process.env.VSCODE_TEST_VERSION || 'stable' }),
      launchArgs: [
        workspace,
        '--user-data-dir',
        path.join(root, 'data'),
        '--extensions-dir',
        path.join(root, 'extensions'),
        '--disable-extensions',
        '--disable-workspace-trust',
        '--skip-welcome',
        '--skip-release-notes',
      ],
    });
  } finally {
    await fs
      .rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      .catch(() => {});
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
