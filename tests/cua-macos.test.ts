import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, lstat, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import {
  createMacCuaSocketRoot,
  macCuaEnvironment,
  macCuaProxyArgs,
  macCuaSocket,
} from '../src/core/automation/cua-macos';
import {
  cuaMacPreview,
  cuaSupportedPlatform,
  cuaVersion,
  selectCuaProvider,
} from '../src/core/automation/cua-provider';
import {
  computerGrantProvider,
  cuaInputPermission,
  deviceGrantMatches,
} from '../src/core/automation/manager';
import { parseDeviceGrants } from '../src/policy';
import { CuaRuntime } from '../src/core/automation/cua-runtime';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { CuaOperatorControl, CuaOperatorState } from '../src/core/automation/cua-operator';

test('native Mac preview must be explicitly compiled and has separate local grants', () => {
  assert.equal(cuaMacPreview, false);
  assert.equal(cuaSupportedPlatform('darwin', 'arm64'), false);
  assert.equal(selectCuaProvider(true, 'darwin', 'arm64'), false);
  assert.equal(selectCuaProvider(false, 'darwin', 'arm64', true), true);
  assert.equal(selectCuaProvider(false, 'darwin', 'x64', true), true);
  assert.equal(selectCuaProvider(false, 'linux', 'arm64', true), false);
  assert.equal(selectCuaProvider(false, 'win32', 'x64', true), false);
  const stable = { rule: 'allow' as const, overrides: {}, provider: 'cua-' + cuaVersion };
  const preview = { ...stable, provider: computerGrantProvider(true) };
  assert.deepEqual(parseDeviceGrants({ cuaComputer: preview }).computer, preview);
  assert.equal(deviceGrantMatches('computer', stable, true), false);
  assert.equal(deviceGrantMatches('computer', preview, false), false);
  assert.equal(deviceGrantMatches('computer', preview, true), true);
  for (const name of ['click', 'set_value', 'press_key', 'type_text', 'scroll']) {
    assert.equal(cuaInputPermission('allow', name, {}, true), 'allow');
    assert.equal(cuaInputPermission('ask', name, {}, true), 'ask');
    assert.equal(cuaInputPermission('allow', name, { delivery_mode: 'foreground' }, true), 'block');
    assert.equal(cuaInputPermission('ask', name, { delivery_mode: 'foreground' }, true), 'block');
    assert.equal(cuaInputPermission('block', name, {}, true), 'block');
    assert.equal(cuaInputPermission('allow', name, {}, false), 'allow');
    assert.equal(cuaInputPermission('allow', name, { delivery_mode: 'foreground' }, false), 'ask');
  }
  assert.equal(cuaInputPermission('allow', 'get_window_state', {}, true), 'allow');
});

test('Mac daemon environment does not inherit unsafe upstream configuration or parent liveness on proxy', () => {
  const home = join(tmpdir(), 'home');
  const policy = join(tmpdir(), 'policy');
  const env = macCuaEnvironment(
    {
      PATH: 'fixture',
      CUA_DRIVER_PERMISSION_MODE: 'unrestricted',
      CUA_DRIVER_DANGEROUSLY_BYPASS_APPROVALS: '1',
      CUA_DRIVER_PARENT_LIVENESS_STDIN: '1',
      CUA_DRIVER_DISABLE_SCREENCAPTURE: '0',
      CUA_DRIVER_RS_MCP_HTTP_PORT: '12345',
      CUA_DRIVER_HOST_BUNDLE_ID: 'untrusted',
    },
    home,
    policy,
  );
  assert.equal(env.PATH, 'fixture');
  assert.equal(env.HOME, home);
  assert.equal(env.CUA_DRIVER_PERMISSION_MODE, 'standard');
  assert.equal(env.CUA_DRIVER_POLICY_FILE, policy);
  assert.equal(env.CUA_DRIVER_EMBEDDED, '1');
  assert.equal(env.CUA_DRIVER_DISABLE_SCREENCAPTURE, '1');
  assert.equal(env.DO_NOT_TRACK, '1');
  for (const key of [
    'CUA_DRIVER_DANGEROUSLY_BYPASS_APPROVALS',
    'CUA_DRIVER_PARENT_LIVENESS_STDIN',
    'CUA_DRIVER_RS_MCP_HTTP_PORT',
    'CUA_DRIVER_HOST_BUNDLE_ID',
  ])
    assert.equal(env[key], undefined);
});

