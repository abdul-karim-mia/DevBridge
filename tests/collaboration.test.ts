import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Collaboration, type Resource } from '../src/core/collaboration';
const file = (key: string): Resource => ({ kind: 'path', key, label: key || 'Entire workspace' });
const task = (key: string): Resource => ({ kind: 'task', key, label: key });
test('work sessions are scoped, independently identifiable, bounded and expire safely', () => {
  let now = 1,
    job = false,
    valid = true;
  const c = new Collaboration(
    () => job,
    () => now,
    15000,
    5000,
  );
  const a = { owner: 'a:root', root: 'root', name: 'A', valid: () => valid },
    b = { owner: 'b:root', root: 'root', name: 'B', valid: () => true },
    other = { owner: 'c:other', root: 'other', name: 'C', valid: () => true };
  try {
    assert.throws(() => c.get(a), /Work session required/);
    const s = c.start(a, 'Backend'),
      t = c.start(b, 'Frontend'),
      u = c.start(other, 'Separate');
    assert.equal(c.start(a, 'Backend retry').id, s.id);
    assert.equal(c.view(t).collaborators.length, 1);
    assert.equal(c.view(u).collaborators.length, 0);
    assert.throws(() => c.get(b, s.id), /Work session required/);
    const s2 = c.start(a, 'Independent', true);
    assert.throws(() => c.get(a), /Multiple work sessions/);
    assert.equal(c.get(a, s2.id), s2);
    c.claim(s, [file('src/core'), task('task1')]);
    assert.throws(
      () => c.claim(t, [file('free'), file('src/core/auth.ts')]),
      /Collaboration conflict/,
    );
    assert.equal(t.claims.size, 0);
    assert.throws(() => c.claim(s2, [task('task1')]), /Collaboration conflict/);
    c.claim(u, [file('src/core/auth.ts')]);
    const m = c.send(s, t.id, 'Review backend interface');
    assert.match(c.notice(t) || '', /pending message/);
    assert.equal(c.inbox(t).messages[0].id, m.id);
    assert.equal(c.inbox(t, [m.id]).messages.length, 0);
    assert.throws(() => c.send(s, u.id, 'Not shared'), /Recipient unavailable/);
    const leave = c.enter(s),
      done = c.acquire(s, [file('')]);
    now += 20000;
    c.sweep();
    assert.throws(() => c.end(s), /active operations/);
    job = true;
    done(false, true);
    leave();
    assert.equal(c.status('a'), 'Working');
    const fresh = c.start(b, 'Resume');
    assert.throws(() => c.claim(fresh, [file('other.ts')]), /Collaboration conflict/);
    valid = false;
    c.sweep();
    assert.throws(() => c.get(a, s.id), /revoked|unavailable/);
    assert.throws(() => c.claim(fresh, [file('other.ts')]), /Collaboration conflict/);
    job = false;
    c.sweep();
    c.claim(fresh, [file('other.ts')]);
    assert.equal(c.end(fresh).ended, true);
    assert.throws(() => c.get(b), /Work session required/);
  } finally {
    c.close();
  }
});
test('failed transient guards release, explicit ownership survives successful writes, and inbox backpressure never traps session ending', () => {
  const c = new Collaboration(() => false);
  const a = { owner: 'a:x', root: 'x', name: 'A', valid: () => true },
    b = { owner: 'b:x', root: 'x', name: 'B', valid: () => true };
  try {
    const s = c.start(a, 'One'),
      t = c.start(b, 'Two');
    const release = c.acquire(s, [file('a.ts')]);
    assert.throws(() => c.claim(t, [file('a.ts')]), /conflict/);
    release(false);
    c.claim(t, [file('a.ts')]);
    c.release(t, [file('a.ts')]);
    c.acquire(s, [file('a.ts')])(true);
    assert.throws(() => c.claim(t, [file('a.ts')]), /conflict/);
    for (let i = 0; i < 32; i++) c.send(s, t.id, 'Message ' + i);
    assert.throws(() => c.send(s, t.id, 'Overflow'), /inbox full/);
    assert.equal(c.end(s, 'Finished').handoffNotDelivered, true);
    c.claim(t, [file('a.ts')]);
  } finally {
    c.close();
  }
});

