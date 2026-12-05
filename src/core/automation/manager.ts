import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { lstatSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { rememberedCallKey, parseDeviceGrants, type DeviceGrant } from '../../policy';
import { EngineInstaller, prepareBrowser, type Engine, type InstalledEngine } from './installer';
import { cardAgentLabel } from './windows-card';
import {
  cuaEnabled,
  cuaMacPreview,
  cuaInputs,
  cuaSupportedPlatform,
  cuaVersion,
  cuaOperations,
  cuaForeground,
  isCuaOperation,
  normalizeCuaArgs,
  cuaEnvironment,
  cuaPolicy,
  cuaSchema,
} from './cua-provider';
import { CuaOperator, type CuaOperatorControl } from './cua-operator';
import { CuaRuntime } from './cua-runtime';
import { macCuaEnvironment } from './cua-macos';

const browserTools = new Set([
  'browser_navigate',
  'browser_navigate_back',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_fill_form',
  'browser_hover',
  'browser_select_option',
  'browser_press_key',
  'browser_tabs',
  'browser_take_screenshot',
  'browser_wait_for',
  'browser_resize',
  'browser_close',
  'browser_handle_dialog',
]);
const computerTools = new Set([
  'doctor',
  'discover_applications',
  'list_windows',
  'get_window',
  'get_frontmost_app',
  'get_app_capabilities',
  'list_displays',
  'get_display_size',
  'screenshot',
  'zoom',
  'click',
  'scroll',
  'type',
  'key',
  'mouse_move',
  'cursor_position',
  'open_application',
  'activate_app',
  'activate_window',
  'read_clipboard',
  'write_clipboard',
  'control_status',
  'policy_status',
  'wait',
]);
export function computerGrantProvider(trial = cuaEnabled, macPreview = cuaMacPreview) {
  return trial ? 'cua-' + cuaVersion + (macPreview ? '-mac-preview' : '') : 'zavora';
}
export function deviceGrantMatches(
  engine: Engine,
  grant: DeviceGrant | undefined,
  trial = cuaEnabled,
  macPreview = cuaMacPreview,
) {
  return (
    !!grant &&
    (engine === 'browser'
      ? grant.provider === undefined
      : (grant.provider || 'zavora') === computerGrantProvider(trial, macPreview))
  );
}
export function cuaGrantBlocked(storage: string, agent: string) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(agent)) return true;
  const dir = join(storage, 'sessions', 'computer', agent);
  const armed = join(dir, 'authorization-armed');
  try {
    const stat = lstatSync(armed);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== 36) return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
  try {
    const id = readFileSync(armed, 'utf8');
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)) return true;
    const receipt = join(dir, 'authorization-clean');
    const stat = lstatSync(receipt);
    return (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.size !== 36 ||
      readFileSync(receipt, 'utf8') !== id
    );
  } catch {
    return true;
  }
}
export function cuaInputPermission(
  rule: 'allow' | 'ask' | 'block',
  name: string,
  args?: Record<string, unknown>,
  macPreview = cuaMacPreview,
): 'allow' | 'ask' | 'block' {
  if (rule === 'block') return rule;
  if (macPreview && cuaInputs.has(name)) return cuaForeground(name, args) ? 'block' : 'ask';
  return cuaForeground(name, args) ? 'ask' : rule;
}
export function automationOperations(engine: Engine, trial = cuaEnabled): string[] {
  return engine === 'computer' && trial
    ? [...cuaOperations]
    : [...(engine === 'browser' ? browserTools : computerTools)];
}
export function permittedUpstreamTool(engine: Engine, name: string, trial = cuaEnabled): boolean {
  return engine === 'computer' && trial
    ? isCuaOperation(name)
    : (engine === 'browser' ? browserTools : computerTools).has(name);
}
/** Only deterministic, reviewable arguments qualify for remembered device calls. */
export function rememberableDeviceCall(
  engine: Engine,
  name: string,
  args: Record<string, unknown>,
) {
  if (JSON.stringify(args).length > 12000) return false;
  if (engine === 'browser') {
    return (
      (name === 'browser_navigate' &&
        Object.keys(args).length === 1 &&
        typeof args.url === 'string') ||
      (name === 'browser_resize' &&
        Object.keys(args).length === 2 &&
        Number.isInteger(args.width) &&
        Number.isInteger(args.height))
    );
  }
  return (
    ['get_display_size', 'list_displays', 'control_status', 'policy_status'].includes(name) &&
    Object.keys(args).every(
      (key) => name === 'get_display_size' && key === 'display_id' && Number.isInteger(args[key]),
    )
  );
}
function browserArgs(name: string, args: Record<string, unknown>) {
  // Never give an untrusted remote caller a local output path or a local file URL.
  if ('filename' in args || 'path' in args || 'paths' in args || 'file' in args)
    throw Error('Local file paths are not available through BrowserUse');
  if (name === 'browser_navigate') {
    const url = new URL(String(args.url));
    if (!['https:', 'http:'].includes(url.protocol))
      throw Error('Only HTTP(S) navigation is allowed');
  }
  if (name === 'browser_take_screenshot' && 'filename' in args)
    throw Error('Screenshot files must not be written outside managed storage');
}
/** No inherited API keys, workspace configuration or upstream environment overrides. */
export function sidecarEnvironment(): Record<string, string> {
  const allowed = new Set([
    'PATH',
    'HOME',
    'USERPROFILE',
    'SYSTEMROOT',
    'WINDIR',
    'TEMP',
    'TMP',
    'TMPDIR',
    'LOCALAPPDATA',
    'APPDATA',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XDG_RUNTIME_DIR',
    'XDG_CACHE_HOME',
    'DBUS_SESSION_BUS_ADDRESS',
    'XAUTHORITY',
    'LANG',
    'LC_ALL',
    'SHELL',
    'COMSPEC',
    'PATHEXT',
  ]);
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([k, v]) => allowed.has(k.toUpperCase()) && typeof v === 'string',
    ),
  ) as Record<string, string>;
}
type Session = {
  client: Client;
  tools: Map<string, Awaited<ReturnType<Client['listTools']>>['tools'][number]>;
  cua?: CuaRuntime;
};
/** Device-level host service. Callers must be locally authorized outside workspace grants. */
export class AutomationManager {
  private installer: EngineInstaller;
  private enabled = new Map<Engine, Set<string>>();
  private permissions = new Map<string, 'inherit' | 'allow' | 'ask'>();
  private operationRules = new Map<string, Record<string, 'allow' | 'ask' | 'block'>>();
  private rememberedCalls = new Map<string, Set<string>>();
  private approvalRevisions = new Map<string, number>();
  private sessions = new Map<string, Promise<Session>>();
  private generations = new Map<Engine, number>();
  private cuaOperators = new Map<string, Promise<CuaOperatorControl>>();
  constructor(
    private readonly storage: string,
    private readonly changed: () => void = () => {},
    private readonly turbo: (agent: string) => boolean = () => false,
    private readonly agentLabel: (agent: string) => string | undefined = () => undefined,
    private readonly useCua = cuaEnabled,
  ) {
    this.installer = new EngineInstaller(storage, undefined, undefined, useCua);
  }
  private key(engine: Engine, agent: string) {
    return engine + ':' + agent;
  }
  /** Only local UI/host code may call this, never an exposed MCP operation. */
  private authorize(engine: Engine, agent: string) {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(agent)) throw Error('Invalid agent id');
    if (engine === 'computer' && this.useCua && !cuaSupportedPlatform())
      throw Error('Cua Driver has no validated native operator guard for this platform');
    if (engine === 'computer' && [...(this.enabled.get(engine) || [])].some((a) => a !== agent))
      throw Error('ComputerUse requires exclusive desktop ownership');
    const set = this.enabled.get(engine) || new Set<string>();
    this.enabled.set(engine, set);
    set.add(agent);
  }
  /** Restore a validated local grant without starting or installing a sidecar. */
  restoreGrant(engine: Engine, agent: string, raw: DeviceGrant) {
    const grant = parseDeviceGrants({ [engine]: raw })[engine];
    if (
      !deviceGrantMatches(engine, grant, this.useCua) ||
      (engine === 'computer' && this.useCua && cuaGrantBlocked(this.storage, agent))
    )
      throw Error('ComputerUse requires fresh local authorization');
    if (
      !grant ||
      Object.keys(grant.overrides).some((name) => !permittedUpstreamTool(engine, name, this.useCua))
    )
      throw Error('Invalid saved device grant');
    this.authorize(engine, agent);
    this.setPermission(engine, agent, grant.rule);
    this.operationRules.set(this.key(engine, agent), { ...grant.overrides });
  }
  async enable(engine: Engine, agent: string) {
    this.authorize(engine, agent);
    try {
      if (engine === 'computer' && this.useCua) {
        if (this.cuaOperators.has(this.key(engine, agent)))
          throw Error('Stop the existing guard before authorizing again');
        await rm(join(this.storage, 'sessions', 'computer', agent, 'authorization-armed'), {
          force: true,
        });
      }
      await this.session(engine, agent);
    } catch (error) {
      await this.revoke(engine, agent);
      throw error;
    }
  }
  isEnabled(engine: Engine, agent: string) {
    return this.enabled.get(engine)?.has(agent) === true;
  }
  permissionRule(engine: Engine, agent: string): 'inherit' | 'allow' | 'ask' | 'block' {
    return this.isEnabled(engine, agent)
      ? this.permissions.get(this.key(engine, agent)) || 'ask'
      : 'block';
  }
  permission(engine: Engine, agent: string): 'allow' | 'ask' | 'block' {
    const rule = this.permissionRule(engine, agent);
    return rule === 'inherit' ? (this.turbo(agent) ? 'allow' : 'ask') : rule;
  }
  setPermission(engine: Engine, agent: string, permission: 'inherit' | 'allow' | 'ask') {
    this.check(engine, agent);
    this.clearRemembered(engine, agent);
    this.permissions.set(this.key(engine, agent), permission);
  }
  overrides(engine: Engine, agent: string) {
    return { ...this.operationRules.get(this.key(engine, agent)) };
  }
  operationPermission(engine: Engine, agent: string, name: string, args?: Record<string, unknown>) {
    const base = this.permission(engine, agent);
    if (base === 'block' || !permittedUpstreamTool(engine, name, this.useCua)) return 'block';
    const rule = this.operationRules.get(this.key(engine, agent))?.[name] || base;
    // Foreground requires consent; the native preview additionally blocks
    // foreground and always asks before background input.
    return engine === 'computer' && this.useCua ? cuaInputPermission(rule, name, args) : rule;
  }
  setOperationPermission(
    engine: Engine,
    agent: string,
    name: string,
    rule: 'allow' | 'ask' | 'block' | 'inherit',
  ) {
    this.check(engine, agent);
    if (!permittedUpstreamTool(engine, name, this.useCua))
      throw Error('Unknown automation operation');
    const rules = this.overrides(engine, agent);
    if (rule === 'inherit') delete rules[name];
    else rules[name] = rule;
    this.clearRemembered(engine, agent);
    this.operationRules.set(this.key(engine, agent), rules);
  }
  resetOperationPermissions(engine: Engine, agent: string) {
    this.clearRemembered(engine, agent);
    this.operationRules.delete(this.key(engine, agent));
  }
  remembered(engine: Engine, agent: string) {
    return [...(this.rememberedCalls.get(this.key(engine, agent)) || [])];
  }
  forget(engine: Engine, agent: string, call: string) {
    const key = this.key(engine, agent);
    this.approvalRevisions.set(key, (this.approvalRevisions.get(key) || 0) + 1);
    this.rememberedCalls.get(key)?.delete(call);
  }
  clearRemembered(engine: Engine, agent: string) {
    const key = this.key(engine, agent);
    this.approvalRevisions.set(key, (this.approvalRevisions.get(key) || 0) + 1);
    this.rememberedCalls.delete(key);
  }
  private check(engine: Engine, agent: string) {
    if (!this.isEnabled(engine, agent))
      throw Error('Automation is not enabled for this agent locally');
  }
  private async launchCua(
    installation: InstalledEngine,
    agent: string,
    cwd: string,
  ): Promise<Session> {
    const key = this.key('computer', agent);
    const home = join(cwd, 'cua-home');
    await mkdir(home, { recursive: true });
    const policy = join(cwd, 'cua-policy.yaml');
    await writeFile(policy, cuaPolicy());
    const env = sidecarEnvironment();
    let pending = this.cuaOperators.get(key);
    if (!pending) {
      // The native guard writes a matching durable receipt on clean idle shutdown.
      // This does not depend on the extension host surviving long enough to clean up.
      pending = (async () => {
        if (cuaGrantBlocked(this.storage, agent))
          throw Error('ComputerUse requires fresh local authorization');
        const armed = join(cwd, 'authorization-armed');
        await rm(armed, { force: true });
        const id = randomUUID();
        await writeFile(armed, id, { flag: 'wx' });
        const label = cardAgentLabel(this.agentLabel(agent));
        const guardEnv = { ...env, DEVBRIDGE_CUA_AUTHORIZATION_ID: id };
        return cuaMacPreview
          ? CuaOperator.startMac(
              cwd,
              installation.entry,
              macCuaEnvironment(guardEnv, home, policy),
              label,
            )
          : CuaOperator.start(cwd, installation.entry, guardEnv, label);
      })();
      this.cuaOperators.set(key, pending);
      void pending.catch(() => {
        if (this.cuaOperators.get(key) === pending) this.cuaOperators.delete(key);
      });
    }
    const operator = await pending;
    this.check('computer', agent);
    if (this.cuaOperators.get(key) !== pending) throw Error('Cua operator authorization changed');
    const initial = operator.running();
    const embedded = await operator.embeddedConnection?.().catch((error) => {
      if (!operator.transitioned(initial.epoch)) operator.stop();
      throw error;
    });
    this.check('computer', agent);
    if (this.cuaOperators.get(key) !== pending) throw Error('Cua operator authorization changed');
    const state = embedded?.state ?? operator.running();
    const client = new Client({ name: 'DevBridge', version: '1' });
    const transport = new StdioClientTransport({
      command: installation.entry,
      args: embedded?.args ?? ['mcp', '--direct'],
      cwd,
      env: embedded ? macCuaEnvironment(env, home, policy) : cuaEnvironment(env, home, policy),
      stderr: 'ignore',
    });
    try {
      const startedAt = Date.now();
      await client.connect(transport, { timeout: 30000 });
      this.check('computer', agent);
      if (this.cuaOperators.get(key) !== pending) throw Error('Cua operator authorization changed');
      if (!transport.pid) throw Error('Cua runtime process unavailable');
      const runtimePid = embedded ? state.driverPid : transport.pid;
      await operator.attach(runtimePid, startedAt, state.epoch);
      const tools = new Map<string, Session['tools'] extends Map<string, infer T> ? T : never>();
      let cursor: string | undefined;
      for (let i = 0; i < 10; i++) {
        const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: 15000 });
        for (const tool of page.tools)
          if (isCuaOperation(tool.name)) {
            tools.set(tool.name, {
              ...tool,
              inputSchema: cuaSchema(tool.name) as typeof tool.inputSchema,
              description:
                (tool.name === 'get_window_state'
                  ? 'Read exact pid and window_id. For input use a fresh snapshot token or window-local screenshot pixels. '
                  : cuaForeground(tool.name, { delivery_mode: 'foreground' })
                    ? (cuaMacPreview
                        ? 'macOS preview: background only with local approval for each input. '
                        : 'Background by default. Foreground requires local approval. ') +
                      'Re-read after each action; never retry uncertain input. '
                    : '') + (tool.description || ''),
            });
          }
        cursor = page.nextCursor;
        if (!cursor) break;
      }
      if (cuaOperations.some((name) => !tools.has(name)))
        throw Error('Cua runtime did not expose all reviewed operations');
      return {
        client,
        tools,
        cua: new CuaRuntime(
          client,
          operator,
          runtimePid,
          state.epoch,
          embedded ? transport.pid : undefined,
        ),
      };
    } catch (error) {
      await client.close().catch(() => {});
      // If locally paused during startup, keep Resume available. Otherwise stop.
      if (!operator.transitioned(state.epoch)) operator.stop();
      throw error;
    }
  }
  private async launch(installation: InstalledEngine, agent: string): Promise<Session> {
    const engine = installation.engine;
    const cwd = join(this.storage, 'sessions', engine, agent);
    await mkdir(cwd, { recursive: true });
    if (installation.provider === 'cua') return this.launchCua(installation, agent, cwd);
    const args = [installation.entry];
    if (engine === 'browser') {
      const browser = await prepareBrowser(installation, cwd);
      const config = join(cwd, 'playwright.json');
      await writeFile(
        config,
        JSON.stringify({
          browser: {
            browserName: 'chromium',
            isolated: true,
            launchOptions: { headless: false, ...browser },
          },
        }),
      );
      args.push('--config', config, '--no-webmcp', '--output-dir', cwd);
    }
    const client = new Client({ name: 'DevBridge', version: '1' });
    const transport = new StdioClientTransport({
      command: installation.node,
      args,
      cwd,
      env: {
        ...sidecarEnvironment(),
        ...(engine === 'computer'
          ? { DEVBRIDGE_CARD_AGENT: cardAgentLabel(this.agentLabel(agent)) }
          : {}),
      },
      stderr: 'ignore',
    });
    try {
      await client.connect(transport, { timeout: 30_000 });
      const tools = new Map<string, Session['tools'] extends Map<string, infer T> ? T : never>();
      let cursor: string | undefined;
      for (let i = 0; i < 10; i++) {
        const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: 15_000 });
        for (const tool of page.tools)
          if (permittedUpstreamTool(engine, tool.name, this.useCua)) tools.set(tool.name, tool);
        cursor = page.nextCursor;
        if (!cursor) break;
      }
      if (!tools.size) throw Error('Engine did not expose any reviewed automation tools');
      return { client, tools };
    } catch (error) {
      await client.close().catch(() => {});
      throw error;
    }
  }
  private session(engine: Engine, agent: string): Promise<Session> {
    this.check(engine, agent);
    const key = this.key(engine, agent);
    const existing = this.sessions.get(key);
    if (existing) {
      if (engine !== 'computer' || !this.useCua) return existing;
      return existing.then(async (session) => {
        if (!session.cua) throw Error('Unexpected ComputerUse provider');
        // The local operator may have killed the runtime before the SDK
        // delivers onclose. Pause/Stop are terminal until local Resume or a
        // new grant; only a running, changed operator epoch admits a new child.
        if (session.cua.current()) return session;
        if (this.sessions.get(key) === existing) {
          this.sessions.delete(key);
          await session.client.close().catch(() => {});
        }
        this.check(engine, agent);
        return this.session(engine, agent);
      });
    }
    const generation = this.generations.get(engine) || 0;
    const promise = this.installer
      .ensure(engine)
      .then(async (install) => {
        this.check(engine, agent);
        if (
          (this.generations.get(engine) || 0) !== generation ||
          this.sessions.get(key) !== promise
        )
          throw Error('Automation stopped');
        const session = await this.launch(install, agent);
        if (
          !this.isEnabled(engine, agent) ||
          (this.generations.get(engine) || 0) !== generation ||
          this.sessions.get(key) !== promise
        ) {
          await session.client.close();
          throw Error('Automation stopped');
        }
        session.client.onclose = () => {
          if (this.sessions.get(key) === promise) {
            this.sessions.delete(key);
            session.cua?.transportClosed();
          }
        };
        return session;
      })
      .catch((error) => {
        if (this.sessions.get(key) === promise) this.sessions.delete(key);
        throw error;
      });
    this.sessions.set(key, promise);
    return promise;
  }
  async list(engine: Engine, agent: string) {
    return [...(await this.session(engine, agent)).tools.values()].filter(
      (tool) => this.operationPermission(engine, agent, tool.name) !== 'block',
    );
  }
  /** Remote request path: enforce local grant and a separately supplied per-call approval. */
  async call(
    engine: Engine,
    agent: string,
    name: string,
    args: Record<string, unknown>,
    approve: () => Promise<boolean | 'always'>,
    signal?: AbortSignal,
  ) {
    this.check(engine, agent);
    if (
      !permittedUpstreamTool(engine, name, this.useCua) ||
      this.operationPermission(engine, agent, name, args) === 'block'
    )
      throw Error('Automation tool is not permitted');
    if (engine === 'browser') browserArgs(name, args);
    if (engine === 'computer' && args.force !== undefined && args.force !== false)
      throw Error('Upstream user-control safeguards cannot be overridden');
    const cua = engine === 'computer' && this.useCua;
    if (cua) normalizeCuaArgs(name, args);
    const initial = this.sessions.get(this.key(engine, agent));
    const key = this.key(engine, agent);
    const revision = this.approvalRevisions.get(key) || 0;
    const eligible = !cua && rememberableDeviceCall(engine, name, args);
    const fingerprint = eligible ? rememberedCallKey(name, args) : undefined;
    const saved = !!fingerprint && this.rememberedCalls.get(key)?.has(fingerprint) === true;
    const decision = saved ? true : await approve();
    if (decision !== true && decision !== 'always') throw Error('Automation action denied');
    if (decision === 'always' && !eligible) throw Error('Automation approval cannot be remembered');
    if ((this.approvalRevisions.get(key) || 0) !== revision)
      throw Error('Automation permission changed');
    signal?.throwIfAborted();
    if (initial && this.sessions.get(this.key(engine, agent)) !== initial)
      throw Error('Automation session changed; request approval again');
    const session = await this.session(engine, agent);
    this.check(engine, agent);
    signal?.throwIfAborted();
    if ((this.approvalRevisions.get(key) || 0) !== revision)
      throw Error('Automation permission changed');
    if (this.operationPermission(engine, agent, name, args) === 'block')
      throw Error('Automation action denied');
    if (!session.tools.has(name)) throw Error('Automation tool unavailable in installed engine');
    const result = session.cua
      ? await session.cua.call(name, args, signal)
      : await session.client.callTool({ name, arguments: args }, undefined, {
          timeout: 60_000,
          signal,
        });
    if (
      decision === 'always' &&
      fingerprint &&
      !result.isError &&
      !signal?.aborted &&
      this.operationPermission(engine, agent, name) === 'ask' &&
      (this.approvalRevisions.get(key) || 0) === revision
    ) {
      const calls = this.rememberedCalls.get(key) || new Set<string>();
      if (calls.size < 300) {
        calls.add(fingerprint);
        this.rememberedCalls.set(key, calls);
        this.changed();
      }
    }
    return result;
  }
  async suspend(engine: Engine, agent: string) {
    const key = this.key(engine, agent);
    this.clearRemembered(engine, agent);
    const session = this.sessions.get(key);
    this.sessions.delete(key);
    const operator = this.cuaOperators.get(key);
    try {
      if (operator) {
        const guard = await operator.catch(() => undefined);
        if (guard) await guard.dispose(true);
        if (this.cuaOperators.get(key) === operator) this.cuaOperators.delete(key);
      }
    } finally {
      if (session) await session.then((s) => s.client.close()).catch(() => {});
    }
  }
  async revoke(engine: Engine, agent: string) {
    this.enabled.get(engine)?.delete(agent);
    const key = this.key(engine, agent);
    this.permissions.delete(key);
    this.operationRules.delete(key);
    await this.suspend(engine, agent);
  }
  async stop(engine: Engine) {
    this.generations.set(engine, (this.generations.get(engine) || 0) + 1);
    const agents = [...(this.enabled.get(engine) || [])];
    await Promise.all(agents.map((agent) => this.revoke(engine, agent)));
  }
  async dispose() {
    await Promise.all([this.stop('browser'), this.stop('computer')]);
  }
}