test('private Mac socket generation rejects invalid and overlong paths', () => {
  const root = join(tmpdir(), 'dbc');
  // Windows test temp directories can be long; validate using the short root
  // appropriate to the current platform.
  const short = process.platform === 'win32' ? 'C:\\dbc' : '/tmp/dbc';
  assert.equal(macCuaSocket(short, 0), join(short, 'g0.sock'));
  assert.notEqual(macCuaSocket(short, 1), macCuaSocket(short, 0));
  for (const value of [-1, NaN, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => macCuaSocket(short, value), /generation/);
  assert.throws(() => macCuaSocket('relative', 0), /generation/);
  assert.throws(() => macCuaSocket(join(root, 'x'.repeat(100)), 0), /too long/);
});

test(
  'Mac private socket validation rejects files, links and broad permissions',
  { skip: process.platform === 'win32' },
  async () => {
    const parent = await realpath(
      await mkdtemp(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'dbm-')),
    );
    const root = await createMacCuaSocketRoot(parent);
    const socket = macCuaSocket(root, 0);
    const server = createServer((connection) => connection.end());
    try {
      assert.equal((await lstat(root)).mode & 0o077, 0);
      await writeFile(socket, 'not a socket');
      await assert.rejects(macCuaProxyArgs(root, 0), /private socket/);
      await rm(socket);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(socket, resolve);
      });
      await chmod(socket, 0o600);
      assert.deepEqual(await macCuaProxyArgs(root, 0), ['mcp', '--embedded', '--socket', socket]);
      await chmod(socket, 0o666);
      await assert.rejects(macCuaProxyArgs(root, 0), /private socket/);
      await chmod(socket, 0o600);
      await chmod(root, 0o755);
      await assert.rejects(macCuaProxyArgs(root, 0), /private socket/);
      await chmod(root, 0o700);
      const alias = join(parent, 'alias');
      await symlink(root, alias);
      await assert.rejects(macCuaProxyArgs(alias, 0), /private socket/);
      await symlink(socket, macCuaSocket(root, 1));
      await assert.rejects(macCuaProxyArgs(root, 1), /private socket/);
    } finally {
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(parent, { recursive: true, force: true });
    }
  },
);

test('embedded value updates retain host background approval and omit unsupported native delivery argument', async () => {
  const state: CuaOperatorState = {
    guardPid: 1001,
    driverPid: 1002,
    hwnd: 1003,
    mode: 'running',
    epoch: 0,
    seq: 1,
    visible: true,
    hotkey: true,
    affinity: true,
    at: Date.now(),
    error: '',
    rect: [0, 0, 20, 20],
  };
  const operations: string[] = [];
  const guard: CuaOperatorControl = {
    directory: 'fixture',
    running: () => state,
    transitioned: () => false,
    attach: async () => state,
    begin: async (operation, delivery) => {
      operations.push(operation + ':' + delivery);
      return state;
    },
    finish: () => {},
    stop: () => assert.fail('confirmed dispatch should not stop the operator'),
    dispose: async () => true,
  };
  const client = {
    callTool: async ({
      name,
      arguments: args,
    }: {
      name: string;
      arguments: Record<string, unknown>;
    }) => {
      if (name === 'list_windows')
        return {
          content: [],
          structuredContent: { windows: [{ pid: 1005, window_id: 1006, app_name: 'Fixture' }] },
        };
      if (name === 'get_window_state')
        return {
          content: [],
          structuredContent: { snapshot_id: 's00000001', ui_tree_revision: 1 },
        };
      assert.equal(name, 'set_value');
      assert.deepEqual(args, {
        pid: 1005,
        window_id: 1006,
        element_token: 's00000001:1',
        ui_tree_revision: 1,
        value: 'fixture',
      });
      return { content: [] };
    },
  } as unknown as Client;
  const runtime = new CuaRuntime(client, guard, 1002, 0, 1004);
  const observed = await runtime.call('get_window_state', { pid: 1005, window_id: 1006 });
  const raw = {
    pid: 1005,
    window_id: 1006,
    element_token:
      String((observed.structuredContent as { snapshot_id: string }).snapshot_id) + ':1',
    value: 'fixture',
  };
  await assert.rejects(
    runtime.call('set_value', { ...raw, delivery_mode: 'foreground' }),
    /only permits background/,
  );
  await runtime.call('set_value', raw);
  assert.deepEqual(operations, ['get_window_state:observation', 'set_value:background']);
  await assert.rejects(runtime.call('set_value', raw), /Read get_window_state/);
});

