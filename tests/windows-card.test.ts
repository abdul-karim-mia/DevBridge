import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cardAgentLabel,
  renderWindowsCard,
  prepareWindowsCard,
} from '../src/core/automation/windows-card';
import type { InstalledEngine } from '../src/core/automation/installer';

test('card display label is bounded and sanitized; unreviewed scripts cannot be patched', () => {
  assert.equal(cardAgentLabel(undefined), 'AI agent');
  assert.equal(cardAgentLabel(' \nChatGPT\u202e\0 '), 'ChatGPT');
  assert.equal(cardAgentLabel('x'.repeat(100)).length, 60);
  assert.equal(renderWindowsCard(Buffer.from('unknown upstream script')), undefined);
});
test('Windows overlay installer preserves unknown scripts, non-Windows engines and global packages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'devbridge-card-test-'));
  const directory = join(root, '@zavora-ai', 'computer-use-mcp');
  const file = join(directory, 'libexec', 'windows-status-card.ps1');
  await mkdir(join(directory, 'libexec'), { recursive: true });
  const original = Buffer.from('custom upstream script');
  await writeFile(file, original);
  const engine: InstalledEngine = {
    engine: 'computer',
    version: '7.8.0',
    directory,
    entry: join(directory, 'launch.js'),
    node: 'node',
    source: 'managed',
  };
  try {
    assert.equal(await prepareWindowsCard(engine, root, 'linux'), false);
    assert.equal(await prepareWindowsCard({ ...engine, source: 'global' }, root, 'win32'), false);
    assert.equal(await prepareWindowsCard({ ...engine, version: '8.0.0' }, root, 'win32'), false);
    assert.equal(await prepareWindowsCard(engine, root, 'win32'), false);
    assert.deepEqual(await readFile(file), original);
    await assert.rejects(readFile(file + '.devbridge-original'), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
