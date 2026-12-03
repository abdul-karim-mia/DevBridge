import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry } from '../src/registry';
import { Jobs } from '../src/jobs';
import { Workspace } from '../src/workspace';
import { WorkspaceRouter, rootId } from '../src/router';
import {
  issueAgent,
  parsePersistedAgents,
  presets,
  type Agent,
  type ScopedAgent,
} from '../src/policy';
import {
  applyPatch,
  bulkPatch,
  emptyPatch,
  effectiveRule,
  grantDecision,
  presetPatch,
} from '../src/core/access-model';
import { rememberedCallKey } from '../src/policy';
const ops = Registry.templateCatalog();
const op = (id: string) => {
  const found = ops.find((o) => o.id === id);
  assert.ok(found, id);
  return found;
};
test('explicit bulk and individual permissions respect old grants, hard denies and standalone review', () => {
  const grant = {
    rules: { ...presets.Developer },
    toolRules: {},
    overrides: { 'checkpoint.restore': 'allow' as const },
  };
  const restore = op('checkpoint.restore');
  assert.equal(effectiveRule(restore, 'allow', 'allow', 'allow'), 'ask');
  const all = applyPatch(grant, bulkPatch(emptyPatch(), ops, 'allow', true), ops);
  assert.ok(
    ops.every(
      (o) =>
        effectiveRule(
          o,
          all.overrides[o.id] || 'inherit',
          all.rules[o.group],
          'allow',
          all.toolRules[o.tool],
          false,
          all.reviewAllows.includes(o.id),
        ) === 'allow',
    ),
  );
  assert.ok(all.reviewAllows.includes(restore.id));
  const denied = applyPatch(all, bulkPatch(emptyPatch(), ops, 'block', true), ops);
  assert.equal(denied.reviewAllows.length, 0);
  assert.equal(effectiveRule(restore, 'allow', 'block', 'allow', 'allow', false, true), 'block');
  assert.equal(
    effectiveRule(
      { ...restore, lockedReview: true },
      'allow',
      'allow',
      'allow',
      'allow',
      false,
      true,
    ),
    'ask',
  );
  const ask = applyPatch(all, bulkPatch(emptyPatch(), ops, 'ask', true), ops);
  assert.ok(
    ops.every(
      (o) =>
        effectiveRule(
          o,
          ask.overrides[o.id] || 'inherit',
          ask.rules[o.group],
          'ask',
          ask.toolRules[o.tool],
          false,
          ask.reviewAllows.includes(o.id),
        ) === 'ask',
    ),
  );
  const reset = applyPatch(
    all,
    { ...emptyPatch(), operations: { 'checkpoint.restore': 'ask' } },
    ops,
  );
  assert.ok(!reset.reviewAllows.includes(restore.id));
  const id = 'a'.repeat(24);
  for (const auth of ['manual', 'oauth'] as const) {
    const a = issueAgent(
      'fixture',
      presets.Developer,
      1,
      { [id]: { generation: 'g', ...all } },
      auth,
    ).agent;
    assert.deepEqual(
      parsePersistedAgents(JSON.parse(JSON.stringify([a])), Date.now(), true)[0].workspaces?.[id]
        .reviewAllows,
      all.reviewAllows,
    );
  }
});
test('live registry remembers checkpoint restoration and denies unauthorized reuse', async () => {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-review-'));
  const jobs = new Jobs();
  try {
    const ws = await Workspace.open(root);
    await ws.create('a.txt', 'a');
    let agent: Agent,
      approvals = 0;
    const router = new WorkspaceRouter(jobs, (a) => a === agent);
    const registry = new Registry({
      workspace: ws,
      jobs,
      active: (a) => router.isActive(a),
      approve: async (_a, id, _args, _signal, eligible) => {
        assert.equal(id, 'checkpoint.restore');
        assert.equal(eligible, true);
        approvals++;
        return 'always';
      },
      rememberApproval: async (a, _id, key) => {
        const g = (a as ScopedAgent).scope.grant;
        g.rememberedCalls = [...(g.rememberedCalls || []), key];
      },
      audit: () => {},
    });
    const id = rootId(ws.root);
    router.add({ id, name: 'fixture', workspace: ws, registry }, 'g');
    agent = issueAgent(
      'fixture',
      presets.Developer,
      1,
      router.grants([id], presets.Developer),
    ).agent;
    for (let i = 0; i < 2; i++) {
      const read = JSON.parse(
        (await router.call(agent, 'read', 'file.read', { path: 'a.txt' }, 12000, id)) as string,
      );
      const edit = JSON.parse(
        (await router.call(
          agent,
          'edit',
          'file.replace',
          { path: 'a.txt', hash: read.hash, oldText: 'a', newText: 'b' },
          12000,
          id,
        )) as string,
      );
      await router.call(agent, 'edit', 'checkpoint.restore', { id: edit.checkpoint }, 12000, id);
    }
    assert.equal(approvals, 2);
    assert.equal(router.discover(agent, '', 'checkpoint.restore', 0, id)[0].permission, 'ask');
    agent.workspaces![id].rules.edit = 'block';
    await assert.rejects(
      router.call(
        agent,
        'edit',
        'checkpoint.restore',
        { id: '9d191a01-3ea4-4d7a-a180-18f1dbf136ab' },
        12000,
        id,
      ),
      /Blocked/,
    );
  } finally {
    await jobs.stopAll();
    await rm(root, { recursive: true, force: true });
  }
});

test('Developer preset permits normal edits and project tasks but not destructive or arbitrary execution', () => {
  const original = { rules: { ...presets.Developer }, overrides: {}, toolRules: {} };
  const grant = applyPatch(original, presetPatch('Developer', presets.Developer, ops), ops);
  for (const id of [
    'file.create',
    'file.replace',
    'file.write',
    'file.patch',
    'project.test',
    'project.build',
    'git.commit',
  ])
    assert.equal(grantDecision(ops, grant, 'ask', id), 'allow', id);
  for (const id of ['file.delete', 'file.changeSet', 'command.run', 'command.shell', 'git.push'])
    assert.equal(grantDecision(ops, grant, 'ask', id), 'ask', id);
  const locked = ops.map((o) => (o.id === 'file.write' ? { ...o, lockedReview: true } : o));
  const lockedGrant = applyPatch(
    original,
    presetPatch('Developer', presets.Developer, locked),
    locked,
  );
  assert.equal(grantDecision(locked, lockedGrant, 'ask', 'file.write'), 'ask');
  const denied = applyPatch(
    grant,
    { ...emptyPatch(), operations: { 'file.replaceMany': 'block' } },
    ops,
  );
  assert.equal(grantDecision(ops, denied, 'ask', 'file.write'), 'block');
});

test('revoking one remembered approval leaves other exact approvals and rules intact', () => {
  const first = rememberedCallKey('command.run', { executable: 'node', args: ['-v'] });
  const second = rememberedCallKey('command.run', { executable: 'node', args: ['--help'] });
  const original = {
    rules: { ...presets.Developer },
    overrides: {},
    toolRules: {},
    rememberedCalls: [first, second],
  };
  const next = applyPatch(original, { ...emptyPatch(), revokeRemembered: [first] }, ops);
  assert.deepEqual(next.rememberedCalls, [second]);
  assert.deepEqual(next.rules, original.rules);
  assert.deepEqual(original.rememberedCalls, [first, second]);
});
