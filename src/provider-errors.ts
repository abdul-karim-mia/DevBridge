import type { Provider } from './tunnel';
export type FailureKind =
  | 'authentication'
  | 'rate-limit'
  | 'binary'
  | 'quota'
  | 'configuration'
  | 'network'
  | 'routing'
  | 'unknown';
export class ProviderFailure extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
    readonly code?: string,
    readonly conflictDomain?: string,
  ) {
    super(message);
    this.name = 'ProviderFailure';
  }
}
/** Classify provider diagnostics without returning arbitrary raw tunnel logs. */
export function providerFailure(
  provider: Provider,
  output: string,
  reason: 'exit' | 'timeout' | 'spawn' | 'routing' = 'exit',
) {
  const code = output.match(/ERR_NGROK_\d{1,6}\b/)?.[0];
  if (provider === 'ngrok') {
    if (
      code &&
      [
        'ERR_NGROK_4018',
        'ERR_NGROK_105',
        'ERR_NGROK_106',
        'ERR_NGROK_107',
        'ERR_NGROK_109',
      ].includes(code)
    )
      return new ProviderFailure(
        'authentication',
        'ngrok authentication failed (' +
          code +
          '). Open Connection, select ngrok, and save a valid Authtoken from your verified ngrok account.',
        code,
      );
    if (code && ['ERR_NGROK_108', 'ERR_NGROK_4026', 'ERR_NGROK_4027'].includes(code))
      return new ProviderFailure(
        'quota',
        'ngrok account limit reached (' +
          code +
          '). Check your dashboard, stop unused sessions, or choose another provider.',
        code,
      );
    if (code === 'ERR_NGROK_334') {
      const domain = output.match(
        /endpoint\s+['"`]?https:\/\/([a-z0-9.-]+)['"`]?\s+is already (?:online|in use)/i,
      )?.[1];
      return new ProviderFailure(
        'configuration',
        'ngrok domain is already in use (ERR_NGROK_334). DevBridge replaces recorded local tunnels, can confirm takeover of an exact local hostname match, and retries after release. If no matching local process remains, stop the remote session in the ngrok dashboard.',
        code,
        domain,
      );
    }
    if (code && ['ERR_NGROK_3004', 'ERR_NGROK_3200'].includes(code))
      return new ProviderFailure(
        'routing',
        'ngrok could not reach the local DevBridge gateway (' +
          code +
          '). Retry Connect or check local firewall settings.',
        code,
      );
  }
  if (provider === 'Cloudflare Quick Tunnel' && /\b429\b|Tunnelstore request failed/i.test(output))
    return new ProviderFailure(
      'rate-limit',
      'Cloudflare refused to provision a Quick Tunnel. This is a provider-side limit or outage, not an MCP request limit. Try later, or select ngrok, Named Tunnel or Localhost. No automatic retries.',
      /\b429\b/.test(output) ? 'HTTP 429' : undefined,
    );
  if (reason === 'spawn')
    return new ProviderFailure(
      'binary',
      provider +
        ' executable could not start. Check the trusted executable path or install the official agent.',
    );
  if (reason === 'routing')
    return new ProviderFailure(
      'routing',
      provider === 'Cloudflare Quick Tunnel'
        ? 'The new Quick Tunnel hostname did not become reachable. DNS propagation can take up to a minute; retry Connect. If it persists, check local DNS and Cloudflare status. No remote credentials were issued.'
        : 'The public endpoint did not reach this DevBridge gateway. Check the configured hostname, ingress and local port. No remote credentials were issued.',
    );
  if (
    /\b(?:config(?:uration)?|invalid argument|unknown flag|domain|hostname|ingress)\b/i.test(output)
  )
    return new ProviderFailure(
      'configuration',
      provider +
        ' configuration was rejected. Check the provider setup' +
        (code ? ' (' + code + ')' : '') +
        '.',
      code,
    );
  if (
    reason === 'timeout' ||
    /\b(?:dns|network|timeout|timed out|connection refused|tls|quic|unreachable)\b/i.test(output)
  )
    return new ProviderFailure(
      'network',
      provider +
        ' could not establish a connection. Check internet access and provider status; Cloudflare may work with HTTP/2 instead of QUIC.',
      code,
    );
  return new ProviderFailure(
    'unknown',
    provider +
      ' exited before connecting' +
      (code ? ' (' + code + ')' : '') +
      '. Check provider status and configuration.',
    code,
  );
}
