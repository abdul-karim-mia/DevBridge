import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  ActivityManager,
  payload,
  toolResponse,
  TRACE_LIMIT,
  diagnosticText,
} from '../src/core/activity';
import { Workspace } from '../src/workspace';
import { Registry } from '../src/registry';
import { Gateway } from '../src/server';
import { Jobs } from '../src/jobs';
import { issueAgent, presets } from '../src/policy';
import { inbound } from '../src/ui/protocol';
test('tool trace lifecycle and session-only bounds, clear and disable capture', () => {
  const manager = new ActivityManager();
  const trace = manager.begin('a', 'Agent', 'root', 'read', 'file.read', { path: 'test.txt' });
  const id = manager.recent()[0].id;
  assert.equal(manager.recent()[0].status, 'queued');
  trace.running();
  assert.equal(manager.recent()[0].status, 'running');
  trace.finish('ok', {
    content: [{ type: 'text', text: JSON.stringify({ text: 'response content' }) }],
  });
  assert.equal(manager.recent()[0].status, 'ok');
  assert.match(manager.detail(id)!.request!.text, /test.txt/);
  assert.match(manager.detail(id)!.response!.text, /response content/);
  for (let i = 0; i < 101; i++)
    manager.begin('a', 'Agent', 'root', 'read', 'file.read', {}).finish('ok', { text: 'x' });
  assert.equal(manager.recent().length, 100);
  assert.equal(manager.totalCalls, 102);
  assert.equal(manager.detail(id), undefined);
  manager.setCapture(false);
  assert.ok(manager.recent().every((r) => !r.hasDetail && !r.requestPreview && !r.responsePreview));
  const pending = manager.begin('a', 'Agent', 'root', 'run', 'command.shell', {});
  manager.clear();
  pending.finish('ok', {});
  assert.equal(manager.totalCalls, 0);
  manager.begin('a', 'Agent', 'root', 'read', 'file.read', {}).finish('ok', {});
  assert.equal(manager.totalCalls, 1);
  manager.clear();
  assert.equal(manager.recent().length, 0);
});
test('trace payloads mask credential fields, bearer secrets and binary and cap retained text', () => {
  const token = 'a'.repeat(43);
  const safe = payload({
    password: 'password with spaces',
    authorization: 'Bearer ' + token,
    api_key: 'synthetic',
    nested: { cookie: 'session value' },
    text: 'Bearer ' + token,
  });
  for (const secret of [token, 'password with spaces', 'session value', 'synthetic'])
    assert.ok(!safe.text.includes(secret));
  const big = payload({ text: 'x'.repeat(TRACE_LIMIT * 2) });
  assert.equal(big.text.length, TRACE_LIMIT);
  assert.equal(big.truncated, true);
  const binary = payload(
    toolResponse({
      content: [
        { type: 'image', mimeType: 'image/png', data: 'rawbinary' },
        { type: 'resource', resource: { uri: 'file:///private', blob: 'rawbinary' } },
      ],
    }),
  );
  assert.ok(!binary.text.includes('rawbinary'));
  assert.ok(!binary.text.includes('file:///private'));
  assert.match(binary.text, /not retained/);
  const manager = new ActivityManager();
  manager.begin('a', 'Agent', 'root', 'process', 'job.input', {
    id: 'id',
    text: 'never retain stdin value',
  });
  assert.ok(
    !manager.detail(manager.recent()[0].id)!.request!.text.includes('never retain stdin value'),
  );
});
test('real MCP gateway records tool arguments, responses, discovery and denied operations', async () => {
  const root = await mkdtemp(join(tmpdir(), 'db-trace-'));
  const jobs = new Jobs();
  const workspace = await Workspace.open(root);
  await writeFile(join(root, 'hello.txt'), 'hello from tool');
  const { agent, token } = issueAgent('trace-client', presets.Observer, 1);
  const manager = new ActivityManager();
  const registry = new Registry({
    workspace,
    jobs,
    active: () => true,
    approve: async () => false,
    audit: () => {},
  });
  const gateway = new Gateway(
    registry,
    () => [agent],
    () => 12000,
    'JSON',
    undefined,
    false,
    (a, t, o, _w, args) => manager.begin(a.id, a.name, 'root', t, o, args),
  );
  const port = await gateway.start();
  const client = new Client({ name: 'trace-test', version: '1' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + port + '/mcp'), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }),
    );
    await client.callTool({ name: 'discover', arguments: { operation: 'file.read' } });
    const read = await client.callTool({
      name: 'read',
      arguments: { operation: 'file.read', args: { path: 'hello.txt' } },
    });
    assert.notEqual(read.isError, true);
    await client.callTool({
      name: 'edit',
      arguments: { operation: 'file.create', args: { path: 'no.txt', content: 'no' } },
    });
    const records = manager.recent();
    assert.equal(records.length, 3);
    assert.equal(records[0].status, 'blocked');
    assert.equal(records[1].tool, 'read');
    assert.match(manager.detail(records[1].id)!.response!.text, /hello from tool/);
    assert.match(manager.detail(records[1].id)!.request!.text, /hello.txt/);
    assert.equal(records[2].tool, 'discover');
    assert.ok(!JSON.stringify(records).includes(token));
  } finally {
    await client.close();
    await gateway.stop();
    jobs.stopAll();
    await rm(root, { recursive: true, force: true });
  }
});
test('local process log changes while running and retains bounded redacted tail', async () => {
  const jobs = new Jobs();
  const job = jobs.start(
    'local',
    process.execPath,
    [
      '-e',
      "console.log('first');setTimeout(()=>{console.log('password=synthetic-secret');console.log('x'.repeat(35000));},150);setTimeout(()=>console.log('last'),300)",
    ],
    process.cwd(),
    5000,
  );
  try {
    for (let i = 0; i < 50 && !jobs.localLog(job.id)?.text.includes('first'); i++) await delay(20);
    const first = jobs.localLog(job.id)!;
    assert.match(first.text, /first/);
    assert.equal(first.state, 'running');
    await jobs.wait('local', job.id, 3000);
    const last = jobs.localLog(job.id)!;
    assert.equal(last.state, 'done');
    assert.match(last.text, /last/);
    assert.ok(last.text.length <= 32000);
    assert.ok(last.dropped > 0);
    assert.ok(last.revision > first.revision);
    assert.ok(!last.text.includes('synthetic-secret'));
    assert.equal(jobs.localLog('unknown'), undefined);
  } finally {
    jobs.stopAll();
  }
});
test('local detail inspection validates message identifiers and refuses remote actions', () => {
  assert.ok(inbound.safeParse({ type: 'inspectDetail', kind: 'trace', id: 1 }).success);
  assert.ok(!inbound.safeParse({ type: 'inspectDetail', kind: 'trace', id: -1 }).success);
  assert.ok(!inbound.safeParse({ type: 'inspectJob', id: '../secret' }).success);
  assert.ok(
    inbound.safeParse({ type: 'inspectJob', id: 'f42e7845-3cee-4028-b73d-aaf398edc69d' }).success,
  );
});

