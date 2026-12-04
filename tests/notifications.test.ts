import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNotice, visibleNotice, remainingTime } from '../src/core/notifications';
test('notification lifetimes are stable and dismissal only hides the matching notice', () => {
  const first = createNotice('success', 'Copied', undefined, 6500, 1000);
  const second = createNotice('success', 'Copied', undefined, 6500, 1000);
  assert.notEqual(first.id, second.id);
  assert.equal(visibleNotice(first, undefined, 7499), true);
  assert.equal(visibleNotice(first, undefined, 7500), false);
  assert.equal(visibleNotice(first, first.id, 1000), false);
  assert.equal(visibleNotice(second, first.id, 1000), true);
  const warning = createNotice('warning', 'Action required', 'Review');
  assert.equal(visibleNotice(warning, undefined, Number.MAX_SAFE_INTEGER), true);
  assert.equal(remainingTime(61001, 0), '1:02');
  assert.equal(remainingTime(1, 2), '0:00');
});
