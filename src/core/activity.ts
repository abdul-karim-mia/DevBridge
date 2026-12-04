import { redact } from '../policy';
export const TRACE_LIMIT = 16000;
export interface ActivityRecord {
  id: number;
  time: number;
  agentId: string;
  agent: string;
  workspace: string;
  workspaceId?: string;
  operation: string;
  label?: string;
  labelSource?: 'agent' | 'generated';
  requestId?: string;
  status: string;
  duration: number;
  tool?: string;
  hasDetail?: boolean;
  requestPreview?: string;
  responsePreview?: string;
  jobId?: string;
  revision?: number;
}
export interface Payload {
  text: string;
  truncated: boolean;
  characters: number;
}
export interface ActivityDetail {
  id: number;
  revision: number;
  request?: Payload;
  response?: Payload;
}
export interface TraceHandle {
  running(): void;
  finish(status: string, response: unknown): void;
}
const sensitiveKey =
  /^(?:authorization|cookie|set[-_]?cookie|(?:.*[-_])?(?:password|passphrase|secret|token|authtoken|api[-_]?key|private[-_]?key|credential)s?)$/i;
export function diagnosticText(text: string) {
  return redact(text)
    .replace(/-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*/g, '[REDACTED PRIVATE KEY]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:[A-Za-z0-9_-]{43})\b/g, '[REDACTED TOKEN]')
    .replace(
      /\b((?:[a-z_]*token|[a-z_]*password|[a-z_]*secret|api[_-]?key|cookie)\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+|$)/gi,
      '$1[REDACTED]',
    )
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}
export function payload(value: unknown, limit = TRACE_LIMIT): Payload {
  let serialized: string;
  try {
    serialized =
      JSON.stringify(
        value ?? null,
        (key, v) => {
          if (
            sensitiveKey.test(key) ||
            (/^(?:base64|data|blob)$/i.test(key) && typeof v === 'string' && v.length > 128)
          )
            return '[REDACTED FIELD]';
          if (typeof v === 'string') return diagnosticText(v);
          return v;
        },
        2,
      ) ?? 'null';
  } catch {
    serialized = '[Response unavailable]';
  }
  return {
    text: serialized.slice(0, limit),
    truncated: serialized.length > limit,
    characters: serialized.length,
  };
}
/** Capture only tool result text and media descriptors, not JSON-RPC envelopes, HTTP headers or binary content. */
export function toolResponse(result: unknown): unknown {
  if (!result || typeof result !== 'object') return result;
  const r = result as {
    content?: {
      type?: string;
      text?: string;
      mimeType?: string;
      resource?: { mimeType?: string; uri?: string };
      data?: string;
    }[];
    isError?: boolean;
  };
  if (!Array.isArray(r.content)) return result;
  return {
    isError: !!r.isError,
    content: r.content.map((c) => {
      if (c.type === 'text' && typeof c.text === 'string') {
        let text: unknown = c.text;
        try {
          text = JSON.parse(c.text);
        } catch {}
        return { type: 'text', text };
      }
      return {
        type: c.type || 'unknown',
        mimeType: c.mimeType || c.resource?.mimeType,
        omitted: 'Binary or embedded content not retained',
      };
    }),
  };
}
function jobId(result: unknown): string | undefined {
  if (!result || typeof result !== 'object') return;
  const content = (result as { content?: { type?: string; text?: string }[] }).content;
  if (!Array.isArray(content)) return;
  for (const part of content) {
    if (part.type !== 'text' || typeof part.text !== 'string') continue;
    try {
      const data = JSON.parse(part.text);
      if (
        typeof data?.id === 'string' &&
        /^[a-f0-9-]{36}$/.test(data.id) &&
        typeof data.state === 'string'
      )
        return data.id;
    } catch {}
  }
}
/** Bounded, session-only audit history. Metadata and redacted payloads are retained separately for on-demand inspection. */
export class ActivityManager {
  private records: ActivityRecord[] = [];
  private sequence = 0;
  private clearedAt = 0;
  get totalCalls() {
    return this.sequence - this.clearedAt;
  }
  private details = new Map<number, ActivityDetail>();
  private last = new Map<string, number>();
  private capture = true;
  constructor(private changed: () => void = () => {}) {}
  get capturing() {
    return this.capture;
  }
  /** Disabling capture discards payloads but preserves operation metadata. */
  setCapture(enabled: boolean) {
    this.capture = enabled;
    if (!enabled) {
      this.details.clear();
      for (const r of this.records) {
        delete r.requestPreview;
        delete r.responsePreview;
        r.hasDetail = false;
        r.revision = (r.revision || 0) + 1;
      }
    }
    this.changed();
  }
  /** Prefer evicting completed calls so running operations remain inspectable. */
  private insert(r: ActivityRecord) {
    this.records.unshift(r);
    if (this.records.length > 100) {
      let index = this.records.length - 1;
      while (
        index >= 0 &&
        ['running', 'queued', 'awaiting-approval'].includes(this.records[index].status)
      )
        index--;
      if (index < 0) index = this.records.length - 1;
      const [expired] = this.records.splice(index, 1);
      this.details.delete(expired.id);
    }
    this.last.set(r.agentId, r.time);
    this.changed();
  }
  add(
    agentId: string,
    agent: string,
    workspace: string,
    operation: string,
    status: string,
    duration: number,
  ) {
    const record = {
      id: ++this.sequence,
      time: Date.now(),
      agentId,
      agent,
      workspace,
      operation,
      status,
      duration,
    };
    this.insert(record);
    return record;
  }
  /** Create a trace handle covering the tool-call lifecycle from dispatch through completion. */
  begin(
    agentId: string,
    agent: string,
    workspace: string,
    tool: string,
    operation: string,
    args: unknown,
    task?: import('./request-task').RequestTask,
    workspaceId?: string,
  ): TraceHandle {
    const record: ActivityRecord = {
      id: ++this.sequence,
      time: Date.now(),
      agentId,
      agent: diagnosticText(agent).slice(0, 100),
      workspace: diagnosticText(workspace).slice(0, 100),
      ...(workspaceId ? { workspaceId } : {}),
      tool,
      operation: diagnosticText(operation).slice(0, 100),
      ...(task ? { label: task.label, labelSource: task.source, requestId: task.requestId } : {}),
      status: 'queued',
      duration: 0,
      hasDetail: this.capture,
      revision: 1,
    };
    if (this.capture) {
      const request = payload(
        operation === 'job.input' && args && typeof args === 'object'
          ? { ...args, text: '[STDIN NOT RETAINED]' }
          : args,
      );
      this.details.set(record.id, { id: record.id, revision: 1, request });
      record.requestPreview =
        request.text.replace(/\s+/g, ' ').slice(0, 180) + (request.text.length > 180 ? '...' : '');
    }
    this.insert(record);
    let finished = false;
    const update = () => {
      record.revision = (record.revision || 0) + 1;
      const d = this.details.get(record.id);
      if (d) d.revision = record.revision;
      this.changed();
    };
    return {
      running: () => {
        if (!finished && this.records.includes(record)) {
          record.status = 'running';
          update();
        }
      },
      finish: (status, result) => {
        if (finished) return;
        finished = true;
        if (!this.records.includes(record)) return;
        record.status = status;
        record.duration = Date.now() - record.time;
        this.last.set(agentId, Date.now());
        if (tool === 'run' || operation === 'git.push' || operation.startsWith('job.'))
          record.jobId = jobId(result);
        const detail = this.details.get(record.id);
        if (detail && this.capture) {
          const response = payload(toolResponse(result));
          detail.response = response;
          record.responsePreview =
            response.text.replace(/\s+/g, ' ').slice(0, 180) +
            (response.text.length > 180 ? '...' : '');
        }
        update();
      },
    };
  }
  setAwaitingApproval(requestId: string, waiting: boolean) {
    const record = this.records.find(
      (r) => r.requestId === requestId && ['running', 'awaiting-approval'].includes(r.status),
    );
    if (!record) return;
    record.status = waiting ? 'awaiting-approval' : 'running';
    record.revision = (record.revision || 0) + 1;
    const detail = this.details.get(record.id);
    if (detail) detail.revision = record.revision;
    this.changed();
  }
  recent() {
    return this.records.map((r) => ({ ...r }));
  }
  detail(id: number) {
    const value = this.details.get(id);
    return value ? structuredClone(value) : undefined;
  }
  lastSeen(agentId: string) {
    return this.last.get(agentId) || 0;
  }
  forget(agentId: string) {
    this.last.delete(agentId);
  }
  clear() {
    this.clearedAt = this.sequence;
    this.records = [];
    this.details.clear();
    this.last.clear();
    this.changed();
  }
}
