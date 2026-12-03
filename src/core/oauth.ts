/** Local, opt-in OAuth authorization; completed grants can be restored only for their original HTTPS resource. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { parsePersistedAgents, type Agent } from '../policy';
import { z } from 'zod';

export type ClientProfile = 'chatgpt' | 'claude' | 'gemini' | 'token';
export type Registration = 'cimd' | 'dcr' | 'manual';
export const webClients = {
  chatgpt: {
    name: 'ChatGPT Web',
    methods: ['cimd', 'dcr', 'manual'],
    instructions: 'Add custom MCP server; select OAuth.',
  },
  claude: {
    name: 'Claude Web',
    methods: ['cimd', 'dcr', 'manual'],
    instructions: 'Add custom connector; choose the matching OAuth client option.',
  },
  gemini: {
    name: 'Gemini Web',
    methods: ['dcr', 'manual'],
    instructions: 'Connect to an MCP server; use Additional settings for manual credentials.',
  },
  token: {
    name: 'Other web client',
    methods: ['dcr', 'manual'],
    instructions: 'Use the remote MCP OAuth settings of your client.',
  },
} as const;
type Method = 'none' | 'client_secret_basic' | 'client_secret_post';
type Client = {
  id: string;
  profile: ClientProfile;
  mode: Registration;
  redirects: string[];
  method: Method;
  secret?: string;
};
type Approval = {
  clientId: string;
  name: string;
  redirect: string;
  comparison: string;
  expiresAt: number;
};
type Pair = {
  profile: ClientProfile;
  mode: Registration;
  redirect?: string;
  expires: number;
  approve: (info: Approval) => Promise<Agent | undefined>;
  manualId?: string;
};
type Request = {
  client: Client;
  redirect: string;
  state: string;
  challenge: string;
  scope: string;
  expires: number;
  comparison: string;
  result?: Agent | false;
};
type Code = { request: Request; agent: Agent; expires: number };
type Session = {
  client: Client;
  agent: Agent;
  scope: string;
  access: string;
  expires: number;
  refreshKey: string;
  sequence: number;
};
const random = () => randomBytes(32).toString('base64url');
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const pkce = (s: string) => createHash('sha256').update(s).digest('base64url');
const equal = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const validToken = /^[A-Za-z0-9_-]{43}$/;
const supportedScopes = ['mcp', 'offline_access'];
function https(s: string) {
  try {
    const u = new URL(s);
    if (
      s.length <= 2048 &&
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.hash &&
      !u.port
    )
      return u;
  } catch {}
}
export function validRedirect(profile: ClientProfile, s: string, exact?: string) {
  const u = https(s);
  if (!u || u.href !== s) return false;
  if (profile === 'token') return s === exact && !u.search;
  if (profile === 'claude')
    return (
      ['claude.ai', 'claude.com'].includes(u.hostname) &&
      u.pathname === '/api/mcp/auth_callback' &&
      !u.search
    );
  if (profile === 'chatgpt')
    return (
      u.hostname === 'chatgpt.com' &&
      !u.search &&
      (u.pathname === '/connector_platform_oauth_redirect' ||
        /^\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(u.pathname))
    );
  return (
    [
      'oauth-redirect.googleusercontent.com',
      'oauth-redirect-sandbox.googleusercontent.com',
      'oauth-redirect-test.googleusercontent.com',
    ].includes(u.hostname) &&
    /^\/[ra]\/[A-Za-z0-9_.~%/-]+$/.test(u.pathname) &&
    !u.search
  );
}
function metadataAllowed(profile: ClientProfile, id: string) {
  const u = https(id);
  if (!u || u.href !== id || u.search) return false;
  if (profile === 'chatgpt')
    return (
      u.hostname === 'chatgpt.com' &&
      /^\/oauth\/(?:[A-Za-z0-9_-]+\/)?client\.json$/.test(u.pathname)
    );
  return (
    profile === 'claude' &&
    u.hostname === 'claude.ai' &&
    u.pathname === '/oauth/mcp-oauth-client-metadata'
  );
}
class OAuthError extends Error {
  constructor(
    readonly code: string,
    readonly status = 400,
  ) {
    super(code);
  }
}
function json(res: ServerResponse, status: number, value: unknown) {
  res
    .writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    })
    .end(JSON.stringify(value));
}
const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
/** The public page is deliberately scriptless; only the local popup can grant access. */
function page(
  res: ServerResponse,
  title: string,
  detail: string,
  poll?: string,
  comparison?: string,
) {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  });
  res.end(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      (poll ? '<meta http-equiv="refresh" content="2;url=' + escape(poll) + '">' : '') +
      '<title>DevBridge authorization</title><style>:root{color-scheme:light dark;--bg:#f4f5f7;--surface:#fff;--fg:#20252c;--muted:#56616d;--border:#cdd3db;--accent:#1769aa}@media(prefers-color-scheme:dark){:root{--bg:#181818;--surface:#232323;--fg:#eee;--muted:#b6b6b6;--border:#484848;--accent:#81b9e6}}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;font:14px/1.6 system-ui,sans-serif;background:var(--bg);color:var(--fg)}main{width:min(100%,420px);border:1px solid var(--border);border-radius:14px;background:var(--surface);box-shadow:0 12px 38px #0002;padding:24px}header{display:flex;align-items:center;gap:8px;color:var(--muted);font-weight:600;font-size:12px;letter-spacing:.04em}header svg{width:22px;height:22px;color:var(--accent)}h1{font-size:23px;line-height:1.3;margin:18px 0 10px}p{margin:0;color:var(--muted);overflow-wrap:anywhere}.code{display:grid;text-align:center;gap:8px;margin:20px 0;padding:16px 8px;border:1px solid var(--border);border-radius:9px;background:var(--bg)}.code small{color:var(--muted);text-transform:uppercase;letter-spacing:.06em;font-size:10px}.code strong{font:650 clamp(20px,7vw,30px)/1.3 ui-monospace,monospace;letter-spacing:.1em}.status{display:flex;align-items:center;gap:8px;font-size:12px;padding-top:16px;margin-top:18px;border-top:1px solid var(--border);color:var(--muted)}.dot{width:8px;height:8px;border-radius:50%;background:var(--accent);flex:none}@media(prefers-reduced-motion:no-preference){.dot{animation:blink 1.4s ease-in-out infinite}@keyframes blink{50%{opacity:.35}}}</style><main><header><svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M13 18v2h6v2h-6a2 2 0 0 1-2-2v-2H8a4 4 0 0 1-4-4v-4h16v4a4 4 0 0 1-4 4zm3-12h3a1 1 0 0 1 1 1v2H4V7a1 1 0 0 1 1-1h3V2h2v4h4V2h2z"/></svg>DevBridge · OAuth</header><h1>' +
      escape(title) +
      '</h1><p>' +
      escape(detail) +
      '</p>' +
      (comparison
        ? '<div class="code"><small>Verification code</small><strong>' +
          escape(comparison) +
          '</strong><p>Match this code in the DevBridge popup.</p></div>'
        : '') +
      (poll
        ? '<div class="status" role="status"><span class="dot"></span>Waiting for local approval. This page updates automatically.</div>'
        : '') +
      '</main></html>',
  );
}
async function body(req: IncomingMessage, type: string) {
  if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0].trim() !== type)
    throw new OAuthError('invalid_request');
  let size = 0;
  const parts: Buffer[] = [];
  for await (const chunk of req) {
    const b = Buffer.from(chunk);
    size += b.length;
    if (size > 16384) throw new OAuthError('invalid_request', 413);
    parts.push(b);
  }
  return Buffer.concat(parts).toString('utf8');
}
function params(p: URLSearchParams) {
  const seen = new Set<string>();
  for (const [key, value] of p) {
    if (seen.has(key) || value.length > 4096) throw new OAuthError('invalid_request');
    seen.add(key);
  }
  return p;
}
export type StoredSession = Omit<Session, 'client' | 'agent'> & { client: Client; agent: Agent };
export type OAuthState = { version: 1; resource: string; sessions: StoredSession[] };
const digestPattern = /^[a-f0-9]{64}$/;
const clientSchema = z
  .object({
    id: z.string().min(1).max(2048),
    profile: z.enum(['chatgpt', 'claude', 'gemini', 'token']),
    mode: z.enum(['cimd', 'dcr', 'manual']),
    redirects: z.array(z.string().max(2048)).min(1).max(16),
    method: z.enum(['none', 'client_secret_basic', 'client_secret_post']),
    secret: z.string().regex(digestPattern).optional(),
  })
  .strict();
