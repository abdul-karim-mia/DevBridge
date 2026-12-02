import { test } from 'node:test';
import { request } from 'node:http';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Registry } from '../src/registry';
import { Workspace, hash } from '../src/workspace';
import { Jobs } from '../src/jobs';
import { Gateway } from '../src/server';
import { issueAgent, presets, sensitive, type Decision } from '../src/policy';
const exec = promisify(execFile);
async function fixture(fn: (root: string, w: Workspace, j: Jobs) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'db-engine-'));
  const w = await Workspace.open(root),
    j = new Jobs();
  try {
    await fn(root, w, j);
  } finally {
    await j.stopAll();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
test('dedicated shell policy cannot be bypassed by Allow override; explicit opt-in works', async () =>
  fixture(async (root, w, j) => {
    let policy: Decision = 'ask',
      approvals = 0;
    const { agent } = issueAgent('a', presets.Developer, 1);
    agent.overrides = { 'command.shell': 'allow' };
    const r = new Registry({
      workspace: w,
      jobs: j,
      active: () => true,
      approve: async () => {
        approvals++;
        return false;
      },
      audit: () => {},
      shellPermission: () => policy,
    });
    const run = () =>
      r.invoke(agent, 'run', 'command.shell', {
        script: 'echo safe-test',
        waitMs: 0,
        timeoutMs: 30000,
      });
    assert.equal(r.discover(agent, '', 'command.shell')[0].permission, 'ask');
    await assert.rejects(run(), /denied/);
    assert.equal(approvals, 1);
    policy = 'block';
    await assert.rejects(run(), /Blocked/);
    assert.equal(approvals, 1);
    policy = 'allow';
    const started = (await run()) as { id: string };
    await j.wait(agent.id, started.id, 30000);
    const result = j.output(agent.id, started.id);
    assert.equal(result.state, 'done');
    assert.match(result.output, /safe-test/);
    agent.rules.execute = 'block';
    await assert.rejects(run(), /Blocked/);
  }));
test('multi-file edit preview, preflight, rollback and per-operation permissions', async () =>
  fixture(async (root, w, j) => {
    await w.create('a.txt', 'alpha');
    await w.create('b.txt', 'beta');
    const { agent } = issueAgent('a', presets.Developer, 1);
    const r = new Registry({
      workspace: w,
      jobs: j,
      active: () => true,
      approve: async () => false,
      audit: () => {},
    });
    const files = [
      { path: 'a.txt', hash: hash('alpha'), edits: [{ oldText: 'alpha', newText: 'one' }] },
      { path: 'b.txt', hash: hash('beta'), edits: [{ oldText: 'beta', newText: 'two' }] },
    ];
    const call = (preview = false) => r.invoke(agent, 'edit', 'file.editMany', { files, preview });
    await call(true);
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'alpha');
    await assert.rejects(
      r.invoke(agent, 'edit', 'file.editMany', {
        files: [files[0], { ...files[1], hash: hash('bad') }],
      }),
      /File changed/,
    );
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'alpha');
    let checks = 0;
    await assert.rejects(
      w.editMany(files, false, async () => {
        if (++checks === 4) throw Error('synthetic cancellation');
      }),
      /synthetic cancellation/,
    );
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'alpha');
    agent.overrides = { 'file.replaceMany': 'block' };
    await assert.rejects(call(), /Blocked/);
    agent.overrides = {};
    await call();
    assert.equal(await readFile(join(root, 'b.txt'), 'utf8'), 'two');
    const meta = (await r.invoke(agent, 'read', 'file.stat', { path: 'b.txt' })) as {
      hash: string;
    };
    assert.equal(meta.hash, hash('two'));
  }));
test('CRLF edits preserve line endings and invalid UTF-8 is rejected', async () =>
  fixture(async (root, w) => {
    await w.create('a.txt', 'a\r\nb\r\nc\r\n');
    await w.replace('a.txt', hash('a\r\nb\r\nc\r\n'), 'a\nb', 'x\ny');
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'x\r\ny\r\nc\r\n');
    await w.editLines('a.txt', hash('x\r\ny\r\nc\r\n'), 2, 1, 'second\n');
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'x\r\nsecond\r\nc\r\n');
    await writeFile(join(root, 'invalid.txt'), Buffer.from([0xc0, 0xaf]));
    await assert.rejects(w.read('invalid.txt'), /Invalid UTF-8/);
    await mkdir(join(root, '.venv'));
    await writeFile(join(root, '.venv', 'cache.txt'), 'needle');
    await w.create('visible.txt', 'needle');
    const found = await w.search('needle');
    assert.deepEqual(
      found.matches.map((m) => m.path),
      ['visible.txt'],
    );
    for (const file of [
      'infra.tfstate',
      'a.tfstate.backup',
      'a.tfvars',
      '.git-credentials',
      '.pgpass',
      '.cargo/credentials.toml',
      'a.ppk',
      'application_default_credentials.json',
    ])
      assert.ok(sensitive(file), file);
  }));
