import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Workspace } from '../src/workspace';
import { WorkspaceRouter, rootId, overlaps } from '../src/router';
import { Jobs } from '../src/jobs';
import { Registry } from '../src/registry';
import { Agent, issueAgent, presets } from '../src/policy';
import { Gateway, effectiveTransport, probeTransport } from '../src/server';
import { Scheduler } from '../src/scheduler';
import { ProjectMemory, type ProjectState } from '../src/core/project-memory';

test('macOS case and Unicode workspace aliases cannot overlap grants', () => {
  const base = join(tmpdir(), 'DevBridge', 'Café');
  assert.equal(overlaps(base, join(tmpdir(), 'devbridge', 'Cafe\u0301', 'nested'), 'darwin'), true);
  assert.equal(overlaps(base, join(tmpdir(), 'DevBridge', 'other'), 'darwin'), false);
});
async function fixture(collaboration = false) {
  const dir = await mkdtemp(join(tmpdir(), 'devbridge-multi-'));
  const agents: Agent[] = [];
  const jobs = new Jobs();
  const router = new WorkspaceRouter(
    jobs,
    (a) => agents.includes(a) && !a.paused && a.expires > Date.now(),
    collaboration,
  );
  const roots = [];
  for (const name of ['one', 'two']) {
    const location = join(dir, name);
    await mkdir(location);
    const workspace = await Workspace.open(location);
    const id = rootId(workspace.root);
    await workspace.create('a.txt', name);
    let stored: ProjectState | undefined;
    const memory = new ProjectMemory(
      () => stored,
      async (state) => {
        stored = structuredClone(state);
      },
    );
    const registry = new Registry({
      workspace,
      jobs,
      memory,
      projectGet: () => ({ notes: memory.read().legacyNotes }),
      projectSet: async (notes, agent, signal) => {
        await memory.update(
          memory.read().revision,
          agent.name,
          { legacyNotes: notes },
          () => router.isActive(agent) && !signal?.aborted,
        );
      },
      active: (a) => router.isActive(a),
      approve: async () => true,
      audit: () => {},
      diagnostics: () => [],
      symbols: async () => [],
    });
    const root = { id, name, workspace, registry };
    router.add(root);
    roots.push(root);
  }
  return {
    agents,
    jobs,
    router,
    roots,
    close: async () => {
      router.clear();
      jobs.stopAll();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
test('project context shares one authorized root and enforces revision and permission boundaries', async () => {
  const f = await fixture();
  const [one, two] = f.roots;
  const { agent } = issueAgent(
    'writer',
    presets.Developer,
    1,
    f.router.grants([one.id, two.id], presets.Developer),
  );
  const { agent: reader } = issueAgent(
    'reader',
    presets.Observer,
    1,
    f.router.grants([one.id], presets.Observer),
  );
  f.agents.push(agent, reader);
  const call = (
    a: Agent,
    category: Parameters<Registry['invoke']>[1],
    op: string,
    args: unknown,
    root: string,
  ) => f.router.call(a, category, op, args, 12000, root) as Promise<string>;
  try {
    await call(
      agent,
      'edit',
      'project.memory.update',
      { revision: 0, patch: { summary: 'one only' } },
      one.id,
    );
    assert.equal(
      JSON.parse(await call(reader, 'context', 'project.brief', {}, one.id)).summary,
      'one only',
    );
    assert.equal(
      JSON.parse(await call(agent, 'context', 'project.memory', {}, two.id)).summary,
      '',
    );
    await assert.rejects(call(reader, 'context', 'project.memory', {}, two.id), /not authorized/);
    await assert.rejects(
      call(
        reader,
        'edit',
        'project.memory.update',
        { revision: 1, patch: { summary: 'denied' } },
        one.id,
      ),
      /Blocked/,
    );
    await call(agent, 'edit', 'project.update', { notes: 'legacy compatible' }, one.id);
    const memory = JSON.parse(await call(reader, 'context', 'project.memory', {}, one.id));
    assert.equal(memory.revision, 2);
    assert.equal(memory.legacyNotes, 'legacy compatible');
    assert.equal('snapshots' in memory, false);
    await assert.rejects(
      call(agent, 'edit', 'project.handoff', { revision: 1, summary: 'stale' }, one.id),
      /revision/,
    );
    delete agent.workspaces![one.id];
    await assert.rejects(
      call(agent, 'edit', 'project.handoff', { revision: 2, summary: 'revoked' }, one.id),
      /not authorized/,
    );
  } finally {
    await f.close();
  }
});
test('workspace routing isolates authorization, writes, jobs and result IDs', async () => {
  const f = await fixture();
  const [one, two] = f.roots;
  const { agent } = issueAgent('a', presets.Developer, 1, {
    ...f.router.grants([one.id], presets.Developer),
    ...f.router.grants([two.id], presets.Observer),
  });
  const { agent: b } = issueAgent(
    'b',
    presets.Observer,
    1,
    f.router.grants([two.id], presets.Observer),
  );
  f.agents.push(agent, b);
  const call = (
    a: Agent,
    category: Parameters<Registry['invoke']>[1],
    id: string,
    args: unknown,
    root?: string,
    max = 12000,
  ) => f.router.call(a, category, id, args, max, root) as Promise<string>;
  try {
    assert.equal(
      JSON.parse(await call(agent, 'context', 'workspace.list', {})).workspaces.length,
      2,
    );
    assert.equal(JSON.parse(await call(b, 'context', 'workspace.list', {})).workspaces.length, 1);
    await assert.rejects(call(agent, 'read', 'file.read', { path: 'a.txt' }), /Specify workspace/);
    await assert.rejects(call(b, 'read', 'file.read', { path: 'a.txt' }, one.id), /not authorized/);
    assert.equal(JSON.parse(await call(b, 'read', 'file.read', { path: 'a.txt' })).text, 'two');
    await assert.rejects(
      call(agent, 'edit', 'file.create', { path: 'b.txt', content: 'x' }, two.id),
      /Blocked/,
    );
    assert.equal(
      JSON.parse(await call(agent, 'edit', 'file.create', { path: 'b.txt', content: 'x' }, one.id))
        .path,
      'b.txt',
    );
    await one.workspace.create('long.txt', 'x'.repeat(5000));
    const page = JSON.parse(
      await call(agent, 'read', 'file.read', { path: 'long.txt' }, one.id, 1000),
    );
    assert.ok(page.resultId);
    await assert.rejects(
      call(agent, 'read', 'result.read', { id: page.resultId, offset: 0 }, two.id),
      /unavailable/,
    );
    await assert.rejects(
      call(b, 'read', 'result.read', { id: page.resultId, offset: 0 }),
      /unavailable/,
    );
    const scope = f.router.resolve(agent, one.id).scoped;
    delete agent.workspaces![one.id];
    assert.equal(f.router.isActive(scope), false);
    await assert.rejects(
      call(agent, 'read', 'file.read', { path: 'a.txt' }, one.id),
      /not authorized/,
    );
  } finally {
    await f.close();
  }
});
test('competing edits from two agents have exactly one successful writer', async () => {
  const f = await fixture(),
    [one] = f.roots;
  const a = issueAgent(
    'a',
    presets.Developer,
    1,
    f.router.grants([one.id], presets.Developer),
  ).agent;
  const b = issueAgent(
    'b',
    presets.Developer,
    1,
    f.router.grants([one.id], presets.Developer),
  ).agent;
  f.agents.push(a, b);
  try {
    const { hash } = await one.workspace.read('a.txt');
    const settled = await Promise.allSettled(
      [a, b].map((agent, i) =>
        f.router.call(
          agent,
          'edit',
          'file.replace',
          { path: 'a.txt', hash, oldText: 'one', newText: 'writer' + i },
          12000,
        ),
      ),
    );
    assert.equal(settled.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal(settled.filter((x) => x.status === 'rejected').length, 1);
    assert.match((await one.workspace.read('a.txt')).text, /writer[01]/);
  } finally {
    await f.close();
  }
});
test('scheduler bounds concurrency, alternates owners and cancels queued work', async () => {
  const s = new Scheduler({ global: 1, perAgent: 1, queue: 4, jobs: 1 });
  const abort = new AbortController(),
    queued = new AbortController();
  const order: string[] = [];
  let release!: () => void;
  const barrier = new Promise<void>((r) => {
    release = r;
  });
  const first = s.run('a', abort.signal, async () => {
    order.push('a1');
    await barrier;
  });
  const second = s.run('a', abort.signal, () => {
    order.push('a2');
  });
  const third = s.run('b', abort.signal, () => {
    order.push('b1');
  });
  const cancelled = s.run('c', queued.signal, () => {
    order.push('c');
  });
  const rejected = assert.rejects(cancelled, /cancelled/);
  queued.abort();
  await rejected;
  assert.equal(s.stats.active, 1);
  assert.equal(s.stats.queued, 2);
  release();
  await Promise.all([first, second, third]);
  assert.deepEqual(order, ['a1', 'b1', 'a2']);
  s.close();
});
test('scheduler enforces per-agent concurrency and bounded queue', async () => {
  const s = new Scheduler({ global: 2, perAgent: 1, queue: 1, jobs: 1 });
  const signal = new AbortController().signal;
  let release!: () => void;
  const barrier = new Promise<void>((r) => {
    release = r;
  });
  const a = s.run('a', signal, () => barrier);
  const b = s.run('b', signal, () => barrier);
  const queued = s.run('a', signal, () => 1);
  assert.equal(s.stats.active, 2);
  await assert.rejects(
    s.run('a', signal, () => 2),
    /queue full/,
  );
  release();
  await Promise.all([a, b, queued]);
  s.close();
});
test('real concurrent MCP clients through JSON and request-scoped SSE', async () => {
  for (const mode of ['JSON', 'SSE'] as const) {
    const f = await fixture();
    const [one, two] = f.roots;
    const a = issueAgent('a', presets.Developer, 1, f.router.grants([one.id], presets.Developer));
    const b = issueAgent('b', presets.Observer, 1, f.router.grants([two.id], presets.Observer));
    f.agents.push(a.agent, b.agent);
    const gateway = new Gateway(
      f.router,
      () => f.agents,
      () => 12000,
      mode,
    );
    const port = await gateway.start();
    const url = new URL('http://127.0.0.1:' + port + '/mcp');
    const identities = new Map<string, string>();
    gateway.setIdentityObserver((agent, info) =>
      identities.set(agent.id, (info as { name: string }).name),
    );
    const clients = [a, b].map((x, i) => new Client({ name: 'client' + i, version: '1' }));
    try {
      await probeTransport(url.href, gateway.instance, mode, a.token, new AbortController().signal);
      const init = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + a.token,
          Accept: 'application/json, text/event-stream',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'raw', version: '1' },
          },
        }),
      });
      assert.equal(init.status, 200);
      assert.match(
        init.headers.get('content-type') || '',
        mode === 'SSE' ? /text\/event-stream/ : /application\/json/,
      );
      await init.text();
      await Promise.all(
        clients.map((client, i) =>
          client.connect(
            new StreamableHTTPClientTransport(url, {
              requestInit: { headers: { Authorization: 'Bearer ' + [a, b][i].token } },
            }),
          ),
        ),
      );
      const catalog = await Promise.all(clients.map((client) => client.listTools()));
      assert.equal(identities.get(a.agent.id), 'client0');
      assert.equal(identities.get(b.agent.id), 'client1');
      assert.ok(catalog.every((x) => x.tools.length === 9));
      for (const [i, root] of [one, two].entries()) {
        const response = await clients[i].callTool({
          name: 'read',
          arguments: { operation: 'file.read', args: { path: 'a.txt' } },
        });
        const content = response.content as { type: string; text?: string }[];
        assert.equal(content.length, 2);
        assert.equal(JSON.parse(content[0].text!).text, root.name);
        assert.match(content[1].text!, /context\/project.brief/);
        assert.ok(content[1].text!.includes(root.id));
        assert.ok(!content[1].text!.includes([two, one][i].id));
      }
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          clients[i % 2].callTool({
            name: 'read',
            arguments: { operation: 'file.read', args: { path: 'a.txt' } },
          }),
        ),
      );
      const hints = [0, 0];
      for (let i = 0; i < results.length; i++) {
        assert.notEqual(results[i].isError, true);
        const content = results[i].content as { type: string; text?: string }[];
        assert.equal(JSON.parse(content[0].text!).text, i % 2 ? 'two' : 'one');
        assert.ok(content.length <= 2);
        if (content.length === 2) {
          hints[i % 2]++;
          assert.match(content[1].text!, /file.readMany/);
        }
      }
      assert.deepEqual(hints, [1, 1]);
      const denied = await clients[1].callTool({
        name: 'read',
        arguments: { operation: 'file.read', workspace: one.id, args: { path: 'a.txt' } },
      });
      assert.equal(denied.isError, true);
      assert.equal((denied.content as unknown[]).length, 1);
      const progress: unknown[] = [];
      const response = await clients[0].callTool(
        { name: 'read', arguments: { operation: 'file.read', args: { path: 'a.txt' } } },
        undefined,
        {
          onprogress: (p) => {
            progress.push(p);
          },
        },
      );
      assert.notEqual(response.isError, true);
      if (mode === 'SSE') assert.equal(progress.length, 2);
      b.agent.paused = true;
      gateway.cancelOwner(b.agent.id);
      assert.equal(
        (await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + b.token } }))
          .status,
        401,
      );
    } finally {
      await Promise.all(clients.map((c) => c.close().catch(() => {})));
      await gateway.stop();
      await f.close();
    }
  }
  assert.equal(effectiveTransport('SSE', 'Cloudflare Quick Tunnel'), 'JSON');
});
test('legacy SSE authenticates its message session and enforces the work lifecycle', async () => {
  const f = await fixture(true),
    [one, two] = f.roots;
  const a = issueAgent(
    'legacy-a',
    presets.Observer,
    1,
    f.router.grants([one.id], presets.Observer),
  );
  const b = issueAgent(
    'legacy-b',
    presets.Observer,
    1,
    f.router.grants([two.id], presets.Observer),
  );
  f.agents.push(a.agent, b.agent);
  const gateway = new Gateway(
    f.router,
    () => f.agents,
    () => 12000,
    'SSE',
    undefined,
    true,
  );
  const port = await gateway.start();
  const base = 'http://127.0.0.1:' + port;
  const client = new Client({ name: 'legacy', version: '1' });
  const abort = new AbortController();
  let raw: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    assert.equal(
      (await fetch(base + '/sse', { headers: { Accept: 'text/event-stream' } })).status,
      401,
    );
    const stream = await fetch(base + '/sse', {
      headers: { Accept: 'text/event-stream', Authorization: 'Bearer ' + a.token },
      signal: abort.signal,
    });
    assert.equal(stream.status, 200);
    raw = stream.body!.getReader();
    const message = new TextDecoder().decode((await raw.read()).value);
    const post = message.match(/data: (\/messages\?sessionId=[^\r\n]+)/)![1];
    const response = await fetch(base + post, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + b.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'ping', id: 1 }),
    });
    assert.equal(response.status, 404);
    await client.connect(
      new SSEClientTransport(new URL(base + '/sse'), {
        requestInit: { headers: { Authorization: 'Bearer ' + a.token } },
      }),
    );
    assert.equal((await client.listTools()).tools.length, 9);
    const missing = await client.callTool({
      name: 'read',
      arguments: { operation: 'file.read', args: { path: 'a.txt' } },
    });
    assert.equal(missing.isError, true);
    assert.match(JSON.stringify(missing.content), /WORK_SESSION_REQUIRED/);
    const started = await client.callTool({
      name: 'context',
      arguments: { operation: 'session.start', args: { objective: 'Legacy collaboration' } },
    });
    assert.notEqual(started.isError, true);
    const waited = await client.callTool({
      name: 'context',
      arguments: { operation: 'collaboration.wait', args: { timeoutMs: 100 } },
    });
    assert.notEqual(waited.isError, true);
    assert.match(JSON.stringify(waited.content), /timedOut/);
    const result = await client.callTool({
      name: 'read',
      arguments: { operation: 'file.read', args: { path: 'a.txt' } },
    });
    assert.match(JSON.stringify(result), /one/);
    assert.notEqual(
      (
        await client.callTool({
          name: 'context',
          arguments: { operation: 'session.end', args: {} },
        })
      ).isError,
      true,
    );
    gateway.cancelOwner(a.agent.id);
    assert.equal(
      await fetch(base + post, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + a.token, 'Content-Type': 'application/json' },
        body: '{}',
      }).then((r) => r.status),
      404,
    );
  } finally {
    abort.abort();
    await raw?.cancel().catch(() => {});
    await client.close().catch(() => {});
    await gateway.stop();
    await f.close();
  }
});
test('removed and re-added roots do not revive a stale workspace grant', async () => {
  const f = await fixture(),
    [one] = f.roots;
  const { agent } = issueAgent(
    'a',
    presets.Observer,
    1,
    f.router.grants([one.id], presets.Observer),
  );
  f.agents.push(agent);
  try {
    const old = f.router.resolve(agent, one.id).scoped;
    f.router.remove(one.id);
    f.router.add(one);
    assert.equal(f.router.isActive(old), false);
    assert.equal(f.router.list(agent).length, 0);
    await assert.rejects(
      f.router.call(agent, 'read', 'file.read', { path: 'a.txt' }, 12000, one.id),
      /not authorized/,
    );
    agent.workspaces = f.router.grants([one.id], presets.Observer);
    assert.equal(
      JSON.parse(
        (await f.router.call(agent, 'read', 'file.read', { path: 'a.txt' }, 12000)) as string,
      ).text,
      'one',
    );
  } finally {
    await f.close();
  }
});
test('added folders use the same permissions and Turbo as editor roots', async () => {
  const f = await fixture(),
    [one, two] = f.roots;
  let approvals = 0;
  f.router.remove(one.id);
  const registry = new Registry({
    workspace: one.workspace,
    jobs: f.jobs,
    active: (a) => f.router.isActive(a),
    approve: async () => {
      approvals++;
      return false;
    },
    audit: () => {},
  });
  f.router.add({ ...one, registry, kind: 'folder' });
  const { agent } = issueAgent(
    'a',
    presets.Developer,
    1,
    f.router.grants([two.id], presets.Developer),
  );
  f.agents.push(agent);
  try {
    agent.turbo = true;
    await assert.rejects(
      f.router.call(agent, 'edit', 'file.create', { path: 'new.txt', content: 'x' }, 12000, one.id),
      /not authorized/,
    );
    agent.workspaces![one.id] = f.router.grants([one.id], presets.Observer)[one.id];
    for (const op of registry.catalog()) {
      if (op.id === 'command.shell') continue;
      assert.equal(f.router.discover(agent, '', op.id, 0, one.id)[0]?.permission, 'allow', op.id);
    }
    await f.router.call(
      agent,
      'edit',
      'file.create',
      { path: 'new.txt', content: 'x' },
      12000,
      one.id,
    );
    const file = JSON.parse(
      (await f.router.call(
        agent,
        'read',
        'file.read',
        { path: 'new.txt' },
        12000,
        one.id,
      )) as string,
    );
    await f.router.call(
      agent,
      'edit',
      'file.replace',
      { path: 'new.txt', hash: file.hash, oldText: 'x', newText: 'y' },
      12000,
      one.id,
    );
    const updated = JSON.parse(
      (await f.router.call(
        agent,
        'read',
        'file.read',
        { path: 'new.txt' },
        12000,
        one.id,
      )) as string,
    );
    await f.router.call(
      agent,
      'action',
      'file.delete',
      { path: 'new.txt', hash: updated.hash },
      12000,
      one.id,
    );
    assert.equal(approvals, 0);
    agent.turbo = false;
    await assert.rejects(
      f.router.call(
        agent,
        'edit',
        'file.create',
        { path: 'blocked.txt', content: 'x' },
        12000,
        one.id,
      ),
      /Blocked/,
    );
    agent.workspaces![one.id] = f.router.grants([one.id], presets.Developer)[one.id];
    await f.router.call(
      agent,
      'edit',
      'file.create',
      { path: 'normal.txt', content: 'x' },
      12000,
      one.id,
    );
    assert.equal(approvals, 0);
    assert.equal(f.router.discover(agent, '', 'code.symbols', 0, one.id).length, 0);
    assert.equal(
      JSON.parse(
        (await f.router.call(
          agent,
          'read',
          'file.read',
          { path: 'a.txt' },
          12000,
          one.id,
        )) as string,
      ).text,
      'one',
    );
  } finally {
    await f.close();
  }
});
test('direct URL credentials work with real JSON and SSE MCP clients', async () => {
  for (const mode of ['JSON', 'SSE'] as const) {
    const f = await fixture();
    const [one, two] = f.roots;
    const a = issueAgent(
      'direct',
      presets.Observer,
      1,
      f.router.grants([one.id], presets.Observer),
      'direct',
    );
    const b = issueAgent(
      'bearer',
      presets.Developer,
      1,
      f.router.grants([two.id], presets.Developer),
    );
    const expired = issueAgent(
      'expired',
      presets.Observer,
      1,
      f.router.grants([one.id], presets.Observer),
      'direct',
    );
    expired.agent.expires = Date.now() - 1;
    f.agents.push(a.agent, b.agent, expired.agent);
    const gateway = new Gateway(
      f.router,
      () => f.agents,
      () => 12000,
      mode,
      undefined,
      true,
    );
    const port = await gateway.start();
    const base = 'http://127.0.0.1:' + port + '/mcp',
      url = new URL(base);
    url.searchParams.set('access_token', a.token);
    const client = new Client({ name: 'direct-client', version: '1' });
    const post = (target: string, headers: Record<string, string> = {}) =>
      fetch(target, {
        method: 'POST',
        headers: {
          Accept: 'application/json, text/event-stream',
          'Content-Type': 'application/json',
          ...headers,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'raw', version: '1' },
          },
        }),
      });
    try {
      const denied = await post(base);
      assert.equal(denied.status, 401);
      assert.equal(denied.headers.get('www-authenticate'), 'Bearer');
      for (const target of [
        base + '?access_token=' + b.token,
        base + '?access_token=' + expired.token,
        base + '?access_token=invalid',
        url.href + '&access_token=' + a.token,
        url.href + '&extra=1',
        base + '?access_token=',
      ]) {
        const response = await post(target);
        assert.equal(response.status, 401);
        assert.equal(response.headers.get('www-authenticate'), null);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.ok(!(await response.text()).includes(a.token));
      }
      assert.equal((await post(url.href, { Authorization: 'Bearer ' + a.token })).status, 401);
      assert.equal((await post(base, { Authorization: 'Bearer ' + a.token })).status, 401);
      assert.equal((await post(url.href, { Origin: 'https://untrusted.example' })).status, 403);
      assert.equal((await fetch(new URL('/sse?access_token=' + a.token, base))).status, 404);
      assert.equal(
        (
          await post(new URL('/messages?sessionId=invalid&access_token=' + a.token, base).href, {
            Authorization: 'Bearer ' + b.token,
          })
        ).status,
        404,
      );
      const good = await post(url.href);
      assert.equal(good.status, 200);
      assert.equal(good.headers.get('referrer-policy'), 'no-referrer');
      assert.ok(!(await good.text()).includes(a.token));
      await client.connect(new StreamableHTTPClientTransport(url));
      const catalog = await client.listTools();
      assert.equal(catalog.tools.length, 9);
      assert.ok(catalog.tools.every((t) => JSON.stringify(t._meta).includes('noauth')));
      const read = await client.callTool({
        name: 'read',
        arguments: { operation: 'file.read', args: { path: 'a.txt' } },
      });
      assert.notEqual(read.isError, true);
      assert.match(JSON.stringify(read), /one/);
      const outside = await client.callTool({
        name: 'read',
        arguments: { operation: 'file.read', workspace: two.id, args: { path: 'a.txt' } },
      });
      assert.equal(outside.isError, true);
      const edit = await client.callTool({
        name: 'edit',
        arguments: { operation: 'file.create', args: { path: 'new.txt', content: 'x' } },
      });
      assert.equal(edit.isError, true);
      a.agent.paused = true;
      gateway.cancelOwner(a.agent.id);
      assert.equal((await post(url.href)).status, 401);
      a.agent.paused = false;
      const restored = await post(url.href);
      assert.equal(restored.status, 200);
      await restored.text();
      f.agents.splice(f.agents.indexOf(a.agent), 1);
      gateway.cancelOwner(a.agent.id);
      assert.equal((await post(url.href)).status, 401);
    } finally {
      await client.close().catch(() => {});
      await gateway.stop();
      await f.close();
    }
  }
});

