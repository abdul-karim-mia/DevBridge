import type { Agent } from '../policy';
export type CredentialFormat =
  | 'direct'
  | 'json'
  | 'bearer'
  | 'header'
  | 'legacy'
  | 'geminiCli'
  | 'vscode'
  | 'cursor'
  | 'claudeCode';
/** Serialize the issued secret for the selected client. Direct URLs contain credentials and must remain private. */
export function credentialText(endpoint: string, token: string, format: CredentialFormat) {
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
  if (format === 'geminiCli')
    return JSON.stringify({ mcpServers: { devbridge: { httpUrl: endpoint, headers } } }, null, 2);
  if (format === 'vscode')
    return JSON.stringify(
      { servers: { devbridge: { type: 'http', url: endpoint, headers } } },
      null,
      2,
    );
  if (format === 'cursor')
    return JSON.stringify({ mcpServers: { devbridge: { url: endpoint, headers } } }, null, 2);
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
