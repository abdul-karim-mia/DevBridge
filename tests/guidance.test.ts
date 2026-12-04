import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  guide,
  guideSchema,
  coreInstructions,
  Advisor,
  recovery,
  type Lookup,
} from '../src/core/guidance';
test('guide index and workflow steps filter absent and blocked capabilities; preserve Ask', () => {
  const lookup: Lookup = (id) =>
    id === 'file.read'
      ? { id, tool: 'read', permission: 'allow' }
      : id === 'file.replaceMany'
        ? { id, tool: 'edit', permission: 'ask' }
        : id === 'file.write'
          ? { id, tool: 'edit', permission: 'block' }
          : undefined;
  const index = guide(undefined, lookup, true);
  assert.ok(index.topics?.some((t) => t.topic === 'editing'));
  assert.ok(!index.topics?.some((t) => t.topic === 'browser'));
  const steps = guide('editing', lookup, true).steps!;
  assert.deepEqual(
    steps.map((x) => [x.id, x.permission]),
    [
      ['file.read', 'allow'],
      ['file.replaceMany', 'ask'],
    ],
  );
  assert.deepEqual(guide('browser', lookup, true).steps, []);
  assert.equal(guide('editing', lookup, true, 0, 1).nextOffset, 1);
  assert.equal(guide('editing', lookup, true, 1, 1).nextOffset, null);
  assert.throws(() => guideSchema.parse({ topic: 'unknown' }));
  assert.throws(() => guideSchema.parse({ limit: 100 }));
  const device = guide(
    'browser',
    (id) =>
      id === 'browser.list' ? { id: 'list', tool: 'browser', permission: 'ask' } : undefined,
    false,
  );
  assert.equal(device.steps?.[0].id, 'list');
  assert.ok(coreInstructions(true, true).length < 2500);
  assert.match(coreInstructions(true, true), /session.start/);
  assert.match(coreInstructions(true, true), /guide.get/);
  assert.doesNotMatch(coreInstructions(false, false), /session.start|guide.get|workspace.list/);
});
test('automatic hints are permission aware, throttled and isolated by grant', () => {
  let now = 1000;
  const advisor = new Advisor(() => now),
    one = {},
    two = {};
  const allow: Lookup = (id) => ({ id, tool: 'read', permission: 'allow' });
  const block: Lookup = (id) => ({ id, tool: 'read', permission: 'block' });
  assert.equal(advisor.observe(one, 'file.read', allow), undefined);
  assert.equal(advisor.observe(one, 'file.read', allow), undefined);
  assert.equal(advisor.observe(two, 'file.read', allow), undefined);
  assert.match(advisor.observe(one, 'file.read', allow) || '', /file.readMany/);
  assert.equal(advisor.observe(one, 'command.shell', allow), undefined);
  now += 60000;
  assert.match(advisor.observe(one, 'command.shell', allow) || '', /file.replaceMany/);
  now += 60000;
  assert.equal(advisor.observe(one, 'command.shell', allow), undefined);
  for (let i = 0; i < 5; i++) assert.equal(advisor.observe(two, 'file.read', block), undefined);
  assert.equal(recovery('stale-hash', block).suggestedOperation, undefined);
  assert.equal(recovery('stale-hash', allow).suggestedOperation, 'file.read');
  assert.match(recovery('blocked', allow).guidance || '', /denial/);
});
