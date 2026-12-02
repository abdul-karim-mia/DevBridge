import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Workspace } from '../src/workspace';
import { Registry } from '../src/registry';
import { Jobs } from '../src/jobs';
import { Gateway } from '../src/server';
import { Tunnel } from '../src/tunnel';
import { issueAgent, presets, type Agent } from '../src/policy';
import { OAuthServer } from '../src/core/oauth';
import { createHash, randomBytes } from 'node:crypto';
import { installCloudflared, installNgrokUnix, executableAvailable } from '../src/installer';
import { verifyEndpoint } from '../src/endpoint-check';

/** Run real HTTPS discovery, provider CIMD fetch, code exchange and authenticated MCP using only a synthetic fixture. */
async function oauthSmoke(endpoint: string, gateway: Gateway, agents: Agent[]) {
  const origin = new URL(endpoint).origin;
  const oauth = new OAuthServer(
    endpoint,
    (a) => agents.includes(a) && a.expires > Date.now(),
    (a) => {
      const i = agents.indexOf(a);
      if (i >= 0) agents.splice(i, 1);
      gateway.cancelOwner(a.id);
    },
  );
  gateway.setOAuth(oauth);
  const request = async (url: string, options: RequestInit = {}) =>
    fetch(url, { ...options, signal: AbortSignal.timeout(10000), redirect: 'manual' });
  const unauth = await request(endpoint, { method: 'POST' });
  assert.equal(unauth.status, 401);
  assert.match(unauth.headers.get('www-authenticate') || '', /resource_metadata=/);
  const protectedResource = await (await request(oauth.metadataUrl)).json();
  assert.equal(protectedResource.resource, endpoint);
  const metadata = await (await request(origin + '/.well-known/oauth-authorization-server')).json();
  assert.equal(metadata.issuer, origin);
  for (const profile of ['chatgpt', 'claude'] as const) {
    const id =
      profile === 'chatgpt'
        ? 'https://chatgpt.com/oauth/client.json'
        : 'https://claude.ai/oauth/mcp-oauth-client-metadata';
    const callback =
      profile === 'chatgpt'
        ? 'https://chatgpt.com/connector_platform_oauth_redirect'
        : 'https://claude.ai/api/mcp/auth_callback';
    // Only this isolated read-only fixture is approved by the test harness.
    oauth.arm(profile, 'cimd', async () => {
      const agent = issueAgent(
        'Synthetic OAuth smoke',
        presets.Observer,
        1,
        undefined,
        'oauth',
      ).agent;
      agents.push(agent);
      return agent;
    });
    const verifier = randomBytes(32).toString('base64url');
    const auth = await request(
      origin +
        '/authorize?' +
        new URLSearchParams({
          client_id: id,
          redirect_uri: callback,
          response_type: 'code',
          state: 'smoke-state',
          code_challenge_method: 'S256',
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
          resource: endpoint,
          scope: 'mcp',
        }),
    );
    assert.equal(auth.status, 200, profile + ' authorize status');
    const poll = /\/oauth\/pending\?id=[A-Za-z0-9_-]{43}/.exec(await auth.text())?.[0];
    assert.ok(poll);
    let code = '';
    for (let i = 0; i < 10; i++) {
      const res = await request(origin + poll);
      if (res.status === 302) {
        const loc = new URL(res.headers.get('location')!);
        assert.equal(loc.origin + loc.pathname, callback);
        assert.equal(loc.searchParams.get('iss'), origin);
        code = loc.searchParams.get('code') || '';
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(code);
    const exchange = await request(origin + '/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: id,
        code,
        redirect_uri: callback,
        code_verifier: verifier,
        resource: endpoint,
      }),
    });
    assert.equal(exchange.status, 200);
    const tokens = await exchange.json();
    const client = new Client({ name: 'Synthetic OAuth test', version: '1' });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(endpoint), {
          requestInit: { headers: { Authorization: 'Bearer ' + tokens.access_token } },
        }),
      );
      assert.equal((await client.listTools()).tools.length, 9);
      const result = await client.callTool({
        name: 'read',
        arguments: { operation: 'file.read', args: { path: 'hello.txt' } },
      });
      assert.match(JSON.stringify(result), /Synthetic fixture only/);
    } finally {
      await client.close();
    }
    const revocation = await request(origin + '/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: id, token: tokens.refresh_token }),
    });
    assert.equal(revocation.status, 200);
    assert.equal(oauth.authenticate(tokens.access_token), undefined);
    console.log(profile + ': live CIMD metadata, HTTPS OAuth and authenticated MCP request passed');
  }
  oauth.close();
}

