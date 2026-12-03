import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Workspace, hash } from '../src/workspace';
import { Registry } from '../src/registry';
import { Jobs } from '../src/jobs';
import { issueAgent, presets } from '../src/policy';
import { safeHttpHeaders, localHttp } from '../src/core/local-server';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

test('full writes and explicit replace-all preserve hashes, review, checkpoints and stale-file protection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'db-full-write-'));
  try {
    const workspace = await Workspace.open(root),
      jobs = new Jobs();
    const a = issueAgent('a', presets.Developer, 1).agent;
    let reviews = 0;
    const registry = new Registry({
      workspace,
      jobs,
      active: () => true,
      approve: async () => {
        reviews++;
        return true;
      },
      audit: () => {},
    });
    const initial = 'one one\n';
    await workspace.create('a.txt', initial);
    await assert.rejects(
      registry.invoke(a, 'edit', 'file.replace', {
        path: 'a.txt',
        hash: hash(initial),
        oldText: 'one',
        newText: 'two',
      }),
      /exactly once/,
    );
    const edit = (await registry.invoke(a, 'edit', 'file.replace', {
      path: 'a.txt',
      hash: hash(initial),
      oldText: 'one',
      newText: 'two',
      replaceAll: true,
    })) as { hash: string; replacements: number; checkpoint: string };
    assert.equal(edit.replacements, 2);
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'two two\n');
    await assert.rejects(
      registry.invoke(a, 'edit', 'file.write', {
        path: 'a.txt',
        hash: hash(initial),
        content: 'stale',
      }),
      /File changed/,
    );
    a.overrides = { 'file.replaceMany': 'block' };
    await assert.rejects(
      registry.invoke(a, 'edit', 'file.write', {
        path: 'a.txt',
        hash: edit.hash,
        content: 'blocked',
      }),
      /Blocked/,
    );
    a.overrides = {};
    const result = (await registry.invoke(a, 'edit', 'file.write', {
      path: 'a.txt',
      hash: edit.hash,
      content: 'new\n',
    })) as { checkpoint: string; hash: string };
    assert.ok(reviews > 0);
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'new\n');
    const list = (await registry.invoke(a, 'inspect', 'checkpoint.list', {
      path: 'a.txt',
      restored: false,
      limit: 1,
    })) as { id: string }[];
    assert.equal(list[0].id, result.checkpoint);
    await registry.invoke(a, 'edit', 'checkpoint.restore', { id: result.checkpoint });
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'two two\n');
    await assert.rejects(
      registry.invoke(a, 'edit', 'file.write', { path: '.env', hash: edit.hash, content: 'x' }),
      /blocked/i,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('find sorting is bounded, diagnostics filter is typed and output tails retain offsets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'db-filters-'));
  const jobs = new Jobs();
  try {
    const workspace = await Workspace.open(root);
    const a = issueAgent('a', presets.Developer, 1).agent;
    await workspace.create('a.txt', 'alpha');
    await workspace.create('z.txt', 'zeta');
    await utimes(join(root, 'a.txt'), new Date(1000000), new Date(1000000));
    await utimes(join(root, 'z.txt'), new Date(2000000), new Date(2000000));
    const registry = new Registry({
      workspace,
      jobs,
      active: () => true,
      approve: async () => true,
      audit: () => {},
      diagnostics: (f) => f,
    });
    assert.deepEqual(
      (
        (await registry.invoke(a, 'search', 'file.find', {
          pattern: '*.txt',
          sort: 'modified',
          limit: 1,
        })) as { files: string[] }
      ).files,
      ['z.txt'],
    );
    assert.deepEqual(
      await registry.invoke(a, 'inspect', 'editor.diagnostics', {
        path: 'a.txt',
        severity: 'error',
        source: 'ts',
      }),
      { path: 'a.txt', severity: 'error', source: 'ts' },
    );
    await assert.rejects(
      registry.invoke(a, 'inspect', 'editor.diagnostics', { severity: 'bogus' }),
    );
    const job = jobs.start(
      a.id,
      process.execPath,
      ['-e', "console.log('one');console.log('two');console.log('three')"],
      root,
      5000,
    );
    await jobs.wait(a.id, job.id, 5000);
    const tail = (await registry.invoke(a, 'process', 'job.output', {
      id: job.id,
      tailLines: 2,
    })) as { output: string; nextOffset: number; tail: boolean };
    assert.match(tail.output, /two\r?\nthree\r?\n$/);
    assert.ok(!tail.output.includes('one'));
    assert.equal(tail.nextOffset, jobs.output(a.id, job.id).nextOffset);
  } finally {
    await jobs.stopAll();
    await rm(root, { recursive: true, force: true });
  }
});

test('Git historical comparisons resolve safe refs and reject directory or sensitive paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'db-historical-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  try {
    git('init');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    await writeFile(join(root, 'a.txt'), 'before\n');
    await writeFile(join(root, '.env'), 'private\n');
    git('add', '.');
    git('commit', '-m', 'first');
    const from = git('rev-parse', 'HEAD');
    await writeFile(join(root, 'a.txt'), 'after\n');
    await writeFile(join(root, '.env'), 'private changed\n');
    git('add', '.');
    git('commit', '-m', 'second');
    const workspace = await Workspace.open(root),
      a = issueAgent('a', presets.Developer, 1).agent;
    const registry = new Registry({
      workspace,
      jobs: new Jobs(),
      active: () => true,
      approve: async () => true,
      audit: () => {},
    });
    const r = (await registry.invoke(a, 'inspect', 'git.diff', {
      paths: ['a.txt'],
      from,
      to: 'HEAD',
    })) as { output: string };
    assert.match(r.output, /-before/);
    assert.match(r.output, /\+after/);
    assert.ok(!r.output.includes('private'));
    await assert.rejects(
      registry.invoke(a, 'inspect', 'git.diff', { paths: ['.env'], from, to: 'HEAD' }),
      /blocked|non-sensitive/i,
    );
    await assert.rejects(
      registry.invoke(a, 'inspect', 'git.diff', { paths: ['.'], from, to: 'HEAD' }),
    );
    await assert.rejects(registry.invoke(a, 'inspect', 'git.show', { commit: '--help' }));
    assert.match(
      ((await registry.invoke(a, 'inspect', 'git.show', {})) as { output: string }).output,
      /second/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('HTTP headers allow only bounded safe values, without host or auth overrides', async () => {
  assert.throws(() => safeHttpHeaders.parse({ authorization: 'Bearer example' }));
  assert.throws(() => safeHttpHeaders.parse({ host: 'external.invalid' }));
  assert.throws(() => safeHttpHeaders.parse({ accept: 'text/plain\r\nX-Foo: injected' }));
  const server = createServer((req, res) => {
    res.end(req.headers.accept || '');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const r = await localHttp({
      port,
      method: 'GET',
      path: '/',
      timeoutMs: 2000,
      headers: { accept: 'text/plain' },
    });
    assert.equal(r.body, 'text/plain');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