test('connected agents see newly registered roots only after an explicit scoped grant', async () => {
  const f = await fixture();
  const [one, two] = f.roots;
  f.router.remove(two.id);
  const a = issueAgent('a', presets.Observer, 1, f.router.grants([one.id], presets.Observer));
  const b = issueAgent('b', presets.Observer, 1, f.router.grants([one.id], presets.Observer));
  f.agents.push(a.agent, b.agent);
  const gateway = new Gateway(
    f.router,
    () => f.agents,
    () => 12000,
    'JSON',
  );
  const clients = [a, b].map((_, i) => new Client({ name: 'dynamic' + i, version: '1' }));
  try {
    const port = await gateway.start();
    const url = new URL('http://127.0.0.1:' + port + '/mcp');
    await Promise.all(
      clients.map((client, i) =>
        client.connect(
          new StreamableHTTPClientTransport(url, {
            requestInit: { headers: { Authorization: 'Bearer ' + [a, b][i].token } },
          }),
        ),
      ),
    );
    const list = async (client: Client) => {
      const response = await client.callTool({
        name: 'context',
        arguments: { operation: 'workspace.list', args: {} },
      });
      assert.notEqual(response.isError, true);
      return JSON.stringify(response);
    };
    const readNew = (client: Client) =>
      client.callTool({
        name: 'read',
        arguments: { operation: 'file.read', workspace: two.id, args: { path: 'a.txt' } },
      });
    f.router.add(two);
    assert.ok(!(await list(clients[0])).includes(two.id));
    assert.equal((await readNew(clients[0])).isError, true);
    Object.assign(a.agent.workspaces!, f.router.grants([two.id], presets.Observer));
    assert.ok((await list(clients[0])).includes(two.id));
    assert.ok(!(await list(clients[1])).includes(two.id));
    assert.notEqual((await readNew(clients[0])).isError, true);
    assert.equal((await readNew(clients[1])).isError, true);
    f.router.remove(two.id);
    f.router.add(two);
    assert.ok(!(await list(clients[0])).includes(two.id));
    assert.equal((await readNew(clients[0])).isError, true);
    assert.ok((await list(clients[0])).includes(one.id));
  } finally {
    await Promise.all(clients.map((c) => c.close().catch(() => {})));
    await gateway.stop();
    await f.close();
  }
});

