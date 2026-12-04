import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { rememberedCallKey, parseDeviceGrants, type DeviceGrant } from '../../policy';
import { EngineInstaller, prepareBrowser, type Engine, type InstalledEngine } from './installer';
import { cardAgentLabel } from './windows-card';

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
export function automationOperations(engine: Engine): string[] {
  return [...(engine === 'browser' ? browserTools : computerTools)];
}
export function permittedUpstreamTool(engine: Engine, name: string): boolean {
  return (engine === 'browser' ? browserTools : computerTools).has(name);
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
  constructor(
    private readonly storage: string,
    private readonly changed: () => void = () => {},
    private readonly turbo: (agent: string) => boolean = () => false,
    private readonly agentLabel: (agent: string) => string | undefined = () => undefined,
  ) {
    this.installer = new EngineInstaller(storage);
  }
  private key(engine: Engine, agent: string) {
    return engine + ':' + agent;
  }
  /** Only local UI/host code may call this, never an exposed MCP operation. */
  private authorize(engine: Engine, agent: string) {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(agent)) throw Error('Invalid agent id');
    if (engine === 'computer' && [...(this.enabled.get(engine) || [])].some((a) => a !== agent))
      throw Error('ComputerUse requires exclusive desktop ownership');
    const set = this.enabled.get(engine) || new Set<string>();
    this.enabled.set(engine, set);
    set.add(agent);
  }
  /** Restore a validated local grant without starting or installing a sidecar. */
  restoreGrant(engine: Engine, agent: string, raw: DeviceGrant) {
    const grant = parseDeviceGrants({ [engine]: raw })[engine];
    if (!grant || Object.keys(grant.overrides).some((name) => !permittedUpstreamTool(engine, name)))
      throw Error('Invalid saved device grant');
    this.authorize(engine, agent);
    this.setPermission(engine, agent, grant.rule);
    this.operationRules.set(this.key(engine, agent), { ...grant.overrides });
  }
  async enable(engine: Engine, agent: string) {
    this.authorize(engine, agent);
    try {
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
  operationPermission(engine: Engine, agent: string, name: string) {
    const base = this.permission(engine, agent);
    if (base === 'block' || !permittedUpstreamTool(engine, name)) return 'block';
    return this.operationRules.get(this.key(engine, agent))?.[name] || base;
  }
  setOperationPermission(
    engine: Engine,
    agent: string,
    name: string,
    rule: 'allow' | 'ask' | 'block' | 'inherit',
  ) {
    this.check(engine, agent);
    if (!permittedUpstreamTool(engine, name)) throw Error('Unknown automation operation');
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
  private async launch(installation: InstalledEngine, agent: string): Promise<Session> {
    const engine = installation.engine;
    const cwd = join(this.storage, 'sessions', engine, agent);
    await mkdir(cwd, { recursive: true });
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
          if (permittedUpstreamTool(engine, tool.name)) tools.set(tool.name, tool);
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
  private session(engine: Engine, agent: string) {
    this.check(engine, agent);
    const key = this.key(engine, agent);
    const existing = this.sessions.get(key);
    if (existing) return existing;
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
          if (this.sessions.get(key) === promise) this.sessions.delete(key);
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
      !permittedUpstreamTool(engine, name) ||
      this.operationPermission(engine, agent, name) === 'block'
    )
      throw Error('Automation tool is not permitted');
    if (engine === 'browser') browserArgs(name, args);
    if (engine === 'computer' && args.force !== undefined && args.force !== false)
      throw Error('Upstream user-control safeguards cannot be overridden');
    const initial = this.sessions.get(this.key(engine, agent));
    const key = this.key(engine, agent);
    const revision = this.approvalRevisions.get(key) || 0;
    const eligible = rememberableDeviceCall(engine, name, args);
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
    if (this.operationPermission(engine, agent, name) === 'block')
      throw Error('Automation action denied');
    if (!session.tools.has(name)) throw Error('Automation tool unavailable in installed engine');
    const result = await session.client.callTool({ name, arguments: args }, undefined, {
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
    if (session) await session.then((s) => s.client.close()).catch(() => {});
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
