import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import {
  authenticate,
  issueAgent,
  neverExpires,
  parsePersistedAgents,
  presets,
  sensitive,
  redact,
  redactSlice,
} from '../src/policy';
import { WorkspaceRouter, rootId } from '../src/router';
import { Workspace } from '../src/workspace';
import { Jobs } from '../src/jobs';
import { Registry } from '../src/registry';
import { Gateway } from '../src/server';
import { Results } from '../src/results';
import { assetName, verifiedAsset, ngrokArchive, selectCloudflaredAsset } from '../src/installer';
import { shellInvocation } from '../src/jobs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

test('credentials are hashed, scoped and expiring', () => {
  const { agent, token } = issueAgent('test', presets.Observer, 1);
  assert.notEqual(agent.digest, token);
  assert.equal(authenticate([agent], token), agent);
  assert.equal(authenticate([agent], 'wrong'), undefined);
  agent.expires = 0;
  assert.equal(authenticate([agent], token), undefined);
  assert.equal(sensitive('src/.env.production'), true);
  assert.equal(sensitive('.git/config'), true);
  assert.equal(sensitive('src/index.ts'), false);
  assert.match(redact('api_key=abc123'), /REDACTED/);
});
test('workspace reads, versioned edits, blocked paths and no overwrite', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'devbridge-test-'));
  try {
    const w = await Workspace.open(root);
    await w.create('a.txt', 'one\ntwo');
    await fs.writeFile(path.join(root, '.env'), 'secret');
    const a = await w.read('a.txt', 2, 1);
    assert.equal(a.text, 'two');
    await assert.rejects(w.read('../outside'));
    await assert.rejects(w.read('.env'));
    await assert.rejects(w.create('a.txt', 'bad'));
    await w.replace('a.txt', a.hash, 'two', 'three');
    await assert.rejects(w.replace('a.txt', a.hash, 'three', 'four'));
    const b = await w.read('a.txt');
    assert.equal(b.text, 'one\nthree');
    assert.equal((await w.search('three')).matches.length, 1);
    assert.deepEqual(
      (await w.list()).entries.map((e) => e.name),
      ['a.txt'],
    );
    await w.remove('a.txt', b.hash);
    await assert.rejects(w.read('a.txt'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
test('real MCP HTTP client: authentication, compact tools, approval and revocation', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'devbridge-mcp-'));
  const { agent, token } = issueAgent('test', presets.Observer, 1);
  const jobs = new Jobs();
  let active = true;
  let approvals = 0;
  const registry = new Registry({
    workspace: await Workspace.open(root),
    jobs,
    active: () => active,
    approve: async () => {
      approvals++;
      return false;
    },
    audit: () => {},
    diagnostics: () => [],
    symbols: async () => [],
  });
  const gateway = new Gateway(
    registry,
    () => (active ? [agent] : []),
    () => 12000,
  );
  const port = await gateway.start();
  const url = new URL('http://127.0.0.1:' + port + '/mcp');
  const client = new Client({ name: 'test', version: '1' });
  try {
    assert.equal((await fetch(url, { method: 'POST' })).status, 401);
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }),
    );
    const metadata = client.getServerVersion();
    assert.equal(metadata?.name, 'DevBridge');
    assert.equal(metadata?.title, 'DevBridge');
    assert.match(metadata?.description || '', /web AI agents/);
    assert.match(metadata?.websiteUrl || '', /^https:\/\//);
    assert.match(metadata?.icons?.[0]?.src || '', /^data:image\/png;base64,/);
    const tools = await client.listTools();
    assert.equal(tools.tools.length, 9);
    const result = await client.callTool({
      name: 'context',
      arguments: { operation: 'workspace.info' },
    });
    assert.notEqual(result.isError, true);
    const denied = await client.callTool({
      name: 'edit',
      arguments: { operation: 'file.create', args: { path: 'a.txt', content: 'blocked' } },
    });
    assert.equal(denied.isError, true);
    assert.equal(approvals, 0);
    agent.rules = { ...presets.Developer };
    const permitted = await client.callTool({
      name: 'edit',
      arguments: { operation: 'file.create', args: { path: 'a.txt', content: 'allowed' } },
    });
    assert.notEqual(permitted.isError, true);
    const command = await client.callTool({
      name: 'run',
      arguments: {
        operation: 'command.run',
        args: { executable: process.execPath, args: ['--version'] },
      },
    });
    assert.equal(command.isError, true);
    assert.equal(approvals, 1);
    active = false;
    assert.equal(
      (await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + token } })).status,
      401,
    );
  } finally {
    await client.close().catch(() => {});
    await gateway.stop();
    jobs.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});
