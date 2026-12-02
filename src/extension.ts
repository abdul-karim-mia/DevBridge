/** Coordinates local UI, trusted workspace grants, gateway lifecycle and persisted credential digests. Remote operations never mutate these settings directly. */
import * as vscode from 'vscode';
import * as p from 'node:path';
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { NGROK_SECRET, NGROK_CONFIG, validateAuthtoken, updateNgrokSecret } from './credentials';
import { ProviderFailure, providerFailure } from './provider-errors';
import {
  Agent,
  Decision,
  Group,
  groups,
  issueAgent,
  NEVER_EXPIRES,
  neverExpires,
  parsePersistedAgents,
  presets,
  Preset,
  Rules,
  redact,
} from './policy';
import { Workspace } from './workspace';
import { Jobs } from './jobs';
import { Registry, Host } from './registry';
import { editorServices, rejectDirty } from './editor';
import { Gateway, TransportMode, effectiveTransport, probeTransport } from './server';
import { verifyEndpoint } from './endpoint-check';
import { WorkspaceRouter, rootId, overlaps } from './router';
import { profiles } from './scheduler';
import { Locks } from './locks';
import {
  WindowCoordinator,
  WindowPeer,
  JoinedWindow,
  joinWindow,
  EditorMethod,
  RootOffer,
} from './ipc';
import { z } from 'zod';
import { Sidebar } from './ui/sidebar';
import { Action, TargetAction, Field, Summary, PermissionState } from './ui/protocol';
import { ConnectionState } from './core/connection-state';
import { ActivityManager } from './core/activity';
import { ApprovalManager } from './core/approvals';
import { credentialText, rotateDigest } from './core/credential-format';
import {
  OAuthServer,
  webClients,
  type ClientProfile,
  type Registration,
  type OAuthState,
} from './core/oauth';
import { OAuthVault } from './core/oauth-vault';
import { RecoveryBudget, RecoveryPlan, sameSet } from './core/recovery';
import { Provider, Tunnel } from './tunnel';
import {
  executableAvailable,
  installCloudflared,
  installNgrokWindows,
  installNgrokUnix,
  managedNgrokPath,
  managedPath,
} from './installer';

const providers: Provider[] = [
  'Localhost',
  'Cloudflare Quick Tunnel',
  'ngrok',
  'Cloudflare Named Tunnel',
];
const labels: Record<Group, string> = {
  read: 'Read & inspect',
  edit: 'Create & edit files',
  delete: 'Delete files',
  execute: 'Local commands',
  gitWrite: 'Git commits',
  external: 'External actions',
};

