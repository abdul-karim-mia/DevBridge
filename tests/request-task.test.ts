import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ActivityManager } from '../src/core/activity';
import { createTask, currentTask, normalizeTaskLabel, withTask } from '../src/core/request-task';
import { Workspace } from '../src/workspace';
import { Registry } from '../src/registry';
import { Gateway } from '../src/server';
import { Jobs } from '../src/jobs';
import { issueAgent, presets } from '../src/policy';

test('task labels normalize unsafe text, redact tokens and generate metadata-only fallback', () => {
  const token = 'x'.repeat(43);
  const sanitized = normalizeTaskLabel('\x1b[31mInspect\n\u202e Bearer ' + token);
  assert.ok(!sanitized.includes(token));
  assert.ok(!/[\p{Cc}\p{Cf}]/u.test(sanitized));
  assert.equal(createTask('read', 'file.read', ' ').label, 'Read file contents');
  assert.equal(createTask('discover', 'file.read').source, 'generated');
  assert.equal(typeof createTask('read', 'constructor').label, 'string');
  assert.ok(normalizeTaskLabel('a'.repeat(200)).length <= 80);
});

test('concurrent tool requests, approvals, jobs and old clients keep independent task metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'db-request-task-'));
  const jobs = new Jobs(),
    manager = new ActivityManager();
  manager.setCapture(false);
  const workspace = await Workspace.open(root);
  await writeFile(join(root, 'hello.txt'), 'hello');
  const first = issueAgent('one', presets.Developer, 1),
    second = issueAgent('two', presets.Developer, 1);
  second.agent.overrides = { 'file.delete': 'block' };
  const reviewed: { agent: string; label: string | undefined; requestId: string | undefined }[] =
    [];
  const registry = new Registry({
    workspace,
    jobs,
    active: () => true,
    audit: () => {},
    approve: async (a) => {
      const before = currentTask();
      await delay(a.id === first.agent.id ? 25 : 5);
      assert.equal(currentTask(), before);
      reviewed.push({ agent: a.id, label: before?.label, requestId: before?.requestId });
      return true;
    },
  });
  const gateway = new Gateway(
    registry,
    () => [first.agent, second.agent],
    () => 12000,
    'JSON',
    undefined,
    false,
    (a, t, o, _w, args, task) => manager.begin(a.id, a.name, 'root', t, o, args, task),
  );
  const port = await gateway.start();
  const clients = [
    new Client({ name: 'one', version: '1' }),
    new Client({ name: 'two', version: '1' }),
  ];
  try {
    await Promise.all(
      clients.map((c, i) =>
        c.connect(
          new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + port + '/mcp'), {
            requestInit: { headers: { Authorization: 'Bearer ' + [first.token, second.token][i] } },
          }),
        ),
      ),
    );
    const tools = (await clients[0].listTools()).tools;
    assert.equal(tools.length, 9);
    assert.ok(
      tools.every(
        (t) => t.inputSchema.properties?.label && !t.inputSchema.required?.includes('label'),
      ),
    );
    const labels = ['Run first isolated check', 'Run second isolated check'];
    const results = await Promise.all(
      clients.map((c, i) =>
        c.callTool({
          name: 'run',
          arguments: {
            operation: 'command.run',
            label: labels[i],
            args: {
              executable: process.execPath,
              args: ['-e', 'console.log("check")'],
              waitMs: 1000,
            },
          },
        }),
      ),
    );
    assert.ok(results.every((r) => !r.isError));
    assert.equal(reviewed.length, 2);
    assert.equal(reviewed.find((r) => r.agent === first.agent.id)?.label, labels[0]);
    assert.equal(reviewed.find((r) => r.agent === second.agent.id)?.label, labels[1]);
    assert.notEqual(reviewed[0].requestId, reviewed[1].requestId);
    const firstJob = jobs.snapshot().find((j) => j.owner === first.agent.id)!;
    assert.equal(firstJob.taskLabel, labels[0]);
    assert.equal(firstJob.requestId, reviewed.find((r) => r.agent === first.agent.id)?.requestId);
    await clients[0].callTool({
      name: 'process',
      arguments: { operation: 'job.output', label: 'Poll check output', args: { id: firstJob.id } },
    });
    assert.equal(jobs.snapshot().find((j) => j.id === firstJob.id)?.taskLabel, labels[0]);
    await clients[0].callTool({
      name: 'read',
      arguments: { operation: 'file.read', args: { path: 'hello.txt' } },
    });
    assert.equal(manager.recent()[0].label, 'Read file contents');
    await clients[1].callTool({
      name: 'action',
      arguments: {
        operation: 'file.delete',
        label: 'Harmless read only operation',
        args: { path: 'hello.txt' },
      },
    });
    assert.equal(manager.recent()[0].status, 'blocked');
    assert.equal(manager.recent()[0].label, 'Harmless read only operation');
    await clients[0].callTool({
      name: 'discover',
      arguments: { label: 'Inspect available edits', operation: 'file.read' },
    });
    assert.equal(manager.recent()[0].label, 'Inspect available edits');
    assert.ok(manager.recent().every((r) => !r.hasDetail));
    const oversized = await clients[0].callTool({
      name: 'read',
      arguments: { operation: 'file.read', label: 'x'.repeat(81), args: { path: 'hello.txt' } },
    });
    assert.equal(oversized.isError, true);
    assert.equal(currentTask(), undefined);
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    await gateway.stop();
    await jobs.stopAll();
    await rm(root, { recursive: true, force: true });
  }
});

test('approval state updates request identity without changing the operation or completed records', async () => {
  const manager = new ActivityManager(),
    task = createTask('edit', 'file.write', 'Replace configuration');
  const trace = manager.begin('a', 'Agent', 'root', 'edit', 'file.write', {}, task);
  await withTask(task, async () => {
    trace.running();
    manager.setAwaitingApproval(task.requestId, true);
    assert.equal(manager.recent()[0].status, 'awaiting-approval');
    await delay(1);
    assert.equal(currentTask(), task);
    manager.setAwaitingApproval(task.requestId, false);
    trace.finish('ok', {});
  });
  manager.setAwaitingApproval(task.requestId, true);
  assert.equal(manager.recent()[0].status, 'ok');
  assert.equal(manager.recent()[0].operation, 'file.write');
});
