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
  type WorkspaceGrant,
} from '../src/policy';
import {
  applyPatch,
  accessOperations,
  bulkPatch,
  grantDecision,
  agentShellDecision,
  permissionReason,
  emptyPatch,
  effectiveRule,
  validatePatch,
  targets,
  common,
  type AccessModel,
} from '../src/core/access-model';
import { inbound } from '../src/ui/protocol';
const catalog = Registry.templateCatalog();
const op = (id: string) => {
  const found = catalog.find((o) => o.id === id);
  assert.ok(found, id);
  return found;
};
const wid = 'a'.repeat(24),
  other = 'b'.repeat(24),
  first = '1'.repeat(16),
  second = '2'.repeat(16);
const grant = (): WorkspaceGrant => ({
  generation: 'fixture',
  rules: { ...presets.Developer },
  toolRules: { edit: 'ask' },
  overrides: { 'file.read': 'ask' },
});
const model = (): AccessModel => ({
  revision: 'c'.repeat(64),
  defaults: { rules: { ...presets.Developer }, toolRules: {}, overrides: {} },
  shell: 'ask',
  operations: catalog,
  roots: [
    { id: wid, name: 'A', generation: 'fixture', operations: catalog },
    { id: other, name: 'B', generation: 'fixture', operations: catalog },
  ],
  agents: [
    { id: first, name: 'Claude', grants: { [wid]: grant() } },
    { id: second, name: 'ChatGPT', grants: { [other]: grant() } },
  ],
});
test('persistent tool rules inherit for new operations and cannot bypass hard denies or mandatory review', () => {
  const read = op('file.read');
  assert.equal(effectiveRule(read, 'inherit', 'allow', 'ask', 'ask'), 'ask');
  assert.equal(effectiveRule(read, 'allow', 'allow', 'ask', 'block'), 'block');
  assert.equal(effectiveRule(read, 'allow', 'block', 'allow', 'allow'), 'block');
  assert.equal(
    effectiveRule({ ...read, id: 'future.operation' }, 'inherit', 'allow', 'ask', 'ask'),
    'ask',
  );
  const shell = op('command.shell');
  assert.equal(effectiveRule(shell, 'inherit', 'allow', 'allow', 'ask'), 'ask');
  assert.equal(effectiveRule(shell, 'allow', 'allow', 'block', 'allow'), 'block');
  assert.equal(
    effectiveRule({ ...read, forceAsk: true }, 'allow', 'allow', 'allow', 'allow'),
    'ask',
  );
  const process = op('job.output');
  assert.equal(effectiveRule(process, 'inherit', 'ask', 'ask', 'ask'), 'ask');
  assert.equal(effectiveRule(process, 'inherit', 'ask', 'ask', 'inherit'), 'allow');
});
test('bulk and default scope patches never add workspace grants and preserve unrelated settings', () => {
  const m = model(),
    patch = { ...emptyPatch(), tools: { read: 'block' as const } };
  validatePatch(m, 'all', '*', patch);
  assert.deepEqual(
    targets(m, 'all', '*').map((t) => t.root),
    [wid, other],
  );
  assert.deepEqual(
    targets(m, 'all', wid).map((t) => t.agent),
    [first],
  );
  assert.deepEqual(targets(m, first, other), []);
  assert.throws(
    () => validatePatch(m, 'all', wid, { ...patch, access: 'allow' }),
    /Select one agent/,
  );
  assert.throws(
    () => validatePatch(m, 'defaults', '*', { ...patch, access: 'allow' }),
    /Invalid default/,
  );
  assert.throws(() => validatePatch(m, first, other, patch), /No existing/);
  assert.throws(() => validatePatch(m, 'all', '*', { ...patch, shell: 'allow' }), /workspace-wide/);
  assert.throws(
    () => validatePatch(m, 'all', '*', { ...patch, tools: { invalid: 'allow' } }),
    /Unknown tool/,
  );
  assert.throws(
    () => validatePatch(m, 'all', '*', { ...patch, operations: { 'invented.operation': 'allow' } }),
    /Unknown operation/,
  );
  const edited = applyPatch(m.agents[0].grants[wid], patch, catalog);
  assert.equal(edited.toolRules.read, 'block');
  assert.equal(edited.toolRules.edit, 'ask');
  assert.equal(edited.overrides['file.read'], 'ask');
  assert.equal(m.agents[0].grants[wid].toolRules?.read, undefined);
  assert.deepEqual(
    applyPatch(edited, { ...emptyPatch(), tools: { read: 'inherit' } }, catalog).toolRules,
    { edit: 'ask' },
  );
  assert.equal(common(['allow', 'ask']), 'mixed');
});
test('tool rules survive persistence, and registry enforces scope-specific denial and approval', async () => {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-access-'));
  const jobs = new Jobs();
  try {
    const ws = await Workspace.open(root);
    await ws.create('a.txt', 'fixture');
    let agent: Agent;
    let approvals = 0;
    const router = new WorkspaceRouter(jobs, (a) => a === agent);
    const registry = new Registry({
      workspace: ws,
      jobs,
      active: (a) => router.isActive(a),
      approve: async () => {
        approvals++;
        return false;
      },
      audit: () => {},
    });
    const id = rootId(ws.root);
    router.add({ id, name: 'Fixture', workspace: ws, registry }, 'generation');
    const grants = router.grants([id], presets.Developer);
    grants[id].toolRules = { read: 'block', edit: 'ask' };
    grants[id].overrides = { 'file.read': 'allow' };
    agent = issueAgent('fixture', presets.Developer, 1, grants).agent;
    const restored = parsePersistedAgents(JSON.parse(JSON.stringify([agent])))[0];
    assert.deepEqual(restored.workspaces?.[id].toolRules, grants[id].toolRules);
    agent = restored;
    await assert.rejects(
      router.call(agent, 'read', 'file.read', { path: 'a.txt' }, 12000, id),
      /Blocked/,
    );
    assert.equal(approvals, 0);
    assert.ok(!router.discover(agent, '', 'file.read', 0, id).length);
    agent.workspaces![id] = { ...agent.workspaces![id], toolRules: { read: 'ask' }, overrides: {} };
    await assert.rejects(
      router.call(agent, 'read', 'file.read', { path: 'a.txt' }, 12000, id),
      /Permission denied/,
    );
    assert.equal(approvals, 1);
  } finally {
    await jobs.stopAll();
    await rm(root, { recursive: true, force: true });
  }
});
test('saveAccess messages accept only typed scopes, operations and rule values', () => {
  const payload = {
    type: 'saveAccess',
    revision: 'a'.repeat(64),
    scope: 'all',
    root: '*',
    patch: { ...emptyPatch(), tools: { read: 'block' } },
  };
  assert.ok(inbound.safeParse(payload).success);
  for (const change of [
    { scope: 'arbitrary' },
    { root: '../../' },
    { revision: 'stale' },
    { patch: { ...payload.patch, tools: { read: 'unrestricted' } } },
    { patch: { ...payload.patch, agent: {} } },
  ])
    assert.equal(inbound.safeParse({ ...payload, ...change }).success, false);
});

