/** Authenticated loopback MCP transport. Request identity and scheduling are enforced before dispatch to the workspace router. */
import { createServer, Server, IncomingMessage, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { JSONRPCMessageSchema, LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { Agent, authenticate, neverExpires } from './policy';
import { Registry, descriptions, bounded, errorTag } from './registry';
import type { TraceHandle } from './core/activity';
import {
  createTask,
  taskLabelSchema,
  taskLabelDescription,
  withTask,
  type RequestTask,
} from './core/request-task';
import { WorkspaceRouter } from './router';
import { collaborationOperations } from './core/collaboration';
import { coreInstructions, recovery, type Capability } from './core/guidance';
import { Media, isMedia } from './media';
import { Limits, profiles, Scheduler } from './scheduler';
import type { OAuthServer } from './core/oauth';
import { brand } from './core/branding';
import type { AutomationManager } from './core/automation/manager';
import type { Engine } from './core/automation/installer';
export type TransportMode = 'Automatic' | 'JSON' | 'SSE';
export function effectiveTransport(mode: TransportMode, provider: string): 'JSON' | 'SSE' {
  if (provider === 'Cloudflare Quick Tunnel') return 'JSON';
  return mode === 'JSON' ? 'JSON' : 'SSE';
}
type LegacySession = {
  agent: Agent;
  controller: AbortController;
  mcp: McpServer;
  transport: SSEServerTransport;
  timer?: ReturnType<typeof setTimeout>;
  keepAlive?: ReturnType<typeof setInterval>;
};
/** Own the authenticated loopback HTTP gateway and MCP transports; public tunnels are managed separately. */
export class Gateway {
  private server?: Server;
  private oauth?: OAuthServer;
  private automation?: AutomationManager;
  private approveAutomation?: (
    agent: Agent,
    engine: Engine,
    operation: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<boolean>;
  setAutomation(manager: AutomationManager, approve: NonNullable<Gateway['approveAutomation']>) {
    this.automation = manager;
    this.approveAutomation = approve;
  }
  setOAuth(oauth: OAuthServer) {
    this.oauth?.close();
    this.oauth = oauth;
  }
  private identityObserver?: (agent: Agent, info: unknown) => void;
  setIdentityObserver(observer: (agent: Agent, info: unknown) => void) {
    this.identityObserver = observer;
  }
  private observeIdentity(agent: Agent, info: unknown) {
    if (
      !info ||
      this.stopped ||
      !this.agents().includes(agent) ||
      agent.paused ||
      agent.expires <= Date.now()
    )
      return;
    try {
      this.identityObserver?.(agent, info);
    } catch {
      /* presentation must not disrupt MCP */
    }
  }
  private pending = 0;
  private mediaInFlight = new Map<string, number>();
  private legacyPending = new Map<string, number>();
  private totalMediaInFlight() {
    let total = 0;
    for (const count of this.mediaInFlight.values()) total += count;
    return total;
  }
  private scheduler: Scheduler;
  private requests = new Map<AbortController, string>();
  private stopped = false;
  private legacySessions = new Map<string, LegacySession>();
  readonly instance = randomBytes(18).toString('base64url');
  setResponseMode(mode: 'JSON' | 'SSE', legacy = false) {
    this.mode = mode;
    this.legacyEnabled = legacy;
  }
  get stats() {
    return this.scheduler.stats;
  }
  constructor(
    private registry: Registry | WorkspaceRouter,
    private agents: () => Agent[],
    private maxOutput: () => number,
    private mode: 'JSON' | 'SSE' = 'JSON',
    limits: Limits = profiles.Balanced,
    public legacyEnabled = false,
    private trace?: (
      agent: Agent,
      tool: string,
      operation: string,
      workspace: string | undefined,
      args: unknown,
      task?: RequestTask,
    ) => TraceHandle,
    private localOnly = false,
  ) {
    this.scheduler = new Scheduler(limits);
  }
  async start(port = 0) {
    if (this.server || this.stopped) throw Error('Gateway already started or stopped');
    const server = createServer((req, res) => {
      void this.handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
    server.requestTimeout = 15000;
    server.headersTimeout = 10000;
    this.server = server;
    try {
      await new Promise<void>((resolve, reject) => {
        const closed = () => reject(Error('Gateway startup cancelled'));
        server.once('close', closed);
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('close', closed);
          server.off('error', reject);
          resolve();
        });
      });
      if (this.stopped) throw Error('Gateway startup cancelled');
    } catch (e) {
      this.server = undefined;
      throw e;
    }
    return (server.address() as AddressInfo).port;
  }
  /** Cancel scheduled and active requests associated with a credential. */
  cancelOwner(owner: string, revokeAutomation = true) {
    if (revokeAutomation) {
      void this.automation?.revoke('browser', owner).catch(() => {});
      void this.automation?.revoke('computer', owner).catch(() => {});
    }
    for (const [controller, id] of this.requests) if (id === owner) controller.abort();
    this.scheduler.cancel(owner);
    for (const [id, session] of this.legacySessions)
      if (session.agent.id === owner) this.closeLegacy(id);
  }
  refreshExpiry(agent: Agent) {
    for (const [id, session] of this.legacySessions)
      if (session.agent.id === agent.id) {
        if (session.timer) clearTimeout(session.timer);
        session.timer = this.scheduleLegacyClose(id, agent);
      }
  }
  private scheduleLegacyClose(id: string, agent: Agent): ReturnType<typeof setTimeout> | undefined {
    if (neverExpires(agent)) return undefined;
    const rem = Math.max(0, agent.expires - Date.now());
    if (rem > 2147483647)
      return setTimeout(() => {
        const s = this.legacySessions.get(id);
        if (s) s.timer = this.scheduleLegacyClose(id, agent);
      }, 2147483647);
    return setTimeout(() => this.closeLegacy(id), rem);
  }
  async stop() {
    this.stopped = true;
    this.oauth?.close();
    this.scheduler.close();
    for (const id of [...this.legacySessions.keys()]) this.closeLegacy(id);
    for (const controller of this.requests.keys()) controller.abort();
    const server = this.server;
    this.server = undefined;
    await this.automation?.dispose();
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
  /** Apply transport and credential checks before dispatching modern MCP traffic. */
  private async handle(req: IncomingMessage, res: ServerResponse) {
    if (this.stopped) {
      res.writeHead(503).end();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const raw = req.url || '';
    if (
      this.oauth &&
      raw.startsWith('/') &&
      !raw.startsWith('//') &&
      (await this.oauth.handle(req, res))
    )
      return;
    // Only an exact /mcp?access_token=<issued token> is accepted. Never pass
    // URL credentials to the SDK, legacy SSE, or diagnostics.
    const direct = /^\/mcp\?access_token=([A-Za-z0-9_-]{43})$/.exec(raw);
    const directAttempt = raw.startsWith('/mcp?');
    const legacyRoute = this.legacyEnabled && (raw === '/sse' || raw.startsWith('/messages?'));
    if (!directAttempt && /[?&]access_token(?:=|&|$)/i.test(raw)) {
      res.writeHead(404).end();
      return;
    }
    if (raw !== '/mcp' && !directAttempt && !legacyRoute) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader('X-DevBridge-Instance', this.instance);
    if (req.headers.origin) {
      res.writeHead(403).end();
      return;
    }
    if (this.localOnly) {
      const port = (this.server?.address() as AddressInfo | null)?.port;
      const host = req.headers.host?.toLowerCase();
      if (!port || (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)) {
        res.writeHead(403).end();
        return;
      }
    }
    const auth = req.headers.authorization;
    if (directAttempt && (!direct || auth !== undefined)) {
      res.writeHead(401).end();
      return;
    }
    const agent = direct
      ? authenticate(
          this.agents().filter((a) => a.authSource === 'direct'),
          direct[1],
        )
      : typeof auth === 'string' && auth.startsWith('Bearer ')
        ? authenticate(
            this.agents().filter((a) => a.authSource !== 'direct' && a.authSource !== 'oauth'),
            auth.slice(7),
          ) || (!legacyRoute ? this.oauth?.authenticate(auth.slice(7)) : undefined)
        : undefined;
    if (!agent) {
      if (directAttempt) {
        res.writeHead(401).end();
        return;
      }
      res
        .writeHead(401, {
          'WWW-Authenticate': this.oauth
            ? 'Bearer resource_metadata="' + this.oauth.metadataUrl + '", scope="mcp"'
            : 'Bearer',
        })
        .end();
      return;
    }
    if (direct) req.url = '/mcp';
    if (legacyRoute) {
      await this.handleLegacy(agent, req, res);
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    if (
      this.pending >= this.scheduler.limits.global + this.scheduler.limits.queue ||
      [...this.requests.values()].filter((id) => id === agent.id).length >=
        this.scheduler.limits.perAgent + this.scheduler.perAgentQueue
    ) {
      res.writeHead(429, { 'Retry-After': '1' }).end();
      return;
    }
    if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
      res.writeHead(415).end();
      return;
    }
    this.pending++;
    const controller = new AbortController();
    this.requests.set(controller, agent.id);
    let keepAlive: ReturnType<typeof setInterval> | undefined;
    if (this.mode === 'SSE') {
      res.setHeader('X-Accel-Buffering', 'no');
      keepAlive = setInterval(() => {
        if (
          res.headersSent &&
          !res.writableEnded &&
          String(res.getHeader('content-type') || '').includes('text/event-stream')
        )
          try {
            res.write(': keep-alive\n\n');
          } catch {
            clearInterval(keepAlive);
          }
      }, 15000);
    }
    res.once('close', () => {
      if (keepAlive) clearInterval(keepAlive);
      if (!res.writableFinished) controller.abort();
    });
    const mediaReleases = new Set<() => void>();
    const releaseMedia = () => {
      for (const release of mediaReleases) release();
      mediaReleases.clear();
    };
    res.once('finish', releaseMedia);
    res.once('close', releaseMedia);
    const mcp = this.makeMcp(agent, controller, this.mode === 'SSE', (release) => {
      if (res.writableFinished || res.destroyed) release();
      else mediaReleases.add(release);
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: this.mode === 'JSON',
    });
    try {
      const body = await this.readBody(req, res);
      if (body === undefined) return;
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
      this.observeIdentity(agent, mcp.server.getClientVersion());
    } finally {
      if (keepAlive) clearInterval(keepAlive);
      this.pending--;
      this.requests.delete(controller);
      await mcp.close().catch(() => {});
    }
  }
  /** Register the compact public tools and route validated operations through the registry. */
  private makeMcp(
    agent: Agent,
    controller: AbortController,
    streaming: boolean,
    retainMedia?: (release: () => void) => void,
  ) {
    const collaboration =
      this.registry instanceof WorkspaceRouter && this.registry.collaborationEnabled;
    const mcp = new McpServer(brand, {
      instructions: coreInstructions(this.registry instanceof WorkspaceRouter, collaboration),
    });
    const deviceCapabilities = (): Capability[] =>
      retainMedia && this.automation && this.approveAutomation
        ? (['browser', 'computer'] as const)
            .filter((engine) => this.automation!.isEnabled(engine, agent.id))
            .map((engine) => ({
              id: 'list',
              tool: engine,
              permission: this.automation!.permission(engine, agent.id),
            }))
        : [];
    const stillActive = () =>
      !controller.signal.aborted &&
      !this.stopped &&
      this.agents().includes(agent) &&
      !agent.paused &&
      agent.expires > Date.now();
    const security =
      agent.authSource === 'direct'
        ? { securitySchemes: [{ type: 'noauth' }] }
        : agent.authSource === 'oauth'
          ? this.oauth?.security
          : undefined;
    const text = (value: string) => ({ content: [{ type: 'text' as const, text: value }] });
    const error = (e: unknown, workspaceId?: string) => {
      const tag = errorTag(e);
      let guidance: ReturnType<typeof recovery> = {};
      try {
        const lookup =
          this.registry instanceof WorkspaceRouter
            ? this.registry.guidanceLookup(agent, workspaceId).lookup
            : (id: string) => (this.registry as Registry).guidanceCapability(agent, id);
        guidance = recovery(tag, lookup);
      } catch {
        guidance = recovery(tag, () => undefined);
      }
      return {
        ...text(
          bounded(
            {
              ok: false,
              error: e instanceof Error ? e.message : 'Operation failed',
              code: tag.toUpperCase().replace(/-/g, '_'),
              retryable: [
                'stale-hash',
                'timeout',
                'no-match',
                'work-session-required',
                'collaboration-conflict',
                'project-revision',
              ].includes(tag),
              ...guidance,
            },
            this.maxOutput(),
          ),
        ),
        isError: true,
      };
    };
    const schedule = <T>(fn: () => Promise<T> | T) =>
      this.scheduler.run(agent.id, controller.signal, () => {
        if (!stillActive()) throw Error('Session revoked or expired');
        return fn();
      });
    const observe = (
      tool: string,
      operation: string,
      workspace: string | undefined,
      args: unknown,
      task: RequestTask,
    ) => {
      try {
        return this.trace?.(agent, tool, operation, workspace, args, task);
      } catch {
        return undefined;
      }
    };
    const finish = (trace: TraceHandle | undefined, status: string, result: unknown) => {
      try {
        trace?.finish(status, result);
      } catch {}
      return result;
    };
    const started = (trace: TraceHandle | undefined) => {
      try {
        trace?.running();
      } catch {}
    };
    const workspace = z.string().min(1).max(100).optional();
    mcp.registerTool(
      'discover',
      {
        description:
          'Find allowed operations; specify workspace when needed. Exact ID returns schema; operations returns up to six schemas. ' +
          (this.registry instanceof WorkspaceRouter
            ? 'For workflow help use context/guide.get. '
            : '') +
          taskLabelDescription,
        inputSchema: {
          label: taskLabelSchema,
          query: z.string().max(256).optional(),
          operation: z.string().max(100).optional(),
          operations: z.array(z.string().min(1).max(100)).min(1).max(6).optional(),
          offset: z.number().int().min(0).max(1000).optional(),
          workspace,
        },
        _meta: security,
        annotations: { readOnlyHint: true },
      },
      async (a) => {
        const task = createTask('discover', a.operation || 'discover', a.label);
        const { label: _label, ...args } = a;
        const trace = observe('discover', a.operation || 'discover', a.workspace, args, task);
        try {
          const result = await schedule(() => {
            started(trace);
            const find = (operation?: string) =>
              this.registry instanceof WorkspaceRouter
                ? this.registry.discover(agent, a.query, operation, a.offset, a.workspace)
                : this.registry.discover(agent, a.query, operation, a.offset);
            return text(
              bounded(
                a.operations
                  ? [...new Set(a.operations)].flatMap((id) => find(id))
                  : find(a.operation),
                this.maxOutput(),
              ),
            );
          });
          finish(trace, 'ok', result);
          return result;
        } catch (e) {
          const result = error(e);
          finish(trace, errorTag(e), result);
          return result;
        }
      },
    );
    for (const [key, description] of Object.entries(descriptions)) {
      const category = key as keyof typeof descriptions;
      mcp.registerTool(
        category,
        {
          description:
            description +
            (collaboration
              ? ' Start a work session with context/session.start before workspace calls; end with context/session.end. '
              : '') +
            ' Use discover for arguments; workspace.list for IDs. ' +
            taskLabelDescription,
          inputSchema: {
            operation: z.string().min(1).max(100),
            label: taskLabelSchema,
            workspace,
            args: z.record(z.string(), z.unknown()).optional(),
          },
          _meta: security,
          annotations: {
            readOnlyHint: ['context', 'read', 'search', 'inspect'].includes(category),
            destructiveHint: ['action', 'edit', 'run', 'process'].includes(category),
            openWorldHint: ['action', 'run'].includes(category),
          },
        },
        async (a, extra) => {
          const task = createTask(category, a.operation, a.label);
          const coordinationCall =
            collaboration && Object.hasOwn(collaborationOperations, a.operation);
          const trace = observe(
            category,
            a.operation,
            a.workspace,
            coordinationCall ? {} : (a.args ?? {}),
            task,
          );
          try {
            // A suspended inbox request has its own strict capacity limits. Do not hold a scheduler slot needed by the replying agent.
            if (
              category === 'context' &&
              a.operation === 'collaboration.wait' &&
              this.registry instanceof WorkspaceRouter &&
              collaboration
            ) {
              started(trace);
              const signal = AbortSignal.any([controller.signal, extra.signal]);
              if (!stillActive() || signal.aborted) throw Error('Request cancelled');
              const result = await this.registry.call(
                agent,
                category,
                a.operation,
                a.args ?? {},
                this.maxOutput(),
                a.workspace,
                signal,
              );
              if (!stillActive() || signal.aborted) throw Error('Request cancelled');
              if (typeof result !== 'string') throw Error('Unexpected collaboration result');
              finish(trace, 'ok', { operation: a.operation });
              return text(result);
            }
            const response = await schedule(() =>
              withTask(task, async () => {
                started(trace);
                const signal = AbortSignal.any([controller.signal, extra.signal]);
                const progress = extra._meta?.progressToken;
                if (streaming && progress !== undefined)
                  await extra
                    .sendNotification({
                      method: 'notifications/progress',
                      params: {
                        progressToken: progress,
                        progress: 0,
                        total: 1,
                        message: 'Running operation',
                      },
                    })
                    .catch(() => {});
                let release: (() => void) | undefined;
                if (category === 'read' && a.operation === 'file.readMedia') {
                  if (!retainMedia) throw Error('Media transfer requires modern Streamable HTTP');
                  const current = this.mediaInFlight.get(agent.id) || 0;
                  if (current >= 2 || this.totalMediaInFlight() >= 6)
                    throw Error('Media transfer capacity reached; retry later');
                  this.mediaInFlight.set(agent.id, current + 1);
                  let released = false;
                  release = () => {
                    if (!released) {
                      released = true;
                      const left = (this.mediaInFlight.get(agent.id) || 1) - 1;
                      if (left > 0) this.mediaInFlight.set(agent.id, left);
                      else this.mediaInFlight.delete(agent.id);
                    }
                  };
                }
                try {
                  let result: string | Media;
                  let reminder: string | undefined;
                  if (
                    this.registry instanceof WorkspaceRouter &&
                    category === 'context' &&
                    a.operation === 'guide.get'
                  )
                    result = this.registry.getGuide(
                      agent,
                      a.args ?? {},
                      this.maxOutput(),
                      a.workspace,
                      deviceCapabilities(),
                      !!retainMedia,
                    );
                  else if (this.registry instanceof WorkspaceRouter)
                    result = await this.registry.call(
                      agent,
                      category,
                      a.operation,
                      a.args ?? {},
                      this.maxOutput(),
                      a.workspace,
                      signal,
                      (hint) => {
                        reminder = hint;
                      },
                    );
                  else {
                    const value = await this.registry.invoke(
                      agent,
                      category,
                      a.operation,
                      a.args ?? {},
                      signal,
                    );
                    result = isMedia(value)
                      ? value
                      : this.registry.format(agent, a.operation, value, this.maxOutput());
                    if (!isMedia(value) && !signal.aborted && stillActive()) {
                      try {
                        reminder = this.registry.agentGuidance(
                          agent,
                          a.operation,
                          value,
                          a.args ?? {},
                        );
                      } catch {
                        /* advisory only */
                      }
                    }
                  }
                  if (!stillActive() || signal.aborted) throw Error('Request cancelled');
                  if (streaming && progress !== undefined)
                    await extra
                      .sendNotification({
                        method: 'notifications/progress',
                        params: {
                          progressToken: progress,
                          progress: 1,
                          total: 1,
                          message: 'Completed',
                        },
                      })
                      .catch(() => {});
                  if (typeof result === 'string') {
                    const response = text(result);
                    // Preserve the primary JSON/text payload exactly; guidance is a separate content block.
                    if (reminder) response.content.push({ type: 'text', text: reminder });
                    return response;
                  }
                  const content = mediaContent(result);
                  if (release && retainMedia) {
                    retainMedia(release);
                    release = undefined;
                  }
                  return content;
                } finally {
                  release?.();
                }
              }),
            );
            finish(trace, 'ok', coordinationCall ? { operation: a.operation } : response);
            return response;
          } catch (e) {
            const response = error(e, a.workspace);
            finish(
              trace,
              errorTag(e),
              coordinationCall ? { operation: a.operation, code: errorTag(e) } : response,
            );
            return response;
          }
        },
      );
    }
    // Automation is device-scoped, never inherited from a workspace or Turbo preset.
    const automation = this.automation;
    const approve = this.approveAutomation;
    if (automation && approve && retainMedia) {
      for (const engine of ['browser', 'computer'] as const) {
        if (!automation.isEnabled(engine, agent.id)) continue;
        mcp.registerTool(
          engine,
          {
            description:
              'Locally authorized ' +
              engine +
              ' automation. Use operation "list" for reviewed upstream names; pass args.name to retrieve one input schema. Actions follow local device permissions.',
            inputSchema: {
              operation: z.string().min(1).max(100),
              label: taskLabelSchema,
              args: z.record(z.string(), z.unknown()).optional(),
            },
            _meta: security,
            annotations: { openWorldHint: true },
          },
          async (a, extra) => {
            const task = createTask(engine, a.operation, a.label);
            // Automation content may contain personal desktop data. Audit metadata only.
            const trace = observe(engine, a.operation, undefined, {}, task);
            try {
              const result = await schedule(() =>
                withTask(task, async () => {
                  started(trace);
                  const signal = AbortSignal.any([controller.signal, extra.signal]);
                  if (a.operation === 'list') {
                    const tools = await automation.list(engine, agent.id);
                    const name = a.args?.name;
                    if (name !== undefined) {
                      if (typeof name !== 'string') throw Error('Expected a tool name');
                      const tool = tools.find((t) => t.name === name);
                      if (!tool) throw Error('Unknown automation operation');
                      return text(
                        bounded(
                          {
                            name: tool.name,
                            description: tool.description,
                            inputSchema: tool.inputSchema,
                          },
                          this.maxOutput(),
                        ),
                      );
                    }
                    return text(
                      bounded(
                        tools.map((t) => ({
                          name: t.name,
                          description: t.description?.slice(0, 120),
                        })),
                        this.maxOutput(),
                      ),
                    );
                  }
                  const response = await automation.call(
                    engine,
                    agent.id,
                    a.operation,
                    a.args ?? {},
                    async () =>
                      stillActive() &&
                      (await approve(agent, engine, a.operation, a.args ?? {}, signal)) &&
                      stillActive(),
                    signal,
                  );
                  if (!stillActive() || signal.aborted || !automation.isEnabled(engine, agent.id))
                    throw Error('Automation cancelled');
                  const parts = Array.isArray(response.content) ? response.content : [];
                  const content: (
                    | { type: 'text'; text: string }
                    | { type: 'image'; data: string; mimeType: string }
                  )[] = [];
                  let remaining = this.maxOutput();
                  let mediaRemaining = 5_333_336;
                  for (const part of parts) {
                    if (part.type === 'text' && typeof part.text === 'string' && remaining > 0) {
                      content.push({ type: 'text', text: part.text.slice(0, remaining) });
                      remaining -= Math.min(remaining, part.text.length);
                    } else if (
                      part.type === 'image' &&
                      typeof part.data === 'string' &&
                      ['image/png', 'image/jpeg', 'image/webp'].includes(String(part.mimeType)) &&
                      part.data.length <= mediaRemaining
                    ) {
                      mediaRemaining -= part.data.length;
                      content.push({
                        type: 'image',
                        data: part.data,
                        mimeType: String(part.mimeType),
                      });
                    }
                  }
                  if (!content.length)
                    content.push({ type: 'text', text: 'No supported output returned' });
                  return { content, isError: response.isError === true };
                }),
              );
              finish(trace, 'isError' in result && result.isError ? 'error' : 'ok', {
                automation: engine,
                operation: a.operation,
              });
              return result;
            } catch (e) {
              finish(trace, errorTag(e), { automation: engine, operation: a.operation });
              return error(e);
            }
          },
        );
      }
    }
    return mcp;
  }
  private async readBody(req: IncomingMessage, res: ServerResponse): Promise<unknown | undefined> {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 512000) {
        res.writeHead(413).end();
        return;
      }
      chunks.push(Buffer.from(chunk));
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      res.writeHead(400).end();
      return;
    }
  }
  private closeLegacy(id: string) {
    const session = this.legacySessions.get(id);
    if (!session) return;
    this.legacySessions.delete(id);
    clearTimeout(session.timer);
    if (session.keepAlive) clearInterval(session.keepAlive);
    session.controller.abort();
    void session.mcp.close().catch(() => {});
  }
  /** Handle optional legacy SSE with separate stream and message-session authorization. */
  private async handleLegacy(agent: Agent, req: IncomingMessage, res: ServerResponse) {
    if (req.url === '/sse') {
      if (req.method !== 'GET') {
        res.writeHead(405, { Allow: 'GET' }).end();
        return;
      }
      if (!req.headers.accept?.includes('text/event-stream')) {
        res.writeHead(406).end();
        return;
      }
      if (
        this.legacySessions.size >= 8 ||
        [...this.legacySessions.values()].filter((s) => s.agent === agent).length >= 2
      ) {
        res.writeHead(429).end();
        return;
      }
      res.setHeader('X-Accel-Buffering', 'no');
      const controller = new AbortController();
      const mcp = this.makeMcp(agent, controller, true);
      const transport = new SSEServerTransport('/messages', res);
      const id = transport.sessionId;
      const timer = this.scheduleLegacyClose(id, agent);
      const keepAlive = setInterval(() => {
        if (res.headersSent && !res.writableEnded)
          try {
            res.write(': keep-alive\n\n');
          } catch {
            this.closeLegacy(id);
          }
      }, 15000);
      this.legacySessions.set(id, { agent, controller, mcp, transport, timer, keepAlive });
      res.once('close', () => this.closeLegacy(id));
      try {
        await mcp.connect(transport);
      } catch (e) {
        this.closeLegacy(id);
        throw e;
      }
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    const id = new URL(req.url!, 'http://localhost').searchParams.get('sessionId');
    const session = id && this.legacySessions.get(id);
    if (!session || session.agent !== agent) {
      res.writeHead(404).end();
      return;
    }
    const agentInFlight =
      [...this.requests.values()].filter((x) => x === agent.id).length +
      (this.legacyPending.get(agent.id) || 0);
    if (
      this.pending >= this.scheduler.limits.global + this.scheduler.limits.queue ||
      agentInFlight >= this.scheduler.limits.perAgent + this.scheduler.perAgentQueue
    ) {
      res.writeHead(429, { 'Retry-After': '1' }).end();
      return;
    }
    if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
      res.writeHead(415).end();
      return;
    }
    this.pending++;
    this.legacyPending.set(agent.id, (this.legacyPending.get(agent.id) || 0) + 1);
    try {
      const body = await this.readBody(req, res);
      if (body === undefined) return;
      const parsed = JSONRPCMessageSchema.safeParse(body);
      if (!parsed.success) {
        res.writeHead(400).end();
        return;
      }
      if (
        session.controller.signal.aborted ||
        !this.agents().includes(agent) ||
        agent.paused ||
        agent.expires <= Date.now()
      ) {
        res.writeHead(401).end();
        return;
      }
      await session.transport.handlePostMessage(req, res, parsed.data);
      this.observeIdentity(agent, session.mcp.server.getClientVersion());
    } finally {
      this.pending--;
      const next = (this.legacyPending.get(agent.id) || 1) - 1;
      if (next > 0) this.legacyPending.set(agent.id, next);
      else this.legacyPending.delete(agent.id);
    }
  }
}
/** Convert a media read into MCP image, audio or embedded resource content. */
function mediaContent(m: Media) {
  if (m.mimeType.startsWith('image/'))
    return { content: [{ type: 'image' as const, data: m.base64, mimeType: m.mimeType }] };
  if (m.mimeType.startsWith('audio/'))
    return { content: [{ type: 'audio' as const, data: m.base64, mimeType: m.mimeType }] };
  const uri = 'file:///' + encodeURI(m.file.replace(/\\/g, '/').replace(/^\//, ''));
  return {
    content: [
      { type: 'resource' as const, resource: { uri, mimeType: m.mimeType, blob: m.base64 } },
    ],
  };
}
/** Verify the actual initialize response through a selected endpoint using a no-workspace probe credential. */
export async function probeTransport(
  endpoint: string,
  instance: string,
  mode: 'JSON' | 'SSE',
  token: string,
  signal: AbortSignal,
) {
  const response = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'DevBridge connectivity probe', version: '1' },
      },
    }),
  });
  const type = response.headers.get('content-type') || '';
  if (
    !response.ok ||
    response.headers.get('x-devbridge-instance') !== instance ||
    !type.includes(mode === 'SSE' ? 'text/event-stream' : 'application/json')
  ) {
    await response.body?.cancel();
    throw Error('MCP ' + mode + ' response did not pass endpoint verification');
  }
  const reader = response.body?.getReader();
  if (!reader) throw Error('MCP response body missing');
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 64000) throw Error('MCP initialize response too large');
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const body = Buffer.concat(chunks).toString('utf8');
  const messages =
    mode === 'JSON'
      ? [JSON.parse(body)]
      : body
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => {
            try {
              return JSON.parse(line.slice(5));
            } catch {
              return null;
            }
          });
  if (
    !messages.some(
      (message) => message?.id === 1 && message?.result?.serverInfo?.name === 'DevBridge',
    )
  )
    throw Error('Invalid MCP initialize response');
}
