import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  avatarInitials,
  clientLabel,
  mergeClientInfo,
  oauthIdentity,
  manualIdentity,
  parseIdentity,
  publicUrl,
} from '../src/core/agent-identity';
import { AvatarCache, avatarUrls, publicIPv4, pngData, rasterData } from '../src/core/avatar-cache';
import { issueAgent, parsePersistedAgents, presets } from '../src/policy';
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8WQAAAAASUVORK5CYII=',
  'base64',
);
test('identity survives custom labels and validated OAuth profile migration', () => {
  const oauth = oauthIdentity('chatgpt');
  assert.equal(clientLabel(oauth), 'ChatGPT');
  assert.equal(mergeClientInfo(oauth, { name: 'Claude', version: '1' })?.type, 'chatgpt');
  const { agent } = issueAgent('Main', presets.Observer, 1, {
    ['a'.repeat(24)]: { generation: 'fixture', rules: presets.Observer },
  } as any);
  agent.identity = oauth;
  const restored = parsePersistedAgents([agent])[0];
  assert.equal(restored.name, 'Main');
  assert.equal(restored.identity?.type, 'chatgpt');
  assert.deepEqual(restored.workspaces, agent.workspaces);
  assert.equal(parseIdentity({ type: '__proto__', source: 'mcp' }), undefined);
  assert.equal(
    mergeClientInfo(manualIdentity('unknown'), { name: 'Cursor', version: '1' })?.type,
    'cursor',
  );
  assert.equal(avatarInitials('Build Assistant'), 'BA');
  assert.equal(clientLabel({ ...oauth, overrideType: 'claude' }), 'ChatGPT');
});
test('public image destinations reject private, credentialed and non HTTPS URLs', () => {
  for (const url of [
    'http://example.com/icon.png',
    'https://127.0.0.1/icon.png',
    'https://[::1]/',
    'https://localhost/',
    'https://a.internal/',
    'https://example.com:8080/icon.png',
    'https://user:pw@example.com/',
    'https://example.com/icon.png?token=abc',
    'https://example.com/#fragment',
  ])
    assert.equal(publicUrl(url), undefined, url);
  for (const ip of [
    '0.0.0.0',
    '127.1.2.3',
    '10.1.2.3',
    '169.254.169.254',
    '192.168.1.1',
    '172.16.0.1',
    '100.64.0.1',
    '198.18.0.1',
    '192.0.2.1',
    '203.0.113.1',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
  ])
    assert.equal(publicIPv4(ip), false, ip);
  assert.equal(publicIPv4('8.8.8.8'), true);
  assert.equal(publicUrl('https://example.com/icon.png'), 'https://example.com/icon.png');
});
test('bounded raster validation and cache persist, deduplicate, and fail safely', async () => {
  const data = pngData(pixel);
  assert.ok(data);
  assert.equal(pngData(Buffer.from('<svg/>')), undefined);
  const huge = Buffer.from(pixel);
  huge.writeUInt32BE(10000, 16);
  assert.equal(pngData(huge), undefined);
  const ico = Buffer.alloc(22 + pixel.length);
  ico.writeUInt16LE(1, 2);
  ico.writeUInt16LE(1, 4);
  ico.writeUInt32LE(pixel.length, 14);
  ico.writeUInt32LE(22, 18);
  pixel.copy(ico, 22);
  assert.equal(rasterData(ico), data);
  const id = mergeClientInfo(undefined, {
    name: 'Local helper',
    websiteUrl: 'https://example.com',
    icons: [{ src: 'https://example.com/icon.png' }],
  })!;
  assert.equal(avatarUrls(id)[0], 'https://example.com/icon.png');
  assert.equal(avatarUrls(oauthIdentity('chatgpt')).length, 0);
  let calls = 0,
    persisted: unknown;
  const cache = new AvatarCache(
    undefined,
    async (e) => {
      persisted = e;
    },
    async () => {
      calls++;
      return data;
    },
  );
  assert.deepEqual(await Promise.all([cache.resolve(id), cache.resolve(id)]), [data, data]);
  assert.equal(calls, 1);
  assert.equal(cache.get(id), data);
  await new Promise((r) => setImmediate(r));
  const restarted = new AvatarCache(
    persisted,
    async () => {},
    async () => {
      throw Error('should not fetch');
    },
  );
  assert.equal(restarted.get(id), data);
  assert.equal(await restarted.resolve(id), data);
  const failed = new AvatarCache(
    undefined,
    async () => {},
    async () => {
      calls++;
      return undefined;
    },
  );
  await failed.resolve(id);
  const count = calls;
  await failed.resolve(id);
  assert.equal(calls, count);
  assert.equal(await failed.resolve(id, () => false), undefined);
});