test('event-driven wait filters sender, delivers queued or new messages, and preserves explicit acknowledgement', async () => {
  const c = new Collaboration(() => false);
  const scope = (name: string) => ({ owner: name + ':r', root: 'r', name, valid: () => true });
  try {
    const a = c.start(scope('A'), 'A'),
      b = c.start(scope('B'), 'B'),
      d = c.start(scope('D'), 'D');
    const old = c.send(d, a.id, 'Other sender');
    const wait = c.wait(a, { from: b.id, ack: [], timeoutMs: 1000 });
    assert.throws(() => c.wait(a, { ack: [], timeoutMs: 100 }), /already active/);
    c.send(d, a.id, 'Not the requested sender');
    const reply = c.send(b, a.id, 'Reply');
    const result = await wait;
    assert.equal(result.timedOut, false);
    assert.deepEqual(
      result.messages.map((m) => m.id),
      [reply.id],
    );
    assert.equal(result.pendingMessages, 3);
    assert.equal(
      (await c.wait(a, { from: b.id, ack: [], timeoutMs: 100 })).messages[0].id,
      reply.id,
    );
    const timeout = await c.wait(a, { from: b.id, ack: [reply.id], timeoutMs: 100 });
    assert.equal(timeout.timedOut, true);
    assert.equal(timeout.pendingMessages, 2);
    assert.equal(c.inbox(a).messages[0].id, old.id);
  } finally {
    c.close();
  }
});
test('wait cancels on request abort, session end, invalidation and gateway close; permits subsequent waits', async () => {
  const c = new Collaboration(() => false);
  const scope = { owner: 'A:r', root: 'r', name: 'A', valid: () => true };
  try {
    const a = c.start(scope, 'A');
    const controller = new AbortController();
    const cancelled = assert.rejects(
      c.wait(a, { ack: [], timeoutMs: 1000 }, controller.signal),
      /cancelled/,
    );
    controller.abort();
    await cancelled;
    const ended = assert.rejects(c.wait(a, { ack: [], timeoutMs: 1000 }), /cancelled/);
    c.end(a);
    await ended;
    const b = c.start(scope, 'B');
    const revoked = assert.rejects(c.wait(b, { ack: [], timeoutMs: 1000 }), /cancelled/);
    c.invalidate(scope.owner);
    await revoked;
    const d = c.start(scope, 'D');
    const stopped = assert.rejects(c.wait(d, { ack: [], timeoutMs: 1000 }), /cancelled/);
    c.close();
    await stopped;
  } finally {
    c.close();
  }
});
test('waits are capped per credential even across different workspace roots', async () => {
  const c = new Collaboration(() => false);
  const scope = (root: string) => ({ owner: 'A:' + root, root, name: 'A', valid: () => true });
  try {
    const a = c.start(scope('a'), 'A'),
      b = c.start(scope('b'), 'B'),
      d = c.start(scope('d'), 'D');
    const controller = new AbortController();
    const wa = assert.rejects(
      c.wait(a, { ack: [], timeoutMs: 1000 }, controller.signal),
      /cancelled/,
    );
    const wb = assert.rejects(
      c.wait(b, { ack: [], timeoutMs: 1000 }, controller.signal),
      /cancelled/,
    );
    assert.throws(() => c.wait(d, { ack: [], timeoutMs: 100 }), /capacity/);
    controller.abort();
    await Promise.all([wa, wb]);
    assert.equal((await c.wait(d, { ack: [], timeoutMs: 100 })).timedOut, true);
  } finally {
    c.close();
  }
});
