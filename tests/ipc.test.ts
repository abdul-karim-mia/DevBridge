import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
  WindowCoordinator,
  WindowPeer,
  joinWindow,
  JoinedWindow,
  windowPairingCode,
} from '../src/ipc';
import { Workspace } from '../src/workspace';
import { WorkspaceRouter, rootId } from '../src/router';
import { Registry } from '../src/registry';
import { Jobs } from '../src/jobs';
import { Agent, issueAgent, presets } from '../src/policy';

test('authenticated local IPC joins a peer, routes editor calls, and revokes its roots on exit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'devbridge-ipc-fixture-'));
  const workspace = await Workspace.open(dir),
    id = rootId(workspace.root);
  await workspace.create('a.txt', 'fixture');
  const agents: Agent[] = [];
  const jobs = new Jobs();
  const router = new WorkspaceRouter(jobs, (a) => agents.includes(a));
  let approvals = 0,
    dirty = true,
    peer: WindowPeer | undefined,
    joined: JoinedWindow | undefined;
  let left!: () => void;
  const departed = new Promise<void>((resolve) => (left = resolve));
  const coordinator = new WindowCoordinator(
    async (candidate) => {
      approvals++;
      peer = candidate;
      assert.equal(candidate.roots[0].id, id);
      router.add({
        id,
        name: 'fixture',
        workspace,
        kind: 'peer',
        peerId: candidate.id,
        registry: new Registry({
          workspace,
          jobs,
          active: (a) => router.isActive(a),
          approve: async () => true,
          audit: () => {},
          beforeWrite: async (target) => {
            await candidate.call(id, 'beforeWrite', { path: relative(workspace.root, target) });
          },
          symbols: (target) =>
            candidate.call(id, 'symbols', { path: relative(workspace.root, target) }),
        }),
      });
      return true;
    },
    (peerId) => {
      for (const root of router.all().filter((r) => r.peerId === peerId)) router.remove(root.id);
      left();
    },
  );
  const roots = [{ id, name: 'fixture', root: workspace.root }];
  const handle = async (root: string, method: string, args: unknown) => {
    assert.equal(root, id);
    if (method === 'beforeWrite') {
      assert.deepEqual(args, { path: 'b.txt' });
      if (dirty) throw Error('Unsaved peer editor');
      return;
    }
    if (method === 'symbols') {
      assert.deepEqual(args, { path: 'a.txt' });
      return [{ name: 'FixtureSymbol', line: 1 }];
    }
    throw Error('Unexpected editor method');
  };
  try {
    await coordinator.start();
    const code = coordinator.issuePairing();
    const invalid = JSON.parse(Buffer.from(code, 'base64url').toString());
    invalid.key = randomBytes(32).toString('base64url');
    await assert.rejects(
      joinWindow(
        Buffer.from(JSON.stringify(invalid)).toString('base64url'),
        roots,
        handle,
        () => {},
      ),
      /pairing failed/,
    );
    assert.equal(approvals, 0);
    joined = await joinWindow(code, roots, handle, () => {});
    assert.equal(approvals, 1);
    assert.ok(peer?.alive);
    assert.ok(joined.alive);
    await assert.rejects(
      joinWindow(code, roots, handle, () => {}),
      /pairing failed/,
    );
    assert.equal(approvals, 1);
    const { agent } = issueAgent(
      'agent',
      presets.Developer,
      1,
      router.grants([id], presets.Developer),
    );
    agents.push(agent);
    const symbols = JSON.parse(
      (await router.call(agent, 'inspect', 'code.symbols', { path: 'a.txt' }, 12000)) as string,
    );
    assert.equal(symbols[0].name, 'FixtureSymbol');
    await assert.rejects(
      router.call(agent, 'edit', 'file.create', { path: 'b.txt', content: 'hello' }, 12000),
      /Unsaved peer editor/,
    );
    dirty = false;
    await router.call(agent, 'edit', 'file.create', { path: 'b.txt', content: 'hello' }, 12000);
    assert.equal((await workspace.read('b.txt')).text, 'hello');
    joined.close();
    await departed;
    assert.equal(router.list(agent).length, 0);
    assert.equal(router.all().length, 0);
    await assert.rejects(
      router.call(agent, 'read', 'file.read', { path: 'a.txt' }, 12000, id),
      /not authorized/,
    );
  } finally {
    joined?.close();
    await coordinator.close();
    jobs.stopAll();
    router.clear();
    await rm(dir, { recursive: true, force: true });
  }
});
test('local pairing denial does not register a peer', async () => {
  let approvals = 0,
    leaves = 0;
  const coordinator = new WindowCoordinator(
    async () => {
      approvals++;
      return false;
    },
    () => {
      leaves++;
    },
  );
  try {
    await coordinator.start();
    await assert.rejects(
      joinWindow(
        coordinator.issuePairing(),
        [{ id: 'a'.repeat(24), name: 'fixture', root: tmpdir() }],
        async () => [],
        () => {},
      ),
      /denied|failed/,
    );
    assert.equal(approvals, 1);
    assert.equal(leaves, 0);
  } finally {
    await coordinator.close();
  }
});

test('persistent local pairing survives multiple project windows', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'devbridge-ipc-persistent-'));
  const pairing = {
    socket:
      process.platform === 'win32'
        ? String.raw`\\.\pipe\devbridge-${randomUUID()}`
        : join(dir, 'socket'),
    key: randomBytes(32).toString('base64url'),
  };
  const roots = [{ id: 'b'.repeat(24), name: 'project', root: dir }];
  let approvals = 0;
  const coordinator = new WindowCoordinator(
    async () => {
      approvals++;
      return true;
    },
    () => {},
    pairing,
  );
  const handle = async () => undefined;
  let first: JoinedWindow | undefined;
  let second: JoinedWindow | undefined;
  try {
    await coordinator.start();
    const code = windowPairingCode(pairing);
    first = await joinWindow(code, roots, handle, () => {});
    second = await joinWindow(code, roots, handle, () => {});
    assert.equal(approvals, 2);
    assert.ok(first.alive && second.alive);
  } finally {
    first?.close();
    second?.close();
    await coordinator.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('persistent IPC endpoint recovers after the owning window restarts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'devbridge-ipc-restart-'));
  const pairing = {
    socket:
      process.platform === 'win32'
        ? String.raw`\\.\pipe\devbridge-${randomUUID()}`
        : join(dir, 'socket'),
    key: randomBytes(32).toString('base64url'),
  };
  const roots = [{ id: 'c'.repeat(24), name: 'project', root: dir }];
  const createCoordinator = () =>
    new WindowCoordinator(
      async () => true,
      () => {},
      pairing,
    );
  const handle = async () => undefined;
  let first = createCoordinator();
  let second: JoinedWindow | undefined;
  let restarted = createCoordinator();
  try {
    await first.start();
    await first.close();
    await restarted.start();
    second = await joinWindow(windowPairingCode(pairing), roots, handle, () => {});
    assert.ok(second.alive);
  } finally {
    second?.close();
    await first.close();
    await restarted.close();
    await rm(dir, { recursive: true, force: true });
  }
});
