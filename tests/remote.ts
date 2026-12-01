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
import { installCloudflared } from '../src/installer';
async function main() {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-remote-'));
  const tunnel = new Tunnel();
  const jobs = new Jobs();
  let gateway: Gateway | undefined;
  let client: Client | undefined;
  try {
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
    const cloudflared = await installCloudflared(join(root, 'bin'));
    console.log('Official cloudflared asset verified and installed in temporary test directory');
    gateway = new Gateway(
      registry,
      () => agents,
      () => 12000,
    );
    const port = await gateway.start();
    const endpoint = await tunnel.start(
      'Cloudflare Quick Tunnel',
      port,
      { cloudflared, ngrok: 'ngrok', protocol: 'http2' },
      () => {},
    );
    let connected = false;
    for (let i = 0; i < 30; i++) {
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          signal: AbortSignal.timeout(5000),
        });
        if (response.status === 401) {
          connected = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 2000));
    }
    assert.ok(connected, 'Tunnel did not route to the gateway');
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
    console.log('Cloudflare Quick Tunnel: authenticated MCP request passed');
  } finally {
    await client?.close().catch(() => {});
    tunnel.stop();
    await gateway?.stop();
    jobs.stopAll();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(
      () => {},
    );
  }
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
