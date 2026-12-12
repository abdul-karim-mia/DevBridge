import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { get } from 'node:http';
import { oauthPage } from '../src/core/oauth-page';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OAuthServer,
  validRedirect,
  type ClientProfile,
  type Registration,
  type OAuthState,
  parseOAuthState,
} from '../src/core/oauth';
import { OAuthVault, mergeOAuthStates } from '../src/core/oauth-vault';
import { Gateway } from '../src/server';
import { Registry } from '../src/registry';
import { Workspace } from '../src/workspace';
import { Jobs } from '../src/jobs';
import { issueAgent, presets, type Agent } from '../src/policy';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const endpoint = 'https://example.test/mcp';
const redirect = 'https://claude.ai/api/mcp/auth_callback';
const chatRedirect = 'https://chatgpt.com/connector_platform_oauth_redirect';
const gemRedirect = 'https://oauth-redirect.googleusercontent.com/r/example';
async function fixture(fn: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const f = await setup();
  try {
    await fn(f);
  } finally {
    await f.close();
  }
}
async function setup(state?: OAuthState, persist?: (state: OAuthState) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-oauth-')),
    agents: Agent[] = state ? parseOAuthState(state).sessions.map((s) => s.agent) : [],
    jobs = new Jobs();
  const workspace = await Workspace.open(root);
  await workspace.create('hello.txt', 'synthetic OAuth fixture');
  const registry = new Registry({
    workspace,
    jobs,
    active: (a) => agents.includes(a) && !a.paused,
    approve: async () => false,
    audit: () => {},
  });
  const gateway = new Gateway(
    registry,
    () => agents,
    () => 12000,
  );
  const revoke = (a: Agent) => {
    const i = agents.indexOf(a);
    if (i >= 0) agents.splice(i, 1);
    gateway.cancelOwner(a.id);
  };
  const oauth = new OAuthServer(
    endpoint,
    (a) => agents.includes(a) && a.expires > Date.now(),
    revoke,
    async (input) => {
      const id = String(input);
      return new Response(
        JSON.stringify({
          client_id: id,
          redirect_uris: [chatRedirect],
          token_endpoint_auth_method: 'private_key_jwt',
          token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    },
    persist,
  );
  if (state) oauth.restore(state, agents);
  gateway.setOAuth(oauth);
  const base = 'http://127.0.0.1:' + (await gateway.start());
  let approved = 0;
  const arm = (
    profile: ClientProfile,
    mode: Registration,
    callback?: string,
    secret = false,
    deny = false,
  ) =>
    oauth.arm(
      profile,
      mode,
      async (info) => {
        assert.match(info.comparison, /^[A-F0-9]{8}$/);
        approved++;
        if (deny) return;
        const a = issueAgent(
          'OAuth fixture',
          presets.Observer,
          1,
          {
            ['a'.repeat(24)]: { generation: 'fixture-generation', rules: { ...presets.Observer } },
          },
          'oauth',
        ).agent;
        agents.push(a);
        return a;
      },
      callback,
      secret,
    );
  const form = (
    p: Record<string, string>,
    headers: Record<string, string> = {},
    route = '/token',
  ) =>
    fetch(base + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
      body: new URLSearchParams(p),
    });
  const register = async (r: string, method = 'none') =>
    fetch(base + '/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uris: [r],
        token_endpoint_auth_method: method,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    });
  const authorize = async (
    id: string,
    callback: string,
    extra: Record<string, string> = {},
    browser = false,
  ) => {
    const verifier = randomBytes(32).toString('base64url');
    const query = new URLSearchParams({
      client_id: id,
      redirect_uri: callback,
      response_type: 'code',
      state: 'fixture-state',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      resource: endpoint,
      scope: 'mcp',
      ...extra,
    });
    const response = await fetch(base + '/authorize?' + query, { redirect: 'manual' });
    if (!response.ok) return { response, verifier, code: '', location: undefined };
    const html = await response.text();
    assert.equal(oauth.pairingStatus, undefined, 'Pairing closes when authorization begins');
    const poll = /\/oauth\/pending\?id=[A-Za-z0-9_-]{43}/.exec(html)?.[0];
    assert.ok(poll);
    assert.match(html, /Connect to DevBridge/);
    assert.match(html, /Verification code/);
    assert.equal((html.match(/<span aria-hidden="true">[A-F0-9]<\/span>/g) || []).length, 8);
    assert.match(response.headers.get('content-security-policy') || '', /script-src 'nonce-/);
    for (let i = 0; i < 20; i++) {
      if (browser) {
        const result = await new Promise<{ status: number; html: string }>((resolve, reject) => {
          get(
            base + poll,
            { headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate' } },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (c) => chunks.push(Buffer.from(c)));
              res.on('end', () =>
                resolve({
                  status: res.statusCode || 0,
                  html: Buffer.concat(chunks).toString('utf8'),
                }),
              );
              res.on('error', reject);
            },
          ).on('error', reject);
        });
        assert.equal(result.status, 200);
        const href = /<a class="continue" href="([^"]+)"/.exec(result.html)?.[1];
        if (href) {
          const location = new URL(href.replaceAll('&amp;', '&'));
          assert.match(
            result.html,
            location.searchParams.has('code') ? /Connection authorized/ : /Connection denied/,
          );
          return { response, verifier, code: location.searchParams.get('code') || '', location };
        }
        await new Promise((r) => setTimeout(r, 20));
        continue;
      }
      const result = await fetch(base + poll, { redirect: 'manual' });
      if (result.status === 302) {
        const location = new URL(result.headers.get('location')!);
        return { response, verifier, code: location.searchParams.get('code') || '', location };
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    throw Error('No OAuth callback');
  };
  const connect = async (access: string, direct = false) => {
    const c = new Client({ name: 'fixture', version: '1' });
    await c.connect(
      new StreamableHTTPClientTransport(
        new URL(base + '/mcp' + (direct ? '?access_token=' + access : '')),
        { requestInit: direct ? {} : { headers: { Authorization: 'Bearer ' + access } } },
      ),
    );
    return c;
  };
  return {
    base,
    oauth,
    agents,
    arm,
    form,
    register,
    authorize,
    connect,
    revoke,
    approvals: () => approved,
    close: async () => {
      await gateway.stop();
      await jobs.stopAll();
      await rm(root, { recursive: true, force: true });
    },
  };
}
test('OAuth page states render escaped labels and preserve validated browser callbacks', async () =>
  fixture(async (f) => {
    const escaped = oauthPage(
      {
        state: 'waiting',
        profile: 'token',
        name: '<script>bad</script>',
        comparison: '1234ABCD',
        poll: '/oauth/pending?id=fixture',
      },
      'fixture',
    );
    assert.ok(escaped.includes('&lt;script&gt;bad&lt;/script&gt;'));
    assert.ok(!escaped.includes('<script>bad</script>'));
    assert.match(escaped, /prefers-reduced-motion/);
    const expired = await fetch(f.base + '/oauth/pending?id=missing');
    assert.match(await expired.text(), /Authorization expired/);
    assert.match(expired.headers.get('content-security-policy') || '', /script-src 'none'/);
    for (const deny of [false, true]) {
      f.arm('claude', 'dcr', undefined, false, deny);
      const registration = await f.register(redirect);
      const { client_id } = await registration.json();
      const result = await f.authorize(client_id, redirect, {}, true);
      assert.equal(result.location?.searchParams.get('state'), 'fixture-state');
      assert.equal(result.location?.searchParams.get('iss'), 'https://example.test');
      assert.equal(result.location?.searchParams.has('code'), !deny);
      assert.equal(result.location?.searchParams.get('error'), deny ? 'access_denied' : null);
    }
  }));
test('OAuth discovery and DCR require pairing; real MCP connection, PKCE, refresh replay and existing tokens', async () =>
  fixture(async (f) => {
    const unauthorized = await fetch(f.base + '/mcp', { method: 'POST' });
    assert.equal(unauthorized.status, 401);
    assert.match(
      unauthorized.headers.get('www-authenticate')!,
      /resource_metadata="https:\/\/example.test\/.well-known\/oauth-protected-resource\/mcp"/,
    );
    const metadata = await (await fetch(f.base + '/.well-known/oauth-authorization-server')).json();
    assert.equal(metadata.issuer, 'https://example.test');
    assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);
    assert.equal((await f.register(redirect)).status, 403);
    f.arm('claude', 'dcr');
    assert.equal(f.oauth.pairingStatus?.profile, 'Claude Web');
    assert.ok((f.oauth.pairingStatus?.expiresAt || 0) > Date.now());
    assert.equal((await f.register('https://evil.example/callback')).status, 400);
    const registration = await f.register(redirect);
    assert.equal(registration.status, 201);
    const { client_id } = await registration.json();
    const bad = await f.authorize(client_id, redirect, { resource: 'https://other.example/mcp' });
    assert.equal(bad.response.status, 400);
    assert.equal(f.approvals(), 0);
    const auth = await f.authorize(client_id, redirect);
    assert.ok(auth.code);
    assert.equal(auth.location?.searchParams.get('iss'), 'https://example.test');
    assert.equal(auth.location?.searchParams.get('state'), 'fixture-state');
    assert.equal(f.approvals(), 1);
    const exchange = {
      grant_type: 'authorization_code',
      code: auth.code,
      client_id,
      redirect_uri: redirect,
      code_verifier: auth.verifier,
      resource: endpoint,
    };
    assert.equal((await f.form({ ...exchange, code_verifier: 'x'.repeat(43) })).status, 400);
    assert.equal((await f.form({ ...exchange, redirect_uri: chatRedirect })).status, 400);
    const response = await f.form(exchange);
    assert.equal(response.status, 200);
    const tokens = await response.json();
    assert.equal((await f.form(exchange)).status, 400);
    const c = await f.connect(tokens.access_token);
    try {
      const tools = (await c.listTools()).tools;
      assert.equal(tools.length, 9);
      assert.deepEqual(tools[0]._meta?.securitySchemes, [{ type: 'oauth2', scopes: ['mcp'] }]);
      const result = await c.callTool({
        name: 'read',
        arguments: { operation: 'file.read', args: { path: 'hello.txt' } },
      });
      assert.match(JSON.stringify(result), /synthetic OAuth fixture/);
      const denied = await c.callTool({
        name: 'edit',
        arguments: { operation: 'file.create', args: { path: 'no.txt', content: 'denied' } },
      });
      assert.equal(denied.isError, true);
    } finally {
      await c.close();
    }
    const refresh = {
      grant_type: 'refresh_token',
      client_id,
      refresh_token: tokens.refresh_token,
      resource: endpoint,
    };
    const second = await (await f.form(refresh)).json();
    assert.ok(second.access_token);
    assert.equal(f.oauth.authenticate(tokens.access_token), undefined);
    assert.ok(f.oauth.authenticate(second.access_token));
    assert.equal((await f.form(refresh)).status, 400);
    assert.equal(f.oauth.authenticate(second.access_token), undefined);
    for (const mode of ['manual', 'direct'] as const) {
      const issued = issueAgent('old token', presets.Observer, 1, undefined, mode);
      f.agents.push(issued.agent);
      const old = await f.connect(issued.token, mode === 'direct');
      try {
        assert.equal((await old.listTools()).tools.length, 9);
      } finally {
        await old.close();
      }
    }
  }));
test('OAuth rejects an authorization code expiring while the token body is read', async (t) =>
  fixture(async (f) => {
    f.arm('claude', 'dcr');
    const { client_id } = await (await f.register(redirect)).json();
    const auth = await f.authorize(client_id, redirect);
    assert.ok(auth.code);
    let now = Date.now();
    const clock = t.mock.method(Date, 'now', () => now);
    try {
      const form = new URLSearchParams({
        grant_type: 'authorization_code',
        client_id,
        code: auth.code,
        redirect_uri: redirect,
        code_verifier: auth.verifier,
      }).toString();
      const req = {
        url: '/token',
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        async *[Symbol.asyncIterator]() {
          now += 61_000;
          yield Buffer.from(form);
        },
      } as unknown as Parameters<OAuthServer['handle']>[0];
      let status = 0;
      let response = '';
      const res = {
        setHeader() {},
        writeHead(code: number) {
          status = code;
          return this;
        },
        end(value: string) {
          response = value;
        },
      } as unknown as Parameters<OAuthServer['handle']>[1];
      assert.equal(await f.oauth.handle(req, res), true);
      assert.equal(status, 400);
      assert.deepEqual(JSON.parse(response), { error: 'invalid_grant' });
      assert.equal(f.oauth.snapshot().sessions.length, 0);
    } finally {
      clock.mock.restore();
    }
  }));
test('manual Gemini client requires secret, supports refresh and revocation', async () =>
  fixture(async (f) => {
    const reg = f.arm('gemini', 'manual', gemRedirect, true)!;
    const a = await f.authorize(reg.clientId, gemRedirect);
    assert.ok(a.code);
    const exchange = {
      grant_type: 'authorization_code',
      client_id: reg.clientId,
      redirect_uri: gemRedirect,
      code: a.code,
      code_verifier: a.verifier,
    };
    assert.equal((await f.form(exchange)).status, 401);
    const result = await f.form({ ...exchange, client_secret: reg.clientSecret! });
    assert.equal(result.status, 200);
    const t = await result.json();
    assert.ok(f.oauth.authenticate(t.access_token));
    assert.equal(
      (
        await f.form(
          { client_id: reg.clientId, client_secret: reg.clientSecret!, token: t.refresh_token },
          {},
          '/revoke',
        )
      ).status,
      200,
    );
    assert.equal(f.oauth.authenticate(t.access_token), undefined);
  }));
test('CIMD public method from plural metadata and local denial', async () =>
  fixture(async (f) => {
    f.arm('chatgpt', 'cimd', undefined, false, true);
    const id = 'https://chatgpt.com/oauth/client.json';
    const bad = await f.authorize('https://evil.example/client.json', chatRedirect);
    assert.equal(bad.response.status, 400);
    const a = await f.authorize(id, chatRedirect);
    assert.equal(a.location?.searchParams.get('error'), 'access_denied');
    assert.equal(a.location?.searchParams.get('iss'), 'https://example.test');
    assert.equal(f.agents.length, 0);
    f.arm('chatgpt', 'cimd');
    const next = await f.authorize(id, chatRedirect);
    assert.ok(next.code);
    const t = await (
      await f.form({
        grant_type: 'authorization_code',
        client_id: id,
        redirect_uri: chatRedirect,
        code: next.code,
        code_verifier: next.verifier,
      })
    ).json();
    assert.ok(f.oauth.authenticate(t.access_token));
    const agent = f.agents[0];
    agent.paused = true;
    assert.equal(f.oauth.authenticate(t.access_token), undefined);
    agent.paused = false;
    f.oauth.forget(agent);
    assert.equal(f.oauth.authenticate(t.access_token), undefined);
  }));

test('all OAuth modes restore client identity, permissions and rotating tokens after gateway restart', async () => {
  for (const mode of ['cimd', 'dcr', 'manual'] as const) {
    const secrets = new Map<string, string>();
    const storage = {
      get: async (key: string) => secrets.get(key),
      store: async (key: string, value: string) => {
        secrets.set(key, value);
      },
      delete: async (key: string) => {
        secrets.delete(key);
      },
    };
    const vault = new OAuthVault(storage, 'workspace-A', async () => {});
    const persist = (state: OAuthState) => vault.write(state);
    const first = await setup(undefined, persist);
    let id = '',
      clientSecret: string | undefined,
      initial: any,
      current: any;
    const profile = mode === 'cimd' ? 'chatgpt' : mode === 'manual' ? 'gemini' : 'claude';
    const callback =
      profile === 'chatgpt' ? chatRedirect : profile === 'gemini' ? gemRedirect : redirect;
    try {
      const manual = first.arm(
        profile,
        mode,
        mode === 'manual' ? callback : undefined,
        mode === 'manual',
      );
      if (mode === 'manual') {
        id = manual!.clientId;
        clientSecret = manual!.clientSecret;
      } else if (mode === 'dcr') {
        const registered = await (await first.register(callback, 'client_secret_basic')).json();
        id = registered.client_id;
        clientSecret = registered.client_secret;
      } else id = 'https://chatgpt.com/oauth/client.json';
      const auth = await first.authorize(id, callback);
      const credentials =
        mode === 'dcr'
          ? {}
          : { client_id: id, ...(clientSecret ? { client_secret: clientSecret } : {}) };
      const headers: Record<string, string> =
        mode === 'dcr'
          ? { Authorization: 'Basic ' + Buffer.from(id + ':' + clientSecret).toString('base64') }
          : {};
      const exchange = await first.form(
        {
          grant_type: 'authorization_code',
          code: auth.code,
          redirect_uri: callback,
          code_verifier: auth.verifier,
          ...credentials,
        },
        headers,
      );
      assert.equal(exchange.status, 200);
      initial = await exchange.json();
      const stored = await vault.load();
      assert.equal(stored?.sessions.length, 1);
      assert.equal(stored?.sessions[0].client.id, id);
      assert.equal(stored?.sessions[0].agent.identity?.type, profile);
      assert.equal(stored?.sessions[0].agent.identity?.source, 'oauth');
      const encryptedInput = secrets.get(vault.key)!;
      assert.ok(!encryptedInput.includes(initial.access_token));
      assert.ok(!encryptedInput.includes(initial.refresh_token));
      if (clientSecret) assert.ok(!encryptedInput.includes(clientSecret));
      assert.deepEqual(stored?.sessions[0].agent.rules, presets.Observer);
    } finally {
      await first.close();
    }
    const saved = (await vault.load())!;
    const other = new OAuthServer(
      'https://other.example/mcp',
      () => true,
      () => {},
    );
    assert.throws(
      () =>
        other.restore(
          saved,
          saved.sessions.map((s) => s.agent),
        ),
      /resource changed/,
    );
    assert.equal(other.authenticate(initial.access_token), undefined);
    assert.equal(await new OAuthVault(storage, 'workspace-B', async () => {}).load(), undefined);
    const second = await setup(saved, persist);
    try {
      assert.equal(second.approvals(), 0);
      assert.ok(second.oauth.authenticate(initial.access_token));
      const c = await second.connect(initial.access_token);
      try {
        const read = await c.callTool({
          name: 'read',
          arguments: { operation: 'file.read', args: { path: 'hello.txt' } },
        });
        assert.match(JSON.stringify(read), /synthetic OAuth fixture/);
        const denied = await c.callTool({
          name: 'edit',
          arguments: { operation: 'file.create', args: { path: 'denied.txt', content: 'no' } },
        });
        assert.equal(denied.isError, true);
      } finally {
        await c.close();
      }
      const credentials =
        mode === 'dcr'
          ? {}
          : { client_id: id, ...(clientSecret ? { client_secret: clientSecret } : {}) };
      const headers: Record<string, string> =
        mode === 'dcr'
          ? { Authorization: 'Basic ' + Buffer.from(id + ':' + clientSecret).toString('base64') }
          : {};
      const response = await second.form(
        { grant_type: 'refresh_token', refresh_token: initial.refresh_token, ...credentials },
        headers,
      );
      assert.equal(response.status, 200);
      current = await response.json();
      assert.equal(second.oauth.authenticate(initial.access_token), undefined);
      assert.ok(second.oauth.authenticate(current.access_token));
    } finally {
      await second.close();
    }
    const rotated = (await vault.load())!;
    const third = await setup(rotated, persist);
    try {
      assert.ok(third.oauth.authenticate(current.access_token));
      const credentials =
        mode === 'dcr'
          ? {}
          : { client_id: id, ...(clientSecret ? { client_secret: clientSecret } : {}) };
      const headers: Record<string, string> =
        mode === 'dcr'
          ? { Authorization: 'Basic ' + Buffer.from(id + ':' + clientSecret).toString('base64') }
          : {};
      const replay = await third.form(
        { grant_type: 'refresh_token', refresh_token: initial.refresh_token, ...credentials },
        headers,
      );
      assert.equal(replay.status, 400);
      assert.equal(third.oauth.authenticate(current.access_token), undefined);
      assert.equal((await vault.load())?.sessions.length, 0);
    } finally {
      await third.close();
    }
    const fourth = await setup((await vault.load())!, persist);
    try {
      assert.equal(fourth.oauth.authenticate(current.access_token), undefined);
    } finally {
      await fourth.close();
    }
  }
});
test('restored expired access can refresh; paused and expired grants cannot', async () => {
  let saved: OAuthState | undefined;
  const first = await setup(undefined, async (s) => {
    saved = s;
  });
  let tokens: any, id: string;
  try {
    const c = first.arm('gemini', 'manual', gemRedirect)!;
    id = c.clientId;
    const a = await first.authorize(id, gemRedirect);
    tokens = await (
      await first.form({
        grant_type: 'authorization_code',
        client_id: id,
        redirect_uri: gemRedirect,
        code: a.code,
        code_verifier: a.verifier,
      })
    ).json();
  } finally {
    await first.close();
  }
  assert.ok(saved);
  const expiredAccess = structuredClone(saved);
  expiredAccess.sessions[0].expires = Date.now() - 1;
  const second = await setup(expiredAccess);
  try {
    assert.equal(second.oauth.authenticate(tokens.access_token), undefined);
    const r = await second.form({
      grant_type: 'refresh_token',
      client_id: id!,
      refresh_token: tokens.refresh_token,
    });
    assert.equal(r.status, 200);
  } finally {
    await second.close();
  }
  const paused = structuredClone(saved);
  paused.sessions[0].agent.paused = true;
  const third = await setup(paused);
  try {
    assert.equal(third.oauth.authenticate(tokens.access_token), undefined);
    assert.equal(
      (
        await third.form({
          grant_type: 'refresh_token',
          client_id: id!,
          refresh_token: tokens.refresh_token,
        })
      ).status,
      400,
    );
  } finally {
    await third.close();
  }
  const expired = structuredClone(saved);
  expired.sessions[0].agent.expires = Date.now() - 1;
  assert.equal(parseOAuthState(expired).sessions.length, 0);
  const corrupt = structuredClone(saved);
  corrupt.sessions[0].client.redirects = ['https://evil.example/callback'];
  assert.throws(() => parseOAuthState(corrupt));
});
test('OAuth resource vaults are shared across workspaces and isolated across endpoints', () => {
  const secrets = {
    get: async () => undefined,
    store: async () => {},
    delete: async () => {},
  };
  const first = new OAuthVault(secrets, 'global-profile\\0' + endpoint, async () => {});
  const same = new OAuthVault(secrets, 'global-profile\\0' + endpoint, async () => {});
  const other = new OAuthVault(secrets, 'global-profile\\0https://other.test/mcp', async () => {});
  assert.equal(first.key, same.key);
  assert.notEqual(first.key, other.key);
});

test('shared OAuth migration merges workspace grants and keeps the newest rotated token', () => {
  const base = issueAgent(
    'OAuth migration fixture',
    presets.Observer,
    1,
    { ['a'.repeat(24)]: { generation: 'legacy-generation', rules: { ...presets.Observer } } },
    'oauth',
  ).agent;
  const sharedAgent = structuredClone(base);
  sharedAgent.workspaces = {
    ...sharedAgent.workspaces,
    ['b'.repeat(24)]: { generation: 'shared-generation', rules: { ...presets.Observer } },
  };
  const legacyAgent = structuredClone(base);
  const client = {
    id: 'devbridge-' + 'c'.repeat(43),
    profile: 'gemini' as const,
    mode: 'manual' as const,
    redirects: [gemRedirect],
    method: 'none' as const,
  };
  const session = (agent: Agent, sequence: number, access: string) => ({
    client,
    agent,
    scope: 'mcp',
    access,
    expires: agent.expires,
    refreshKey: 'd'.repeat(43),
    sequence,
  });
  const shared: OAuthState = {
    version: 1,
    resource: endpoint,
    sessions: [session(sharedAgent, 2, 'e'.repeat(64))],
  };
  const legacy: OAuthState = {
    version: 1,
    resource: endpoint,
    sessions: [session(legacyAgent, 1, 'f'.repeat(64))],
  };
  const merged = mergeOAuthStates(shared, legacy)!;
  assert.equal(merged.sessions.length, 1);
  assert.equal(merged.sessions[0].sequence, 2);
  assert.equal(merged.sessions[0].access, 'e'.repeat(64));
  assert.ok(merged.sessions[0].agent.workspaces?.['a'.repeat(24)]);
  assert.ok(merged.sessions[0].agent.workspaces?.['b'.repeat(24)]);
  assert.equal(
    mergeOAuthStates(shared, { ...legacy, resource: 'https://other.test/mcp' })?.sessions.length,
    1,
  );
  assert.deepEqual(shared.sessions[0].agent.workspaces, sharedAgent.workspaces);
  assert.deepEqual(legacy.sessions[0].agent.workspaces, legacyAgent.workspaces);
});

test('failed durable write prevents token issuance and disables stale OAuth state', async () => {
  let erased = false,
    blocked = false;
  const vault = new OAuthVault(
    {
      get: async () => undefined,
      store: async () => {
        throw Error('disk full');
      },
      delete: async () => {
        erased = true;
      },
    },
    'workspace',
    async () => {
      blocked = true;
    },
  );
  const f = await setup(undefined, (s) => vault.write(s));
  try {
    const c = f.arm('gemini', 'manual', gemRedirect)!;
    const a = await f.authorize(c.clientId, gemRedirect);
    const r = await f.form({
      grant_type: 'authorization_code',
      client_id: c.clientId,
      redirect_uri: gemRedirect,
      code: a.code,
      code_verifier: a.verifier,
    });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).access_token, undefined);
    assert.ok(erased && blocked);
    assert.equal(f.oauth.snapshot().sessions.length, 0);
  } finally {
    await f.close();
  }
});