test('bulk allow covers every actual workspace operation and does not erase opt-ins on unchanged limits', () => {
  const m = model();
  const extra = { ...op('project.test'), id: 'project.extra' };
  m.roots[0].operations = [...catalog, extra];
  const ops = accessOperations(m, 'all', '*');
  assert.ok(ops.some((o) => o.id === extra.id));
  assert.equal(
    accessOperations(m, 'defaults', '*').some((o) => o.id === extra.id),
    false,
  );
  const old = m.agents[0].grants[wid];
  const all = applyPatch(old, bulkPatch(emptyPatch(), ops, 'allow', false), ops);
  for (const id of [
    'project.test',
    'project.build',
    'project.lint',
    'project.dev',
    'job.input',
    extra.id,
  ]) {
    assert.equal(grantDecision(ops, all, 'allow', id), 'allow', id);
  }
  assert.ok(ops.every((o) => grantDecision(ops, all, 'allow', o.id) === 'allow'));
  const repeated = applyPatch(all, { ...emptyPatch(), rules: { execute: 'allow' } }, ops);
  assert.equal(grantDecision(ops, repeated, 'allow', 'project.test'), 'allow');
  const stale = { ...all, reviewAllows: all.reviewAllows.filter((id) => id !== 'project.test') };
  assert.equal(grantDecision(ops, stale, 'allow', 'project.test'), 'ask');
  assert.match(permissionReason(op('project.test'), stale, 'allow', ops), /Default review/);
  const changed = applyPatch(all, { ...emptyPatch(), rules: { execute: 'block' } }, ops);
  assert.equal(grantDecision(ops, changed, 'allow', 'project.test'), 'block');
});