// Real HTTP clients share one root while a third client has a disjoint root.
test('mandatory collaboration lifecycle coordinates real JSON and SSE clients', async () => {
  for (const mode of ['JSON', 'SSE'] as const) {
    const f = await fixture(true),
      [one, two] = f.roots;
    await one.workspace.create('b.txt', 'second');
    await one.workspace.create('race.txt', 'race');
    const a = issueAgent(
      'Alpha',
      presets.Developer,
      1,
      f.router.grants([one.id], presets.Developer),
    );
    const b = issueAgent(
      'Beta',
      presets.Developer,
      1,
      f.router.grants([one.id], presets.Developer),
    );
    const outsider = issueAgent(
      'Outside',
      presets.Observer,
      1,
      f.router.grants([two.id], presets.Observer),
    );
    const reader = issueAgent(
      'Reader',
      presets.Observer,
      1,
      f.router.grants([one.id], presets.Observer),
    );
    const creds = [a, b, outsider, reader];
    f.agents.push(...creds.map((x) => x.agent));
    let markWait = () => {};
    const gateway = new Gateway(
      f.router,
      () => f.agents,
      () => 12000,
      mode,
      { global: 1, perAgent: 1, queue: 16, jobs: 4 },
      false,
      (_agent, _tool, op) => ({
        running: () => {
          if (op === 'collaboration.wait') markWait();
        },
        finish: () => {},
      }),
    );
    const port = await gateway.start();
    const clients = creds.map((x, i) => new Client({ name: 'collab-' + i, version: '1' }));
    const call = async (
      i: number,
      name: string,
      operation: string,
      args: Record<string, unknown> = {},
      workspace?: string,
    ) => {
      const r = await clients[i].callTool({
        name,
        arguments: { operation, args, ...(workspace ? { workspace } : {}) },
      });
      const parts = r.content as { type: string; text?: string }[];
      return {
        error: r.isError === true,
        data: JSON.parse(parts[0].text!),
        notices: parts
          .slice(1)
          .map((p) => p.text || '')
          .join('\n'),
      };
    };
    const ok = async (i: number, name: string, op: string, args: Record<string, unknown> = {}) => {
      const r = await call(i, name, op, args);
      assert.equal(r.error, false, JSON.stringify(r.data));
      return r.data;
    };
    try {
      await Promise.all(
        clients.map((c, i) =>
          c.connect(
            new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + port + '/mcp'), {
              requestInit: { headers: { Authorization: 'Bearer ' + creds[i].token } },
            }),
          ),
        ),
      );
      assert.equal((await clients[0].listTools()).tools.length, 9);
      const list = await clients[0].callTool({
        name: 'discover',
        arguments: { operation: 'session.start' },
      });
      assert.match(JSON.stringify(list.content), /sessionId/);
      const guideDiscovery = await clients[0].callTool({
        name: 'discover',
        arguments: { operation: 'guide.get' },
      });
      assert.match(JSON.stringify(guideDiscovery.content), /guide.get/);
      const index = await ok(0, 'context', 'guide.get');
      assert.ok(index.topics.some((t: { topic: string }) => t.topic === 'collaboration'));
      assert.ok(!index.topics.some((t: { topic: string }) => t.topic === 'browser'));
      const observer = await ok(3, 'context', 'guide.get', { topic: 'editing' });
      assert.ok(
        observer.steps.every(
          (step: { tool: string }) => step.tool === 'read' || step.tool === 'inspect',
        ),
      );
      const wrong = await call(3, 'context', 'guide.get', { topic: 'editing' }, two.id);
      assert.equal(wrong.error, true);
      const allSteps = new Set<string>();
      for (const topic of index.topics) {
        let offset = 0;
        for (let n = 0; n < 4; n++) {
          const workflow = await ok(0, 'context', 'guide.get', {
            topic: topic.topic,
            offset,
            limit: 8,
          });
          for (const step of workflow.steps) {
            allSteps.add(step.id);
            const discovered = f.router.discover(a.agent, '', step.id, 0, one.id);
            assert.ok(
              discovered.some((d) => d.id === step.id && d.permission === step.permission),
              step.id,
            );
          }
          if (workflow.nextOffset == null) break;
          offset = workflow.nextOffset;
        }
      }
      assert.ok(allSteps.has('file.replaceMany') && allSteps.has('collaboration.wait'));
      const before = await call(0, 'read', 'file.read', { path: 'a.txt' });
      assert.equal(before.error, true);
      assert.equal(before.data.code, 'WORK_SESSION_REQUIRED');
      assert.equal(before.data.suggestedOperation, 'session.start');
      const s = await ok(0, 'context', 'session.start', { objective: 'Backend' });
      assert.equal(s.collaborators.length, 0);
      assert.equal(
        (await ok(0, 'context', 'session.start', { objective: 'Backend' })).sessionId,
        s.sessionId,
      );
      const t = await ok(1, 'context', 'session.start', { objective: 'Frontend' });
      assert.equal(t.collaborators[0].sessionId, s.sessionId);
      const o = await ok(2, 'context', 'session.start', { objective: 'Private project' });
      assert.equal(o.collaborators.length, 0);
      await ok(3, 'context', 'session.start', { objective: 'Review' });
      assert.equal(
        (await call(3, 'context', 'collaboration.claim', { paths: ['a.txt'] })).error,
        true,
      );
      const notice = await call(0, 'read', 'file.read', { path: 'a.txt' });
      assert.match(notice.notices, /active collaborator/);
      assert.equal(
        (await call(2, 'context', 'collaboration.send', { to: s.sessionId, message: 'cross root' }))
          .error,
        true,
      );
      const sent = await ok(0, 'context', 'collaboration.send', {
        to: t.sessionId,
        message: 'I own a.txt',
      });
      const readB = await call(1, 'read', 'file.read', { path: 'a.txt' });
      assert.match(readB.notices, /pending message/);
      assert.equal((await ok(1, 'context', 'collaboration.inbox')).messages[0].id, sent.id);
      assert.equal(
        (await ok(1, 'context', 'collaboration.inbox', { ack: [sent.id] })).messages.length,
        0,
      );
      const startedWait = new Promise<void>((resolve) => {
        markWait = resolve;
      });
      const pendingReply = ok(1, 'context', 'collaboration.wait', {
        from: s.sessionId,
        timeoutMs: 3000,
      });
      await startedWait;
      assert.equal(gateway.stats.active, 0, 'wait must not occupy the only scheduler slot');
      const reply = await ok(0, 'context', 'collaboration.send', {
        to: t.sessionId,
        message: 'Live reply',
      });
      const received = await pendingReply;
      assert.equal(received.timedOut, false);
      assert.equal(received.messages[0].id, reply.id);
      assert.equal(
        (await ok(1, 'context', 'collaboration.wait', { ack: [reply.id], timeoutMs: 100 }))
          .timedOut,
        true,
      );
      const race = await ok(0, 'read', 'file.read', { path: 'race.txt' });
      const competing = await Promise.all(
        [0, 1].map((i) =>
          call(i, 'edit', 'file.replaceMany', {
            path: 'race.txt',
            hash: race.hash,
            edits: [{ oldText: 'race', newText: 'winner-' + i }],
          }),
        ),
      );
      assert.equal(competing.filter((r) => !r.error).length, 1);
      assert.equal(competing.find((r) => r.error)?.data.code, 'COLLABORATION_CONFLICT');
      await Promise.all(
        [0, 1].map((i) => ok(i, 'context', 'collaboration.release', { paths: ['race.txt'] })),
      );
      const page = await ok(0, 'context', 'collaboration.status', { limit: 1 });
      assert.equal(page.collaborators.length, 1);
      assert.equal(page.nextOffset, 1);
      const original = notice.data;
      await ok(0, 'edit', 'file.replaceMany', {
        path: 'a.txt',
        hash: original.hash,
        edits: [{ oldText: 'one', newText: 'alpha' }],
      });
      const fresh = await ok(1, 'read', 'file.read', { path: 'a.txt' });
      const conflict = await call(1, 'edit', 'file.replaceMany', {
        path: 'a.txt',
        hash: fresh.hash,
        edits: [{ oldText: 'alpha', newText: 'beta' }],
      });
      assert.equal(conflict.error, true);
      assert.equal(conflict.data.code, 'COLLABORATION_CONFLICT');
      const other = await ok(1, 'read', 'file.read', { path: 'b.txt' });
      const batch = await call(1, 'edit', 'file.editMany', {
        files: [
          { path: 'b.txt', hash: other.hash, edits: [{ oldText: 'second', newText: 'batch' }] },
          { path: 'a.txt', hash: fresh.hash, edits: [{ oldText: 'alpha', newText: 'batch' }] },
        ],
      });
      assert.equal(batch.data.code, 'COLLABORATION_CONFLICT');
      assert.equal((await ok(1, 'read', 'file.read', { path: 'b.txt' })).text, 'second');
      await ok(1, 'edit', 'file.replaceMany', {
        path: 'b.txt',
        hash: other.hash,
        edits: [{ oldText: 'second', newText: 'different' }],
      });
      assert.equal(
        (await call(0, 'run', 'command.run', { executable: 'node', args: ['--version'] })).data
          .code,
        'COLLABORATION_CONFLICT',
      );
      for (const op of [
        'project.test',
        'project.build',
        'project.lint',
        'project.typecheck',
        'project.dev',
      ])
        assert.equal((await call(0, 'run', op)).data.code, 'COLLABORATION_CONFLICT', op);
      assert.equal(
        (await call(0, 'context', 'environment.info')).data.code,
        'COLLABORATION_CONFLICT',
      );
      const memory = await ok(0, 'context', 'project.memory');
      const saved = await ok(0, 'edit', 'project.task', {
        revision: memory.revision,
        task: { title: 'Owned task', status: 'in_progress', details: '' },
      });
      const task = saved.tasks.at(-1);
      const collision = await call(1, 'edit', 'project.task', {
        revision: saved.revision,
        task: { ...task, status: 'done' },
      });
      assert.equal(collision.data.code, 'COLLABORATION_CONFLICT');
      const second = await ok(0, 'context', 'session.start', {
        objective: 'Independent work',
        newSession: true,
      });
      assert.notEqual(second.sessionId, s.sessionId);
      assert.equal(
        (await call(0, 'read', 'file.read', { path: 'a.txt' })).data.code,
        'WORK_SESSION_REQUIRED',
      );
      assert.equal(
        (await call(1, 'read', 'file.read', { path: 'a.txt', sessionId: s.sessionId })).error,
        true,
      );
      await ok(0, 'context', 'session.end', { sessionId: second.sessionId });
      await ok(0, 'context', 'session.end', { summary: 'Backend finished' });
      assert.equal(
        (await call(0, 'read', 'file.read', { path: 'a.txt' })).data.code,
        'WORK_SESSION_REQUIRED',
      );
      await ok(1, 'edit', 'file.replaceMany', {
        path: 'a.txt',
        hash: fresh.hash,
        edits: [{ oldText: 'alpha', newText: 'beta' }],
      });
      await ok(1, 'edit', 'project.task', {
        revision: saved.revision,
        task: { ...task, status: 'done' },
      });
      await ok(1, 'context', 'collaboration.release');
      const job = await ok(1, 'run', 'command.run', {
        executable: 'node',
        args: ['-e', 'setTimeout(()=>{},2000)'],
        waitMs: 0,
        timeoutMs: 10000,
      });
      await ok(0, 'context', 'session.start', { objective: 'Another task' });
      assert.equal(
        (await call(0, 'context', 'collaboration.claim', { paths: ['a.txt'] })).data.code,
        'COLLABORATION_CONFLICT',
      );
      assert.equal((await call(1, 'context', 'session.end')).error, true);
      await ok(1, 'process', 'job.stop', { id: job.id });
      await ok(1, 'context', 'session.end');
      await ok(0, 'context', 'collaboration.claim', { paths: ['a.txt'] });
      f.router.clearOwner(a.agent, one.id);
      await ok(3, 'context', 'collaboration.status');
      assert.equal(
        (await call(0, 'read', 'file.read', { path: 'a.txt' })).data.code,
        'WORK_SESSION_REQUIRED',
      );
    } finally {
      await Promise.all(clients.map((c) => c.close().catch(() => {})));
      await gateway.stop();
      await f.close();
    }
  }
});