test('active calls survive completion-history churn while retention stays bounded', () => {
  const manager = new ActivityManager();
  const active = manager.begin('a', 'Agent', 'root', 'run', 'command.shell', {});
  active.running();
  const id = manager.recent()[0].id;
  for (let i = 0; i < 150; i++)
    manager.begin('a', 'Agent', 'root', 'read', 'file.read', {}).finish('ok', { text: 'x' });
  assert.equal(manager.recent().length, 100);
  assert.equal(manager.totalCalls, 151);
  assert.ok(manager.recent().some((r) => r.id === id && r.status === 'running'));
  assert.ok(manager.detail(id));
  active.finish('ok', { text: 'done' });
  assert.equal(manager.recent().find((r) => r.id === id)?.status, 'ok');
});
test('inline permission messages require exact known rules and reject unknown fields', () => {
  const rules = {
    read: 'allow',
    edit: 'allow',
    delete: 'ask',
    execute: 'ask',
    gitWrite: 'ask',
    external: 'ask',
  };
  const base = { type: 'saveAccess', revision: 'a'.repeat(64), scope: 'defaults', root: '*' },
    next = { rules, tools: {}, operations: {}, shell: 'allow' };
  assert.ok(inbound.safeParse({ ...base, patch: next }).success);
  assert.ok(
    !inbound.safeParse({
      ...base,
      patch: { ...next, rules: { ...rules, unknown: 'allow' } },
    }).success,
  );
  assert.ok(!inbound.safeParse({ ...base, patch: { ...next, shell: 'unrestricted' } }).success);
});
