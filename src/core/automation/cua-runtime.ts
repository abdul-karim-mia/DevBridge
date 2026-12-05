import { randomBytes } from 'node:crypto';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { cuaInputs, normalizeCuaArgs } from './cua-provider';
import type { CuaOperatorControl, CuaOperatorState } from './cua-operator';

type Result = Awaited<ReturnType<Client['callTool']>>;
type WindowIdentity = {
  pid: number;
  window_id: number;
  app_name: string;
  bundle_id?: string;
  bounds?: { x: number; y: number; width: number; height: number };
};
type Snapshot = {
  id?: string;
  nativeId?: string;
  revision?: number;
  width?: number;
  height?: number;
  bounds?: WindowIdentity['bounds'];
  captureId?: string;
};
const record = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
function protectedApplication(name: string) {
  const base = (name.toLowerCase().split(/[\\/]/).pop() || '').replace(/\.(?:exe|app)$/, '');
  // Approval and credential surfaces must not become remote automation targets.
  // Match both macOS bundle IDs and the native window owner's display name.
  return /^(code(?: - (?:insiders|oss))?(?: helper(?: \(.*\))?)?|visual studio code(?: - insiders)?|vscodium|cursor|windsurf|chatgpt|claude|cua-driver(?:-uia)?|cua-cursor-theme|system settings|system preferences|keychain access|passwords|1password|com\.microsoft\.vscode(?:insiders)?|com\.apple\.(?:systempreferences|keychainaccess|passwords)|com\.1password\.1password|com\.agilebits\.onepassword7)$/.test(
    base,
  );
}
export function assertCuaTarget(window: WindowIdentity, protectedPids: number[]) {
  if (
    protectedPids.includes(window.pid) ||
    protectedApplication(window.app_name) ||
    (window.bundle_id !== undefined && protectedApplication(window.bundle_id))
  )
    throw Error('Cua target is a protected operator or agent host');
}
export function constrainSnapshot(args: Record<string, unknown>, snapshot: Snapshot | undefined) {
  if (!snapshot) throw Error('Read get_window_state for this exact window before acting');
  const next = { ...args };
  if (args.element_token !== undefined) {
    if (
      !snapshot.id ||
      !snapshot.nativeId ||
      snapshot.revision === undefined ||
      !String(args.element_token).startsWith(snapshot.id + ':') ||
      (args.ui_tree_revision !== undefined && args.ui_tree_revision !== snapshot.revision)
    )
      throw Error('Stale or foreign element token; read get_window_state again');
    next.element_token = snapshot.nativeId + String(args.element_token).slice(snapshot.id.length);
    next.ui_tree_revision = snapshot.revision;
  } else {
    if (
      !snapshot.width ||
      !snapshot.height ||
      typeof args.x !== 'number' ||
      typeof args.y !== 'number' ||
      args.x >= snapshot.width ||
      args.y >= snapshot.height
    )
      throw Error('Pixel action requires a current screenshot and coordinates inside it');
    // The click API accepts capture_id; do not pass it to operations that lack it.
  }
  return next;
}
function parseBounds(raw: unknown): WindowIdentity['bounds'] {
  const b = record(raw);
  if (
    !b ||
    !['x', 'y', 'width', 'height'].every(
      (k) => typeof b[k] === 'number' && Number.isFinite(b[k]),
    ) ||
    Number(b.width) <= 0 ||
    Number(b.height) <= 0
  )
    return;
  return { x: Number(b.x), y: Number(b.y), width: Number(b.width), height: Number(b.height) };
}
function getWindows(result: Result): WindowIdentity[] {
  const data = record(result.structuredContent);
  if (result.isError || !Array.isArray(data?.windows))
    throw Error('Cannot verify target window identity');
  return data.windows.flatMap((v) => {
    const r = record(v);
    if (
      !r ||
      !Number.isSafeInteger(r.pid) ||
      !Number.isSafeInteger(r.window_id) ||
      typeof r.app_name !== 'string'
    )
      return [];
    return [
      {
        pid: Number(r.pid),
        window_id: Number(r.window_id),
        app_name: r.app_name,
        bundle_id: typeof r.bundle_id === 'string' ? r.bundle_id : undefined,
        bounds: parseBounds(r.bounds),
      },
    ];
  });
}
function snapshotFrom(result: Result, args: Record<string, unknown>, namespace: string): Snapshot {
  const s = record(result.structuredContent) || {};
  const snapshot: Snapshot = { bounds: parseBounds(s.window_bounds) };
  if (
    args.include_accessibility_tree !== false &&
    typeof s.snapshot_id === 'string' &&
    /^s[0-9a-f]{1,32}$/i.test(s.snapshot_id)
  ) {
    snapshot.nativeId = s.snapshot_id;
    snapshot.id = namespace + s.snapshot_id;
  }
  if (Number.isSafeInteger(s.ui_tree_revision)) snapshot.revision = Number(s.ui_tree_revision);
  if (typeof s.capture_id === 'string' && s.capture_id.length <= 200)
    snapshot.captureId = s.capture_id;
  // Cua returns PNG. Derive actual pixel dimensions instead of assuming
  // screen coordinates, DPI scaling or the requested maximum dimension.
  if (Array.isArray(result.content))
    for (const part of result.content) {
      if (part.type !== 'image' || part.mimeType !== 'image/png' || typeof part.data !== 'string')
        continue;
      const b = Buffer.from(part.data.slice(0, 48), 'base64');
      if (
        b.length >= 24 &&
        b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      ) {
        const width = b.readUInt32BE(16),
          height = b.readUInt32BE(20);
        if (width > 0 && height > 0 && width <= 4096 && height <= 4096) {
          snapshot.width = width;
          snapshot.height = height;
        }
      }
      break;
    }
  return snapshot;
}
function overlapsGuard(snapshot: Snapshot, args: Record<string, unknown>, guard: CuaOperatorState) {
  if (args.delivery_mode !== 'foreground' || args.element_token) return false;
  const b = snapshot.bounds,
    r = guard.rect;
  if (!b || !snapshot.width || !snapshot.height || !Array.isArray(r) || r.length !== 4) return true;
  const x = b.x + (Number(args.x) * b.width) / snapshot.width,
    y = b.y + (Number(args.y) * b.height) / snapshot.height;
  return x >= r[0] && x < r[2] && y >= r[1] && y < r[3];
}
/** A direct, private MCP runtime guarded by an independent native operator process.
 * All calls (including observations) advertise activity before dispatch. */
