import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  advertisedPorts,
  AuthorizedServers,
  localHttp,
  ownsListener,
  verifiedListenerAddress,
  windowsDescendants,
} from '../src/core/local-server';
import { Jobs } from '../src/jobs';
test('Windows ownership requires a live, time-consistent parent chain', () => {
  const rows = [
    { pid: 10, parent: 1, created: 1000 },
    { pid: 11, parent: 10, created: 1200 },
    { pid: 12, parent: 11, created: 1300 },
    { pid: 13, parent: 1, created: 1300 },
  ];
  assert.equal(windowsDescendants(rows, 10, 1000, [12]), true);
  assert.equal(windowsDescendants(rows, 10, 1000, [12, 13]), false);
  assert.equal(windowsDescendants(rows, 10, 100000, [12]), false);
  assert.equal(
    windowsDescendants([{ ...rows[0], created: 1400 }, ...rows.slice(1)], 10, 1400, [12]),
    false,
  );
});
test('candidate ports are bounded and never include remote addresses', () => {
  assert.deepEqual(
    advertisedPorts(
      'http://localhost:3000 http://127.0.0.1:3000 https://example.com:8080 http://0.0.0.0:65536 http://[::1]:5173',
    ),
    [3000, 5173],
  );
});
test('HTTP request is bounded, loopback-only, has no redirect and hides cookies', async () => {
  const s = createServer((req, res) => {
    res.setHeader('Set-Cookie', 'hidden=secret');
    if (req.url === '/redirect') {
      res.writeHead(302, { location: 'https://example.invalid/' }).end();
      return;
    }
    res.end('x'.repeat(130000));
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  try {
    const addr = s.address();
    assert.ok(addr && typeof addr !== 'string');
    const port = addr.port;
    const result = await localHttp({ port, method: 'GET', path: '/', timeoutMs: 5000 });
    assert.equal(result.truncated, true);
    assert.equal(result.body.length, 128000);
    assert.equal(result.headers['set-cookie'], undefined);
    // HTTPS must not silently downgrade to plaintext when a listener does not support TLS.
    await assert.rejects(
      localHttp({ port, protocol: 'https', method: 'GET', path: '/', timeoutMs: 1500 }),
      /Local HTTP request/,
    );
    assert.equal(
      (await localHttp({ port, method: 'GET', path: '/redirect', timeoutMs: 5000 })).status,
      302,
    );
    await assert.rejects(
      localHttp({ port, method: 'GET', path: '//example.invalid', timeoutMs: 5000 }),
      /Invalid/,
    );
    assert.equal(await ownsListener(2147483647, port), false);
    if (process.platform === 'win32') {
      assert.equal(
        await ownsListener(process.pid, port, Date.now() - process.uptime() * 1000),
        true,
      );
      assert.equal(await ownsListener(process.pid, port, 1), false);
    }
    const jobs = new Jobs();
    await assert.rejects(jobs.verifyServer('wrong', 'missing', port), /Unknown job/);
  } finally {
    await new Promise<void>((r) => s.close(() => r()));
  }
});
test('IPv6 loopback listeners are verified and reachable via verifyServer and requestServer', async () => {
  const probe = createServer((_, res) => res.end('ok'));
  const ipv6Available = await new Promise<boolean>((resolve) => {
    probe.once('error', () => resolve(false));
    probe.listen(0, '::1', () => resolve(true));
  });
  await new Promise<void>((r) => probe.close(() => r()));
  if (!ipv6Available) return;
  const jobs = new Jobs();
  try {
    const script =
      "const http=require('node:http');const s=http.createServer((req,res)=>res.end('v6:'+req.url));s.listen(0,'::1',()=>{const a=s.address();console.log('http://[::1]:'+a.port);});setInterval(()=>{},1000);";
    const job = jobs.start('a', process.execPath, ['-e', script], process.cwd(), 15000);
    let port = 0;
    for (let i = 0; i < 40 && !port; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const candidate = jobs.servers('a')[0];
      if (candidate) port = candidate.port;
    }
    assert.ok(port > 0);
    const verified = await jobs.verifyServer('a', job.id, port);
    assert.equal(verified.address, '::1');
    assert.equal(jobs.servers('a')[0].address, '::1');
    const response = await jobs.requestServer(
      'a',
      job.id,
      { port, method: 'GET', path: '/ping', timeoutMs: 5000 },
      () => {},
    );
    assert.equal(response.status, 200);
    assert.equal(response.body, 'v6:/ping');
    assert.equal(await verifiedListenerAddress(2147483647, port, Date.now()), undefined);
  } finally {
    await jobs.stopAll();
  }
});

test('authorized existing services are owner-scoped, pinned to the verified listener and revocable', async () => {
  let birth = 'start-1';
  let requested: unknown;
  const grants = new AuthorizedServers(
    async (pid, port) => ({ pid, port, birth, host: '127.0.0.1' }),
    async (input, signal) => {
      signal?.throwIfAborted();
      requested = input;
      return { status: 200, headers: {}, body: 'ok', durationMs: 1, truncated: false };
    },
  );
  const input = { method: 'GET' as const, path: '/', timeoutMs: 1000 };
  const active = () => true;
  await assert.rejects(
    grants.authorize('a', 123, 3000, 'http', () => false),
    /unavailable/,
  );
  const id = await grants.authorize('a', 123, 3000, 'https', active);
  assert.equal(grants.list('b').length, 0);
  await assert.rejects(grants.call('b', id, input, active), /unavailable/);
  assert.equal((await grants.call('a', id, input, active)).status, 200);
  assert.deepEqual(requested, { ...input, host: '127.0.0.1', port: 3000, protocol: 'https' });
  birth = 'start-2';
  await assert.rejects(grants.call('a', id, input, active), /Listener changed/);
  assert.equal(grants.list('a').length, 0);
  const second = await grants.authorize('a', 123, 3000, 'http', active);
  assert.throws(() => grants.revoke('b', second), /unavailable/);
  grants.clear('a');
  await assert.rejects(grants.call('a', second, input, active), /unavailable/);
});
