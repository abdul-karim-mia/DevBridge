/** Coordinates local UI, trusted workspace grants, gateway lifecycle and persisted credential digests. Remote operations never mutate these settings directly. */
import * as vscode from 'vscode';
import {
  automationOperations,
  permittedUpstreamTool,
  computerGrantProvider,
  deviceGrantMatches,
  cuaGrantBlocked,
} from './core/automation/device-policy';
import type { AutomationManager } from './core/automation/manager';
import { cuaEnabled, cuaMacPreview } from './core/automation/cua-contract';
import * as p from 'node:path';
import * as fs from 'node:fs/promises';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import {
  applyPatch,
  presetPatch,
  targets,
  validatePatch,
  type AccessModel,
  type AccessPatch,
} from './core/access-model';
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
  serializePersistedAgent,
  presets,
  permissionPresets,
  presetName,
  agentPresets,
  Preset,
  Rules,
  redact,
} from './policy';
import { Workspace } from './workspace';
import { shouldDisconnectWhenNoWorkspaces, WorkspaceAdditions } from './core/workspace-additions';
import {
  describeWorkspaceRoot,
  parseWorkspaceRoots,
  reopenWorkspaceRoot,
  type SavedWorkspaceRoot,
} from './core/workspace-roots';
import { Jobs } from './jobs';
import { Registry, Host } from './registry';
import {
  editorServices,
  rejectDirty,
  registerEditPreview,
  previewableEdits,
  showEditPreview,
  showPreparedPreview,
} from './editor';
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
  windowPairingCode,
  type WindowPairing,
} from './ipc';
import { z } from 'zod';
import { Sidebar } from './ui/sidebar';
import { Action, TargetAction, Field, Summary } from './ui/protocol';
import { ConnectionState, gatewayStatus } from './core/connection-state';
import { ActivityManager } from './core/activity';
import { AvatarCache, pngData } from './core/avatar-cache';
import {
  clientKinds,
  clientNames,
  manualIdentity,
  oauthIdentity,
  mergeClientInfo,
  parseIdentity,
} from './core/agent-identity';
import { createNotice, visibleNotice, type Notice, type NoticeTone } from './core/notifications';
import { ProjectMemory, migrateProject } from './core/project-memory';
import { executionEnvironment, type EnvironmentMode } from './core/environment';
import { SavedAudit } from './core/saved-audit';
import { ApprovalManager, formatApprovalDetail, type ApprovalDecision } from './core/approvals';
import { credentialText, rotateDigest, type CredentialFormat } from './core/credential-format';
import { diagnosticsFilter } from './core/diagnostics-filter';
import { currentTask } from './core/request-task';
import {
  setupLinks,
  clientLink,
  connectionMethods,
  methodGuide,
  methodLabels,
  type SetupLink,
  type Method,
} from './core/setup-guide';
import {
  OAuthServer,
  webClients,
  parseOAuthState,
  type ClientProfile,
  type Registration,
  type OAuthState,
} from './core/oauth';
import { OAuthVault, mergeOAuthStates } from './core/oauth-vault';
import {
  RecoveryBudget,
  RecoveryPlan,
  sameSet,
  remoteConsentKey,
  hasRemoteConsent,
  startupFolderScope,
} from './core/recovery';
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
const WINDOW_PAIRING_SECRET = 'devbridge.windowPairing.v1';