test('read-only batches honor blocked child operations and refuse nested batches', async () =>
  fixture(async (root, w, j) => {
    await w.create('a.txt', 'hello');
    const { agent } = issueAgent('a', presets.Observer, 1);
    agent.overrides = { 'file.read': 'block' };
    const r = new Registry({
      workspace: w,
      jobs: j,
      active: () => true,
      approve: async () => false,
      audit: () => {},
    });
    const result = (await r.invoke(agent, 'read', 'read.batch', {
      operations: [
        { operation: 'file.read', args: { path: 'a.txt' } },
        { operation: 'file.stat', args: { path: 'a.txt' } },
        { operation: 'read.batch', args: {} },
      ],
    })) as { results: { ok: boolean; code?: string }[] };
    assert.deepEqual(
      result.results.map((x) => x.ok),
      [false, true, false],
    );
    assert.equal(result.results[0].code, 'BLOCKED');
    const many = (await r.invoke(agent, 'read', 'file.readMany', {
      files: [{ path: 'a.txt' }],
    })) as { error?: string }[];
    assert.match(many[0].error || '', /Blocked/);
  }));
test('git failed hook preserves previously staged content and removes new intent entries', async () =>
  fixture(async (root, w, j) => {
    const git = async (...args: string[]) => (await exec('git', args, { cwd: root })).stdout;
    await git('init');
    await git('config', 'user.email', 'fixture@example.test');
    await git('config', 'user.name', 'Fixture');
    await w.create('a.txt', 'initial');
    await git('add', 'a.txt');
    await git('commit', '-m', 'initial');
    await writeFile(join(root, 'a.txt'), 'staged version');
    await git('add', 'a.txt');
    await writeFile(join(root, 'a.txt'), 'working version');
    await w.create('new.txt', 'new');
    const before = await git('diff', '--cached');
    await mkdir(join(root, 'hooks'));
    await writeFile(join(root, 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await git('config', 'core.hooksPath', 'hooks');
    const { agent } = issueAgent('a', presets.Developer, 1);
    const r = new Registry({
      workspace: w,
      jobs: j,
      active: () => true,
      approve: async () => true,
      audit: () => {},
    });
    await assert.rejects(
      r.invoke(agent, 'action', 'git.commit', { paths: ['a.txt', 'new.txt'], message: 'fail' }),
    );
    assert.equal(await git('diff', '--cached'), before);
    assert.equal(await git('ls-files', '--', 'new.txt'), '');
    await git('config', 'core.hooksPath', '.git/hooks');
    await r.invoke(agent, 'action', 'git.commit', { paths: ['new.txt'], message: 'new' });
    assert.match(await git('ls-files', '--', 'new.txt'), /new.txt/);
  }));
test(
  'localhost Host validation and real long-running SSE approval response',
  { timeout: 30000 },
  async () =>
    fixture(async (root, w, j) => {
      const { agent, token } = issueAgent('a', presets.Developer, 1);
      const r = new Registry({
        workspace: w,
        jobs: j,
        active: () => true,
        approve: async () => {
          await delay(15500);
          return true;
        },
        audit: () => {},
      });
      const gateway = new Gateway(
        r,
        () => [agent],
        () => 12000,
        'SSE',
        undefined,
        false,
        undefined,
        true,
      );
      const port = await gateway.start();
      const client = new Client({ name: 'engine', version: '1' });
      const url = new URL('http://127.0.0.1:' + port + '/mcp');
      try {
        const invalid = await new Promise<number | undefined>((resolve, reject) => {
          const req = request(
            url,
            { method: 'POST', headers: { Host: 'untrusted.example' } },
            (res) => {
              res.resume();
              resolve(res.statusCode);
            },
          );
          req.on('error', reject);
          req.end();
        });
        assert.equal(invalid, 403);
        await client.connect(
          new StreamableHTTPClientTransport(url, {
            requestInit: { headers: { Authorization: 'Bearer ' + token } },
          }),
        );
        const discover = await client.callTool({
          name: 'discover',
          arguments: { operations: ['file.stat', 'file.read'] },
        });
        assert.equal(discover.isError, undefined);
        assert.match(JSON.stringify(discover), /file.stat/);
        const result = await client.callTool({
          name: 'run',
          arguments: {
            operation: 'command.run',
            args: {
              executable: process.execPath,
              args: ['-e', 'console.log("after approval")'],
              waitMs: 2000,
            },
          },
        });
        assert.notEqual(result.isError, true);
        assert.match(JSON.stringify(result), /after approval/);
      } finally {
        await client.close();
        await gateway.stop();
      }
    }),
);
