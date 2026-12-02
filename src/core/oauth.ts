/** Local, opt-in OAuth authorization for web MCP clients. Tokens and registrations are gateway-session scoped. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Agent } from '../policy';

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
type Approval = { clientId: string; name: string; redirect: string; comparison: string };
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
  refresh: string;
  used: string[];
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
function page(res: ServerResponse, title: string, detail: string, poll?: string) {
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
      '<title>DevBridge authorization</title><style>body{font:16px system-ui;background:#161616;color:#eee;max-width:540px;margin:12vh auto;padding:24px}main{border:1px solid #444;border-radius:16px;padding:28px}p{color:#bbb;line-height:1.6}</style><main><small>DEVBRIDGE</small><h1>' +
      escape(title) +
      '</h1><p>' +
      escape(detail) +
      '</p></main></html>',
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
export class OAuthServer {
  readonly issuer: string;
  readonly resource: string;
  private pair?: Pair;
  private clients = new Map<string, Client>();
  private pending = new Map<string, Request>();
  private codes = new Map<string, Code>();
  private sessions = new Map<string, Session>();
  private fetching = false;
  private closed = false;
  constructor(
    endpoint: string,
    private active: (agent: Agent) => boolean,
    private revoke: (agent: Agent) => void,
    private fetchMetadata = fetch,
  ) {
    const u = https(endpoint);
    if (!u || u.pathname !== '/mcp' || u.search)
      throw Error('OAuth requires a public HTTPS MCP endpoint');
    this.issuer = u.origin;
    this.resource = u.href;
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
  private issue(s: Session, refresh: string) {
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
          'Compare this code with the DevBridge authorization prompt: ' +
            comparison +
            '. Only approve if both codes match.',
          '/oauth/pending?id=' + key,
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
            'Comparison code: ' + r.comparison,
            '/oauth/pending?id=' + key,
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
        this.resourceCheck(p);
        const client = this.clientAuth(req, p);
        if (path === '/revoke') {
          const d = digest(p.get('token') || '');
          for (const s of this.sessions.values())
            if (s.client === client && (equal(s.access, d) || equal(s.refresh, d))) {
              this.forget(s.agent);
              this.revoke(s.agent);
              break;
            }
          json(res, 200, {});
        } else if (p.get('grant_type') === 'authorization_code') {
          const key = digest(p.get('code') || ''),
            code = this.codes.get(key),
            verifier = p.get('code_verifier') || '';
          if (
            !code ||
            code.request.client !== client ||
            p.get('redirect_uri') !== code.request.redirect ||
            !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
            !equal(pkce(verifier), code.request.challenge) ||
            !this.active(code.agent) ||
            code.agent.paused
          )
            throw new OAuthError('invalid_grant');
          this.codes.delete(key);
          const refresh = random(),
            s: Session = {
              client,
              agent: code.agent,
              scope: code.request.scope,
              access: '',
              expires: 0,
              refresh: digest(refresh),
              used: [],
            };
          this.sessions.set(code.agent.id, s);
          json(res, 200, this.issue(s, refresh));
        } else if (p.get('grant_type') === 'refresh_token') {
          const d = digest(p.get('refresh_token') || '');
          const s = [...this.sessions.values()].find(
            (s) => s.client === client && (equal(s.refresh, d) || s.used.includes(d)),
          );
          if (!s || !this.active(s.agent) || s.agent.paused) throw new OAuthError('invalid_grant');
          if (s.used.includes(d)) {
            this.forget(s.agent);
            this.revoke(s.agent);
            throw new OAuthError('invalid_grant');
          }
          if (p.has('scope') && p.get('scope') !== s.scope) throw new OAuthError('invalid_scope');
          if (s.used.length >= 168) {
            this.forget(s.agent);
            this.revoke(s.agent);
            throw new OAuthError('invalid_grant');
          }
          const refresh = random();
          s.used.push(s.refresh);
          s.refresh = digest(refresh);
          json(res, 200, this.issue(s, refresh));
        } else throw new OAuthError('unsupported_grant_type');
      }
    } catch (e) {
      if (!res.headersSent)
        json(res, e instanceof OAuthError ? e.status : 400, {
          error: e instanceof OAuthError ? e.code : 'invalid_request',
        });
      else res.end();
    }
    return true;
  }
}
