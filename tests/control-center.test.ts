import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ApprovalManager } from '../src/core/approvals';
import { ActivityManager } from '../src/core/activity';
import {
  ConnectionState,
  gatewayStatus,
  type GatewayStatusInput,
} from '../src/core/connection-state';
import {
  RecoveryBudget,
  sameSet,
  remoteConsentKey,
  hasRemoteConsent,
  approvedStartupFolders,
  startupFolderScope,
} from '../src/core/recovery';
import { credentialText, rotateDigest } from '../src/core/credential-format';
import { verifyEndpoint } from '../src/endpoint-check';
import { globMatcher, RegexSearch } from '../src/safe-search';
import { authenticate, issueAgent, presets } from '../src/policy';
import { Gateway } from '../src/server';
import { Registry } from '../src/registry';
import { Workspace } from '../src/workspace';
import { Jobs } from '../src/jobs';
import { inbound, validateForm } from '../src/ui/protocol';
test('remembered remote access is exact, order-independent, and fails closed for changed exposure', () => {
  const config = [
    'ngrok',
    'https://example.test',
    '',
    '',
    'Automatic',
    false,
    'auto',
    0,
    false,
    'ngrok',
  ];
  const key = remoteConsentKey(config, ['root-a', 'root-b']);
  assert.equal(hasRemoteConsent(key, remoteConsentKey(config, ['root-b', 'root-a'])), true);
  for (const roots of [['root-a'], ['root-a', 'root-b', 'root-c'], ['root-c', 'root-b']])
    assert.equal(hasRemoteConsent(key, remoteConsentKey(config, roots)), false);
  for (const [index, value] of [
    [0, 'Cloudflare Quick Tunnel'],
    [1, 'https://changed.test'],
    [5, true],
    [8, true],
    [9, 'different-ngrok'],
  ] as const) {
    const changed = [...config];
    changed[index] = value;
    assert.equal(hasRemoteConsent(key, remoteConsentKey(changed, ['root-a', 'root-b'])), false);
  }
  for (const invalid of [undefined, null, true, { key }, ''])
    assert.equal(hasRemoteConsent(invalid, key), false);
});

test('automatic startup reuses only the approved subset of an unchanged open-folder set', () => {
  assert.deepEqual(approvedStartupFolders(['a', 'b'], ['b', 'a'], ['b']), ['b']);
  assert.deepEqual(approvedStartupFolders(['a', 'b', 'c'], ['a', 'b'], ['b']), []);
  assert.deepEqual(approvedStartupFolders(['a', 'b'], ['a', 'b'], ['c']), []);
  assert.deepEqual(approvedStartupFolders(['a', 'b'], ['a', 'b'], ['b', 'b']), []);
  assert.deepEqual(approvedStartupFolders(['a', 'b'], null, 'b'), []);
});

test('local auto-start follows newly opened projects without granting agent access', () => {
  assert.deepEqual(
    startupFolderScope('Localhost', true, ['new-project'], ['old-project'], ['old-project']),
    { local: true, unchanged: true, folders: ['new-project'] },
  );
  assert.deepEqual(
    startupFolderScope(
      'Cloudflare Named Tunnel',
      true,
      ['new-project'],
      ['old-project'],
      ['old-project'],
    ),
    { local: false, unchanged: false, folders: [] },
  );
  assert.deepEqual(
    startupFolderScope('Localhost', false, ['new-project'], ['old-project'], ['old-project']),
    { local: false, unchanged: false, folders: [] },
  );
});

