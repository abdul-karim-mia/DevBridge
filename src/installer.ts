import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const repository = 'https://api.github.com/repos/cloudflare/cloudflared/releases/latest';
const downloadRoot = 'https://github.com/cloudflare/cloudflared/releases/download/';
const maximum = 100_000_000;
export function assetName(platform = process.platform, architecture = process.arch) {
  const arch = architecture === 'x64' ? 'amd64' : architecture === 'arm64' ? 'arm64' : undefined;
  if (!arch || !['win32', 'linux', 'darwin'].includes(platform))
    throw Error('Install cloudflared manually on this platform');
  return (
    'cloudflared-' +
    (platform === 'win32' ? 'windows' : platform) +
    '-' +
    arch +
    (platform === 'win32' ? '.exe' : platform === 'darwin' ? '.tgz' : '')
  );
}
export function managedPath(directory: string) {
  return path.join(directory, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
}
export async function executableAvailable(executable: string) {
  try {
    await exec(executable, ['--version'], { timeout: 5000, windowsHide: true, maxBuffer: 20000 });
    return true;
  } catch {
    return false;
  }
}
/** Validate provider download asset and checksum metadata before use. */
export function verifiedAsset(assets: unknown, name: string) {
  if (!Array.isArray(assets)) throw Error('Invalid release metadata');
  const a = assets.find((a) => a && a.name === name);
  if (
    !a ||
    typeof a.browser_download_url !== 'string' ||
    !a.browser_download_url.startsWith(downloadRoot) ||
    !a.browser_download_url.endsWith('/' + name) ||
    !Number.isInteger(a.size) ||
    a.size <= 0 ||
    a.size > maximum ||
    typeof a.digest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/i.test(a.digest)
  )
    throw Error('Official release asset or SHA-256 digest unavailable');
  return {
    url: a.browser_download_url as string,
    size: a.size as number,
    digest: (a.digest as string).slice(7).toLowerCase(),
  };
}
export function selectCloudflaredAsset(
  assets: unknown,
  platform = process.platform,
  architecture = process.arch,
) {
  let name = assetName(platform, architecture);
  // Windows 11 ARM64 supports x64 emulation. Never fall back when a native
  // asset is present but its integrity metadata is invalid.
  if (
    platform === 'win32' &&
    architecture === 'arm64' &&
    Array.isArray(assets) &&
    !assets.some((a) => a?.name === name)
  )
    name = assetName('win32', 'x64');
  return { name, ...verifiedAsset(assets, name) };
}
async function writeAll(file: fs.FileHandle, chunk: Uint8Array) {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await file.write(chunk, offset, chunk.byteLength - offset);
    if (bytesWritten <= 0) throw Error('Short write while saving download');
    offset += bytesWritten;
  }
}
/** Install the supported Cloudflare binary through the managed path. */
export async function installCloudflared(directory: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(120000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const metadata = await fetch(repository, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'DevBridge' },
    signal: combined,
  });
  if (!metadata.ok) throw Error('GitHub release lookup failed: ' + metadata.status);
  const asset = selectCloudflaredAsset((await metadata.json()).assets);
  const { name } = asset;
  const response = await fetch(asset.url, { signal: combined });
  if (!response.ok || !response.body || new URL(response.url).protocol !== 'https:')
    throw Error('Official binary download failed');
  const destination = managedPath(directory);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = await fs.mkdtemp(path.join(directory, 'download-'));
  try {
    const archive = path.join(temp, name);
    const file = await fs.open(archive, 'wx', 0o700);
    let bytes = 0;
    const sha = createHash('sha256');
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        bytes += chunk.byteLength;
        if (bytes > asset.size) throw Error('Unexpected download size');
        sha.update(chunk);
        await writeAll(file, chunk);
      }
    } finally {
      await file.close();
    }
    if (bytes !== asset.size || sha.digest('hex') !== asset.digest)
      throw Error('Official release checksum mismatch');
    let executable = archive;
    if (process.platform === 'darwin') {
      const extracted = await exec('tar', ['-xOf', archive, 'cloudflared'], {
        encoding: 'buffer',
        maxBuffer: maximum,
        timeout: 30000,
      });
      executable = path.join(temp, 'cloudflared');
      await fs.writeFile(executable, extracted.stdout, { flag: 'wx', mode: 0o700 });
    }
    await fs.chmod(executable, 0o700);
    if (!(await executableAvailable(executable)))
      throw Error('Downloaded binary failed version check');
    const staged = path.join(
      directory,
      '.cloudflared-' + randomUUID() + (process.platform === 'win32' ? '.exe' : ''),
    );
    await fs.rename(executable, staged);
    try {
      await fs.rename(staged, destination);
    } finally {
      await fs.rm(staged, { force: true });
    }
    return destination;
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}
// Versioned archives and SHA-256 values from the official ngrok stable release archive:
// https://dl.equinox.io/ngrok/ngrok-v3/stable/archive
const ngrokArchives: Record<string, [string, string]> = {
  'darwin-x64': [
    'j9Pipq94WPQ/ngrok-v3-3.39.13-darwin-amd64.tar.gz',
    '7b9101e85898c4826b2404f468a098f3affd340933723ebf3a5adeca47aba2b5',
  ],
  'darwin-arm64': [
    'bG5Zu59UHcL/ngrok-v3-3.39.13-darwin-arm64.tar.gz',
    '17f580a08001c0f14d34739e2f617968af426cce20750ba9e9556c3d1ee058a0',
  ],
  'linux-x64': [
    'h2cqbjsNLj7/ngrok-v3-3.39.13-linux-amd64.tar.gz',
    '233e0647849913e6404150c1e9c5e4f31c1368aefee330958d038d7afecb8f2e',
  ],
  'linux-arm64': [
    'j83dYTwHiq9/ngrok-v3-3.39.13-linux-arm64.tar.gz',
    'fb41ee8f251969f6e399ef03122f791ae537155dfd9ac4c0baf108aca95c17d7',
  ],
};
export function ngrokArchive(platform = process.platform, architecture = process.arch) {
  const asset = ngrokArchives[platform + '-' + architecture];
  if (!asset) throw Error('Install ngrok manually on this platform');
  return { url: 'https://bin.equinox.io/a/' + asset[0], digest: asset[1] };
}
export function managedNgrokPath(directory: string) {
  return path.join(directory, process.platform === 'win32' ? 'ngrok.exe' : 'ngrok');
}
export async function installNgrokUnix(directory: string, signal?: AbortSignal) {
  const asset = ngrokArchive();
  const timeout = AbortSignal.timeout(120000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const response = await fetch(asset.url, { signal: combined });
  if (!response.ok || !response.body || new URL(response.url).protocol !== 'https:')
    throw Error('Official ngrok download failed');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = await fs.mkdtemp(path.join(directory, 'ngrok-download-'));
  try {
    const archive = path.join(temp, 'ngrok.tar.gz');
    const file = await fs.open(archive, 'wx', 0o600);
    const sha = createHash('sha256');
    let bytes = 0;
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        bytes += chunk.byteLength;
        if (bytes > maximum) throw Error('ngrok archive exceeds size limit');
        sha.update(chunk);
        await writeAll(file, chunk);
      }
    } finally {
      await file.close();
    }
    if (sha.digest('hex') !== asset.digest) throw Error('Official ngrok checksum mismatch');
    const extracted = await exec('tar', ['-xOf', archive, 'ngrok'], {
      encoding: 'buffer',
      maxBuffer: maximum,
      timeout: 30000,
      signal: combined,
    });
    const executable = path.join(temp, 'ngrok');
    await fs.writeFile(executable, extracted.stdout, { flag: 'wx', mode: 0o700 });
    if (process.platform === 'darwin') {
      await exec(
        'codesign',
        [
          '--verify',
          '--strict',
          '-R=anchor apple generic and certificate leaf[subject.OU] = "TEX8MHRDQ9"',
          executable,
        ],
        { timeout: 10000, signal: combined },
      );
    }
    combined.throwIfAborted();
    if (!(await executableAvailable(executable)))
      throw Error('Downloaded ngrok failed version check');
    combined.throwIfAborted();
    const destination = managedNgrokPath(directory);
    await fs.rename(executable, destination);
    return destination;
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}
/** Use the official ngrok Microsoft Store package; never bypass installer integrity checks. */
export async function installNgrokWindows(signal?: AbortSignal) {
  if (process.platform !== 'win32')
    throw Error('Use the official ngrok installer for your operating system.');
  try {
    await exec(
      'winget.exe',
      [
        'install',
        '--id',
        '9MVS1J51GMK6',
        '--exact',
        '--source',
        'msstore',
        '--accept-package-agreements',
        '--accept-source-agreements',
        '--disable-interactivity',
      ],
      { timeout: 180000, signal, windowsHide: true, maxBuffer: 128000 },
    );
  } catch (e) {
    if (signal?.aborted) throw Error('Installation cancelled');
    throw Error(
      'Microsoft Store installation failed. Install ngrok from its official download page and reconnect.',
    );
  }
  if (!(await executableAvailable('ngrok')))
    throw Error(
      'ngrok was installed but is not available to VS Code yet. Restart VS Code or set its executable path in Settings.',
    );
  return 'ngrok';
}
