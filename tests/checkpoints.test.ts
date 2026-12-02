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
