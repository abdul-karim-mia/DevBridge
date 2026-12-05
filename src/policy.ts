/** Credential and operation policy primitives. Hard blocks and mandatory approval rules take precedence over overrides. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
export type Decision = 'allow' | 'ask' | 'block';
export const groups = ['read', 'edit', 'delete', 'execute', 'gitWrite', 'external'] as const;
export type Group = (typeof groups)[number];
export type Rules = Record<Group, Decision>;
export const presets = {
  Observer: {
    read: 'allow',
    edit: 'block',
    delete: 'block',
    execute: 'block',
    gitWrite: 'block',
    external: 'block',
  },
  Developer: {
    read: 'allow',
    edit: 'allow',
    delete: 'ask',
    execute: 'ask',
    gitWrite: 'ask',
    external: 'ask',
  },
  Autonomous: {
    read: 'allow',
    edit: 'allow',
    delete: 'ask',
    execute: 'ask',
    gitWrite: 'allow',
    external: 'ask',
  },
} satisfies Record<string, Rules>;
export const permissionPresets = {
  Safe: presets.Observer,
  Auto: {
    read: 'allow',
    edit: 'ask',
    delete: 'ask',
    execute: 'ask',
    gitWrite: 'ask',
    external: 'ask',
  },
  Developer: presets.Developer,
} satisfies Record<string, Rules>;
export type Preset = keyof typeof permissionPresets;
export type AgentPreset = Preset | 'Turbo';
export const agentPresets = ['Safe', 'Auto', 'Developer', 'Turbo'] as const;
export function presetName(rules: Rules): Preset | 'Custom' {
  return (
    (Object.keys(permissionPresets) as Preset[]).find((name) =>
      groups.every((g) => permissionPresets[name][g] === rules[g]),
    ) || 'Custom'
  );
}
export interface WorkspaceGrant {
  generation: string;
  rememberedPush?: boolean;
  rememberedCalls?: string[];
  reviewAllows?: string[];
  rules: Rules;
  toolRules?: Record<string, Decision>;
  overrides?: Record<string, Decision>;
}
export interface ScopedAgent extends Agent {
  scope: { parent: Agent; workspace: string; grant: WorkspaceGrant };
}
export type DeviceGrant = {
  rule: 'inherit' | 'allow' | 'ask';
  overrides: Record<string, Decision>;
  provider?: string;
};
export type DeviceGrants = Partial<Record<'browser' | 'computer', DeviceGrant>>;
/** Persist only explicit local grants; malformed entries fail closed. */
export function parseDeviceGrants(raw: unknown): DeviceGrants {
  const result: DeviceGrants = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const engine of ['browser', 'computer'] as const) {
    const entries = raw as Record<string, unknown>;
    const separateCua = engine === 'computer' && entries.cuaComputer !== undefined;
    if (separateCua && entries.computer !== undefined) continue;
    const entry = separateCua ? entries.cuaComputer : entries[engine];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const { rule, overrides, provider } = entry as Record<string, unknown>;
    if (separateCua && (typeof provider !== 'string' || !provider.startsWith('cua-'))) continue;
    if (
      provider !== undefined &&
      (engine !== 'computer' ||
        typeof provider !== 'string' ||
        !/^(zavora|cua-\d+\.\d+\.\d+(?:-mac-preview)?)$/.test(provider))
    )
      continue;
    if (rule !== 'inherit' && rule !== 'allow' && rule !== 'ask') continue;
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) continue;
    const pairs = Object.entries(overrides);
    if (
      pairs.length > 100 ||
      pairs.some(
        ([key, value]) =>
          !/^[a-z][a-z_]{0,63}$/.test(key) ||
          ['constructor', 'prototype'].includes(key) ||
          (value !== 'allow' && value !== 'ask' && value !== 'block'),
      )
    )
      continue;
    result[engine] = {
      rule,
      overrides: Object.fromEntries(pairs) as Record<string, Decision>,
      ...(typeof provider === 'string' ? { provider } : {}),
    };
  }
  return result;
}
import { parseIdentity, type AgentIdentity } from './core/agent-identity';
export interface Agent {
  id: string;
  name: string;
  identity?: AgentIdentity;
  digest: string;
  expires: number;
  rules: Rules;
  toolRules?: Record<string, Decision>;
  overrides?: Record<string, Decision>;
  workspaces?: Record<string, WorkspaceGrant>;
  paused?: boolean;
  turbo?: boolean;
  shellPermission?: Decision;
  turboShell?: boolean;
  authSource?: 'manual' | 'direct' | 'oauth';
  deviceGrants?: DeviceGrants;
}
/** Older builds only understand browser/computer keys. Never serialize a Cua grant under computer. */
export function serializePersistedAgent(agent: Agent) {
  const saved = structuredClone(agent);
  const computer = saved.deviceGrants?.computer;
  if (!computer?.provider?.startsWith('cua-')) return saved;
  const { computer: _, ...other } = saved.deviceGrants!;
  return { ...saved, deviceGrants: { ...other, cuaComputer: computer } };
}
export const NEVER_EXPIRES = Number.MAX_SAFE_INTEGER;
export function isPermanent(agent: Pick<Agent, 'expires'>): boolean {
  return agent.expires >= NEVER_EXPIRES;
}
export const neverExpires = isPermanent;
/** Generate a high-entropy credential and retain only its digest in the agent record. */
export function issueAgent(
  name: string,
  rules: Rules,
  hours: number,
  workspaces?: Record<string, WorkspaceGrant>,
  authSource: 'manual' | 'direct' | 'oauth' = 'manual',
) {
  const token = randomBytes(32).toString('base64url');
  const expires = hours <= 0 ? NEVER_EXPIRES : Date.now() + hours * 3600000;
  const agent: Agent = {
    id: randomBytes(8).toString('hex'),
    name,
    digest: digest(token),
    expires,
    rules: { ...rules },
    workspaces: workspaces ? structuredClone(workspaces) : undefined,
    authSource,
  };
  return { agent, token };
}
const decisionSet = new Set<string>(['allow', 'ask', 'block']);
function validRules(v: unknown): v is Rules {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return groups.every((g) => typeof r[g] === 'string' && decisionSet.has(r[g] as string));
}
export function validOverrides(v: unknown): Record<string, Decision> | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const out: Record<string, Decision> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>))
    if (
      /^[a-zA-Z][a-zA-Z0-9.]{0,99}$/.test(k) &&
      !['constructor', 'prototype'].includes(k) &&
      typeof val === 'string' &&
      decisionSet.has(val)
    )
      out[k] = val as Decision;
  return Object.keys(out).length ? out : undefined;
}
/** Hash validated parameters without retaining raw arguments or secrets. */
export function rememberedCallKey(operation: string, args: unknown): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value !== null && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, val]) => [key, canonical(val)]),
      );
    return value;
  };
  return (
    operation +
    ':' +
    createHash('sha256')
      .update(JSON.stringify(canonical(args)) ?? 'null')
      .digest('hex')
  );
}
export function validRememberedCalls(value: unknown): string[] {
  return Array.isArray(value)
    ? [
        ...new Set(
          value.filter(
            (key): key is string =>
              typeof key === 'string' && /^[a-zA-Z][a-zA-Z0-9.]{0,99}:[a-f0-9]{64}$/.test(key),
          ),
        ),
      ].slice(0, 300)
    : [];
}
/** Validate persisted records defensively. Reject invalid, expired, duplicated and unscoped credentials. */
export function parsePersistedAgents(raw: unknown, now = Date.now(), allowOAuth = false): Agent[] {
  if (!Array.isArray(raw)) return [];
  const out: Agent[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= 32 || !item || typeof item !== 'object') continue;
    const a = item as Record<string, unknown>;
    if (typeof a.id !== 'string' || !/^[a-f0-9]{16}$/.test(a.id) || seen.has(a.id)) continue;
    if (typeof a.name !== 'string' || !a.name.trim() || a.name.length > 200) continue;
    if (typeof a.digest !== 'string' || !/^[a-f0-9]{64}$/.test(a.digest)) continue;
    if (typeof a.expires !== 'number' || !Number.isFinite(a.expires) || a.expires <= now) continue;
    if (!validRules(a.rules)) continue;
    // OAuth sessions are deliberately not restored as static bearer credentials.
    if (a.authSource === 'oauth' && !allowOAuth) continue;
    const authSource =
      a.authSource === 'oauth' ? 'oauth' : a.authSource === 'direct' ? 'direct' : 'manual';
    let workspaces: Record<string, WorkspaceGrant> | undefined;
    if (a.workspaces && typeof a.workspaces === 'object') {
      workspaces = {};
      for (const [wid, g] of Object.entries(a.workspaces as Record<string, unknown>)) {
        if (!/^[a-f0-9]{24}$/.test(wid) || !g || typeof g !== 'object') continue;
        const gr = g as Record<string, unknown>;
        if (
          typeof gr.generation !== 'string' ||
          !gr.generation ||
          gr.generation.length > 128 ||
          !validRules(gr.rules)
        )
          continue;
        const overrides = validOverrides(gr.overrides);
        const toolRules = validOverrides(gr.toolRules);
        const reviewAllows = Array.isArray(gr.reviewAllows)
          ? [
              ...new Set(
                gr.reviewAllows.filter(
                  (id): id is string =>
                    typeof id === 'string' && /^[a-zA-Z][a-zA-Z0-9.]{0,99}$/.test(id),
                ),
              ),
            ].slice(0, 300)
          : [];
        const rememberedCalls = validRememberedCalls(gr.rememberedCalls);
        workspaces[wid] = {
          generation: gr.generation,
          ...(rememberedCalls.length ? { rememberedCalls } : {}),
          ...(gr.rememberedPush === true && overrides?.['git.push'] === 'allow'
            ? { rememberedPush: true }
            : {}),
          ...(reviewAllows.length ? { reviewAllows } : {}),
          rules: { ...gr.rules },
          ...(overrides ? { overrides } : {}),
          ...(toolRules ? { toolRules } : {}),
        };
      }
    }
    if (!workspaces || !Object.keys(workspaces).length) continue;
    seen.add(a.id);
    const overrides = validOverrides(a.overrides);
    const toolRules = validOverrides(a.toolRules);
    const deviceGrants = parseDeviceGrants(a.deviceGrants);
    out.push({
      id: a.id,
      name: a.name,
      identity: parseIdentity(a.identity),
      digest: a.digest,
      expires: a.expires,
      rules: { ...a.rules },
      ...(overrides ? { overrides } : {}),
      ...(toolRules ? { toolRules } : {}),
      ...(workspaces ? { workspaces } : {}),
      ...(a.paused === true ? { paused: true } : {}),
      ...(a.turbo === true ? { turbo: true } : {}),
      ...(a.shellPermission === undefined
        ? {}
        : {
            shellPermission: (typeof a.shellPermission === 'string' &&
            decisionSet.has(a.shellPermission)
              ? a.shellPermission
              : 'block') as Decision,
          }),
      ...(a.turboShell === true ? { turboShell: true } : {}),
      ...(Object.keys(deviceGrants).length ? { deviceGrants } : {}),
      authSource,
    });
  }
  return out;
}
function digest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}
/** Compare credential digests in constant time and exclude paused or expired agents. */
export function authenticate(agents: Agent[], token: string): Agent | undefined {
  const hash = Buffer.from(digest(token), 'hex');
  return agents.find(
    (a) =>
      !a.paused && a.expires > Date.now() && timingSafeEqual(Buffer.from(a.digest, 'hex'), hash),
  );
}
/** Reject recognized credential paths and private-key files. This denylist cannot detect every secret. */
export function sensitive(path: string): boolean {
  const norm = path.replace(/\\/g, '/');
  if (
    /(?:^|\/)\.docker\/config\.json$/i.test(norm) ||
    /(?:^|\/)\.cargo\/credentials(?:\.toml)?$/i.test(norm)
  )
    return true;
  return norm.split('/').some((p) => {
    if (/^\.env\.(?:example|sample|template)$/i.test(p)) return false;
    if (
      /^(?:\.git-credentials|\.pgpass|application_default_credentials\.json|.*\.(?:tfstate(?:\.backup)?|tfvars(?:\.json)?|ppk))$/i.test(
        p,
      )
    )
      return true;
    return /^(\.env(?:\..*)?|\.envrc|\.git|\.ssh|\.aws|\.gnupg|\.kube|kubeconfig(?:\.ya?ml)?|\.npmrc|\.netrc|\.pypirc|\.dev\.vars(?:\..*)?|(?:credentials|secrets?)(?:\.(?:json|ya?ml|toml|ini|xml|txt|env|properties|cfg|conf|bak))?|keystore\.properties|id_(?:rsa|dsa|ed25519|ecdsa)(?:\.pub)?|.*\.(?:pem|key|p12|pfx|jks|keystore|kdbx|keychain|ovpn))$/i.test(
      p,
    );
  });
}
const additionalTokenPatterns = [
  /\b(?:ASIA[A-Z0-9]{16}|ya29\.[A-Za-z0-9_-]{12,}|hf_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{20,}|pypi-[A-Za-z0-9_-]{20,})\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
];
export function redact(value: string): string {
  value = value
    .replace(additionalTokenPatterns[0], '[REDACTED TOKEN]')
    .replace(
      additionalTokenPatterns[1],
      (match) => match.slice(0, match.search(/\s/)) + ' [REDACTED]',
    );
  return value
    .replace(
      /-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?-----END [^-\r\n]*PRIVATE KEY-----/g,
      '[REDACTED PRIVATE KEY]',
    )
    .replace(
      /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|pk_(?:live|test)_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{30,}|xox[baprs]-[0-9A-Za-z-]{10,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
      '[REDACTED TOKEN]',
    )
    .replace(
      /(\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|https?):\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi,
      '$1[REDACTED]$3',
    )
    .replace(
      /(\bauthorization\s*["']?\s*[:=]\s*["']?Bearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi,
      '$1[REDACTED]',
    )
    .replace(
      /(\b(?:authorization|api[_-]?key|access[_-]?token|password|secret)\s*["']?\s*[:=]\s*["']?)([^\s"',;()[\]{}]+)/gi,
      (match, prefix: string, val: string) => {
        if (
          /^(?:true|false|null|undefined|boolean|string|number|text|password|bearer|none|empty|redacted|\[redacted\])$/i.test(
            val,
          )
        )
          return match;
        // Credential values may contain punctuation or resemble property references.
        return prefix + '[REDACTED]';
      },
    );
}
/** Redact slices with surrounding context to reduce leakage across pagination boundaries. */
export function redactSlice(full: string, start: number, end: number): string {
  if (start <= 0 && end >= full.length) return redact(full);
  const pad = 4096;
  const winStart = Math.max(0, start - pad),
    winEnd = Math.min(full.length, end + pad);
  const win = full.slice(winStart, winEnd);
  const relStart = start - winStart,
    relEnd = end - winStart;
  const maskSpans: [number, number][] = [];
  const patterns = [
    ...additionalTokenPatterns.map((pattern) => new RegExp(pattern.source, pattern.flags)),
    /-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?-----END [^-\r\n]*PRIVATE KEY-----/g,
    /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|pk_(?:live|test)_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{30,}|xox[baprs]-[0-9A-Za-z-]{10,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
    /(\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|https?):\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi,
    /(\bauthorization\s*["']?\s*[:=]\s*["']?Bearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi,
    /(\b(?:authorization|api[_-]?key|access[_-]?token|password|secret)\s*["']?\s*[:=]\s*["']?)([^\s"',;()[\]{}]+)/gi,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(win)) !== null) {
      const mStart = m.index,
        mEnd = m.index + m[0].length;
      if (mEnd <= relStart || mStart >= relEnd) continue;
      if (mStart >= relStart && mEnd <= relEnd) continue;
      if (m[2] !== undefined && re.source.includes('api[_-]?key')) {
        const val = m[2];
        if (
          /^(?:true|false|null|undefined|boolean|string|number|text|password|bearer|none|empty|redacted|\[redacted\])$/i.test(
            val,
          )
        )
          continue;
        // Apply the same conservative credential masking across slice boundaries.
      }
      const s = Math.max(relStart, mStart) - relStart,
        e = Math.min(relEnd, mEnd) - relStart;
      maskSpans.push([s, e]);
    }
  }
  let slice = full.slice(start, end);
  if (maskSpans.length) {
    maskSpans.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const span of maskSpans) {
      const last = merged[merged.length - 1];
      if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
      else merged.push([...span]);
    }
    let out = '',
      cursor = 0;
    for (const [s, e] of merged) {
      out += slice.slice(cursor, s) + '[REDACTED]';
      cursor = e;
    }
    slice = out + slice.slice(cursor);
  }
  return redact(slice);
}
