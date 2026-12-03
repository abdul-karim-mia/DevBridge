export const connectionSteps = [
  'Validate configuration',
  'Start local gateway',
  'Prepare provider',
  'Establish tunnel',
  'Verify endpoint',
  'Verify MCP protocol',
] as const;
export type ConnectionPhase =
  'offline' | 'connecting' | 'online' | 'degraded' | 'failed' | 'joined';
/** Presentation state for startup and health checks; actual access is enforced by the gateway. */
export class ConnectionState {
  phase: ConnectionPhase = 'offline';
  step = -1;
  detail = '';
  checkedAt = 0;
  latency = 0;
  begin() {
    this.phase = 'connecting';
    this.step = 0;
    this.detail = '';
    this.checkedAt = 0;
  }
  advance(step: number, detail = '') {
    this.phase = 'connecting';
    this.step = step;
    this.detail = detail;
  }
  online() {
    this.phase = 'online';
    this.step = connectionSteps.length;
    this.detail = 'Endpoint and MCP verified';
    this.checkedAt = Date.now();
  }
  health(ok: boolean, detail: string, latency: number) {
    this.phase = ok ? 'online' : 'degraded';
    this.detail = detail;
    this.checkedAt = Date.now();
    this.latency = latency;
  }
  stop() {
    this.phase = 'offline';
    this.step = -1;
    this.detail = '';
    this.checkedAt = 0;
    this.latency = 0;
  }
  fail(detail: string) {
    this.phase = 'failed';
    this.detail = detail;
  }
  snapshot() {
    return {
      phase: this.phase,
      step: this.step,
      detail: this.detail,
      checkedAt: this.checkedAt,
      latency: this.latency,
      steps: [...connectionSteps],
    };
  }
}

export interface GatewayStatusInput {
  phase: ConnectionPhase;
  stopping: boolean;
  busy: boolean;
  recovering: boolean;
  joined: boolean;
  connected: boolean;
}
export type GatewayStatusAction = 'connect' | 'disconnect' | 'controls' | 'none';
/** The label, icon, and click behavior derive from the same lifecycle snapshot. */
export function gatewayStatus(input: GatewayStatusInput): {
  label: string;
  icon: string;
  action: GatewayStatusAction;
  hint: string;
  warning?: boolean;
} {
  if (input.stopping)
    return { label: 'Stopping', icon: 'sync~spin', action: 'none', hint: 'Stopping gateway…' };
  if (input.recovering)
    return {
      label: 'Recovering',
      icon: 'sync~spin',
      action: 'disconnect',
      hint: 'Click to cancel recovery',
    };
  if (input.busy)
    return {
      label: 'Connecting',
      icon: 'sync~spin',
      action: 'disconnect',
      hint: 'Click to cancel connection',
    };
  if (input.joined)
    return {
      label: 'Joined',
      icon: 'plug',
      action: 'disconnect',
      hint: 'Click to leave shared gateway',
    };
  if (input.connected)
    return input.phase === 'degraded'
      ? {
          label: 'Degraded',
          icon: 'warning',
          action: 'controls',
          hint: 'Click to open recovery controls',
          warning: true,
        }
      : {
          label: 'Online',
          icon: 'pass',
          action: 'disconnect',
          hint: 'Click to disconnect gateway',
        };
  if (input.phase === 'failed')
    return {
      label: 'Failed',
      icon: 'error',
      action: 'connect',
      hint: 'Click to retry connection',
      warning: true,
    };
  return { label: 'Start', icon: 'play-circle', action: 'connect', hint: 'Click to start gateway' };
}
