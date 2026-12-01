import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NGROK_SECRET,
  NGROK_CONFIG,
  ngrokEnvironment,
  updateNgrokSecret,
  validateAuthtoken,
} from '../src/credentials';
import { providerFailure } from '../src/provider-errors';
import { extractTunnelUrl } from '../src/tunnel';
import { Form, validateForm, inbound } from '../src/ui/protocol';
const dummy = 'synthetic_token_for_test_only';
test('ngrok credentials use secret storage, replace and remove without exposing the previous value', async () => {
  const saved = new Map<string, string>();
  const secrets = {
    get: async (key: string) => saved.get(key),
    store: async (key: string, value: string) => {
      saved.set(key, value);
    },
    delete: async (key: string) => {
      saved.delete(key);
    },
  };
  await updateNgrokSecret(secrets, 'replace', ' ' + dummy + ' ');
  assert.equal(saved.get(NGROK_SECRET), dummy);
  await updateNgrokSecret(secrets, 'keep', '');
  assert.equal(saved.get(NGROK_SECRET), dummy);
  await assert.rejects(
    updateNgrokSecret(secrets, 'replace', 'ngrok config add-authtoken ' + dummy),
  );
  assert.equal(saved.get(NGROK_SECRET), dummy);
  await updateNgrokSecret(secrets, 'remove', '');
  assert.equal(saved.size, 0);
  assert.throws(() => validateAuthtoken('abc'));
  assert.throws(() => validateAuthtoken(dummy + '\nother'));
  assert.doesNotMatch(NGROK_CONFIG, /authtoken|api_key/);
  assert.match(NGROK_CONFIG, /web_addr: false/);
});
test('ngrok credential is scoped to the subprocess environment and not inherited by unrelated commands', () => {
  const base = { PATH: 'test', ngrok_authtoken: 'old', NGROK_API_KEY: 'old-key' };
  const env = ngrokEnvironment(base, dummy);
  assert.equal(env.NGROK_AUTHTOKEN, dummy);
  assert.equal(env.ngrok_authtoken, undefined);
  assert.equal(env.NGROK_API_KEY, undefined);
  assert.equal(base.ngrok_authtoken, 'old');
  assert.equal(base.NGROK_API_KEY, 'old-key');
  assert.equal(env.PATH, 'test');
  assert.deepEqual(ngrokEnvironment(base), base);
});
test('provider failures classify auth, quotas, provisioning and network without exposing raw logs', () => {
  const cases = [
    ['ngrok', 'ERR_NGROK_4018', 'authentication'],
    ['ngrok', 'ERR_NGROK_107', 'authentication'],
    ['ngrok', 'ERR_NGROK_108', 'quota'],
    [
      'Cloudflare Quick Tunnel',
      'quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed',
      'rate-limit',
    ],
    ['ngrok', 'DNS timeout', 'network'],
    ['ngrok', 'unknown flag', 'configuration'],
  ] as const;
  for (const [provider, output, kind] of cases) {
    const result = providerFailure(provider, output + ' ' + dummy);
    assert.equal(result.kind, kind);
    assert.ok(!result.message.includes(dummy));
  }
  assert.equal(providerFailure('ngrok', '', 'spawn').kind, 'binary');
  assert.equal(providerFailure('ngrok', '', 'routing').kind, 'routing');
  assert.ok(!providerFailure('ngrok', dummy).message.includes(dummy));
});
test('ngrok form requires the token only when replacing it for the selected provider', () => {
  const form: Form = {
    title: 'Connection',
    fields: [
      {
        key: 'provider',
        label: 'Provider',
        kind: 'choice',
        options: [
          { value: 'Localhost', label: 'Localhost' },
          { value: 'ngrok', label: 'ngrok' },
        ],
      },
      {
        key: 'mode',
        label: 'Credential',
        kind: 'choice',
        options: [
          { value: 'keep', label: 'Keep' },
          { value: 'replace', label: 'Replace' },
        ],
      },
      {
        key: 'token',
        label: 'Authtoken',
        kind: 'password',
        required: true,
        when: [
          { key: 'provider', values: ['ngrok'] },
          { key: 'mode', values: ['replace'] },
        ],
      },
    ],
    initial: { provider: 'Localhost', mode: 'replace', token: '' },
    submit: 'Save',
  };
  assert.doesNotThrow(() => validateForm(form, form.initial));
  assert.throws(() => validateForm(form, { ...form.initial, provider: 'ngrok' }), /Authtoken/);
  assert.doesNotThrow(() =>
    validateForm(form, { ...form.initial, provider: 'ngrok', mode: 'keep' }),
  );
  assert.doesNotThrow(() =>
    validateForm(form, { ...form.initial, provider: 'ngrok', token: dummy }),
  );
  assert.equal(
    inbound.safeParse({
      type: 'link',
      id: '48140f4a-17cb-4719-830c-cbc9e21beb05',
      link: 'ngrokToken',
    }).success,
    true,
  );
  assert.equal(
    inbound.safeParse({
      type: 'link',
      id: '48140f4a-17cb-4719-830c-cbc9e21beb05',
      link: 'https://malicious.example',
    }).success,
    false,
  );
});

test('tunnel URL extraction and extended ngrok error classification', () => {
  const log =
    '{"msg":"connecting","url":"https://ignored.example"}\n{"msg":"started tunnel","url":"https://my-app.ngrok-free.dev"}\n';
  assert.equal(extractTunnelUrl('ngrok', log), 'https://my-app.ngrok-free.dev');
  assert.equal(
    extractTunnelUrl('ngrok', '{"msg":"connecting","url":"https://ignored.example"}\n'),
    undefined,
  );
  assert.equal(
    extractTunnelUrl('Cloudflare Quick Tunnel', 'ready https://alpha-beta.trycloudflare.com ok'),
    'https://alpha-beta.trycloudflare.com',
  );
  assert.equal(
    extractTunnelUrl(
      'Cloudflare Named Tunnel',
      'Registered tunnel connection',
      'https://mcp.example.com',
    ),
    'https://mcp.example.com',
  );
  assert.equal(providerFailure('ngrok', 'ERR_NGROK_334').kind, 'configuration');
  assert.equal(providerFailure('ngrok', 'ERR_NGROK_3004').kind, 'routing');
  assert.equal(providerFailure('ngrok', 'ERR_NGROK_3200').kind, 'routing');
});
