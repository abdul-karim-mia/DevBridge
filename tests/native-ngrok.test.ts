import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { NativeNgrok, outsideRoots, loadNativeNgrok } from '../src/core/native-ngrok';

test('native provider is explicitly scoped to an external trusted package and stable hostname', async () => {
  const root = resolve('project');
  assert.equal(outsideRoots(resolve(root, 'sdk'), [root]), false);
  assert.equal(outsideRoots(resolve('machine', 'sdk'), [root]), true);
  await assert.rejects(loadNativeNgrok('relative/path', []), /absolute/);
  let closed = 0;
  let options: Record<string, unknown> = {};
  const native = new NativeNgrok(
    async () => ({
      forward: async (input) => {
        options = input;
        return {
          url: () => 'https://stable.example.test',
          close: async () => {
            closed++;
          },
        };
      },
    }),
    1000,
  );
  await assert.rejects(
    native.start('sdk', [], 1234, 'http://stable.example.test', 'token'),
    /stable HTTPS/,
  );
  assert.equal(
    await native.start('sdk', [], 1234, 'https://stable.example.test', 'token'),
    'https://stable.example.test/mcp',
  );
  assert.equal(options.addr, 'http://127.0.0.1:1234');
  assert.equal(options.domain, 'stable.example.test');
  assert.equal(options.authtoken, 'token');
  assert.equal(options.authtoken_from_env, false);
  await native.stop();
  await native.stop();
  assert.equal(closed, 1);
});
test('native provider closes mismatched endpoints and late cancelled startup', async () => {
  let closed = 0;
  const listener = {
    url: () => 'https://wrong.example.test',
    close: async () => {
      closed++;
    },
  };
  const native = new NativeNgrok(async () => ({ forward: async () => listener }), 100);
  await assert.rejects(
    native.start('sdk', [], 1234, 'https://stable.example.test', 'token'),
    /unexpected public hostname/,
  );
  assert.equal(closed, 1);
  const controller = new AbortController();
  const slow = new NativeNgrok(
    async () => ({
      forward: async () => {
        await delay(30);
        return listener;
      },
    }),
    500,
  );
  const start = slow.start(
    'sdk',
    [],
    1234,
    'https://stable.example.test',
    'token',
    controller.signal,
  );
  await delay(5);
  controller.abort();
  await assert.rejects(start, /cancelled/);
  assert.equal(closed, 2);
});
test('native provider does not replace a listener whose close failed', async () => {
  let calls = 0,
    closingFails = true;
  const native = new NativeNgrok(
    async () => ({
      forward: async () => {
        calls++;
        return {
          url: () => 'https://stable.example.test',
          close: async () => {
            if (closingFails) throw Error('close failed');
          },
        };
      },
    }),
    100,
  );
  await native.start('sdk', [], 1234, 'https://stable.example.test', 'token');
  await assert.rejects(
    native.start('sdk', [], 1234, 'https://stable.example.test', 'token'),
    /close failed/,
  );
  assert.equal(calls, 1);
  closingFails = false;
  await native.stop();
});