test('redirect validation fails closed', () => {
  assert.ok(validRedirect('gemini', gemRedirect));
  assert.ok(validRedirect('claude', redirect));
  assert.ok(validRedirect('chatgpt', chatRedirect));
  assert.equal(
    validRedirect('claude', 'https://claude.ai.evil.example/api/mcp/auth_callback'),
    false,
  );
  assert.equal(
    validRedirect('token', 'https://other.example/cb', 'https://example.test/cb'),
    false,
  );
  assert.equal(
    validRedirect(
      'gemini',
      'https://oauth-redirect.googleusercontent.com/r/example?next=https://evil.example',
    ),
    false,
  );
});

test('concurrent refresh reuse fails closed', async () =>
  fixture(async (f) => {
    const reg = f.arm('claude', 'manual', redirect)!;
    const a = await f.authorize(reg.clientId, redirect);
    const first = await f.form({
      grant_type: 'authorization_code',
      client_id: reg.clientId,
      redirect_uri: redirect,
      code: a.code,
      code_verifier: a.verifier,
    });
    assert.equal(first.status, 200);
    const tokens = await first.json();
    const request = {
      grant_type: 'refresh_token',
      client_id: reg.clientId,
      refresh_token: tokens.refresh_token,
    };
    const responses = await Promise.all([f.form(request), f.form(request)]);
    assert.ok(responses.some((r) => r.status === 400));
    for (const response of responses)
      if (response.ok) {
        const data = await response.json();
        assert.equal(f.oauth.authenticate(data.access_token), undefined);
      }
    assert.equal(f.oauth.authenticate(tokens.access_token), undefined);
  }));
test('OAuth rate limits are bounded and do not consume discovery budget', async () =>
  fixture(async (f) => {
    for (let i = 0; i < 60; i++) assert.equal((await f.register(redirect)).status, 403);
    assert.equal((await f.register(redirect)).status, 429);
    assert.equal((await fetch(f.base + '/.well-known/oauth-authorization-server')).status, 200);
  }));
