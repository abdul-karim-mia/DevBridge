/** Bounded public HTTPS raster cache. No redirects, proxies, remote SVG or local URLs. */
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import { createHash } from 'node:crypto';
import { publicUrl, type AgentIdentity } from './agent-identity';
const maxBytes = 32768,
  maxEntries = 24,
  ttl = 7 * 86400000,
  failureTtl = 3600000;
export function publicIPv4(address: string) {
  const parts = address.split('.').map(Number);
  if (
    parts.length !== 4 ||
    parts.some(
      (n, i) => !Number.isInteger(n) || n < 0 || n > 255 || String(n) !== address.split('.')[i],
    )
  )
    return false;
  const [a, b, c] = parts;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}
export function pngData(bytes: Buffer): string | undefined {
  if (
    bytes.length < 45 ||
    bytes.length > maxBytes ||
    !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString('ascii', 12, 16) !== 'IHDR'
  )
    return;
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20);
  if (!width || !height || width > 512 || height > 512) return;
  let i = 8,
    chunks = 0,
    idat = false;
  while (i + 12 <= bytes.length && ++chunks <= 128) {
    const size = bytes.readUInt32BE(i),
      type = bytes.toString('ascii', i + 4, i + 8);
    if (
      size > maxBytes ||
      i + 12 + size > bytes.length ||
      ![
        'IHDR',
        'PLTE',
        'IDAT',
        'IEND',
        'tRNS',
        'gAMA',
        'sRGB',
        'pHYs',
        'cHRM',
        'bKGD',
        'sBIT',
      ].includes(type)
    )
      return;
    if (type === 'IDAT') idat = true;
    i += size + 12;
    if (type === 'IEND')
      return size === 0 && idat && i === bytes.length
        ? 'data:image/png;base64,' + bytes.toString('base64')
        : undefined;
  }
}
export function rasterData(bytes: Buffer): string | undefined {
  const png = pngData(bytes);
  if (png) return png;
  if (
    bytes.length < 22 ||
    bytes.length > maxBytes ||
    bytes.readUInt16LE(0) !== 0 ||
    bytes.readUInt16LE(2) !== 1
  )
    return;
  const count = bytes.readUInt16LE(4);
  if (!count || count > 8 || 6 + 16 * count > bytes.length) return;
  for (let i = 0; i < count; i++) {
    const p = 6 + 16 * i,
      size = bytes.readUInt32LE(p + 8),
      offset = bytes.readUInt32LE(p + 12);
    if (offset >= 6 + 16 * count && size <= maxBytes && offset + size <= bytes.length) {
      const data = pngData(bytes.subarray(offset, offset + size));
      if (data) return data;
    }
  }
}
async function fetchPng(raw: string): Promise<string | undefined> {
  const valid = publicUrl(raw);
  if (!valid) return;
  const u = new URL(valid);
  const signal = AbortSignal.timeout(4000);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const addresses = await Promise.race([
    lookup(u.hostname, { all: true, family: 4 }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error('DNS timeout')), 1500);
    }),
  ]).finally(() => clearTimeout(timer));
  if (!addresses.length || addresses.some((a) => !publicIPv4(a.address)) || signal.aborted) return;
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: addresses[0].address,
        servername: u.hostname,
        rejectUnauthorized: true,
        checkServerIdentity: (_host, cert) => checkServerIdentity(u.hostname, cert),
        port: 443,
        path: u.pathname,
        method: 'GET',
        agent: false,
        signal,
        headers: {
          Host: u.hostname,
          Accept: 'image/png,image/x-icon,image/vnd.microsoft.icon',
          'Accept-Encoding': 'identity',
        },
      },
      (res) => {
        if (
          res.statusCode !== 200 ||
          !['image/png', 'image/x-icon', 'image/vnd.microsoft.icon'].includes(
            String(res.headers['content-type'] || '')
              .split(';')[0]
              .toLowerCase()
              .trim(),
          ) ||
          (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity') ||
          Number(res.headers['content-length'] || 0) > maxBytes
        ) {
          res.destroy();
          resolve(undefined);
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            res.destroy();
            resolve(undefined);
          } else chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => resolve(rasterData(Buffer.concat(chunks))));
        res.on('aborted', () => resolve(undefined));
      },
    );
    req.on('error', reject);
    req.end();
  });
}
type Entry = { key: string; expires: number; data?: string };
const keyOf = (url: string) => createHash('sha256').update(url).digest('hex');
export function avatarUrls(identity?: AgentIdentity) {
  if (
    !identity ||
    (identity.avatar && identity.avatar !== 'auto') ||
    !['custom', 'unknown', 'windsurf'].includes(identity.overrideType || identity.type)
  )
    return [];
  const website = publicUrl(identity.website),
    icon = publicUrl(identity.iconUrl);
  return [
    ...new Set(
      [
        icon,
        website ? new URL('/favicon.png', website).href : undefined,
        website ? new URL('/favicon.ico', website).href : undefined,
      ].filter((v): v is string => !!v),
    ),
  ];
}
export class AvatarCache {
  private entries = new Map<string, Entry>();
  private pending = new Map<string, Promise<string | undefined>>();
  private saveTail = Promise.resolve();
  private attempts: number[] = [];
  constructor(
    raw: unknown,
    private save: (entries: Entry[]) => PromiseLike<unknown>,
    private fetcher = fetchPng,
  ) {
    if (Array.isArray(raw))
      for (const e of raw.slice(-maxEntries))
        if (
          e &&
          typeof e.key === 'string' &&
          /^[a-f0-9]{64}$/.test(e.key) &&
          Number.isFinite(e.expires) &&
          e.expires > Date.now() &&
          e.expires <= Date.now() + ttl &&
          (!e.data ||
            (typeof e.data === 'string' &&
              e.data.startsWith('data:image/png;base64,') &&
              e.data.length < 45000 &&
              pngData(Buffer.from(e.data.slice(22), 'base64')) === e.data))
        )
          this.entries.set(e.key, e);
  }
  get(identity?: AgentIdentity) {
    for (const url of avatarUrls(identity)) {
      const e = this.entries.get(keyOf(url));
      if (e && e.expires > Date.now() && e.data) return e.data;
    }
  }
  async resolve(identity?: AgentIdentity, active: () => boolean = () => true) {
    for (const url of avatarUrls(identity)) {
      if (!active()) return;
      const key = keyOf(url),
        e = this.entries.get(key);
      if (e && e.expires > Date.now()) {
        if (e.data) return e.data;
        continue;
      }
      let task = this.pending.get(key);
      if (!task) {
        this.attempts = this.attempts.filter((t) => Date.now() - t < 600000);
        if (this.pending.size >= 2 || this.attempts.length >= 12) return;
        this.attempts.push(Date.now());
        task = Promise.resolve()
          .then(() => this.fetcher(url))
          .catch(() => undefined)
          .then((data) => {
            if (!active()) return;
            this.entries.delete(key);
            this.entries.set(key, { key, data, expires: Date.now() + (data ? ttl : failureTtl) });
            while (this.entries.size > maxEntries)
              this.entries.delete(this.entries.keys().next().value!);
            const snapshot = [...this.entries.values()];
            this.saveTail = this.saveTail
              .then(() => this.save(snapshot))
              .then(
                () => {},
                () => {},
              );
            return data;
          })
          .finally(() => this.pending.delete(key));
        this.pending.set(key, task);
      }
      const data = await task;
      if (data) return data;
    }
  }
}
