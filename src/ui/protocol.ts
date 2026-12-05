import type { ActivityRecord } from '../core/activity';
import type { Notice } from '../core/notifications';
import type { ConnectionState } from '../core/connection-state';
import { z } from 'zod';
import type { Rules, Decision } from '../policy';
import type { AccessModel } from '../core/access-model';
import { setupLinkKeys, type SetupLink } from '../core/setup-guide';
export const permissionSchema = z
  .object({
    read: z.enum(['allow', 'ask', 'block']),
    edit: z.enum(['allow', 'ask', 'block']),
    delete: z.enum(['allow', 'ask', 'block']),
    execute: z.enum(['allow', 'ask', 'block']),
    gitWrite: z.enum(['allow', 'ask', 'block']),
    external: z.enum(['allow', 'ask', 'block']),
  })
  .strict();
export type Value = string | string[] | number | boolean;
export type Values = Record<string, Value>;
export interface Option {
  value: string;
  label: string;
  description?: string;
  apply?: Values;
}
export interface Field {
  key: string;
  label: string;
  kind:
    | 'choice'
    | 'select'
    | 'multi'
    | 'text'
    | 'password'
    | 'textarea'
    | 'number'
    | 'checkbox'
    | 'segments'
    | 'tabs';
  description?: string;
  link?: SetupLink;
  placeholder?: string;
  options?: Option[];
  required?: boolean;
  min?: number;
  max?: number;
  when?: { key: string; values: string[] } | { key: string; values: string[] }[];
}
export const formCopyKeys = ['endpoint', 'clientId', 'clientSecret', 'credential'] as const;
export type FormCopyKey = (typeof formCopyKeys)[number];
export interface OAuthReview {
  client: string;
  agent: string;
  comparison: string;
  callback: string;
  workspaces: string[];
  permissions: { label: string; decision: Decision }[];
  lifetime: string;
  warning?: string;
}
export interface Form {
  kind?: 'form' | 'confirm' | 'operation' | 'oauth-approval' | 'oauth-setup';
  title: string;
  review?: OAuthReview;
  copyActions?: { key: FormCopyKey; label: string; description?: string }[];
  description?: string;
  detail?: string;
  entries?: string[];
  filterFields?: boolean;
  fields: Field[];
  initial: Values;
  submit: string;
  danger?: boolean;
  alwaysAllow?: boolean;
  previewChanges?: boolean;
  links?: SetupLink[];
  cancelLabel?: string;
}
export interface FormRequest extends Form {
  id: string;
  expiresAt?: number;
}
export interface AgentCard {
  workStatus?: 'Working' | 'Idle' | 'Available';
  identity?: import('../core/agent-identity').AgentIdentity;
  avatarData?: string;
  id: string;
  name: string;
  mode: string;
  expires: number;
  permanent: boolean;
  paused: boolean;
  turbo?: boolean;
  shellPermission?: import('../policy').Decision;
  turboShell?: boolean;
  lastSeen: number;
  roots: string[];
  available: number;
}
export interface JobCard {
  id: string;
  owner: string;
  ownerId?: string;
  state: string;
  started: number;
  exitCode: number | null;
  label?: string;
  taskLabel?: string;
  requestId?: string;
  revision?: number;
  characters?: number;
}
export interface Summary {
  version?: string;
  automaticAvatars?: boolean;
  status: string;
  busy: boolean;
  connected: boolean;
  joined: boolean;
  provider: string;
  transport: string;
  preset: string;
  endpoint: string;
  workspaces: { name: string; kind: string }[];
  agents: number;
  pausedAgents: number;
  activeRequests: number;
  queuedRequests: number;
  jobs: number;
  connection?: ReturnType<ConnectionState['snapshot']>;
  agentCards?: AgentCard[];
  setupComplete?: boolean;
  persistAudit?: boolean;
  savedAuditCount?: number;
  projectLoading?: boolean;
  projects?: {
    id: string;
    name: string;
    error?: string;
    revision?: number;
    generation?: string;
    selected?: boolean;
    architecture?: string;
    conventions?: string;
    knownIssues?: string[];
    legacyNotes?: string;
    history?: { revision: number; time: number; actor: string; change: string }[];
    rollbackRevisions?: number[];
    archivedTasks?: { id: string; title: string; status: string; details: string }[];
    archivedDecisions?: { id: string; title: string; reason: string; time: number }[];
    summary?: string;
    objective?: string;
    handoff?: string;
    tasks?: { id: string; title: string; status: string; details: string }[];
    decisions?: { id: string; title: string; reason: string; time: number }[];
    taskCount?: number;
    decisionCount?: number;
    archivedCount?: number;
  }[];
  accessModel?: AccessModel;
  deviceFeatures?: {
    browser: boolean;
    computer: boolean;
    supported: boolean;
    computerSupported?: boolean;
  };
  automation?: {
    browser: number;
    computer: number;
    agents?: {
      id: string;
      browser: Decision;
      computer: Decision;
      rules?: { browser: Decision | 'inherit'; computer: Decision | 'inherit' };
      overrides?: { browser: Record<string, Decision>; computer: Record<string, Decision> };
    }[];
    operations?: { browser: string[]; computer: string[] };
    preparing?: { engine: 'browser' | 'computer'; agentId: string };
  };
  records?: ActivityRecord[];
  totalCalls?: number;
  captureDetails?: boolean;
  shellPermission?: 'allow' | 'ask' | 'block';
  jobCards?: JobCard[];
  rules?: Record<string, string>;
  uiBusy?: boolean;
  presets?: Record<string, Rules>;
  runtime?: {
    sessionHours: number;
    maxOutputChars: number;
    performance: string;
    autoReconnect: boolean;
    executionEnvironment?: string;
  };
  activity: string[];
  notice?: Notice;
  pairing?: { profile: string; expiresAt: number };
  error: string;
  recovery?: 'ngrok-conflict' | 'ngrok-auth' | 'provider' | 'ngrok-install' | 'cloudflare-install';
}
export const actions = [
  'connect',
  'restart',
  'ngrokDashboard',
  'ngrokDomains',
  'cloudflareSetup',
  'cloudflareDashboard',
  'chatgptSetup',
  'claudeSetup',
  'geminiSetup',
  'projectGuide',
  'projectRepository',
  'toggleAvatars',
  'disconnect',
  'revokeAll',
  'copyEndpoint',
  'provider',
  'ngrokToken',
  'ngrokDownload',
  'cloudflareDownload',
  'permissions',
  'agents',
  'add',
  'activity',
  'notes',
  'projectMemory',
  'projectTask',
  'projectDecision',
  'projectArchive',
  'savedAudit',
  'resetWorkspace',
  'setupWizard',
  'openEditor',
  'workspaces',
  'workspaceAddOpen',
  'workspaceAddFolder',
  'join',
  'share',
  'settings',
  'automation',
  'automationStop',
  'browserEnable',
  'browserDisable',
  'computerEnable',
  'computerDisable',
  'output',
  'clearActivity',
  'toggleCapture',
] as const;
export type Action = (typeof actions)[number];
export const targetActions = [
  'agentExpiry',
  'agentPause',
  'agentBrowser',
  'agentComputer',
  'agentBrowserInherit',
  'agentBrowserAllow',
  'agentBrowserAsk',
  'agentBrowserDeny',
  'agentComputerInherit',
  'agentComputerAllow',
  'agentComputerAsk',
  'agentComputerDeny',
  'agentDeviceOperation',
  'agentPreset',
  'agentShell',
  'agentRevoke',
  'agentRotate',
  'agentIdentity',
  'jobStop',
  'workspaceRemoveRoot',
  'workspaceDisconnectRoot',
  'projectSelect',
  'projectEditMemory',
  'projectEditTask',
  'projectEditDecision',
  'projectArchiveTask',
  'projectArchiveDecision',
  'projectRestoreTask',
  'projectRestoreDecision',
  'projectPurgeTask',
  'projectPurgeDecision',
  'projectRollback',
  'projectExport',
  'projectImport',
] as const;
export type TargetAction = (typeof targetActions)[number];
const value = z.union([
  z.string().max(120000),
  z.array(z.string().max(4096)).max(100),
  z.number().finite(),
  z.boolean(),
]);
export const inbound = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('ready'),
      page: z.enum(['Home', 'Agents', 'Access', 'Activity', 'Project', 'Settings']).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('pageChanged'),
      page: z.enum(['Home', 'Agents', 'Access', 'Activity', 'Project', 'Settings']),
    })
    .strict(),
  z.object({ type: z.literal('alwaysAllow'), id: z.string().uuid() }).strict(),
  z
    .object({
      type: z.literal('saveAccess'),
      revision: z.string().regex(/^[a-f0-9]{64}$/),
      scope: z.string().regex(/^(?:defaults|all|[a-f0-9]{16})$/),
      root: z.string().regex(/^(?:\*|[a-f0-9]{24})$/),
      patch: z
        .object({
          rules: permissionSchema.partial(),
          tools: z
            .record(
              z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,39}$/),
              z.enum(['allow', 'ask', 'block', 'inherit']),
            )
            .refine((v) => Object.keys(v).length <= 32),
          operations: z
            .record(
              z.string().regex(/^[a-zA-Z][a-zA-Z0-9.]{0,99}$/),
              z.enum(['allow', 'ask', 'block', 'inherit']),
            )
            .refine((v) => Object.keys(v).length <= 300),
          shell: z.enum(['allow', 'ask', 'block']).optional(),
          revokeRemembered: z
            .array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9.]{0,99}:[a-f0-9]{64}$/))
            .max(300)
            .optional(),
          access: z.enum(['allow', 'block']).optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('copyInspection'),
      kind: z.enum(['request', 'response', 'job']),
      id: z.union([z.number().int().positive(), z.string().uuid()]),
    })
    .strict(),
  z
    .object({
      type: z.literal('inspectDetail'),
      kind: z.literal('trace'),
      id: z.number().int().positive(),
    })
    .strict(),
  z.object({ type: z.literal('inspectJob'), id: z.string().uuid() }).strict(),
  z
    .object({
      type: z.literal('link'),
      id: z.string().uuid(),
      link: z.enum(setupLinkKeys),
    })
    .strict(),
  z.object({ type: z.literal('action'), action: z.enum(actions) }).strict(),
  z
    .object({
      type: z.literal('target'),
      action: z.enum(targetActions),
      id: z
        .string()
        .regex(
          /^(?:[a-f0-9]{16}|[a-f0-9-]{36}|[a-f0-9]{24}:[a-f0-9]{64}|[a-f0-9]{24}:[0-9]{1,16}(?::(?:[a-f0-9-]{36}|[0-9]{1,16}))?|[a-f0-9]{16}:(?:browser|computer):[a-z_]{1,64}:(?:allow|ask|block|inherit)|[a-f0-9]{16}:(?:Safe|Auto|Developer|Turbo|inherit|inheritTurbo|allow|ask|block))$/,
        ),
    })
    .strict(),
  z
    .object({
      type: z.literal('submit'),
      id: z.string().uuid(),
      values: z.record(z.string().max(100), value),
    })
    .strict(),
  z.object({ type: z.literal('cancel'), id: z.string().uuid() }).strict(),
  z.object({ type: z.literal('previewChanges'), id: z.string().uuid() }).strict(),
  z
    .object({ type: z.literal('copyForm'), id: z.string().uuid(), key: z.enum(formCopyKeys) })
    .strict(),
]);
export function visible(field: Field, values: Values) {
  return (
    !field.when ||
    (Array.isArray(field.when) ? field.when : [field.when]).every((condition) =>
      condition.values.includes(String(values[condition.key])),
    )
  );
}
/** Validate known fields and allowed values. Hidden conditional fields revert to initial values instead of trusting submitted hidden data. */
export function validateForm(form: Form, raw: Values): Values {
  const keys = new Set(form.fields.map((f) => f.key));
  if (Object.keys(raw).some((k) => !keys.has(k))) throw Error('Unknown form field');
  const values: Values = Object.create(null);
  for (const f of form.fields) {
    if (!visible(f, raw)) {
      values[f.key] = form.initial[f.key] ?? '';
      continue;
    }
    const v = raw[f.key];
    if (v === undefined) throw Error('Missing ' + f.label);
    if (f.kind === 'checkbox') {
      if (typeof v !== 'boolean') throw Error('Invalid ' + f.label);
    } else if (f.kind === 'number') {
      if (
        typeof v !== 'number' ||
        !Number.isInteger(v) ||
        v < (f.min ?? 0) ||
        v > (f.max ?? 100000)
      )
        throw Error('Invalid ' + f.label);
    } else if (f.kind === 'multi') {
      if (
        !Array.isArray(v) ||
        new Set(v).size !== v.length ||
        v.some((x) => !f.options?.some((o) => o.value === x))
      )
        throw Error('Invalid ' + f.label);
    } else {
      if (typeof v !== 'string' || v.length > (f.max ?? 4096)) throw Error('Invalid ' + f.label);
      if (
        (f.kind === 'choice' ||
          f.kind === 'select' ||
          f.kind === 'segments' ||
          f.kind === 'tabs') &&
        !f.options?.some((o) => o.value === v)
      )
        throw Error('Invalid ' + f.label);
    }
    values[f.key] = v;
  }
  for (const f of form.fields)
    if (
      visible(f, values) &&
      f.required &&
      ((typeof values[f.key] === 'string' && !(values[f.key] as string).trim()) ||
        (Array.isArray(values[f.key]) && !(values[f.key] as string[]).length) ||
        (f.kind === 'checkbox' && values[f.key] !== true))
    )
      throw Error('Choose or enter ' + f.label);
  return values;
}
