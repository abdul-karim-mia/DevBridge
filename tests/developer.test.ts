import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Workspace } from '../src/workspace';
import { detectProject } from '../src/core/developer';
import { Registry } from '../src/registry';
import { Jobs } from '../src/jobs';
import { issueAgent, presets } from '../src/policy';
test('project detection returns only known commands and does not execute scripts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-project-'));
  try {
    const w = await Workspace.open(root);
    assert.equal((await detectProject(w)).kind, 'unknown');
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({
        packageManager: 'pnpm@10.0.0',
        scripts: { test: 'exit 99', build: 'custom', typecheck: 'tsc' },
      }),
    );
    const p = await detectProject(w);
    assert.equal(p.manager, 'pnpm');
    assert.deepEqual(p.plans.test, { executable: 'pnpm', args: ['run', 'test'] });
    assert.equal(p.plans.lint, undefined);
    assert.deepEqual(p.plans.typecheck?.args, ['run', 'typecheck']);
    const jobs = new Jobs();
    const registry = new Registry({
      workspace: w,
      jobs,
      active: () => true,
      approve: async () => false,
      audit: () => {},
    });
    const a = issueAgent('test', presets.Developer, 1).agent;
    await assert.rejects(registry.invoke(a, 'run', 'project.test', {}), /Permission denied/);
    assert.equal(jobs.running, 0);
    assert.ok(registry.catalog().find((o) => o.id === 'project.test')?.forceAsk);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
