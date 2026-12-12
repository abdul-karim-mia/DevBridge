import * as net from 'node:net';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const MAX_FRAME = 512000;
const nonceSchema = z.string().regex(/^[A-Za-z0-9_-]{32,64}$/);
const proofSchema = z.string().regex(/^[a-f0-9]{64}$/);
const rootSchema = z
  .object({
    id: z.string().regex(/^[a-f0-9]{24}$/),
    name: z.string().min(1).max(100),
    root: z.string().min(1).max(4096),
  })
  .strict();
export type RootOffer = z.infer<typeof rootSchema>;
const methods = [
  'beforeWrite',
  'diagnostics',
  'activeEditor',
  'symbols',
  'definition',
  'references',
  'hover',
] as const;
export type EditorMethod = (typeof methods)[number];
const methodSchema = z.enum(methods);
const hello = z.object({ type: z.literal('hello'), nonce: nonceSchema }).strict();
const challenge = z
  .object({ type: z.literal('challenge'), nonce: nonceSchema, proof: proofSchema })
  .strict();
const join = z
  .object({
    type: z.literal('join'),
    proof: proofSchema,
    roots: z.array(rootSchema).min(1).max(32),
  })
  .strict();
const accepted = z.object({ type: z.literal('accepted'), peerId: z.string().uuid() }).strict();
const rejected = z.object({ type: z.literal('rejected'), message: z.string().max(1000) }).strict();
const request = z
  .object({
    type: z.literal('request'),
    id: z.string().uuid(),
    root: z.string().regex(/^[a-f0-9]{24}$/),
    method: methodSchema,
    args: z.unknown(),
  })
  .strict();
const result = z
  .object({
    type: z.literal('result'),
    id: z.string().uuid(),
    ok: z.boolean(),
    value: z.unknown().optional(),
    error: z.string().max(1000).optional(),
  })
  .strict();
const pairSchema = z.object({ socket: z.string().min(1).max(512), key: nonceSchema }).strict();
export type WindowPairing = z.infer<typeof pairSchema>;
export function windowPairingCode(pairing: WindowPairing) {
  return Buffer.from(JSON.stringify(pairSchema.parse(pairing))).toString('base64url');
}
const nonce = () => randomBytes(24).toString('base64url');
const proof = (key: string, role: string, a: string, b: string) =>
  createHmac('sha256', key)
    .update(role + '|' + a + '|' + b)
    .digest('hex');
