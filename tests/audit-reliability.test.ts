import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RetentionBudget } from '../src/core/retention';
import { Results } from '../src/results';
import { Checkpoints } from '../src/core/checkpoints';
import { ProjectMemory, blankProject } from '../src/core/project-memory';
import { Jobs } from '../src/jobs';
import { tmpdir } from 'node:os';
test('shared budget evicts across roots and releases on clear', () => {
  const budget = new RetentionBudget(4000),
    a = new Results(budget),
    b = new Results(budget),
    cp = new Checkpoints(budget);
  const first = JSON.parse(a.format('a', 'read', { text: 'x'.repeat(1200) }, 400));
  assert.ok(budget.bytes > 0);
  b.format('b', 'read', { text: 'y'.repeat(1200) }, 400);
  assert.throws(() => a.page('a', first.resultId, 0, 400), /unavailable/);
  cp.add('c', [{ path: 'a.txt', before: 'z'.repeat(1000), beforeHash: 'a', afterHash: 'b' }]);
  assert.ok(budget.bytes <= 4000);
  b.clear();
  cp.clear();
  assert.equal(budget.bytes, 0);
});
test('old project records migrate and archive/restore without losing IDs or revisions', async () => {
  const old = blankProject();
  let state: unknown = Object.fromEntries(
    Object.entries(old).filter(([k]) => !k.startsWith('archived')),
  );
  const memory = new ProjectMemory(
    () => state,
    async (s) => {
      state = s;
    },
  );
  const created = await memory.task(
    0,
    'fixture',
    { title: 'test', status: 'done', details: 'x' },
    () => true,
  );
  const id = created.tasks[0].id;
  const archived = await memory.archive(1, 'fixture', 'task', id, false, () => true);
  assert.equal(archived.tasks.length, 0);
  assert.equal(archived.archivedTasks[0].id, id);
  await assert.rejects(
    memory.archive(1, 'fixture', 'task', id, true, () => true),
    /revision/,
  );
  const restored = await memory.archive(2, 'fixture', 'task', id, true, () => true);
  assert.equal(restored.tasks[0].id, id);
  assert.equal(restored.archivedTasks.length, 0);
});
test('managed jobs keep independent stdout and stderr offsets', async () => {
  const jobs = new Jobs();
  try {
    const job = jobs.start(
      'a',
      process.execPath,
      ['-e', "process.stdout.write('stdout-only');process.stderr.write('stderr-only')"],
      tmpdir(),
      10000,
    );
    await jobs.wait('a', job.id, 10000);
    assert.equal(jobs.output('a', job.id, 0, 'stdout').output, 'stdout-only');
    assert.equal(jobs.output('a', job.id, 0, 'stderr').output, 'stderr-only');
    assert.match(jobs.output('a', job.id).output, /stdout-only/);
    assert.throws(() => jobs.output('b', job.id, 0, 'stderr'), /Unknown job/);
  } finally {
    await jobs.stopAll();
  }
});

test('bounded execution cancels a running child and limits output', async () => {
  const jobs = new Jobs();
  const opts = { cwd: tmpdir(), timeout: 10000, maxBuffer: 1024 };
  const controller = new AbortController();
  const running = jobs.execute(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
    ...opts,
    signal: controller.signal,
  });
  const timer = setTimeout(() => controller.abort(), 100);
  try {
    await assert.rejects(running, /cancelled/);
  } finally {
    clearTimeout(timer);
  }
  await assert.rejects(
    jobs.execute(process.execPath, ['-e', "process.stdout.write('x'.repeat(5000))"], opts),
    /exceeds limit/,
  );
  const result = await jobs.execute(
    process.execPath,
    ['-e', "process.stdout.write('a');process.stderr.write('b')"],
    opts,
  );
  assert.deepEqual(result, { stdout: 'a', stderr: 'b' });
});
test('job output buffers account against RetentionBudget and preserve dropped offsets on eviction', async () => {
  const jobs = new Jobs();
  try {
    const job = jobs.start(
      'a',
      process.execPath,
      ['-e', "process.stdout.write('x'.repeat(2000));process.stderr.write('y'.repeat(1000))"],
      tmpdir(),
      10000,
    );
    await jobs.wait('a', job.id, 10000);
    assert.equal(jobs.retention.bytes, 12000);
    const release = jobs.retention.reserve(jobs.retention.limit - 100, () => {});
    try {
      assert.equal(jobs.retention.bytes, jobs.retention.limit - 100);
      const combined = jobs.output('a', job.id);
      assert.equal(combined.output, '');
      assert.equal(combined.dropped, 3000);
      const stdout = jobs.output('a', job.id, 0, 'stdout');
      assert.equal(stdout.output, '');
      assert.equal(stdout.dropped, 2000);
    } finally {
      release();
    }
    assert.equal(jobs.retention.bytes, 0);
    const second = jobs.start(
      'a',
      process.execPath,
      ['-e', "process.stdout.write('hello')"],
      tmpdir(),
      10000,
    );
    await jobs.wait('a', second.id, 10000);
    assert.ok(jobs.retention.bytes > 0);
    await jobs.stopOwner('a');
    assert.equal(jobs.retention.bytes, 0);
  } finally {
    await jobs.stopAll();
  }
});
