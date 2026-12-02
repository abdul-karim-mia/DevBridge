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
import { issueAgent, presets } from '../src/policy';
import { installCloudflared, installNgrokUnix, executableAvailable } from '../src/installer';
import { verifyEndpoint } from '../src/endpoint-check';

async function main() {
  const mode = process.argv[2] || 'cloudflare';
  if (!['cloudflare', 'ngrok-install', 'ngrok'].includes(mode))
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