function matches(a: string, b: string) {
  return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
function socketAllowed(socket: string) {
  return process.platform === 'win32'
    ? /^\\\\\.\\pipe\\devbridge-[a-f0-9-]{36}$/i.test(socket)
    : path.isAbsolute(socket) &&
        path.basename(socket) === 'socket' &&
        path.basename(path.dirname(socket)).startsWith('devbridge-ipc-') &&
        path.dirname(path.dirname(socket)) === path.resolve(tmpdir());
}

/** Local IPC message channel for the bounded pairing protocol. */
class Channel {
  private buffer = Buffer.alloc(0);
  private ended = false;
  onFrame: (frame: unknown) => void = () => {};
  onClose: () => void = () => {};
  constructor(private socket: net.Socket) {
    socket.on('data', (chunk) => this.receive(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    socket.on('error', () => this.close());
    socket.once('close', () => {
      this.ended = true;
      this.onClose();
    });
  }
  get alive() {
    return !this.ended && !this.socket.destroyed;
  }
  send(value: unknown) {
    if (!this.alive) throw Error('Local window disconnected');
    const data = Buffer.from(JSON.stringify(value) + '\n');
    if (data.length > MAX_FRAME || this.socket.writableLength + data.length > MAX_FRAME * 2) {
      this.close();
      throw Error('IPC frame limit exceeded');
    }
    this.socket.write(data);
  }
  close() {
    if (!this.ended) {
      this.ended = true;
      this.socket.destroy();
    }
  }
  private receive(chunk: Buffer) {
    if (this.ended) return;
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length) {
      const end = this.buffer.indexOf(10);
      if (end < 0) {
        if (this.buffer.length > MAX_FRAME) this.close();
        return;
      }
      if (end > MAX_FRAME) {
        this.close();
        return;
      }
      const frame = this.buffer.subarray(0, end);
      this.buffer = this.buffer.subarray(end + 1);
      try {
        this.onFrame(JSON.parse(frame.toString('utf8')));
      } catch {
        this.close();
        return;
      }
      if (!this.alive) return;
    }
  }
}
type Pending = {
  resolve: (value: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};
export class WindowPeer {
  readonly id = randomUUID();
  private pending = new Map<string, Pending>();
  private accepted = false;
  constructor(
    private channel: Channel,
    readonly roots: RootOffer[],
  ) {}
  get alive() {
    return this.channel.alive;
  }
  activate() {
    this.accepted = true;
    this.channel.onFrame = (frame) => {
      const parsed = result.safeParse(frame);
      if (!parsed.success) {
        this.close();
        return;
      }
      const r = parsed.data;
      const pending = this.pending.get(r.id);
      if (!pending) return;
      this.pending.delete(r.id);
      clearTimeout(pending.timer);
      if (r.ok) pending.resolve(r.value);
      else pending.reject(Error(r.error || 'Editor operation failed'));
    };
  }
  call(root: string, method: EditorMethod, args: unknown): Promise<unknown> {
    if (!this.alive || !this.accepted || !this.roots.some((r) => r.id === root))
      return Promise.reject(Error('Workspace window unavailable'));
    if (this.pending.size >= 16) return Promise.reject(Error('Editor request limit reached'));
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error('Editor request timed out'));
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.channel.send({ type: 'request', id, root, method, args });
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }
  close() {
    this.channel.close();
    this.dispose();
  }
  dispose() {
    this.accepted = false;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(Error('Workspace window disconnected'));
    }
    this.pending.clear();
  }
}
/** Own the local pairing endpoint and registered peers. */
export class WindowCoordinator {
  private server?: net.Server;
  private socketPath = '';
  private directory?: string;
  private pairing?: { key: string; expires: number };
  private channels = new Set<Channel>();
  private peers = new Map<string, WindowPeer>();
  private closed = false;
  constructor(
    private authorize: (peer: WindowPeer) => Promise<boolean>,
    private onLeave: (peerId: string) => void,
    private persistent?: WindowPairing,
  ) {}
  async start() {
    if (this.server || this.closed) throw Error('Coordinator already started or closed');
    if (this.persistent) {
      const pairing = pairSchema.parse(this.persistent);
      if (!socketAllowed(pairing.socket)) throw Error('Invalid persistent IPC endpoint');
      this.socketPath = pairing.socket;
      if (process.platform !== 'win32') {
        this.directory = path.dirname(this.socketPath);
        await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
        await fs.chmod(this.directory, 0o700);
        try {
          const info = await fs.lstat(this.socketPath);
          if (!info.isSocket()) throw Error('Persistent IPC path is occupied');
          const active = await new Promise<boolean>((resolve) => {
            const client = net.createConnection(this.socketPath);
            const timer = setTimeout(() => {
              client.destroy();
              resolve(false);
            }, 500);
            client.once('connect', () => {
              clearTimeout(timer);
              client.destroy();
              resolve(true);
            });
            client.once('error', () => {
              clearTimeout(timer);
              resolve(false);
            });
          });
          if (active) throw Error('A DevBridge window coordinator is already running');
          await fs.rm(this.socketPath, { force: true });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
      this.pairing = { key: pairing.key, expires: Number.MAX_SAFE_INTEGER };
    } else if (process.platform === 'win32')
      this.socketPath = '\\\\.\\pipe\\devbridge-' + randomUUID();
    else {
      this.directory = await fs.mkdtemp(path.join(tmpdir(), 'devbridge-ipc-'));
      await fs.chmod(this.directory, 0o700);
      this.socketPath = path.join(this.directory, 'socket');
    }
    if (this.closed) {
      if (this.directory)
        await fs.rm(this.directory, { recursive: true, force: true }).catch(() => {});
      throw Error('Coordinator closed');
    }
    const server = net.createServer((socket) => this.incoming(socket));
    this.server = server;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(this.socketPath, () => {
          server.off('error', reject);
          resolve();
        });
      });
      if (this.closed) throw Error('Coordinator closed');
      if (process.platform !== 'win32') await fs.chmod(this.socketPath, 0o600);
    } catch (e) {
      await this.close();
      throw e;
    }
  }
  /** Issue a pairing credential; persistent local profiles can join repeatedly after owner approval. */
  issuePairing() {
    if (!this.server || this.closed) throw Error('Coordinator offline');
    if (this.persistent) return windowPairingCode(this.persistent);
    const key = randomBytes(32).toString('base64url');
    this.pairing = { key, expires: Date.now() + 180000 };
    return windowPairingCode({ socket: this.socketPath, key });
  }
  closePeer(id: string) {
    this.peers.get(id)?.close();
  }
  private incoming(socket: net.Socket) {
    if (this.closed || this.channels.size >= 8) {
      socket.destroy();
      return;
    }
    const channel = new Channel(socket);
    this.channels.add(channel);
    let peer: WindowPeer | undefined;
    let registered = false;
    let stage: 'hello' | 'join' | 'approval' = 'hello';
    let pair: typeof this.pairing,
      clientNonce = '',
      serverNonce = '';
    let timeout = setTimeout(() => channel.close(), 10000);
    channel.onClose = () => {
      clearTimeout(timeout);
      this.channels.delete(channel);
      if (peer) {
        this.peers.delete(peer.id);
        peer.dispose();
        if (registered) {
          registered = false;
          this.onLeave(peer.id);
        }
      }
    };
    channel.onFrame = (frame) => {
      if (stage === 'hello') {
        const parsed = hello.safeParse(frame);
        pair = this.pairing;
        if (!parsed.success || !pair || pair.expires <= Date.now() || this.peers.size >= 4) {
          channel.close();
          return;
        }
        clientNonce = parsed.data.nonce;
        serverNonce = nonce();
        stage = 'join';
        channel.send({
          type: 'challenge',
          nonce: serverNonce,
          proof: proof(pair.key, 'coordinator', clientNonce, serverNonce),
        });
        return;
      }
      if (stage !== 'join') {
        channel.close();
        return;
      }
      const parsed = join.safeParse(frame);
      if (
        !parsed.success ||
        !pair ||
        this.pairing !== pair ||
        pair.expires <= Date.now() ||
        !matches(parsed.data.proof, proof(pair.key, 'peer', clientNonce, serverNonce)) ||
        new Set(parsed.data.roots.map((r) => r.id)).size !== parsed.data.roots.length
      ) {
        channel.close();
        return;
      }
      clearTimeout(timeout);
      timeout = setTimeout(() => channel.close(), 120000);
      if (!this.persistent) this.pairing = undefined;
      stage = 'approval';
      peer = new WindowPeer(channel, parsed.data.roots);
      const candidate = peer;
      void this.authorize(candidate)
        .then((ok) => {
          if (!candidate.alive || this.closed) {
            return;
          }
          if (!ok) {
            channel.send({ type: 'rejected', message: 'Local authorization denied' });
            channel.close();
            return;
          }
          clearTimeout(timeout);
          registered = true;
          this.peers.set(candidate.id, candidate);
          candidate.activate();
          channel.send({ type: 'accepted', peerId: candidate.id });
        })
        .catch(() => {
          channel.close();
        });
    };
  }
  async close() {
    this.closed = true;
    this.pairing = undefined;
    for (const channel of this.channels) channel.close();
    const server = this.server;
    this.server = undefined;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (this.directory && !this.persistent)
      await fs.rm(this.directory, { recursive: true, force: true }).catch(() => {});
  }
}