test('unexpected loss of an embedded proxy stops the operator, local epoch changes do not', () => {
  const state: CuaOperatorState = {
    guardPid: 1001,
    driverPid: 1002,
    hwnd: 1003,
    mode: 'running',
    epoch: 0,
    seq: 1,
    visible: true,
    hotkey: true,
    affinity: true,
    at: Date.now(),
    error: '',
    rect: [0, 0, 20, 20],
  };
  let stops = 0;
  let transitioned = false;
  const guard: CuaOperatorControl = {
    directory: 'fixture',
    running: () => state,
    transitioned: () => transitioned,
    attach: async () => state,
    begin: async () => state,
    finish: () => {},
    stop: () => {
      stops++;
    },
    dispose: async () => true,
  };
  const client = {} as Client;
  new CuaRuntime(client, guard, state.driverPid, state.epoch, 1004).transportClosed();
  assert.equal(stops, 1);
  transitioned = true;
  new CuaRuntime(client, guard, state.driverPid, state.epoch, 1004).transportClosed();
  assert.equal(stops, 1);
  transitioned = false;
  new CuaRuntime(client, guard, state.driverPid, state.epoch).transportClosed();
  assert.equal(stops, 1);
});

test('embedded runtime never dispatches after a local stop or lost operator epoch', async () => {
  const state: CuaOperatorState = {
    guardPid: 1001,
    driverPid: 1002,
    hwnd: 1003,
    mode: 'running',
    epoch: 0,
    seq: 1,
    visible: true,
    hotkey: true,
    affinity: true,
    at: Date.now(),
    error: '',
    rect: [0, 0, 20, 20],
  };
  let begins = 0;
  let calls = 0;
  let stops = 0;
  const guard: CuaOperatorControl = {
    directory: 'fixture',
    running: () => {
      if (state.mode !== 'running') throw Error('Stopped by operator');
      return state;
    },
    transitioned: (epoch) => state.epoch !== epoch || state.mode !== 'running',
    attach: async () => state,
    begin: async () => {
      begins++;
      state.mode = 'stopped';
      state.epoch++;
      state.driverPid = 0;
      return state;
    },
    finish: () => {},
    stop: () => {
      stops++;
    },
    dispose: async () => true,
  };
  const client = {
    callTool: async () => {
      calls++;
      return { content: [] };
    },
  } as unknown as Client;
  const runtime = new CuaRuntime(client, guard, 1002, 0, 1004);
  await assert.rejects(runtime.call('get_screen_size', {}), /Stopped by operator/);
  await assert.rejects(runtime.call('get_screen_size', {}), /Stopped by operator/);
  assert.equal(begins, 1);
  assert.equal(calls, 0);
  assert.equal(stops, 0);
});

test('embedded daemon transport failure latches terminal stop instead of retrying', async () => {
  const state: CuaOperatorState = {
    guardPid: 1001,
    driverPid: 1002,
    hwnd: 1003,
    mode: 'running',
    epoch: 0,
    seq: 1,
    visible: true,
    hotkey: true,
    affinity: true,
    at: Date.now(),
    error: '',
    rect: [0, 0, 20, 20],
  };
  let calls = 0;
  let stops = 0;
  const guard: CuaOperatorControl = {
    directory: 'fixture',
    running: () => {
      if (state.mode !== 'running') throw Error('Stopped by operator');
      return state;
    },
    transitioned: (epoch) => state.epoch !== epoch || state.mode !== 'running',
    attach: async () => state,
    begin: async () => state,
    finish: () => {},
    stop: () => {
      stops++;
      state.mode = 'stopped';
      state.epoch++;
      state.driverPid = 0;
    },
    dispose: async () => true,
  };
  const client = {
    callTool: async () => {
      calls++;
      throw Error('Native transport lost');
    },
  } as unknown as Client;
  const runtime = new CuaRuntime(client, guard, 1002, 0, 1004);
  await assert.rejects(runtime.call('get_screen_size', {}), /Native transport lost/);
  await assert.rejects(runtime.call('get_screen_size', {}), /Stopped by operator/);
  assert.equal(calls, 1);
  assert.equal(stops, 1);
});