const sessionSchema = z
  .object({
    client: clientSchema,
    agent: z.unknown(),
    scope: z.string().max(100),
    access: z.string().regex(digestPattern),
    expires: z.number().int().nonnegative(),
    refreshKey: z.string().regex(validToken),
    sequence: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - 1),
  })
  .strict();
export function parseOAuthState(raw: unknown, now = Date.now()): OAuthState {
  const parsed = z
    .object({
      version: z.literal(1),
      resource: z.string().max(2048),
      sessions: z.array(sessionSchema).max(32),
    })
    .strict()
    .parse(raw);
  const u = https(parsed.resource);
  if (!u || u.pathname !== '/mcp' || u.search || u.href !== parsed.resource)
    throw Error('Invalid stored OAuth resource');
  const sessions: StoredSession[] = [],
    seen = new Set<string>(),
    clients = new Map<string, string>();
  for (const s of parsed.sessions) {
    const a = parsePersistedAgents([s.agent], now, true)[0];
    if (!a || a.authSource !== 'oauth') continue;
    const c = s.client;
    if (
      seen.has(a.id) ||
      !(webClients[c.profile].methods as readonly string[]).includes(c.mode) ||
      (c.mode === 'cimd'
        ? !metadataAllowed(c.profile, c.id) || c.method !== 'none'
        : !/^devbridge-[A-Za-z0-9_-]{43}$/.test(c.id)) ||
      (c.method === 'none' ? !!c.secret : !c.secret) ||
      !c.redirects.every((r) =>
        validRedirect(c.profile, r, c.profile === 'token' ? c.redirects[0] : undefined),
      ) ||
      !s.scope.split(' ').includes('mcp') ||
      s.scope.split(' ').some((x) => !supportedScopes.includes(x))
    )
      throw Error('Invalid stored OAuth grant');
    const identity = JSON.stringify(c);
    if (clients.has(c.id) && clients.get(c.id) !== identity)
      throw Error('Conflicting stored OAuth client');
    clients.set(c.id, identity);
    seen.add(a.id);
    sessions.push({ ...s, agent: a, expires: Math.min(s.expires, a.expires) });
  }
  return { version: 1, resource: parsed.resource, sessions };
}

