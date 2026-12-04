import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProjectReminders } from '../src/core/project-reminders';
const access = { read: 'project.brief' as const, update: true, handoff: true, task: true };
test('reminders onboard once per grant, throttle and reset after idle', () => {
  let time = 0;
  const reminders = new ProjectReminders(() => time);
  const a = {},
    b = {};
  const run = (op: string, value: unknown = {}, grant = a) =>
    reminders.observe(grant, op, value, access);
  assert.match(run('file.read')!, /context\/project.brief/);
  for (let i = 0; i < 20; i++) assert.equal(run('file.read'), undefined);
  assert.match(run('file.read', {}, b)!, /context\/project.brief/);
  run('project.brief');
  run('file.write');
  time += 60001;
  assert.match(run('file.read')!, /edit\/project.memory.update/);
  for (let i = 0; i < 3; i++) assert.equal(run('file.read'), undefined);
  assert.equal(run('project.handoff'), undefined);
  time += 30 * 60_000;
  assert.match(run('file.read')!, /context\/project.brief/);
});
test('read-only and disallowed memory permissions never suggest writes', () => {
  let time = 0;
  const r = new ProjectReminders(() => time),
    a = {};
  assert.equal(r.observe(a, 'file.read', {}, {}), undefined);
  const readOnly = { read: 'project.memory' as const };
  assert.match(r.observe(a, 'file.read', {}, readOnly)!, /context\/project.memory/);
  r.observe(a, 'project.memory', {}, readOnly);
  time += 61000;
  for (let i = 0; i < 20; i++) assert.equal(r.observe(a, 'file.write', {}, readOnly), undefined);
});
test('known managed verification jobs only trigger milestone upon success', () => {
  let time = 0;
  const r = new ProjectReminders(() => time),
    a = {};
  const run = (op: string, v: unknown = {}) => r.observe(a, op, v, access);
  run('project.brief');
  for (let i = 0; i < 4; i++) run('file.read');
  assert.equal(run('project.test', { id: 'bad', state: 'running', exitCode: null }), undefined);
  assert.equal(run('job.output', { id: 'bad', state: 'failed', exitCode: 1 }), undefined);
  assert.equal(run('job.output', { id: 'unknown', state: 'done', exitCode: 0 }), undefined);
  assert.equal(run('project.build', { id: 'good', state: 'running', exitCode: null }), undefined);
  assert.match(
    run('job.output', { id: 'good', state: 'done', exitCode: 0 })!,
    /verification or commit succeeded/,
  );
  assert.equal(run('job.output', { id: 'good', state: 'done', exitCode: 0 }), undefined);
  time += 61000;
  for (let i = 0; i < 4; i++) run('file.read');
  assert.equal(run('project.handoff'), undefined);
  assert.equal(run('file.read'), undefined);
});
