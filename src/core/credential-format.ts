import type { Agent } from '../policy';
/** Serialize the issued secret for the selected client. Direct URLs contain credentials and must remain private. */
export function credentialText(
  endpoint: string,
  token: string,
  format: 'direct' | 'json' | 'bearer' | 'header' | 'legacy',
) {
  if (format === 'direct') {
    const url = new URL(endpoint);
    url.searchParams.set('access_token', token);
    return url.href;
  }
  if (format === 'bearer') return token;
  if (format === 'header') return 'Bearer ' + token;
  const headers = { Authorization: 'Bearer ' + token };
  if (format === 'legacy')
    return JSON.stringify({ url: new URL('/sse', endpoint).href, headers }, null, 2);
  return JSON.stringify(
    { mcpServers: { devbridge: { type: 'http', url: endpoint, headers } } },
    null,
    2,
  );
}
/** Preserve scope and expiry while replacing the digest and invalidating old grant references. */
export function rotateDigest(agent: Agent, digest: string) {
  return { ...agent, digest, workspaces: structuredClone(agent.workspaces || {}) };
}
