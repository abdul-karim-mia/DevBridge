import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Registry } from '../src/registry';
import { Workspace, hash } from '../src/workspace';
import { Jobs } from '../src/jobs';
import { WorkspaceRouter, rootId } from '../src/router';
import { issueAgent, presets, type Agent } from '../src/policy';
test('compound patch cannot weaken replacement Ask or Deny', async () => {
  const root = await mkdtemp(join(tmpdir(), 'db-policy-'));
  const jobs = new Jobs();
  try {
    const w = await Workspace.open(root);
    await w.create('a.txt', 'a\n');
    let agent: Agent;
    let approvals = 0;
    const router = new WorkspaceRouter(jobs, (a) => a === agent);
    const registry = new Registry({
      workspace: w,
      jobs,
      active: (a) => router.isActive(a),
      approve: async () => {
        approvals++;
        return false;
      },
      audit: () => {},
    });
    const id = rootId(w.root);
    router.add({ id, name: 'fixture', workspace: w, registry }, 'g');
    const grants = router.grants([id], presets.Developer);
    grants[id].overrides = { 'file.replaceMany': 'ask', 'file.patch': 'allow' };
    grants[id].reviewAllows = ['file.patch'];
    agent = issueAgent('fixture', presets.Developer, 1, grants).agent;
    const args = { files: [{ path: 'a.txt', hash: hash('a\n'), patch: '@@ -1 +1 @@\n-a\n+b' }] };
    assert.equal(router.discover(agent, '', 'file.patch', 0, id)[0].permission, 'ask');
    await assert.rejects(
      router.call(agent, 'edit', 'file.patch', args, 12000, id),
      /Permission denied/,
    );
    assert.equal(approvals, 1);
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'a\n');
    agent.workspaces![id].overrides!['file.replaceMany'] = 'block';
    await assert.rejects(router.call(agent, 'edit', 'file.patch', args, 12000, id), /Blocked/);
    assert.equal(approvals, 1);
    await assert.rejects(
      router.call(agent, 'run', 'command.run', { executable: 'powershell.exe' }, 12000, id),
      /command.shell/,
    );
  } finally {
    await jobs.stopAll();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
test('Git refuses missing ancestor path containing a protected tracked file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'db-git-path-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
    git('init', '-q');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    await mkdir(join(root, 'nested'));
    await writeFile(join(root, 'nested', '.env'), 'DUMMY_FIXTURE=not_a_secret\n');
    await writeFile(join(root, 'normal.txt'), 'before\n');
    git('add', '.');
    git('-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture');
    await rm(join(root, 'nested'), { recursive: true });
    await writeFile(join(root, 'normal.txt'), 'after\n');
    await mkdir(join(root, 'untracked'));
    await writeFile(join(root, 'untracked', '.env'), 'DUMMY_FIXTURE=not_a_secret\n');
    await writeFile(join(root, 'untracked', 'visible.txt'), 'visible\n');
    const environment = { ...process.env };
    delete environment.GIT_DIR;
    const registry = new Registry({
      workspace: await Workspace.open(root),
      jobs: new Jobs(4, () => environment),
      active: () => true,
      approve: async () => true,
      audit: () => {},
    });
    const agent = issueAgent('fixture', presets.Developer, 1).agent;
    const originalGitDir = process.env.GIT_DIR;
    process.env.GIT_DIR = join(root, 'nonexistent-git-dir');
    try {
      for (const op of ['git.status', 'git.branch']) {
        const status = (await registry.invoke(agent, 'inspect', op, {})) as { output: string };
        assert.match(status.output, /normal\.txt/);
        assert.match(status.output, /untracked\/visible\.txt/);
        assert.doesNotMatch(status.output, /\.env/);
      }
    } finally {
      if (originalGitDir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = originalGitDir;
    }
    for (const staged of [false, true])
      await assert.rejects(
        registry.invoke(agent, 'inspect', 'git.diff', { paths: ['nested'], staged }),
        /explicit/,
      );
    await assert.rejects(
      registry.invoke(agent, 'action', 'git.commit', { paths: ['nested'], message: 'fixture' }),
      /explicit/,
    );
    assert.match(
      JSON.stringify(
        await registry.invoke(agent, 'inspect', 'git.diff', { paths: ['normal.txt'] }),
      ),
      /after/,
    );
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