test('Turbo overlays saved rules for future operations without overriding shell or locked review', () => {
  const saved = {
    ...grant(),
    rules: { ...presets.Observer },
    overrides: { 'file.read': 'block' as const },
  };
  const original = structuredClone(saved);
  const extra = { ...op('project.test'), id: 'project.future' };
  const ops = [...catalog, extra];
  for (const item of ops)
    assert.equal(grantDecision(ops, saved, 'allow', item.id, true), 'allow', item.id);
  assert.equal(grantDecision(ops, saved, 'block', 'command.shell', true), 'block');
  assert.equal(grantDecision(ops, saved, 'ask', 'command.shell', true), 'ask');
  const locked = ops.map((item) =>
    item.id === 'file.replaceMany' ? { ...item, lockedReview: true } : item,
  );
  assert.equal(grantDecision(locked, saved, 'allow', 'file.replaceMany', true), 'ask');
  assert.equal(grantDecision(locked, saved, 'allow', 'file.editMany', true), 'ask');
  assert.equal(grantDecision(ops, saved, 'allow', 'file.read'), 'block');
  assert.deepEqual(saved, original);
});

test('Turbo persists per credential, preserves grants, and invalidates stale scoped work', async () => {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-turbo-'));
  const jobs = new Jobs();
  try {
    const ws = await Workspace.open(root);
    await ws.create('a.txt', 'fixture');
    const router = new WorkspaceRouter(jobs, () => true);
    let approvals = 0;
    const registry = new Registry({
      workspace: ws,
      jobs,
      active: (a) => router.isActive(a),
      approve: async () => {
        approvals++;
        return false;
      },
      audit: () => {},
      shellPermission: () => 'block',
    });
    const id = rootId(ws.root);
    router.add({ id, name: 'Fixture', workspace: ws, registry }, 'generation');
    const grants = router.grants([id], presets.Observer);
    grants[id].overrides = { 'file.read': 'block' };
    const agent = issueAgent('turbo', presets.Observer, 1, grants).agent;
    const otherAgent = issueAgent('other', presets.Observer, 1, grants).agent;
    const before = router.resolve(agent, id).scoped;
    agent.turbo = true;
    agent.workspaces = structuredClone(agent.workspaces);
    assert.equal(router.isActive(before), false);
    const restored = parsePersistedAgents(JSON.parse(JSON.stringify([agent, otherAgent])));
    assert.equal(restored[0].turbo, true);
    assert.equal(restored[1].turbo, undefined);
    assert.deepEqual(restored[0].workspaces, grants);
    assert.equal(router.discover(restored[0], '', 'project.test', 0, id)[0].permission, 'allow');
    assert.equal(router.discover(restored[0], '', 'command.shell', 0, id).length, 0);
    assert.equal(router.discover(restored[1], '', 'project.test', 0, id).length, 0);
    assert.throws(() => router.resolve(restored[0], 'f'.repeat(24)), /not authorized/);
    await router.call(restored[0], 'read', 'file.read', { path: 'a.txt' }, 12000, id);
    assert.equal(approvals, 0);
    restored[0].turbo = false;
    restored[0].workspaces = structuredClone(restored[0].workspaces);
    assert.equal(router.discover(restored[0], '', 'file.read', 0, id).length, 0);
    assert.deepEqual(restored[0].workspaces, grants);
  } finally {
    await jobs.stopAll();
    await rm(root, { recursive: true, force: true });
  }
});

