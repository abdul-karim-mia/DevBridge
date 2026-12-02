import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  advertisedPorts,
  localHttp,
  ownsListener,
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
