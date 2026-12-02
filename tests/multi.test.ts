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

test('macOS case and Unicode workspace aliases cannot overlap grants', () => {
  const base = join(tmpdir(), 'DevBridge', 'Café');
  assert.equal(overlaps(base, join(tmpdir(), 'devbridge', 'Cafe\u0301', 'nested'), 'darwin'), true);
  assert.equal(overlaps(base, join(tmpdir(), 'DevBridge', 'other'), 'darwin'), false);
});
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'devbridge-multi-'));
  const agents: Agent[] = [];
  const jobs = new Jobs();
  const router = new WorkspaceRouter(
    jobs,
    (a) => agents.includes(a) && !a.paused && a.expires > Date.now(),
  );
  const roots = [];
  for (const name of ['one', 'two']) {
    const location = join(dir, name);
    await mkdir(location);
    const workspace = await Workspace.open(location);
    const id = rootId(workspace.root);
    await workspace.create('a.txt', name);
    const registry = new Registry({
      workspace,
      jobs,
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
      assert.ok(catalog.every((x) => x.tools.length === 9));
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          clients[i % 2].callTool({
            name: 'read',
            arguments: { operation: 'file.read', args: { path: 'a.txt' } },
          }),
        ),
      );
      for (let i = 0; i < results.length; i++) {
        assert.notEqual(results[i].isError, true);
        assert.match(JSON.stringify(results[i]), i % 2 ? /two/ : /one/);
      }
      const denied = await clients[1].callTool({
        name: 'read',
        arguments: { operation: 'file.read', workspace: one.id, args: { path: 'a.txt' } },
      });
      assert.equal(denied.isError, true);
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
test('legacy SSE authenticates the stream and its message session separately', async () => {
  const f = await fixture(),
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
    const result = await client.callTool({
      name: 'read',
      arguments: { operation: 'file.read', args: { path: 'a.txt' } },
    });
    assert.match(JSON.stringify(result), /one/);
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
test('standalone folders require approval for native file writes and omit unavailable editor tools', async () => {
  const f = await fixture(),
    [one] = f.roots;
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
    forceWriteApproval: true,
  });
  f.router.add({ ...one, registry, kind: 'folder' });
  const { agent } = issueAgent(
    'a',
    presets.Developer,
    1,
    f.router.grants([one.id], presets.Developer),
  );
  f.agents.push(agent);
  try {
    await assert.rejects(
      f.router.call(agent, 'edit', 'file.create', { path: 'new.txt', content: 'x' }, 12000),
      /Permission denied/,
    );
    assert.equal(approvals, 1);
    assert.equal(f.router.discover(agent, '', 'code.symbols', 0, one.id).length, 0);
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