test('agent shell policy preserves legacy defaults, explicit restrictions and global Deny', () => {
  for (const global of ['allow', 'ask', 'block'] as const) {
    assert.equal(agentShellDecision(global, {}), global);
    assert.equal(agentShellDecision(global, { turbo: true }), global);
    assert.equal(agentShellDecision(global, { turbo: false, turboShell: true }), global);
    assert.equal(
      agentShellDecision(global, { turbo: true, turboShell: true }),
      global === 'block' ? 'block' : 'allow',
    );
    for (const individual of ['allow', 'ask', 'block'] as const)
      for (const turbo of [true, false])
        for (const turboShell of [true, false])
          assert.equal(
            agentShellDecision(global, { shellPermission: individual, turbo, turboShell }),
            global === 'block' ? 'block' : individual,
          );
  }
  const blockedGrant = { ...grant(), rules: { ...presets.Observer } };
  assert.equal(
    grantDecision(
      catalog,
      blockedGrant,
      agentShellDecision('ask', { shellPermission: 'allow' }),
      'command.shell',
    ),
    'block',
  );
  assert.equal(
    grantDecision(
      catalog,
      blockedGrant,
      agentShellDecision('ask', { turbo: true, turboShell: true }),
      'command.shell',
      true,
    ),
    'allow',
  );
  assert.equal(
    grantDecision(
      catalog,
      blockedGrant,
      agentShellDecision('ask', { turbo: true, shellPermission: 'block', turboShell: true }),
      'command.shell',
      true,
    ),
    'block',
  );
});

test('individual shell permission survives persistence and cannot authorize other agents or stale work', async () => {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-agent-shell-'));
  const jobs = new Jobs();
  try {
    const workspace = await Workspace.open(root);
    const router = new WorkspaceRouter(jobs, () => true);
    let global: 'allow' | 'ask' | 'block' = 'ask';
    let reviews = 0;
    const registry = new Registry({
      workspace,
      jobs,
      active: (a) => router.isActive(a),
      approve: async () => {
        reviews++;
        return false;
      },
      audit: () => {},
      shellPermission: () => global,
    });
    const id = rootId(workspace.root);
    router.add({ id, name: 'Fixture', workspace, registry }, 'generation');
    const grants = router.grants([id], presets.Developer);
    const a = issueAgent('first', presets.Developer, 1, grants).agent;
    const b = issueAgent('second', presets.Developer, 1, grants).agent;
    a.turbo = true;
    b.turbo = true;
    const permission = (agent: Agent) =>
      router.discover(agent, '', 'command.shell', 0, id)[0]?.permission || 'block';
    assert.equal(permission(a), 'ask');
    assert.equal(permission(b), 'ask');
    const old = router.resolve(a, id).scoped;
    a.turboShell = true;
    a.workspaces = structuredClone(a.workspaces);
    assert.equal(router.isActive(old), false);
    assert.equal(permission(a), 'allow');
    assert.equal(permission(b), 'ask');
    const restored = parsePersistedAgents(JSON.parse(JSON.stringify([a, b])));
    assert.equal(restored[0].turboShell, true);
    assert.equal(restored[1].turboShell, undefined);
    assert.deepEqual(restored[0].workspaces, grants);
    const result = await router.call(
      restored[0],
      'run',
      'command.shell',
      { script: 'echo devbridge-shell-test', waitMs: 1000 },
      12000,
      id,
    );
    assert.ok(result);
    assert.equal(reviews, 0);
    await assert.rejects(
      router.call(
        restored[1],
        'run',
        'command.shell',
        { script: 'echo must-not-execute', waitMs: 1000 },
        12000,
        id,
      ),
      /denied/i,
    );
    assert.equal(reviews, 1);
    restored[0].turbo = false;
    assert.equal(permission(restored[0]), 'ask');
    restored[0].shellPermission = 'allow';
    assert.equal(permission(restored[0]), 'allow');
    restored[0].shellPermission = 'ask';
    restored[0].turbo = true;
    assert.equal(permission(restored[0]), 'ask');
    restored[0].shellPermission = 'block';
    assert.equal(permission(restored[0]), 'block');
    const invalid = parsePersistedAgents([
      { ...restored[0], shellPermission: 'invalid', turboShell: true },
    ]);
    assert.equal(invalid[0].shellPermission, 'block');
    assert.equal(permission(invalid[0]), 'block');
    global = 'block';
    restored[0].shellPermission = 'allow';
    assert.equal(permission(restored[0]), 'block');
    assert.equal(permission(restored[1]), 'block');
  } finally {
    await jobs.stopAll();
    await rm(root, { recursive: true, force: true });
  }
});
