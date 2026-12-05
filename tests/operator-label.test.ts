import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardAgentLabel } from '../src/core/automation/operator-label';

test('native operator display label is bounded and sanitized', () => {
  assert.equal(cardAgentLabel(undefined), 'AI agent');
  assert.equal(cardAgentLabel(' \nChatGPT\u202e\0 '), 'ChatGPT');
  assert.equal(cardAgentLabel('x'.repeat(100)).length, 60);
});
