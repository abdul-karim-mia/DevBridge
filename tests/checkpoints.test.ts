import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Workspace, hash } from '../src/workspace';
import { Registry } from '../src/registry';
import { Jobs } from '../src/jobs';
import { issueAgent, presets } from '../src/policy';
import { applyHunks } from '../src/core/checkpoints';
test('strict patch hunks verify positions and context, preserve CRLF', () => {
  assert.equal(
    applyHunks('a\r\nb\r\nc\r\n', '@@ -2,1 +2,2 @@\n-b\n+B\n+D'),
    'a\r\nB\r\nD\r\nc\r\n',
  );
  assert.equal(applyHunks('a\r\nb\nc\r\nd', '@@ -2 +2 @@\n-b\n+B'), 'a\r\nB\nc\r\nd');
  assert.throws(() => applyHunks('a\nb\n', '@@ -2 +2 @@\n-x\n+y'), /context/);
  assert.throws(() => applyHunks('a\n', '@@ -1 +5 @@\n-a\n+b'), /position/);
  assert.throws(() => applyHunks('a\n', '*** Delete File: a'), /header/);
});
test('multi-file patch checkpoint is owner-scoped and conflicts prevent any restore writes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-checkpoint-'));
  try {
    const w = await Workspace.open(root),
      j = new Jobs();
    const a = issueAgent('a', presets.Developer, 1).agent,
      b = issueAgent('b', presets.Developer, 1).agent;
    const registry = new Registry({
      workspace: w,
      jobs: j,
      active: () => true,
      approve: async () => true,
      audit: () => {},
    });
    await w.create('a.txt', 'a\n');
    await w.create('b.txt', 'b\n');
    const patch = {
      files: [
        { path: 'a.txt', hash: hash('a\n'), patch: '@@ -1 +1 @@\n-a\n+A' },
        { path: 'b.txt', hash: hash('b\n'), patch: '@@ -1 +1 @@\n-b\n+B' },
      ],
    };
    const result = (await registry.invoke(a, 'edit', 'file.patch', patch)) as {
      checkpoint: string;
    };
    assert.ok(result.checkpoint);
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'A\n');
    await assert.rejects(
      registry.invoke(b, 'edit', 'checkpoint.restore', { id: result.checkpoint }),
      /Checkpoint unavailable/,
    );
    await writeFile(join(root, 'b.txt'), 'human\n');
    await assert.rejects(
      registry.invoke(a, 'edit', 'checkpoint.restore', { id: result.checkpoint }),
      /File changed/,
    );
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'A\n');
    await writeFile(join(root, 'b.txt'), 'B\n');
    await registry.invoke(a, 'edit', 'checkpoint.restore', { id: result.checkpoint });
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'a\n');
    assert.equal(await readFile(join(root, 'b.txt'), 'utf8'), 'b\n');
    await assert.rejects(
      registry.invoke(a, 'edit', 'checkpoint.restore', { id: result.checkpoint }),
      /Checkpoint unavailable/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('mixed change sets preflight, restore created and deleted files, and respect child permissions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-mixed-'));
  try {
    const w = await Workspace.open(root);
    const a = issueAgent('a', presets.Developer, 1).agent;
    const b = issueAgent('b', presets.Developer, 1).agent;
    const registry = new Registry({
      workspace: w,
      jobs: new Jobs(),
      active: () => true,
      approve: async () => true,
      audit: () => {},
    });
    await w.create('old.txt', 'old\n');
    await w.create('edit.txt', 'before\n');
    const args = {
      files: [
        { kind: 'create', path: 'new.txt', content: 'new\n' },
        {
          kind: 'update',
          path: 'edit.txt',
          hash: hash('before\n'),
          patch: '@@ -1 +1 @@\n-before\n+after',
        },
        { kind: 'delete', path: 'old.txt', hash: hash('old\n') },
      ],
    };
    a.overrides = { 'file.delete': 'block' };
    await assert.rejects(registry.invoke(a, 'edit', 'file.changeSet', args), /Blocked/);
    a.overrides = {};
    await registry.invoke(a, 'edit', 'file.changeSet', { ...args, preview: true });
    assert.equal(await readFile(join(root, 'old.txt'), 'utf8'), 'old\n');
    await assert.rejects(readFile(join(root, 'new.txt')), /ENOENT/);
    const res = (await registry.invoke(a, 'edit', 'file.changeSet', args)) as {
      checkpoint: string;
    };
    assert.ok(res.checkpoint);
    await assert.rejects(readFile(join(root, 'old.txt')), /ENOENT/);
    assert.equal(await readFile(join(root, 'edit.txt'), 'utf8'), 'after\n');
    await assert.rejects(
      registry.invoke(b, 'edit', 'checkpoint.restoreChanges', { id: res.checkpoint }),
      /Checkpoint unavailable/,
    );
    await writeFile(join(root, 'new.txt'), 'human');
    await assert.rejects(
      registry.invoke(a, 'edit', 'checkpoint.restoreChanges', { id: res.checkpoint }),
      /File changed/,
    );
    assert.equal(await readFile(join(root, 'edit.txt'), 'utf8'), 'after\n');
    await writeFile(join(root, 'new.txt'), 'new\n');
    await registry.invoke(a, 'edit', 'checkpoint.restoreChanges', { id: res.checkpoint });
    assert.equal(await readFile(join(root, 'old.txt'), 'utf8'), 'old\n');
    assert.equal(await readFile(join(root, 'edit.txt'), 'utf8'), 'before\n');
    await assert.rejects(readFile(join(root, 'new.txt')), /ENOENT/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('directory removal requires an exact manifest, blocks protected content, and can restore the tree', async () => {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-tree-'));
  try {
    const w = await Workspace.open(root);
    const a = issueAgent('a', presets.Developer, 1).agent;
    const registry = new Registry({
      workspace: w,
      jobs: new Jobs(),
      active: () => true,
      approve: async () => true,
      audit: () => {},
    });
    await w.create('tree/nested/a.txt', 'a', true);
    await w.mkdir('tree/empty');
    await assert.rejects(
      registry.invoke(a, 'inspect', 'directory.planDelete', { path: '.' }),
      /root/,
    );
    await writeFile(join(root, 'tree', '.env'), 'secret');
    await assert.rejects(
      registry.invoke(a, 'inspect', 'directory.planDelete', { path: 'tree' }),
      /blocked/i,
    );
    await rm(join(root, 'tree', '.env'));
    const args = { path: 'tree' };
    const plan = (await registry.invoke(a, 'inspect', 'directory.planDelete', args)) as {
      hash: string;
    };
    await writeFile(join(root, 'tree', 'nested', 'a.txt'), 'human');
    await assert.rejects(
      registry.invoke(a, 'action', 'directory.delete', { ...args, hash: plan.hash }),
      /changed/,
    );
    assert.equal(await readFile(join(root, 'tree', 'nested', 'a.txt'), 'utf8'), 'human');
    const next = (await registry.invoke(a, 'inspect', 'directory.planDelete', args)) as {
      hash: string;
    };
    const res = (await registry.invoke(a, 'action', 'directory.delete', {
      ...args,
      hash: next.hash,
    })) as { checkpoint: string };
    assert.ok(res.checkpoint);
    await assert.rejects(readFile(join(root, 'tree', 'nested', 'a.txt')), /ENOENT/);
    await registry.invoke(a, 'edit', 'checkpoint.restoreChanges', { id: res.checkpoint });
    assert.equal(await readFile(join(root, 'tree', 'nested', 'a.txt'), 'utf8'), 'human');
    const empty = await w.stat('tree/empty');
    assert.equal(empty.kind, 'directory');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('individual create/delete checkpoints do not overwrite new content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-create-delete-'));
  try {
    const w = await Workspace.open(root);
    const a = issueAgent('a', presets.Developer, 1).agent;
    const registry = new Registry({
      workspace: w,
      jobs: new Jobs(),
      active: () => true,
      approve: async () => true,
      audit: () => {},
    });
    const created = (await registry.invoke(a, 'edit', 'file.create', {
      path: 'new.txt',
      content: 'x',
    })) as { checkpoint: string; hash: string };
    assert.ok(created.checkpoint);
    await registry.invoke(a, 'edit', 'checkpoint.restoreChanges', { id: created.checkpoint });
    await assert.rejects(readFile(join(root, 'new.txt')), /ENOENT/);
    await w.create('old.txt', 'old');
    const deleted = (await registry.invoke(a, 'action', 'file.delete', {
      path: 'old.txt',
      hash: hash('old'),
    })) as { checkpoint: string };
    await w.create('old.txt', 'human');
    await assert.rejects(
      registry.invoke(a, 'edit', 'checkpoint.restoreChanges', { id: deleted.checkpoint }),
      /exists/,
    );
    assert.equal(await readFile(join(root, 'old.txt'), 'utf8'), 'human');
    await rm(join(root, 'old.txt'));
    await registry.invoke(a, 'edit', 'checkpoint.restoreChanges', { id: deleted.checkpoint });
    assert.equal(await readFile(join(root, 'old.txt'), 'utf8'), 'old');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
