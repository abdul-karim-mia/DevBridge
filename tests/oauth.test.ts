import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OAuthServer,
  validRedirect,
  type ClientProfile,
  type Registration,
} from '../src/core/oauth';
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
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-oauth-')),
    agents: Agent[] = [],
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
  );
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
        const a = issueAgent('OAuth fixture', presets.Observer, 1, undefined, 'oauth').agent;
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
  const authorize = async (id: string, callback: string, extra: Record<string, string> = {}) => {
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
    const poll = /\/oauth\/pending\?id=[A-Za-z0-9_-]{43}/.exec(html)?.[0];
    assert.ok(poll);
    for (let i = 0; i < 20; i++) {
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
