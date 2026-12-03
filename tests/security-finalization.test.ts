import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, writeFile, link, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redact, redactSlice, permissionPresets, rememberedCallKey } from '../src/policy';
import { applyPatch, emptyPatch, grantDecision, presetPatch } from '../src/core/access-model';
import { Registry } from '../src/registry';
import { Workspace } from '../src/workspace';
import { localHttp } from '../src/core/local-server';

test('credential redaction masks dotted and punctuation-containing values including sliced results', () => {
  const fixture = 'fixture.alpha?+*';
  const text = 'password="' + fixture + '"';
  assert.equal(redact(text), 'password="[REDACTED]"');
  const full = 'prefix ' + text + ' suffix';
  const cut = full.indexOf(fixture) + 8;
  assert.doesNotMatch(redactSlice(full, 0, cut), /fixture\./);
  assert.doesNotMatch(redactSlice(full, cut, full.length), /alpha\?/);
  assert.equal(redact('password: string'), 'password: string');
});

test('Safe and Auto preserve hard restrictions; preset changes clear remembered calls', () => {
  const ops = Registry.templateCatalog();
  const prior = {
    rules: permissionPresets.Developer,
    rememberedCalls: [rememberedCallKey('command.run', { executable: 'node' })],
  };
  for (const name of ['Safe', 'Auto'] as const) {
    const grant = applyPatch(prior, presetPatch(name, permissionPresets[name], ops), ops);
    assert.equal(grantDecision(ops, grant, 'ask', 'file.read'), 'allow');
    for (const op of ['file.write', 'command.run', 'command.shell', 'git.push']) {
      assert.equal(grantDecision(ops, grant, 'ask', op), name === 'Safe' ? 'block' : 'ask', op);
    }
    assert.equal(grant.rememberedCalls, undefined);
  }
  const denied = applyPatch(
    prior,
    { ...emptyPatch(), operations: { 'command.run': 'block' } },
    ops,
  );
  assert.equal(denied.rememberedCalls, undefined);
});

test('checked workspace reads reject hard-linked files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-read-check-'));
  try {
    await writeFile(join(root, 'original.txt'), 'synthetic fixture');
    await link(join(root, 'original.txt'), join(root, 'linked.txt'));
    const workspace = await Workspace.open(root);
    await assert.rejects(workspace.read('linked.txt'), /link|regular file|readable/i);
    await assert.rejects(workspace.stat('linked.txt'), /link|regular file|readable/i);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('local HTTP does not send request bytes when post-connect verification fails', async () => {
  let requests = 0;
  const server = createServer((_req, res) => {
    requests++;
    res.end('fixture');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const input = {
      protocol: 'http' as const,
      host: '127.0.0.1' as const,
      port: address.port,
      path: '/',
      method: 'POST' as const,
      body: 'synthetic fixture',
      timeoutMs: 3000,
    };
    let checked = 0;
    await assert.rejects(
      localHttp(input, undefined, async () => {
        checked++;
        throw Error('fixture ownership changed');
      }),
      /ownership changed/i,
    );
    assert.equal(checked, 1);
    assert.equal(requests, 0);
    const result = await localHttp(input, undefined, async () => {
      checked++;
    });
    assert.equal(result.status, 200);
    assert.equal(requests, 1);
    assert.equal(checked, 2);
  } finally {
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  }
});