test('linked files and unsafe Windows aliases are rejected', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'devbridge-links-'));
  try {
    const w = await Workspace.open(root);
    await w.create('a.txt', 'content');
    await fs.link(path.join(root, 'a.txt'), path.join(root, 'b.txt'));
    await assert.rejects(w.read('b.txt'));
    await assert.rejects(w.create('CON', 'x'));
    await assert.rejects(w.create('file.', 'x'));
    await assert.rejects(w.create('SECRET~1', 'x'));
    await w.mkdir('src');
    assert.equal((await w.list()).entries[0].name, 'src');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
test('command jobs are scoped to their owner and report actual exit output', async () => {
  const jobs = new Jobs();
  const job = jobs.start(
    'agent-a',
    process.execPath,
    ['-e', 'console.log("bridge-ok")'],
    process.cwd(),
    10000,
  );
  try {
    assert.throws(() => jobs.output('agent-b', job.id));
    assert.equal(jobs.list('agent-b').length, 0);
    const deadline = Date.now() + 5000;
    while (jobs.output('agent-a', job.id).state === 'running' && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 25));
    const result = jobs.output('agent-a', job.id);
    assert.equal(result.state, 'done');
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /bridge-ok/);
  } finally {
    jobs.stopAll();
  }
});
test('paged results are bounded, reconstructable, owner-scoped and revocable', () => {
  const results = new Results();
  const value = { text: 'quote" and \\ newline\n'.repeat(300) };
  const first = JSON.parse(results.format('a', 'file.read', value, 1000));
  assert.ok(first.resultId);
  assert.ok(JSON.stringify(first).length <= 1000);
  let page = first,
    joined = page.text;
  while (page.nextOffset !== null) {
    page = results.page('a', first.resultId, page.nextOffset, 1000);
    assert.ok(JSON.stringify(page).length <= 1000);
    joined += page.text;
  }
  assert.deepEqual(JSON.parse(joined), value);
  assert.throws(() => results.page('b', first.resultId, 0, 1000));
  results.clear('a');
  assert.throws(() => results.page('a', first.resultId, 0, 1000));
});
test('operation permission overrides cannot bypass blocked groups or mandatory approvals', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'devbridge-rules-'));
  try {
    const { agent } = issueAgent('test', presets.Observer, 1);
    let approvals = 0;
    const registry = new Registry({
      workspace: await Workspace.open(root),
      jobs: new Jobs(),
      active: () => true,
      approve: async () => {
        approvals++;
        return false;
      },
      audit: () => {},
      diagnostics: () => [],
      symbols: async () => [],
    });
    agent.overrides = { 'file.create': 'allow' };
    await assert.rejects(
      registry.invoke(agent, 'edit', 'file.create', { path: 'a.txt', content: 'test' }),
      /Blocked/,
    );
    agent.rules = { ...presets.Developer };
    agent.overrides = { 'file.create': 'block', 'command.run': 'allow' };
    await assert.rejects(
      registry.invoke(agent, 'edit', 'file.create', { path: 'a.txt', content: 'test' }),
      /Blocked/,
    );
    await assert.rejects(
      registry.invoke(agent, 'run', 'command.run', { executable: process.execPath }),
      /denied/,
    );
    assert.equal(approvals, 1);
    assert.equal(registry.discover(agent, '', 'file.create').length, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
test('multi-edit validates all replacements before writing', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'devbridge-batch-'));
  try {
    const w = await Workspace.open(root);
    await w.create('a.txt', 'alpha beta');
    const a = await w.read('a.txt');
    await assert.rejects(
      w.replaceMany('a.txt', a.hash, [
        { oldText: 'alpha', newText: 'one' },
        { oldText: 'missing', newText: 'two' },
      ]),
    );
    assert.equal((await w.read('a.txt')).text, 'alpha beta');
    await w.replaceMany('a.txt', a.hash, [
      { oldText: 'alpha', newText: 'one' },
      { oldText: 'beta', newText: 'two' },
    ]);
    assert.equal((await w.read('a.txt')).text, 'one two');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
test('installer restricts official asset URLs, size and checksum metadata', () => {
  assert.equal(assetName('win32', 'x64'), 'cloudflared-windows-amd64.exe');
  assert.equal(assetName('darwin', 'arm64'), 'cloudflared-darwin-arm64.tgz');
  const a = {
    name: 'cloudflared-linux-amd64',
    browser_download_url:
      'https://github.com/cloudflare/cloudflared/releases/download/2026.1.0/cloudflared-linux-amd64',
    size: 100,
    digest: 'sha256:' + 'a'.repeat(64),
  };
  assert.equal(verifiedAsset([a], a.name).size, 100);
  assert.throws(() => verifiedAsset([{ ...a, digest: null }], a.name));
  assert.throws(() =>
    verifiedAsset([{ ...a, browser_download_url: 'https://example.com/' + a.name }], a.name),
  );
});
test('Windows ARM64 cloudflared selection prefers native and verifies fallback', () => {
  const asset = (name: string) => ({
    name,
    browser_download_url:
      'https://github.com/cloudflare/cloudflared/releases/download/test/' + name,
    size: 10,
    digest: 'sha256:' + 'a'.repeat(64),
  });
  const x64 = asset('cloudflared-windows-amd64.exe'),
    arm64 = asset('cloudflared-windows-arm64.exe');
  assert.equal(selectCloudflaredAsset([x64, arm64], 'win32', 'arm64').name, arm64.name);
  assert.equal(selectCloudflaredAsset([x64], 'win32', 'arm64').name, x64.name);
  assert.throws(() => selectCloudflaredAsset([x64, { ...arm64, digest: null }], 'win32', 'arm64'));
});
test('Unix ngrok archives are versioned and checksum pinned', () => {
  for (const os of ['darwin', 'linux'] as const)
    for (const arch of ['x64', 'arm64'] as const) {
      const asset = ngrokArchive(os, arch);
      assert.match(asset.url, /^https:\/\/bin\.equinox\.io\/a\//);
      assert.match(asset.digest, /^[a-f0-9]{64}$/);
      assert.ok(asset.url.endsWith((arch === 'x64' ? 'amd64' : arch) + '.tar.gz'));
    }
  assert.throws(() => ngrokArchive('win32', 'x64'));
});
test('shell preference preserves script as a single argument', () => {
  const script = 'echo "hello"';
  assert.equal(shellInvocation(script, 'auto', 'win32').executable, 'powershell.exe');
  assert.equal(shellInvocation(script, 'auto', 'linux').executable, '/bin/sh');
  for (const shell of ['powershell', 'pwsh', 'cmd', 'sh', 'bash', 'zsh', 'fish']) {
    assert.equal(shellInvocation(script, shell).args.at(-1), script);
  }
  assert.throws(() => shellInvocation(script, 'arbitrary'));
});
test('file append requires the current version hash', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'devbridge-append-'));
  try {
    const w = await Workspace.open(root);
    await w.create('a.txt', 'one');
    const a = await w.read('a.txt');
    await w.append('a.txt', a.hash, ' two');
    assert.equal((await w.read('a.txt')).text, 'one two');
    await assert.rejects(w.append('a.txt', a.hash, ' three'), /changed/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
test('jobs accept stdin and wait for completion', async () => {
  const jobs = new Jobs();
  const job = jobs.start(
    'a',
    process.execPath,
    ['-e', 'process.stdin.on("data",d=>{process.stdout.write("echo:"+d);process.exit(0)})'],
    process.cwd(),
    10000,
  );
  try {
    jobs.input('a', job.id, 'hello\n');
    await jobs.wait('a', job.id, 5000);
    const out = jobs.output('a', job.id);
    assert.equal(out.state, 'done');
    assert.match(out.output, /echo:hello/);
    assert.throws(() => jobs.input('a', job.id, 'late'));
  } finally {
    jobs.stopAll();
  }
});
test('job input requires approval and cannot bypass mandatory approvals', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'devbridge-input-'));
  const jobs = new Jobs();
  const { agent } = issueAgent('a', presets.Developer, 1);
  let approvals = 0;
  const registry = new Registry({
    workspace: await Workspace.open(root),
    jobs,
    active: () => true,
    approve: async () => {
      approvals++;
      return false;
    },
    audit: () => {},
  });
  const job = jobs.start(
    agent.id,
    process.execPath,
    ['-e', 'setTimeout(()=>{},10000)'],
    process.cwd(),
    10000,
  );
  try {
    await assert.rejects(
      registry.invoke(agent, 'process', 'job.input', { id: job.id, text: 'x' }),
      /denied/,
    );
    assert.equal(approvals, 1);
  } finally {
    jobs.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});
test('shell mode runs a reviewed script and returns output when waited', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'devbridge-shell-'));
  const jobs = new Jobs();
  const { agent } = issueAgent('a', presets.Developer, 1);
  let approvals = 0;
  const registry = new Registry({
    workspace: await Workspace.open(root),
    jobs,
    active: () => true,
    approve: async () => {
      approvals++;
      return true;
    },
    audit: () => {},
  });
  try {
    const result = (await registry.invoke(agent, 'run', 'command.shell', {
      script: 'echo bridge-shell',
      waitMs: 20000,
    })) as { state: string; output: string };
    assert.equal(approvals, 1);
    assert.equal(result.state, 'done');
    assert.match(result.output, /bridge-shell/);
  } finally {
    await jobs.stopAll();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
test('media reads return MCP image content without text serialization', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'devbridge-media-'));
  const jobs = new Jobs();
  const workspace = await Workspace.open(root);
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  await fs.writeFile(path.join(root, 'pixel.png'), png);
  await workspace.create('a.txt', 'text');
  const media = await workspace.media('pixel.png');
  assert.equal(media.mimeType, 'image/png');
  assert.equal(media.bytes, png.length);
  await assert.rejects(workspace.media('a.txt'), /Unsupported media/);
  const { agent, token } = issueAgent('media', presets.Observer, 1);
  const registry = new Registry({
    workspace,
    jobs,
    active: () => true,
    approve: async () => false,
    audit: () => {},
  });
  const gateway = new Gateway(
    registry,
    () => [agent],
    () => 12000,
  );
  const port = await gateway.start();
  const client = new Client({ name: 'media', version: '1' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + port + '/mcp'), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }),
    );
    const result = await client.callTool({
      name: 'read',
      arguments: { operation: 'file.readMedia', args: { path: 'pixel.png' } },
    });
    assert.notEqual(result.isError, true);
    const content = result.content as { type: string; mimeType?: string; data?: string }[];
    assert.equal(content[0].type, 'image');
    assert.equal(content[0].mimeType, 'image/png');
    assert.equal(content[0].data, png.toString('base64'));
  } finally {
    await client.close();
    await gateway.stop();
    jobs.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});
