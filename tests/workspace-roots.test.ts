import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Workspace } from '../src/workspace';
import {
  describeWorkspaceRoot,
  parseWorkspaceRoots,
  reopenWorkspaceRoot,
} from '../src/core/workspace-roots';
import { WorkspaceRouter } from '../src/router';
import { Registry } from '../src/registry';
import { Jobs } from '../src/jobs';
import { issueAgent, parsePersistedAgents, presets } from '../src/policy';

test('workspace registrations restore both editor and standalone roots with exact original grants', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'devbridge-roots-'));
  const jobs = new Jobs();
  try {
    const editor = join(dir, 'editor');
    const standalone = join(dir, 'standalone');
    await mkdir(editor);
    await mkdir(standalone);
    const e = await describeWorkspaceRoot(
      await Workspace.open(editor),
      editor,
      'Editor',
      'editor',
      randomUUID(),
    );
    const s = await describeWorkspaceRoot(
      await Workspace.open(standalone),
      standalone,
      'Portfolio',
      'folder',
      randomUUID(),
    );
    const saved = parseWorkspaceRoots(JSON.parse(JSON.stringify({ version: 1, roots: [e, s] })))!;
    const { agent } = issueAgent('a', presets.Observer, 1, {
      [e.id]: { generation: e.generation, rules: presets.Observer },
      [s.id]: { generation: s.generation, rules: presets.Observer },
    });
    const { agent: other } = issueAgent('b', presets.Observer, 1, {
      [e.id]: { generation: e.generation, rules: presets.Observer },
    });
    const agents = parsePersistedAgents(JSON.parse(JSON.stringify([agent, other])));
    assert.equal(agents.length, 2);
    const router = new WorkspaceRouter(jobs, (a) => agents.includes(a));
    for (const entry of saved) {
      const workspace = await reopenWorkspaceRoot(entry, [editor]);
      const registry = new Registry({
        workspace,
        jobs,
        active: (a) => router.isActive(a),
        approve: async () => true,
        audit: () => {},
        diagnostics: () => [],
        symbols: async () => [],
      });
      router.add(
        { id: entry.id, name: entry.name, kind: entry.kind, workspace, registry },
        entry.generation,
      );
    }
    assert.deepEqual(
      router.list(agents[0]).map((r) => r.id),
      [e.id, s.id],
    );
    assert.deepEqual(
      router.list(agents[1]).map((r) => r.id),
      [e.id],
    );
    await assert.rejects(reopenWorkspaceRoot(e, []), /no longer open/);
    const old = router.resolve(agents[0], s.id).scoped;
    router.remove(s.id);
    router.add({
      id: s.id,
      name: s.name,
      kind: s.kind,
      workspace: await Workspace.open(standalone),
      registry: new Registry({
        workspace: await Workspace.open(standalone),
        jobs,
        active: (a) => router.isActive(a),
        approve: async () => true,
        audit: () => {},
        diagnostics: () => [],
        symbols: async () => [],
      }),
    });
    assert.equal(router.isActive(old), false);
    assert.deepEqual(
      router.list(agents[0]).map((r) => r.id),
      [e.id],
    );
    router.clear();
    await rename(standalone, join(dir, 'old'));
    await mkdir(standalone);
    await assert.rejects(reopenWorkspaceRoot(s, [editor]), /identity changed/);
    await rm(standalone, { recursive: true });
    await assert.rejects(reopenWorkspaceRoot(s, [editor]));
    await writeFile(standalone, 'file');
    await assert.rejects(
      describeWorkspaceRoot(
        await Workspace.open(standalone),
        standalone,
        'File',
        'folder',
        randomUUID(),
      ),
      /not a directory/,
    );
    assert.throws(() => parseWorkspaceRoots({ version: 1, roots: [e, e] }), /overlapping/);
    assert.throws(() => parseWorkspaceRoots({ version: 1, roots: [{ ...e, kind: 'peer' }] }));
    assert.throws(() => parseWorkspaceRoots({ version: 1, roots: [{ ...e, root: 'relative' }] }));
    assert.throws(
      () => parseWorkspaceRoots({ version: 1, roots: [{ ...e, id: 'a'.repeat(24) }] }),
      /Invalid/,
    );
    assert.deepEqual(parseWorkspaceRoots({ version: 1, roots: [] }), []);
    assert.equal(parseWorkspaceRoots(undefined), undefined);
  } finally {
    await jobs.stopAll();
    await rm(dir, { recursive: true, force: true });
  }
});