class Controller {
  readonly sidebar: Sidebar;
  private notification?: Notice;
  private set notice(message: string) {
    this.notification = message ? createNotice('success', message, undefined, 6500) : undefined;
  }
  private notify(tone: NoticeTone, title: string, message?: string, durationMs?: number) {
    this.notification = createNotice(tone, title, message, durationMs);
  }
  private error = '';
  private recovery: Summary['recovery'];
  private customAvatar(id: string) {
    const raw = this.context.globalState.get<Record<string, string>>('customAgentAvatars', {});
    const data = raw?.[id];
    return typeof data === 'string' &&
      data.length <= 44022 &&
      data.startsWith('data:image/png;base64,') &&
      pngData(Buffer.from(data.slice(22), 'base64')) === data
      ? data
      : undefined;
  }
  private async importAgentAvatar(agent: Agent) {
    const files = await vscode.window.showOpenDialog({
      canSelectMany: false,
      filters: { 'PNG avatar': ['png'] },
    });
    const uri = files?.[0];
    if (
      !uri ||
      uri.scheme !== 'file' ||
      !this.agents.includes(agent) ||
      agent.expires <= Date.now() ||
      !vscode.workspace.isTrusted
    )
      return false;
    const handle = await fs.open(uri.fsPath, 'r');
    let data: string | undefined;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 32768)
        throw Error('Choose a PNG image of at most 32 KB and 512×512 pixels.');
      const buf = Buffer.alloc(32769);
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
      data = pngData(buf.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
    if (!data) throw Error('Unsupported PNG image. Choose a small PNG without embedded metadata.');
    if (!this.agents.includes(agent) || agent.expires <= Date.now() || !vscode.workspace.isTrusted)
      return false;
    const raw = this.context.globalState.get<Record<string, string>>('customAgentAvatars', {});
    const avatars = Object.fromEntries(
      this.agents
        .filter((a) => a.id !== agent.id)
        .map((a) => [a.id, raw?.[a.id]])
        .filter(([, v]) => typeof v === 'string'),
    );
    await this.context.globalState.update('customAgentAvatars', {
      ...avatars,
      [agent.id]: data,
    });
    return true;
  }
  private avatarCache?: AvatarCache;
  private avatarAttempts = new WeakMap<Agent, number>();
  private avatarsEnabled() {
    return (
      vscode.workspace.isTrusted &&
      !vscode.env.remoteName &&
      vscode.workspace.getConfiguration('devbridge').inspect<boolean>('automaticAgentAvatars')
        ?.globalValue !== false
    );
  }
  private getAvatarCache() {
    return (this.avatarCache ||= new AvatarCache(
      this.context.globalState.get('agentAvatarCache'),
      (entries) => this.context.globalState.update('agentAvatarCache', entries),
    ));
  }
  private resolveAgentAvatar(agent: Agent) {
    const active = () =>
      this.avatarsEnabled() &&
      this.agents.includes(agent) &&
      !agent.paused &&
      agent.expires > Date.now();
    if (!active()) return;
    const last = this.avatarAttempts.get(agent);
    if (last !== undefined && Date.now() - last < 600000) return;
    this.avatarAttempts.set(agent, Date.now());
    const before = JSON.stringify(agent.identity);
    void this.getAvatarCache()
      .resolve(agent.identity, () => active() && before === JSON.stringify(agent.identity))
      .then((data) => {
        if (data && active() && before === JSON.stringify(agent.identity)) this.render();
      })
      .catch(() => {});
  }
  private gateway?: Gateway;
  private automation?: AutomationManager;
  private automationSetup?: { engine: 'browser' | 'computer'; agentId: string };
  private oauth?: OAuthServer;
  private oauthState?: OAuthState;
  private oauthVault?: OAuthVault;
  private legacyOAuthVault?: OAuthVault;
  private oauthProfiles = new Map<string, { vault: OAuthVault; state: OAuthState }>();
  private oauthStorageFailed = false;
  private router?: WorkspaceRouter;
  private editorFolderRoots = new Map<string, string>();
  private localRoots = new Map<string, SavedWorkspaceRoot>();
  private rootSaveTail: Promise<void> = Promise.resolve();
  private workspaceConsent?: AbortController;
  private workspacePromptScheduled = false;
  private workspaceAdditions = new WorkspaceAdditions<vscode.WorkspaceFolder>((folder) =>
    folder.uri.toString(),
  );
  private approvalLock = new Locks();
  private connection = new ConnectionState();
  private activityManager = new ActivityManager(() => {
    this.sidebar?.activity();
    this.updateStatusBar();
  });
  private approvalTimer?: ReturnType<typeof setTimeout>;
  private presentingApproval = false;
  private approvals = new ApprovalManager(() => this.scheduleApproval());
  private healthTimer?: ReturnType<typeof setTimeout>;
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
  private jobs = new Jobs(
    4,
    () => {
      const config = vscode.workspace.getConfiguration('devbridge');
      return executionEnvironment(
        config.inspect<EnvironmentMode>('executionEnvironment')?.globalValue || 'inherited',
        config.inspect<string[]>('executionEnvironmentVariables')?.globalValue || [],
      );
    },
    (job) => {
      this.router?.collaborationSettled();
      this.sidebar?.activity();
      this.updateStatusBar();
      if (
        !this.endpoint ||
        this.shutdown ||
        vscode.workspace.getConfiguration('devbridge').inspect<boolean>('notifyJobs')
          ?.globalValue === false
      )
        return;
      const purpose = job.taskLabel || 'Managed process';
      if (job.state === 'failed')
        void vscode.window
          .showWarningMessage(
            'DevBridge process failed: ' + purpose + ' (exit ' + (job.exitCode ?? 'unknown') + ')',
            'View Activity',
          )
          .then((choice) => {
            if (choice) return this.sidebar.navigate('Activity');
          });
      else if (job.state === 'done' && job.duration >= 30000)
        void vscode.window
          .showInformationMessage('DevBridge process completed: ' + purpose, 'View Activity')
          .then((choice) => {
            if (choice) return this.sidebar.navigate('Activity');
          });
    },
  );
  private savedAudit: SavedAudit;
  private statusBar = vscode.window.createStatusBarItem(
    'devbridge.gateway',
    vscode.StatusBarAlignment.Right,
    20,
  );
  private quickActionsBar = vscode.window.createStatusBarItem(
    'devbridge.quickActions',
    vscode.StatusBarAlignment.Right,
    19,
  );
  private projectStores = new Map<string, ProjectMemory>();
  private projectMemory(id: string) {
    let store = this.projectStores.get(id);
    if (!store) {
      const key = 'projectMemory:' + id;
      store = new ProjectMemory(
        () =>
          migrateProject(
            this.context.workspaceState.get(key),
            this.context.workspaceState.get<string>('projectNotes:' + id, ''),
          ),
        async (value) => {
          await this.context.workspaceState.update(key, value);
          const legacyKey = 'projectNotes:' + id;
          if (this.context.workspaceState.get(legacyKey) !== undefined) {
            try {
              await this.context.workspaceState.update(legacyKey, undefined);
            } catch {
              this.log.appendLine(
                'Legacy project notes migration cleanup failed; structured memory remains authoritative.',
              );
            }
          }
          this.sidebar?.activity();
        },
      );
      this.projectStores.set(id, store);
    }
    return store;
  }
  private agents: Agent[] = [];
  private expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private endpoint = '';
  private busy = false;
  private attempt?: AbortController;
  private rules: Rules;
  private defaultOverrides: Record<string, Decision> = {};
  private defaultToolRules: Record<string, Decision> = {};
  private defaultReviewAllows: string[] = [];
  private permissionCatalog = Registry.templateCatalog();
  private shellPermission: Decision = 'ask';
  private preset: string;
  private provider: Provider;
  private activity: string[] = [];
  private log = vscode.window.createOutputChannel('DevBridge');
  constructor(private context: vscode.ExtensionContext) {
    this.savedAudit = new SavedAudit(
      context.workspaceState.get('savedAudit', []),
      async (entries) => {
        await context.workspaceState.update('savedAudit', entries);
      },
      () => this.log.appendLine('Persistent audit could not be saved.'),
    );
    this.statusBar.name = 'DevBridge Gateway';
    this.preset = context.globalState.get<string>('preset', 'Developer');
    if (this.preset === 'Observer') this.preset = 'Safe';
    if (this.preset === 'Autonomous') this.preset = 'Custom';
    const savedRules = context.globalState.get<Partial<Rules>>('rules', {});
    this.rules = Object.fromEntries(
      groups.map((g) => [
        g,
        ['allow', 'ask', 'block'].includes(savedRules?.[g] || '')
          ? savedRules[g]
          : presets.Developer[g],
      ]),
    ) as Rules;
    const saved = context.globalState.get<Record<string, Decision>>(
      'defaultOperationOverrides',
      {},
    );
    this.defaultOverrides = Object.fromEntries(
      this.permissionCatalog
        .filter((o) => ['allow', 'ask', 'block'].includes(saved?.[o.id]))
        .map((o) => [o.id, saved[o.id]]),
    );
    const storedProvider = context.globalState.get<Provider>('provider', 'Localhost');
    this.provider = [
      'Localhost',
      'ngrok',
      'Cloudflare Quick Tunnel',
      'Cloudflare Named Tunnel',
    ].includes(storedProvider)
      ? storedProvider
      : 'Localhost';
    const savedTools = context.globalState.get<Record<string, Decision>>('defaultToolRules', {});
    this.defaultToolRules = Object.fromEntries(
      [...new Set(this.permissionCatalog.map((o) => o.tool))]
        .filter((tool) => ['allow', 'ask', 'block'].includes(savedTools?.[tool]))
        .map((tool) => [tool, savedTools[tool]]),
    );
    const savedReviews = context.globalState.get<unknown>('defaultReviewAllows', []);
    const reviewIds = new Set(Array.isArray(savedReviews) ? savedReviews : []);
    this.defaultReviewAllows = this.permissionCatalog
      .filter((o) => reviewIds.has(o.id))
      .map((o) => o.id);
    this.loadPersistedAgents();
    const shell = context.globalState.get<string>('shellPermission', 'ask');
    this.shellPermission = shell === 'allow' || shell === 'block' ? shell : 'ask';
    this.activityManager.setCapture(
      context.globalState.get<boolean>('captureToolDetails', false) === true,
    );
    this.sidebar = new Sidebar(
      context,
      (includeProjects) => this.snapshot(includeProjects),
      (action) => this.dispatch(action),
      (message) => {
        this.error = redact(message);
        this.render();
      },
      (action, id) => this.dispatchTarget(action, id),
      (kind, id) =>
        kind === 'trace' ? this.activityManager.detail(Number(id)) : this.jobs.localLog(String(id)),
      (revision, scope, root, patch) => this.saveAccess(revision, scope, root, patch),
      () => {
        if (this.router) this.promptPendingWorkspaces(this.router);
      },
      () => {
        void this.initializeLocalProjects();
      },
    );
    this.quickActionsBar.name = 'DevBridge Quick Actions';
    this.quickActionsBar.text = '$(ellipsis)';
    this.quickActionsBar.tooltip = 'DevBridge quick actions';
    this.quickActionsBar.command = 'devbridge.quickActions';
    this.quickActionsBar.accessibilityInformation = {
      label: 'DevBridge quick actions',
      role: 'button',
    };
    this.quickActionsBar.show();
    context.subscriptions.push(this.log, this.sidebar, this.statusBar, this.quickActionsBar);
    this.updateStatusBar();
    this.statusBar.show();
  }
  /** Restore validated credential digests and grants, discarding invalid or expired entries. */
  private loadPersistedAgents() {
    const saved = this.context.globalState.get<unknown>('persistedAgents', []);
    this.agents = parsePersistedAgents(saved);
    for (const agent of this.agents) this.scheduleExpiry(agent);
    if (Array.isArray(saved) && this.agents.length !== saved.length) void this.saveAgents();
  }
  private oauthProfileBlockedKey(resource: string) {
    return 'oauthStorageBlocked:' + createHash('sha256').update(resource).digest('hex');
  }
  private oauthProfileVault(resource: string) {
    return new OAuthVault(
      this.context.secrets,
      this.context.globalStorageUri.toString() + '\0' + resource,
      async () => {
        await this.context.globalState.update(this.oauthProfileBlockedKey(resource), true);
      },
    );
  }
  private async saveOAuthResources() {
    await this.context.globalState.update(
      'oauthResources',
      [...this.oauthProfiles.keys()].slice(-32),
    );
  }
  private async migrateOAuthProfile(sourceVault: OAuthVault, sourceState: OAuthState) {
    const vault = this.oauthProfileVault(sourceState.resource);
    const existing = this.oauthProfiles.get(sourceState.resource)?.state || (await vault.load());
    const state = mergeOAuthStates(existing, sourceState) || sourceState;
    await vault.write(state);
    this.oauthProfiles.set(sourceState.resource, { vault, state });
    await this.saveOAuthResources();
    await sourceVault.flush();
    if (sourceVault.key !== vault.key) await this.context.secrets.delete(sourceVault.key);
    this.log.appendLine('Migrated an OAuth profile into its extension-wide resource vault.');
  }
  /** Load all saved public-resource profiles; activate only the matching one per gateway. */
  async initializeOAuth() {
    for (const agent of this.agents.filter((item) => item.authSource === 'oauth')) {
      clearTimeout(this.expiryTimers.get(agent.id));
      this.expiryTimers.delete(agent.id);
    }
    this.agents = this.agents.filter((agent) => agent.authSource !== 'oauth');
    this.oauthState = undefined;
    this.oauthVault = undefined;
    this.oauthProfiles.clear();
    const previousSharedVault = new OAuthVault(
      this.context.secrets,
      this.context.globalStorageUri.toString(),
      async () => {
        await this.context.globalState.update('oauthStorageBlocked', true);
      },
    );
    const legacyVault = this.context.storageUri
      ? new OAuthVault(this.context.secrets, this.context.storageUri.toString(), async () => {
          await this.context.workspaceState.update('oauthStorageBlocked', true);
        })
      : undefined;
    this.legacyOAuthVault = legacyVault;
    try {
      const rawResources = this.context.globalState.get<unknown>('oauthResources', []);
      let resources = Array.isArray(rawResources)
        ? [
            ...new Set(
              rawResources.filter((value): value is string => {
                try {
                  parseOAuthState({ version: 1, resource: value, sessions: [] });
                  return true;
                } catch {
                  return false;
                }
              }),
            ),
          ].slice(0, 32)
        : [];
      const blockedResources = new Set<string>();
      if (this.context.globalState.get('oauthStorageBlocked', false)) {
        await this.context.secrets.delete(previousSharedVault.key);
        for (const resource of resources) {
          await this.context.secrets.delete(this.oauthProfileVault(resource).key);
          await this.context.globalState.update(this.oauthProfileBlockedKey(resource), false);
          blockedResources.add(resource);
        }
        resources = [];
        if (legacyVault) await this.context.secrets.delete(legacyVault.key);
        await this.context.workspaceState.update('oauthStorageBlocked', false);
        await this.context.globalState.update('oauthResources', []);
        await this.context.globalState.update('oauthStorageBlocked', false);
      }
      if (this.context.workspaceState.get('oauthStorageBlocked', false)) {
        if (legacyVault) await this.context.secrets.delete(legacyVault.key);
        await this.context.workspaceState.update('oauthStorageBlocked', false);
      }
      for (const resource of resources) {
        const vault = this.oauthProfileVault(resource);
        if (this.context.globalState.get(this.oauthProfileBlockedKey(resource), false)) {
          await this.context.secrets.delete(vault.key);
          await this.context.globalState.update(this.oauthProfileBlockedKey(resource), false);
          blockedResources.add(resource);
          continue;
        }
        const state = await vault.load();
        if (state) this.oauthProfiles.set(resource, { vault, state });
      }
      const previousSharedState = await previousSharedVault.load();
      if (previousSharedState) {
        if (blockedResources.has(previousSharedState.resource))
          await this.context.secrets.delete(previousSharedVault.key);
        else await this.migrateOAuthProfile(previousSharedVault, previousSharedState);
      }
      const legacyState = await legacyVault?.load();
      if (legacyState) {
        if (blockedResources.has(legacyState.resource))
          await this.context.secrets.delete(legacyVault!.key);
        else await this.migrateOAuthProfile(legacyVault!, legacyState);
      }
      await this.saveOAuthResources();
    } catch {
      this.oauthStorageFailed = true;
      this.oauthProfiles.clear();
      this.error = 'Saved OAuth state is unavailable. Static tokens remain available.';
      this.log.appendLine(this.error);
    }
  }
  private async activateOAuthProfile(resource: string) {
    for (const agent of this.agents.filter((item) => item.authSource === 'oauth')) {
      clearTimeout(this.expiryTimers.get(agent.id));
      this.expiryTimers.delete(agent.id);
      this.approvals.cancelAgent(agent.id);
      this.gateway?.cancelOwner(agent.id);
    }
    this.agents = this.agents.filter((agent) => agent.authSource !== 'oauth');
    const existing = this.oauthProfiles.get(resource);
    const vault = existing?.vault || this.oauthProfileVault(resource);
    if (this.context.globalState.get(this.oauthProfileBlockedKey(resource), false)) {
      await this.context.secrets.delete(vault.key);
      await this.context.globalState.update(this.oauthProfileBlockedKey(resource), false);
      this.oauthProfiles.delete(resource);
    }
    const state = this.oauthProfiles.get(resource)?.state ||
      (await vault.load()) || { version: 1 as const, resource, sessions: [] };
    if (state.resource !== resource) throw Error('Saved OAuth resource does not match the gateway');
    this.oauthVault = vault;
    this.oauthState = state;
    this.oauthProfiles.set(resource, { vault, state });
    await this.saveOAuthResources();
    for (const session of state.sessions) {
      if (this.agents.some((agent) => agent.id === session.agent.id)) continue;
      this.agents.push(session.agent);
      this.scheduleExpiry(session.agent);
    }
  }
  private deactivateOAuthProfile() {
    for (const agent of this.agents.filter((item) => item.authSource === 'oauth')) {
      clearTimeout(this.expiryTimers.get(agent.id));
      this.expiryTimers.delete(agent.id);
      this.approvals.cancelAgent(agent.id);
      this.gateway?.cancelOwner(agent.id);
    }
    this.agents = this.agents.filter((agent) => agent.authSource !== 'oauth');
    this.oauthState = undefined;
    this.oauthVault = undefined;
  }
  private async storeOAuth(state: OAuthState) {
    if (!this.oauthVault || this.oauthStorageFailed)
      throw Error('OAuth secure storage unavailable');
    this.oauthState = state;
    try {
      await this.oauthVault.write(state);
      this.oauthProfiles.set(state.resource, {
        vault: this.oauthVault,
        state: structuredClone(state),
      });
      await this.saveOAuthResources();
    } catch {
      this.oauthProfiles.delete(state.resource);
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
  private agentSaveTail: Promise<void> = Promise.resolve();
  private saveAgents() {
    const work = this.agentSaveTail.then(() => this.persistAgents());
    this.agentSaveTail = work.catch(() => {});
    return work;
  }
  private async persistAgents() {
    const staticSave = this.context.globalState.update(
      'persistedAgents',
      structuredClone(
        this.agents
          .filter(
            (a) =>
              a.authSource !== 'oauth' &&
              a.expires > Date.now() &&
              a.workspaces &&
              Object.keys(a.workspaces).length > 0,
          )
          .map(serializePersistedAgent),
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
      setTimeout(() => {
        void this.revoke(agent).catch(() => {});
      }, remaining),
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
  private openEditorPaths() {
    return (vscode.workspace.workspaceFolders || [])
      .filter((f) => f.uri.scheme === 'file')
      .map((f) => f.uri.fsPath);
  }
  /** Persist local registrations separately from credentials; peer windows must rejoin explicitly. */
  private saveWorkspaceRoots(updateConsent: boolean) {
    const roots = [...this.localRoots.values()];
    const open = this.openEditorPaths();
    const config = this.remoteConsentConfiguration();
    const work = this.rootSaveTail.then(async () => {
      const state = this.context.workspaceState;
      const previous = parseWorkspaceRoots(state.get('savedWorkspaceRoots'));
      const oldKey = previous?.length
        ? remoteConsentKey(
            config,
            previous.map((r) => r.id),
          )
        : undefined;
      const newKey = roots.length
        ? remoteConsentKey(
            config,
            roots.map((r) => r.id),
          )
        : undefined;
      const remembered =
        updateConsent && oldKey && hasRemoteConsent(state.get('remoteAccessConsent'), oldKey);
      const startup =
        updateConsent && oldKey && hasRemoteConsent(state.get('startupConsent'), oldKey);
      await state.update('savedWorkspaceRoots', { version: 1, roots });
      const sameConfig = () =>
        JSON.stringify(config) === JSON.stringify(this.remoteConsentConfiguration());
      if (remembered && sameConfig() && hasRemoteConsent(state.get('remoteAccessConsent'), oldKey!))
        await state.update('remoteAccessConsent', newKey);
      if (
        startup &&
        sameConfig() &&
        hasRemoteConsent(state.get('startupConsent'), oldKey!) &&
        (this.provider === 'Localhost' ||
          (remembered && !!newKey && hasRemoteConsent(state.get('remoteAccessConsent'), newKey)))
      ) {
        await state.update(
          'startupFolders',
          roots.filter((r) => r.kind === 'editor').map((r) => r.path),
        );
        await state.update('startupOpenFolders', open);
        await state.update('startupConsent', newKey);
      }
    });
    this.rootSaveTail = work.catch(async () => {
      await Promise.resolve(this.context.workspaceState.update('startupConsent', undefined)).catch(
        () => {},
      );
      await Promise.resolve(
        this.context.workspaceState.update('remoteAccessConsent', undefined),
      ).catch(() => {});
    });
    return work;
  }
  private forgetSavedRoot(id: string) {
    for (const agent of this.agents) {
      if (!Object.hasOwn(agent.workspaces || {}, id)) continue;
      delete agent.workspaces![id];
      agent.deviceGrants = {};
    }
    this.rotateRootGeneration(id);
  }
  private refreshRecoveryRoots(router: WorkspaceRouter) {
    if (!this.recoveryPlan) return;
    if (router.all().some((r) => r.kind === 'peer')) {
      this.recoveryPlan = undefined;
      return;
    }
    this.recoveryPlan = {
      ...this.recoveryPlan,
      folders: [...this.localRoots.values()].filter((r) => r.kind === 'editor').map((r) => r.path),
      roots: router.all().map((r) => r.id),
    };
  }
  /** Build a local sidebar summary without transmitting raw credentials. */
  private snapshot(includeProjects: boolean): Summary {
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
        identity: a.identity,
        avatarData:
          a.identity?.avatar === 'local'
            ? this.customAvatar(a.id)
            : this.avatarsEnabled()
              ? this.getAvatarCache().get(a.identity)
              : undefined,
        mode:
          a.authSource === 'direct' ? 'Direct URL' : a.authSource === 'oauth' ? 'OAuth' : 'Bearer',
        expires: a.expires,
        permanent: neverExpires(a),
        paused: !!a.paused,
        turbo: a.turbo === true,
        shellPermission: a.shellPermission,
        turboShell: a.turboShell === true,
        lastSeen: this.activityManager.lastSeen(a.id),
        workStatus: this.router?.workStatus(a),
        roots: Object.keys(a.workspaces || {}).map(
          (id) => roots.find((r) => r.id === id)?.name || 'Saved workspace',
        ),
        available: roots.filter((r) => a.workspaces?.[r.id]?.generation === r.generation).length,
      }));
    return {
      version: String(this.context.extension.packageJSON.version || ''),
      automaticAvatars: config.inspect<boolean>('automaticAgentAvatars')?.globalValue !== false,
      presets: permissionPresets,
      setupComplete: this.context.globalState.get('setupComplete', false),
      savedAuditCount: this.savedAudit.count,
      persistAudit: config.inspect<boolean>('persistAudit')?.globalValue === true,
      projectLoading:
        includeProjects &&
        !this.router &&
        vscode.workspace.isTrusted &&
        !this.joined &&
        !this.projectReady,
      projects: (includeProjects && vscode.workspace.isTrusted && !this.joined
        ? this.router
          ? roots
          : this.offlineProjects
        : []
      ).map((r, index, all) => {
        const selected = all.some((x) => x.id === this.projectViewRoot)
          ? r.id === this.projectViewRoot
          : index === 0;
        try {
          const s = this.projectMemory(r.id).read();
          return {
            id: r.id,
            name: r.name,
            generation: r.generation,
            selected,
            revision: s.revision,
            ...(selected
              ? {
                  summary: s.summary,
                  objective: s.objective,
                  handoff: s.handoff,
                  architecture: s.architecture,
                  conventions: s.conventions,
                  knownIssues: s.knownIssues,
                  legacyNotes: s.legacyNotes,
                  tasks: s.tasks,
                  decisions: s.decisions,
                  archivedTasks: s.archivedTasks,
                  archivedDecisions: s.archivedDecisions,
                  history: s.history,
                  rollbackRevisions: s.snapshots.map((v) => v.revision),
                }
              : {}),
            taskCount: s.tasks.length,
            decisionCount: s.decisions.length,
            archivedCount: s.archivedTasks.length + s.archivedDecisions.length,
          };
        } catch {
          return { id: r.id, name: r.name, selected, error: 'Project memory unavailable' };
        }
      }),
      runtime: {
        sessionHours: config.get('sessionHours', 8),
        maxOutputChars: config.get('maxOutputChars', 12000),
        performance: config.get('performance', 'Balanced'),
        autoReconnect: config.get('autoReconnect', false),
        executionEnvironment:
          config.inspect<EnvironmentMode>('executionEnvironment')?.globalValue || 'inherited',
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
      accessModel: this.accessModel(),
      deviceFeatures: {
        browser: this.deviceFeature('browser'),
        computer: this.deviceFeature('computer'),
        supported: !vscode.env.remoteName && !this.joined,
        computerSupported: cuaEnabled && !vscode.env.remoteName && !this.joined,
      },
      automation:
        this.automation && this.endpoint
          ? {
              browser: this.agents.filter((a) => this.automation?.isEnabled('browser', a.id))
                .length,
              computer: this.agents.filter((a) => this.automation?.isEnabled('computer', a.id))
                .length,
              agents: this.agents.map((a) => ({
                id: a.id,
                browser: this.automation!.permission('browser', a.id),
                computer: this.automation!.permission('computer', a.id),
                rules: {
                  browser: this.automation!.permissionRule('browser', a.id),
                  computer: this.automation!.permissionRule('computer', a.id),
                },
                overrides: {
                  browser: this.automation!.overrides('browser', a.id),
                  computer: this.automation!.overrides('computer', a.id),
                },
              })),
              operations: {
                browser: automationOperations('browser'),
                computer: automationOperations('computer'),
              },
              preparing: this.automationSetup,
            }
          : !vscode.env.remoteName && !this.joined
            ? {
                browser: 0,
                computer: 0,
                agents: this.agents.map((a) => {
                  const rule = (engine: 'browser' | 'computer') =>
                    this.deviceFeature(engine) &&
                    deviceGrantMatches(engine, a.deviceGrants?.[engine]) &&
                    !(
                      engine === 'computer' &&
                      cuaEnabled &&
                      cuaGrantBlocked(
                        p.join(this.context.globalStorageUri.fsPath, 'automation'),
                        a.id,
                      )
                    )
                      ? a.deviceGrants?.[engine]?.rule || 'block'
                      : 'block';
                  const effective = (engine: 'browser' | 'computer'): Decision => {
                    const r = rule(engine);
                    return r === 'inherit' ? (a.turbo ? 'allow' : 'ask') : r;
                  };
                  return {
                    id: a.id,
                    browser: effective('browser'),
                    computer: effective('computer'),
                    rules: { browser: rule('browser'), computer: rule('computer') },
                    overrides: {
                      browser: this.deviceFeature('browser')
                        ? a.deviceGrants?.browser?.overrides || {}
                        : {},
                      computer:
                        rule('computer') !== 'block'
                          ? a.deviceGrants?.computer?.overrides || {}
                          : {},
                    },
                  };
                }),
                operations: {
                  browser: automationOperations('browser'),
                  computer: automationOperations('computer'),
                },
              }
            : undefined,
      records: this.activityManager.recent(),
      totalCalls: this.activityManager.totalCalls,
      captureDetails: this.activityManager.capturing,
      shellPermission: this.shellPermission,
      jobCards: this.jobs.snapshot().map((j) => ({
        ...j,
        ownerId: j.owner.split(':')[0],
        owner:
          this.agents.find((a) => j.owner === a.id || j.owner.startsWith(a.id + ':'))?.name ||
          'Agent',
      })),
      rules: { ...this.rules },
      activity: this.activity,
      notice: visibleNotice(this.notification) ? this.notification : undefined,
      pairing: this.oauth?.pairingStatus,
      error: this.error,
      recovery: this.recovery,
    };
  }
  private gatewayStatus() {
    return gatewayStatus({
      phase: this.connection.phase,
      stopping: !!this.shutdown,
      busy: this.busy,
      recovering: !!this.reconnectAbort,
      joined: !!this.joined,
      connected: !!this.endpoint,
    });
  }
  private updateStatusBar() {
    const status = this.gatewayStatus();
    const agents = this.agents.filter((a) => !a.paused && a.expires > Date.now());
    this.statusBar.text = '$(' + status.icon + ') DevBridge: ' + status.label;
    this.statusBar.command = status.action === 'none' ? undefined : 'devbridge.toggleGateway';
    this.statusBar.backgroundColor = status.warning
      ? new vscode.ThemeColor('statusBarItem.warningBackground')
      : undefined;
    this.statusBar.accessibilityInformation = {
      label: 'DevBridge: ' + status.label + '. ' + status.hint,
      role: 'button',
    };
    const details = [
      'DevBridge · ' + status.label,
      status.hint,
      '',
      'Provider: ' + (this.joined ? 'Shared gateway' : this.provider),
      ...(this.joined
        ? []
        : [
            'Enabled credentials: ' + agents.length,
            'Turbo-enabled: ' + agents.filter((a) => a.turbo).length,
            'Active requests: ' + (this.gateway?.stats.active || 0),
          ]),
      ...(!this.joined && this.endpoint
        ? this.activityManager
            .recent()
            .filter((r) => ['queued', 'running', 'awaiting-approval'].includes(r.status))
            .slice(0, 3)
            .map((r) => r.agent + ' — ' + (r.label || r.operation) + ' (' + r.operation + ')')
        : []),
      ...(!this.joined && this.endpoint
        ? this.jobs
            .snapshot()
            .filter((j) => j.state === 'running' || j.state === 'stopping')
            .slice(0, 2)
            .map((j) => 'Process: ' + (j.taskLabel || 'Managed process'))
        : []),
      'Control Center: DevBridge in the Activity Bar',
    ];
    this.statusBar.tooltip = details.join('\n');
  }
  private render() {
    this.updateStatusBar();
    this.sidebar.update();
  }
  /** Local status-bar action. Recheck the current state and reuse the existing lifecycle. */
  async toggleGateway() {
    try {
      switch (this.gatewayStatus().action) {
        case 'connect':
          return await this.dispatch('connect');
        case 'disconnect':
          return await this.dispatch('disconnect');
        case 'controls':
          return await this.sidebar.navigate('Home');
        case 'none':
          return;
      }
    } catch (error) {
      this.error = redact(error instanceof Error ? error.message : String(error));
      this.render();
      void vscode.window.showErrorMessage('DevBridge: ' + this.error);
    }
  }
  async localAction(action: Action) {
    try {
      return await this.dispatch(action);
    } catch (error) {
      this.error = redact(error instanceof Error ? error.message : String(error));
      this.render();
      void vscode.window.showErrorMessage('DevBridge: ' + this.error);
    }
  }
  async quickActions() {
    const items: (vscode.QuickPickItem & { run?: () => unknown })[] = [];
    const add = (label: string, run: () => unknown, description?: string) =>
      items.push({ label, run, description });
    const status = this.gatewayStatus();
    if (status.action !== 'none')
      add(
        '$(plug) ' + status.hint.replace('Click to ', ''),
        () => this.toggleGateway(),
        status.label,
      );
    if (this.endpoint && !this.busy && !this.shutdown && !this.joined) {
      add('$(copy) Copy MCP endpoint', () => this.localAction('copyEndpoint'));
      add('$(person-add) Connect new agent / export configuration', () => this.localAction('add'));
      add('$(debug-restart) Restart gateway', () => this.localAction('restart'));
      add('$(server) Authorize existing local service', () => this.manageLocalServices());
      if (this.automation)
        add('$(device-desktop) Device tool settings', () => this.manageAutomation());
    }
    add('$(shield) Permissions', () => this.permissions());
    add('$(list-tree) Activity', () => this.sidebar.navigate('Activity'));
    add('$(output) Output log', () => this.localAction('output'));
    add('$(gear) Settings', () => this.localAction('settings'));
    if (!this.endpoint && !this.joined && !this.busy && !this.shutdown)
      add('$(trash) Reset workspace / prepare for uninstall', () =>
        this.localAction('resetWorkspace'),
      );
    if (!this.endpoint && !this.joined && !this.busy && !this.shutdown)
      add('$(plug) Connection setup', () => this.localAction('provider'));
    add('$(layout-sidebar-left) Open Control Center', () => this.sidebar.focus());
    const choice = await vscode.window.showQuickPick(items, {
      title: 'DevBridge quick actions',
      matchOnDescription: true,
    });
    if (choice?.run) await choice.run();
  }
  async manageLocalServices() {
    try {
      const router = this.router;
      if (
        !router ||
        !this.endpoint ||
        this.busy ||
        this.joined ||
        this.shutdown ||
        !vscode.workspace.isTrusted
      )
        throw Error('Connect a trusted workspace before authorizing a service');
      const choices = this.agents
        .filter((a) => !a.paused && a.expires > Date.now())
        .flatMap((agent) =>
          router
            .list(agent)
            .map((root) => ({ label: agent.name, description: root.name, agent, root })),
        );
      if (!choices.length) throw Error('Connect an agent with a workspace grant first');
      const choice = await vscode.window.showQuickPick(choices, {
        title: 'Select agent and authorized workspace',
      });
      if (!choice || router !== this.router) return;
      const { root, scoped } = router.resolve(choice.agent, choice.root.id);
      const grants = root.registry.listAuthorizedServers(scoped);
      const action = await vscode.window.showQuickPick(
        [
          { label: 'Authorize an existing local service', id: '' },
          ...grants.map((g) => ({
            label:
              'Revoke ' + g.protocol + '://' + (g.host === '::1' ? '[::1]' : g.host) + ':' + g.port,
            description: 'PID ' + g.pid,
            id: g.id,
          })),
        ],
        { title: 'Local service grants · ' + choice.agent.name },
      );
      if (!action || router !== this.router || !router.isActive(scoped)) return;
      if (action.id) {
        root.registry.revokeServer(scoped, action.id);
        void vscode.window.showInformationMessage('DevBridge: Local service grant revoked.');
        return;
      }
      const answer = await this.sidebar.ask({
        title: 'Authorize existing local development service',
        description:
          'Grant only this agent access to a specific loopback listener in the selected workspace. Verify the PID and port yourself. The service can expose or change local data. Grants expire on disconnect or access changes. TLS validation stays enabled.',
        fields: [
          { key: 'pid', label: 'Listener process ID', kind: 'number', min: 1, max: 4294967295 },
          { key: 'port', label: 'Loopback port', kind: 'number', min: 1, max: 65535 },
          {
            key: 'protocol',
            label: 'Protocol',
            kind: 'segments',
            options: [
              { value: 'http', label: 'HTTP' },
              { value: 'https', label: 'HTTPS' },
            ],
          },
          {
            key: 'consent',
            label: 'Authorize this specific local service for ' + choice.agent.name,
            kind: 'checkbox',
            required: true,
          },
        ],
        initial: { pid: 1, port: 3000, protocol: 'http', consent: false },
        submit: 'Verify & authorize',
      });
      if (!answer || answer.consent !== true || router !== this.router || !router.isActive(scoped))
        return;
      if (answer.protocol !== 'http' && answer.protocol !== 'https')
        throw Error('Invalid protocol');
      await root.registry.authorizeServer(
        scoped,
        Number(answer.pid),
        Number(answer.port),
        answer.protocol,
      );
      if (router !== this.router || !router.isActive(scoped)) return;
      this.notice = 'Existing local service authorized for ' + choice.agent.name + '.';
      this.render();
      void vscode.window.showInformationMessage('DevBridge: Local service authorized.');
    } catch (error) {
      void vscode.window.showErrorMessage(
        'DevBridge: ' + redact(error instanceof Error ? error.message : String(error)),
      );
    }
  }
  private async dispatch(action: Action) {
    if (Object.hasOwn(setupLinks, action)) {
      await vscode.env.openExternal(vscode.Uri.parse(setupLinks[action as SetupLink].url));
      return;
    }
    this.error = '';
    this.notice = '';
    this.recovery = undefined;
    const handlers: Record<Exclude<Action, SetupLink>, () => unknown> = {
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
      projectMemory: () => this.editProject('memory'),
      projectTask: () => this.editProject('task'),
      projectDecision: () => this.editProject('decision'),
      projectArchive: () => this.editProject('archive'),
      savedAudit: () => this.showSavedAudit(),
      resetWorkspace: () => this.resetWorkspace(),
      setupWizard: () => this.setupWizard(),
      openEditor: () => this.sidebar.openEditor(),
      workspaces: () => this.manageWorkspaces(),
      workspaceAddOpen: () => this.manageWorkspace('addOpen'),
      workspaceAddFolder: () => this.manageWorkspace('addFolder'),
      join: () => this.joinGateway(),
      share: () => this.shareGateway(),
      settings: () => this.settings(),
      automation: () => this.manageAutomation(),
      browserEnable: () => this.setDeviceFeature('browser', true),
      browserDisable: () => this.setDeviceFeature('browser', false),
      computerEnable: () => this.setDeviceFeature('computer', true),
      computerDisable: () => this.setDeviceFeature('computer', false),
      automationStop: async () => {
        const manager = this.automation;
        if (!manager) return;
        for (const agent of this.agents) {
          if (!manager.isEnabled('browser', agent.id) && !manager.isEnabled('computer', agent.id))
            continue;
          this.approvals.cancelAgent(agent.id);
          this.gateway?.cancelOwner(agent.id, false);
        }
        await manager.dispose();
        for (const agent of this.agents) agent.deviceGrants = {};
        await this.saveAgents();
        this.notice = 'Device automation stopped and grants revoked.';
        this.render();
      },
      output: () => this.log.show(),
      toggleAvatars: async () => {
        const config = vscode.workspace.getConfiguration('devbridge');
        const enabled = config.inspect<boolean>('automaticAgentAvatars')?.globalValue === false;
        await config.update('automaticAgentAvatars', enabled, vscode.ConfigurationTarget.Global);
        if (enabled)
          for (const agent of this.agents) {
            this.avatarAttempts.delete(agent);
            this.resolveAgentAvatar(agent);
          }
        this.notice = enabled ? 'Automatic avatars enabled.' : 'Automatic remote avatars disabled.';
        this.render();
      },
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
        await this.context.globalState.update('captureToolDetails', enable);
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
    return handlers[action as Exclude<Action, SetupLink>]();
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
        async (title, detail, signal, preview): Promise<ApprovalDecision> => {
          let failure: ApprovalDecision = 'unavailable';
          const result = await this.sidebar.ask(
            {
              kind: 'operation',
              title,
              detail,
              description:
                entry.operation === 'git.push'
                  ? 'Git push sends local commits to the configured upstream. Always allow permits future pushes without another review for this agent and workspace.'
                  : entry.rememberable
                    ? 'Review the request. You can allow it once or save a scoped permission.'
                    : entry.workspace === 'Device'
                      ? 'Review this device action. Automation can access resources outside the workspace.'
                      : 'This operation requires review because of its dependency, effective shell policy or mandatory folder review.',
              fields: [],
              initial: {},
              submit: 'Allow Once',
              cancelLabel: 'Deny',
              danger: true,
              alwaysAllow: entry.rememberable === true,
              previewChanges: !!preview,
            },
            Math.max(0, entry.expires - Date.now()),
            undefined,
            signal,
            undefined,
            preview,
            (reason) => {
              failure = reason === 'denied' ? false : reason;
            },
          );
          if (!result) return failure;
          return result.remember === true && entry.rememberable ? 'always' : true;
        },
      );
    } finally {
      this.presentingApproval = false;
      this.scheduleApproval();
    }
  }

  private accessModel(): AccessModel {
    const live = this.router?.all() || [];
    const operations = this.permissionCatalog;
    const agents = this.agents
      .filter((a) => a.expires > Date.now())
      .map((a) => ({
        id: a.id,
        name: a.name,
        turbo: a.turbo === true,
        shellPermission: a.shellPermission,
        turboShell: a.turboShell === true,
        grants: structuredClone(a.workspaces || {}),
      }));
    const roots: AccessModel['roots'] = live.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind || 'editor',
      generation: r.generation,
      operations: r.registry.catalog(),
    }));
    for (const a of agents)
      for (const id of Object.keys(a.grants))
        if (!roots.some((r) => r.id === id))
          roots.push({
            id,
            name: 'Saved workspace · ' + id.slice(-6),
            generation: undefined,
            operations,
          });
    const model = {
      defaults: {
        rules: { ...this.rules },
        overrides: { ...this.defaultOverrides },
        toolRules: { ...this.defaultToolRules },
        reviewAllows: [...this.defaultReviewAllows],
      },
      shell: this.shellPermission,
      roots,
      agents,
      operations,
    };
    return { ...model, revision: createHash('sha256').update(JSON.stringify(model)).digest('hex') };
  }
  private async saveAccess(revision: string, scope: string, rootId: string, patch: AccessPatch) {
    if (
      this.busy ||
      this.shutdown ||
      this.reconnectAbort ||
      this.joined ||
      !vscode.workspace.isTrusted
    )
      throw Error('Access editor unavailable during connection changes');
    const model = this.accessModel();
    if (model.revision !== revision)
      throw Error('Permissions or workspaces changed. Reset and try again.');
    validatePatch(model, scope, rootId, patch);
    if (
      Object.entries(patch.tools).some(
        ([tool, v]) =>
          v === 'allow' && model.operations.some((o) => o.tool === tool && o.group !== 'read'),
      ) ||
      Object.entries(patch.operations).some(
        ([id, v]) => v === 'allow' && model.operations.some((o) => o.id === id && o.forceAsk),
      ) ||
      Object.values(patch.rules).filter((v) => v === 'allow').length >= 5 ||
      patch.shell === 'allow'
    ) {
      const accepted = await this.sidebar.confirm(
        'Enable unattended permissions?',
        'These changes may allow commands, file edits, Git operations and external actions without individual review. Only allow trusted agents.',
        'Confirm Allow',
        true,
      );
      if (!accepted) throw Error('Permission changes cancelled');
      if (
        this.accessModel().revision !== revision ||
        this.busy ||
        this.shutdown ||
        this.reconnectAbort ||
        this.joined ||
        !vscode.workspace.isTrusted
      )
        throw Error('Permissions or connection changed; reset and retry');
    }
    if (scope === 'defaults') {
      const next = applyPatch(model.defaults, patch, model.operations);
      const shell = patch.shell || this.shellPermission;
      const preset = presetName(next.rules);
      // Changing a template does not mutate existing grants.
      await this.context.globalState.update('rules', next.rules);
      await this.context.globalState.update('defaultOperationOverrides', next.overrides);
      await this.context.globalState.update('defaultToolRules', next.toolRules);
      await this.context.globalState.update('defaultReviewAllows', next.reviewAllows);
      await this.context.globalState.update('preset', preset);
      if (shell !== this.shellPermission) {
        await this.context.globalState.update('shellPermission', shell);
        this.shellPermission = shell;
        for (const a of this.agents) {
          this.approvals.cancelAgent(a.id);
          this.gateway?.cancelOwner(a.id, false);
          this.router?.clearOwner(a);
        }
      }
      this.rules = next.rules;
      this.defaultOverrides = next.overrides;
      this.defaultToolRules = next.toolRules;
      this.defaultReviewAllows = next.reviewAllows;
      this.preset = preset;
    } else {
      const router = this.router;
      // Validate all targets before any mutation. Bulk edits never add roots.
      const planned: { agent: Agent; id: string; grant?: import('./policy').WorkspaceGrant }[] = [];
      for (const t of targets(model, scope, rootId)) {
        const a = this.agents.find((x) => x.id === t.agent)!;
        const current = a.workspaces?.[t.root];
        if (!current || current.generation !== t.grant.generation) throw Error('Grant changed');
        if (patch.access === 'block') {
          if (Object.keys(a.workspaces || {}).length === 1)
            throw Error('Revoke the credential in Agents to remove its final workspace.');
          planned.push({ agent: a, id: t.root });
          continue;
        }
        const live = router?.all().find((r) => r.id === t.root);
        if (patch.access === 'allow' && live?.generation !== current.generation) continue;
        const ops = live?.registry.catalog() || model.operations;
        planned.push({
          agent: a,
          id: t.root,
          grant: { generation: current.generation, ...applyPatch(current, patch, ops) },
        });
      }
      if (patch.access === 'allow' && !planned.length) {
        const a = this.agents.find((x) => x.id === scope);
        const live = router?.all().find((r) => r.id === rootId);
        if (!a || !live?.generation) throw Error('Workspace unavailable');
        const grant = {
          generation: live.generation,
          ...applyPatch(model.defaults, patch, live.registry.catalog()),
        };
        planned.push({ agent: a, id: rootId, grant });
      }
      for (const p of planned) {
        p.agent.workspaces ??= {};
        if (p.grant) p.agent.workspaces[p.id] = p.grant;
        else delete p.agent.workspaces[p.id];
        this.approvals.cancelAgent(p.agent.id);
        this.gateway?.cancelOwner(p.agent.id, !p.grant);
        router?.clearOwner(p.agent, p.id, !!p.grant);
      }
      await this.saveAgents();
    }
    this.notice = 'Access permissions saved.';
    this.render();
  }
  private grantsWithDefaults(router: WorkspaceRouter, ids: string[], rules: Rules) {
    const grants = router.grants(ids, rules);
    for (const id of ids)
      grants[id].overrides = Object.fromEntries(
        router
          .catalog(id)
          .filter((op) => Object.hasOwn(this.defaultOverrides, op.id))
          .map((op) => [op.id, this.defaultOverrides[op.id]]),
      );
    for (const id of ids) {
      grants[id].toolRules = { ...this.defaultToolRules };
      grants[id].reviewAllows = router
        .catalog(id)
        .filter((o) => this.defaultReviewAllows.includes(o.id))
        .map((o) => o.id);
    }
    return grants;
  }
  private async changeExpiration(agent: Agent) {
    const result = await this.sidebar.ask({
      title: 'Change expiration',
      description: agent.name + ' · Set the credential lifetime from now.',
      fields: [
        {
          key: 'hours',
          label: 'Lifetime',
          kind: 'segments',
          options: [
            { value: '8', label: '8 h' },
            { value: '24', label: '24 h' },
            { value: '168', label: '7 days' },
            { value: '0', label: 'Until revoked' },
          ],
        },
      ],
      initial: { hours: '8' },
      submit: 'Save expiration',
    });
    if (!result || !this.agents.includes(agent) || agent.expires <= Date.now()) return;
    const hours = Number(result.hours);
    agent.expires = hours === 0 ? NEVER_EXPIRES : Date.now() + hours * 3600000;
    this.scheduleExpiry(agent);
    this.gateway?.refreshExpiry(agent);
    await this.saveAgents();
    this.notice = 'Updated credential expiration.';
    this.render();
  }

  private async dispatchTarget(action: TargetAction, id: string) {
    if (action.startsWith('project')) return this.projectTarget(action, id);
    if (action === 'workspaceRemoveRoot' || action === 'workspaceDisconnectRoot') {
      const [rootId, revision] = id.split(':');
      const router = this.router;
      if (
        !router ||
        !this.workspaceAdditionActive(router) ||
        this.accessModel().revision !== revision
      )
        throw Error('Workspace changed; refresh and try again.');
      const root = router.all().find((r) => r.id === rootId);
      if (!root) throw Error('Workspace unavailable');
      const peer = action === 'workspaceDisconnectRoot' ? root.peerId : undefined;
      if (action === 'workspaceDisconnectRoot' && !peer) throw Error('Joined window unavailable');
      const affected = peer ? router.all().filter((r) => r.peerId === peer) : [root];
      const names = affected.map((r) => r.name).join(', ');
      if (
        !(await this.sidebar.confirm(
          peer ? 'Disconnect joined window?' : 'Remove workspace?',
          names +
            '\nAgent grants for these workspaces will be revoked. Local files will not be deleted.',
          peer ? 'Disconnect window' : 'Remove workspace',
          true,
        ))
      )
        return;
      if (
        !this.workspaceAdditionActive(router) ||
        this.accessModel().revision !== revision ||
        affected.some((r) => !router.all().includes(r))
      )
        throw Error('Workspace changed; try again.');
      if (peer) this.coordinator?.closePeer(peer);
      else {
        this.removeRoot(root.id);
        if (root.peerId && !router.all().some((r) => r.peerId === root.peerId))
          this.coordinator?.closePeer(root.peerId);
      }
      return;
    }
    if (action === 'agentDeviceOperation') {
      const [agentId, engine, name, rule] = id.split(':');
      if (
        (engine !== 'browser' && engine !== 'computer') ||
        !permittedUpstreamTool(engine, name) ||
        (rule !== 'allow' && rule !== 'ask' && rule !== 'block' && rule !== 'inherit')
      )
        throw Error('Invalid device operation permission');
      const agent = this.agents.find((a) => a.id === agentId);
      const manager = this.automation;
      const gateway = this.gateway;
      const active = () =>
        !!agent &&
        !!manager &&
        !!gateway &&
        this.automation === manager &&
        this.gateway === gateway &&
        this.agents.includes(agent) &&
        agent.expires > Date.now() &&
        !agent.paused &&
        !this.busy &&
        !this.shutdown &&
        !this.joined &&
        !this.reconnectAbort &&
        !this.automationSetup &&
        this.deviceFeature(engine) &&
        vscode.workspace.isTrusted &&
        manager.isEnabled(engine, agentId);
      if (!agent || !manager || !gateway || !active()) throw Error('Device operation unavailable');
      const before = manager.permission(engine, agentId);
      const previous = manager.overrides(engine, agentId)[name];
      if (
        (rule === 'allow' || (rule === 'inherit' && before === 'allow')) &&
        !(await this.sidebar.confirm(
          'Allow unattended device operation?',
          name + ' can interact with resources outside your workspace.',
          'Confirm Allow',
          true,
        ))
      )
        return;
      if (
        !active() ||
        manager.permission(engine, agentId) !== before ||
        manager.overrides(engine, agentId)[name] !== previous
      )
        throw Error('Device permission changed');
      manager.setOperationPermission(engine, agentId, name, rule);
      this.approvals.cancelAgent(agentId);
      gateway.cancelOwner(agentId, false);
      await this.persistDeviceGrant(agent, engine, manager);
      this.notice = 'Device operation permission saved.';
      this.render();
      return;
    }
    if ((action === 'agentPreset' || action === 'agentShell') && id.includes(':')) {
      const [agentId, value] = id.split(':');
      const agent = this.agents.find((a) => a.id === agentId && a.expires > Date.now());
      if (!agent) throw Error('Credential unavailable');
      if (action === 'agentPreset') await this.configureAgentPreset(agent, value);
      else await this.configureAgentShell(agent, value);
      return;
    }
    if (id.includes(':')) throw Error('Invalid target');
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
    if (action === 'agentIdentity') {
      const before = agent.identity;
      const result = await this.sidebar.ask({
        title: 'Edit agent identity',
        description: 'Display preferences only. Client metadata does not grant permissions.',
        fields: [
          { key: 'name', label: 'Display name', kind: 'text', required: true },
          {
            key: 'type',
            label: 'Brand override',
            kind: 'select',
            options: [
              { value: 'auto', label: 'Automatic' },
              ...clientKinds.map((value) => ({ value, label: clientNames[value] })),
            ],
          },
          {
            key: 'avatar',
            label: 'Avatar',
            kind: 'select',
            options: ['auto', 'initials', 'bot', 'terminal', 'code', 'local'].map((value) => ({
              value,
              label:
                value === 'local'
                  ? 'Import local PNG'
                  : value.charAt(0).toUpperCase() + value.slice(1),
            })),
          },
        ],
        initial: {
          name: agent.name,
          type: before?.overrideType || 'auto',
          avatar: before?.avatar || 'auto',
        },
        submit: 'Save identity',
      });
      if (
        !result ||
        !this.agents.includes(agent) ||
        agent.expires <= Date.now() ||
        !vscode.workspace.isTrusted
      )
        return;
      const name = String(result.name).trim();
      if (!name || name.length > 200 || /[\\x00-\\x1f\\x7f]/.test(name))
        throw Error('Invalid agent label');
      const next = parseIdentity({
        ...(agent.identity || { type: 'unknown', source: 'unknown' }),
        overrideType: result.type === 'auto' ? undefined : result.type,
        avatar: result.avatar,
      });
      if (!next) throw Error('Invalid identity');
      if (next.avatar === 'local' && !(await this.importAgentAvatar(agent))) return;
      if (
        !this.agents.includes(agent) ||
        agent.expires <= Date.now() ||
        !vscode.workspace.isTrusted
      )
        return;
      agent.name = name;
      agent.identity = next;
      await this.saveAgents();
      this.avatarAttempts.delete(agent);
      this.resolveAgentAvatar(agent);
      this.render();
      return;
    }
    if (action === 'agentExpiry') {
      await this.changeExpiration(agent);
      return;
    }
    if (action === 'agentShell') {
      await this.configureAgentShell(agent);
      return;
    }
    if (action === 'agentPreset') {
      await this.configureAgentPreset(agent);
      return;
    }
    if (action.startsWith('agentBrowser') || action.startsWith('agentComputer')) {
      const engine = action.startsWith('agentBrowser') ? 'browser' : 'computer';
      const policy = action.endsWith('Inherit')
        ? 'inherit'
        : action.endsWith('Allow')
          ? 'allow'
          : action.endsWith('Ask')
            ? 'ask'
            : action.endsWith('Deny')
              ? 'block'
              : undefined;
      await this.configureAutomation(agent, engine, policy);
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
  /** Shell access is an explicit local decision, never a remotely writable setting. */
  private async configureAgentShell(agent: Agent, requested?: string) {
    const available = () =>
      this.agents.includes(agent) &&
      agent.expires > Date.now() &&
      !this.busy &&
      !this.shutdown &&
      !this.joined &&
      !this.reconnectAbort &&
      vscode.workspace.isTrusted;
    if (!available()) throw Error('Agent shell settings unavailable');
    const revision = this.accessModel().revision;
    const previous = { shellPermission: agent.shellPermission, turboShell: agent.turboShell };
    const result =
      requested !== undefined
        ? {
            policy: requested === 'inheritTurbo' ? 'inherit' : requested,
            turboShell: requested === 'inheritTurbo',
          }
        : await this.sidebar.ask({
            title: 'Shell execution · ' + agent.name,
            description:
              'Applies only to this credential in its authorized workspaces. Shell commands run with your OS privileges, outside filesystem restrictions. Global Deny always blocks shell.',
            fields: [
              {
                key: 'policy',
                label: 'Agent shell policy',
                kind: 'select',
                options: [
                  { value: 'inherit', label: 'Inherit global default' },
                  { value: 'allow', label: 'Allow' },
                  { value: 'ask', label: 'Ask every time' },
                  { value: 'block', label: 'Deny' },
                ],
              },
              {
                key: 'turboShell',
                label: 'Include shell execution in Turbo Mode',
                kind: 'checkbox',
                description:
                  'With Inherit selected, Turbo may run shell scripts without review even when the global default is Ask. Explicit Ask, Deny and global Deny still take precedence.',
                when: { key: 'policy', values: ['inherit'] },
              },
            ],
            initial: {
              policy: agent.shellPermission || 'inherit',
              turboShell: agent.turboShell === true,
            },
            submit: 'Review & save',
          });
    if (!result) return;
    if (!['inherit', 'allow', 'ask', 'block'].includes(String(result.policy)))
      throw Error('Invalid shell policy');
    const next = {
      shellPermission: result.policy === 'inherit' ? undefined : (result.policy as Decision),
      turboShell: result.policy === 'inherit' && result.turboShell === true,
    };
    if (
      next.shellPermission === previous.shellPermission &&
      next.turboShell === (previous.turboShell === true)
    )
      return;
    if (
      (next.shellPermission === 'allow' || next.turboShell) &&
      !(await this.sidebar.confirm(
        'Allow unreviewed shell execution for ' + agent.name + '?',
        'This agent can run arbitrary scripts with your OS privileges whenever its effective policy permits. Other agents are unchanged. Global Deny still applies.',
        'Save shell permission',
        true,
      ))
    )
      return;
    if (!available() || this.accessModel().revision !== revision)
      throw Error('Agent or permissions changed; reopen settings');
    Object.assign(agent, next);
    agent.workspaces = structuredClone(agent.workspaces || {});
    this.approvals.cancelAgent(agent.id);
    this.gateway?.cancelOwner(agent.id, false);
    this.router?.clearOwner(agent);
    try {
      await this.saveAgents();
    } catch (error) {
      Object.assign(agent, previous);
      agent.workspaces = structuredClone(agent.workspaces || {});
      this.approvals.cancelAgent(agent.id);
      this.gateway?.cancelOwner(agent.id, false);
      this.router?.clearOwner(agent);
      throw error;
    }
    this.notice = 'Agent shell permissions saved.';
    this.render();
  }
  /** Preset changes are local-only and never authorize additional workspaces. */
  private async configureAgentPreset(agent: Agent, requested?: string) {
    const revision = this.accessModel().revision;
    const result =
      requested !== undefined
        ? { preset: requested }
        : await this.sidebar.ask({
            title: 'Permission preset · ' + agent.name,
            description:
              'Applies to every existing workspace grant. Safe revokes device access; Auto, Developer, and Turbo preserve explicit device policies. No preset enables a disabled device.',
            fields: [
              {
                key: 'preset',
                label: 'Preset',
                kind: 'choice',
                options: agentPresets.map((value) => ({
                  value,
                  label: value,
                  description:
                    value === 'Safe'
                      ? 'Read only'
                      : value === 'Auto'
                        ? 'Ask for changes; remember approved calls'
                        : value === 'Developer'
                          ? 'Edit, test, build and commit; review risky actions'
                          : 'Full operation access, including shell',
                })),
              },
            ],
            initial: {
              preset: agent.turbo
                ? 'Turbo'
                : presetName(agent.rules) === 'Custom'
                  ? 'Auto'
                  : presetName(agent.rules),
            },
            submit: 'Apply preset',
          });
    if (!result) return;
    const name = String(result.preset);
    if (!agentPresets.some((p) => p === name)) throw Error('Invalid preset');
    if (
      this.accessModel().revision !== revision ||
      !this.agents.includes(agent) ||
      this.busy ||
      this.shutdown ||
      this.joined ||
      this.reconnectAbort ||
      !vscode.workspace.isTrusted
    )
      throw Error('Agent or permissions changed; reopen settings');
    if (name === 'Turbo') {
      await this.enableTurbo(agent);
      return;
    }
    if (
      name === 'Developer' &&
      !(await this.sidebar.confirm(
        'Enable unattended development?',
        'Project build, test, lint and typecheck scripts and Git commit hooks run with your OS privileges. Apply only to trusted workspaces.',
        'Apply Developer',
        true,
      ))
    )
      return;
    if (
      this.accessModel().revision !== revision ||
      !this.agents.includes(agent) ||
      agent.expires <= Date.now() ||
      this.busy ||
      this.shutdown ||
      this.joined ||
      this.reconnectAbort ||
      !vscode.workspace.isTrusted
    )
      throw Error('Permissions changed; reopen settings');
    const previous = {
      rules: agent.rules,
      workspaces: agent.workspaces,
      turbo: agent.turbo,
      turboShell: agent.turboShell,
      shellPermission: agent.shellPermission,
      deviceGrants: agent.deviceGrants,
    };
    const rules = { ...permissionPresets[name as Preset] };
    const next = structuredClone(agent.workspaces || {});
    for (const [id, grant] of Object.entries(next)) {
      const ops =
        this.router
          ?.all()
          .find((r) => r.id === id)
          ?.registry.catalog() || this.permissionCatalog;
      next[id] = {
        generation: grant.generation,
        ...applyPatch({ rules }, presetPatch(name, rules, ops), ops),
      };
    }
    agent.rules = rules;
    agent.workspaces = next;
    agent.turbo = false;
    agent.turboShell = false;
    if (name === 'Safe') {
      if (agent.shellPermission !== 'block') agent.shellPermission = 'ask';
    } else if (agent.shellPermission === 'allow') {
      agent.shellPermission = undefined;
    }
    const grants = { ...agent.deviceGrants };
    for (const engine of ['browser', 'computer'] as const) {
      if (name === 'Safe') delete grants[engine];
      this.automation?.clearRemembered(engine, agent.id);
    }
    agent.deviceGrants = grants;
    this.approvals.cancelAgent(agent.id);
    this.gateway?.cancelOwner(agent.id, false);
    this.router?.clearOwner(agent);
    try {
      await this.saveAgents();
    } catch (error) {
      Object.assign(agent, previous);
      throw error;
    }
    if (this.automation && name === 'Safe') {
      for (const engine of ['browser', 'computer'] as const) {
        if (this.automation.isEnabled(engine, agent.id))
          await this.automation.revoke(engine, agent.id);
      }
    }
    this.notice = name + ' preset applied.';
    this.render();
  }
  /** Local-only per-agent Turbo overlay; invalidate all in-flight work on change. */
  private async enableTurbo(agent: Agent) {
    const revision = this.accessModel().revision;
    if (
      this.busy ||
      this.shutdown ||
      this.joined ||
      this.reconnectAbort ||
      !vscode.workspace.isTrusted
    )
      throw Error('Turbo Mode unavailable during connection changes');
    if (
      !(await this.sidebar.confirm(
        'Enable Turbo Mode for ' + agent.name + '?',
        'This agent can run commands, edit and delete files, and perform Git operations without individual approval in every authorized workspace, including future operations. Switch the agent preset back to Safe, Auto, or Developer to leave Turbo Mode. Shell execution is included automatically unless explicitly denied locally. Global shell Deny and workspace authorization still apply. Previously authorized device tools set to Inherit also follow Turbo; explicit device permissions remain unchanged. Commands run with your OS privileges.',
        'Enable Turbo Mode',
        true,
      ))
    )
      return;
    if (
      !this.agents.includes(agent) ||
      agent.expires <= Date.now() ||
      this.accessModel().revision !== revision ||
      this.busy ||
      this.shutdown ||
      this.joined ||
      this.reconnectAbort ||
      !vscode.workspace.isTrusted
    )
      throw Error('Agent or connection changed');
    const previous = agent.turbo;
    const previousShell = agent.turboShell;
    const previousPolicy = agent.shellPermission;
    agent.turbo = true;
    for (const engine of ['browser', 'computer'] as const)
      this.automation?.clearRemembered(engine, agent.id);
    agent.turboShell = true;
    if (agent.shellPermission === 'ask') agent.shellPermission = undefined;
    agent.workspaces = structuredClone(agent.workspaces || {});
    this.approvals.cancelAgent(agent.id);
    this.gateway?.cancelOwner(agent.id, false);
    this.router?.clearOwner(agent);
    try {
      await this.saveAgents();
    } catch (error) {
      agent.turbo = previous;
      agent.turboShell = previousShell;
      agent.shellPermission = previousPolicy;
      agent.workspaces = structuredClone(agent.workspaces || {});
      this.approvals.cancelAgent(agent.id);
      this.gateway?.cancelOwner(agent.id, false);
      this.router?.clearOwner(agent);
      throw error;
    }
    this.notice = 'Turbo Mode enabled.';
    this.render();
  }
  /** Invalidate current work and grant references when changing pause state. */
  private async setPaused(agent: Agent, paused: boolean) {
    if (!this.agents.includes(agent)) return;
    agent.paused = paused;
    agent.workspaces = structuredClone(agent.workspaces || {});
    this.approvals.cancelAgent(agent.id);
    this.gateway?.cancelOwner(agent.id, false);
    if (paused)
      await Promise.all(
        (['browser', 'computer'] as const).map((engine) =>
          this.automation?.suspend(engine, agent.id),
        ),
      );
    else await this.restoreDeviceGrants(agent);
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
              'Authorization header value',
              'MCP JSON configuration',
              'Gemini CLI JSON',
              'VS Code MCP JSON',
              'Cursor MCP JSON',
              'Claude Code JSON',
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
          : format === 'Authorization header value'
            ? 'header'
            : format === 'Bearer token'
              ? 'bearer'
              : format === 'Legacy SSE configuration'
                ? 'legacy'
                : format === 'Gemini CLI JSON'
                  ? 'geminiCli'
                  : format === 'VS Code MCP JSON'
                    ? 'vscode'
                    : format === 'Cursor MCP JSON'
                      ? 'cursor'
                      : format === 'Claude Code JSON'
                        ? 'claudeCode'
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
    await this.restoreDeviceGrants(replacement);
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
          key: 'executionEnvironment',
          label: 'Command environment',
          kind: 'select',
          options: [
            { value: 'inherited', label: 'Inherited (existing behavior)' },
            { value: 'minimal', label: 'Minimal' },
            { value: 'project', label: 'Approved project variables' },
          ],
          description: 'Applies to newly started managed commands, not an OS sandbox.',
        },
        {
          key: 'executionEnvironmentVariables',
          label: 'Approved environment variable names',
          kind: 'text',
          description: 'Comma separated names only. Never enter secret values.',
          when: { key: 'executionEnvironment', values: ['project'] },
        },
        {
          key: 'autoStartApproved',
          label: 'Start DevBridge automatically when the editor opens',
          kind: 'checkbox',
          description:
            'Off by default. This profile-wide setting starts localhost in trusted projects; each agent can still access only roots explicitly granted to it. Remote providers still require unchanged project-specific approval. Never installs a provider, takes over a tunnel or starts a temporary remote URL automatically.',
        },
        {
          key: 'forgetRemoteConsent',
          label: 'Forget remembered remote-access approval',
          kind: 'checkbox',
          description:
            'Ask again before the next remote connection. Does not revoke agent credentials or disconnect the current gateway.',
        },
        {
          key: 'notifyJobs',
          label: 'Notify about failed and long-running completed jobs',
          kind: 'checkbox',
          description: 'Avoids notifications for routine successful calls or cancelled processes.',
        },
        {
          key: 'logTaskLabels',
          label: 'Include task labels in the VS Code output log',
          kind: 'checkbox',
          description:
            'Off by default. VS Code may persist output logs to disk. Agent-provided labels are untrusted text and redaction is best effort.',
        },
        {
          key: 'persistAudit',
          label: 'Persist metadata-only audit',
          kind: 'checkbox',
          description:
            'Keep up to 1000 operation records in this workspace. No request bodies, output or file content.',
        },
        {
          key: 'cloudflaredPath',
          label: 'cloudflared executable',
          kind: 'text',
          required: true,
          description: 'Machine-specific trusted executable path.',
        },
        {
          key: 'ngrokSdkPath',
          label: 'Experimental native ngrok SDK package directory',
          kind: 'text',
          description:
            'Optional absolute path to a separately installed official @ngrok/ngrok@1.8.1 package outside exposed roots. Empty uses the verified CLI. Native mode requires a saved token and stable hostname, and starts manually only.',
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
        autoStartApproved:
          this.context.globalState.get<boolean>('autoStartApproved', false) === true,
        forgetRemoteConsent: false,
        autoReconnect: config.get('autoReconnect', false),
        sessionHours: config.get('sessionHours', 8),
        maxOutputChars: config.get('maxOutputChars', 12000),
        performance: config.get('performance', 'Balanced'),
        executionEnvironment:
          config.inspect<EnvironmentMode>('executionEnvironment')?.globalValue || 'inherited',
        executionEnvironmentVariables: (
          config.inspect<string[]>('executionEnvironmentVariables')?.globalValue || []
        ).join(', '),
        persistAudit: config.inspect<boolean>('persistAudit')?.globalValue === true,
        notifyJobs: config.inspect<boolean>('notifyJobs')?.globalValue !== false,
        logTaskLabels: config.inspect<boolean>('logTaskLabels')?.globalValue === true,
        cloudflaredPath: config.inspect<string>('cloudflaredPath')?.globalValue || 'cloudflared',
        ngrokPath: config.inspect<string>('ngrokPath')?.globalValue || 'ngrok',
        ngrokSdkPath: config.inspect<string>('ngrokSdkPath')?.globalValue || '',
      },
      submit: 'Save settings',
    });
    if (!result) return;
    const target = vscode.workspace.workspaceFolders?.length
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
    for (const key of ['sessionHours', 'maxOutputChars', 'performance', 'autoReconnect'] as const)
      await config.update(key, result[key], target);
    const names = String(result.executionEnvironmentVariables)
      .split(',')
      .map((n) => n.trim())
      .filter(Boolean);
    if (names.length > 100 || names.some((n) => !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(n)))
      throw Error('Enter only valid environment variable names');
    await config.update(
      'executionEnvironment',
      result.executionEnvironment,
      vscode.ConfigurationTarget.Global,
    );
    await config.update('executionEnvironmentVariables', names, vscode.ConfigurationTarget.Global);
    await config.update('persistAudit', result.persistAudit, vscode.ConfigurationTarget.Global);
    await config.update(
      'notifyJobs',
      result.notifyJobs === true,
      vscode.ConfigurationTarget.Global,
    );
    await config.update(
      'logTaskLabels',
      result.logTaskLabels === true,
      vscode.ConfigurationTarget.Global,
    );
    for (const key of ['cloudflaredPath', 'ngrokPath', 'ngrokSdkPath'] as const)
      await config.update(key, result[key], vscode.ConfigurationTarget.Global);
    await this.context.globalState.update('autoStartApproved', result.autoStartApproved === true);
    if (result.forgetRemoteConsent === true) {
      await this.context.workspaceState.update('startupConsent', undefined);
      await this.context.workspaceState.update('startupFolders', undefined);
      await this.context.workspaceState.update('startupOpenFolders', undefined);
      await this.context.workspaceState.update('remoteAccessConsent', undefined);
      this.recoveryPlan = undefined;
      this.reconnectAbort?.abort();
    }
    this.notice = 'Settings saved.';
    this.render();
  }

  private async setupWizard() {
    if (this.endpoint || this.busy || this.joined) return;
    const result = await this.sidebar.ask({
      title: 'Set up DevBridge',
      description:
        'Start with a trusted project. Select a permission preset, then configure your connection provider. Nothing is exposed until you connect and approve the gateway.',
      links: ['projectGuide'],
      fields: [
        {
          key: 'preset',
          label: 'Initial permission preset',
          kind: 'choice',
          options: Object.keys(permissionPresets).map((value) => ({
            value,
            label: value,
            description:
              value === 'Safe'
                ? 'Read-only workspace access'
                : value === 'Developer'
                  ? 'Scoped development access'
                  : 'Broad access; review carefully',
          })),
        },
      ],
      initial: { preset: 'Developer' },
      submit: 'Configure connection',
    });
    if (!result || this.endpoint || this.busy || this.joined) return;
    // The wizard changes the template only, never the existing agent grants.
    const name = String(result.preset) as Preset;
    if (!Object.hasOwn(permissionPresets, name)) throw Error('Invalid preset');
    const next = applyPatch(
      { rules: permissionPresets[name] },
      presetPatch(name, permissionPresets[name], this.permissionCatalog),
      this.permissionCatalog,
    );
    if (
      name === 'Developer' &&
      !(await this.sidebar.confirm(
        'Enable unattended development?',
        'Trusted project scripts and Git hooks can run without individual review.',
        'Apply Developer',
        true,
      ))
    )
      return;
    await this.context.globalState.update('rules', next.rules);
    await this.context.globalState.update('preset', name);
    await this.context.globalState.update('defaultOperationOverrides', next.overrides);
    await this.context.globalState.update('defaultToolRules', next.toolRules);
    await this.context.globalState.update('defaultReviewAllows', next.reviewAllows);
    this.rules = next.rules;
    this.preset = name;
    this.defaultOverrides = next.overrides;
    this.defaultToolRules = next.toolRules;
    this.defaultReviewAllows = next.reviewAllows;
    await this.chooseProvider();
  }
  private async showSavedAudit() {
    const rows = this.savedAudit.list();
    const answer = await this.sidebar.ask({
      title: 'Saved audit history',
      description:
        'Up to 1000 local metadata records. No arguments, output, paths, or credentials. Latest 100 shown.',
      entries: rows
        .slice(0, 100)
        .map(
          (r) =>
            new Date(r.time).toISOString() +
            ' · ' +
            r.agent +
            ' · ' +
            r.root +
            ' · ' +
            r.operation +
            ' · ' +
            r.status +
            ' · ' +
            r.duration +
            'ms',
        ),
      fields: [
        {
          key: 'action',
          label: 'Action',
          kind: 'choice',
          options: [
            { value: 'copy', label: 'Copy all metadata as JSON' },
            { value: 'clear', label: 'Clear saved history' },
          ],
        },
      ],
      initial: { action: 'copy' },
      submit: 'Continue',
    });
    if (answer?.action === 'copy') {
      await vscode.env.clipboard.writeText(JSON.stringify(rows, null, 2));
      this.notice = 'Saved audit metadata copied.';
    } else if (
      answer?.action === 'clear' &&
      (await this.sidebar.confirm(
        'Clear saved audit?',
        'This deletes persistent audit history for this workspace only.',
        'Clear history',
        true,
      ))
    ) {
      await this.savedAudit.clear();
      this.notice = 'Saved audit cleared.';
    }
    this.render();
  }
  private async resetWorkspace() {
    if (this.endpoint || this.busy || this.joined || this.shutdown)
      throw Error('Disconnect and stop jobs before resetting workspace data');
    if (
      !(await this.sidebar.confirm(
        'Reset DevBridge for this workspace?',
        "Revoke this workspace's agent grants, remove its project memory, local registrations and saved activity. Shared agent credentials and DevBridge profile preferences for other projects are preserved.",
        'Reset workspace',
        true,
      ))
    )
      return;
    if (this.endpoint || this.busy || this.joined || this.shutdown)
      throw Error('Connection changed');
    await this.disconnect();
    for (const timer of this.expiryTimers.values()) clearTimeout(timer);
    this.expiryTimers.clear();
    const localRootIds = new Set([
      ...this.localRoots.keys(),
      ...(parseWorkspaceRoots(this.context.workspaceState.get('savedWorkspaceRoots')) || []).map(
        (root) => root.id,
      ),
    ]);
    const previousOAuthState = this.oauthState;
    this.agents = this.agents.filter((agent) => {
      for (const id of localRootIds) delete agent.workspaces?.[id];
      return Object.keys(agent.workspaces || {}).length > 0;
    });
    for (const agent of this.agents) this.scheduleExpiry(agent);
    const remainingOAuth = new Map(
      this.agents.filter((agent) => agent.authSource === 'oauth').map((agent) => [agent.id, agent]),
    );
    this.oauthState = previousOAuthState
      ? {
          ...previousOAuthState,
          sessions: previousOAuthState.sessions.flatMap((session) => {
            const agent = remainingOAuth.get(session.agent.id);
            return agent ? [{ ...session, agent: structuredClone(agent) }] : [];
          }),
        }
      : undefined;
    for (const [resource, profile] of this.oauthProfiles) {
      if (resource === this.oauthState?.resource) continue;
      const state: OAuthState = {
        ...profile.state,
        sessions: profile.state.sessions.flatMap((session) => {
          const agent = structuredClone(session.agent);
          for (const id of localRootIds) delete agent.workspaces?.[id];
          return Object.keys(agent.workspaces || {}).length ? [{ ...session, agent }] : [];
        }),
      };
      await profile.vault.write(state);
      this.oauthProfiles.set(resource, { vault: profile.vault, state });
    }
    await this.agentSaveTail;
    await this.saveAgents();
    await this.oauthVault?.flush();
    if (this.legacyOAuthVault && this.legacyOAuthVault.key !== this.oauthVault?.key) {
      await this.context.workspaceState.update('oauthStorageBlocked', true);
      await this.legacyOAuthVault.flush();
      await this.context.secrets.delete(this.legacyOAuthVault.key);
    }
    await this.savedAudit.clear();
    for (const key of this.context.workspaceState.keys())
      if (key !== 'oauthStorageBlocked') await this.context.workspaceState.update(key, undefined);
    await this.context.workspaceState.update('oauthStorageBlocked', false);
    this.oauthStorageFailed = false;
    this.projectStores.clear();
    this.activity = [];
    this.activityManager.clear();
    this.log.clear();
    this.activityManager.setCapture(
      this.context.globalState.get<boolean>('captureToolDetails', false) === true,
    );
    await this.initializeOAuth();
    this.notice = 'DevBridge workspace data reset.';
    this.render();
  }
  private offlineProjects: { id: string; name: string; generation?: string }[] = [];
  private projectViewRoot = '';
  private projectScan = 0;
  private projectReady = false;
  private projectLoad?: Promise<void>;
  private disposing = false;
  async initializeLocalProjects() {
    if (this.router || this.joined || this.disposing) return;
    if (this.projectLoad) return this.projectLoad;
    this.projectReady = false;
    const load = this.refreshOfflineProjects().finally(() => {
      if (this.projectLoad !== load) return;
      this.projectLoad = undefined;
      this.projectReady = true;
      if (!this.disposing) this.render();
    });
    this.projectLoad = load;
    this.render();
    return load;
  }
  invalidateLocalProjects() {
    this.projectScan++;
    this.projectLoad = undefined;
    this.projectReady = false;
    this.offlineProjects = [];
    if (this.sidebar.projectVisible && !this.disposing) void this.initializeLocalProjects();
  }
  private async refreshOfflineProjects() {
    const scan = ++this.projectScan;
    if (!vscode.workspace.isTrusted || this.joined) {
      this.offlineProjects = [];
      return;
    }
    const folders = (vscode.workspace.workspaceFolders || []).filter(
      (f) => f.uri.scheme === 'file',
    );
    const roots = new Map<string, { id: string; name: string; generation?: string }>();
    for (const f of folders) {
      try {
        const id = rootId((await Workspace.open(f.uri.fsPath)).root);
        roots.set(id, { id, name: f.name });
      } catch {
        /* unavailable folder */
      }
    }
    try {
      await this.rootSaveTail;
      const saved =
        parseWorkspaceRoots(this.context.workspaceState.get('savedWorkspaceRoots')) || [];
      const generations = this.context.workspaceState.get<Record<string, string>>(
        'rootGenerations',
        {},
      );
      for (const entry of saved) {
        if (entry.kind !== 'folder' || generations[entry.id] !== entry.generation) continue;
        try {
          await reopenWorkspaceRoot(
            entry,
            folders.map((f) => f.uri.fsPath),
          );
          roots.set(entry.id, { id: entry.id, name: entry.name, generation: entry.generation });
        } catch {
          /* never restore an invalid registration */
        }
      }
    } catch {
      /* corrupted registrations must not grant access */
    }
    if (scan === this.projectScan)
      this.offlineProjects = vscode.workspace.isTrusted && !this.joined ? [...roots.values()] : [];
  }
  private async projectScope(id?: string) {
    if (!vscode.workspace.isTrusted || this.joined) throw Error('Project memory unavailable');
    if (!this.router) await this.initializeLocalProjects();
    if (!vscode.workspace.isTrusted || this.joined || this.disposing)
      throw Error('Project memory unavailable');
    const router = this.router;
    const roots = router?.all() || this.offlineProjects;
    const root = id
      ? roots.find((r) => r.id === id)
      : roots.find((r) => r.id === this.projectViewRoot) || roots[0];
    if (!root) throw Error('Project workspace unavailable');
    const active = () =>
      this.router === router &&
      vscode.workspace.isTrusted &&
      !this.joined &&
      (router
        ? router.all().some((r) => r.id === root.id && r.generation === root.generation)
        : this.offlineProjects.some((r) => r.id === root.id && r.generation === root.generation));
    return { root, store: this.projectMemory(root.id), active };
  }
  private async editProject(
    kind: 'memory' | 'task' | 'decision' | 'archive',
    rootId?: string,
    expected?: number,
    itemId?: string,
  ) {
    const { root, store, active } = await this.projectScope(rootId);
    const state = store.read();
    if (expected !== undefined && state.revision !== expected)
      throw Error('Project memory changed; refresh and try again.');
    this.projectViewRoot = root.id;
    if (kind === 'memory') {
      const fields = [
        'summary',
        'objective',
        'architecture',
        'conventions',
        'handoff',
        'legacyNotes',
      ] as const;
      const result = await this.sidebar.ask({
        title: 'Project memory · ' + root.name,
        description:
          'Revision ' + state.revision + ' · Local shared context. Do not store secrets.',
        fields: [
          ...fields.map((key) => ({
            key,
            label:
              key === 'legacyNotes'
                ? 'Additional notes'
                : key.charAt(0).toUpperCase() + key.slice(1),
            kind: 'textarea' as const,
          })),
          { key: 'knownIssues', label: 'Known issues (one per line)', kind: 'textarea' },
        ],
        initial: {
          ...Object.fromEntries(fields.map((k) => [k, state[k]])),
          knownIssues: state.knownIssues.join('\n'),
        },
        submit: 'Save memory',
      });
      if (result)
        await store.update(
          state.revision,
          'Local user',
          {
            ...Object.fromEntries(fields.map((k) => [k, String(result[k])])),
            knownIssues: String(result.knownIssues)
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean),
          },
          active,
        );
    } else if (kind === 'task') {
      const task = itemId ? state.tasks.find((t) => t.id === itemId) : undefined;
      if (itemId && !task) throw Error('Task unavailable');
      const result = await this.sidebar.ask({
        title: (task ? 'Edit task' : 'New task') + ' · ' + root.name,
        fields: [
          { key: 'title', label: 'Title', kind: 'text', required: true },
          {
            key: 'status',
            label: 'Status',
            kind: 'segments',
            options: [
              { value: 'pending', label: 'Pending' },
              { value: 'in_progress', label: 'In progress' },
              { value: 'done', label: 'Done' },
            ],
          },
          { key: 'details', label: 'Details', kind: 'textarea' },
        ],
        initial: {
          title: task?.title || '',
          status: task?.status || 'pending',
          details: task?.details || '',
        },
        submit: 'Save task',
      });
      if (result)
        await store.task(
          state.revision,
          'Local user',
          { ...result, ...(task ? { id: task.id } : {}) },
          active,
        );
    } else if (kind === 'decision') {
      const decision = itemId ? state.decisions.find((d) => d.id === itemId) : undefined;
      if (itemId && !decision) throw Error('Decision unavailable');
      const result = await this.sidebar.ask({
        title: (decision ? 'Edit decision' : 'New decision') + ' · ' + root.name,
        fields: [
          { key: 'title', label: 'Decision', kind: 'text', required: true },
          { key: 'reason', label: 'Reason', kind: 'textarea' },
        ],
        initial: { title: decision?.title || '', reason: decision?.reason || '' },
        submit: 'Save decision',
      });
      if (result)
        await store.decision(
          state.revision,
          'Local user',
          { ...result, ...(decision ? { id: decision.id } : {}) },
          active,
        );
    } else {
      const options = [
        ...state.tasks.map((x) => ({
          label: 'Archive task: ' + x.title,
          kind: 'task' as const,
          id: x.id,
          restore: false,
        })),
        ...state.decisions.map((x) => ({
          label: 'Archive decision: ' + x.title,
          kind: 'decision' as const,
          id: x.id,
          restore: false,
        })),
        ...state.archivedTasks.map((x) => ({
          label: 'Restore task: ' + x.title,
          kind: 'task' as const,
          id: x.id,
          restore: true,
        })),
        ...state.archivedDecisions.map((x) => ({
          label: 'Restore decision: ' + x.title,
          kind: 'decision' as const,
          id: x.id,
          restore: true,
        })),
      ];
      if (!options.length) return;
      const choice = await this.sidebar.pick(options, {
        title: 'Archive or restore project records',
      });
      if (choice)
        await store.archive(
          state.revision,
          'Local user',
          choice.kind,
          choice.id,
          choice.restore,
          active,
        );
    }
    this.render();
  }
  private async projectTarget(action: TargetAction, id: string) {
    const [rootId, rawRevision, item] = id.split(':');
    const revision = Number(rawRevision);
    if (!/^[a-f0-9]{24}$/.test(rootId) || !Number.isSafeInteger(revision) || revision < 0)
      throw Error('Invalid project target');
    const { root, store, active } = await this.projectScope(rootId);
    if (action === 'projectSelect') {
      this.projectViewRoot = root.id;
      this.render();
      return;
    }
    const state = store.read();
    if (state.revision !== revision) throw Error('Project memory changed; refresh and try again.');
    this.projectViewRoot = root.id;
    if (
      action === 'projectEditMemory' ||
      action === 'projectEditTask' ||
      action === 'projectEditDecision'
    ) {
      await this.editProject(
        action === 'projectEditMemory'
          ? 'memory'
          : action === 'projectEditTask'
            ? 'task'
            : 'decision',
        root.id,
        revision,
        item,
      );
      return;
    }
    if (
      action === 'projectArchiveTask' ||
      action === 'projectArchiveDecision' ||
      action === 'projectRestoreTask' ||
      action === 'projectRestoreDecision'
    ) {
      if (!item) throw Error('Missing project record');
      const kind = action.endsWith('Task') ? 'task' : 'decision';
      const restore = action.startsWith('projectRestore');
      await store.archive(revision, 'Local user', kind, item, restore, active);
    } else if (action === 'projectPurgeTask' || action === 'projectPurgeDecision') {
      const kind = action.endsWith('Task') ? 'task' : 'decision';
      const record = (kind === 'task' ? state.archivedTasks : state.archivedDecisions).find(
        (r) => r.id === item,
      );
      if (!record) throw Error('Archived record unavailable');
      if (
        await this.sidebar.confirm(
          'Delete archived record?',
          record.title +
            ' will be removed from memory and local rollback snapshots. Existing exported backups are not affected.',
          'Delete record',
          true,
        )
      )
        await store.purge(revision, 'Local user', kind, record.id, active);
    } else if (action === 'projectRollback') {
      const previous = Number(item);
      if (
        !item ||
        !Number.isSafeInteger(previous) ||
        !state.snapshots.some((s) => s.revision === previous)
      )
        throw Error('Revision unavailable');
      if (
        await this.sidebar.confirm(
          'Restore project revision?',
          'Restore revision ' +
            previous +
            ' in ' +
            root.name +
            '. This creates a new revision. Project files are not changed.',
          'Restore revision',
          true,
        )
      )
        await store.rollback(revision, 'Local user', previous, active);
    } else if (action === 'projectExport') {
      const uri = await vscode.window.showSaveDialog({
        filters: { 'Project backup': ['json'] },
        defaultUri: vscode.Uri.file(
          p.join(
            vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ||
              this.context.globalStorageUri.fsPath,
            'devbridge-project-backup.json',
          ),
        ),
      });
      if (uri && uri.scheme === 'file' && active()) {
        if (store.read().revision !== revision)
          throw Error('Project memory changed; refresh and try again.');
        await fs.writeFile(uri.fsPath, JSON.stringify(store.exportBackup(), null, 2), {
          flag: 'wx',
        });
        this.notice = 'Project memory backup exported.';
      }
    } else if (action === 'projectImport') {
      const uris = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { 'Project backup': ['json'] },
      });
      const uri = uris?.[0];
      if (!uri || uri.scheme !== 'file' || !active()) return;
      const info = await fs.stat(uri.fsPath);
      if (!info.isFile() || info.size > 1000000) throw Error('Invalid or oversized project backup');
      const data = JSON.parse(await fs.readFile(uri.fsPath, 'utf8'));
      if (
        await this.sidebar.confirm(
          'Import project memory?',
          'Replace current memory in ' +
            root.name +
            ' with the selected backup. A rollback snapshot is retained when space permits.',
          'Import backup',
          true,
        )
      )
        await store.importBackup(revision, 'Local user', data, active);
    } else throw Error('Unknown project action');
    this.render();
  }
  async editNotes() {
    await this.editProject('memory');
  }
  private connectionPreference<T>(key: string, fallback: T): T {
    return this.context.globalState.get<T>(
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
            description:
              'Use your account dev domain from the ngrok Domains page, or leave blank for the default. Enter the HTTPS origin, without /mcp.',
            link: 'ngrokDomains',
          },
          {
            key: 'tunnelName',
            label: 'Existing locally managed tunnel name or ID',
            description: 'Create and authenticate a locally managed tunnel with cloudflared first.',
            link: 'cloudflareSetup',
            kind: 'text',
            required: true,
            when: { key: 'provider', values: ['Cloudflare Named Tunnel'] },
          },
          {
            key: 'tunnelUrl',
            label: 'Public HTTPS hostname',
            description:
              'Use the hostname already routed to your named tunnel; do not include /mcp.',
            link: 'cloudflareDashboard',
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
          ngrokUrl: this.context.globalState.get('ngrokUrl', ''),
          tunnelName: this.context.globalState.get('tunnelName', ''),
          tunnelUrl: this.context.globalState.get('tunnelUrl', ''),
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
    if (provider !== this.provider || (provider === 'ngrok' && result.ngrokCredential !== 'keep'))
      await this.context.workspaceState.update('remoteAccessConsent', undefined);
    if (provider === 'ngrok')
      await updateNgrokSecret(
        this.context.secrets,
        String(result.ngrokCredential),
        String(result.ngrokToken),
      );
    for (const key of ['ngrokUrl', 'tunnelName', 'tunnelUrl'] as const)
      await this.context.globalState.update(key, result[key]);
    for (const key of ['transport', 'legacySse', 'cloudflareProtocol', 'localPort'] as const)
      await this.context.globalState.update('connection:' + key, result[key]);
    this.provider = provider;
    await this.context.globalState.update('provider', provider);
    await this.context.globalState.update('setupComplete', true);
    this.notice = 'Connection settings saved.';
    this.render();
    if (result.connectNow) await this.connect();
  }
  async permissions() {
    await this.sidebar.navigate('Access');
  }
  async restart() {
    if (this.busy || this.shutdown || this.joined) return;
    if (!this.endpoint) return this.connect();
    if (
      !(await this.sidebar.confirm(
        'Restart gateway?',
        'Active requests and tracked jobs will stop. Saved credentials remain. Workspace selection and remote access approval are rechecked if required. Temporary endpoints may change.',
        'Restart',
        true,
      ))
    )
      return;
    await this.disconnect();
    return this.connect();
  }
  /** Coordinate trusted-root selection, provider startup, endpoint verification and MCP probing before enabling access. */
  async connect(recovery?: RecoveryPlan, startup = false) {
    if (this.shutdown) await this.shutdown;
    if (this.endpoint || this.busy || this.joined || (this.reconnectAbort && !recovery)) return;
    if (!recovery && !startup && (await this.tryAutoJoinExistingGateway())) return;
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
      await this.rootSaveTail;
      check();
      const saved = parseWorkspaceRoots(this.context.workspaceState.get('savedWorkspaceRoots'));
      if (!folders.length && !saved?.length) throw Error('Open a local folder first');
      const open = folders.map((f) => f.uri.fsPath);
      const savedOpen = this.context.workspaceState.get<unknown>('startupOpenFolders');
      const startupScope = startupFolderScope(
        this.provider,
        startup && this.context.globalState.get<boolean>('autoStartApproved', false) === true,
        open,
        savedOpen,
        this.context.workspaceState.get('startupFolders'),
      );
      const localStartup = startupScope.local;
      const approvedFolders = startup ? startupScope.folders : [];
      if (startup && !startupScope.unchanged) return;
      const prepared: {
        workspace: Workspace;
        saved: SavedWorkspaceRoot;
        folder?: vscode.WorkspaceFolder;
      }[] = [];
      if (saved !== undefined) {
        const invalid: string[] = [];
        for (const entry of saved) {
          try {
            const workspace = await reopenWorkspaceRoot(entry, open);
            if (
              this.context.workspaceState.get<Record<string, string>>('rootGenerations', {})[
                entry.id
              ] !== entry.generation
            )
              throw Error('Workspace grant generation changed');
            prepared.push({
              workspace,
              saved: entry,
              folder:
                entry.kind === 'editor'
                  ? folders.find((f) => f.uri.fsPath === entry.path)
                  : undefined,
            });
          } catch {
            invalid.push(entry.id);
          }
        }
        check();
        if (invalid.length) {
          for (const id of invalid) this.forgetSavedRoot(id);
          await this.context.workspaceState.update('savedWorkspaceRoots', {
            version: 1,
            roots: saved.filter((r) => !invalid.includes(r.id)),
          });
          await this.context.workspaceState.update('startupConsent', undefined);
          await this.context.workspaceState.update('remoteAccessConsent', undefined);
          await this.saveAgents();
          this.notify(
            'warning',
            'Workspace access revoked',
            'Unavailable or changed registrations were removed. Authorize them again if needed.',
          );
          if ((startup && !localStartup) || recovery) return;
        }
      }
      if (!prepared.length && !startup && !recovery) {
        const selected =
          folders.length === 1 && saved === undefined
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
        for (const folder of selected || []) {
          const workspace = await Workspace.open(folder.uri.fsPath);
          check();
          const entry = await describeWorkspaceRoot(
            workspace,
            folder.uri.fsPath,
            folder.name,
            'editor',
            this.getRootGeneration(rootId(workspace.root)),
          );
          prepared.push({ workspace, saved: entry, folder });
        }
      } else if (saved === undefined && (startup || recovery)) {
        const selected = folders.filter((f) =>
          (recovery ? recovery.folders : approvedFolders).includes(f.uri.fsPath),
        );
        for (const folder of selected) {
          const workspace = await Workspace.open(folder.uri.fsPath);
          check();
          prepared.push({
            workspace,
            saved: await describeWorkspaceRoot(
              workspace,
              folder.uri.fsPath,
              folder.name,
              'editor',
              this.getRootGeneration(rootId(workspace.root)),
            ),
            folder,
          });
        }
      }
      if (localStartup) {
        for (const folder of folders) {
          const workspace = await Workspace.open(folder.uri.fsPath);
          check();
          if (prepared.some((item) => overlaps(item.workspace.root, workspace.root))) continue;
          const entry = await describeWorkspaceRoot(
            workspace,
            folder.uri.fsPath,
            folder.name,
            'editor',
            this.getRootGeneration(rootId(workspace.root)),
          );
          prepared.push({ workspace, saved: entry, folder });
        }
      }
      const selected = localStartup
        ? folders
        : prepared.flatMap((item) => (item.folder ? [item.folder] : []));
      if (
        !prepared.length ||
        (startup &&
          !sameSet(
            selected.map((f) => f.uri.fsPath),
            approvedFolders,
          )) ||
        (recovery &&
          !sameSet(
            prepared.map((item) => item.saved.id),
            recovery.roots,
          ))
      )
        return;
      const exposureConfiguration = JSON.stringify(this.remoteConsentConfiguration());
      const ngrokSdkPath =
        this.provider === 'ngrok'
          ? vscode.workspace
              .getConfiguration('devbridge')
              .inspect<string>('ngrokSdkPath')
              ?.globalValue?.trim() || ''
          : '';
      if (ngrokSdkPath && (startup || recovery)) return;
      let domain: string | undefined, named: string | undefined;
      if (this.provider === 'ngrok') {
        domain = this.context.globalState.get('ngrokUrl', '');
        if (domain) validateHttps(domain);
      }
      if (this.provider === 'Cloudflare Named Tunnel') {
        named = this.context.globalState.get('tunnelName', '');
        domain = this.context.globalState.get('tunnelUrl', '');
        if (!named || !domain) throw Error('Configure the named tunnel in Connection first.');
        if (!/^[\w.-]+$/.test(named)) throw Error('Invalid tunnel name');
        validateHttps(domain);
      }
      const consentKey = () =>
        remoteConsentKey(
          this.remoteConsentConfiguration(),
          prepared.map(({ workspace }) => rootId(workspace.root)),
        );
      if (exposureConfiguration !== JSON.stringify(this.remoteConsentConfiguration()))
        throw Error('Connection configuration changed; retry');
      const key = consentKey();
      const verifyScope = async () => {
        check();
        for (const item of prepared) await reopenWorkspaceRoot(item.saved, this.openEditorPaths());
        check();
        if (
          startup &&
          (this.context.globalState.get<boolean>('autoStartApproved', false) !== true ||
            (!localStartup &&
              (!sameSet(
                this.openEditorPaths(),
                this.context.workspaceState.get<string[]>('startupOpenFolders', []),
              ) ||
                !sameSet(
                  startupFolderScope(
                    this.provider,
                    false,
                    (vscode.workspace.workspaceFolders || [])
                      .filter((f) => f.uri.scheme === 'file')
                      .map((f) => f.uri.fsPath),
                    this.context.workspaceState.get('startupOpenFolders'),
                    this.context.workspaceState.get('startupFolders'),
                  ).folders,
                  selected.map((f) => f.uri.fsPath),
                ) ||
                !hasRemoteConsent(this.context.workspaceState.get('startupConsent'), key) ||
                (this.provider !== 'Localhost' &&
                  !hasRemoteConsent(this.context.workspaceState.get('remoteAccessConsent'), key)))))
        )
          throw Error('Automatic startup authorization changed');
        if (
          key !== consentKey() ||
          !selected.every((folder) =>
            vscode.workspace.workspaceFolders?.some(
              (current) => current.uri.fsPath === folder.uri.fsPath,
            ),
          )
        )
          throw Error('Connection configuration or workspace selection changed; connect again');
      };
      if (
        startup &&
        (this.context.globalState.get<boolean>('autoStartApproved', false) !== true ||
          (!localStartup &&
            (!hasRemoteConsent(this.context.workspaceState.get('startupConsent'), key) ||
              (this.provider !== 'Localhost' &&
                (!domain ||
                  !hasRemoteConsent(
                    this.context.workspaceState.get('remoteAccessConsent'),
                    key,
                  ))))))
      )
        return;
      if (
        !recovery &&
        !startup &&
        this.provider !== 'Localhost' &&
        !hasRemoteConsent(this.context.workspaceState.get('remoteAccessConsent'), key)
      ) {
        const answer = await this.sidebar.ask(
          {
            kind: 'confirm',
            title: 'Enable remote access?',
            detail:
              'Provider: ' +
              this.provider +
              (ngrokSdkPath ? ' (experimental native SDK)' : '') +
              '\nAuthorized folders:\n' +
              prepared.map(({ workspace }) => workspace.root).join('\n') +
              '\n\nOnly authenticated agents can access these roots. Tool results may be processed by the tunnel provider and connected AI service.' +
              (this.provider === 'ngrok' && !ngrokSdkPath
                ? ' Connecting replaces any previous DevBridge-owned tunnel recorded for this workspace.'
                : '') +
              (vscode.workspace.getConfiguration('devbridge').get('autoReconnect', false)
                ? ' Stable configured tunnels may restart up to three times after unexpected exit.'
                : ''),
            fields: [
              {
                key: 'remember',
                label: 'Remember this connection configuration',
                kind: 'checkbox',
                description:
                  'Ask again when the provider, security configuration or authorized roots change. Forget this approval in Settings.',
              },
            ],
            initial: { remember: true },
            submit: 'Enable remote access',
            cancelLabel: 'Cancel',
            danger: true,
          },
          120000,
          undefined,
          attempt.signal,
        );
        if (!answer) return;
        await verifyScope();
        await this.context.workspaceState.update(
          'remoteAccessConsent',
          answer.remember === true ? key : undefined,
        );
      }
      await verifyScope();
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
        true,
      );
      this.router = router;
      for (const { folder, workspace, saved: entry } of prepared) {
        check();
        this.registerRoot(
          router,
          workspace,
          folder?.name || entry.name,
          entry.kind,
          undefined,
          undefined,
          entry.generation,
        );
        this.localRoots.set(entry.id, entry);
        if (folder) this.editorFolderRoots.set(folder.uri.toString(), entry.id);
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
        (agent, tool, operation, workspace, args, task) => {
          const roots = router.list(agent);
          const label = workspace
            ? roots.find((r) => r.id === workspace)?.name || 'Unavailable workspace'
            : roots.length === 1
              ? roots[0].name
              : 'Gateway';
          return this.activityManager.begin(
            agent.id,
            agent.name,
            label,
            tool,
            operation,
            args,
            task,
            workspace || (roots.length === 1 ? roots[0].id : undefined),
          );
        },
        this.provider === 'Localhost',
      );
      const gateway = this.gateway;
      gateway.setIdentityObserver((agent, info) => {
        if (this.gateway !== gateway || !vscode.workspace.isTrusted || !this.agents.includes(agent))
          return;
        const next = mergeClientInfo(agent.identity, info);
        if (JSON.stringify(next) !== JSON.stringify(agent.identity)) {
          agent.identity = next;
          void this.saveAgents().catch(() => {});
          this.render();
        }
        this.resolveAgentAvatar(agent);
      });
      if (!vscode.env.remoteName) {
        const { AutomationManager } =
          require('./core/automation/manager') as typeof import('./core/automation/manager');
        check();
        const automation = new AutomationManager(
          p.join(this.context.globalStorageUri.fsPath, 'automation'),
          () => this.render(),
          (id) => this.agents.some((a) => a.id === id && a.turbo === true),
          (id) => this.agents.find((a) => a.id === id)?.name,
        );
        this.automation = automation;
        gateway.setAutomation(automation, async (agent, engine, operation, args, signal) => {
          const active = () =>
            !signal.aborted &&
            this.gateway === gateway &&
            this.automation === automation &&
            vscode.workspace.isTrusted &&
            this.agents.includes(agent) &&
            !agent.paused &&
            agent.expires > Date.now() &&
            this.deviceFeature(engine) &&
            automation.isEnabled(engine, agent.id) &&
            !(this.automationSetup?.engine === engine && this.automationSetup.agentId === agent.id);
          if (!active()) return false;
          const policy = automation.operationPermission(engine, agent.id, operation, args);
          if (policy === 'block') return false;
          if (policy === 'allow') return true;
          const task = currentTask();
          if (task) this.activityManager.setAwaitingApproval(task.requestId, true);
          try {
            const result = await this.approvals.request(
              {
                agentId: agent.id,
                agent: agent.name,
                workspace: 'Device',
                operation: engine + '.' + operation,
                rememberable: false,
                label: task?.label,
              },
              'Device access · ' +
                agent.name +
                ' · ' +
                engine +
                ' / ' +
                operation +
                '\n\n' +
                JSON.stringify(args, null, 2).slice(0, 12000) +
                '\n\nAutomation can interact with resources outside your workspace.',
              active,
              signal,
              120000,
            );
            return (
              result === true &&
              active() &&
              automation.operationPermission(engine, agent.id, operation, args) !== 'block'
            );
          } finally {
            if (task) this.activityManager.setAwaitingApproval(task.requestId, false);
          }
        });
      }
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
          if (recovery || startup)
            throw Error('Provider binary unavailable during automatic startup or recovery');
          const consent = await this.sidebar.confirm(
            'Install cloudflared?',
            'Download the official Cloudflare CLI into DevBridge local storage. SHA-256 digest verification is required.',
            'Download & connect',
            true,
          );
          if (!consent) throw Error('Cloudflare setup cancelled');
          this.notify('info', 'Installing verified cloudflared…');
          this.render();
          cloudflared = await installCloudflared(directory, attempt.signal);
        }
      }
      let ngrok = config.inspect<string>('ngrokPath')?.globalValue || 'ngrok';
      let ngrokToken: string | undefined, ngrokConfig: string | undefined;
      if (this.provider === 'ngrok') {
        if (!ngrokSdkPath && !(await executableAvailable(ngrok))) {
          const directory = p.join(this.context.globalStorageUri.fsPath, 'bin');
          const managed = managedNgrokPath(directory);
          if (ngrok === 'ngrok' && (await executableAvailable(managed))) ngrok = managed;
          else {
            if (recovery || startup || ngrok !== 'ngrok')
              throw providerFailure('ngrok', '', 'spawn');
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
            this.notify('info', 'Installing official ngrok agent…');
            this.render();
            ngrok = windows
              ? await installNgrokWindows(attempt.signal)
              : await installNgrokUnix(directory, attempt.signal);
          }
        }
        ngrokToken = await this.context.secrets.get(NGROK_SECRET);
        check();
        if (ngrokSdkPath && (!ngrokToken || !domain))
          throw Error(
            'Native ngrok requires a saved authtoken and configured stable HTTPS hostname',
          );
        if (ngrokToken && !ngrokSdkPath) {
          const dir = this.context.globalStorageUri.fsPath;
          await fs.mkdir(dir, { recursive: true, mode: 0o700 });
          ngrokConfig = p.join(dir, 'ngrok-private.yml');
          await fs.writeFile(ngrokConfig, NGROK_CONFIG, { mode: 0o600 });
        }
      }
      check();
      this.connection.advance(3);
      this.render();
      const sdkRoots = ngrokSdkPath
        ? await Promise.all(folders.map(async (f) => (await Workspace.open(f.uri.fsPath)).root))
        : undefined;
      await verifyScope();
      const endpoint = await this.tunnel.start(
        this.provider,
        port,
        {
          cloudflared,
          ngrok,
          ngrokToken,
          ngrokConfig,
          ngrokSdkPath,
          workspaceRoots: sdkRoots,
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
          takeover: !recovery && !startup,
          confirmDomainTakeover: async (targets) => {
            if (attempt.signal.aborted || startup) return false;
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
      if (startup && this.provider !== 'Localhost' && endpoint !== new URL(domain!).origin + '/mcp')
        throw Error('Public hostname changed; automatic startup stopped');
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
      if (endpoint.startsWith('https://') && !this.oauthStorageFailed) {
        await this.activateOAuthProfile(endpoint);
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
      } else {
        this.deactivateOAuthProfile();
      }
      check();
      if (
        !recovery &&
        !startup &&
        (this.provider === 'Localhost' ||
          hasRemoteConsent(this.context.workspaceState.get('remoteAccessConsent'), key))
      ) {
        await this.context.workspaceState.update(
          'startupFolders',
          selected.map((f) => f.uri.fsPath),
        );
        await this.context.workspaceState.update(
          'startupOpenFolders',
          folders.map((f) => f.uri.fsPath),
        );
        await this.context.workspaceState.update('startupConsent', key);
      }
      await verifyScope();
      await this.saveWorkspaceRoots(false);
      await verifyScope();
      this.endpoint = endpoint;
      if (!vscode.env.remoteName)
        try {
          await this.ensureCoordinator(router);
        } catch (error) {
          this.log.appendLine(
            'Automatic window discovery unavailable: ' +
              redact(error instanceof Error ? error.message : String(error)),
          );
        }
      for (const agent of this.agents) await this.restoreDeviceGrants(agent);
      if (!recovery) {
        const stable = domain && new URL(domain).origin + '/mcp';
        if (
          !ngrokSdkPath &&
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
      if (fallbackNotice)
        this.notify('warning', 'Gateway ready with fallback', fallbackNotice + ' ' + ready);
      else this.notice = ready;
      this.render();
      if (this.router) this.promptPendingWorkspaces(this.router);
    }
    return this.endpoint;
  }
  async startApprovedOnActivation() {
    if (!vscode.workspace.isTrusted) return;
    if (await this.tryAutoJoinExistingGateway()) return;
    if (this.context.globalState.get<boolean>('autoStartApproved', false) !== true) return;
    try {
      await this.connect(undefined, true);
    } catch (error) {
      this.error = redact(error instanceof Error ? error.message : String(error));
      this.render();
    }
  }
  /** Only configuration relevant to public exposure is included; no credential values are stored. */
  private remoteConsentConfiguration() {
    const config = vscode.workspace.getConfiguration('devbridge');
    return [
      this.provider,
      this.provider === 'ngrok' ? this.context.globalState.get('ngrokUrl', '') : '',
      this.provider === 'Cloudflare Named Tunnel'
        ? this.context.globalState.get('tunnelName', '')
        : '',
      this.provider === 'Cloudflare Named Tunnel'
        ? this.context.globalState.get('tunnelUrl', '')
        : '',
      this.connectionPreference('transport', 'Automatic'),
      this.connectionPreference('legacySse', false),
      this.connectionPreference('cloudflareProtocol', 'auto'),
      this.connectionPreference('localPort', 0),
      config.get('autoReconnect', false),
      this.provider === 'ngrok' && config.inspect<string>('ngrokSdkPath')?.globalValue?.trim()
        ? ['native-sdk', config.inspect<string>('ngrokSdkPath')?.globalValue?.trim()]
        : this.provider === 'ngrok'
          ? config.inspect<string>('ngrokPath')?.globalValue || 'ngrok'
          : config.inspect<string>('cloudflaredPath')?.globalValue || 'cloudflared',
    ];
  }
  private recoverySignature() {
    const c = vscode.workspace.getConfiguration('devbridge');
    return JSON.stringify([
      this.provider,
      this.context.globalState.get('ngrokUrl', ''),
      this.context.globalState.get('tunnelName', ''),
      this.context.globalState.get('tunnelUrl', ''),
      ...['transport', 'legacySse', 'cloudflareProtocol', 'localPort'].map((k) =>
        this.connectionPreference(k, c.get(k)),
      ),
      ...['performance', 'autoReconnect'].map((k) => c.get(k)),
      ...['cloudflaredPath', 'ngrokPath', 'ngrokSdkPath'].map((k) => c.inspect(k)?.globalValue),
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
      this.notify(
        'warning',
        'Tunnel replaced',
        'Another DevBridge connection replaced this tunnel. Automatic recovery is disabled.',
      );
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
          this.notify('info', 'Reconnecting gateway', this.connection.detail);
          this.render();
        }))
      ) {
        if (!this.matchesRecovery(plan)) break;
        this.notify('info', 'Restoring verified endpoint');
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
          this.updateStatusBar();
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
    if (this.healthTimer) clearTimeout(this.healthTimer);
    this.healthTimer = undefined;
  }
  private registerRoot(
    router: WorkspaceRouter,
    workspace: Workspace,
    name: string,
    kind: 'editor' | 'folder' | 'peer',
    services?: Pick<
      Host,
      'beforeWrite' | 'diagnostics' | 'intelligence' | 'symbols' | 'activeEditor'
    >,
    peerId?: string,
    generation?: string,
  ) {
    if (this.router !== router) throw Error('Connection changed');
    const id = rootId(workspace.root);
    const memory = this.projectMemory(id);
    const editor =
      services ??
      (kind === 'editor'
        ? editorServices(workspace)
        : { beforeWrite: async (target: string) => rejectDirty(target) });
    const registry: Registry = new Registry({
      workspace,
      jobs: this.jobs,
      ...editor,
      memory,
      projectGet: () => ({ notes: memory.read().legacyNotes }),
      projectSet: async (notes, agent, signal) => {
        const revision = memory.read().revision;
        await memory.update(
          revision,
          agent.name,
          { legacyNotes: notes },
          () => router.isActive(agent) && !signal?.aborted,
        );
      },
      outputLimit: () =>
        vscode.workspace.getConfiguration('devbridge').get('maxOutputChars', 12000),
      shellPermission: () => this.shellPermission,
      shellPreference: () =>
        vscode.workspace.getConfiguration('devbridge').inspect<string>('shell')?.globalValue ||
        'auto',
      active: (a) => router.isActive(a),
      approve: async (a, op, args, signal, rememberable) => {
        const parent = (a as import('./policy').ScopedAgent).scope?.parent || a;
        const task = currentTask();
        let directoryManifest: unknown;
        if (op === 'directory.delete') {
          const request = args as { path: string; hash: string };
          const plan = await workspace.planDirectoryDelete(request.path);
          if (plan.hash !== request.hash) throw Error('Directory changed; preview again');
          directoryManifest = plan.mutations.map(({ path, expected, kind }) => ({
            path,
            hash: expected,
            kind,
          }));
        }
        const detail = formatApprovalDetail(
          a.name,
          name,
          workspace.root,
          registry.catalog().find((o) => o.id === op)?.tool || 'Tool',
          op,
          args,
          op === 'checkpoint.restore' || op === 'checkpoint.restoreChanges'
            ? registry.checkpointDetails(a, (args as { id: string }).id)
            : directoryManifest,
        );
        if (task) this.activityManager.setAwaitingApproval(task.requestId, true);
        try {
          return await this.approvals.request(
            {
              agentId: parent.id,
              agent: a.name,
              workspace: name,
              operation: op,
              rememberable,
              label: task?.label,
            },
            (task
              ? (task.source === 'agent' ? 'Agent-provided purpose: ' : 'Generated purpose: ') +
                task.label +
                '\n\n'
              : '') + detail,
            () => router.isActive(a),
            signal,
            120000,
            kind === 'editor' && op === 'checkpoint.restore'
              ? async () =>
                  showPreparedPreview(
                    await registry.prepareCheckpointPreview(a, (args as { id: string }).id),
                    () => router.isActive(a) && !signal?.aborted,
                  )
              : kind === 'editor' && previewableEdits.has(op)
                ? () =>
                    showEditPreview(
                      workspace,
                      op,
                      args,
                      () => router.isActive(a) && !signal?.aborted,
                    )
                : undefined,
          );
        } finally {
          if (task) this.activityManager.setAwaitingApproval(task.requestId, false);
        }
      },
      rememberApproval: async (a, op, key, signal) => {
        const scope = (a as import('./policy').ScopedAgent).scope;
        if (!scope || signal?.aborted || !router.isActive(a) || this.router !== router) return;
        const grant = scope.grant;
        const before = grant.rememberedCalls;
        const next = [...new Set([...(before || []), key])].slice(-300);
        grant.rememberedCalls = next;
        try {
          await this.saveAgents();
          if (
            !router.isActive(a) ||
            (this.oauthStorageFailed && scope.parent.authSource === 'oauth')
          )
            return;
          this.notice =
            'Always allow saved for ' +
            scope.parent.name +
            ' · ' +
            name +
            ' · ' +
            op +
            '. Change it in Access.';
        } catch {
          if (grant.rememberedCalls === next) grant.rememberedCalls = before;
          this.error = 'Operation allowed once; could not save the permanent permission.';
        }
        this.render();
      },
      audit: (a, op, status, ms) => {
        if (
          vscode.workspace.getConfiguration('devbridge').inspect<boolean>('persistAudit')
            ?.globalValue === true &&
          this.permissionCatalog.some((o) => o.id === op)
        )
          this.savedAudit.record({
            time: Date.now(),
            agent: a.id.split(':')[0],
            root: id,
            operation: op,
            status: status as import('./core/saved-audit').AuditEntry['status'],
            duration: ms,
          });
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
        const task = currentTask();
        this.log.appendLine(
          entry +
            (task &&
            vscode.workspace.getConfiguration('devbridge').inspect<boolean>('logTaskLabels')
              ?.globalValue === true
              ? ' · ' + task.label
              : ''),
        );
        this.activity = [entry + (task ? ' · ' + task.label : ''), ...this.activity].slice(0, 100);
        this.sidebar.activity();
      },
    });
    router.add(
      { id, name, workspace, registry, kind, peerId },
      generation || this.getRootGeneration(id),
    );
    return id;
  }
  /** Remove a registered root and invalidate associated owner-scoped state. */
  private removeRoot(id: string) {
    if (!this.router) return;
    for (const agent of this.agents) {
      if (!Object.hasOwn(agent.workspaces || {}, id)) continue;
      this.router.clearOwner(agent, id);
      delete agent.workspaces![id];
      agent.deviceGrants = {};
      this.gateway?.cancelOwner(agent.id);
    }
    for (const [uri, root] of this.editorFolderRoots) {
      if (root === id) this.editorFolderRoots.delete(uri);
    }
    this.rotateRootGeneration(id);
    const local = this.localRoots.delete(id);
    this.router.remove(id);
    this.refreshRecoveryRoots(this.router);
    if (local)
      void this.saveWorkspaceRoots(true).catch(() => {
        this.error = 'Could not save workspace removal; reconnect authorization was cleared.';
        this.render();
      });
    void this.saveAgents();
    this.render();
  }
  private workspaceAdditionActive(router: WorkspaceRouter) {
    return (
      this.router === router &&
      !!this.endpoint &&
      !this.busy &&
      !this.shutdown &&
      !this.reconnectAbort &&
      !this.joined &&
      vscode.workspace.isTrusted
    );
  }
  private async withWorkspaceConsent<T>(prompt: (signal: AbortSignal) => Promise<T>) {
    const request = new AbortController();
    this.workspaceConsent = request;
    try {
      return await prompt(request.signal);
    } finally {
      if (this.workspaceConsent === request) this.workspaceConsent = undefined;
    }
  }
  private pickWorkspaceConsent<T extends { label: string; description?: string }>(
    items: readonly T[],
    options: { title: string; placeHolder: string },
  ) {
    return this.withWorkspaceConsent((signal) =>
      this.sidebar.pick(items, { ...options, canPickMany: true, signal }),
    );
  }
  private async addAuthorizedWorkspace(
    router: WorkspaceRouter,
    workspace: Workspace,
    name: string,
    kind: 'editor' | 'folder',
    stillCurrent: () => boolean,
    editorFolderUri?: string,
    editorFolderPath?: string,
  ) {
    const active = () => this.workspaceAdditionActive(router) && stillCurrent();
    if (!active()) throw Error('Workspace or connection changed; authorize again.');
    const id = rootId(workspace.root);
    if (router.all().some((r) => r.id === id)) return;
    if (router.all().some((r) => overlaps(r.workspace.root, workspace.root)))
      throw Error('Overlapping workspace roots are not supported.');
    if (router.all().length >= 32) throw Error('Maximum 32 authorized roots');
    // A newly authorized registration must not resurrect previously saved agent grants.
    const generation = randomUUID();
    const entry = await describeWorkspaceRoot(
      workspace,
      editorFolderPath || workspace.root,
      name,
      kind,
      generation,
    );
    if (!active()) throw Error('Workspace or connection changed; authorize again.');
    await reopenWorkspaceRoot(entry, this.openEditorPaths());
    if (!active()) throw Error('Workspace or connection changed; authorize again.');
    this.registerRoot(router, workspace, name, kind, undefined, undefined, generation);
    this.localRoots.set(id, entry);
    if (editorFolderUri) this.editorFolderRoots.set(editorFolderUri, id);
    const registered = () =>
      this.router === router &&
      router.all().some((r) => r.id === id && r.generation === generation);
    try {
      await this.context.workspaceState.update('rootGenerations', {
        ...this.context.workspaceState.get<Record<string, string>>('rootGenerations', {}),
        [id]: generation,
      });
      if (!registered()) return;
      await this.saveWorkspaceRoots(true);
      if (registered()) this.refreshRecoveryRoots(router);
    } catch {
      if (registered()) this.removeRoot(id);
      throw Error('Could not persist workspace registration; access was not granted.');
    }
    if (!registered()) return;
    this.notify(
      'info',
      'Workspace registered',
      name + ' has no agent access until explicitly granted.',
      10000,
    );
    this.render();
    const current = () => active() && registered();
    if (!current()) return;
    const eligible = this.agents.filter((a) => a.expires > Date.now() && !a.paused);
    if (!eligible.length) return;
    const revision = this.accessModel().revision;
    const chosen = await this.pickWorkspaceConsent(
      eligible.map((agent) => ({
        label: agent.name,
        description: `${agent.turbo ? 'Turbo enabled' : 'Current default permissions'} · ${agent.id.slice(0, 8)}`,
        agent,
      })),
      {
        title: `Grant agent access to ${name}`,
        placeHolder: 'Select trusted agents, or cancel to leave the workspace unshared',
      },
    );
    if (!chosen?.length) return;
    if (!current() || this.accessModel().revision !== revision)
      throw Error('Workspaces or permissions changed; use Access to grant again.');
    const approved = await this.withWorkspaceConsent((signal) =>
      this.sidebar.confirm(
        `Grant ${chosen.length} agent(s) access to ${name}?`,
        `${workspace.root}\nNew grants use current default permissions. Turbo agents have unattended access in every authorized workspace, subject to shell policy. Other agents will not receive access.`,
        'Grant access',
        true,
        signal,
      ),
    );
    if (!approved) return;
    if (
      !current() ||
      this.accessModel().revision !== revision ||
      chosen.some(
        ({ agent }) => !this.agents.includes(agent) || agent.paused || agent.expires <= Date.now(),
      )
    )
      throw Error('Workspaces or permissions changed; use Access to grant again.');
    const created = chosen.map(({ agent }) => ({
      agent,
      grant: this.grantsWithDefaults(router, [id], this.rules)[id],
      previous: agent.workspaces?.[id],
    }));
    for (const { agent, grant } of created) {
      agent.workspaces ??= {};
      agent.workspaces[id] = grant;
    }
    try {
      await this.saveAgents();
    } catch {
      for (const { agent, grant, previous } of created) {
        if (agent.workspaces?.[id] !== grant) continue;
        router.clearOwner(agent, id);
        if (previous) agent.workspaces[id] = previous;
        else delete agent.workspaces[id];
        this.approvals.cancelAgent(agent.id);
        this.gateway?.cancelOwner(agent.id);
      }
      await this.saveAgents().catch(() => {});
      throw Error('Could not persist workspace grants; new access was revoked.');
    }
    if (current()) this.notice = `Granted ${name} to ${chosen.length} agent(s).`;
    this.render();
  }
  private async authorizeOpenFolders(
    router: WorkspaceRouter,
    folders: readonly vscode.WorkspaceFolder[],
    revision: number,
    automatic = false,
  ) {
    const active = () =>
      this.workspaceAdditionActive(router) && this.workspaceAdditions.current(revision);
    if (!active()) return;
    const candidates: {
      label: string;
      description: string;
      folder: vscode.WorkspaceFolder;
      workspace: Workspace;
    }[] = [];
    const seen = new Set<string>();
    for (const folder of folders) {
      if (folder.uri.scheme !== 'file') continue;
      try {
        const workspace = await Workspace.open(folder.uri.fsPath);
        if (!active()) return;
        const id = rootId(workspace.root);
        if (seen.has(id) || router.all().some((r) => overlaps(r.workspace.root, workspace.root)))
          continue;
        seen.add(id);
        candidates.push({ label: folder.name, description: workspace.root, folder, workspace });
      } catch {
        /* Invalid or removed folders cannot be authorized. */
      }
    }
    if (!active() || !candidates.length) return;
    // An existing sidebar form owns the UI; retry the pending additions when it becomes idle.
    if (automatic && !this.sidebar.readyForApproval) return false;
    const selected = await this.pickWorkspaceConsent(candidates, {
      title: 'Authorize open workspace folders',
      placeHolder: 'Select folders to register, or cancel to keep them private',
    });
    if (!selected?.length || !active()) return;
    for (const item of selected) {
      if (!active()) return;
      const stillCurrent = () =>
        active() &&
        !!vscode.workspace.workspaceFolders?.some(
          (f) => f.uri.toString() === item.folder.uri.toString(),
        );
      try {
        if (!stillCurrent()) continue;
        const workspace = await Workspace.open(item.folder.uri.fsPath);
        if (workspace.root !== item.workspace.root || !stillCurrent()) continue;
        await this.addAuthorizedWorkspace(
          router,
          workspace,
          item.folder.name,
          'editor',
          stillCurrent,
          item.folder.uri.toString(),
          item.folder.uri.fsPath,
        );
      } catch (error) {
        this.error = error instanceof Error ? error.message : 'Could not authorize workspace';
        this.render();
      }
    }
  }
  async manageWorkspaces() {
    await this.sidebar.navigate('Access', 'workspaces');
  }
  private async manageWorkspace(choice: 'addOpen' | 'addFolder') {
    const router = this.router;
    if (!router || !this.workspaceAdditionActive(router)) return;
    if (choice === 'addOpen') {
      await this.workspaceAdditions.enqueue(async () => {
        const { revision } = this.workspaceAdditions.snapshot();
        await this.authorizeOpenFolders(router, vscode.workspace.workspaceFolders || [], revision);
        this.workspaceAdditions.finish(revision);
      });
    } else {
      const selection = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Choose project folder',
      });
      if (
        !selection?.length ||
        !this.workspaceAdditionActive(router) ||
        selection[0].scheme !== 'file'
      )
        return;
      const workspace = await Workspace.open(selection[0].fsPath);
      const confirm = await this.sidebar.confirm(
        'Authorize this additional project folder?',
        workspace.root +
          '\nNative file, Git and approved command tools are available. Editor intelligence is unavailable; unsaved buffers in other windows cannot be detected. All workspaces use the same permission rules. Existing agents receive no access until granted.',
        'Authorize folder',
        true,
      );
      if (confirm) {
        await this.workspaceAdditions.enqueue(async () => {
          if (!this.workspaceAdditionActive(router)) return;
          const current = await Workspace.open(selection[0].fsPath);
          if (current.root !== workspace.root) throw Error('Folder changed; authorize again.');
          await this.addAuthorizedWorkspace(
            router,
            current,
            p.basename(current.root),
            'folder',
            () => true,
          );
        });
      }
    }
    this.render();
  }
  private async windowPairing(create: boolean): Promise<WindowPairing | undefined> {
    const read = async () => {
      const raw = await this.context.secrets.get(WINDOW_PAIRING_SECRET);
      if (!raw) return undefined;
      try {
        return z
          .object({
            socket: z.string().min(1).max(512),
            key: z.string().regex(/^[A-Za-z0-9_-]{32,64}$/),
          })
          .strict()
          .parse(JSON.parse(raw));
      } catch {
        await this.context.secrets.delete(WINDOW_PAIRING_SECRET);
        return undefined;
      }
    };
    const existing = await read();
    if (existing || !create || vscode.env.remoteName) return existing;
    const hex = createHash('sha256')
      .update(this.context.globalStorageUri.toString())
      .digest('hex')
      .slice(0, 32);
    const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    const pairing: WindowPairing = {
      socket:
        process.platform === 'win32'
          ? String.raw`\\.\pipe\devbridge-${id}`
          : p.join(tmpdir(), `devbridge-ipc-${id}`, 'socket'),
      key: randomBytes(32).toString('base64url'),
    };
    await this.context.secrets.store(WINDOW_PAIRING_SECRET, JSON.stringify(pairing));
    return pairing;
  }
  private async windowCoordinatorAvailable(pairing: WindowPairing) {
    return new Promise<boolean>((resolve) => {
      const socket = net.createConnection(pairing.socket);
      let settled = false;
      const finish = (available: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        resolve(available);
      };
      const timer = setTimeout(() => finish(false), 750);
      socket.once('connect', () => finish(true));
      socket.once('error', () => finish(false));
    });
  }
  private async ensureCoordinator(router: WorkspaceRouter) {
    if (this.coordinator) return this.coordinator;
    const pairing = await this.windowPairing(true);
    if (!pairing) throw Error('Persistent local window pairing is unavailable');
    const coordinator = new WindowCoordinator(
      (peer) => this.authorizePeer(router, peer),
      (id) => {
        if (this.router === router)
          for (const root of router.all().filter((r) => r.peerId === id)) this.removeRoot(root.id);
      },
      pairing,
    );
    this.coordinator = coordinator;
    try {
      await coordinator.start();
    } catch (error) {
      if (this.coordinator === coordinator) this.coordinator = undefined;
      await coordinator.close();
      throw error;
    }
    if (this.router !== router || this.coordinator !== coordinator) {
      await coordinator.close();
      throw Error('Gateway changed while starting window discovery');
    }
    return coordinator;
  }
  private async tryAutoJoinExistingGateway() {
    if (this.busy || this.endpoint || this.joined || !vscode.workspace.isTrusted) return false;
    try {
      const pairing = await this.windowPairing(false);
      if (!pairing || !(await this.windowCoordinatorAvailable(pairing))) return false;
      await this.joinGateway(windowPairingCode(pairing));
      return true;
    } catch (error) {
      this.log.appendLine(
        'Automatic window join failed: ' +
          redact(error instanceof Error ? error.message : String(error)),
      );
      return false;
    }
  }
  async shareGateway() {
    const router = this.router;
    if (!router || !this.endpoint || this.busy) return;
    const coordinator = await this.ensureCoordinator(router);
    await vscode.env.clipboard.writeText(coordinator.issuePairing());
    this.notify(
      'info',
      'Window pairing code copied',
      'Another VS Code window in this profile can join automatically, or paste this code into Join existing gateway.',
      180000,
    );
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
            diagnostics: (filter: import('./core/diagnostics-filter').DiagnosticsFilter) =>
              peer.call(item.id, 'diagnostics', filter),
            activeEditor: () => peer.call(item.id, 'activeEditor', {}),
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
      this.refreshRecoveryRoots(router);
      this.render();
      return true;
    });
  }
  async joinGateway(pairingCode?: string) {
    if (this.busy || this.endpoint || this.joined) return;
    if (!vscode.workspace.isTrusted) throw Error('Workspace is not trusted');
    const attempt = new AbortController();
    this.attempt = attempt;
    this.busy = true;
    this.render();
    try {
      const code =
        pairingCode ||
        (await this.sidebar.input({
          title: 'Join existing DevBridge gateway',
          password: true,
          prompt: 'Paste the pairing code from your other VS Code window',
        }));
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
        if (method === 'activeEditor') {
          z.object({}).strict().parse(args);
          return entry.editor.activeEditor();
        }
        if (method === 'diagnostics') {
          return entry.editor.diagnostics(diagnosticsFilter.parse(args));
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
      return true;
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
    const profileOptions = (Object.keys(webClients) as ClientProfile[])
      .filter((id) => connectionMethods(id, !!oauth, this.legacyEnabled).length)
      .map((id) => ({
        value: id,
        label: webClients[id].name,
        description: webClients[id].instructions,
      }));
    const fields: Field[] = [
      { key: 'client', label: 'Web AI client', kind: 'tabs', options: profileOptions },
      ...profileOptions.flatMap(({ value }): Field[] => {
        const modes = connectionMethods(value, !!oauth, this.legacyEnabled).map((m) => ({
          value: m,
          label: methodLabels[m],
          description: methodGuide(value, m),
        }));
        const key = 'method_' + value;
        const redirectModes = value === 'token' ? ['manual', 'dcr'] : ['manual'];
        return [
          {
            key,
            label: 'Authentication',
            kind: 'select',
            options: modes,
            link: clientLink(value),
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
          'Choose OAuth or the existing token system. OAuth requires local approval and persists at the same HTTPS URL until expiry or revocation. Default operation overrides also apply. Preset: ' +
          this.preset +
          '.' +
          (this.shellPermission === 'allow' && this.rules.execute !== 'block'
            ? ' Shell scripts are allowed without per-call review.'
            : ''),
        fields,
        initial: {
          client: profileOptions.some(
            (p) => p.value === this.context.globalState.get('lastAgentClient', 'claude'),
          )
            ? this.context.globalState.get('lastAgentClient', 'claude')
            : profileOptions[0].value,
          ...Object.fromEntries(
            profileOptions.flatMap(({ value }) => [
              ['method_' + value, connectionMethods(value, !!oauth, this.legacyEnabled)[0]],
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
    const method = String(result['method_' + profile]) as Method;
    if (!connectionMethods(profile, !!oauth, this.legacyEnabled).includes(method))
      throw Error('Unsupported client authentication method');
    const customName = String(result.name || '').trim();
    const name =
      customName ||
      webClients[profile].name +
        ' · ' +
        new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (['cimd', 'dcr', 'manual'].includes(method)) {
      if (!oauth || this.oauth !== oauth) throw Error('OAuth requires a connected HTTPS gateway');
      const endpoint = this.endpoint;
      const grants = this.grantsWithDefaults(router, ids, rules);
      const overrideSnapshot = JSON.stringify([
        this.defaultOverrides,
        this.defaultToolRules,
        this.defaultReviewAllows,
      ]);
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
                  ...Object.entries(this.defaultToolRules).map(([tool, decision]) => ({
                    label: 'Tool group · ' + tool,
                    decision,
                  })),
                  ...ids.flatMap((id) =>
                    (grants[id].reviewAllows || []).map((op) => ({
                      label:
                        (roots.find((r) => r.id === id)?.name || 'Workspace') +
                        ' · ' +
                        op +
                        ' (unattended opt-in)',
                      decision: 'allow' as const,
                    })),
                  ),
                  ...ids.flatMap((id) =>
                    Object.entries(grants[id].overrides || {}).map(([op, decision]) => ({
                      label:
                        (roots.find((r) => r.id === id)?.name || 'Workspace') +
                        ' · ' +
                        op +
                        ' (override)',
                      decision,
                    })),
                  ),
                ],
                lifetime: hours === 0 ? 'Until revoked' : hours + ' hours',
                warning:
                  (shell === 'allow' && snapshot.execute !== 'block') ||
                  ids.some((id) => grants[id].reviewAllows?.length)
                    ? 'Selected permissions may allow commands, file changes and other operations without individual review. Only authorize a trusted agent.'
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
            JSON.stringify([
              this.defaultOverrides,
              this.defaultToolRules,
              this.defaultReviewAllows,
            ]) !== overrideSnapshot ||
            this.shellPermission !== shell ||
            !ids.every((id) =>
              router.all().some((r) => r.id === id && r.generation === grants[id]?.generation),
            )
          )
            return;
          const { agent } = issueAgent(name, snapshot, hours, grants, 'oauth');
          agent.identity = oauthIdentity(profile);
          this.registerAgent(agent);
          return agent;
        },
        String(result['redirect_' + profile] || ''),
        result['secret_' + profile] === true,
      );
      await vscode.env.clipboard.writeText(endpoint);
      void this.context.globalState.update('lastAgentClient', profile);
      this.notice = 'MCP URL copied.';
      this.render();
      await this.sidebar.ask(
        {
          kind: 'oauth-setup',
          title: 'Connect ' + webClients[profile].name,
          description: methodGuide(profile, method),
          links: [clientLink(profile)],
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
    const format = method as CredentialFormat;
    if (
      ![
        'direct',
        'json',
        'bearer',
        'header',
        'legacy',
        'geminiCli',
        'vscode',
        'cursor',
        'claudeCode',
      ].includes(format) ||
      (format === 'legacy' && !this.legacyEnabled)
    )
      throw Error('Unsupported connection format');
    const direct = format === 'direct';
    const { agent, token } = issueAgent(
      name,
      rules,
      hours,
      this.grantsWithDefaults(router, ids, rules),
      direct ? 'direct' : 'manual',
    );
    agent.identity = manualIdentity(
      profile === 'token'
        ? (
            {
              geminiCli: 'gemini',
              vscode: 'vscode',
              cursor: 'cursor',
              claudeCode: 'claude',
            } as Record<string, string>
          )[format] || 'unknown'
        : profile,
    );
    this.registerAgent(agent);
    try {
      await vscode.env.clipboard.writeText(credentialText(this.endpoint, token, format));
    } catch (e) {
      void this.revoke(agent).catch(() => {});
      throw e;
    }
    void this.context.globalState.update('lastAgentClient', result.client);
    this.notice = direct
      ? 'Private connection URL copied. Paste into your compatible MCP client with No authentication.'
      : format === 'bearer'
        ? 'Bearer token copied. Use as an Authorization: Bearer header.'
        : format === 'header'
          ? 'Authorization header value copied.'
          : format === 'legacy'
            ? 'Legacy SSE configuration copied.'
            : 'MCP JSON configuration copied. Paste into your client configuration.';
    this.render();
    const endpoint = this.endpoint;
    await this.sidebar.ask(
      {
        kind: 'form',
        title: 'Connect ' + webClients[profile].name,
        description: methodGuide(profile, method),
        links: [clientLink(profile)],
        copyActions: [
          ...(direct
            ? []
            : [
                {
                  key: 'endpoint' as const,
                  label: 'MCP URL',
                  description: 'Clean URL without a credential.',
                },
              ]),
          {
            key: 'credential',
            label: direct
              ? 'Private MCP URL'
              : format === 'header'
                ? 'Authorization value (Bearer …)'
                : !['direct', 'header', 'bearer'].includes(format)
                  ? 'MCP configuration'
                  : 'Raw bearer token',
            description: 'Private credential. Copy only into the client.',
          },
        ],
        fields: [],
        initial: {},
        submit: 'Done',
        cancelLabel: 'Close',
      },
      120000,
      undefined,
      undefined,
      async (key) => {
        if (
          this.endpoint !== endpoint ||
          !this.agents.includes(agent) ||
          agent.paused ||
          agent.expires <= Date.now()
        )
          throw Error('Credential unavailable');
        await vscode.env.clipboard.writeText(
          key === 'endpoint' ? endpoint : credentialText(endpoint, token, format),
        );
      },
    );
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
      this.notify('info', 'No saved credentials to revoke.', undefined, 6500);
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
  async manageAgents() {
    await this.sidebar.navigate('Agents');
  }
  private promptPendingWorkspaces(router: WorkspaceRouter) {
    if (
      this.workspacePromptScheduled ||
      !this.workspaceAdditionActive(router) ||
      !this.sidebar.readyForApproval ||
      !this.workspaceAdditions.snapshot().folders.length
    )
      return;
    this.workspacePromptScheduled = true;
    void this.workspaceAdditions
      .enqueue(async () => {
        if (!this.workspaceAdditionActive(router) || !this.sidebar.readyForApproval) return;
        const { folders, revision } = this.workspaceAdditions.snapshot();
        try {
          const result = await this.authorizeOpenFolders(router, folders, revision, true);
          if (result !== false) this.workspaceAdditions.finish(revision);
        } catch (error) {
          this.workspaceAdditions.finish(revision);
          this.error = error instanceof Error ? error.message : 'Workspace authorization failed';
          this.render();
        }
      })
      .finally(() => {
        this.workspacePromptScheduled = false;
        if (this.router) this.promptPendingWorkspaces(this.router);
      });
  }
  async foldersChanged(event: vscode.WorkspaceFoldersChangeEvent) {
    this.workspaceConsent?.abort();
    this.workspaceAdditions.change(
      event.added.filter((folder) => folder.uri.scheme === 'file'),
      event.removed.filter((folder) => folder.uri.scheme === 'file'),
    );
    if (this.joined) {
      // A joined editor window must re-offer its current roots after a project switch.
      // Closing the peer first makes the owner revoke the previous roots before approval.
      if (event.added.length || event.removed.length) {
        await this.disconnect();
        if (
          event.added.some((folder) => folder.uri.scheme === 'file') &&
          vscode.workspace.isTrusted
        )
          await this.tryAutoJoinExistingGateway();
      }
      return;
    }
    if (this.busy) {
      if (event.removed.length) await this.disconnect();
      return;
    }
    const router = this.router;
    if (!router) return;
    // Revoke synchronously using the registration's original URI, not a fresh realpath.
    // A removed folder may no longer exist or its symlink may have been retargeted.
    for (const folder of event.removed) {
      const id = this.editorFolderRoots.get(folder.uri.toString());
      if (id) this.removeRoot(id);
    }
    if (this.router !== router) return;
    const pendingFolders = this.workspaceAdditions.snapshot().folders.length;
    if (shouldDisconnectWhenNoWorkspaces(router.all().length, pendingFolders))
      await this.disconnect();
    else {
      // Keep the gateway, MCP endpoint and connected agents alive while a replacement
      // folder is awaiting explicit authorization. Removed roots are already revoked.
      this.render();
      this.promptPendingWorkspaces(router);
    }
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
    this.workspaceConsent?.abort();
    this.workspaceAdditions.clear();
    this.editorFolderRoots.clear();
    this.localRoots.clear();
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
      void this.revoke(a).catch(() => {});
    const persisted = this.saveAgents().catch(() => {
      this.log.appendLine('Credential state could not be saved during shutdown.');
    });
    this.router?.clear();
    this.router = undefined;
    const stoppingJobs = this.jobs.stopAll();
    const gateway = this.gateway;
    this.gateway = undefined;
    this.automation = undefined;
    const settled = await Promise.allSettled([
      this.tunnel.stop(),
      gateway?.stop(),
      coordinator?.close(),
      stoppingJobs,
      persisted,
      this.rootSaveTail,
    ]);
    await this.oauthVault?.flush();
    await this.savedAudit
      .flush()
      .catch(() => this.log.appendLine('Persistent audit flush failed.'));
    this.invalidateLocalProjects();
    this.render();
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
    if (this.jobs.running)
      throw Error('Previous jobs are still stopping; reconnect only after they exit.');
  }
  private async restoreDeviceGrants(agent: Agent) {
    const manager = this.automation;
    if (
      !manager ||
      !vscode.workspace.isTrusted ||
      agent.expires <= Date.now() ||
      !this.router?.all().some((r) => agent.workspaces?.[r.id]?.generation === r.generation)
    )
      return;
    let changed = false;
    for (const engine of ['browser', 'computer'] as const) {
      const grant = agent.deviceGrants?.[engine];
      if (!grant) continue;
      if (!deviceGrantMatches(engine, grant)) {
        delete agent.deviceGrants![engine];
        changed = true;
        continue;
      }
      if (!this.deviceFeature(engine) || agent.paused || manager.isEnabled(engine, agent.id))
        continue;
      try {
        manager.restoreGrant(engine, agent.id, grant);
      } catch {
        delete agent.deviceGrants![engine];
        changed = true;
        this.log.appendLine('Saved device grant not restored: fresh authorization required.');
      }
    }
    if (changed) await this.saveAgents();
  }
  private async persistDeviceGrant(
    agent: Agent,
    engine: 'browser' | 'computer',
    manager: AutomationManager,
  ) {
    if (!this.agents.includes(agent)) throw Error('Credential unavailable');
    const previous = agent.deviceGrants;
    const grants = { ...previous };
    const rule = manager.permissionRule(engine, agent.id);
    if (rule === 'block') delete grants[engine];
    else
      grants[engine] = {
        rule,
        overrides: manager.overrides(engine, agent.id),
        ...(engine === 'computer' ? { provider: computerGrantProvider() } : {}),
      };
    agent.deviceGrants = grants;
    try {
      await this.saveAgents();
      if (!this.agents.includes(agent)) throw Error('Credential storage unavailable');
    } catch (error) {
      // Do not leave an unpersisted authorization active.
      await manager.revoke(engine, agent.id);
      delete grants[engine];
      await this.saveAgents().catch(() => {});
      throw error;
    }
  }
  private deviceFeature(engine: 'browser' | 'computer') {
    return (
      !vscode.env.remoteName &&
      (engine !== 'computer' || cuaEnabled) &&
      this.context.workspaceState.get<boolean>('deviceFeature.' + engine, false) === true
    );
  }
  private async setDeviceFeature(engine: 'browser' | 'computer', enabled: boolean) {
    if (
      vscode.env.remoteName ||
      this.joined ||
      this.busy ||
      this.shutdown ||
      this.reconnectAbort ||
      !vscode.workspace.isTrusted ||
      this.automationSetup
    )
      throw Error('Device settings unavailable');
    if (engine === 'computer' && enabled && !cuaEnabled)
      throw Error('ComputerUse is unavailable on this build or platform');
    if (this.deviceFeature(engine) === enabled) return;
    const manager = this.automation;
    if (!enabled && manager) {
      const owners = this.agents.filter((a) => manager.isEnabled(engine, a.id));
      const stopping = manager.stop(engine);
      for (const agent of owners) {
        this.approvals.cancelAgent(agent.id);
        this.gateway?.cancelOwner(agent.id, false);
      }
      await stopping;
    }
    if (!enabled) await this.context.workspaceState.update('deviceFeature.' + engine, false);
    // A deliberate off/on cycle never reactivates previous grants, even after a failed write.
    for (const agent of this.agents) if (agent.deviceGrants) delete agent.deviceGrants[engine];
    await this.saveAgents();
    if (enabled) await this.context.workspaceState.update('deviceFeature.' + engine, true);
    this.notice =
      (engine === 'browser' ? 'BrowserUse' : 'ComputerUse') +
      (enabled ? ' enabled. Grant access in Permissions.' : ' disabled. Device access revoked.');
    this.render();
  }
  /** Local command palette entry; no remote operation may grant device access. */
  async manageAutomation() {
    await this.sidebar.navigate('Settings');
  }

  private async configureAutomation(
    agent: Agent,
    engine: 'browser' | 'computer',
    requested?: 'inherit' | 'allow' | 'ask' | 'block',
  ) {
    const automation = this.automation;
    const gateway = this.gateway;
    const label =
      engine === 'browser'
        ? 'BrowserUse'
        : cuaMacPreview
          ? 'ComputerUse (Cua Mac preview)'
          : 'ComputerUse (Cua Driver)';
    const active = () =>
      !!automation &&
      !!gateway &&
      this.automation === automation &&
      this.gateway === gateway &&
      !!this.endpoint &&
      !this.busy &&
      !this.shutdown &&
      !this.joined &&
      this.deviceFeature(engine) &&
      vscode.workspace.isTrusted &&
      this.agents.includes(agent) &&
      !agent.paused &&
      agent.expires > Date.now();
    if (!automation || !gateway || !active() || this.automationSetup)
      throw Error('Device automation is unavailable');
    const before = automation.permissionRule(engine, agent.id);
    const turbo = agent.turbo === true;
    const answer =
      requested === undefined
        ? await this.sidebar.ask({
            title: label + ' · ' + agent.name,
            description:
              'Device access is outside workspace permissions. Inherit follows Turbo (Allow), otherwise Ask. Explicit rules override Inherit. Deny disables the engine. ' +
              (engine === 'computer'
                ? cuaMacPreview
                  ? 'Native development preview: foreground input is disabled, and safety stops require reauthorization.'
                  : 'Grants persist for this provider; foreground operations always require approval. A safety stop or unclean shutdown requires reauthorization.'
                : 'Grants are saved for this credential; active sessions end when the gateway stops.'),
            fields: [
              {
                key: 'policy',
                label: 'Permission',
                kind: 'segments',
                required: true,
                options: [
                  { value: 'inherit', label: 'Inherit' },
                  { value: 'allow', label: 'Allow' },
                  { value: 'ask', label: 'Ask' },
                  { value: 'block', label: 'Deny' },
                ],
              },
            ],
            initial: { policy: before },
            submit: 'Save permission',
            cancelLabel: 'Cancel',
            danger: true,
          })
        : { policy: requested };
    if (!answer) return;
    const policy = answer.policy;
    if (policy !== 'inherit' && policy !== 'allow' && policy !== 'ask' && policy !== 'block')
      throw Error('Invalid device permission');
    if (
      !active() ||
      automation.permissionRule(engine, agent.id) !== before ||
      this.automationSetup ||
      (agent.turbo === true) !== turbo
    )
      throw Error('Agent or device permission changed');
    if (policy === before) return;
    if (policy === 'block') {
      const closing = automation.revoke(engine, agent.id);
      this.approvals.cancelAgent(agent.id);
      gateway.cancelOwner(agent.id, false);
      await closing;
      await this.persistDeviceGrant(agent, engine, automation);
      this.notify('warning', label + ' denied.', undefined, 10000);
      this.render();
      return;
    }
    if (before === 'block' || policy === 'allow' || (policy === 'inherit' && turbo)) {
      if (
        !(await this.sidebar.confirm(
          'Authorize ' + label + ' for ' + agent.name + '?',
          'DevBridge will reuse or install the pinned engine and its dependencies. Device access extends outside your workspace. ' +
            (engine === 'computer'
              ? cuaMacPreview
                ? 'Native Cua development preview. Foreground input is disabled. Pause ends the runtime; Resume starts a fresh one. Safety stops require reauthorization. '
                : 'Cua Driver: authorization persists across a clean reload; every foreground takeover requires local approval. Safety stops require reauthorization. Pause ends the runtime; Resume starts a fresh one. '
              : '') +
            (policy === 'inherit'
              ? 'Inherit allows unattended actions in Turbo; otherwise actions require local review.'
              : policy === 'allow'
                ? 'Actions can run without individual approval.'
                : 'Actions require local review.'),
          'Authorize',
          true,
        ))
      )
        return;
      if (
        !active() ||
        automation.permissionRule(engine, agent.id) !== before ||
        this.automationSetup ||
        (agent.turbo === true) !== turbo
      )
        throw Error('Agent or device permission changed');
    }
    if (before === 'block') {
      this.automationSetup = { engine, agentId: agent.id };
      this.notify('info', 'Preparing ' + label + '…');
      this.render();
      try {
        await automation.enable(engine, agent.id);
        if (
          !active() ||
          !automation.isEnabled(engine, agent.id) ||
          (agent.turbo === true) !== turbo
        ) {
          await automation.revoke(engine, agent.id);
          return;
        }
        automation.setPermission(engine, agent.id, policy);
        await this.persistDeviceGrant(agent, engine, automation);
        this.notify('success', label + ' ready', 'Refresh the MCP tool list in your agent.', 15000);
      } catch (error) {
        this.notice = '';
        this.error =
          label +
          ' setup failed: ' +
          redact(error instanceof Error ? error.message : 'Unknown error');
      } finally {
        this.automationSetup = undefined;
        this.render();
      }
    } else {
      automation.setPermission(engine, agent.id, policy);
      automation.resetOperationPermissions(engine, agent.id);
      this.approvals.cancelAgent(agent.id);
      gateway.cancelOwner(agent.id, false);
      await this.persistDeviceGrant(agent, engine, automation);
      this.notice = label + ' permission saved.';
      this.render();
    }
  }
  async dispose() {
    this.disposing = true;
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
/**
 * Move installation-wide DevBridge settings out of workspace storage.
 * Workspace registrations, project memory, consent and root generations remain
 * workspace-scoped; only reusable agent/configuration state is shared.
 */
async function migrateSharedState(context: vscode.ExtensionContext) {
  const legacy = context.workspaceState;
  const shared = context.globalState;
  const keys = [
    'preset',
    'rules',
    'defaultOperationOverrides',
    'defaultToolRules',
    'defaultReviewAllows',
    'provider',
    'shellPermission',
    'captureToolDetails',
    'setupComplete',
    'autoStartApproved',
    'customAgentAvatars',
    'ngrokUrl',
    'tunnelName',
    'tunnelUrl',
  ];
  for (const key of [...keys, ...legacy.keys().filter((key) => key.startsWith('connection:'))]) {
    if (shared.get(key) === undefined && legacy.get(key) !== undefined)
      await shared.update(key, legacy.get(key));
  }
  if (legacy.get('connection:localPort') === 0 && shared.get('connection:localPort') === 0)
    await shared.update('connection:localPort', 39231);
  const oldAgents = parsePersistedAgents(legacy.get('persistedAgents', []));
  const sharedAgents = parsePersistedAgents(shared.get('persistedAgents', []));
  if (oldAgents.length) {
    const merged = new Map<string, Agent>();
    for (const agent of [...oldAgents, ...sharedAgents]) {
      const previous = merged.get(agent.id);
      merged.set(
        agent.id,
        previous
          ? {
              ...agent,
              ...previous,
              workspaces: { ...(agent.workspaces || {}), ...(previous.workspaces || {}) },
              deviceGrants: { ...(agent.deviceGrants || {}), ...(previous.deviceGrants || {}) },
            }
          : agent,
      );
    }
    await shared.update('persistedAgents', [...merged.values()].map(serializePersistedAgent));
  }
}
export async function activate(context: vscode.ExtensionContext) {
  if (process.env.DEVBRIDGE_STARTUP_BENCHMARK === '1')
    performance.mark('devbridge.activation.start');
  await migrateSharedState(context);
  registerEditPreview(context);
  controller = new Controller(context);
  await controller.initializeOAuth();
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('devbridge.connection', controller.sidebar),
    vscode.commands.registerCommand('devbridge.connect', () => controller?.connect()),
    vscode.commands.registerCommand('devbridge.toggleGateway', () => controller?.toggleGateway()),
    vscode.commands.registerCommand('devbridge.quickActions', () => controller?.quickActions()),
    vscode.commands.registerCommand('devbridge.automation', () => controller?.manageAutomation()),
    vscode.commands.registerCommand('devbridge.localServices', () =>
      controller?.manageLocalServices(),
    ),
    vscode.commands.registerCommand('devbridge.copyEndpoint', () =>
      controller?.localAction('copyEndpoint'),
    ),
    vscode.commands.registerCommand('devbridge.connectAgent', () => controller?.localAction('add')),
    vscode.commands.registerCommand('devbridge.openSettings', () =>
      controller?.localAction('settings'),
    ),
    vscode.commands.registerCommand('devbridge.openActivity', () =>
      controller?.sidebar.navigate('Activity'),
    ),
    vscode.commands.registerCommand('devbridge.openOutput', () =>
      controller?.localAction('output'),
    ),
    vscode.commands.registerCommand('devbridge.connectionSetup', () =>
      controller?.localAction('provider'),
    ),
    vscode.commands.registerCommand('devbridge.openControlCenter', () =>
      controller?.sidebar.focus(),
    ),
    vscode.commands.registerCommand('devbridge.prepareUninstall', () =>
      controller?.localAction('resetWorkspace'),
    ),
    vscode.commands.registerCommand('devbridge.disconnect', () => controller?.disconnect()),
    vscode.commands.registerCommand('devbridge.restart', () => controller?.restart()),
    vscode.commands.registerCommand('devbridge.permissions', () => controller?.permissions()),
    vscode.commands.registerCommand('devbridge.agents', () => controller?.manageAgents()),
    vscode.commands.registerCommand('devbridge.workspaces', () => controller?.manageWorkspaces()),
    vscode.commands.registerCommand('devbridge.shareGateway', () => controller?.shareGateway()),
    vscode.commands.registerCommand('devbridge.joinGateway', () => controller?.joinGateway()),
    vscode.workspace.onDidChangeWorkspaceFolders((event) => {
      void controller?.foldersChanged(event);
      controller?.invalidateLocalProjects();
    }),
  );
  void controller.startApprovedOnActivation();
  if (process.env.DEVBRIDGE_STARTUP_BENCHMARK === '1') performance.mark('devbridge.activation.end');
}
export async function deactivate() {
  await controller?.dispose();
}