test('audit fixes: parents create, single-file search, mixed EOL, redaction, sensitive paths and job discover', async () => {
  assert.equal(sensitive('src/credentials.ts'), false);
  assert.equal(sensitive('src/secrets.ts'), false);
  assert.equal(sensitive('credentials.json'), true);
  assert.equal(sensitive('secrets.yaml'), true);
  assert.equal(sensitive('credentials'), true);
  assert.equal(redact("options.password?'password':'text'"), "options.password?'password':'text'");
  assert.equal(redact('password:true'), 'password:true');
  assert.match(
    redact('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig'),
    /Authorization: Bearer \[REDACTED\]/,
  );
  const root = await fs.mkdtemp(path.join(tmpdir(), 'devbridge-fixes-'));
  const jobs = new Jobs();
  const { agent } = issueAgent('dev', presets.Developer, 1);
  try {
    const w = await Workspace.open(root);
    const registry = new Registry({
      workspace: w,
      jobs,
      active: () => true,
      approve: async () => true,
      audit: () => {},
    });
    const created = (await registry.invoke(agent, 'edit', 'file.create', {
      path: 'deep/nested/file.txt',
      content: 'hello',
      parents: true,
    })) as { path: string };
    assert.equal(created.path, 'deep/nested/file.txt');
    await w.create('~temp.txt', 'alpha\nbeta\r\ngamma');
    const mixed = await w.read('~temp.txt');
    assert.equal(mixed.text, 'alpha\nbeta\r\ngamma');
    assert.equal(mixed.totalLines, 3);
    const found = await w.search('beta', '~temp.txt');
    assert.equal(found.matches.length, 1);
    assert.equal(found.matches[0].line, 2);
    const jobListOp = registry.discover(agent, '', 'job.list')[0];
    assert.equal(jobListOp?.permission, 'allow');
    const jobInputOp = registry.discover(agent, '', 'job.input')[0];
    assert.equal(jobInputOp?.permission, 'ask');
  } finally {
    jobs.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});
test('persisted agent credentials survive serialization and reconnect with preserved root generation', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'devbridge-persist-'));
  const jobs = new Jobs();
  try {
    const w = await Workspace.open(root);
    const id = rootId(w.root);
    const gen = 'persisted-gen-1';
    let agents: ReturnType<typeof parsePersistedAgents> = [];
    const router1 = new WorkspaceRouter(
      jobs,
      (a) => agents.includes(a) && !a.paused && a.expires > Date.now(),
    );
    const reg1 = new Registry({
      workspace: w,
      jobs,
      active: (a) => router1.isActive(a),
      approve: async () => true,
      audit: () => {},
    });
    router1.add({ id, name: 'repo', workspace: w, registry: reg1 }, gen);
    const { agent, token } = issueAgent(
      'Gemini',
      presets.Developer,
      0,
      router1.grants([id], presets.Developer),
      'direct',
    );
    assert.equal(neverExpires(agent), true);
    const expired = issueAgent(
      'Old',
      presets.Observer,
      1,
      router1.grants([id], presets.Observer),
    ).agent;
    expired.expires = Date.now() - 1000;
    const raw = JSON.parse(JSON.stringify([agent, expired, { bad: true }]));
    agents = parsePersistedAgents(raw);
    assert.equal(agents.length, 1);
    assert.equal(agents[0].id, agent.id);
    assert.equal(neverExpires(agents[0]), true);
    assert.equal(authenticate(agents, token), agents[0]);
    router1.clear();
    const router2 = new WorkspaceRouter(
      jobs,
      (a) => agents.includes(a) && !a.paused && a.expires > Date.now(),
    );
    const reg2 = new Registry({
      workspace: w,
      jobs,
      active: (a) => router2.isActive(a),
      approve: async () => true,
      audit: () => {},
    });
    router2.add({ id, name: 'repo', workspace: w, registry: reg2 }, gen);
    assert.equal(router2.list(agents[0]).length, 1);
    const info = JSON.parse(
      (await router2.call(agents[0], 'context', 'workspace.info', {}, 12000)) as string,
    );
    assert.equal(info.workspace, w.root);
    router2.clear();
  } finally {
    jobs.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});
