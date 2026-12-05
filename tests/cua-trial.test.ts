import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import {
  parseDeviceGrants,
  serializePersistedAgent,
  parsePersistedAgents,
  issueAgent,
  presets,
} from '../src/policy';
import { join } from 'node:path';
import {
  AutomationManager,
  automationOperations,
  permittedUpstreamTool,
  computerGrantProvider,
} from '../src/core/automation/manager';
import {
  normalizeCuaArgs,
  cuaForeground,
  cuaEnvironment,
  cuaPolicy,
  cuaSchema,
  cuaOperations,
  cuaEnabled,
  cuaSupportedPlatform,
  selectCuaProvider,
  verifyCuaArchive,
  sameCuaPath,
  canonicalCuaDirectory,
} from '../src/core/automation/cua-provider';
import { CuaRuntime, constrainSnapshot, assertCuaTarget } from '../src/core/automation/cua-runtime';
import type { CuaOperatorControl, CuaOperatorState } from '../src/core/automation/cua-operator';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

test('Cua path checks tolerate Windows casing but reject relocated paths', async () => {
  assert.equal(
    sameCuaPath('c:\\Users\\Abdul\\cua-driver', 'C:\\Users\\Abdul\\cua-driver', 'win32'),
    true,
  );
  assert.equal(
    sameCuaPath('C:\\Users\\Abdul\\cua-driver', 'D:\\Users\\Abdul\\cua-driver', 'win32'),
    false,
  );
  assert.equal(sameCuaPath('/tmp/Cua', '/tmp/cua', 'linux'), false);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cua-path-')));
  try {
    const target = join(root, 'target');
    const nested = join(target, 'nested');
    const link = join(root, 'redirected');
    await mkdir(nested, { recursive: true });
    assert.equal(await canonicalCuaDirectory(nested), await realpath(nested));
    await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(canonicalCuaDirectory(link), /relocated/);
    await assert.rejects(canonicalCuaDirectory(join(link, 'nested')), /relocated/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Cua provider requires an embedded guard and supported platform; native policy is allowlisted', async () => {
  assert.equal(cuaEnabled, false); // Source-only tests do not embed a compiled guard.
  assert.equal(selectCuaProvider(true, 'win32', 'x64'), true);
  assert.equal(selectCuaProvider(false, 'win32', 'x64'), false);
  assert.equal(selectCuaProvider(true, 'win32', 'arm64'), false);
  assert.equal(selectCuaProvider(true, 'linux', 'x64'), false);
  assert.equal(selectCuaProvider(true, 'darwin', 'arm64'), false);
  assert.equal(cuaSupportedPlatform('win32', 'x64'), true);
  assert.equal(cuaSupportedPlatform('linux', 'x64'), false);
  assert.equal(cuaSupportedPlatform('darwin', 'arm64'), false);
  assert.deepEqual(automationOperations('computer'), cuaOperations);
  assert.deepEqual(cuaOperations, [
    'list_apps',
    'list_windows',
    'check_permissions',
    'get_screen_size',
    'get_cursor_position',
    'get_window_state',
    'click',
    'type_text',
    'set_value',
    'press_key',
    'scroll',
  ]);
  assert.equal(permittedUpstreamTool('computer', 'screenshot'), false);
  for (const tool of [
    'run_script',
    'run_steps',
    'browser_prepare',
    'get_config',
    'set_config',
    'kill_app',
    'get_desktop_state',
    'launch_app',
    'clipboard_read',
    'drag',
  ]) {
    assert.equal(permittedUpstreamTool('computer', tool), false);
    assert.ok(!cuaPolicy().includes('    - ' + tool + '\n'));
  }
  assert.ok(cuaPolicy().includes('    - get_window_state\n'));
  for (const op of cuaOperations) assert.equal(cuaSchema(op).additionalProperties, false);
  await assert.rejects(verifyCuaArchive(Buffer.from('unverified')), /checksum/);
});
test('Cua strict arguments refuse desktop scope, foreign target override, file output and stale tokens', () => {
  const target = { pid: 42, window_id: 84 };
  assert.equal(normalizeCuaArgs('click', { ...target, x: 1, y: 2 }).delivery_mode, 'background');
  assert.equal(normalizeCuaArgs('get_window_state', target).tree_format, 'markdown');
  assert.equal(cuaForeground('click', { delivery_mode: 'foreground' }), true);
  for (const extra of [
    { scope: 'desktop' },
    { target: { kind: 'desktop', display_id: 'primary' } },
    { session: 'other' },
    { force: true },
    { delivery_mode: 'auto' },
    { x: -1 },
    { element_token: 's1:2' },
  ]) {
    assert.throws(
      () => normalizeCuaArgs('click', { ...target, x: 1, y: 2, ...extra }),
      /Invalid Cua/,
    );
  }
  assert.throws(() => normalizeCuaArgs('click', { element_token: 's1:2' }), /Invalid Cua/);
  assert.throws(() => normalizeCuaArgs('check_permissions', { prompt: true }), /Invalid Cua/);
  assert.throws(
    () =>
      normalizeCuaArgs('get_window_state', { ...target, screenshot_out_file: 'C:\\outside.png' }),
    /Invalid Cua/,
  );
  assert.throws(
    () =>
      normalizeCuaArgs('get_window_state', {
        ...target,
        include_screenshot: false,
        include_accessibility_tree: false,
      }),
    /Invalid Cua/,
  );
  assert.throws(() => normalizeCuaArgs('type_text', { ...target, text: 'hello' }), /Invalid Cua/);
  assert.throws(
    () => normalizeCuaArgs('set_value', { ...target, value: 'x', element_token: 'garbage' }),
    /Invalid Cua/,
  );
  assert.throws(
    () => constrainSnapshot({ ...target, x: 1, y: 2 }, undefined),
    /Read get_window_state/,
  );
  const snapshot = {
    id: 'db0000000000000001_s1',
    nativeId: 's1',
    revision: 12,
    width: 100,
    height: 100,
  };
  assert.equal(
    constrainSnapshot({ ...target, element_token: snapshot.id + ':3' }, snapshot).element_token,
    's1:3',
  );
  assert.throws(
    () => constrainSnapshot({ ...target, element_token: 'db0000000000000002_s1:3' }, snapshot),
    /Stale or foreign/,
  );
  assert.equal(
    constrainSnapshot({ ...target, element_token: snapshot.id + ':3' }, snapshot).ui_tree_revision,
    12,
  );
  assert.throws(
    () => constrainSnapshot({ ...target, element_token: 's2:3' }, snapshot),
    /Stale or foreign/,
  );
  assert.throws(
    () =>
      constrainSnapshot(
        { ...target, element_token: snapshot.id + ':3', ui_tree_revision: 11 },
        snapshot,
      ),
    /Stale or foreign/,
  );
  assert.throws(
    () => constrainSnapshot({ ...target, x: 100, y: 1 }, snapshot),
    /current screenshot/,
  );
});
test('operator and agent host targets fail closed', () => {
  assert.throws(
    () => assertCuaTarget({ pid: 10, window_id: 1, app_name: 'powershell.exe' }, [10]),
    /protected/,
  );
  for (const name of [
    'Code.exe',
    'Visual Studio Code',
    'C:\\Apps\\Code - Insiders.exe',
    'ChatGPT.exe',
    'cua-driver.exe',
    'Visual Studio Code.app',
    'Code Helper (Plugin)',
    'System Settings',
    'System Preferences',
    'Keychain Access',
    'Passwords',
    'com.microsoft.VSCode',
    'com.apple.systempreferences',
    'com.apple.keychainaccess',
    'com.1password.1password',
  ])
    assert.throws(
      () => assertCuaTarget({ pid: 11, window_id: 1, app_name: name }, [10]),
      /protected/,
    );
  assert.doesNotThrow(() =>
    assertCuaTarget({ pid: 11, window_id: 1, app_name: 'Notepad.exe' }, [10]),
  );
  assert.throws(
    () =>
      assertCuaTarget(
        {
          pid: 11,
          window_id: 1,
          app_name: 'Localized name',
          bundle_id: 'com.apple.systempreferences',
        },
        [10],
      ),
    /protected/,
  );
});

test('Cua runtime refuses both the owned daemon and transport proxy before upstream access', async () => {
  const state: CuaOperatorState = {
    guardPid: 1001,
    driverPid: 1002,
    hwnd: 1003,
    mode: 'running',
    epoch: 3,
    seq: 1,
    visible: true,
    hotkey: true,
    affinity: true,
    at: Date.now(),
    error: '',
    rect: [0, 0, 20, 20],
  };
  let finished = 0;
  const guard: CuaOperatorControl = {
    directory: 'fixture',
    running: () => state,
    transitioned: () => false,
    attach: async () => state,
    begin: async () => state,
    finish: () => {
      finished++;
    },
    stop: () => assert.fail('protected target must be rejected before dispatch'),
    dispose: async () => true,
  };
  const client = {
    callTool: () => assert.fail('protected process must not reach upstream'),
  } as unknown as Client;
  const runtime = new CuaRuntime(client, guard, 1002, 3, 1004);
  for (const pid of [1001, 1002, 1004]) {
    await assert.rejects(runtime.call('get_window_state', { pid, window_id: 900 }), /protected/);
  }
  assert.equal(finished, 3);
});
test('Cua grants persist only for the same provider after clean shutdown', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cua-grants-'));
  const m = new AutomationManager(
    root,
    () => {},
    () => true,
    () => undefined,
    true,
  );
  const legacy = new AutomationManager(
    root,
    () => {},
    () => true,
    () => undefined,
    false,
  );
  const grant = {
    rule: 'allow' as const,
    overrides: { click: 'block' as const },
    provider: computerGrantProvider(false),
  };
  try {
    assert.deepEqual(
      parseDeviceGrants(JSON.parse(JSON.stringify({ computer: grant }))).computer,
      grant,
    );
    assert.throws(
      () => legacy.restoreGrant('computer', 'agent', grant),
      /no validated native operator guard/,
    );
    assert.equal(
      parseDeviceGrants({ computer: { ...grant, provider: 'unknown' } }).computer,
      undefined,
    );
    const { agent } = issueAgent('test', presets.Developer, 1, {
      ['a'.repeat(24)]: { generation: 'test', rules: presets.Developer },
    });
    agent.deviceGrants = { computer: grant };
    const saved = serializePersistedAgent(agent);
    assert.equal(Object.hasOwn(saved.deviceGrants!, 'computer'), false);
    assert.deepEqual(
      parsePersistedAgents(JSON.parse(JSON.stringify([saved])))[0].deviceGrants?.computer,
      grant,
    );
    assert.equal(parseDeviceGrants({ computer: grant, cuaComputer: grant }).computer, undefined);
    assert.equal(
      parseDeviceGrants({ computer: { ...grant, provider: 'zavora' } }).computer,
      undefined,
    );
    assert.equal(
      parseDeviceGrants({ computer: { rule: 'allow', overrides: {} } }).computer,
      undefined,
    );
    if (!cuaSupportedPlatform()) return;
    const fake = m as unknown as { session: () => Promise<unknown> };
    fake.session = async () => {
      assert.fail('restore must not launch');
    };
    m.restoreGrant('computer', 'agent', grant);
    assert.equal(m.permission('computer', 'agent'), 'allow');
    assert.equal(m.operationPermission('computer', 'agent', 'click'), 'block');
    await m.revoke('computer', 'agent');
    const dir = join(root, 'sessions', 'computer', 'agent');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'authorization-armed'), '1');
    assert.throws(() => m.restoreGrant('computer', 'agent', grant), /fresh local authorization/);
    assert.equal(m.permission('computer', 'agent'), 'block');
    const first = '12345678-1234-4234-8234-123456789abc';
    const second = '87654321-1234-4234-8234-123456789abc';
    await writeFile(join(dir, 'authorization-armed'), first);
    await writeFile(join(dir, 'authorization-clean'), second);
    assert.throws(() => m.restoreGrant('computer', 'agent', grant), /fresh local authorization/);
    // Native receipt survives even when the extension host never removes the armed marker.
    await writeFile(join(dir, 'authorization-clean'), first);
    m.restoreGrant('computer', 'agent', grant);
    assert.equal(m.permission('computer', 'agent'), 'allow');
    await m.revoke('computer', 'agent');
    await writeFile(join(dir, 'authorization-armed'), second);
    assert.throws(() => m.restoreGrant('computer', 'agent', grant), /fresh local authorization/);
  } finally {
    await m.dispose();
    await legacy.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('legacy grants cannot authorize Cua; foreground cannot inherit Allow or Turbo', async () => {
  const m = new AutomationManager(
    join(tmpdir(), 'devbridge-cua-permission-test'),
    () => {},
    () => true,
    () => undefined,
    true,
  );
  assert.throws(
    () => m.restoreGrant('computer', 'agent', { rule: 'allow', overrides: {} }),
    /fresh local authorization/,
  );
  if (!cuaSupportedPlatform()) return;
  const fake = m as unknown as { session: () => Promise<unknown> };
  fake.session = async () => ({});
  try {
    await m.enable('computer', 'agent');
    m.setPermission('computer', 'agent', 'inherit');
    assert.equal(
      m.operationPermission('computer', 'agent', 'click', { delivery_mode: 'background' }),
      'allow',
    );
    assert.equal(
      m.operationPermission('computer', 'agent', 'click', { delivery_mode: 'foreground' }),
      'ask',
    );
    m.setOperationPermission('computer', 'agent', 'click', 'allow');
    assert.equal(
      m.operationPermission('computer', 'agent', 'click', { delivery_mode: 'foreground' }),
      'ask',
    );
    m.setOperationPermission('computer', 'agent', 'click', 'block');
    assert.equal(
      m.operationPermission('computer', 'agent', 'click', { delivery_mode: 'foreground' }),
      'block',
    );
    assert.equal(m.operationPermission('computer', 'agent', 'run_script'), 'block');
    await assert.rejects(
      m.call('computer', 'agent', 'click', { pid: 42, window_id: 84, x: 1, y: 2 }, async () => {
        assert.fail('deny must not prompt');
        return true;
      }),
      /not permitted/,
    );
    m.setOperationPermission('computer', 'agent', 'click', 'allow');
    await assert.rejects(
      m.call('computer', 'agent', 'click', { scope: 'desktop', x: 1, y: 2 }, async () => {
        assert.fail('invalid arguments must not prompt');
        return true;
      }),
      /Invalid Cua/,
    );
    await assert.rejects(
      m.call(
        'computer',
        'agent',
        'click',
        { pid: 42, window_id: 84, x: 1, y: 2, delivery_mode: 'foreground' },
        async () => false,
      ),
      /denied/,
    );
  } finally {
    await m.dispose();
  }
});
test('Cua child environment is private and telemetry disabled', () => {
  const home = join(tmpdir(), 'devbridge-cua-home'),
    policy = join(home, 'policy.yaml');
  const env = cuaEnvironment({ HOME: 'old', USERPROFILE: 'old', PATH: 'system' }, home, policy);
  assert.equal(env.HOME, home);
  assert.equal(env.USERPROFILE, home);
  assert.equal(env.CUA_DRIVER_PERMISSION_MODE, 'standard');
  assert.equal(env.CUA_DRIVER_POLICY_FILE, policy);
  assert.equal(env.DO_NOT_TRACK, '1');
  assert.equal(env.PATH, 'system');
});
