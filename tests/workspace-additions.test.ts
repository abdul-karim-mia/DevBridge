import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldDisconnectWhenNoWorkspaces,
  WorkspaceAdditions,
} from '../src/core/workspace-additions';

test('gateway stays alive while a replacement workspace awaits consent', () => {
  assert.equal(shouldDisconnectWhenNoWorkspaces(0, 1), false);
  assert.equal(shouldDisconnectWhenNoWorkspaces(1, 0), false);
  assert.equal(shouldDisconnectWhenNoWorkspaces(0, 0), true);
});

test('rapid additions accumulate without reviving removed folders or accepting stale consent', () => {
  const queue = new WorkspaceAdditions<string>((folder) => folder);
  queue.change(['a'], []);
  const first = queue.snapshot();
  queue.change(['b', 'b'], []);
  assert.equal(queue.current(first.revision), false);
  queue.finish(first.revision);
  assert.deepEqual(queue.snapshot().folders, ['a', 'b']);
  const second = queue.snapshot();
  queue.change([], ['a']);
  assert.equal(queue.current(second.revision), false);
  queue.change(['a'], []);
  assert.equal(queue.current(first.revision), false);
  const latest = queue.snapshot();
  assert.deepEqual(latest.folders, ['b', 'a']);
  queue.finish(latest.revision);
  assert.deepEqual(queue.snapshot().folders, []);
});

test('consent is serialized, failures do not poison the queue, and revocation does not wait', async () => {
  const queue = new WorkspaceAdditions<string>((folder) => folder);
  queue.change(['a'], []);
  const first = queue.snapshot();
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const order: string[] = [];
  const a = queue.enqueue(async () => {
    order.push('first');
    await blocked;
    assert.equal(queue.current(first.revision), false);
    throw Error('cancelled');
  });
  const rejected = assert.rejects(a, /cancelled/);
  const b = queue.enqueue(async () => {
    order.push('second');
    assert.deepEqual(queue.snapshot().folders, ['b']);
  });
  await Promise.resolve();
  assert.deepEqual(order, ['first']);
  queue.change(['b'], ['a']);
  assert.equal(queue.current(first.revision), false);
  release();
  await rejected;
  await b;
  assert.deepEqual(order, ['first', 'second']);
  const final = queue.snapshot();
  queue.clear();
  assert.equal(queue.current(final.revision), false);
  assert.deepEqual(queue.snapshot().folders, []);
});
