import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, rm, copyFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn, ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import {
  NgrokLeases,
  windowsInspector,
  unixInspector,
  retryDomainConflict,
  findDomainProcesses,
  stopDomainProcess,
  recoverDomainConflict,
  type Lease,
  type Inventory,
  type ProcessInspector,
  type NgrokProcess,
} from '../src/core/tunnel-ownership';
import { Tunnel } from '../src/tunnel';
import { ProviderFailure } from '../src/provider-errors';
import { inbound } from '../src/ui/protocol';
const mark = 'devbridge-' + 'a'.repeat(32),
  other = 'devbridge-' + 'b'.repeat(32);
const owner = { pid: 123, birth: '12345' };
const recorded: Lease = { owner, marker: mark, created: Date.now() - 120000 };
async function fixture(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'devbridge-lease-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
// The Homebrew macOS Node executable uses an adjacent @rpath libnode.
// A relocated synthetic ngrok executable needs the same library; otherwise
// dyld aborts the unrelated fixture before the ownership test can run.
async function copyNodeFixture(exe: string) {
  await copyFile(process.execPath, exe);
  await chmod(exe, 0o700);
  if (process.platform !== 'darwin') return;
  const bin = dirname(process.execPath);
  for (const source of [bin, join(bin, '..', 'lib')]) {
    const files = await readdir(source).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const file of files) {
      if (/^libnode(?:\.\d+)*\.dylib$/.test(file))
        await copyFile(join(source, file), join(dirname(exe), file));
    }
  }
}
test('orphan cleanup is restricted to recorded marker and dead owner identity', async () =>
  fixture(async (dir) => {
    await writeFile(join(dir, mark + '.json'), JSON.stringify(recorded));
    let processes: NgrokProcess[] = [
        { pid: 321, birth: '222', marker: mark },
        { pid: 322, birth: '333', marker: other },
      ],
      killed: number[] = [];
    const inspector: ProcessInspector = {
      inventory: async () => ({ owner: { pid: 123, birth: '67890' }, processes }),
      terminate: async (target, previous, allow) => {
        assert.deepEqual(previous, owner);
        assert.equal(allow, false);
        killed.push(target.pid);
        processes = processes.filter((p) => p !== target);
      },
    };
    const leases = new NgrokLeases(dir, inspector);
    assert.equal(await leases.reclaim(), 1);
    assert.deepEqual(killed, [321]);
    assert.deepEqual(
      processes.map((p) => p.pid),
      [322],
    );
    assert.deepEqual(await readdir(dir), []);
  }));
test('live ownership, startup in progress and untracked processes are never preempted', async () =>
  fixture(async (dir) => {
    let inventory: Inventory = { owner, processes: [{ pid: 321, birth: '222', marker: mark }] };
    let kills = 0;
    const inspector: ProcessInspector = {
      inventory: async () => inventory,
      terminate: async () => {
        kills++;
      },
    };
    await writeFile(join(dir, mark + '.json'), JSON.stringify(recorded));
    const leases = new NgrokLeases(dir, inspector);
    await assert.rejects(leases.reclaim(), /running VS Code window/);
    assert.equal(kills, 0);
    inventory = { owner, processes: [] };
    await writeFile(
      join(dir, mark + '.json'),
      JSON.stringify({ ...recorded, created: Date.now() }),
    );
    await assert.rejects(leases.reclaim(), /running VS Code window/);
    assert.equal(kills, 0);
    inventory = { processes: [{ pid: 322, birth: '333', marker: other }] };
    await leases.reclaim();
    assert.equal(kills, 0);
  }));
test('owned launch records contain only process metadata and release after confirmation', async () =>
  fixture(async (dir) => {
    let inventory: Inventory = { owner, processes: [] };
    let killed = 0;
    const inspector: ProcessInspector = {
      inventory: async () => inventory,
      terminate: async (target, previous, allow) => {
        assert.equal(allow, true);
        assert.deepEqual(previous, owner);
        inventory.processes = inventory.processes.filter((p) => p !== target);
        killed++;
      },
    };
    const leases = new NgrokLeases(dir, inspector, owner.pid);
    const lease = await leases.create();
    const stored = JSON.parse(await readFile(join(dir, lease.marker + '.json'), 'utf8'));
    assert.deepEqual(stored, lease);
    assert.match(lease.marker, /^devbridge-[a-f0-9]{32}$/);
    inventory.processes = [{ pid: 456, birth: '999', marker: lease.marker }];
    await leases.release(lease);
    assert.equal(killed, 1);
    assert.deepEqual(await readdir(dir), []);
  }));
