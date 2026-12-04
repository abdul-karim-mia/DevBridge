import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProjectMemory, migrateProject, type ProjectState } from '../src/core/project-memory';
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

test('legacy notes migrate once and share revision protection with structured memory', async () => {
  let persisted: unknown;
  const store = new ProjectMemory(
    () => migrateProject(persisted, 'Old notes'),
    async (s) => {
      persisted = structuredClone(s);
    },
  );
  assert.equal(store.read().legacyNotes, 'Old notes');
  await store.update(0, 'A', { legacyNotes: '', summary: 'Current' }, () => true);
  assert.equal(store.read().legacyNotes, '');
  await assert.rejects(
    store.update(0, 'B', { legacyNotes: 'Stale' }, () => true),
    /revision/,
  );
  assert.equal(store.read().summary, 'Current');
});
test('decision editing, rollback, backup import and purge preserve revision and isolation', async () => {
  let persisted: ProjectState | undefined;
  let other: ProjectState | undefined;
  const store = new ProjectMemory(
    () => persisted,
    async (s) => {
      persisted = structuredClone(s);
    },
  );
  const independent = new ProjectMemory(
    () => other,
    async (s) => {
      other = structuredClone(s);
    },
  );
  const active = () => true;
  const initial = await store.decision(0, 'A', { title: 'Initial', reason: 'old' }, active);
  const id = initial.decisions[0].id;
  const updated = await store.decision(1, 'B', { id, title: 'Updated', reason: 'new' }, active);
  assert.equal(updated.decisions[0].id, id);
  assert.equal(updated.decisions[0].time, initial.decisions[0].time);
  assert.equal('snapshots' in updated, false);
  assert.equal('snapshots' in store.publicState(), false);
  assert.equal(independent.read().revision, 0);
  const backup = store.exportBackup();
  await assert.rejects(store.rollback(1, 'A', 1, active), /revision/);
  await store.rollback(2, 'A', 1, active);
  assert.equal(store.read().revision, 3);
  assert.equal(store.read().decisions[0].title, 'Initial');
  await store.importBackup(3, 'A', backup, active);
  assert.equal(store.read().decisions[0].title, 'Updated');
  await independent.importBackup(0, 'B', backup, active);
  assert.equal(independent.read().revision, 1);
  await store.archive(4, 'A', 'decision', id, false, active);
  await assert.rejects(
    store.purge(5, 'A', 'decision', id, () => false),
    /revoked/,
  );
  await store.purge(5, 'A', 'decision', id, active);
  assert.equal(store.read().archivedDecisions.length, 0);
  assert.equal(store.read().snapshots.length <= 5, true);
  assert.equal(
    store
      .read()
      .snapshots.some((s) =>
        [...s.content.decisions, ...s.content.archivedDecisions].some((d) => d.id === id),
      ),
    false,
  );
  await store.rollback(6, 'A', 5, active);
  assert.equal(store.read().archivedDecisions.length, 0);
  assert.equal(independent.read().decisions.length, 1);
  assert.throws(() => store.importBackup(7, 'A', { version: 2, content: {} }, active));
  assert.equal(store.read().revision, 7);
});