export class OAuthServer {
  readonly issuer: string;
  readonly resource: string;
  private pair?: Pair;
  private clients = new Map<string, Client>();
  private pending = new Map<string, Request>();
  private codes = new Map<string, Code>();
  private sessions = new Map<string, Session>();
  private fetching = false;
  private registrationTimes = new Map<string, number>();
  private requestWindows = new Map<string, { started: number; count: number }>();
  private inFlight = 0;
  private credentialInFlight = 0;
  private proofWindows = new Map<string, { started: number; count: number }>();
  private closed = false;
  constructor(
    endpoint: string,
    private active: (agent: Agent) => boolean,
    private revoke: (agent: Agent) => void,
    private fetchMetadata = fetch,
    private persist?: (state: OAuthState) => Promise<void>,
  ) {
    const u = https(endpoint);
    if (!u || u.pathname !== '/mcp' || u.search)
      throw Error('OAuth requires a public HTTPS MCP endpoint');
    this.issuer = u.origin;
    this.resource = u.href;
  }
  snapshot(): OAuthState {
    return {
      version: 1,
      resource: this.resource,
      sessions: [...this.sessions.values()]
        .filter(
          (s) =>
            this.active(s.agent) &&
            s.agent.expires > Date.now() &&
            Object.keys(s.agent.workspaces || {}).length,
        )
        .map((s) => structuredClone(s)),
    };
  }
  restore(state: OAuthState, agents: Agent[]) {
    if (this.closed || state.resource !== this.resource) throw Error('OAuth resource changed');
    const checked = parseOAuthState(state);
    for (const s of checked.sessions) {
      const agent = agents.find((a) => a.id === s.agent.id && a.authSource === 'oauth');
      if (!agent || !this.active(agent)) continue;
      let client = this.clients.get(s.client.id);
      if (!client) {
        client = s.client;
        this.clients.set(client.id, client);
      }
      this.sessions.set(agent.id, { ...s, client, agent });
    }
  }
  private async commit() {
    if (this.closed) throw new OAuthError('temporarily_unavailable', 503);
    if (this.persist) {
      try {
        await this.persist(this.snapshot());
      } catch {
        this.close();
        throw new OAuthError('temporarily_unavailable', 503);
      }
    }
    if (this.closed) throw new OAuthError('temporarily_unavailable', 503);
  }
  private refreshToken(s: Session, sequence = s.sequence) {
    const mac = createHmac('sha256', Buffer.from(s.refreshKey, 'base64url'))
      .update(JSON.stringify([this.resource, s.client.id, s.agent.id, sequence]))
      .digest('base64url');
    return 'db1.' + s.agent.id + '.' + sequence + '.' + mac;
  }
  private refreshSequence(s: Session, raw: string) {
    const match = /^db1\.([a-f0-9]{16})\.(0|[1-9][0-9]{0,15})\.([A-Za-z0-9_-]{43})$/.exec(raw);
    if (!match || match[1] !== s.agent.id) return;
    const n = Number(match[2]);
    if (!Number.isSafeInteger(n) || !equal(this.refreshToken(s, n), raw)) return;
    return n;
  }
  get metadataUrl() {
    return this.issuer + '/.well-known/oauth-protected-resource/mcp';
  }
  get security() {
    return { securitySchemes: [{ type: 'oauth2', scopes: ['mcp'] }] };
  }
  arm(
    profile: ClientProfile,
    mode: Registration,
    approve: Pair['approve'],
    redirect?: string,
    confidential = false,
  ) {
    this.prune();
    if (this.closed || !(webClients[profile].methods as readonly string[]).includes(mode))
      throw Error('Unsupported OAuth option');
    if (this.pending.size) throw Error('Finish the current OAuth authorization first');
    if (
      (mode === 'manual' || profile === 'token') &&
      (!redirect || !validRedirect(profile, redirect, redirect))
    )
      throw Error('Enter the exact HTTPS callback URI from the web client');
    if (this.clients.size >= 128) throw Error('OAuth client limit reached');
    this.pair = { profile, mode, approve, redirect, expires: Date.now() + 15 * 60_000 };
    // A locally initiated pairing starts its own public registration/authorize budget.
    this.requestWindows.delete('/register');
    this.requestWindows.delete('/authorize');
    if (mode !== 'manual') return;
    const id = 'devbridge-' + random(),
      secret = confidential ? random() : undefined;
    this.clients.set(id, {
      id,
      profile,
      mode,
      redirects: [redirect!],
      method: confidential ? 'client_secret_post' : 'none',
      secret: secret && digest(secret),
    });
    this.registrationTimes.set(id, Date.now());
    this.pair.manualId = id;
    return { clientId: id, clientSecret: secret };
  }
  private prune() {
    const now = Date.now();
    for (const [k, p] of this.pending)
      if (p.expires <= now) {
        if (p.result) this.revoke(p.result);
        this.pending.delete(k);
      }
    for (const [k, c] of this.codes)
      if (c.expires <= now || !this.active(c.agent)) {
        this.codes.delete(k);
        if (this.active(c.agent)) this.revoke(c.agent);
      }
    for (const [k, s] of this.sessions)
      if (!this.active(s.agent) || s.agent.expires <= now) this.sessions.delete(k);
    const used = new Set([...this.sessions.values()].map((s) => s.client.id));
    for (const p of this.pending.values()) used.add(p.client.id);
    for (const c of this.codes.values()) used.add(c.request.client.id);
    if (this.pair?.expires && this.pair.expires > now && this.pair.manualId)
      used.add(this.pair.manualId);
    for (const id of this.clients.keys())
      if (!used.has(id) && now - (this.registrationTimes.get(id) || 0) >= 15 * 60000) {
        this.clients.delete(id);
        this.registrationTimes.delete(id);
      }
    if (this.pair && this.pair.expires <= now) this.pair = undefined;
    for (const [id, window] of this.proofWindows)
      if (now - window.started >= 60000) this.proofWindows.delete(id);
  }
  private consumeProof(agent: Agent) {
    const now = Date.now();
    const current = this.proofWindows.get(agent.id);
    const budget = current && now - current.started < 60000 ? current : { started: now, count: 0 };
    if (budget.count >= 60) throw new OAuthError('temporarily_unavailable', 429);
    budget.count++;
    this.proofWindows.set(agent.id, budget);
  }
  private pairing() {
    if (this.closed || !this.pair || this.pair.expires <= Date.now())
      throw new OAuthError('temporarily_unavailable', 403);
    return this.pair;
  }
  private resourceCheck(p: URLSearchParams) {
    if (p.has('resource') && p.get('resource') !== this.resource)
      throw new OAuthError('invalid_target');
  }
  private async resolve(id: string, pair: Pair) {
    const c = this.clients.get(id);
    if (c) {
      if (
        c.profile !== pair.profile ||
        c.mode !== pair.mode ||
        (pair.manualId && pair.manualId !== id)
      )
        throw new OAuthError('invalid_client');
      return c;
    }
    if (
      pair.mode !== 'cimd' ||
      !metadataAllowed(pair.profile, id) ||
      this.fetching ||
      this.clients.size >= 128
    )
      throw new OAuthError('invalid_client');
    this.fetching = true;
    try {
      const response = await this.fetchMetadata(id, {
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        headers: { Accept: 'application/json' },
      });
      if (!response.ok || !response.body) throw new Error();
      const reader = response.body.getReader();
      let size = 0;
      const chunks: Uint8Array[] = [];
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 16384) throw new Error();
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      const m = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const methods = m.token_endpoint_auth_methods_supported || [
        m.token_endpoint_auth_method || 'none',
      ];
      if (
        m.client_id !== id ||
        !Array.isArray(methods) ||
        !methods.includes('none') ||
        !Array.isArray(m.redirect_uris) ||
        !m.redirect_uris.length ||
        m.redirect_uris.length > 16 ||
        !m.redirect_uris.every(
          (x: unknown) => typeof x === 'string' && validRedirect(pair.profile, x),
        )
      )
        throw new Error();
      if (this.closed || this.pair !== pair) throw new Error();
      const client: Client = {
        id,
        profile: pair.profile,
        mode: 'cimd',
        redirects: m.redirect_uris,
        method: 'none',
      };
      this.clients.set(id, client);
      this.registrationTimes.set(id, Date.now());
      return client;
    } catch {
      throw new OAuthError('invalid_client');
    } finally {
      this.fetching = false;
    }
  }
  private clientAuth(req: IncomingMessage, p: URLSearchParams) {
    let id = p.get('client_id') || '',
      secret = p.get('client_secret') || '';
    let basic = false;
    const auth = req.headers.authorization;
    if (auth) {
      if (!auth.startsWith('Basic ') || p.has('client_secret') || p.has('client_id'))
        throw new OAuthError('invalid_client', 401);
      const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8'),
        colon = decoded.indexOf(':');
      if (colon < 1) throw new OAuthError('invalid_client', 401);
      try {
        id = decodeURIComponent(decoded.slice(0, colon).replace(/\+/g, ' '));
        secret = decodeURIComponent(decoded.slice(colon + 1).replace(/\+/g, ' '));
      } catch {
        throw new OAuthError('invalid_client', 401);
      }
      basic = true;
    }
    const c = this.clients.get(id);
    if (
      !c ||
      (c.method === 'none'
        ? !!secret || basic
        : !c.secret ||
          !equal(digest(secret), c.secret) ||
          (c.mode !== 'manual' && basic !== (c.method === 'client_secret_basic')))
    )
      throw new OAuthError('invalid_client', 401);
    return c;
  }
  private issue(s: Session) {
    const refresh = this.refreshToken(s);
    const access = random();
    s.access = digest(access);
    s.expires = Math.min(s.agent.expires, Date.now() + 3600_000);
    return {
      access_token: access,
      token_type: 'Bearer',
      expires_in: Math.max(1, Math.floor((s.expires - Date.now()) / 1000)),
      refresh_token: refresh,
      scope: s.scope,
    };
  }
  authenticate(raw: string) {
    if (this.closed || !validToken.test(raw)) return;
    const d = digest(raw);
    for (const s of this.sessions.values())
      if (s.expires > Date.now() && equal(s.access, d) && !s.agent.paused && this.active(s.agent))
        return s.agent;
  }
  forget(agent: Agent) {
    this.sessions.delete(agent.id);
    for (const [k, c] of this.codes) if (c.agent === agent) this.codes.delete(k);
    for (const [k, p] of this.pending) if (p.result === agent) this.pending.delete(k);
  }
  close() {
    this.closed = true;
    this.pair = undefined;
    this.clients.clear();
    this.registrationTimes.clear();
    this.requestWindows.clear();
    this.proofWindows.clear();
    this.pending.clear();
    this.codes.clear();
    this.sessions.clear();
  }
  async handle(req: IncomingMessage, res: ServerResponse) {
    const u = new URL(req.url || '/', this.issuer),
      path = u.pathname;
    if (
      ![
        '/.well-known/oauth-protected-resource',
        '/.well-known/oauth-protected-resource/mcp',
        '/.well-known/oauth-authorization-server',
        '/authorize',
        '/oauth/pending',
        '/token',
        '/register',
        '/revoke',
      ].includes(path)
    )
      return false;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Public endpoints keep bounded budgets without trusting spoofable proxy headers.
    // Invalid credential traffic must not exhaust a verified client's proof budget.
    const credentialRoute = path === '/token' || path === '/revoke';
    const now = Date.now();
    const window = this.requestWindows.get(path);
    const budget = window && now - window.started < 60000 ? window : { started: now, count: 0 };
    this.requestWindows.set(path, budget);
    const limit = path === '/oauth/pending' || path.startsWith('/.well-known/') ? 180 : 60;
    if (
      (!credentialRoute && budget.count >= limit) ||
      (credentialRoute ? this.credentialInFlight >= 16 : this.inFlight >= 16)
    ) {
      res.setHeader('Retry-After', '60');
      json(res, 429, { error: 'temporarily_unavailable' });
      return true;
    }
    if (credentialRoute) this.credentialInFlight++;
    else {
      budget.count++;
      this.inFlight++;
    }
    try {
      if (this.closed || req.headers.origin) throw new OAuthError('invalid_request', 403);
      this.prune();
      if (path.startsWith('/.well-known/')) {
        if (req.method !== 'GET') throw new OAuthError('invalid_request', 405);
        if (path.includes('protected-resource'))
          json(res, 200, {
            resource: this.resource,
            authorization_servers: [this.issuer],
            scopes_supported: supportedScopes,
            bearer_methods_supported: ['header'],
          });
        else
          json(res, 200, {
            issuer: this.issuer,
            authorization_endpoint: this.issuer + '/authorize',
            token_endpoint: this.issuer + '/token',
            registration_endpoint: this.issuer + '/register',
            revocation_endpoint: this.issuer + '/revoke',
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: [
              'none',
              'client_secret_basic',
              'client_secret_post',
            ],
            client_id_metadata_document_supported: true,
            authorization_response_iss_parameter_supported: true,
            scopes_supported: supportedScopes,
          });
      } else if (path === '/register') {
        const pair = this.pairing();
        if (pair.mode !== 'dcr' || this.clients.size >= 128)
          throw new OAuthError('temporarily_unavailable', 403);
        const m = JSON.parse(await body(req, 'application/json'));
        const method: Method = m.token_endpoint_auth_method || 'client_secret_basic';
        if (
          !['none', 'client_secret_basic', 'client_secret_post'].includes(method) ||
          !Array.isArray(m.redirect_uris) ||
          !m.redirect_uris.length ||
          m.redirect_uris.length > 16 ||
          !m.redirect_uris.every(
            (x: unknown) => typeof x === 'string' && validRedirect(pair.profile, x, pair.redirect),
          ) ||
          (m.grant_types &&
            (!Array.isArray(m.grant_types) ||
              !m.grant_types.includes('authorization_code') ||
              m.grant_types.some(
                (x: string) => !['authorization_code', 'refresh_token'].includes(x),
              ))) ||
          (m.response_types &&
            (!Array.isArray(m.response_types) ||
              m.response_types.length !== 1 ||
              m.response_types[0] !== 'code'))
        )
          throw new OAuthError('invalid_client_metadata');
        if (this.closed || this.pair !== pair || this.clients.size >= 128)
          throw new OAuthError('temporarily_unavailable');
        const id = 'devbridge-' + random(),
          secret = method === 'none' ? undefined : random();
        this.clients.set(id, {
          id,
          profile: pair.profile,
          mode: 'dcr',
          redirects: m.redirect_uris,
          method,
          secret: secret && digest(secret),
        });
        this.registrationTimes.set(id, Date.now());
        json(res, 201, {
          client_id: id,
          ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
          redirect_uris: m.redirect_uris,
          token_endpoint_auth_method: method,
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
        });
      } else if (path === '/authorize') {
        if (req.method !== 'GET') throw new OAuthError('invalid_request', 405);
        const pair = this.pairing(),
          p = params(u.searchParams);
        this.resourceCheck(p);
        if (this.pending.size || this.codes.size >= 32)
          throw new OAuthError('temporarily_unavailable', 429);
        const redirect = p.get('redirect_uri') || '',
          state = p.get('state') || '',
          ch = p.get('code_challenge') || '';
        const scope = p.get('scope') || 'mcp';
        if (
          p.get('response_type') !== 'code' ||
          p.get('code_challenge_method') !== 'S256' ||
          !validToken.test(ch) ||
          !state ||
          !scope.split(' ').includes('mcp') ||
          scope.split(' ').some((s) => !supportedScopes.includes(s))
        )
          throw new OAuthError('invalid_request');
        const client = await this.resolve(p.get('client_id') || '', pair);
        if (
          !client.redirects.includes(redirect) ||
          !validRedirect(pair.profile, redirect, pair.redirect)
        )
          throw new OAuthError('invalid_request');
        if (this.closed || this.pair !== pair || this.pending.size)
          throw new OAuthError('temporarily_unavailable');
        const key = random(),
          comparison = randomBytes(4).readUInt32BE().toString(16).padStart(8, '0').toUpperCase();
        const request: Request = {
          client,
          redirect,
          state,
          challenge: ch,
          scope,
          comparison,
          expires: Date.now() + 120000,
        };
        this.pending.set(key, request);
        this.pair = undefined;
        void Promise.resolve()
          .then(() =>
            pair.approve({
              clientId: client.id,
              name: webClients[client.profile].name,
              redirect,
              comparison,
              expiresAt: request.expires,
            }),
          )
          .then((agent) => {
            if (this.closed || this.pending.get(key) !== request || request.expires <= Date.now()) {
              if (agent) this.revoke(agent);
              return;
            }
            request.result = agent || false;
          })
          .catch(() => {
            request.result = false;
          });
        page(
          res,
          'Approve in VS Code',
          'Return to VS Code and review the requested permissions. Only approve if the verification codes match.',
          '/oauth/pending?id=' + key,
          comparison,
        );
      } else if (path === '/oauth/pending') {
        if (req.method !== 'GET') throw new OAuthError('invalid_request', 405);
        const key = params(u.searchParams).get('id') || '',
          r = this.pending.get(key);
        if (!r) {
          page(res, 'Authorization expired', 'Start Connect agent again in DevBridge.');
          return true;
        }
        if (r.result === undefined) {
          page(
            res,
            'Approve in VS Code',
            'Return to VS Code and review the requested permissions. Only approve if the verification codes match.',
            '/oauth/pending?id=' + key,
            r.comparison,
          );
          return true;
        }
        this.pending.delete(key);
        const redirect = new URL(r.redirect);
        redirect.searchParams.set('state', r.state);
        redirect.searchParams.set('iss', this.issuer);
        if (!r.result || !this.active(r.result))
          redirect.searchParams.set('error', 'access_denied');
        else {
          const code = random();
          this.codes.set(digest(code), {
            request: r,
            agent: r.result,
            expires: Date.now() + 60000,
          });
          redirect.searchParams.set('code', code);
        }
        res.writeHead(302, { Location: redirect.href }).end();
      } else {
        const p = params(new URLSearchParams(await body(req, 'application/x-www-form-urlencoded')));
        if (this.closed) throw new OAuthError('temporarily_unavailable', 503);
        this.resourceCheck(p);
        const client = this.clientAuth(req, p);
        if (path === '/revoke') {
          const raw = p.get('token') || '',
            d = digest(raw);
          for (const s of this.sessions.values())
            if (
              s.client === client &&
              (equal(s.access, d) || this.refreshSequence(s, raw) !== undefined)
            ) {
              this.forget(s.agent);
              this.revoke(s.agent);
              await this.commit();
              break;
            }
          json(res, 200, {});
        } else if (p.get('grant_type') === 'authorization_code') {
          const key = digest(p.get('code') || ''),
            code = this.codes.get(key),
            verifier = p.get('code_verifier') || '';
          if (
            !code ||
            code.expires <= Date.now() ||
            code.request.client !== client ||
            p.get('redirect_uri') !== code.request.redirect ||
            !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
            !equal(pkce(verifier), code.request.challenge) ||
            !this.active(code.agent) ||
            code.agent.paused
          )
            throw new OAuthError('invalid_grant');
          this.consumeProof(code.agent);
          this.codes.delete(key);
          const s: Session = {
            client,
            agent: code.agent,
            scope: code.request.scope,
            access: '',
            expires: 0,
            refreshKey: random(),
            sequence: 0,
          };
          this.sessions.set(code.agent.id, s);
          const tokens = this.issue(s);
          await this.commit();
          if (!this.active(s.agent) || s.agent.paused || this.sessions.get(s.agent.id) !== s)
            throw new OAuthError('invalid_grant');
          json(res, 200, tokens);
        } else if (p.get('grant_type') === 'refresh_token') {
          const raw = p.get('refresh_token') || '';
          const s = [...this.sessions.values()].find(
            (s) => s.client === client && this.refreshSequence(s, raw) !== undefined,
          );
          if (!s || !this.active(s.agent) || s.agent.paused) throw new OAuthError('invalid_grant');
          const n = this.refreshSequence(s, raw)!;
          if (n < s.sequence) {
            this.forget(s.agent);
            this.revoke(s.agent);
            await this.commit();
            throw new OAuthError('invalid_grant');
          }
          if (n !== s.sequence || s.sequence >= Number.MAX_SAFE_INTEGER - 2)
            throw new OAuthError('invalid_grant');
          if (p.has('scope') && p.get('scope') !== s.scope) throw new OAuthError('invalid_scope');
          this.consumeProof(s.agent);
          s.sequence++;
          const tokens = this.issue(s);
          await this.commit();
          if (
            !this.active(s.agent) ||
            s.agent.paused ||
            this.sessions.get(s.agent.id) !== s ||
            s.sequence !== n + 1
          )
            throw new OAuthError('invalid_grant');
          json(res, 200, tokens);
        } else throw new OAuthError('unsupported_grant_type');
      }
    } catch (e) {
      if (!res.headersSent) {
        const limited =
          (credentialRoute && ++budget.count > limit) ||
          (e instanceof OAuthError && e.status === 429);
        if (limited) res.setHeader('Retry-After', '60');
        json(res, limited ? 429 : e instanceof OAuthError ? e.status : 400, {
          error: limited
            ? 'temporarily_unavailable'
            : e instanceof OAuthError
              ? e.code
              : 'invalid_request',
        });
      } else res.end();
    } finally {
      if (credentialRoute) this.credentialInFlight--;
      else this.inFlight--;
    }
    return true;
  }
}