test('hardening & tooling: boundary redaction, sensitive paths, trailing EOL, regex/glob search, find, error tags and SSE headers', async () => {
  assert.equal(sensitive('.env.example'), false);
  assert.equal(sensitive('.env.sample'), false);
  assert.equal(sensitive('.docker/config.json'), true);
  assert.equal(sensitive('.kube/config'), true);
  assert.equal(sensitive('.pypirc'), true);
  assert.equal(sensitive('.envrc'), true);
  assert.equal(sensitive('vault.kdbx'), true);
  assert.match(
    redact('postgres://admin:supersecret@db.internal:5432/app'),
    /postgres:\/\/admin:\[REDACTED\]@db\.internal/,
  );
  assert.match(
    redact('token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890'),
    /\[REDACTED TOKEN\]/,
  );
  const probe = issueAgent('probe', presets.Observer, 1, {});
  assert.equal(parsePersistedAgents(JSON.parse(JSON.stringify([probe.agent]))).length, 0);
  const boundaryKey = 'A'.repeat(7989) + ' ' + 'ghp_1234567890abcdefghij1234567890' + '\n';
  const chunk1 = redactSlice(boundaryKey, 0, 8000);
  const chunk2 = redactSlice(boundaryKey, 8000, boundaryKey.length);
  assert.ok(!chunk1.includes('ghp_1234567890'));
  assert.ok(!chunk2.includes('abcdefghij1234567890'));
  const root = await fs.mkdtemp(path.join(tmpdir(), 'devbridge-audit2-'));
  const jobs = new Jobs();
  const auditStatuses: string[] = [];
  try {
    const w = await Workspace.open(root);
    await w.create('src/app.ts', 'const Alpha = 1;\nconst alpha = 2;\n', true);
    await w.create('docs/readme.md', 'alpha docs\n', true);
    const read = await w.read('src/app.ts');
    assert.equal(read.totalLines, 2);
    assert.equal(read.text, 'const Alpha = 1;\nconst alpha = 2;\n');
    const found = await w.find('**/*.ts');
    assert.deepEqual(found.files, ['src/app.ts']);
    const regexSearch = await w.search('const\\s+Alpha\\s*=', '.', 20, {
      regex: true,
      caseSensitive: true,
      glob: '**/*.ts',
    });
    assert.equal(regexSearch.matches.length, 1);
    assert.equal(regexSearch.matches[0].line, 1);
    const { agent, token } = issueAgent('dev', presets.Developer, 1);
    const registry = new Registry({
      workspace: w,
      jobs,
      active: () => true,
      approve: async () => true,
      audit: (_a, _op, status) => {
        auditStatuses.push(status);
      },
    });
    await assert.rejects(
      registry.invoke(agent, 'edit', 'file.replace', {
        path: 'src/app.ts',
        hash: '0'.repeat(64),
        oldText: 'Alpha',
        newText: 'Beta',
      }),
      /File changed/,
    );
    await assert.rejects(
      registry.invoke(agent, 'edit', 'file.replace', {
        path: 'src/app.ts',
        hash: read.hash,
        oldText: 'missing',
        newText: 'Beta',
      }),
      /match exactly once/,
    );
    await assert.rejects(
      registry.invoke(agent, 'run', 'command.run', {
        executable: process.execPath,
        args: ['--version'],
        cwd: 'src/app.ts',
      }),
      /not a directory/,
    );
    assert.ok(auditStatuses.includes('stale-hash'));
    assert.ok(auditStatuses.includes('no-match'));
    const gateway = new Gateway(
      registry,
      () => [agent],
      () => 12000,
      'SSE',
    );
    const port = await gateway.start();
    try {
      const res = await fetch('http://127.0.0.1:' + port + '/mcp', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/json, text/event-stream',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'hdr', version: '1' },
          },
        }),
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('x-accel-buffering'), 'no');
      await res.body?.cancel();
      const missing = await fetch('http://127.0.0.1:' + port + '/unknown-route');
      assert.equal(missing.status, 404);
      assert.equal(missing.headers.get('cache-control'), 'no-store');
      assert.equal(missing.headers.get('referrer-policy'), 'no-referrer');
    } finally {
      await gateway.stop();
    }
  } finally {
    jobs.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});
