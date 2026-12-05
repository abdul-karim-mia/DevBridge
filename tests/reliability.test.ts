import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executionEnvironment } from '../src/core/environment';
import { SavedAudit } from '../src/core/saved-audit';
import { Workspace } from '../src/workspace';
test('environment policy only includes selected variables outside inherited mode', () => {
  const source = {
    PATH: '/bin',
    HOME: '/home/user',
    SECRET: 'private',
    PROJECT_VAR: 'yes',
    NODE_OPTIONS: 'bad',
  };
  assert.deepEqual(executionEnvironment('minimal', [], source), {
    PATH: '/bin',
    HOME: '/home/user',
  });
  assert.deepEqual(executionEnvironment('project', ['PROJECT_VAR'], source), {
    PATH: '/bin',
    HOME: '/home/user',
    PROJECT_VAR: 'yes',
  });
  assert.deepEqual(executionEnvironment('inherited', [], source), source);
});
test('saved audit coalesces writes, strips invalid entries, persists only metadata and clears', async () => {
  let persisted: unknown = [];
  const log = new SavedAudit(
    [],
    async (rows) => {
      persisted = structuredClone(rows);
    },
    () => {
      assert.fail('save failed');
    },
  );
  const row = {
    time: 1,
    agent: 'a'.repeat(16),
    root: 'b'.repeat(24),
    operation: 'file.read',
    status: 'ok' as const,
    duration: 4,
  };
  log.record(row);
  log.record({ ...row, time: 2 });
  await log.flush();
  const reopened = new SavedAudit(
    persisted,
    async () => {},
    () => {},
  );
  assert.equal(reopened.list().length, 2);
  assert.equal(reopened.count, 2);
  assert.equal(reopened.list()[0].time, 2);
  log.record({ ...row, output: 'secret' } as typeof row);
  await log.flush();
  assert.equal(log.list().length, 2);
  await log.clear();
  assert.equal(log.count, 0);
  assert.deepEqual(persisted, []);
});
test('recursive search respects nested gitignore and explicit file search remains available', async () => {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-ignore-'));
  try {
    await mkdir(join(root, 'nested'));
    await writeFile(join(root, '.gitignore'), '*.tmp\nignored/\n');
    await writeFile(join(root, 'a.tmp'), 'needle');
    await writeFile(join(root, 'ok.txt'), 'needle');
    await writeFile(join(root, 'nested', '.gitignore'), 'hidden.txt\n!keep.tmp\n');
    await writeFile(join(root, 'nested', 'hidden.txt'), 'needle');
    await writeFile(join(root, 'nested', 'keep.tmp'), 'needle');
    const w = await Workspace.open(root);
    assert.deepEqual((await w.search('needle')).matches.map((m) => m.path).sort(), [
      'nested/keep.tmp',
      'ok.txt',
    ]);
    assert.equal((await w.search('needle', 'a.tmp')).matches.length, 1);
    assert.deepEqual((await w.find('*.tmp')).files, ['nested/keep.tmp']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
