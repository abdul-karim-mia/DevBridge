/** Descriptive client metadata only. Never used for authentication or permissions. */
export const clientKinds = [
  'chatgpt',
  'claude',
  'gemini',
  'cursor',
  'vscode',
  'codex',
  'windsurf',
  'cline',
  'custom',
  'unknown',
] as const;
export type ClientKind = (typeof clientKinds)[number];
export type AgentIdentity = {
  type: ClientKind;
  source: 'oauth' | 'mcp' | 'manual' | 'unknown';
  name?: string;
  version?: string;
  website?: string;
  iconUrl?: string;
  avatar?: 'auto' | 'initials' | 'bot' | 'terminal' | 'code' | 'local';
  overrideType?: ClientKind;
};
export const clientNames: Record<ClientKind, string> = {
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  gemini: 'Gemini',
  cursor: 'Cursor',
  vscode: 'VS Code',
  codex: 'Codex',
  windsurf: 'Windsurf',
  cline: 'Cline',
  custom: 'Custom client',
  unknown: 'Unknown client',
};
export function publicUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 512) return;
  try {
    const u = new URL(value);
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      u.search ||
      u.hash ||
      !/^[a-z0-9.-]+$/i.test(u.hostname) ||
      !u.hostname.includes('.') ||
      /^\d+(?:\.\d+)+$/.test(u.hostname) ||
      /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|onion)$/.test(u.hostname)
    )
      return;
    return u.href;
  } catch {
    return;
  }
}
function clean(value: unknown, max = 100) {
  return typeof value === 'string'
    ? value
        .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')
        .trim()
        .slice(0, max) || undefined
    : undefined;
}
export function recognizeClient(name: string): ClientKind {
  const n = name.trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (/^(?:chatgpt|openai chatgpt)(?:\s|$)/.test(n)) return 'chatgpt';
  if (/^(?:claude|anthropic claude)(?:\s|$)/.test(n)) return 'claude';
  if (/^(?:gemini|google gemini)(?:\s|$)/.test(n)) return 'gemini';
  if (/^(?:codex|openai codex)(?:\s|$)/.test(n)) return 'codex';
  if (/^(?:vscode|vs code|visual studio code)(?:\s|$)/.test(n)) return 'vscode';
  if (/^cursor(?:\s|$)/.test(n)) return 'cursor';
  if (/^windsurf(?:\s|$)/.test(n)) return 'windsurf';
  if (/^cline(?:\s|$)/.test(n)) return 'cline';
  return 'unknown';
}
export function parseIdentity(value: unknown): AgentIdentity | undefined {
  if (!value || typeof value !== 'object') return;
  const v = value as Record<string, unknown>;
  if (
    !clientKinds.includes(v.type as ClientKind) ||
    !['oauth', 'mcp', 'manual', 'unknown'].includes(String(v.source))
  )
    return;
  return {
    type: v.type as ClientKind,
    source: v.source as AgentIdentity['source'],
    name: clean(v.name),
    version: clean(v.version, 64),
    website: publicUrl(v.website),
    iconUrl: publicUrl(v.iconUrl),
    avatar: ['auto', 'initials', 'bot', 'terminal', 'code', 'local'].includes(String(v.avatar))
      ? (v.avatar as AgentIdentity['avatar'])
      : undefined,
    overrideType: clientKinds.includes(v.overrideType as ClientKind)
      ? (v.overrideType as ClientKind)
      : undefined,
  };
}
export function oauthIdentity(profile: string, previous?: AgentIdentity): AgentIdentity {
  const type =
    clientKinds.includes(profile as ClientKind) && profile !== 'custom' && profile !== 'unknown'
      ? (profile as ClientKind)
      : 'custom';
  return {
    ...previous,
    type: type === 'custom' && previous?.source === 'mcp' ? previous.type : type,
    source: type === 'custom' && previous?.source === 'mcp' ? 'mcp' : 'oauth',
    name: type === 'custom' ? previous?.name || clientNames[type] : clientNames[type],
  };
}
export function manualIdentity(profile: string): AgentIdentity {
  const type = clientKinds.includes(profile as ClientKind) ? (profile as ClientKind) : 'unknown';
  return { type, source: 'manual' };
}
export function mergeClientInfo(
  previous: AgentIdentity | undefined,
  value: unknown,
): AgentIdentity | undefined {
  if (!value || typeof value !== 'object') return previous;
  const v = value as Record<string, unknown>,
    name = clean(v.name),
    version = clean(v.version, 64);
  if (!name) return previous;
  const type = recognizeClient(name);
  const icons = Array.isArray(v.icons) ? v.icons.slice(0, 8) : [];
  const iconUrl = icons
    .map((i) =>
      i && typeof i === 'object' ? publicUrl((i as Record<string, unknown>).src) : undefined,
    )
    .find(Boolean);
  const website = publicUrl(v.websiteUrl);
  // OAuth profile remains authoritative for branding; custom/unknown clients can report descriptive metadata.
  if (previous?.source === 'oauth' && previous.type !== 'custom') return { ...previous, version };
  return {
    ...previous,
    type:
      previous?.source === 'manual' && previous.type !== 'unknown' && previous.type !== 'custom'
        ? previous.type
        : type,
    source:
      previous?.source === 'manual' && previous.type !== 'unknown' && previous.type !== 'custom'
        ? 'manual'
        : 'mcp',
    name,
    version,
    website: website || previous?.website,
    iconUrl: iconUrl || previous?.iconUrl,
  };
}
export function avatarInitials(label: string) {
  return (
    Array.from(
      label
        .trim()
        .split(/\s+/u)
        .slice(0, 2)
        .map((s) => Array.from(s)[0] || '')
        .join('')
        .toUpperCase(),
    )
      .slice(0, 2)
      .join('') || '?'
  );
}
export function clientLabel(identity?: AgentIdentity) {
  return identity?.type && identity.type !== 'unknown' && identity.type !== 'custom'
    ? clientNames[identity.type]
    : identity?.name || clientNames[identity?.type || 'unknown'];
}