export class CuaRuntime {
  private snapshots = new Map<string, Snapshot>();
  private readonly namespace = 'db' + randomBytes(8).toString('hex') + '_';
  private busy = false;
  constructor(
    private readonly client: Client,
    readonly operator: CuaOperatorControl,
    private readonly pid: number,
    private readonly epoch: number,
    private readonly proxyPid?: number,
  ) {}
  private upstream(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
    return this.client.callTool({ name, arguments: args }, undefined, { timeout: 15000, signal });
  }
  current() {
    const s = this.operator.running();
    return s.epoch === this.epoch && s.driverPid === this.pid;
  }
  transportClosed() {
    // A Mac proxy can die while its daemon remains alive. Never reconnect an
    // uncertain session except after a locally acknowledged epoch change.
    this.snapshots.clear();
    if (this.proxyPid !== undefined && !this.operator.transitioned(this.epoch))
      this.operator.stop();
  }
  private checkEpoch() {
    const s = this.operator.running();
    if (s.epoch !== this.epoch || s.driverPid !== this.pid)
      throw Error('Cua session was stopped or replaced; rediscover the window');
    return s;
  }
  async call(name: string, raw: Record<string, unknown>, signal?: AbortSignal): Promise<Result> {
    const args = normalizeCuaArgs(name, raw);
    // Embedded macOS preview cannot deliver foreground input, even when a
    // caller bypasses manager-level permission normalization in a unit test.
    if (this.proxyPid !== undefined && cuaInputs.has(name) && args.delivery_mode !== 'background')
      throw Error('Embedded macOS Cua only permits background input');
    if (this.busy) throw Error('Another Cua operation is running; wait for it to finish');
    this.checkEpoch();
    signal?.throwIfAborted();
    this.busy = true;
    const delivery = cuaInputs.has(name) ? String(args.delivery_mode) : 'observation';
    let failed = true,
      entered = false,
      dispatched = false;
    const abort = () => this.operator.stop();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const ready = await this.operator.begin(name, delivery, signal);
      entered = true;
      this.checkEpoch();
      let target: WindowIdentity | undefined;
      if (args.pid !== undefined && args.window_id !== undefined) {
        const targetPid = Number(args.pid),
          windowId = Number(args.window_id);
        const protectedPids = [process.pid, this.pid, ready.guardPid];
        if (this.proxyPid !== undefined) protectedPids.push(this.proxyPid);
        if (protectedPids.includes(targetPid) || windowId === ready.hwnd)
          throw Error('Cua target is protected');
        dispatched = true;
        const windows = getWindows(await this.upstream('list_windows', { pid: targetPid }, signal));
        dispatched = false;
        const window = windows.find((w) => w.pid === targetPid && w.window_id === windowId);
        if (!window) throw Error('Target window no longer exists');
        assertCuaTarget(window, protectedPids);
        target = window;
        this.checkEpoch();
      }
      let request = args;
      const key = String(args.pid) + ':' + String(args.window_id);
      if (cuaInputs.has(name)) {
        const snapshot = this.snapshots.get(key);
        request = constrainSnapshot(args, snapshot);
        if (
          !request.element_token &&
          (!target?.bounds ||
            !snapshot?.bounds ||
            ['x', 'y', 'width', 'height'].some(
              (k) =>
                target!.bounds![k as keyof typeof target.bounds] !==
                snapshot!.bounds![k as keyof typeof snapshot.bounds],
            ))
        )
          throw Error('Window moved or resized; read get_window_state again');
        if (snapshot && overlapsGuard(snapshot, request, ready))
          throw Error('Foreground point overlaps the operator card');
        if (name === 'click' && !request.element_token && snapshot?.captureId)
          request.capture_id = snapshot.captureId;
        // One action per observation. An uncertain result is never retried automatically.
        this.snapshots.delete(key);
        // Pinned macOS set_value is an always-background, exact-window AX
        // mutation; its upstream schema has no delivery_mode property.
        // Keep the host's delivery policy and approval, omit only at dispatch.
        if (this.proxyPid !== undefined && name === 'set_value') {
          request = { ...request };
          delete request.delivery_mode;
        }
      }
      this.checkEpoch();
      signal?.throwIfAborted();
      dispatched = true;
      const result = await this.upstream(name, request, signal);
      dispatched = false;
      this.checkEpoch();
      signal?.throwIfAborted();
      failed = result.isError === true;
      if (name === 'get_window_state') {
        this.snapshots.delete(key);
        if (!failed) {
          const snapshot = snapshotFrom(result, args, this.namespace);
          if (this.snapshots.size >= 8) this.snapshots.delete(this.snapshots.keys().next().value!);
          this.snapshots.set(key, snapshot);
          // Native snapshot counters reset after Pause/Resume. Namespace all
          // snapshot references in the public reply to prevent token collisions.
          const data = record(result.structuredContent);
          const rawIds = new Set<string>();
          if (snapshot.nativeId) rawIds.add(snapshot.nativeId);
          if (
            data &&
            typeof data.snapshot_id === 'string' &&
            /^s[0-9a-f]{1,32}$/i.test(data.snapshot_id)
          )
            rawIds.add(data.snapshot_id);
          if (data && Array.isArray(data.invalidated_snapshot_ids))
            for (const id of data.invalidated_snapshot_ids)
              if (typeof id === 'string' && /^s[0-9a-f]{1,32}$/i.test(id)) rawIds.add(id);
          const pattern = rawIds.size
            ? new RegExp(
                '\\b(?:' + [...rawIds].sort((a, b) => b.length - a.length).join('|') + ')\\b',
                'gi',
              )
            : undefined;
          const prefix = (value: string) =>
            pattern ? value.replace(pattern, (id) => this.namespace + id) : value;
          if (Array.isArray(result.content))
            for (const part of result.content)
              if (part.type === 'text' && typeof part.text === 'string')
                part.text = prefix(part.text);
          if (data) {
            if (typeof data.snapshot_id === 'string')
              data.snapshot_id = this.namespace + data.snapshot_id;
            if (typeof data.tree_markdown === 'string')
              data.tree_markdown = prefix(data.tree_markdown);
            if (Array.isArray(data.invalidated_snapshot_ids))
              data.invalidated_snapshot_ids = data.invalidated_snapshot_ids.map((id) =>
                typeof id === 'string' ? this.namespace + id : id,
              );
          }
        }
      }
      return result;
    } catch (error) {
      // Abort/transport timeout while a request could still be in flight is a
      // terminal stop. Never recreate the engine silently after uncertainty.
      if ((dispatched || signal?.aborted || !entered) && !this.operator.transitioned(this.epoch))
        this.operator.stop();
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
      try {
        if (entered) this.operator.finish(this.epoch, name, failed);
      } finally {
        this.busy = false;
      }
    }
  }
}
