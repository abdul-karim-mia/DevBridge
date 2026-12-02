import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProjectMemory, type ProjectState } from '../src/core/project-memory';
test('memory persists, serializes conflicting agent revisions, and validates tasks and decisions', async () => {
  let persisted: ProjectState | undefined;
  const store = new ProjectMemory(
    () => persisted,
    async (state) => {
      persisted = structuredClone(state);
    },
  );
  const writes = await Promise.allSettled([
    store.update(0, 'A', { summary: 'project', architecture: 'modules' }, () => true),
    store.update(0, 'B', { summary: 'stale' }, () => true),
  ]);
  assert.equal(writes[0].status, 'fulfilled');
  assert.equal(writes[1].status, 'rejected');
  const task = await store.task(
    1,
    'B',
    { title: 'Build', status: 'pending', details: '' },
    () => true,
  );
  assert.equal(task.tasks.length, 1);
  await store.task(2, 'A', { ...task.tasks[0], status: 'done' }, () => true);
  await store.decision(3, 'A', { title: 'Use MCP', reason: 'Keep tools compact' }, () => true);
  await store.update(4, 'B', { handoff: 'Continue tests' }, () => true);
  await assert.rejects(
    store.update(5, 'A', { summary: 'revoked' }, () => false),
    /revoked/,
  );
  const reopened = new ProjectMemory(
    () => persisted,
    async () => {},
  );
  assert.equal(reopened.read().revision, 5);
  assert.equal(reopened.read().tasks[0].status, 'done');
  assert.equal(reopened.read().decisions[0].title, 'Use MCP');
  assert.equal(reopened.read().history.length, 5);
  assert.equal(reopened.read().handoff, 'Continue tests');
});
