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
import { applyPatch, emptyPatch, effectiveRule } from '../src/core/access-model';
import { ApprovalManager, approvalError, formatApprovalDetail } from '../src/core/approvals';
import { connectionMethods, methodGuide, setupLinks } from '../src/core/setup-guide';
import { credentialText } from '../src/core/credential-format';
import { inbound } from '../src/ui/protocol';

test('client setup formats and provider destinations are explicit and allowlisted', () => {
  const url = 'https://example.test/mcp',
    token = 'sample';
  assert.equal(credentialText(url, token, 'header'), 'Bearer sample');
  assert.equal(credentialText(url, token, 'bearer'), 'sample');
  assert.equal(JSON.parse(credentialText(url, token, 'json')).mcpServers.devbridge.type, 'http');
  assert.deepEqual(JSON.parse(credentialText(url, token, 'geminiCli')), {
    mcpServers: { devbridge: { httpUrl: url, headers: { Authorization: 'Bearer sample' } } },
  });
  assert.deepEqual(JSON.parse(credentialText(url, token, 'vscode')), {
    servers: { devbridge: { type: 'http', url, headers: { Authorization: 'Bearer sample' } } },
  });
  assert.deepEqual(JSON.parse(credentialText(url, token, 'cursor')), {
    mcpServers: { devbridge: { url, headers: { Authorization: 'Bearer sample' } } },
  });
  assert.equal(
    JSON.parse(credentialText(url, token, 'claudeCode')).mcpServers.devbridge.type,
    'http',
  );
  assert.equal(
    new URL(credentialText(url, token, 'direct')).searchParams.get('access_token'),
    token,
  );
  assert.deepEqual(connectionMethods('chatgpt', true, true), ['cimd', 'dcr', 'manual', 'direct']);
  assert.deepEqual(connectionMethods('claude', false, false), ['header', 'direct']);
  assert.deepEqual(connectionMethods('gemini', true, true), ['dcr', 'manual']);
  assert.deepEqual(connectionMethods('gemini', false, true), []);
  assert.ok(connectionMethods('token', true, true).includes('legacy'));
  assert.match(methodGuide('claude', 'header'), /Request headers/);
  assert.match(methodGuide('gemini', 'manual'), /redirect URI/);
  assert.equal(setupLinks.ngrokDomains.url, 'https://dashboard.ngrok.com/domains');
  assert.ok(
    inbound.safeParse({
      type: 'link',
      id: '9d191a01-3ea4-4d7a-a180-18f1dbf136ab',
      link: 'ngrokDomains',
    }).success,
  );
  assert.ok(
    !inbound.safeParse({
      type: 'link',
      id: '9d191a01-3ea4-4d7a-a180-18f1dbf136ab',
      link: 'https://untrusted.test',
    }).success,
  );
});
test('always approval is request-bound and cannot be forged for mandatory-only reviews', async () => {
  const approvals = new ApprovalManager(() => {});
  const info = { agentId: 'a', agent: 'A', workspace: 'fixture', operation: 'file.read' };
  let answer = approvals.request({ ...info, rememberable: true }, 'detail', () => true);
  await approvals.review(approvals.list()[0].id, async () => 'always');
  assert.equal(await answer, 'always');
  answer = approvals.request({ ...info, rememberable: false }, 'detail', () => true);
  await approvals.review(approvals.list()[0].id, async () => 'always');
  assert.equal(await answer, 'invalid');
  const ac = new AbortController();
  answer = approvals.request({ ...info, rememberable: true }, 'detail', () => true, ac.signal);
  const id = approvals.list()[0].id;
  ac.abort();
  await approvals.review(id, async () => 'always');
  assert.equal(await answer, 'cancelled');
  assert.ok(
    inbound.safeParse({ type: 'alwaysAllow', id: '9d191a01-3ea4-4d7a-a180-18f1dbf136ab' }).success,
  );
  assert.ok(
    !inbound.safeParse({
      type: 'alwaysAllow',
      id: '9d191a01-3ea4-4d7a-a180-18f1dbf136ab',
      operation: 'git.push',
    }).success,
  );
});
test('only affirmative approval results can authorize execution', () => {
  assert.equal(approvalError(true), undefined);
  assert.equal(approvalError('always'), undefined);
  for (const result of [
    false,
    'timeout',
    'cancelled',
    'revoked',
    'busy',
    'unavailable',
    'invalid',
  ] as const)
    assert.ok(approvalError(result) instanceof Error);
  assert.match(approvalError('timeout')!.message, /timed out/);
  assert.match(approvalError(false)!.message, /denied by local review/);
});
test('remembered push is explicit, scoped, persistent and reset by relevant Access changes', () => {
  const ops = Registry.templateCatalog(),
    push = ops.find((o) => o.id === 'git.push')!,
    commit = ops.find((o) => o.id === 'git.commit')!;
  assert.equal(effectiveRule(push, 'allow', 'allow', 'allow', 'allow'), 'ask');
  assert.equal(effectiveRule(push, 'allow', 'ask', 'ask', 'inherit', true), 'allow');
  assert.equal(effectiveRule(push, 'allow', 'block', 'allow', 'allow', true), 'block');
  assert.equal(effectiveRule(push, 'allow', 'allow', 'allow', 'block', true), 'block');
  assert.equal(effectiveRule(commit, 'allow', 'allow', 'allow', 'allow', true), 'ask');
  const id = 'a'.repeat(24),
    grant = {
      generation: 'g',
      rules: { ...presets.Developer },
      overrides: { 'git.push': 'allow' as const },
      rememberedPush: true,
    };
  const a = issueAgent('fixture', presets.Developer, 1, { [id]: grant }, 'oauth').agent;
  assert.equal(
    parsePersistedAgents(JSON.parse(JSON.stringify([a])), Date.now(), true)[0].workspaces?.[id]
      .rememberedPush,
    true,
  );
  assert.equal(
    applyPatch(grant, { ...emptyPatch(), operations: { 'file.read': 'ask' } }, ops).rememberedPush,
    true,
  );
  assert.equal(
    applyPatch(grant, { ...emptyPatch(), operations: { 'git.push': 'ask' } }, ops).rememberedPush,
    undefined,
  );
  assert.equal(
    applyPatch(grant, { ...emptyPatch(), tools: { action: 'allow' } }, ops).rememberedPush,
    undefined,
  );
  assert.equal(
    applyPatch(grant, { ...emptyPatch(), rules: { external: 'allow' } }, ops).rememberedPush,
    undefined,
  );
});
test('real registry saves only accepted operations; later calls use remembered permission', async () => {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-remember-'));
  const jobs = new Jobs();
  try {
    const ws = await Workspace.open(root);
    await ws.create('a.txt', 'fixture');
    let agent: Agent,
      calls = 0,
      saves = 0;
    const router = new WorkspaceRouter(jobs, (a) => a === agent && !a.paused);
    const registry = new Registry({
      workspace: ws,
      jobs,
      active: (a) => router.isActive(a),
      approve: async (_a, _op, _args, _signal, eligible) => {
        calls++;
        return eligible ? 'always' : false;
      },
      rememberApproval: async (a, _op, key) => {
        saves++;
        const g = (a as ScopedAgent).scope.grant;
        g.rememberedCalls = [...(g.rememberedCalls || []), key];
      },
      audit: () => {},
    });
    const id = rootId(ws.root);
    router.add({ id, name: 'fixture', workspace: ws, registry }, 'g');
    const grants = router.grants([id], presets.Developer);
    grants[id].overrides = { 'file.read': 'ask' };
    agent = issueAgent('fixture', presets.Developer, 1, grants).agent;
    await assert.rejects(
      router.call(agent, 'read', 'file.read', { path: 'missing.txt' }, 12000, id),
    );
    assert.equal(saves, 0);
    await router.call(agent, 'read', 'file.read', { path: 'a.txt' }, 12000, id);
    assert.equal(saves, 1);
    await router.call(agent, 'read', 'file.read', { path: 'a.txt' }, 12000, id);
    assert.equal(calls, 2);
    assert.equal(saves, 1);
    const args = { executable: process.execPath, args: ['--version'], waitMs: 3000 };
    await router.call(agent, 'run', 'command.run', args, 12000, id);
    assert.equal(saves, 2);
    await router.call(agent, 'run', 'command.run', args, 12000, id);
    assert.equal(calls, 3);
    assert.equal(saves, 2);
    await router.call(agent, 'run', 'command.run', { ...args, args: ['-v'] }, 12000, id);
    assert.equal(calls, 4);
    assert.equal(saves, 3);
    agent.workspaces![id].rememberedCalls = [];
    await router.call(agent, 'run', 'command.run', args, 12000, id);
    assert.equal(calls, 5);
    agent.workspaces![id].overrides = { 'command.run': 'block' };
    await assert.rejects(router.call(agent, 'run', 'command.run', args, 12000, id), /Blocked/);
    assert.equal(calls, 5);
  } finally {
    await jobs.stopAll();
    await rm(root, { recursive: true, force: true });
  }
});
test('formatApprovalDetail highlights script interpreters and operation-specific guidance', () => {
  const interp = formatApprovalDetail('Agent', 'Repo', '/repo', 'run', 'command.run', {
    executable: '/usr/bin/python3',
    args: ['-c', 'print(1)'],
  });
  assert.match(interp, /Script interpreters execute arbitrary code as your OS user/);
  const regular = formatApprovalDetail('Agent', 'Repo', '/repo', 'run', 'command.run', {
    executable: 'cargo',
    args: ['test'],
  });
  assert.match(regular, /Commands and Git hooks run as your OS user/);
  const restore = formatApprovalDetail(
    'Agent',
    'Repo',
    '/repo',
    'edit',
    'checkpoint.restore',
    { id: '123' },
    [{ path: 'a.txt' }],
  );
  assert.match(restore, /Restore affects only the checkpoint files/);
  assert.match(restore, /"files"/);
  const http = formatApprovalDetail('Agent', 'Repo', '/repo', 'run', 'http.request', {
    port: 3000,
    path: '/',
  });
  assert.match(http, /The request can affect the verified local service/);
});