test('file.readMedia enforces per-agent concurrency without starving other agents', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'devbridge-media-conc-'));
  const jobs = new Jobs();
  const { agent: agentA, token: tokenA } = issueAgent('a', presets.Observer, 1);
  const { agent: agentB, token: tokenB } = issueAgent('b', presets.Observer, 1);
  try {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    await fs.writeFile(path.join(root, 'pixel.png'), png);
    const w = await Workspace.open(root);
    let releaseMedia!: () => void;
    let entered = 0;
    const twoEntered = new Promise<void>((resolve) => {
      const origMedia = w.media.bind(w);
      w.media = async (relPath: string) => {
        if (entered < 2) {
          entered++;
          if (entered === 2) resolve();
          await new Promise<void>((r) => {
            if (!releaseMedia) releaseMedia = r;
            else {
              const prev = releaseMedia;
              releaseMedia = () => {
                prev();
                r();
              };
            }
          });
        }
        return origMedia(relPath);
      };
    });
    const registry = new Registry({
      workspace: w,
      jobs,
      active: () => true,
      approve: async () => true,
      audit: () => {},
    });
    const gateway = new Gateway(
      registry,
      () => [agentA, agentB],
      () => 12000,
      'JSON',
    );
    const port = await gateway.start();
    const clientA1 = new Client({ name: 'a1', version: '1' });
    const clientA2 = new Client({ name: 'a2', version: '1' });
    const clientA3 = new Client({ name: 'a3', version: '1' });
    const clientB = new Client({ name: 'b1', version: '1' });
    try {
      for (const [client, token] of [
        [clientA1, tokenA],
        [clientA2, tokenA],
        [clientA3, tokenA],
        [clientB, tokenB],
      ] as const) {
        await client.connect(
          new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + port + '/mcp'), {
            requestInit: { headers: { Authorization: 'Bearer ' + token } },
          }),
        );
      }
      const pendingA1 = clientA1.callTool({
        name: 'read',
        arguments: { operation: 'file.readMedia', args: { path: 'pixel.png' } },
      });
      const pendingA2 = clientA2.callTool({
        name: 'read',
        arguments: { operation: 'file.readMedia', args: { path: 'pixel.png' } },
      });
      await twoEntered;
      const thirdA = await clientA3.callTool({
        name: 'read',
        arguments: { operation: 'file.readMedia', args: { path: 'pixel.png' } },
      });
      assert.equal(thirdA.isError, true);
      assert.match(JSON.stringify(thirdA.content), /Media transfer capacity reached/);
      const resB = await clientB.callTool({
        name: 'read',
        arguments: { operation: 'file.readMedia', args: { path: 'pixel.png' } },
      });
      assert.notEqual(resB.isError, true);
      releaseMedia();
      const [resA1, resA2] = await Promise.all([pendingA1, pendingA2]);
      assert.notEqual(resA1.isError, true);
      assert.notEqual(resA2.isError, true);
    } finally {
      releaseMedia?.();
      await Promise.all([clientA1.close(), clientA2.close(), clientA3.close(), clientB.close()]);
      await gateway.stop();
    }
  } finally {
    await jobs.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});