export interface JoinedWindow {
  close: () => void;
  readonly alive: boolean;
  peerId: string;
}
/** Connect a peer editor through the local pairing protocol; remote agents do not receive the pairing secret. */
export async function joinWindow(
  code: string,
  roots: RootOffer[],
  handle: (root: string, method: EditorMethod, args: unknown) => Promise<unknown>,
  onClose: () => void,
  signal?: AbortSignal,
): Promise<JoinedWindow> {
  signal?.throwIfAborted();
  if (code.length > 4096) throw Error('Invalid pairing code');
  const pairing = pairSchema.parse(
    JSON.parse(Buffer.from(code.trim(), 'base64url').toString('utf8')),
  );
  if (!socketAllowed(pairing.socket)) throw Error('Invalid local pairing endpoint');
  z.array(rootSchema).min(1).max(32).parse(roots);
  const socket = net.createConnection(pairing.socket);
  const channel = new Channel(socket);
  const clientNonce = nonce();
  let stage: 'challenge' | 'accept' | 'ready' = 'challenge',
    active = 0;
  return new Promise((resolve, reject) => {
    const abort = () => channel.close();
    signal?.addEventListener('abort', abort, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    };
    const timer = setTimeout(() => {
      channel.close();
      reject(Error('Local pairing timed out'));
    }, 120000);
    channel.onClose = () => {
      cleanup();
      if (stage === 'ready') onClose();
      else reject(Error('Local pairing failed or was cancelled'));
    };
    socket.once('connect', () => {
      try {
        channel.send({ type: 'hello', nonce: clientNonce });
      } catch {
        channel.close();
      }
    });
    channel.onFrame = (frame) => {
      if (stage === 'challenge') {
        const parsed = challenge.safeParse(frame);
        if (
          !parsed.success ||
          !matches(
            parsed.data.proof,
            proof(pairing.key, 'coordinator', clientNonce, parsed.data.nonce),
          )
        ) {
          channel.close();
          return;
        }
        stage = 'accept';
        channel.send({
          type: 'join',
          proof: proof(pairing.key, 'peer', clientNonce, parsed.data.nonce),
          roots,
        });
        return;
      }
      if (stage === 'accept') {
        const denial = rejected.safeParse(frame);
        if (denial.success) {
          reject(Error(denial.data.message));
          channel.close();
          return;
        }
        const parsed = accepted.safeParse(frame);
        if (!parsed.success) {
          channel.close();
          return;
        }
        stage = 'ready';
        cleanup();
        resolve({
          close: () => channel.close(),
          get alive() {
            return channel.alive;
          },
          peerId: parsed.data.peerId,
        });
        return;
      }
      const parsed = request.safeParse(frame);
      if (!parsed.success) {
        channel.close();
        return;
      }
      const r = parsed.data;
      if (!roots.some((root) => root.id === r.root) || active >= 8) {
        channel.send({
          type: 'result',
          id: r.id,
          ok: false,
          error: 'Editor request denied or busy',
        });
        return;
      }
      active++;
      void Promise.resolve()
        .then(() => handle(r.root, r.method, r.args))
        .then((value) => channel.send({ type: 'result', id: r.id, ok: true, value }))
        .catch((e) => {
          if (channel.alive)
            try {
              channel.send({
                type: 'result',
                id: r.id,
                ok: false,
                error: (e instanceof Error ? e.message : 'Editor operation failed').slice(0, 1000),
              });
            } catch {
              channel.close();
            }
        })
        .finally(() => {
          active--;
        });
    };
  });
}
