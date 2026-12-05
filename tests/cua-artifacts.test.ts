import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cuaArtifactFor, cuaVersion, type CuaArtifact } from '../src/core/automation/cua-artifacts';
import {
  selectCuaProvider,
  verifiedCuaDirectory,
  verifyCuaArchive,
} from '../src/core/automation/cua-provider';

test('all six platform targets resolve exact pinned artifacts without enabling unguarded engines', async () => {
  const ids = new Set<string>();
  for (const platform of ['win32', 'linux', 'darwin'] as const) {
    for (const arch of ['x64', 'arm64'] as const) {
      const a = cuaArtifactFor(platform, arch);
      assert.ok(a);
      ids.add(a.id);
      assert.ok(a.archive.includes(cuaVersion));
      assert.match(a.sha256, /^[a-f0-9]{64}$/);
      assert.ok(a.size > 0 && a.size < 50_000_000);
      assert.equal(a.entry, platform === 'win32' ? 'cua-driver.exe' : 'cua-driver');
      assert.ok(Object.hasOwn(a.files, a.entry));
      for (const [path, digest] of Object.entries(a.files)) {
        assert.ok(!path.startsWith('/') && !path.split('/').includes('..'));
        assert.match(digest, /^[a-f0-9]{64}$/);
      }
      assert.equal(selectCuaProvider(true, platform, arch), platform === 'win32' && arch === 'x64');
      await assert.rejects(verifyCuaArchive(Buffer.from('tampered'), a), /checksum/);
    }
  }
  assert.equal(ids.size, 5);
  assert.equal(cuaArtifactFor('darwin', 'x64'), cuaArtifactFor('darwin', 'arm64'));
  assert.equal(cuaArtifactFor('freebsd', 'x64'), undefined);
  assert.equal(cuaArtifactFor('linux', 'ia32'), undefined);
});

test('Cua recursive verifier rejects extra files and directories, missing files, mutation, links and unsafe executable modes', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cua-artifact-')));
  const bin = join(root, 'bin');
  const sub = join(bin, 'helper', 'nested');
  const entry = join(bin, 'driver');
  const asset = join(sub, 'asset');
  const digest = (s: string) => createHash('sha256').update(s).digest('hex');
  const a: CuaArtifact = {
    id: 'fixture',
    archive: 'fixture',
    size: 7,
    sha256: digest('fixture'),
    entry: 'driver',
    files: { driver: digest('binary'), 'helper/nested/asset': digest('asset') },
  };
  try {
    await mkdir(sub, { recursive: true });
    await writeFile(entry, 'binary', { mode: 0o700 });
    await writeFile(asset, 'asset', { mode: 0o600 });
    assert.equal(await verifiedCuaDirectory(bin, a), true);
    await verifyCuaArchive(Buffer.from('fixture'), a);
    await writeFile(join(bin, 'extra'), 'unexpected');
    assert.equal(await verifiedCuaDirectory(bin, a), false);
    await rm(join(bin, 'extra'));
    await mkdir(join(bin, 'extra-dir'));
    assert.equal(await verifiedCuaDirectory(bin, a), false);
    await rm(join(bin, 'extra-dir'), { recursive: true });
    await writeFile(asset, 'altered');
    assert.equal(await verifiedCuaDirectory(bin, a), false);
    await rm(asset);
    assert.equal(await verifiedCuaDirectory(bin, a), false);
    const outside = join(root, 'outside');
    await writeFile(outside, 'asset', { mode: 0o600 });
    await link(outside, asset);
    assert.equal(await verifiedCuaDirectory(bin, a), false);
    await rm(asset);
    // Windows may require Developer Mode for file symlinks; directory junctions
    // test the same no-link rule without requiring that OS privilege.
    if (process.platform === 'win32') {
      await rm(sub, { recursive: true });
      const otherDir = join(root, 'other-dir');
      await mkdir(otherDir);
      await writeFile(join(otherDir, 'asset'), 'asset');
      await symlink(otherDir, sub, 'junction');
      assert.equal(await verifiedCuaDirectory(bin, a), false);
      await rm(sub, { recursive: true });
      await mkdir(sub);
    } else {
      await symlink(outside, asset);
      assert.equal(await verifiedCuaDirectory(bin, a), false);
      await rm(asset);
    }
    await writeFile(asset, 'asset', { mode: 0o600 });
    if (process.platform !== 'win32') {
      await chmod(entry, 0o600);
      assert.equal(await verifiedCuaDirectory(bin, a), false);
      await chmod(entry, 0o722);
      assert.equal(await verifiedCuaDirectory(bin, a), false);
      await chmod(entry, 0o700);
    }
    assert.equal(await verifiedCuaDirectory(bin, a), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