test('domain-conflict retries are capped, cancellable and do not retry other errors', async () => {
  let attempts = 0;
  const conflict = () => new ProviderFailure('configuration', 'busy', 'ERR_NGROK_334');
  assert.equal(
    await retryDomainConflict(
      async () => {
        if (++attempts < 3) throw conflict();
        return 'ready';
      },
      undefined,
      undefined,
      [1, 1],
    ),
    'ready',
  );
  assert.equal(attempts, 3);
  attempts = 0;
  await assert.rejects(
    retryDomainConflict(
      async () => {
        attempts++;
        throw conflict();
      },
      undefined,
      undefined,
      [1, 1],
    ),
    /busy/,
  );
  assert.equal(attempts, 3);
  attempts = 0;
  await assert.rejects(
    retryDomainConflict(
      async () => {
        attempts++;
        throw Error('different');
      },
      undefined,
      undefined,
      [1, 1],
    ),
    /different/,
  );
  assert.equal(attempts, 1);
  const controller = new AbortController();
  attempts = 0;
  await assert.rejects(
    retryDomainConflict(
      async () => {
        attempts++;
        controller.abort();
        throw conflict();
      },
      controller.signal,
      undefined,
      [10, 10],
    ),
  );
  assert.equal(attempts, 1);
});
test('restart waits for tracked child exit and suppresses intentional exit recovery', async () => {
  let child: ChildProcess | undefined,
    launches = 0,
    unexpected = 0;
  const factory = ((..._args: unknown[]) => {
    if (child) assert.ok(child.exitCode !== null || child.signalCode !== null);
    launches++;
    child = spawn(
      process.execPath,
      [
        '-e',
        "console.log(JSON.stringify({msg:'started tunnel',url:'https://synthetic.example'}));setInterval(()=>{},1000)",
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    return child;
  }) as typeof spawn;
  const tunnel = new Tunnel(factory),
    options = { ngrok: 'synthetic', cloudflared: 'synthetic' };
  try {
    assert.equal(
      await tunnel.start('ngrok', 12345, options, () => unexpected++),
      'https://synthetic.example/mcp',
    );
    const previous = child!;
    assert.equal(
      await tunnel.start('ngrok', 12345, options, () => unexpected++),
      'https://synthetic.example/mcp',
    );
    assert.ok(previous.exitCode !== null || previous.signalCode !== null);
    assert.equal(launches, 2);
    await Promise.all([tunnel.stop(), tunnel.stop()]);
    assert.equal(unexpected, 0);
  } finally {
    await tunnel.stop();
  }
});
test(
  'Windows real process ownership: release only the synthetic marked ngrok process',
  { skip: process.platform !== 'win32', timeout: 60000 },
  async () =>
    fixture(async (dir) => {
      const exe = join(dir, 'ngrok.exe');
      await copyFile(process.execPath, exe);
      const leases = new NgrokLeases(join(dir, 'leases'));
      const lease = await leases.create();
      const marked = spawn(
        exe,
        ['-e', 'setInterval(()=>{},1000)', '--', '--metadata', lease.marker],
        { stdio: 'ignore', windowsHide: true },
      );
      const unrelated = spawn(exe, ['-e', 'setInterval(()=>{},1000)'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      const markedExit = once(marked, 'exit'),
        unrelatedExit = once(unrelated, 'exit');
      try {
        let match: NgrokProcess | undefined;
        for (let i = 0; i < 5 && !match; i++) {
          const inventory = await windowsInspector.inventory(process.pid);
          match = inventory.processes.find(
            (p) => p.pid === marked.pid && p.marker === lease.marker,
          );
          if (!match) await delay(100);
        }
        assert.ok(match, 'Synthetic process marker is visible');
        await leases.release(lease);
        await markedExit;
        assert.equal(unrelated.exitCode, null);
        assert.equal(unrelated.signalCode, null);
      } finally {
        if (marked.exitCode === null && marked.signalCode === null) marked.kill();
        if (unrelated.exitCode === null && unrelated.signalCode === null) unrelated.kill();
        await Promise.allSettled([markedExit, unrelatedExit]);
      }
    }),
);
test('restart and dashboard are allowlisted UI actions', () => {
  assert.ok(inbound.safeParse({ type: 'action', action: 'restart' }).success);
  assert.ok(inbound.safeParse({ type: 'action', action: 'ngrokDashboard' }).success);
  assert.equal(inbound.safeParse({ type: 'action', action: 'killAllNgrok' }).success, false);
});

test('explicit same-workspace takeover replaces a live previous lease, recovery cannot', async () =>
  fixture(async (dir) => {
    await writeFile(join(dir, mark + '.json'), JSON.stringify(recorded));
    let processes: NgrokProcess[] = [
      { pid: 321, birth: '222', marker: mark },
      { pid: 322, birth: '333', marker: other },
    ];
    const leases: NgrokLeases = new NgrokLeases(dir, {
      inventory: async () => ({ owner, processes }),
      terminate: async (target, previous, allow): Promise<void> => {
        assert.equal(allow, true);
        assert.deepEqual(previous, owner);
        assert.equal(await leases.owns(recorded), false);
        processes = processes.filter((p) => p !== target);
      },
    });
    await assert.rejects(leases.reclaim(), /running VS Code window/);
    assert.equal(await leases.reclaim(undefined, true), 1);
    assert.deepEqual(
      processes.map((p) => p.pid),
      [322],
    );
    assert.equal(await leases.owns(recorded), false);
  }));
test('domain takeover requires consent, verifies exit and only runs after a conflict', async () => {
  const target = {
    pid: 123,
    birth: '12345',
    domain: 'synthetic.example',
    port: 54321,
    marked: false,
  };
  let candidates = [target],
    stops = 0;
  const inspect = async () => candidates;
  const terminate = async () => {
    stops++;
    candidates = [];
  };
  await assert.rejects(
    recoverDomainConflict('synthetic.example', async () => false, undefined, inspect, terminate),
    /cancelled/,
  );
  assert.equal(stops, 0);
  let attempts = 0,
    recoveries = 0;
  assert.equal(
    await retryDomainConflict(
      async () => {
        if (++attempts === 1) throw new ProviderFailure('configuration', 'busy', 'ERR_NGROK_334');
        return 'ready';
      },
      undefined,
      undefined,
      [1],
      async () => {
        recoveries++;
        assert.equal(
          await recoverDomainConflict(
            'synthetic.example',
            async () => true,
            undefined,
            inspect,
            terminate,
          ),
          1,
        );
      },
    ),
    'ready',
  );
  assert.equal(stops, 1);
  assert.equal(recoveries, 1);
  assert.equal(
    await recoverDomainConflict(
      'synthetic.example',
      async () => {
        throw Error('should not prompt');
      },
      undefined,
      inspect,
      terminate,
    ),
    0,
  );
});
test(
  'Exact-domain takeover leaves a different local endpoint untouched',
  { timeout: 60000 },
  async () =>
    fixture(async (dir) => {
      const exe = join(dir, process.platform === 'win32' ? 'ngrok.exe' : 'ngrok');
      await copyNodeFixture(exe);
      await writeFile(join(dir, 'http'), 'setInterval(()=>{},1000);');
      const domain = 'db-fixture-' + Date.now() + '.example.test';
      const old = spawn(exe, ['http', 'http://127.0.0.1:54321', '--url', 'https://' + domain], {
        cwd: dir,
        stdio: 'ignore',
        windowsHide: true,
      });
      const other = spawn(
        exe,
        ['http', 'http://127.0.0.1:54322', '--url', 'https://other-' + domain],
        { cwd: dir, stdio: 'ignore', windowsHide: true },
      );
      const oldExit = once(old, 'exit'),
        otherExit = once(other, 'exit');
      try {
        let matches = await findDomainProcesses(domain);
        for (let i = 0; i < 10 && !matches.length; i++) {
          await delay(100);
          matches = await findDomainProcesses(domain);
        }
        assert.deepEqual(
          matches.map((p) => p.pid),
          [old.pid],
        );
        await stopDomainProcess(matches[0]);
        await oldExit;
        assert.equal(other.exitCode, null);
        assert.equal(other.signalCode, null);
        assert.deepEqual(await findDomainProcesses(domain), []);
      } finally {
        if (old.exitCode === null && old.signalCode === null) old.kill();
        if (other.exitCode === null && other.signalCode === null) other.kill();
        await Promise.allSettled([oldExit, otherExit]);
      }
    }),
);

test(
  'Unix owned process recovery stops only the recorded marker',
  {
    skip: process.platform === 'win32',
    timeout: 60000,
  },
  async () =>
    fixture(async (dir) => {
      const exe = join(dir, 'ngrok');
      await copyNodeFixture(exe);
      await writeFile(join(dir, 'http'), 'setInterval(()=>{},1000);');
      const leases = new NgrokLeases(join(dir, 'leases'));
      const lease = await leases.create();
      const marked = spawn(exe, ['http', 'http://127.0.0.1:54321', '--metadata', lease.marker], {
        cwd: dir,
        stdio: 'ignore',
      });
      const unrelated = spawn(exe, ['http', 'http://127.0.0.1:54322'], {
        cwd: dir,
        stdio: 'ignore',
      });
      const markedExit = once(marked, 'exit'),
        unrelatedExit = once(unrelated, 'exit');
      try {
        let match = false;
        for (let i = 0; i < 10 && !match; i++) {
          const snapshot = await unixInspector.inventory(process.pid);
          match = snapshot.processes.some((p) => p.pid === marked.pid && p.marker === lease.marker);
          if (!match) await delay(100);
        }
        assert.ok(match);
        await leases.release(lease);
        await markedExit;
        assert.equal(unrelated.exitCode, null);
        assert.equal(unrelated.signalCode, null);
      } finally {
        if (marked.exitCode === null && marked.signalCode === null) marked.kill();
        if (unrelated.exitCode === null && unrelated.signalCode === null) unrelated.kill();
        await Promise.allSettled([markedExit, unrelatedExit]);
      }
    }),
);
