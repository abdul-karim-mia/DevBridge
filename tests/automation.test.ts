import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { issueAgent, parsePersistedAgents, presets } from '../src/policy';
import { EngineInstaller, enginePackages, type Command } from '../src/core/automation/installer';
import {
  AutomationManager,
  permittedUpstreamTool,
  sidecarEnvironment,
} from '../src/core/automation/manager';

test('managed install is pinned, deduplicated, and reused', async () => {
  const storage = await mkdtemp(join(tmpdir(), 'devbridge-automation-test-'));
  let installs = 0;
  const run: Command = async (_file, args, cwd) => {
    if (args.includes('root')) return join(storage, 'no-global');
    assert.ok(args.includes('--ignore-scripts'));
    assert.ok(args.includes('--include=optional'));
    assert.ok(args.includes('@playwright/mcp@' + enginePackages.browser.version));
    installs++;
    const dir = join(cwd, 'node_modules', '@playwright', 'mcp');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({
        name: '@playwright/mcp',
        version: enginePackages.browser.version,
        bin: { 'playwright-mcp': 'cli.js' },
      }),
    );
    await writeFile(join(dir, 'cli.js'), '');
    return '';
  };
  try {
    const installer = new EngineInstaller(storage, run, async () => ({
      node: 'node',
      npm: 'npm-cli.js',
    }));
    const [a, b] = await Promise.all([installer.ensure('browser'), installer.ensure('browser')]);
    assert.deepEqual(a, b);
    assert.equal(a.source, 'managed');
    assert.equal((await installer.ensure('browser')).entry, a.entry);
    assert.equal(installs, 1);
  } finally {
    await rm(storage, { recursive: true, force: true });
  }
});
test('compatible global package is reused without installing', async () => {
  const storage = await mkdtemp(join(tmpdir(), 'devbridge-automation-test-'));
  try {
    const global = join(storage, 'global');
    const dir = join(global, '@playwright', 'mcp');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({
        name: enginePackages.browser.name,
        version: enginePackages.browser.version,
        bin: { 'playwright-mcp': 'launch.js' },
      }),
    );
    await writeFile(join(dir, 'launch.js'), '');
    const run: Command = async (_file, args) => {
      assert.ok(args.includes('root'), 'must not install');
      return global;
    };
    const installer = new EngineInstaller(storage, run, async () => ({
      node: 'node',
      npm: 'npm-cli.js',
    }));
    assert.equal((await installer.ensure('browser')).source, 'global');
  } finally {
    await rm(storage, { recursive: true, force: true });
  }
});
test('unsupported source build never installs a computer npm engine or enables desktop access', async () => {
  const storage = await mkdtemp(join(tmpdir(), 'devbridge-no-computer-'));
  try {
    const installer = new EngineInstaller(
      storage,
      async () => {
        assert.fail('ComputerUse must never invoke npm');
      },
      async () => {
        assert.fail('ComputerUse must never resolve Node/npm');
      },
    );
    await assert.rejects(installer.ensure('computer'), /no validated native Cua guard/);
    const manager = new AutomationManager(storage);
    await assert.rejects(manager.enable('computer', 'agent'), /no validated native operator guard/);
    assert.equal(manager.isEnabled('computer', 'agent'), false);
    await manager.dispose();
  } finally {
    await rm(storage, { recursive: true, force: true });
  }
});
test('automation is disabled by default and denied before launching', async () => {
  const manager = new AutomationManager(join(tmpdir(), 'devbridge-automation-disabled'));
  let approvals = 0;
  await assert.rejects(
    manager.call(
      'browser',
      'agent-a',
      'browser_navigate',
      { url: 'https://example.com' },
      async () => {
        approvals++;
        return true;
      },
    ),
    /not enabled/,
  );
  await assert.rejects(manager.list('computer', 'agent-a'), /not enabled/);
  assert.equal(approvals, 0);
  await manager.dispose();
});
test('device rules inherit, isolate agents, and fail closed after revocation', async () => {
  const manager = new AutomationManager(join(tmpdir(), 'devbridge-device-rules'));
  // Stub only the sidecar session setup; the real permission manager is exercised.
  const fake = manager as unknown as { session: (...args: unknown[]) => Promise<unknown> };
  fake.session = async () => ({});
  await manager.enable('browser', 'agent-a');
  await manager.enable('browser', 'agent-b');
  assert.equal(manager.operationPermission('browser', 'agent-a', 'browser_click'), 'ask');
  manager.setPermission('browser', 'agent-a', 'allow');
  manager.setOperationPermission('browser', 'agent-a', 'browser_click', 'block');
  assert.equal(manager.operationPermission('browser', 'agent-a', 'browser_click'), 'block');
  assert.equal(manager.operationPermission('browser', 'agent-b', 'browser_click'), 'ask');
  assert.equal(manager.operationPermission('browser', 'agent-a', 'browser_navigate'), 'allow');
  await assert.rejects(
    manager.call('browser', 'agent-a', 'browser_click', {}, async () => {
      assert.fail('Denied operation must not request approval');
      return true;
    }),
    /not permitted/,
  );
  manager.setOperationPermission('browser', 'agent-a', 'browser_click', 'inherit');
  assert.equal(manager.operationPermission('browser', 'agent-a', 'browser_click'), 'allow');
  manager.setOperationPermission('browser', 'agent-a', 'browser_click', 'ask');
  manager.resetOperationPermissions('browser', 'agent-a');
  assert.equal(manager.operationPermission('browser', 'agent-a', 'browser_click'), 'allow');
  assert.throws(
    () => manager.setOperationPermission('browser', 'agent-a', 'browser_file_upload', 'allow'),
    /Unknown/,
  );
  await manager.revoke('browser', 'agent-a');
  assert.equal(manager.operationPermission('browser', 'agent-a', 'browser_click'), 'block');
  assert.throws(
    () => manager.setOperationPermission('browser', 'agent-a', 'browser_click', 'allow'),
    /not enabled/,
  );
  await manager.dispose();
});
test('explicitly authorized device tools can inherit Turbo without bypassing denies', async () => {
  let turbo = true;
  const manager = new AutomationManager(
    join(tmpdir(), 'devbridge-device-inherit'),
    () => {},
    (id) => id === 'agent-a' && turbo,
  );
  const fake = manager as unknown as { session: (...args: unknown[]) => Promise<unknown> };
  fake.session = async () => ({});
  for (const engine of ['browser'] as const) {
    assert.equal(manager.permission(engine, 'agent-a'), 'block');
    await manager.enable(engine, 'agent-a');
    assert.equal(manager.permission(engine, 'agent-a'), 'ask');
    manager.setPermission(engine, 'agent-a', 'inherit');
    assert.equal(manager.permissionRule(engine, 'agent-a'), 'inherit');
    assert.equal(manager.permission(engine, 'agent-a'), 'allow');
    turbo = false;
    assert.equal(manager.permission(engine, 'agent-a'), 'ask');
    turbo = true;
    manager.setPermission(engine, 'agent-a', 'ask');
    assert.equal(manager.permission(engine, 'agent-a'), 'ask');
    await manager.revoke(engine, 'agent-a');
    assert.equal(manager.permission(engine, 'agent-a'), 'block');
  }
  await manager.dispose();
});
test('saved device grants survive credential serialization and lazy manager restoration', async () => {
  const root = 'a'.repeat(24);
  const { agent } = issueAgent('test', presets.Developer, 1, {
    [root]: { generation: 'test', rules: presets.Developer },
  });
  agent.deviceGrants = {
    browser: { rule: 'inherit', overrides: { browser_click: 'block' } },
  };
  const [restored] = parsePersistedAgents(JSON.parse(JSON.stringify([agent])));
  assert.deepEqual(restored.deviceGrants, agent.deviceGrants);
  const manager = new AutomationManager(
    join(tmpdir(), 'devbridge-persistence-test'),
    () => {},
    () => true,
  );
  const fake = manager as unknown as { session: (...args: unknown[]) => Promise<unknown> };
  fake.session = async () => {
    assert.fail('Restoration must not launch a sidecar');
  };
  for (const engine of ['browser'] as const)
    manager.restoreGrant(engine, restored.id, restored.deviceGrants![engine]!);
  assert.equal(manager.permission('browser', restored.id), 'allow');
  assert.equal(manager.operationPermission('browser', restored.id, 'browser_click'), 'block');
  assert.equal(manager.permission('computer', restored.id), 'block');
  assert.throws(
    () => manager.restoreGrant('computer', 'other-agent', { rule: 'allow', overrides: {} }),
    /fresh local authorization/,
  );
  assert.throws(
    () =>
      manager.restoreGrant('browser', 'other-agent', {
        rule: 'allow',
        overrides: { unknown_tool: 'allow' },
      }),
    /Invalid/,
  );
  await manager.dispose();
  assert.equal(manager.permission('browser', restored.id), 'block');
  assert.equal(parsePersistedAgents([{ ...agent, expires: 0 }]).length, 0);
  const [invalid] = parsePersistedAgents([
    {
      ...agent,
      deviceGrants: { browser: { rule: 'allow', overrides: { browser_click: 'invalid' } } },
    },
  ]);
  assert.equal(invalid.deviceGrants, undefined);
});
test('unreviewed and unsafe tool names are blocked', () => {
  assert.equal(permittedUpstreamTool('browser', 'browser_navigate'), true);
  assert.equal(permittedUpstreamTool('browser', 'browser_run_code_unsafe'), false);
  assert.equal(permittedUpstreamTool('browser', 'browser_file_upload'), false);
  assert.equal(permittedUpstreamTool('computer', 'run_steps'), false);
  assert.equal(permittedUpstreamTool('computer', 'execute_script'), false);
});
test('sidecar environment does not forward credentials or arbitrary overrides', () => {
  const old = process.env.OPENAI_API_KEY;
  const previous = process.env.PLAYWRIGHT_MCP_PORT;
  process.env.OPENAI_API_KEY = 'not-forwarded';
  process.env.PLAYWRIGHT_MCP_PORT = '9999';
  try {
    const env = sidecarEnvironment();
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.PLAYWRIGHT_MCP_PORT, undefined);
  } finally {
    if (old === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = old;
    if (previous === undefined) delete process.env.PLAYWRIGHT_MCP_PORT;
    else process.env.PLAYWRIGHT_MCP_PORT = previous;
  }
});
