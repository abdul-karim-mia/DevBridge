import type { Agent } from '../policy';
export function credentialText(
  endpoint: string,
  token: string,
  format: 'direct' | 'json' | 'bearer' | 'legacy',
) {
  if (format === 'direct') {
    const url = new URL(endpoint);
    url.searchParams.set('access_token', token);
    return url.href;
  }
  if (format === 'bearer') return token;
  const headers = { Authorization: 'Bearer ' + token };
  if (format === 'legacy')
    return JSON.stringify({ url: new URL('/sse', endpoint).href, headers }, null, 2);
  return JSON.stringify({ mcpServers: { devbridge: { url: endpoint, headers } } }, null, 2);
}
export function rotateDigest(agent: Agent, digest: string) {
  return { ...agent, digest, workspaces: structuredClone(agent.workspaces || {}) };
}