test('status bar actions follow the current gateway lifecycle and prioritize cancellation', () => {
  const offline: GatewayStatusInput = {
    phase: 'offline',
    stopping: false,
    busy: false,
    recovering: false,
    joined: false,
    connected: false,
  };
  const check = (patch: Partial<GatewayStatusInput>, label: string, action: string) => {
    const result = gatewayStatus({ ...offline, ...patch });
    assert.equal(result.label, label);
    assert.equal(result.action, action);
    assert.ok(result.icon && result.hint);
  };
  check({}, 'Start', 'connect');
  check({ phase: 'failed' }, 'Failed', 'connect');
  check({ busy: true }, 'Connecting', 'disconnect');
  check({ phase: 'online', connected: true }, 'Online', 'disconnect');
  check({ phase: 'degraded', connected: true }, 'Degraded', 'controls');
  check({ joined: true }, 'Joined', 'disconnect');
  check({ recovering: true, busy: true, connected: true }, 'Recovering', 'disconnect');
  check({ stopping: true, busy: true, recovering: true, connected: true }, 'Stopping', 'none');
  assert.equal(gatewayStatus({ ...offline, phase: 'failed' }).warning, true);
  assert.equal(gatewayStatus(offline).warning, undefined);
});
test('connection stages, health degradation, recovery and bounded local activity', () => {
  const state = new ConnectionState();
  state.begin();
  state.advance(4);
  assert.equal(state.snapshot().step, 4);
  state.online();
  state.health(false, 'timeout', 1000);
  assert.equal(state.phase, 'degraded');
  state.health(true, 'matched', 10);
  assert.equal(state.phase, 'online');
  state.stop();
  assert.equal(state.checkedAt, 0);
  const activity = new ActivityManager();
  for (let i = 0; i < 105; i++) activity.add('agent', 'name', 'root', 'file.read', 'ok', 3);
  assert.equal(activity.recent().length, 100);
  assert.ok(activity.lastSeen('agent'));
  assert.equal(activity.recent()[0].id, 105);
  activity.clear();
  assert.equal(activity.recent().length, 0);
});
test('approval queue is bounded, review-bound, cancellable, expiring and fail-closed', async () => {
  let changed = 0,
    active = true;
  const manager = new ApprovalManager(() => changed++, 2);
  const info = { agentId: 'a', agent: 'Agent', workspace: 'root', operation: 'command.run' };
  const abort = new AbortController();
  const first = manager.request(info, 'complete args', () => active, abort.signal);
  const second = manager.request(info, 'second', () => active);
  assert.equal(await manager.request(info, 'full', () => active), 'busy');
  assert.equal(manager.list().length, 2);
  const id = manager.list()[0].id;
  await manager.review(id, async (_title, detail) => {
    assert.equal(detail, 'complete args');
    return true;
  });
  assert.equal(await first, true);
  manager.deny(manager.list()[0].id);
  assert.equal(await second, false);
  const third = manager.request(info, 'cancel', () => active, abort.signal);
  abort.abort();
  assert.equal(await third, 'cancelled');
  assert.equal(manager.list().length, 0);
  const fourth = manager.request(info, 'expired', () => active, undefined, 20);
  assert.equal(await fourth, 'timeout');
  const fifth = manager.request(info, 'stale', () => active);
  active = false;
  await manager.review(manager.list()[0].id, async () => true);
  assert.equal(await fifth, 'revoked');
  assert.ok(changed > 0);
  active = true;
  const pending = manager.request(info, 'review cancelled', () => active);
  const last = manager.list()[0].id;
  const reviewed = manager.review(last, async (_t, _d, signal) => {
    await new Promise<void>((resolve) =>
      signal.addEventListener('abort', () => resolve(), { once: true }),
    );
    return true;
  });
  manager.clear();
  await reviewed;
  assert.equal(await pending, 'cancelled');
  const unavailable = manager.request(info, 'UI unavailable', () => active);
  await manager.review(manager.list()[0].id, async () => {
    throw Error('UI closed');
  });
  assert.equal(await unavailable, 'unavailable');
});
test('recovery budget is capped and cancellable, folder sets must match', async () => {
  const recovery = new RecoveryBudget([1, 1, 1]);
  const controller = new AbortController();
  for (let i = 0; i < 3; i++) assert.equal(await recovery.next(controller.signal, () => {}), true);
  assert.equal(await recovery.next(controller.signal, () => {}), false);
  recovery.reset();
  controller.abort();
  assert.equal(await recovery.next(controller.signal, () => {}), false);
  assert.equal(sameSet(['a', 'b'], ['b', 'a']), true);
  assert.equal(sameSet(['a', 'b'], ['a', 'c']), false);
});
test('rotation preserves grants and expiry but invalidates the old digest', () => {
  const old = issueAgent(
    'a',
    presets.Developer,
    8,
    { root: { generation: 'generation', rules: presets.Developer } },
    'direct',
  );
  const fresh = issueAgent('a', presets.Developer, 1, {}, 'direct');
  old.agent.paused = true;
  const next = rotateDigest(old.agent, fresh.agent.digest);
  assert.equal(next.id, old.agent.id);
  assert.equal(next.expires, old.agent.expires);
  assert.equal(next.paused, true);
  assert.deepEqual(next.workspaces, old.agent.workspaces);
  next.paused = false;
  assert.equal(authenticate([next], old.token), undefined);
  assert.equal(authenticate([next], fresh.token), next);
  const url = new URL(credentialText('https://example.test/mcp', fresh.token, 'direct'));
  assert.equal(url.searchParams.get('access_token'), fresh.token);
});
test('endpoint verification requires correct instance and observes a total timeout and cancellation', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/slow') return;
    res.writeHead(401, { 'X-DevBridge-Instance': req.url === '/good' ? 'right' : 'wrong' }).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  try {
    const ok = await verifyEndpoint(
      base + '/good',
      'right',
      new AbortController().signal,
      () => {},
      5000,
    );
    assert.equal(ok.healthy, true, ok.last);
    const before = Date.now();
    const wrong = await verifyEndpoint(
      base + '/wrong',
      'right',
      new AbortController().signal,
      () => {},
      100,
    );
    assert.equal(wrong.healthy, false);
    // Leave scheduling headroom on loaded CI runners, but reject a full retry delay.
    assert.ok(Date.now() - before < 1800);
    const abort = new AbortController();
    const slow = verifyEndpoint(base + '/slow', 'right', abort.signal, () => {}, 5000);
    setTimeout(() => abort.abort(), 50);
    await assert.rejects(slow);
    const timed = await verifyEndpoint(
      base + '/slow',
      'right',
      new AbortController().signal,
      () => {},
      100,
    );
    assert.equal(timed.healthy, false);
    assert.match(timed.last, /TimeoutError|AbortError/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
test('regex and glob search isolate expensive matching and preserve common patterns', async () => {
  assert.ok(globMatcher('**/*.ts').test('a.ts'));
  assert.ok(globMatcher('**/*.ts').test('src/a.ts'));
  assert.ok(!globMatcher('*.ts').test('src/a.ts'));
  assert.ok(globMatcher('a/?/b').test('a/x/b'));
  assert.ok(!globMatcher('a/?/b').test('a/xx/b'));
  const normal = new RegexSearch('Alpha', true, 1000);
  try {
    assert.deepEqual(await normal.scan(['Alpha', 'alpha', 'Alpha'], 2), [0, 2]);
  } finally {
    await normal.close();
  }
  const expensive = new RegexSearch('(a+)+$', true, 120);
  try {
    await assert.rejects(expensive.scan(['a'.repeat(1000) + '!'], 1), /timed out/);
  } finally {
    await expensive.close();
  }
  const cancelled = new RegexSearch('a', true);
  try {
    const abort = new AbortController();
    abort.abort();
    await assert.rejects(cancelled.scan(['a'], 1, abort.signal));
  } finally {
    await cancelled.close();
  }
});
test('modern media budget rejects a third simultaneous read and releases capacity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-media-budget-'));
  const jobs = new Jobs();
  const workspace = await Workspace.open(root);
  let entered = 0;
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  const mimeType = 'image/png';
  workspace.media = async (path: string) => {
    entered++;
    await hold;
    return { kind: 'media', path, file: join(root, path), mimeType, base64: 'YWJj', bytes: 3 };
  };
  const a = issueAgent('media', presets.Observer, 1);
  const registry = new Registry({
    workspace,
    jobs,
    active: () => true,
    approve: async () => false,
    audit: () => {},
  });
  const gateway = new Gateway(
    registry,
    () => [a.agent],
    () => 12000,
    'JSON',
  );
  const port = await gateway.start();
  const clients: Client[] = [];
  try {
    for (let i = 0; i < 3; i++) {
      const client = new Client({ name: 'media-' + i, version: '1' });
      clients.push(client);
      await client.connect(
        new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + port + '/mcp'), {
          requestInit: { headers: { Authorization: 'Bearer ' + a.token } },
        }),
      );
    }
    const call = (i: number) =>
      clients[i].callTool({
        name: 'read',
        arguments: { operation: 'file.readMedia', args: { path: 'synthetic.png' } },
      });
    const one = call(0),
      two = call(1);
    for (let i = 0; i < 100 && entered < 2; i++) await delay(10);
    assert.equal(entered, 2);
    const third = await call(2);
    assert.equal(third.isError, true);
    assert.match(JSON.stringify(third), /capacity/);
    release();
    const results = await Promise.all([one, two]);
    assert.ok(results.every((r) => !r.isError));
    await delay(20);
    assert.ok(!(await call(2)).isError);
  } finally {
    release();
    for (const c of clients) await c.close().catch(() => {});
    await gateway.stop();
    jobs.stopAll();
    await rm(root, { recursive: true, force: true });
  }
});
test('UI accepts only known target actions and validated permission segments', () => {
  assert.equal(
    inbound.safeParse({ type: 'target', action: 'agentPause', id: '0123456789abcdef' }).success,
    true,
  );
  assert.equal(
    inbound.safeParse({ type: 'target', action: 'executeAnything', id: '0123456789abcdef' })
      .success,
    false,
  );
  assert.equal(
    inbound.safeParse({ type: 'target', action: 'approvalReview', id: '../bad' }).success,
    false,
  );
  const form = {
    title: 'Permission',
    fields: [
      {
        key: 'execute',
        label: 'Shell',
        kind: 'segments' as const,
        options: [
          { label: 'Ask', value: 'ask' },
          { label: 'Block', value: 'block' },
        ],
      },
    ],
    initial: { execute: 'ask' },
    submit: 'Save',
  };
  assert.equal(validateForm(form, { execute: 'block' }).execute, 'block');
  assert.throws(() => validateForm(form, { execute: 'allow' }));
});
