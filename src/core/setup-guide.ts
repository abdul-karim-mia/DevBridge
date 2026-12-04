/** Official, allowlisted destinations and client-specific setup instructions. */
export const setupLinks = {
  ngrokDashboard: { label: 'Open ngrok dashboard', url: 'https://dashboard.ngrok.com/' },
  ngrokToken: {
    label: 'Get Authtoken',
    url: 'https://dashboard.ngrok.com/get-started/your-authtoken',
  },
  ngrokDomains: { label: 'Get HTTPS domain', url: 'https://dashboard.ngrok.com/domains' },
  ngrokDownload: { label: 'Install ngrok', url: 'https://ngrok.com/download' },
  cloudflareDownload: {
    label: 'Install cloudflared',
    url: 'https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/',
  },
  cloudflareSetup: {
    label: 'Set up named tunnel',
    url: 'https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/create-local-tunnel/',
  },
  cloudflareDashboard: { label: 'Cloudflare dashboard', url: 'https://dash.cloudflare.com/' },
  chatgptSetup: {
    label: 'ChatGPT MCP guide',
    url: 'https://developers.openai.com/api/docs/guides/custom-mcp-server',
  },
  claudeSetup: {
    label: 'Claude connector guide',
    url: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
  },
  geminiSetup: {
    label: 'Gemini connected apps guide',
    url: 'https://support.google.com/gemini/answer/17209137',
  },
  projectRepository: {
    label: 'GitHub repository',
    url: 'https://github.com/abdul-karim-mia/DevBridge',
  },
  projectGuide: {
    label: 'DevBridge setup guide',
    url: 'https://devbridge-vscode.vercel.app/guide',
  },
} as const;
export const setupLinkKeys = [
  'ngrokDashboard',
  'ngrokToken',
  'ngrokDomains',
  'ngrokDownload',
  'cloudflareDownload',
  'cloudflareSetup',
  'cloudflareDashboard',
  'chatgptSetup',
  'claudeSetup',
  'geminiSetup',
  'projectGuide',
  'projectRepository',
] as const;
export type SetupLink = (typeof setupLinkKeys)[number];
export type Client = 'chatgpt' | 'claude' | 'gemini' | 'token';
export type Method = 'cimd' | 'dcr' | 'manual' | import('./credential-format').CredentialFormat;
export function clientLink(profile: Client): SetupLink {
  return profile === 'token'
    ? 'projectGuide'
    : profile === 'chatgpt'
      ? 'chatgptSetup'
      : profile === 'claude'
        ? 'claudeSetup'
        : 'geminiSetup';
}
export function connectionMethods(profile: Client, oauth: boolean, legacy: boolean) {
  const modes: Method[] = [];
  if (oauth)
    modes.push(
      ...(profile === 'chatgpt' || profile === 'claude'
        ? (['cimd', 'dcr', 'manual'] as const)
        : (['dcr', 'manual'] as const)),
    );
  if (profile === 'chatgpt') modes.push('direct');
  else if (profile === 'claude') modes.push('header', 'direct');
  else if (profile === 'token') {
    modes.push('direct', 'header', 'json', 'bearer', 'geminiCli', 'vscode', 'cursor', 'claudeCode');
    if (legacy) modes.push('legacy');
  }
  return modes;
}
export const methodLabels: Record<Method, string> = {
  cimd: 'OAuth · Published identity',
  dcr: 'OAuth · Automatic registration',
  manual: 'OAuth · Own client ID',
  direct: 'Token · Private MCP URL',
  header: 'Token · Authorization header',
  json: 'Token · JSON configuration',
  bearer: 'Token · Raw bearer token',
  legacy: 'Token · Legacy SSE',
  geminiCli: 'Token · Gemini CLI JSON',
  vscode: 'Token · VS Code MCP JSON',
  cursor: 'Token · Cursor MCP JSON',
  claudeCode: 'Token · Claude Code JSON',
};
export function methodGuide(profile: Client, method: Method): string {
  const start =
    profile === 'chatgpt'
      ? 'In ChatGPT Plugins, choose + → Add custom MCP server. Name it DevBridge and use Server URL.'
      : profile === 'claude'
        ? 'In Claude, open Customize → Connectors → Add custom connector. Name it DevBridge.'
        : profile === 'gemini'
          ? 'In Gemini web, open Settings → Connected Apps → add a custom app / connect to an MCP server.'
          : 'Open your remote MCP client configuration.';
  if (method === 'cimd' || method === 'dcr' || method === 'manual') {
    const how =
      profile === 'claude'
        ? method === 'cimd'
          ? 'Choose Use Claude’s published identity.'
          : method === 'dcr'
            ? 'Choose Register automatically.'
            : 'Choose Use your own OAuth client.'
        : profile === 'chatgpt'
          ? method === 'cimd'
            ? 'Select OAuth and its published identity (CIMD) option.'
            : method === 'dcr'
              ? 'Select OAuth and automatic client registration (DCR) if offered.'
              : 'Select OAuth and enter the generated client ID and optional secret.'
          : profile === 'gemini'
            ? method === 'manual'
              ? 'Open Additional settings, copy its redirect URI into DevBridge before generating credentials, then paste the generated client ID and secret.'
              : 'Leave client ID and secret empty if Gemini supports automatic registration.'
            : method === 'manual'
              ? 'Enter the exact registered redirect URI and generated credentials.'
              : 'Use automatic OAuth client registration.';
    return (
      start +
      ' Paste the clean MCP URL. ' +
      how +
      ' ' +
      (method === 'manual'
        ? 'Use the exact callback URI shown by the client; never invent one. '
        : '') +
      'Complete the client connection, compare the browser code with the local DevBridge popup and authorize. Use a stable HTTPS URL for persistence. Client options depend on account and version.'
    );
  }
  if (method === 'header')
    return (
      start +
      ' Paste the clean MCP URL. ' +
      (profile === 'claude'
        ? 'Under Request headers, select authorization, paste the complete Bearer value, and mark Required. Do not paste JSON or configure OAuth credentials. '
        : 'Set the Authorization request header to the complete Bearer value. ') +
      'Keep the value private.'
    );
  if (method === 'direct')
    return (
      start +
      ' Paste the private MCP URL (including its credential). Choose No authentication if offered; the URL itself authenticates the request. Do not paste it into a public chat.'
    );
  const target = {
    geminiCli: '~/.gemini/settings.json',
    vscode: 'user MCP configuration (MCP: Open User Configuration)',
    cursor: '~/.cursor/mcp.json',
    claudeCode: 'a private Claude Code MCP configuration (.mcp.json or user config)',
  } as const;
  if (method in target)
    return (
      'Merge the copied server entry into ' +
      target[method as keyof typeof target] +
      '. Keep bearer credentials private; never commit them to Git.'
    );
  if (method === 'json')
    return (
      start +
      ' Import the copied HTTP MCP JSON only if the client supports that configuration format. Do not commit the secret to Git.'
    );
  if (method === 'legacy')
    return (
      start +
      ' Use the copied /sse URL and Authorization header in a client that supports legacy SSE. Both stream and message requests require the header.'
    );
  return (
    start +
    ' Paste the clean MCP URL and enter the raw token in a dedicated bearer-token field. If it expects a full header value, prepend Bearer and a space.'
  );
}
