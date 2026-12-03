import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Gateway } from '../src/server';
import { Registry } from '../src/registry';
import { Workspace } from '../src/workspace';
import { Jobs } from '../src/jobs';
import { issueAgent, presets } from '../src/policy';
import type { AutomationManager } from '../src/core/automation/manager';
import type { Engine } from '../src/core/automation/installer';

test('gateway exposes automation only to a locally granted credential', async () => {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-automation-gateway-'));
  const first = issueAgent('granted', presets.Observer, 1);
  const second = issueAgent('not-granted', presets.Developer, 1);
  const registry = new Registry({
    workspace: await Workspace.open(root),
    jobs: new Jobs(),
    active: () => true,
    approve: async () => false,
    audit: () => {},
  });
  const gateway = new Gateway(
    registry,
    () => [first.agent, second.agent],
    () => 12000,
  );
  let granted = false;
  let approve = false;
  let operations = 0;
  const mock = {
    isEnabled: (engine: Engine, agent: string) =>
      granted && engine === 'browser' && agent === first.agent.id,
    list: async () => [
      { name: 'browser_take_screenshot', description: 'Capture', inputSchema: { type: 'object' } },
    ],
    call: async (
      _engine: Engine,
      _agent: string,
      _name: string,
      _args: unknown,
      check: () => Promise<boolean>,
    ) => {
      if (!(await check())) throw Error('Automation action denied');
      operations++;
      return { content: [{ type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }] };
    },
    revoke: async () => {
      granted = false;
    },
    dispose: async () => {
      granted = false;
    },
  };
  gateway.setAutomation(mock as unknown as AutomationManager, async () => approve);
  const clients: Client[] = [];
  try {
    const port = await gateway.start();
    const connect = async (token: string) => {
      const client = new Client({ name: 'test', version: '1' });
      clients.push(client);
      await client.connect(
        new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + port + '/mcp'), {
          requestInit: { headers: { Authorization: 'Bearer ' + token } },
        }),
      );
      return client;
    };
    const a = await connect(first.token);
    const b = await connect(second.token);
    assert.equal((await a.listTools()).tools.length, 9);
    granted = true;
    assert.equal((await a.listTools()).tools.length, 10);
    assert.equal((await b.listTools()).tools.length, 9);
    const schema = await a.callTool({
      name: 'browser',
      arguments: { operation: 'list', args: { name: 'browser_take_screenshot' } },
    });
    assert.equal(schema.isError, undefined);
    assert.match(JSON.stringify(schema), /inputSchema/);
    const denied = await a.callTool({
      name: 'browser',
      arguments: { operation: 'browser_take_screenshot' },
    });
    assert.equal(denied.isError, true);
    assert.equal(operations, 0);
    approve = true;
    const image = await a.callTool({
      name: 'browser',
      arguments: { operation: 'browser_take_screenshot' },
    });
    assert.equal(image.isError, false);
    assert.ok(Array.isArray(image.content) && image.content.some((x) => x.type === 'image'));
    assert.equal(operations, 1);
    gateway.cancelOwner(first.agent.id);
    assert.equal((await a.listTools()).tools.length, 9);
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    await gateway.stop();
    await rm(root, { recursive: true, force: true });
  }
});