class Controller {
  readonly sidebar: Sidebar;
  private notice = '';
  private error = '';
  private recovery: Summary['recovery'];
  private gateway?: Gateway;
  private oauth?: OAuthServer;
  private oauthState?: OAuthState;
  private oauthVault?: OAuthVault;
  private oauthStorageFailed = false;
  private router?: WorkspaceRouter;
  private approvalLock = new Locks();
  private connection = new ConnectionState();
  private activityManager = new ActivityManager(() => this.sidebar?.activity());
  private approvalTimer?: ReturnType<typeof setTimeout>;
  private presentingApproval = false;
  private approvals = new ApprovalManager(() => this.scheduleApproval());
  private healthTimer?: ReturnType<typeof setInterval>;
  private healthAbort?: AbortController;
  private recoveryPlan?: RecoveryPlan;
  private recoveryBudget = new RecoveryBudget();
  private reconnectAbort?: AbortController;
  private coordinator?: WindowCoordinator;
  private joined?: JoinedWindow;
  private joinedNames: string[] = [];
  private transportMode: 'JSON' | 'SSE' = 'JSON';
  private legacyEnabled = false;
  private tunnel = new Tunnel();
  private shutdown?: Promise<void>;
  private jobs = new Jobs();
  private agents: Agent[] = [];
  private expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private endpoint = '';
  private busy = false;
  private attempt?: AbortController;
  private rules: Rules;
  private shellPermission: Decision = 'ask';
  private preset: string;
  private provider: Provider;
  private activity: string[] = [];
  private log = vscode.window.createOutputChannel('DevBridge');
  constructor(private context: vscode.ExtensionContext) {
    this.preset = context.workspaceState.get<string>('preset', 'Developer');
    this.rules = context.workspaceState.get<Rules>('rules', { ...presets.Developer });
    this.provider = context.workspaceState.get<Provider>('provider', 'Localhost');
    this.loadPersistedAgents();
    const shell = context.workspaceState.get<string>('shellPermission', 'ask');
    this.shellPermission = shell === 'allow' || shell === 'block' ? shell : 'ask';
    this.activityManager.setCapture(
      context.workspaceState.get('captureToolDetails', true) === true,
    );
    this.sidebar = new Sidebar(
      context,
      () => this.snapshot(),
      (action) => this.dispatch(action),
      (message) => {
        this.error = redact(message);
        this.render();
      },
      (action, id) => this.dispatchTarget(action, id),
      (kind, id) =>
        kind === 'trace' ? this.activityManager.detail(Number(id)) : this.jobs.localLog(String(id)),
      (base, next) => this.savePermissionState(base, next),
    );
    context.subscriptions.push(this.log, this.sidebar);
  }
  /** Restore validated credential digests and grants, discarding invalid or expired entries. */
  private loadPersistedAgents() {
    const saved = this.context.workspaceState.get<unknown>('persistedAgents', []);
    this.agents = parsePersistedAgents(saved);
    for (const agent of this.agents) this.scheduleExpiry(agent);
    if (Array.isArray(saved) && this.agents.length !== saved.length) void this.saveAgents();
  }
  /** Restore encrypted grants before local agent management and gateway controls become available. */
  async initializeOAuth() {
    if (!this.context.storageUri) return;
    const vault = new OAuthVault(
      this.context.secrets,
      this.context.storageUri.toString(),
      async () => {
        await this.context.workspaceState.update('oauthStorageBlocked', true);
      },
    );
    this.oauthVault = vault;
    try {
      if (this.context.workspaceState.get('oauthStorageBlocked', false)) {
        await this.context.secrets.delete(vault.key);
        await this.context.workspaceState.update('oauthStorageBlocked', false);
      }
      const state = await vault.load();
      if (!state) return;
      const existing = new Set(this.agents.map((a) => a.id));
      state.sessions = state.sessions
        .filter((s) => !existing.has(s.agent.id))
        .slice(0, 32 - this.agents.length);
      this.oauthState = state;
      for (const s of state.sessions) {
        this.agents.push(s.agent);
        this.scheduleExpiry(s.agent);
      }
    } catch {
      this.oauthStorageFailed = true;
      this.error = 'Saved OAuth state is unavailable. Static tokens remain available.';
      this.log.appendLine(this.error);
    }
  }
  private async storeOAuth(state: OAuthState) {
    if (!this.oauthVault || this.oauthStorageFailed)
      throw Error('OAuth secure storage unavailable');
    this.oauthState = state;
    try {
      await this.oauthVault.write(state);
    } catch {
      this.oauthStorageFailed = true;
      this.oauth?.close();
      this.oauth = undefined;
      this.oauthState = undefined;
      const affected = this.agents.filter((a) => a.authSource === 'oauth');
      this.agents = this.agents.filter((a) => a.authSource !== 'oauth');
      for (const a of affected) {
        clearTimeout(this.expiryTimers.get(a.id));
        this.expiryTimers.delete(a.id);
        this.approvals.cancelAgent(a.id);
        this.gateway?.cancelOwner(a.id);
        this.router?.clearOwner(a);
      }
      this.error =
        'OAuth secure storage failed. OAuth access was disabled; reconnect after resolving storage.';
      this.log.appendLine(this.error);
      this.render();
      throw Error('OAuth secure storage unavailable');
    }
  }
  /** Persist credential metadata through workspace state, never raw issued tokens. */
  private async saveAgents() {
    const staticSave = this.context.workspaceState.update(
      'persistedAgents',
      this.agents.filter(
        (a) =>
          a.authSource !== 'oauth' &&
          a.expires > Date.now() &&
          a.workspaces &&
          Object.keys(a.workspaces).length > 0,
      ),
    );
    const state = this.oauth?.snapshot() || this.oauthState;
    if (!state || !this.oauthVault || this.oauthStorageFailed) return staticSave;
    const sessions = state.sessions.flatMap((s) => {
      const agent = this.agents.find((a) => a.id === s.agent.id && a.authSource === 'oauth');
      return agent && agent.expires > Date.now() && Object.keys(agent.workspaces || {}).length
        ? [{ ...s, agent: structuredClone(agent) }]
        : [];
    });
    return Promise.all([staticSave, this.storeOAuth({ ...state, sessions }).catch(() => {})]).then(
      () => {},
    );
  }
  /** Schedule credential expiration and invalidate associated work. */
  private scheduleExpiry(agent: Agent) {
    clearTimeout(this.expiryTimers.get(agent.id));
    this.expiryTimers.delete(agent.id);
    if (neverExpires(agent)) return;
    const remaining = Math.max(0, agent.expires - Date.now());
    const MAX_DELAY = 2147483647;
    if (remaining > MAX_DELAY) {
      this.expiryTimers.set(
        agent.id,
        setTimeout(() => this.scheduleExpiry(agent), MAX_DELAY),
      );
      return;
    }
    this.expiryTimers.set(
      agent.id,
      setTimeout(() => this.revoke(agent), remaining),
    );
  }
  private getRootGeneration(id: string) {
    const map = {
      ...this.context.workspaceState.get<Record<string, string>>('rootGenerations', {}),
    };
    if (!map[id]) {
      map[id] = randomUUID();
      void this.context.workspaceState.update('rootGenerations', map);
    }
    return map[id];
  }
  /** Invalidate grants when a workspace registration is removed and recreated. */
  private rotateRootGeneration(id: string) {
    const map = {
      ...this.context.workspaceState.get<Record<string, string>>('rootGenerations', {}),
    };
    delete map[id];
    void this.context.workspaceState.update('rootGenerations', map);
  }
  /** Build a local sidebar summary without transmitting raw credentials. */
  private snapshot(): Summary {
    const roots = this.router?.all() || [];
    const workspaces = this.joined
      ? this.joinedNames.map((name) => ({ name, kind: 'Joined' }))
      : roots.length
        ? roots.map((root) => ({ name: root.name, kind: root.kind || 'editor' }))
        : (vscode.workspace.workspaceFolders || []).map((folder) => ({
            name: folder.name,
            kind: 'Open',
          }));
    const stats = this.gateway?.stats;
    const config = vscode.workspace.getConfiguration('devbridge');
    const agentCards = this.agents
      .filter((a) => a.expires > Date.now())
      .map((a) => ({
        id: a.id,
        name: a.name,
        mode:
          a.authSource === 'direct' ? 'Direct URL' : a.authSource === 'oauth' ? 'OAuth' : 'Bearer',
        expires: a.expires,
        permanent: neverExpires(a),
        paused: !!a.paused,
        lastSeen: this.activityManager.lastSeen(a.id),
        roots: Object.keys(a.workspaces || {}).map(
          (id) => roots.find((r) => r.id === id)?.name || 'Saved workspace',
        ),
        available: roots.filter((r) => a.workspaces?.[r.id]?.generation === r.generation).length,
      }));
    return {
      presets,
      runtime: {
        sessionHours: config.get('sessionHours', 8),
        maxOutputChars: config.get('maxOutputChars', 12000),
        performance: config.get('performance', 'Balanced'),
        autoReconnect: config.get('autoReconnect', false),
      },
      status: this.shutdown
        ? 'Stopping'
        : this.reconnectAbort && !this.busy
          ? 'Recovering'
          : this.busy
            ? 'Connecting'
            : this.joined
              ? 'Joined window'
              : this.endpoint
                ? this.connection.phase === 'degraded'
                  ? 'Degraded'
                  : 'Online'
                : this.connection.phase === 'failed'
                  ? 'Failed'
                  : 'Offline',
      busy: this.busy || !!this.reconnectAbort || !!this.shutdown,
      connected: !!this.endpoint,
      joined: !!this.joined,
      provider: this.provider,
      transport: this.endpoint
        ? this.transportMode + (this.legacyEnabled ? ' + legacy' : '')
        : 'Automatic / settings',
      preset: this.preset,
      endpoint: this.endpoint,
      workspaces,
      agents: this.agents.filter((a) => !a.paused && a.expires > Date.now()).length,
      pausedAgents: this.agents.filter((a) => a.paused && a.expires > Date.now()).length,
      activeRequests: stats?.active || 0,
      queuedRequests: stats?.queued || 0,
      jobs: this.jobs.running,
      connection: this.connection.snapshot(),
      agentCards,
      records: this.activityManager.recent(),
      captureDetails: this.activityManager.capturing,
      shellPermission: this.shellPermission,
      jobCards: this.jobs.snapshot().map((j) => ({
        ...j,
        owner:
          this.agents.find((a) => j.owner === a.id || j.owner.startsWith(a.id + ':'))?.name ||
          'Agent',
      })),
      rules: { ...this.rules },
      activity: this.activity,
      notice: this.notice,
      error: this.error,
      recovery: this.recovery,
    };
  }
  private render() {
    this.sidebar.update();
  }
  private async dispatch(action: Action) {
    const links = {
      ngrokDashboard: 'https://dashboard.ngrok.com/',
      ngrokToken: 'https://dashboard.ngrok.com/get-started/your-authtoken',
      ngrokDownload: 'https://ngrok.com/download',
      cloudflareDownload:
        'https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/',
    };
    if (
      action === 'ngrokDashboard' ||
      action === 'ngrokToken' ||
      action === 'ngrokDownload' ||
      action === 'cloudflareDownload'
    ) {
      await vscode.env.openExternal(vscode.Uri.parse(links[action]));
      return;
    }
    this.error = '';
    this.notice = '';
    this.recovery = undefined;
    const handlers: Record<
      Exclude<Action, 'ngrokDashboard' | 'ngrokToken' | 'ngrokDownload' | 'cloudflareDownload'>,
      () => unknown
    > = {
      connect: () => this.connect(),
      restart: () => this.restart(),
      disconnect: () => this.disconnect(),
      revokeAll: () => this.revokeAllAgents(),
      copyEndpoint: async () => {
        if (!this.endpoint) return;
        await vscode.env.clipboard.writeText(this.endpoint);
        this.notice = 'Endpoint URL copied.';
        this.render();
      },
      provider: () => this.chooseProvider(),
      permissions: () => this.permissions(),
      agents: () => this.manageAgents(),
      add: () => this.addAgent(),
      activity: () => this.showActivity(),
      notes: () => this.editNotes(),
      workspaces: () => this.manageWorkspaces(),
      join: () => this.joinGateway(),
      share: () => this.shareGateway(),
      settings: () => this.settings(),
      output: () => this.log.show(),
      toggleCapture: async () => {
        const enable = !this.activityManager.capturing;
        if (
          enable &&
          !(await this.sidebar.confirm(
            'Capture tool details?',
            'Arguments and responses may include private source or secrets despite best-effort redaction. Details are kept only in bounded session memory.',
            'Enable capture',
            true,
          ))
        )
          return;
        this.activityManager.setCapture(enable);
        await this.context.workspaceState.update('captureToolDetails', enable);
        this.notice = enable
          ? 'Session detail capture enabled.'
          : 'Detail capture disabled; retained payloads cleared.';
      },
      clearActivity: async () => {
        if (
          !(await this.sidebar.confirm(
            'Clear activity history?',
            'Remove retained tool calls and their payloads from session memory. Running command logs are managed separately.',
            'Clear history',
          ))
        )
          return;
        this.activity = [];
        this.activityManager.clear();
        this.log.clear();
        this.notice = 'Local activity cleared.';
      },
    };
    return handlers[action]();
  }
  private scheduleApproval() {
    if (this.approvalTimer || this.presentingApproval || !this.approvals.list().length) return;
    this.approvalTimer = setTimeout(() => {
      this.approvalTimer = undefined;
      void this.presentApproval();
    }, 150);
  }
  /** Present one pending review when no other local form is active. */
  private async presentApproval() {
    const entry = this.approvals.list().find((a) => !a.reviewing);
    if (!entry || this.presentingApproval) return;
    if (!this.sidebar.readyForApproval) {
      this.scheduleApproval();
      return;
    }
    this.presentingApproval = true;
    try {
      await this.approvals.review(
        entry.id,
        async (title, detail, signal) =>
          !!(await this.sidebar.ask(
            {
              title,
              detail,
              description: 'This operation is configured to Ask or requires explicit approval.',
              fields: [],
              initial: {},
              submit: 'Allow once',
              cancelLabel: 'Deny',
              danger: true,
            },
            120000,
            undefined,
            signal,
          )),
      );
    } finally {
      this.presentingApproval = false;
      this.scheduleApproval();
    }
  }
  private async dispatchTarget(action: TargetAction, id: string) {
    if (action === 'jobStop') {
      if (
        await this.sidebar.confirm(
          'Stop command job?',
          'This terminates the tracked process.',
          'Stop job',
          true,
        )
      )
        await this.jobs.stopLocal(id);
      return;
    }
    const agent = this.agents.find((a) => a.id === id && a.expires > Date.now());
    if (!agent) throw Error('Credential unavailable');
    if (action === 'agentManage') {
      await this.manageAgents(agent);
      return;
    }
    if (action === 'agentPermissions') {
      await this.operationPermissions(agent);
      return;
    }
    if (action === 'agentPause') {
      await this.setPaused(agent, !agent.paused);
      return;
    }
    if (action === 'agentRevoke') {
      if (
        (await this.sidebar.confirm(
          'Revoke ' + agent.name + '?',
          'This permanently invalidates the credential and stops its tracked work.',
          'Revoke',
          true,
        )) &&
        this.agents.includes(agent)
      )
        await this.revoke(agent);
      return;
    }
    if (action === 'agentRotate') await this.rotateAgent(agent);
  }
  /** Invalidate current work and grant references when changing pause state. */
  private async setPaused(agent: Agent, paused: boolean) {
    if (!this.agents.includes(agent)) return;
    agent.paused = paused;
    agent.workspaces = structuredClone(agent.workspaces || {});
    this.approvals.cancelAgent(agent.id);
    this.gateway?.cancelOwner(agent.id);
    this.router?.clearOwner(agent);
    await this.saveAgents();
    this.render();
  }
  /** Copy a replacement credential, invalidate the previous digest and preserve grants; handle persistence failure explicitly. */
  private async rotateAgent(agent: Agent) {
    const endpoint = this.endpoint;
    if (!endpoint || !this.router) throw Error('Connect before rotating credentials');
    if (agent.authSource === 'oauth') {
      throw Error(
        'OAuth tokens renew automatically. Revoke and reconnect to replace the authorization.',
      );
    }
    const format =
      agent.authSource === 'direct'
        ? 'direct'
        : await this.sidebar.pick(
            [
              'MCP JSON configuration',
              'Bearer token',
              ...(this.legacyEnabled ? ['Legacy SSE configuration'] : []),
            ],
            { title: 'Copy rotated credential as' },
          );
    if (!format) return;
    if (
      !(await this.sidebar.confirm(
        'Rotate ' + agent.name + '?',
        'The old credential will stop working. Update the client with the newly copied credential. Its grants, pause state and expiration will be preserved.',
        'Rotate & copy',
        true,
      ))
    )
      return;
    if (this.endpoint !== endpoint || !this.agents.includes(agent) || agent.expires <= Date.now())
      return;
    const { agent: fresh, token } = issueAgent(
      agent.name,
      agent.rules,
      1,
      agent.workspaces,
      agent.authSource === 'direct' ? 'direct' : 'manual',
    );
    const replacement = rotateDigest(agent, fresh.digest);
    await vscode.env.clipboard.writeText(
      credentialText(
        endpoint,
        token,
        format === 'direct'
          ? 'direct'
          : format === 'Bearer token'
            ? 'bearer'
            : format === 'Legacy SSE configuration'
              ? 'legacy'
              : 'json',
      ),
    );
    if (this.endpoint !== endpoint || !this.agents.includes(agent) || agent.expires <= Date.now())
      throw Error('Connection changed; copied credential was not activated');
    this.approvals.cancelAgent(agent.id);
    this.gateway?.cancelOwner(agent.id);
    this.router?.clearOwner(agent);
    this.agents = this.agents.map((a) => (a === agent ? replacement : a));
    this.scheduleExpiry(replacement);
    try {
      await this.saveAgents();
    } catch {
      if (this.agents.includes(replacement)) {
        this.agents = this.agents.map((a) => (a === replacement ? agent : a));
        this.scheduleExpiry(agent);
      }
      throw Error(
        'Credential storage failed; rotation was not confirmed. The copied credential may be invalid.',
      );
    }
    this.notice = 'New credential copied. Old credential revoked.';
    this.render();
  }
  private async showActivity() {
    const result = await this.sidebar.ask({
      title: 'Activity',
      description:
        'Local audit metadata only. No file contents or credentials are stored in the audit.',
      entries: [...this.activity],
      fields: [
        {
          key: 'action',
          label: 'Actions',
          kind: 'choice',
          options: [
            { value: 'Open full local output log', label: 'Open full local output log' },
            { value: 'Clear local activity', label: 'Clear local activity' },
          ],
        },
      ],
      initial: { action: 'Open full local output log' },
      submit: 'Continue',
    });
    const action = result?.action;
    if (action === 'Open full local output log') this.log.show();
    else if (
      action === 'Clear local activity' &&
      (await this.sidebar.confirm(
        'Clear local activity?',
        'The local output channel and recent event list will be cleared.',
        'Clear',
      ))
    ) {
      this.activity = [];
      this.activityManager.clear();
      this.log.clear();
    }
  }
  private async settings() {
    const config = vscode.workspace.getConfiguration('devbridge');
    const result = await this.sidebar.ask({
      title: 'Settings',
      description:
        'Privacy and runtime limits. Connection-specific changes apply next time you connect.',
      fields: [
        {
          key: 'sessionHours',
          label: 'Credential lifetime (hours)',
          kind: 'number',
          min: 1,
          max: 168,
        },
        {
          key: 'autoReconnect',
          label: 'Recover stable tunnels automatically',
          kind: 'checkbox',
          description:
            'At most three restart attempts after unexpected exit, only for a configured stable hostname and unchanged authorized editor folders. Temporary URLs never restart automatically.',
        },
        {
          key: 'maxOutputChars',
          label: 'Maximum response characters',
          kind: 'number',
          min: 1000,
          max: 100000,
        },
        {
          key: 'performance',
          label: 'Performance preset',
          kind: 'segments',
          options: Object.keys(profiles).map((value) => ({
            value,
            label: value,
            description:
              profiles[value as keyof typeof profiles].global +
              ' concurrent requests · ' +
              profiles[value as keyof typeof profiles].jobs +
              ' command jobs',
          })),
        },
        {
          key: 'cloudflaredPath',
          label: 'cloudflared executable',
          kind: 'text',
          required: true,
          description: 'Machine-specific trusted executable path.',
        },
        {
          key: 'ngrokPath',
          label: 'ngrok executable',
          kind: 'text',
          required: true,
          description: 'Machine-specific trusted executable path.',
        },
      ],
      initial: {
        autoReconnect: config.get('autoReconnect', false),
        sessionHours: config.get('sessionHours', 8),
        maxOutputChars: config.get('maxOutputChars', 12000),
        performance: config.get('performance', 'Balanced'),
        cloudflaredPath: config.inspect<string>('cloudflaredPath')?.globalValue || 'cloudflared',
        ngrokPath: config.inspect<string>('ngrokPath')?.globalValue || 'ngrok',
      },
      submit: 'Save settings',
    });
    if (!result) return;
    const target = vscode.workspace.workspaceFolders?.length
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
    for (const key of ['sessionHours', 'maxOutputChars', 'performance', 'autoReconnect'] as const)
      await config.update(key, result[key], target);
    for (const key of ['cloudflaredPath', 'ngrokPath'] as const)
      await config.update(key, result[key], vscode.ConfigurationTarget.Global);
    this.notice = 'Settings saved.';
  }
  async editNotes() {
    const roots = this.router?.all() || [];
    if (!roots.length) {
      this.notice = 'Connect to select project notes.';
      this.render();
      return;
    }
    const root =
      roots.length === 1
        ? roots[0]
        : (
            await this.sidebar.pick(
              roots.map((r) => ({ label: r.name, root: r })),
              { title: 'Workspace notes' },
            )
          )?.root;
    if (!root) return;
    const key = 'projectNotes:' + root.id;
    const current = this.context.workspaceState.get<string>(key, '');
    const notes = await this.sidebar.input(
      {
        title: 'Shared project notes · ' + root.name,
        value: current,
        prompt: 'Local notes shared with authorized agents. Leave blank to clear.',
      },
      true,
    );
    if (notes !== undefined)
      await this.context.workspaceState.update(key, redact(notes).slice(0, 12000));
  }
  private connectionPreference<T>(key: string, fallback: T): T {
    return this.context.workspaceState.get<T>(
      'connection:' + key,
      vscode.workspace.getConfiguration('devbridge').get<T>(key, fallback),
    );
  }
  async chooseProvider() {
    if (this.endpoint || this.busy || this.joined) return;
    const config = vscode.workspace.getConfiguration('devbridge');
    const saved = !!(await this.context.secrets.get(NGROK_SECRET));
    const result = await this.sidebar.ask(
      {
        title: 'Connection setup',
        description:
          'Choose how agents reach your local workspace. No connection is started until you click Connect.',
        fields: [
          {
            key: 'provider',
            label: 'Connection provider',
            kind: 'tabs',
            options: providers.map((value) => ({
              value,
              label: value,
              description:
                value === 'Localhost'
                  ? 'Private on this computer'
                  : value === 'Cloudflare Quick Tunnel'
                    ? 'Temporary HTTPS URL · no account · JSON only'
                    : value === 'ngrok'
                      ? 'Use an authenticated ngrok account'
                      : 'Stable HTTPS hostname with an existing tunnel',
            })),
          },
          {
            key: 'ngrokCredential',
            label: 'ngrok authentication',
            kind: 'choice',
            when: { key: 'provider', values: ['ngrok'] },
            link: 'ngrokToken',
            options: [
              {
                value: 'keep',
                label: saved ? 'Use saved Authtoken' : 'Use existing ngrok configuration',
                description: saved
                  ? 'Stored in VS Code SecretStorage'
                  : 'If not already authenticated, enter an Authtoken below instead.',
              },
              { value: 'replace', label: saved ? 'Replace Authtoken' : 'Enter Authtoken' },
              ...(saved
                ? [
                    {
                      value: 'remove',
                      label: 'Remove saved Authtoken',
                      description: 'Use external ngrok configuration instead',
                    },
                  ]
                : []),
            ],
          },
          {
            key: 'ngrokToken',
            label: 'Authtoken',
            kind: 'password',
            placeholder: 'Paste your ngrok Authtoken',
            description:
              'Saved securely on this computer. Never copied into project settings or logs.',
            when: [
              { key: 'provider', values: ['ngrok'] },
              { key: 'ngrokCredential', values: ['replace'] },
            ],
            required: true,
          },
          {
            key: 'ngrokUrl',
            label: 'ngrok HTTPS domain (optional)',
            kind: 'text',
            when: { key: 'provider', values: ['ngrok'] },
            description: 'Leave blank to use the account default.',
          },
          {
            key: 'tunnelName',
            label: 'Existing tunnel name or ID',
            kind: 'text',
            required: true,
            when: { key: 'provider', values: ['Cloudflare Named Tunnel'] },
          },
          {
            key: 'tunnelUrl',
            label: 'Public HTTPS hostname',
            kind: 'text',
            required: true,
            when: { key: 'provider', values: ['Cloudflare Named Tunnel'] },
          },
          {
            key: 'transport',
            label: 'Transport',
            kind: 'select',
            options: ['Automatic', 'JSON', 'SSE'].map((value) => ({ value, label: value })),
            when: { key: 'provider', values: ['Localhost', 'ngrok', 'Cloudflare Named Tunnel'] },
          },
          {
            key: 'legacySse',
            label: 'Enable legacy SSE for manual clients',
            kind: 'checkbox',
            when: { key: 'provider', values: ['Localhost', 'ngrok', 'Cloudflare Named Tunnel'] },
          },
          {
            key: 'cloudflareProtocol',
            label: 'Cloudflare network protocol',
            kind: 'select',
            options: ['auto', 'http2', 'quic'].map((value) => ({ value, label: value })),
            when: {
              key: 'provider',
              values: ['Cloudflare Quick Tunnel', 'Cloudflare Named Tunnel'],
            },
          },
          {
            key: 'localPort',
            label: 'Local port',
            kind: 'number',
            min: 0,
            max: 65535,
            description: '0 chooses a free port automatically.',
          },
          {
            key: 'connectNow',
            label: 'Connect after saving',
            kind: 'checkbox',
            description: 'Remote access still requires explicit confirmation.',
          },
        ],
        initial: {
          provider: this.provider,
          ngrokCredential: saved ? 'keep' : 'replace',
          ngrokToken: '',
          ngrokUrl: this.context.workspaceState.get('ngrokUrl', ''),
          tunnelName: this.context.workspaceState.get('tunnelName', ''),
          tunnelUrl: this.context.workspaceState.get('tunnelUrl', ''),
          transport: this.connectionPreference('transport', 'Automatic'),
          legacySse: this.connectionPreference('legacySse', false),
          cloudflareProtocol: this.connectionPreference('cloudflareProtocol', 'auto'),
          localPort: this.connectionPreference('localPort', 0),
          connectNow: false,
        },
        submit: 'Save connection',
      },
      120000,
      (result) => {
        if (result.provider === 'ngrok' && result.ngrokCredential === 'replace')
          validateAuthtoken(String(result.ngrokToken));
        if (result.provider === 'ngrok' && result.ngrokUrl) validateHttps(String(result.ngrokUrl));
        if (result.provider === 'Cloudflare Named Tunnel') {
          if (!/^[\w.-]+$/.test(String(result.tunnelName))) throw Error('Invalid tunnel name');
          validateHttps(String(result.tunnelUrl));
        }
      },
    );
    if (!result || this.endpoint || this.busy) return;
    const provider = result.provider as Provider;
    if (provider === 'ngrok')
      await updateNgrokSecret(
        this.context.secrets,
        String(result.ngrokCredential),
        String(result.ngrokToken),
      );
    for (const key of ['ngrokUrl', 'tunnelName', 'tunnelUrl'] as const)
      await this.context.workspaceState.update(key, result[key]);
    for (const key of ['transport', 'legacySse', 'cloudflareProtocol', 'localPort'] as const)
      await this.context.workspaceState.update('connection:' + key, result[key]);
    this.provider = provider;
    await this.context.workspaceState.update('provider', provider);
    this.notice = 'Connection settings saved.';
    this.render();
    if (result.connectNow) await this.connect();
  }
  private async pickRules(
    current: Rules,
    includeShell = false,
  ): Promise<{ rules: Rules; name: string; shell?: Decision } | undefined> {
    const decisions = ['allow', 'ask', 'block'] as const;
    const matching = (rules: Rules) =>
      Object.keys(presets).find((name) =>
        groups.every((g) => presets[name as Preset][g] === rules[g]),
      ) || 'Custom';
    const fields: Field[] = [
      {
        key: 'preset',
        label: 'Permission preset',
        kind: 'segments',
        options: [
          ...Object.entries(presets).map(([value, rules]) => ({
            value,
            label: value,
            description:
              value === 'Observer'
                ? 'Read-only access'
                : value === 'Developer'
                  ? 'Scoped edits; ask for risky actions'
                  : 'Advanced rules; mandatory approvals still apply',
            apply: { ...rules },
          })),
          { value: 'Custom', label: 'Custom', description: 'Edit the rules below' },
        ],
      },
      ...groups.map((g) => ({
        key: g,
        label: labels[g],
        description:
          g === 'execute'
            ? 'Shell execution has its own saved permission. A blocked command group always denies shell execution.'
            : undefined,
        kind: 'segments' as const,
        options: decisions.map((value) => ({
          value,
          label: value === 'allow' ? 'Allow' : value === 'ask' ? 'Ask' : 'Block',
        })),
      })),
    ];
    if (includeShell)
      fields.push({
        key: 'shellPermission',
        label: 'Shell execution (all agents)',
        kind: 'segments',
        description:
          'Allow runs scripts without further approval, with your OS privileges, including access outside authorized folders. Ask shows inline review. Deny blocks scripts. Workspace blocks still apply.',
        options: decisions.map((value) => ({
          value,
          label: value === 'allow' ? 'Allow' : value === 'ask' ? 'Ask' : 'Deny',
        })),
      });
    const result = await this.sidebar.ask({
      title: 'Configure permissions',
      description:
        'Choose and save permissions once. Hard blocks and mandatory approvals for other sensitive operations still apply.',
      fields,
      initial: {
        preset: matching(current),
        ...current,
        ...(includeShell ? { shellPermission: this.shellPermission } : {}),
      },
      submit: 'Save permissions',
    });
    if (!result) return;
    const rules = Object.fromEntries(groups.map((g) => [g, result[g]])) as Rules;
    return {
      rules,
      name: matching(rules),
      ...(includeShell ? { shell: result.shellPermission as Decision } : {}),
    };
  }
  /** Reject stale drafts and persist defaults separately from the workspace-wide shell rule. Existing grants are not overwritten. */
  private async savePermissionState(base: PermissionState, next: PermissionState) {
    if (this.busy || this.shutdown || this.reconnectAbort)
      throw Error('Wait for the connection operation to finish');
    if (base.shell !== this.shellPermission || groups.some((g) => base.rules[g] !== this.rules[g]))
      throw Error('Permissions changed. Reset the draft and try again.');
    const preset =
      Object.keys(presets).find((name) =>
        groups.every((g) => presets[name as Preset][g] === next.rules[g]),
      ) || 'Custom';
    if (next.shell !== this.shellPermission) {
      await this.context.workspaceState.update('shellPermission', next.shell);
      this.shellPermission = next.shell;
    }
    await this.context.workspaceState.update('rules', next.rules);
    this.rules = { ...next.rules };
    await this.context.workspaceState.update('preset', preset);
    this.preset = preset;
    this.notice =
      'Permissions saved. Shell policy applies to all agents; preset rules apply to new agents.';
    this.error = '';
    this.render();
  }
  async permissions() {
    const base = { rules: { ...this.rules }, shell: this.shellPermission };
    const selected = await this.pickRules(this.rules, true);
    if (!selected) return;
    await this.savePermissionState(base, {
      rules: selected.rules,
      shell: selected.shell ?? base.shell,
    });
  }
  async restart() {
    if (this.busy || this.shutdown || this.joined) return;
    if (!this.endpoint) return this.connect();
    if (
      !(await this.sidebar.confirm(
        'Restart gateway?',
        'Active requests and tracked jobs will stop. Saved credentials remain. You will review workspace selection and remote access again. Temporary endpoints may change.',
        'Restart',
        true,
      ))
    )
      return;
    await this.disconnect();
    return this.connect();
  }
  /** Coordinate trusted-root selection, provider startup, endpoint verification and MCP probing before enabling access. */
  async connect(recovery?: RecoveryPlan) {
    if (this.shutdown) await this.shutdown;
    if (this.endpoint || this.busy || this.joined || (this.reconnectAbort && !recovery)) return;
    if (this.jobs.running) throw Error('Previous command jobs have not stopped yet');
    if (recovery && !this.matchesRecovery(recovery)) return;
    if (!recovery) {
      this.recoveryPlan = undefined;
      this.recoveryBudget.reset();
    }
    const attempt = new AbortController();
    this.attempt = attempt;
    this.busy = true;
    this.connection.begin();
    this.render();
    let fallbackNotice = '';
    const check = () => {
      attempt.signal.throwIfAborted();
      if (!vscode.workspace.isTrusted) throw Error('Workspace is not trusted');
    };
    try {
      if (!vscode.workspace.isTrusted) throw Error('Workspace is not trusted');
      const folders =
        vscode.workspace.workspaceFolders?.filter((f) => f.uri.scheme === 'file') || [];
      if (!folders.length) throw Error('Open a local folder first');
      const selected = recovery
        ? folders.filter((f) => recovery.folders.includes(f.uri.fsPath))
        : folders.length === 1
          ? folders
          : (
              await this.sidebar.pick(
                folders.map((folder) => ({
                  label: folder.name,
                  description: folder.uri.fsPath,
                  folder,
                })),
                {
                  canPickMany: true,
                  title: 'Authorize workspace folders',
                  placeHolder: 'Select only folders you want DevBridge to expose',
                },
              )
            )?.map((item) => item.folder);
      if (
        !selected?.length ||
        (recovery &&
          !sameSet(
            selected.map((f) => f.uri.fsPath),
            recovery.folders,
          ))
      )
        return;
      let domain: string | undefined, named: string | undefined;
      if (this.provider === 'ngrok') {
        domain = this.context.workspaceState.get('ngrokUrl', '');
        if (domain) validateHttps(domain);
      }
      if (this.provider === 'Cloudflare Named Tunnel') {
        named = this.context.workspaceState.get('tunnelName', '');
        domain = this.context.workspaceState.get('tunnelUrl', '');
        if (!named || !domain) throw Error('Configure the named tunnel in Connection first.');
        if (!/^[\w.-]+$/.test(named)) throw Error('Invalid tunnel name');
        validateHttps(domain);
      }
      if (
        !recovery &&
        this.provider !== 'Localhost' &&
        !(await this.sidebar.confirm(
          'Enable remote access?',
          'Tool results may be processed by your tunnel provider and the connected AI service. Only authenticated agents can access authorized roots. Connecting with ngrok replaces any previous DevBridge-owned tunnel recorded for this workspace.' +
            (vscode.workspace.getConfiguration('devbridge').get('autoReconnect', false)
              ? ' Stable configured tunnels may restart up to three times after unexpected exit, with the same authorized folders.'
              : ''),
          'Enable remote access',
          true,
        ))
      )
        return;
      check();
      const config = vscode.workspace.getConfiguration('devbridge');
      const limits =
        profiles[config.get<keyof typeof profiles>('performance', 'Balanced')] || profiles.Balanced;
      this.jobs.setLimit(limits.jobs);
      const preference = this.connectionPreference<TransportMode>('transport', 'Automatic');
      this.transportMode = effectiveTransport(preference, this.provider);
      this.legacyEnabled =
        this.connectionPreference('legacySse', false) &&
        this.provider !== 'Cloudflare Quick Tunnel';
      this.connection.advance(1);
      this.render();
      const router: WorkspaceRouter = new WorkspaceRouter(
        this.jobs,
        (a): boolean =>
          this.agents.includes(a) &&
          !a.paused &&
          a.expires > Date.now() &&
          vscode.workspace.isTrusted &&
          this.router === router &&
          !!this.gateway,
      );
      this.router = router;
      for (const folder of selected) {
        const workspace = await Workspace.open(folder.uri.fsPath);
        check();
        this.registerRoot(router, workspace, folder.name, 'editor');
      }
      if (
        recovery &&
        !sameSet(
          router.all().map((r) => r.id),
          recovery.roots,
        )
      )
        throw Error('Authorized roots changed; automatic recovery stopped');
      let probeAgent: Agent | undefined;
      this.gateway = new Gateway(
        router,
        () => (this.endpoint ? this.agents : probeAgent ? [probeAgent] : []),
        () => vscode.workspace.getConfiguration('devbridge').get('maxOutputChars', 12000),
        this.transportMode,
        limits,
        this.legacyEnabled,
        (agent, tool, operation, workspace, args) => {
          const roots = router.list(agent);
          const label = workspace
            ? roots.find((r) => r.id === workspace)?.name || 'Unavailable workspace'
            : roots.length === 1
              ? roots[0].name
              : 'Gateway';
          return this.activityManager.begin(agent.id, agent.name, label, tool, operation, args);
        },
        this.provider === 'Localhost',
      );
      const gateway = this.gateway;
      const port = await gateway.start(this.connectionPreference('localPort', 0));
      check();
      this.connection.advance(2);
      this.render();
      let cloudflared = config.inspect<string>('cloudflaredPath')?.globalValue || 'cloudflared';
      if (
        this.provider.startsWith('Cloudflare') &&
        cloudflared === 'cloudflared' &&
        !(await executableAvailable(cloudflared))
      ) {
        const directory = p.join(this.context.globalStorageUri.fsPath, 'bin');
        const managed = managedPath(directory);
        if (await executableAvailable(managed)) cloudflared = managed;
        else {
          if (recovery) throw Error('Provider binary unavailable during recovery');
          const consent = await this.sidebar.confirm(
            'Install cloudflared?',
            'Download the official Cloudflare CLI into DevBridge local storage. SHA-256 digest verification is required.',
            'Download & connect',
            true,
          );
          if (!consent) throw Error('Cloudflare setup cancelled');
          this.notice = 'Installing verified cloudflared…';
          this.render();
          cloudflared = await installCloudflared(directory, attempt.signal);
        }
      }
      let ngrok = config.inspect<string>('ngrokPath')?.globalValue || 'ngrok';
      let ngrokToken: string | undefined, ngrokConfig: string | undefined;
      if (this.provider === 'ngrok') {
        if (!(await executableAvailable(ngrok))) {
          const directory = p.join(this.context.globalStorageUri.fsPath, 'bin');
          const managed = managedNgrokPath(directory);
          if (ngrok === 'ngrok' && (await executableAvailable(managed))) ngrok = managed;
          else {
            if (recovery || ngrok !== 'ngrok') throw providerFailure('ngrok', '', 'spawn');
            const windows = process.platform === 'win32';
            if (
              !(await this.sidebar.confirm(
                'Install ngrok?',
                windows
                  ? 'Install the official ngrok Microsoft Store package using Windows Package Manager. This accepts the Store source and package agreements.'
                  : 'Download a versioned official ngrok archive, verify its SHA-256 checksum and install it in DevBridge local storage without administrator access.',
                'Install & connect',
                true,
              ))
            )
              throw providerFailure('ngrok', '', 'spawn');
            check();
            this.notice = 'Installing official ngrok agent…';
            this.render();
            ngrok = windows
              ? await installNgrokWindows(attempt.signal)
              : await installNgrokUnix(directory, attempt.signal);
          }
        }
        ngrokToken = await this.context.secrets.get(NGROK_SECRET);
        check();
        if (ngrokToken) {
          const dir = this.context.globalStorageUri.fsPath;
          await fs.mkdir(dir, { recursive: true, mode: 0o700 });
          ngrokConfig = p.join(dir, 'ngrok-private.yml');
          await fs.writeFile(ngrokConfig, NGROK_CONFIG, { mode: 0o600 });
        }
      }
      check();
      this.connection.advance(3);
      this.render();
      const endpoint = await this.tunnel.start(
        this.provider,
        port,
        {
          cloudflared,
          ngrok,
          ngrokToken,
          ngrokConfig,
          domain,
          named,
          protocol: this.connectionPreference<'auto' | 'http2' | 'quic'>(
            'cloudflareProtocol',
            'auto',
          ),
          ownershipDirectory: p.join(
            this.context.globalStorageUri.fsPath,
            'tunnel-ownership',
            rootId(
              this.context.storageUri?.fsPath ||
                selected
                  .map((f) => f.uri.fsPath)
                  .sort()
                  .join('|'),
            ),
          ),
          takeover: !recovery,
          confirmDomainTakeover: async (targets) => {
            if (attempt.signal.aborted) return false;
            return this.sidebar.confirm(
              'Replace conflicting ngrok endpoint?',
              targets
                .map((t) => t.domain + ' → 127.0.0.1:' + t.port + ' (PID ' + t.pid + ')')
                .join('\n') +
                '\nThese local processes are forwarding the conflicting hostname. Stopping them may interrupt another application or VS Code window.',
              'Stop & restart',
              true,
            );
          },
          report: (message) => {
            this.connection.detail = message;
            this.log.appendLine(message);
            this.sidebar.activity();
          },
        },
        (superseded) => {
          if (this.gateway === gateway) void this.onTunnelExit(gateway, superseded);
        },
        attempt.signal,
      );
      check();
      if (recovery && endpoint !== recovery.endpoint)
        throw Error('Public hostname changed; automatic recovery stopped');
      this.connection.advance(4);
      this.render();
      const health = await verifyEndpoint(endpoint, gateway.instance, attempt.signal, (message) => {
        this.log.appendLine(message);
        this.connection.detail = message;
        this.sidebar.activity();
      });
      check();
      if (!health.healthy) {
        this.log.appendLine('Endpoint did not verify: ' + health.last);
        throw new ProviderFailure(
          'routing',
          providerFailure(this.provider, '', 'routing').message + ' Last check: ' + health.last,
        );
      }
      this.connection.advance(5);
      this.render();
      const probe = issueAgent('Connectivity probe', presets.Observer, 1, {});
      probe.agent.expires = Date.now() + 30000;
      probeAgent = probe.agent;
      try {
        try {
          await probeTransport(
            endpoint,
            gateway.instance,
            this.transportMode,
            probe.token,
            attempt.signal,
          );
        } catch (e) {
          check();
          if (preference !== 'Automatic' || this.transportMode !== 'SSE') throw e;
          this.transportMode = 'JSON';
          this.legacyEnabled = false;
          gateway.setResponseMode('JSON', false);
          await probeTransport(endpoint, gateway.instance, 'JSON', probe.token, attempt.signal);
          fallbackNotice = 'Streaming probe failed; using JSON transport.';
          this.log.appendLine(fallbackNotice);
        }
      } finally {
        probeAgent = undefined;
        gateway.cancelOwner(probe.agent.id);
      }
      check();
      if (endpoint.startsWith('https://') && this.oauthVault && !this.oauthStorageFailed) {
        // A changed resource cannot inherit existing OAuth clients or grants.
        if (this.oauthState && this.oauthState.resource !== endpoint) {
          const old = this.agents.filter((a) => a.authSource === 'oauth');
          this.oauthState = { version: 1, resource: endpoint, sessions: [] };
          for (const a of old) this.revoke(a);
          await this.storeOAuth(this.oauthState);
          fallbackNotice =
            'Gateway URL changed. Previous OAuth grants were revoked; reconnect web clients.';
        }
        const oauth: OAuthServer = new OAuthServer(
          endpoint,
          (a) =>
            this.agents.includes(a) &&
            a.expires > Date.now() &&
            this.gateway === gateway &&
            vscode.workspace.isTrusted,
          (a) => this.revoke(a),
          fetch,
          async (state) => {
            if (this.oauth !== oauth || this.gateway !== gateway || this.endpoint !== endpoint)
              throw Error('Gateway changed');
            await this.storeOAuth(state);
          },
        );
        this.oauth = oauth;
        if (this.oauthState) oauth.restore(this.oauthState, this.agents);
        gateway.setOAuth(oauth);
      }
      check();
      this.endpoint = endpoint;
      if (!recovery) {
        const stable = domain && new URL(domain).origin + '/mcp';
        if (
          config.get('autoReconnect', false) &&
          stable === endpoint &&
          (this.provider === 'ngrok' || this.provider === 'Cloudflare Named Tunnel')
        )
          this.recoveryPlan = {
            signature: this.recoverySignature(),
            endpoint,
            folders: selected.map((f) => f.uri.fsPath),
            roots: router.all().map((r) => r.id),
          };
      }
      this.connection.online();
      this.startHealthMonitor(gateway, endpoint);
      this.log.appendLine('Connected via ' + this.provider);
      this.render();
    } catch (e) {
      const cancelled = attempt.signal.aborted;
      await this.disconnect(!!recovery);
      if (cancelled) return;
      this.connection.fail(redact(e instanceof Error ? e.message : String(e)));
      if (e instanceof ProviderFailure) {
        this.error = e.message;
        this.recovery =
          e.code === 'ERR_NGROK_334'
            ? 'ngrok-conflict'
            : e.kind === 'authentication'
              ? 'ngrok-auth'
              : e.kind === 'binary'
                ? this.provider === 'ngrok'
                  ? 'ngrok-install'
                  : 'cloudflare-install'
                : 'provider';
        this.log.appendLine('Connection failed: ' + e.kind + (e.code ? ' (' + e.code + ')' : ''));
        return;
      }
      throw e;
    } finally {
      if (this.attempt === attempt) this.attempt = undefined;
      this.busy = false;
      if (this.connection.phase === 'connecting' && !this.endpoint) this.connection.stop();
      this.render();
    }
    if (this.endpoint) {
      const savedCount = this.agents.filter((a) => !a.paused && a.expires > Date.now()).length;
      const ready = savedCount
        ? 'Gateway ready. ' +
          savedCount +
          ' saved agent credential' +
          (savedCount === 1 ? ' is' : 's are') +
          ' active.'
        : 'Gateway ready. Connect an agent to create a credential.';
      this.notice = fallbackNotice ? fallbackNotice + ' ' + ready : ready;
      this.render();
    }
    return this.endpoint;
  }
  private recoverySignature() {
    const c = vscode.workspace.getConfiguration('devbridge');
    return JSON.stringify([
      this.provider,
      this.context.workspaceState.get('ngrokUrl', ''),
      this.context.workspaceState.get('tunnelName', ''),
      this.context.workspaceState.get('tunnelUrl', ''),
      ...['transport', 'legacySse', 'cloudflareProtocol', 'localPort'].map((k) =>
        this.connectionPreference(k, c.get(k)),
      ),
      ...['performance', 'autoReconnect'].map((k) => c.get(k)),
      ...['cloudflaredPath', 'ngrokPath'].map((k) => c.inspect(k)?.globalValue),
    ]);
  }
  /** Check that a recovery plan still matches current configuration and scope. */
  private matchesRecovery(plan: RecoveryPlan) {
    return (
      vscode.workspace.isTrusted &&
      vscode.workspace.getConfiguration('devbridge').get('autoReconnect', false) &&
      this.recoverySignature() === plan.signature &&
      plan.folders.every((path) =>
        vscode.workspace.workspaceFolders?.some(
          (f) => f.uri.scheme === 'file' && f.uri.fsPath === path,
        ),
      )
    );
  }
  /** Distinguish unexpected provider exit from intentional shutdown and superseded ownership. */
  private async onTunnelExit(gateway: Gateway, superseded = false) {
    if (this.gateway !== gateway) return;
    if (superseded) {
      await this.disconnect();
      this.notice =
        'This tunnel was replaced by another explicit DevBridge connection. Automatic recovery is disabled for the superseded gateway.';
      this.render();
      return;
    }
    if (!this.endpoint) {
      this.attempt?.abort();
      return;
    }
    const plan = this.recoveryPlan;
    const roots = this.router?.all() || [];
    if (
      !plan ||
      !this.matchesRecovery(plan) ||
      !sameSet(
        roots.map((r) => r.id),
        plan.roots,
      ) ||
      roots.some((r) => r.kind !== 'editor') ||
      !this.recoveryBudget.remaining
    ) {
      await this.disconnect();
      this.connection.fail('Tunnel disconnected');
      this.error = 'Tunnel disconnected. Saved credentials remain valid; reconnect manually.';
      this.recovery = 'provider';
      this.render();
      return;
    }
    if (this.reconnectAbort) {
      await this.disconnect(true);
      return;
    }
    const controller = new AbortController();
    this.reconnectAbort = controller;
    try {
      await this.disconnect(true);
      while (
        this.matchesRecovery(plan) &&
        (await this.recoveryBudget.next(controller.signal, (n, ms) => {
          this.connection.health(false, 'Recovery attempt ' + n + ' in ' + ms / 1000 + ' s', 0);
          this.notice = this.connection.detail;
          this.render();
        }))
      ) {
        if (!this.matchesRecovery(plan)) break;
        this.notice = 'Restoring verified endpoint';
        this.error = '';
        this.recovery = undefined;
        try {
          await this.connect(plan);
        } catch (e) {
          this.error = redact(e instanceof Error ? e.message : String(e));
        }
        if (this.endpoint) {
          this.notice = 'Stable endpoint restored.';
          return;
        }
      }
      if (!controller.signal.aborted) {
        this.recoveryPlan = undefined;
        this.connection.fail('Recovery exhausted or configuration changed');
        this.error = 'Automatic recovery stopped. Reconnect manually.';
        this.recovery = 'provider';
      }
    } finally {
      if (this.reconnectAbort === controller) this.reconnectAbort = undefined;
      this.render();
    }
  }
  /** Periodically verify endpoint identity, with slower polling when idle. */
  private startHealthMonitor(gateway: Gateway, endpoint: string) {
    this.stopHealthMonitor();
    const controller = new AbortController();
    this.healthAbort = controller;
    let checking = false;
    const tick = async () => {
      if (
        checking ||
        controller.signal.aborted ||
        this.gateway !== gateway ||
        this.endpoint !== endpoint
      )
        return;
      checking = true;
      const start = Date.now();
      try {
        const result = await verifyEndpoint(
          endpoint,
          gateway.instance,
          controller.signal,
          () => {},
          4000,
        );
        if (!controller.signal.aborted && this.gateway === gateway) {
          this.connection.health(result.healthy, result.last, Date.now() - start);
          this.sidebar.activity();
        }
      } catch {
      } finally {
        checking = false;
      }
    };
    const poll = () => {
      const active = this.agents.some((a) => {
        const last = this.activityManager.lastSeen(a.id);
        return !a.paused && a.expires > Date.now() && last > 0 && Date.now() - last < 120000;
      });
      const interval = this.connection.phase === 'degraded' || active ? 30000 : 120000;
      this.healthTimer = setTimeout(async () => {
        await tick();
        if (!controller.signal.aborted) poll();
      }, interval);
    };
    poll();
  }
  private stopHealthMonitor() {
    this.healthAbort?.abort();
    this.healthAbort = undefined;
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.healthTimer = undefined;
  }
  private registerRoot(
    router: WorkspaceRouter,
    workspace: Workspace,
    name: string,
    kind: 'editor' | 'folder' | 'peer',
    services?: Pick<Host, 'beforeWrite' | 'diagnostics' | 'intelligence' | 'symbols'>,
    peerId?: string,
  ) {
    if (this.router !== router) throw Error('Connection changed');
    const id = rootId(workspace.root),
      noteKey = 'projectNotes:' + id;
    const editor =
      services ??
      (kind === 'editor'
        ? editorServices(workspace)
        : { beforeWrite: async (target: string) => rejectDirty(target) });
    const registry = new Registry({
      workspace,
      jobs: this.jobs,
      ...editor,
      forceWriteApproval: kind === 'folder',
      projectGet: () => ({ notes: this.context.workspaceState.get<string>(noteKey, '') }),
      projectSet: async (notes) => {
        await this.context.workspaceState.update(noteKey, notes);
      },
      outputLimit: () =>
        vscode.workspace.getConfiguration('devbridge').get('maxOutputChars', 12000),
      shellPermission: () => this.shellPermission,
      shellPreference: () =>
        vscode.workspace.getConfiguration('devbridge').inspect<string>('shell')?.globalValue ||
        'auto',
      active: (a) => router.isActive(a),
      approve: (a, op, args, signal) => {
        const parent = (a as import('./policy').ScopedAgent).scope?.parent || a;
        const detail =
          workspace.root +
          '\n' +
          JSON.stringify(args, null, 2) +
          '\nCommands and Git hooks run as your OS user and may access files outside the workspace.';
        return this.approvals.request(
          { agentId: parent.id, agent: a.name, workspace: name, operation: op },
          detail,
          () => router.isActive(a),
          signal,
        );
      },
      audit: (a, op, status, ms) => {
        const entry =
          new Date().toISOString() +
          ' · ' +
          a.name +
          ' · ' +
          name +
          ' · ' +
          op +
          ' · ' +
          status +
          ' · ' +
          ms +
          'ms';
        this.log.appendLine(entry);
        this.activity = [entry, ...this.activity].slice(0, 100);
        this.sidebar.activity();
      },
    });
    router.add({ id, name, workspace, registry, kind, peerId }, this.getRootGeneration(id));
    return id;
  }
  /** Remove a registered root and invalidate associated owner-scoped state. */
  private removeRoot(id: string) {
    if (!this.router) return;
    for (const agent of this.agents) {
      if (!Object.hasOwn(agent.workspaces || {}, id)) continue;
      this.router.clearOwner(agent, id);
      delete agent.workspaces![id];
      this.gateway?.cancelOwner(agent.id);
    }
    this.rotateRootGeneration(id);
    this.router.remove(id);
    void this.saveAgents();
    this.render();
  }
  async manageWorkspaces() {
    const router = this.router;
    if (!router || !this.endpoint) return;
    const choice = await this.sidebar.pick(
      [
        'Add open workspace folders',
        'Authorize another local folder',
        'Remove authorized folder',
        'Disconnect joined window',
      ],
      { title: 'DevBridge workspaces' },
    );
    if (!choice || router !== this.router) return;
    if (choice === 'Disconnect joined window') {
      const peers = [
        ...new Set(
          router
            .all()
            .map((r) => r.peerId)
            .filter((id): id is string => !!id),
        ),
      ];
      if (!peers.length) {
        this.notice = 'No joined windows.';
        this.render();
        return;
      }
      const selected = await this.sidebar.pick(
        peers.map((id) => ({
          label: router
            .all()
            .filter((r) => r.peerId === id)
            .map((r) => r.name)
            .join(', '),
          id,
        })),
        { title: 'Disconnect joined window' },
      );
      if (selected && router === this.router) this.coordinator?.closePeer(selected.id);
      return;
    }
    if (choice === 'Remove authorized folder') {
      const item = await this.sidebar.pick(
        router.all().map((root) => ({ label: root.name, description: root.workspace.root, root })),
        { title: 'Remove workspace and revoke its agent grants' },
      );
      if (item && router === this.router) {
        this.removeRoot(item.root.id);
        if (item.root.peerId && !router.all().some((r) => r.peerId === item.root.peerId))
          this.coordinator?.closePeer(item.root.peerId);
      }
      return;
    }
    if (choice === 'Add open workspace folders') {
      const folders =
        vscode.workspace.workspaceFolders?.filter((f) => f.uri.scheme === 'file') || [];
      const items = await this.sidebar.pick(
        folders.map((folder) => ({ label: folder.name, description: folder.uri.fsPath, folder })),
        { canPickMany: true, title: 'Authorize additional open folders' },
      );
      for (const item of items || []) {
        if (router !== this.router) return;
        const workspace = await Workspace.open(item.folder.uri.fsPath);
        this.registerRoot(router, workspace, item.folder.name, 'editor');
      }
    } else {
      const selection = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Choose project folder',
      });
      if (!selection?.length || router !== this.router || selection[0].scheme !== 'file') return;
      const workspace = await Workspace.open(selection[0].fsPath);
      const confirm = await this.sidebar.confirm(
        'Authorize this additional project folder?',
        workspace.root +
          '\nNative file, Git and approved command tools are available. Editor intelligence is unavailable; unsaved buffers in other windows cannot be detected. Native file mutations always ask for approval. Existing agents receive no access until granted.',
        'Authorize folder',
        true,
      );
      if (confirm && router === this.router)
        this.registerRoot(router, workspace, p.basename(workspace.root), 'folder');
    }
    this.render();
  }
  async shareGateway() {
    const router = this.router;
    if (!router || !this.endpoint || this.busy) return;
    if (!this.coordinator) {
      const coordinator = new WindowCoordinator(
        (peer) => this.authorizePeer(router, peer),
        (id) => {
          if (this.router === router)
            for (const root of router.all().filter((r) => r.peerId === id))
              this.removeRoot(root.id);
        },
      );
      this.coordinator = coordinator;
      try {
        await coordinator.start();
      } catch (e) {
        if (this.coordinator === coordinator) this.coordinator = undefined;
        await coordinator.close();
        throw e;
      }
      if (this.router !== router || this.coordinator !== coordinator) {
        await coordinator.close();
        return;
      }
    }
    await vscode.env.clipboard.writeText(this.coordinator.issuePairing());
    this.notice =
      'Window pairing code copied. In another VS Code window, choose Join existing gateway and paste within 3 minutes.';
    this.render();
  }
  /** Validate peer root identity and overlap; obtain local consent before registration. */
  private async authorizePeer(router: WorkspaceRouter, peer: WindowPeer) {
    if (this.router !== router || !this.endpoint || !peer.alive) return false;
    const offered: { item: RootOffer; workspace: Workspace }[] = [];
    for (const item of peer.roots) {
      const workspace = await Workspace.open(item.root);
      if (rootId(workspace.root) !== item.id) return false;
      offered.push({ item, workspace });
    }
    const existing = router.all();
    if (
      existing.length + offered.length > 32 ||
      offered.some(
        (x, i) =>
          existing.some((r) => overlaps(r.workspace.root, x.workspace.root)) ||
          offered.slice(0, i).some((r) => overlaps(r.workspace.root, x.workspace.root)),
      )
    )
      return false;
    return this.approvalLock.with('approval', async () => {
      if (this.router !== router || !peer.alive) return false;
      const confirm = await this.sidebar.confirm(
        'Join this VS Code window?',
        offered.map((x) => x.workspace.root).join('\n') +
          '\nThese folders will become available to the gateway. Existing agents receive no access until you grant it.',
        'Join window',
        true,
      );
      if (!confirm || this.router !== router || !peer.alive) return false;
      const added: string[] = [];
      try {
        for (const { item, workspace } of offered) {
          const relative = (target: string) => p.relative(workspace.root, target);
          const services = {
            beforeWrite: async (target: string) => {
              rejectDirty(target);
              await peer.call(item.id, 'beforeWrite', { path: relative(target) });
            },
            diagnostics: () => peer.call(item.id, 'diagnostics', {}),
            symbols: (target: string) => peer.call(item.id, 'symbols', { path: relative(target) }),
            intelligence: (
              kind: 'definition' | 'references' | 'hover',
              target: string,
              line: number,
              column: number,
            ) => peer.call(item.id, kind, { path: relative(target), line, column }),
          };
          added.push(this.registerRoot(router, workspace, item.name, 'peer', services, peer.id));
        }
      } catch (e) {
        for (const id of added) this.removeRoot(id);
        throw e;
      }
      this.render();
      return true;
    });
  }
  async joinGateway() {
    if (this.busy || this.endpoint || this.joined) return;
    if (!vscode.workspace.isTrusted) throw Error('Workspace is not trusted');
    const attempt = new AbortController();
    this.attempt = attempt;
    this.busy = true;
    this.render();
    try {
      const code = await this.sidebar.input({
        title: 'Join existing DevBridge gateway',
        password: true,
        prompt: 'Paste the one-time pairing code from your other VS Code window',
      });
      if (!code) return;
      const folders =
        vscode.workspace.workspaceFolders?.filter((f) => f.uri.scheme === 'file') || [];
      const selected =
        folders.length === 1
          ? folders
          : (
              await this.sidebar.pick(
                folders.map((folder) => ({
                  label: folder.name,
                  description: folder.uri.fsPath,
                  folder,
                })),
                { canPickMany: true, title: 'Choose folders to share with gateway' },
              )
            )?.map((item) => item.folder);
      if (!selected?.length) return;
      const workspaces = await Promise.all(
        selected.map(async (folder) => {
          const workspace = await Workspace.open(folder.uri.fsPath);
          return { workspace, id: rootId(workspace.root), name: folder.name };
        }),
      );
      const confirm = await this.sidebar.confirm(
        'Share these project folders with your other DevBridge window?',
        workspaces.map((w) => w.workspace.root).join('\n') +
          '\nThe owner window can grant authenticated agents access. Leave the gateway to revoke this window.',
        'Share folders',
        true,
      );
      if (!confirm) return;
      attempt.signal.throwIfAborted();
      const lookup = new Map(
        workspaces.map((w) => [
          w.id,
          { workspace: w.workspace, editor: editorServices(w.workspace) },
        ]),
      );
      const handle = async (id: string, method: EditorMethod, args: unknown) => {
        if (!vscode.workspace.isTrusted) throw Error('Workspace trust revoked');
        const entry = lookup.get(id);
        if (!entry) throw Error('Workspace unavailable');
        if (method === 'diagnostics') {
          z.object({}).strict().parse(args);
          return entry.editor.diagnostics();
        }
        if (method === 'beforeWrite' || method === 'symbols') {
          const { path } = z
            .object({ path: z.string().min(1).max(1024) })
            .strict()
            .parse(args);
          const target = await entry.workspace.resolve(
            path,
            method === 'beforeWrite',
            method === 'beforeWrite',
          );
          return method === 'beforeWrite'
            ? entry.editor.beforeWrite(target)
            : entry.editor.symbols(target);
        }
        const input = z
          .object({
            path: z.string().min(1).max(1024),
            line: z.number().int().min(1).max(1000000),
            column: z.number().int().min(1).max(1000000),
          })
          .strict()
          .parse(args);
        return entry.editor.intelligence(
          method,
          await entry.workspace.resolve(input.path),
          input.line,
          input.column,
        );
      };
      let connected: JoinedWindow | undefined;
      const joined = await joinWindow(
        code,
        workspaces.map((w) => ({ id: w.id, name: w.name, root: w.workspace.root })),
        handle,
        () => {
          if (this.joined !== connected) return;
          this.joined = undefined;
          this.connection.stop();
          this.joinedNames = [];
          this.render();
          this.notice = 'Shared gateway disconnected.';
          this.render();
        },
        attempt.signal,
      );
      connected = joined;
      if (attempt.signal.aborted || !joined.alive) {
        joined.close();
        return;
      }
      this.joined = joined;
      this.connection.phase = 'joined';
      this.joinedNames = workspaces.map((w) => w.name);
    } catch (e) {
      if (!attempt.signal.aborted) throw e;
    } finally {
      if (this.attempt === attempt) this.attempt = undefined;
      this.busy = false;
      this.render();
    }
  }
  /** Accept only current root grants and enforce the credential limit. */
  private registerAgent(agent: Agent) {
    if (!this.router || !this.gateway || !agent.workspaces) throw Error('No authorized workspace');
    if (this.agents.length >= 32) throw Error('Agent credential limit reached');
    const roots = this.router.all();
    for (const [id, grant] of Object.entries(agent.workspaces))
      if (!roots.some((root) => root.id === id && root.generation === grant.generation))
        delete agent.workspaces[id];
    if (!Object.keys(agent.workspaces).length) throw Error('No authorized workspace');
    this.agents.push(agent);
    this.scheduleExpiry(agent);
    void this.saveAgents();
    this.render();
  }
  /** Issue a credential after local client, workspace and lifetime selection; copy rather than display the secret. */
  async addAgent() {
    const router = this.router;
    if (!this.endpoint || !router) return;
    const roots = router.all();
    if (!roots.length) throw Error('Authorize a workspace first.');
    const configuredHours = vscode.workspace.getConfiguration('devbridge').get('sessionHours', 8);
    const oauth = this.oauth;
    const profileOptions = (Object.keys(webClients) as ClientProfile[]).map((id) => ({
      value: id,
      label: webClients[id].name,
      description: webClients[id].instructions,
    }));
    const fields: Field[] = [
      { key: 'client', label: 'Web AI client', kind: 'tabs', options: profileOptions },
      ...profileOptions.flatMap(({ value }): Field[] => {
        const modes = [
          ...(oauth
            ? webClients[value].methods.map((m) => ({
                value: m,
                label:
                  m === 'cimd'
                    ? 'OAuth · Published identity'
                    : m === 'dcr'
                      ? 'OAuth · Automatic registration'
                      : 'OAuth · Own client ID',
              }))
            : []),
          { value: 'direct', label: 'Token · Private MCP URL' },
          { value: 'json', label: 'Token · Bearer JSON' },
          { value: 'bearer', label: 'Token · Bearer token only' },
          ...(this.legacyEnabled ? [{ value: 'legacy', label: 'Token · Legacy SSE' }] : []),
        ];
        const key = 'method_' + value;
        const redirectModes = value === 'token' ? ['manual', 'dcr'] : ['manual'];
        return [
          {
            key,
            label: 'Authentication',
            kind: 'select',
            options: modes,
            when: { key: 'client', values: [value] },
          },
          {
            key: 'redirect_' + value,
            label: 'OAuth redirect URI',
            kind: 'text',
            required: true,
            max: 2048,
            description:
              'Copy the exact HTTPS redirect URI from the web client. Never enter a gateway URL here.',
            when: [
              { key: 'client', values: [value] },
              { key, values: redirectModes },
            ],
          },
          {
            key: 'secret_' + value,
            label: 'Generate a client secret',
            kind: 'checkbox',
            description:
              'Optional for public PKCE clients. Enable if the client requires a secret.',
            when: [
              { key: 'client', values: [value] },
              { key, values: ['manual'] },
            ],
          },
        ];
      }),
      {
        key: 'roots',
        label: 'Workspaces',
        kind: 'multi',
        options: roots.map((root) => ({
          value: root.id,
          label: root.name,
          description: root.workspace.root,
        })),
        required: true,
      },
      {
        key: 'lifetime',
        label: 'Credential lifetime',
        kind: 'segments',
        options: [
          { value: 'timed', label: 'Timed' },
          { value: 'until-revoked', label: 'Until revoked' },
        ],
      },
      {
        key: 'hours',
        label: 'Expires in (hours)',
        kind: 'number',
        min: 1,
        max: 168,
        when: { key: 'lifetime', values: ['timed'] },
      },
      {
        key: 'name',
        label: 'Agent label (optional)',
        kind: 'text',
        placeholder: 'Automatic',
        max: 80,
      },
      {
        key: 'consent',
        label: 'Keep this credential private',
        kind: 'checkbox',
        required: true,
        description:
          'Anyone holding the credential can use the granted permissions. Never share it in chat.',
      },
    ];
    const result = await this.sidebar.ask(
      {
        title: 'Connect agent',
        description:
          'Choose OAuth or the existing token system. OAuth requires local approval and persists at the same HTTPS URL until expiry or revocation. Preset: ' +
          this.preset +
          '.' +
          (this.shellPermission === 'allow' && this.rules.execute !== 'block'
            ? ' Shell scripts are allowed without per-call review.'
            : ''),
        fields,
        initial: {
          client: this.context.workspaceState.get('lastAgentClient', 'claude'),
          ...Object.fromEntries(
            profileOptions.flatMap(({ value }) => [
              [
                'method_' + value,
                oauth
                  ? webClients[value].methods[0]
                  : value === 'claude' || value === 'token'
                    ? 'json'
                    : 'direct',
              ],
              [
                'redirect_' + value,
                value === 'claude'
                  ? 'https://claude.ai/api/mcp/auth_callback'
                  : value === 'chatgpt'
                    ? 'https://chatgpt.com/connector_platform_oauth_redirect'
                    : '',
              ],
              ['secret_' + value, value === 'gemini'],
            ]),
          ),
          roots: roots.length === 1 ? [roots[0].id] : [],
          lifetime: 'timed',
          hours: configuredHours,
          name: '',
          consent: false,
        },
        submit: 'Connect & copy',
      },
      120000,
      (values) => {
        if (!values.consent) throw Error('Acknowledge the private credential warning first.');
      },
    );
    if (!result || !this.endpoint || this.router !== router) return;
    const ids = result.roots as string[];
    if (!ids.every((id) => roots.some((root) => root.id === id && router.all().includes(root))))
      throw Error('Workspace access changed; try again.');
    const rules = this.rules;
    const hours = result.lifetime === 'until-revoked' ? 0 : Number(result.hours || configuredHours);
    const profile = result.client as ClientProfile;
    const method = String(result['method_' + profile]);
    const customName = String(result.name || '').trim();
    const name =
      customName ||
      webClients[profile].name +
        ' · ' +
        new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (['cimd', 'dcr', 'manual'].includes(method)) {
      if (!oauth || this.oauth !== oauth) throw Error('OAuth requires a connected HTTPS gateway');
      const endpoint = this.endpoint;
      const grants = router.grants(ids, rules);
      const snapshot = structuredClone(rules);
      const shell = this.shellPermission;
      const registered = oauth.arm(
        profile,
        method as Registration,
        async (info) => {
          this.sidebar.dismissOAuthSetup();
          const remaining = info.expiresAt - Date.now();
          if (remaining <= 0) return;
          const permitted = await this.sidebar.ask(
            {
              kind: 'oauth-approval',
              title: 'Authorize connection',
              description: 'Review this connection before granting access.',
              review: {
                client: webClients[profile].name,
                agent: name,
                comparison: info.comparison,
                callback: info.redirect,
                workspaces: roots.filter((r) => ids.includes(r.id)).map((r) => r.name),
                permissions: [
                  ...groups.map((g) => ({ label: labels[g], decision: snapshot[g] })),
                  { label: 'Shell execution', decision: shell },
                ],
                lifetime: hours === 0 ? 'Until revoked' : hours + ' hours',
                warning:
                  shell === 'allow' && snapshot.execute !== 'block'
                    ? 'Shell scripts can run with your OS permissions without individual review. Only authorize a trusted agent.'
                    : undefined,
              },
              fields: [
                {
                  key: 'matches',
                  label: 'I verified that the browser code matches.',
                  kind: 'checkbox',
                  required: true,
                },
              ],
              initial: { matches: false },
              submit: 'Authorize',
              cancelLabel: 'Deny',
            },
            remaining,
          );
          if (
            !permitted ||
            this.oauth !== oauth ||
            this.endpoint !== endpoint ||
            this.router !== router ||
            !vscode.workspace.isTrusted ||
            JSON.stringify(this.rules) !== JSON.stringify(snapshot) ||
            this.shellPermission !== shell ||
            !ids.every((id) =>
              router.all().some((r) => r.id === id && r.generation === grants[id]?.generation),
            )
          )
            return;
          const { agent } = issueAgent(name, snapshot, hours, grants, 'oauth');
          this.registerAgent(agent);
          return agent;
        },
        String(result['redirect_' + profile] || ''),
        result['secret_' + profile] === true,
      );
      await vscode.env.clipboard.writeText(endpoint);
      void this.context.workspaceState.update('lastAgentClient', profile);
      this.notice =
        'OAuth pairing open for 15 minutes. MCP URL copied. ' + webClients[profile].instructions;
      this.render();
      await this.sidebar.ask(
        {
          kind: 'oauth-setup',
          title: 'Connect ' + webClients[profile].name,
          description: webClients[profile].instructions,
          detail:
            'The pairing window is open for 15 minutes. Complete the web client setup, then approve the matching verification code in DevBridge. Closing these instructions does not cancel the pairing window.',
          copyActions: [
            { key: 'endpoint', label: 'MCP URL', description: 'Paste into your web client.' },
            ...(registered
              ? [
                  {
                    key: 'clientId' as const,
                    label: 'Client ID',
                    description: 'Use the registered OAuth client ID.',
                  },
                ]
              : []),
            ...(registered?.clientSecret
              ? [
                  {
                    key: 'clientSecret' as const,
                    label: 'Client secret',
                    description: 'Keep private. Paste only into the web client.',
                  },
                ]
              : []),
          ],
          fields: [],
          initial: {},
          submit: 'Done',
          cancelLabel: 'Close',
        },
        15 * 60_000,
        undefined,
        undefined,
        async (key) => {
          if (this.oauth !== oauth || this.endpoint !== endpoint) throw Error('Gateway changed');
          const value =
            key === 'endpoint'
              ? endpoint
              : key === 'clientId'
                ? registered?.clientId
                : registered?.clientSecret;
          if (!value) throw Error('Value unavailable');
          await vscode.env.clipboard.writeText(value);
        },
      );
      return;
    }
    const format = method as 'direct' | 'json' | 'bearer' | 'legacy';
    if (
      !['direct', 'json', 'bearer', 'legacy'].includes(format) ||
      (format === 'legacy' && !this.legacyEnabled)
    )
      throw Error('Unsupported connection format');
    const direct = format === 'direct';
    const { agent, token } = issueAgent(
      name,
      rules,
      hours,
      router.grants(ids, rules),
      direct ? 'direct' : 'manual',
    );
    this.registerAgent(agent);
    try {
      await vscode.env.clipboard.writeText(credentialText(this.endpoint, token, format));
    } catch (e) {
      this.revoke(agent);
      throw e;
    }
    void this.context.workspaceState.update('lastAgentClient', result.client);
    this.notice = direct
      ? 'Private connection URL copied. Paste into your compatible MCP client with No authentication.'
      : format === 'bearer'
        ? 'Bearer token copied. Use as an Authorization: Bearer header.'
        : format === 'legacy'
          ? 'Legacy SSE configuration copied.'
          : 'MCP JSON configuration copied. Paste into your client configuration.';
    this.render();
  }
  /** Invalidate the credential and cancel pending approvals, queued work and tracked jobs. */
  private revoke(agent: Agent) {
    this.oauth?.forget(agent);
    this.approvals.cancelAgent(agent.id);
    this.activityManager.forget(agent.id);
    clearTimeout(this.expiryTimers.get(agent.id));
    this.expiryTimers.delete(agent.id);
    this.agents = this.agents.filter((a) => a !== agent);
    this.gateway?.cancelOwner(agent.id);
    this.router?.clearOwner(agent);
    const saved = this.saveAgents();
    this.render();
    return saved;
  }
  async revokeAllAgents() {
    if (!this.agents.length) {
      this.notice = 'No saved credentials to revoke.';
      this.render();
      return;
    }
    if (
      !(await this.sidebar.confirm(
        'Revoke all ' + this.agents.length + ' credentials?',
        'All saved agent URLs and bearer tokens will immediately stop working and active jobs will be cancelled.',
        'Revoke all',
        true,
      ))
    )
      return;
    for (const agent of [...this.agents]) await this.revoke(agent);
    this.notice = 'All agent credentials revoked.';
    this.render();
  }
  /** Handle local credential management without exposing remote administration. */
  async manageAgents(selectedAgent?: Agent) {
    const options = [
      ...(this.endpoint && this.router
        ? [
            {
              label: 'Add agent',
              description: 'Create a new persisted credential',
              agent: undefined,
              revokeAll: false,
            },
          ]
        : []),
      ...this.agents.map((a) => ({
        label: a.name,
        description:
          'Credential · ' +
          (a.paused ? 'Paused · ' : '') +
          (neverExpires(a)
            ? 'Until revoked'
            : a.expires > Date.now()
              ? 'Expires ' + new Date(a.expires).toLocaleString()
              : 'Expired') +
          ' · ' +
          Object.keys(a.workspaces || {}).length +
          ' workspaces',
        agent: a,
        revokeAll: false,
      })),
      ...(this.agents.length
        ? [
            {
              label: 'Revoke all credentials',
              description: 'Invalidate all ' + this.agents.length + ' saved credentials',
              agent: undefined,
              revokeAll: true,
            },
          ]
        : []),
    ];
    if (!options.length) {
      this.notice = 'Connect first to add an agent credential.';
      this.render();
      return;
    }
    const choice = selectedAgent
      ? options.find((o) => o.agent === selectedAgent)
      : await this.sidebar.pick(options, { title: 'Agent credentials' });
    if (!choice) return;
    if (choice.revokeAll) {
      await this.revokeAllAgents();
      return;
    }
    if (!choice.agent) {
      await this.addAgent();
      return;
    }
    const actionsList = [
      ...(this.router ? ['Workspace permissions', 'Individual operation permissions'] : []),
      'Change expiration',
      'Rotate credential',
      choice.agent.paused ? 'Resume agent' : 'Pause agent',
      'Revoke credential',
    ];
    const selection = await this.sidebar.ask({
      title: choice.agent.name,
      description:
        'Manage this credential. Workspace access, lifetime and advanced rules are independent.',
      fields: [
        {
          key: 'action',
          label: 'Manage credential',
          kind: 'choice',
          options: actionsList.map((value) => ({ value, label: value })),
        },
        {
          key: 'hours',
          label: 'New lifetime',
          kind: 'segments',
          when: { key: 'action', values: ['Change expiration'] },
          options: [
            { value: '8', label: '8 h' },
            { value: '24', label: '24 h' },
            { value: '168', label: '7 days' },
            { value: '0', label: 'Permanent' },
          ],
        },
      ],
      initial: { action: actionsList[0], hours: '8' },
      submit: 'Continue',
    });
    const action = selection?.action;
    if (!this.agents.includes(choice.agent)) return;
    if (action === 'Revoke credential') {
      if (
        await this.sidebar.confirm(
          'Revoke ' + choice.agent.name + '?',
          'This invalidates its credential, cancels pending requests and stops tracked jobs.',
          'Revoke',
        )
      )
        await this.revoke(choice.agent);
    } else if (action === 'Rotate credential') {
      await this.rotateAgent(choice.agent);
    } else if (action === 'Change expiration') {
      const picked = selection ? { hours: Number(selection.hours) } : undefined;
      if (picked && this.agents.includes(choice.agent)) {
        choice.agent.expires =
          picked.hours === 0 ? NEVER_EXPIRES : Date.now() + picked.hours * 3600000;
        this.scheduleExpiry(choice.agent);
        this.gateway?.refreshExpiry(choice.agent);
        await this.saveAgents();
        this.notice = 'Updated credential expiration.';
        this.render();
      }
    } else if (action === 'Pause agent' || action === 'Resume agent') {
      await this.setPaused(choice.agent, action === 'Pause agent');
    } else if (action === 'Individual operation permissions') {
      await this.operationPermissions(choice.agent);
    } else if (action === 'Workspace permissions') {
      const agent = choice.agent;
      const router = this.router;
      const root = await this.chooseAgentRoot(agent, true);
      if (!root || !router || this.router !== router || !this.agents.includes(agent)) return;
      const grant = agent.workspaces?.[root.id];
      const current = grant?.rules || this.rules;
      const allowed = { key: 'access', values: ['allow'] };
      const fields: Field[] = [
        {
          key: 'access',
          label: 'Workspace access',
          kind: 'segments',
          options: [
            { value: 'allow', label: 'Authorized' },
            { value: 'block', label: 'Blocked' },
          ],
        },
        {
          key: 'preset',
          label: 'Permission preset',
          kind: 'segments',
          when: allowed,
          options: [
            ...Object.entries(presets).map(([value, rules]) => ({
              value,
              label: value,
              apply: { ...rules },
            })),
            { value: 'Custom', label: 'Custom' },
          ],
        },
        ...groups.map((g) => ({
          key: g,
          label: labels[g],
          kind: 'segments' as const,
          when: allowed,
          options: [
            { value: 'allow', label: 'Allow' },
            { value: 'ask', label: 'Ask' },
            { value: 'block', label: 'Deny' },
          ],
        })),
      ];
      const matching =
        Object.keys(presets).find((name) =>
          groups.every((g) => presets[name as Preset][g] === current[g]),
        ) || 'Custom';
      const result = await this.sidebar.ask({
        title: 'Workspace permissions',
        description:
          agent.name +
          ' · ' +
          root.name +
          '. Existing operation overrides are preserved; hard blocks and shell policy still apply.',
        fields,
        initial: { access: grant ? 'allow' : 'block', preset: matching, ...current },
        submit: 'Save access',
      });
      // Never apply a stale form after root removal, credential revocation or another grant change.
      if (
        !result ||
        this.router !== router ||
        !router.all().includes(root) ||
        !this.agents.includes(agent) ||
        agent.workspaces?.[root.id] !== grant
      )
        return;
      if (result.access === 'block') {
        delete agent.workspaces?.[root.id];
      } else {
        const rules = Object.fromEntries(groups.map((g) => [g, result[g]])) as Rules;
        agent.workspaces ??= {};
        agent.workspaces[root.id] = {
          ...router.grants([root.id], rules)[root.id],
          overrides: grant?.overrides,
        };
      }
      this.gateway?.cancelOwner(agent.id);
      router.clearOwner(agent, root.id);
      await this.saveAgents();
      this.notice = 'Workspace access saved.';
      this.render();
    }
  }

  private async chooseAgentRoot(agent: Agent, all = false) {
    const roots = (this.router?.all() || []).filter(
      (r) => all || Object.hasOwn(agent.workspaces || {}, r.id),
    );
    if (roots.length === 1) return roots[0];
    if (!roots.length) throw Error('No available workspaces');
    const result = await this.sidebar.ask({
      title: 'Agent workspace',
      description: agent.name,
      fields: [
        {
          key: 'root',
          label: 'Workspace',
          kind: 'choice',
          options: roots.map((root) => ({
            value: root.id,
            label: root.name,
            description: Object.hasOwn(agent.workspaces || {}, root.id) ? 'Authorized' : 'Blocked',
          })),
        },
      ],
      initial: { root: roots[0].id },
      submit: 'Continue',
    });
    return roots.find((root) => root.id === result?.root);
  }
  /** Save overrides only if the agent, root and original grant remain current. */
  private async operationPermissions(agent: Agent) {
    const root = await this.chooseAgentRoot(agent);
    if (!root) return;
    const grant = agent.workspaces?.[root.id];
    if (!grant) return;
    const ops = this.router?.catalog(root.id) || [];
    const options = ['inherit', 'allow', 'ask', 'block'].map((value) => ({
      value,
      label:
        value === 'inherit'
          ? 'Inherit group'
          : value === 'allow'
            ? 'Allow'
            : value === 'ask'
              ? 'Ask approval'
              : 'Block',
    }));
    const fields: Field[] = ops.map((op) => ({
      key: op.id,
      label: op.id,
      description:
        'Group: ' +
        grant.rules[op.group] +
        (op.id === 'command.shell' ? ' · Shell policy: ' + this.shellPermission : '') +
        (op.forceAsk ? ' · Mandatory approval' : '') +
        (grant.rules[op.group] === 'block' ? ' · Hard blocked by group' : ''),
      kind: 'segments',
      options,
    }));
    const result = await this.sidebar.ask({
      title: 'Operation permissions',
      description:
        agent.name +
        ' · ' +
        root.name +
        ' — blocked groups and mandatory approvals take precedence.',
      filterFields: true,
      fields,
      initial: Object.fromEntries(ops.map((op) => [op.id, grant.overrides?.[op.id] || 'inherit'])),
      submit: 'Save operation rules',
    });
    if (
      !result ||
      !this.agents.includes(agent) ||
      agent.workspaces?.[root.id] !== grant ||
      !this.router?.all().includes(root)
    )
      return;
    const overrides: Record<string, Decision> = {};
    for (const op of ops) {
      const rule = result[op.id];
      if (rule !== 'inherit') overrides[op.id] = rule as Decision;
    }
    agent.workspaces[root.id] = { generation: grant.generation, rules: grant.rules, overrides };
    this.gateway?.cancelOwner(agent.id);
    this.router?.clearOwner(agent, root.id);
    await this.saveAgents();
    this.notice = 'Operation permissions saved.';
    this.render();
  }
  async foldersChanged(event: vscode.WorkspaceFoldersChangeEvent) {
    if (this.busy || this.joined) {
      if (event.removed.length) await this.disconnect();
      return;
    }
    const router = this.router;
    if (!router) return;
    const removed = new Set<string>();
    for (const folder of event.removed.filter((f) => f.uri.scheme === 'file')) {
      removed.add(rootId(folder.uri.fsPath));
      try {
        removed.add(rootId((await Workspace.open(folder.uri.fsPath)).root));
      } catch {
        if (this.router === router) await this.disconnect();
        return;
      }
    }
    if (this.router !== router) return;
    for (const root of router.all())
      if (root.kind === 'editor' && removed.has(root.id)) this.removeRoot(root.id);
    if (!router.all().length) await this.disconnect();
    else this.render();
  }
  async disconnect(preserveRecovery = false) {
    if (!preserveRecovery) {
      this.reconnectAbort?.abort();
      this.reconnectAbort = undefined;
      this.recoveryPlan = undefined;
    }
    if (this.shutdown) return this.shutdown;
    const stopping = this.closeGateway(preserveRecovery);
    this.shutdown = stopping;
    this.render();
    try {
      await stopping;
    } finally {
      if (this.shutdown === stopping) this.shutdown = undefined;
      this.render();
    }
  }
  /** Cancel work and await tunnel, HTTP, peer and job cleanup. Saved digests survive disconnect. */
  private async closeGateway(preserveRecovery = false) {
    if (!preserveRecovery) {
      this.reconnectAbort?.abort();
      this.reconnectAbort = undefined;
      this.recoveryPlan = undefined;
    }
    this.stopHealthMonitor();
    this.connection.stop();
    if (this.approvalTimer) clearTimeout(this.approvalTimer);
    this.approvalTimer = undefined;
    this.approvals.clear();
    this.sidebar.cancel();
    this.attempt?.abort();
    const joined = this.joined;
    this.joined = undefined;
    this.joinedNames = [];
    joined?.close();
    const coordinator = this.coordinator;
    this.coordinator = undefined;
    if (this.oauth) {
      this.oauthState = this.oauth.snapshot();
      this.oauth.close();
      this.oauth = undefined;
    }
    this.endpoint = '';
    // Pending approvals and unused authorization codes must not survive shutdown.
    const completed = new Set(this.oauthState?.sessions.map((s) => s.agent.id) || []);
    for (const a of this.agents.filter((a) => a.authSource === 'oauth' && !completed.has(a.id)))
      this.revoke(a);
    const persisted = this.saveAgents().catch(() => {
      this.log.appendLine('Credential state could not be saved during shutdown.');
    });
    this.router?.clear();
    this.router = undefined;
    const stoppingJobs = this.jobs.stopAll();
    const gateway = this.gateway;
    this.gateway = undefined;
    await Promise.all([
      this.tunnel.stop(),
      gateway?.stop(),
      coordinator?.close(),
      stoppingJobs,
      persisted,
    ]);
    await this.oauthVault?.flush();
    if (this.jobs.running)
      throw Error('Previous jobs are still stopping; reconnect only after they exit.');
    this.render();
  }
  async dispose() {
    for (const timer of this.expiryTimers.values()) clearTimeout(timer);
    this.expiryTimers.clear();
    await this.disconnect();
  }
}
function validateHttps(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw Error('Enter a plain HTTPS hostname');
}
let controller: Controller | undefined;
export async function activate(context: vscode.ExtensionContext) {
  controller = new Controller(context);
  await controller.initializeOAuth();
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('devbridge.connection', controller.sidebar),
    vscode.commands.registerCommand('devbridge.connect', () => controller?.connect()),
    vscode.commands.registerCommand('devbridge.disconnect', () => controller?.disconnect()),
    vscode.commands.registerCommand('devbridge.restart', () => controller?.restart()),
    vscode.commands.registerCommand('devbridge.permissions', () => controller?.permissions()),
    vscode.commands.registerCommand('devbridge.agents', () => controller?.manageAgents()),
    vscode.commands.registerCommand('devbridge.workspaces', () => controller?.manageWorkspaces()),
    vscode.commands.registerCommand('devbridge.shareGateway', () => controller?.shareGateway()),
    vscode.commands.registerCommand('devbridge.joinGateway', () => controller?.joinGateway()),
    vscode.workspace.onDidChangeWorkspaceFolders((event) => {
      void controller?.foldersChanged(event);
    }),
  );
}
export async function deactivate() {
  await controller?.dispose();
}