async function main() {
  const mode = process.argv[2] || 'cloudflare';
  if (!['cloudflare', 'ngrok-install', 'ngrok', 'oauth'].includes(mode))
    throw Error('Unsupported smoke mode');
  const root = await mkdtemp(join(tmpdir(), 'devbridge-remote-'));
  const tunnel = new Tunnel();
  const jobs = new Jobs();
  let gateway: Gateway | undefined;
  let client: Client | undefined;
  try {
    if (mode === 'ngrok-install') {
      if (process.platform === 'win32') throw Error('Unix managed installer test only');
      const ngrok = await installNgrokUnix(join(root, 'bin'));
      assert.ok(await executableAvailable(ngrok));
      console.log('Official ngrok archive verified, installed and executed successfully');
      return;
    }
    // The public endpoint exposes only a synthetic, read-only fixture.
    // Do not use the user's active DevBridge gateway or its credentials.
    const fixture = join(root, 'fixture');
    await mkdir(fixture);
    await writeFile(join(fixture, 'hello.txt'), 'Synthetic fixture only');
    const { agent, token } = issueAgent('Remote test', presets.Observer, 1);
    const agents = [agent];
    const registry = new Registry({
      workspace: await Workspace.open(fixture),
      jobs,
      active: (a) => agents.includes(a),
      approve: async () => false,
      audit: () => {},
      diagnostics: () => [],
      symbols: async () => [],
    });
    let cloudflared = 'cloudflared',
      ngrok = 'ngrok';
    const ngrokToken = mode === 'ngrok' ? process.env.DEVBRIDGE_SMOKE_NGROK_TOKEN : undefined;
    if (mode === 'ngrok') {
      if (!ngrokToken) throw Error('An isolated ngrok test account token is required');
      if (process.platform !== 'win32') ngrok = await installNgrokUnix(join(root, 'bin'));
      else if (!(await executableAvailable(ngrok)))
        throw Error('Install ngrok before the Windows smoke test');
    } else {
      cloudflared = await installCloudflared(join(root, 'bin'));
      console.log('Official cloudflared asset verified and installed in temporary test directory');
    }
    gateway = new Gateway(
      registry,
      () => agents,
      () => 12000,
    );
    const port = await gateway.start();
    for (let attempt = 1; attempt <= 2; attempt++) {
      const endpoint = await tunnel.start(
        mode === 'ngrok' ? 'ngrok' : 'Cloudflare Quick Tunnel',
        port,
        {
          cloudflared,
          ngrok,
          ngrokToken,
          protocol: 'http2',
          ownershipDirectory: join(root, 'leases'),
        },
        () => {},
      );
      const verified = await verifyEndpoint(
        endpoint,
        gateway.instance,
        AbortSignal.timeout(65000),
        () => {},
      );
      assert.ok(verified.healthy, 'Tunnel did not route to the expected gateway: ' + verified.last);
      if (mode === 'oauth') {
        await oauthSmoke(endpoint, gateway, agents);
        break;
      }
      client = new Client({ name: 'Synthetic remote test', version: '1' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(endpoint), {
          requestInit: { headers: { Authorization: 'Bearer ' + token } },
        }),
      );
      assert.equal((await client.listTools()).tools.length, 9);
      const result = await client.callTool({
        name: 'read',
        arguments: { operation: 'file.read', args: { path: 'hello.txt' } },
      });
      assert.equal(result.isError, undefined);
      assert.match(JSON.stringify(result), /Synthetic fixture only/);
      console.log(
        mode + ': authenticated MCP ' + (attempt === 1 ? 'connection' : 'reconnection') + ' passed',
      );
      await client.close();
      client = undefined;
      await tunnel.stop();
    }
  } finally {
    await client?.close().catch(() => {});
    await tunnel.stop();
    await gateway?.stop();
    await jobs.stopAll();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(
      () => {},
    );
  }
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
