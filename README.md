# DevBridge

**Connect your AI assistant to your local VS Code workspace. Stay in control of what it can do.**

Website & docs: [devbridge-vscode.vercel.app](https://devbridge-vscode.vercel.app/)

DevBridge is a free, open-source local AI agent gateway and VS Code extension that lets compatible MCP clients work with your project files, editor diagnostics, Git and local tools across VS Code and VSIX-compatible editors (Cursor, Windsurf, VSCodium, Trae, Kiro, and Positron). You choose the folders, permissions and credentials. No DevBridge account or hosted backend is required.

## What you can do

- Connect ChatGPT, Claude, Gemini or another compatible MCP client.
- Let your assistant read, search and edit selected projects, run tests and inspect Git.
- Control workspace, browser and desktop operations with scoped permissions.
- View tool activity, filter calls and inspect permitted request/response details and running jobs.
- Pause, rotate or revoke an agent credential at any time.
- Share multiple authorized folders or VS Code windows through one gateway.
- Automatically coordinate agents working in the same workspace through mandatory work sessions, local messaging, task ownership and conflict-checked reservations. See [developer tools and collaboration](docs/DEVELOPER_TOOLS.md#automatic-multi-agent-work-sessions).

## Browser and computer automation

Optional BrowserUse (Playwright MCP) and ComputerUse (Cua Driver on supported native builds) extend the gateway beyond project files. Both are disabled by default. Enable each engine in Settings > Device tools, then explicitly authorize the agent in Access > Permissions. DevBridge detects compatible local installations or installs pinned dependencies automatically. BrowserUse requires local Node.js 20+ and npm; Cua uses a verified native binary. ComputerUse is unavailable on builds without a supported guard. Browser sessions are isolated per agent; desktop control is exclusive. Device access is not limited to workspace folders.

Read the [BrowserUse guide](docs/BROWSER_USE.md), [ComputerUse guide](docs/COMPUTER_USE.md) and [automation internals](docs/automation-integration.md).

## Get started

### 1. Install DevBridge

Install directly from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=akmia51.devbridge). Alternatively, download the latest `.vsix` from [GitHub Releases](https://github.com/abdul-karim-mia/DevBridge/releases). In VS Code—or any compatible editor such as **Cursor**, **Windsurf**, **VSCodium**, **Trae**, **Kiro**, or **Positron**—open **Extensions**, select the **…** menu, then **Install from VSIX**. Reload the editor if prompted.

Alternatively, run `code --install-extension path/to/devbridge.vsix` (or substitute your editor CLI such as `cursor`, `windsurf`, `codium`, `trae`, `kiro`, or `positron`).

### Platform & editor support

DevBridge uses one VSIX for Windows, macOS and Linux (desktop VS Code 1.96+ and compatible Code OSS-based editors supporting the VS Code extension API `^1.96.0`, including Cursor, Windsurf, VSCodium, Trae, Kiro, and Positron). Git and project-specific runtimes must be installed to use their respective operations.

| Platform                    | Managed cloudflared                                                | Managed ngrok                                        |
| --------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------- |
| Windows x64                 | Verified release                                                   | Microsoft Store via winget                           |
| Windows ARM64               | Native release if available, otherwise x64 on Windows 11 emulation | Microsoft Store via winget                           |
| macOS Intel / Apple Silicon | Verified release                                                   | Pinned, checksum-verified archive; signature checked |
| Linux x64 / ARM64           | Verified release                                                   | Pinned, checksum-verified archive                    |

Unix downloads require tar; other architectures can use manually installed provider binaries configured in VS Code Settings. The ngrok archive version is maintained in src/installer.ts and should be refreshed for security updates. Unix orphan recovery is restricted to the same OS user, verified process identity and exact matching metadata or explicitly confirmed loopback domain; POSIX PID signalling has a residual identity race, and ambiguous or uninspectable processes must be handled manually.

Use the machine-level DevBridge: Shell setting to select PowerShell, PowerShell 7, CMD, sh, Bash, Zsh or Fish. Auto uses PowerShell on Windows and /bin/sh elsewhere. The chosen shell must already be installed; script permissions still apply.

Remote SSH, WSL and Dev Containers run workspace operations in the extension host environment, not necessarily on the desktop. Web-only VS Code and untrusted or virtual workspaces are unsupported.

### 2. Choose a connection

Open a trusted local project and select DevBridge in the VS Code Activity Bar. Choose a provider in **Settings → Connection setup**.

| Provider                | When to use it                                    |
| ----------------------- | ------------------------------------------------- |
| Localhost               | A client running on your own computer             |
| ngrok                   | Remote access with a configured stable hostname   |
| Cloudflare Quick Tunnel | Temporary remote testing without a fixed hostname |
| Cloudflare Named Tunnel | Remote access with your own configured tunnel     |

Get an ngrok [Authtoken](https://dashboard.ngrok.com/get-started/your-authtoken) (not an API key) and find your [HTTPS domain](https://dashboard.ngrok.com/domains) in the dashboard. For a named Cloudflare tunnel, follow the [locally managed tunnel guide](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/create-local-tunnel/) to authenticate cloudflared, create the tunnel and route a public hostname. Enter its name/ID and HTTPS origin in DevBridge; do not append /mcp. These links are available inside Connection setup. Remote providers may have account requirements, usage limits or costs. DevBridge itself is free. Temporary endpoints may change after reconnecting.

### 3. Set permissions and connect

Go to **Access → Defaults** and select a permission profile or customize the rules. Select **Connect gateway** on Home, review the folders and remote-access confirmation, then wait for the verified connection.

### 4. Connect your AI client

Select **Connect agent**, choose ChatGPT Web, Claude Web, Gemini Web or Other, select the authentication method, workspace grants and lifetime, then select **Connect & copy**.

| Web client  | OAuth registration                                           | Existing token options                                                           |
| ----------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| ChatGPT Web | Published identity (CIMD), automatic (DCR), own client       | Private MCP URL with No authentication                                           |
| Claude Web  | Published identity (CIMD), automatic (DCR), own client       | Authorization request header, private MCP URL where accepted                     |
| Gemini Web  | Automatic (DCR) where supported, own client ID and secret    | No static-token option advertised for Gemini Web                                 |
| Other       | Automatic (DCR) or own client, exact HTTPS redirect required | Private URL, full Authorization value, HTTP JSON, raw token, optional legacy SSE |

**OAuth (recommended for compatible web clients):** a public HTTPS gateway is required. Copy the clean MCP URL and add it to the web client's MCP settings using the corresponding OAuth registration option. For manual registration, enter the exact redirect URI in DevBridge first, then copy the generated client ID and optional secret into the web client. Complete authorization within the 15-minute pairing window. Compare the code shown in your browser with the DevBridge authorization popup, confirm the matching code, review permissions and approve only if you initiated the connection. Registration itself does not grant access. Access tokens expire within an hour and can be refreshed until the approved grant expires or is revoked. Completed OAuth grants, associated client registrations and token validation state are saved in workspace-scoped VS Code SecretStorage. Reconnecting to the same verified HTTPS URL restores access until the original grant expires, is paused or is revoked. Use a stable ngrok or Cloudflare Named Tunnel URL for persistent connections. Changing the public HTTPS endpoint invalidates prior OAuth grants. Temporary Cloudflare Quick Tunnel URLs normally change after restart, so they require a new authorization. If pairing expires, start Connect agent again. CIMD fetches only the allowlisted published ChatGPT/Claude metadata documents. Public PKCE clients and client secrets are supported; private_key_jwt and OIDC login are not supported.

**ChatGPT Web:** open [Plugins](https://chatgpt.com/plugins), choose + → Add custom MCP server, enter DevBridge and the clean HTTPS MCP URL, select OAuth, and choose the matching registration mode when offered. For private URL mode, paste the entire private URL and select No authentication. Confirm the risk notice, create and install the personal plugin, then select DevBridge in chat. Do not publish a private URL. Mixed authentication and custom request headers are not supported by this integration.

**Claude Web:** open Customize → Connectors → Add custom connector. Enter DevBridge and the clean MCP URL. Under OAuth client, choose published identity, automatic registration or own client as selected in DevBridge. For a static token, select Token · Authorization header in DevBridge. Copy MCP URL and Authorization value separately; in Claude's Request headers select authorization, paste the entire value including the Bearer prefix and mark Required. Leave OAuth credentials empty. Do not paste JSON into the web connector.

**Gemini Web:** open Settings → Connected Apps → add a custom app / connect to an MCP server. For own-client registration, copy the redirect URI in Additional settings into DevBridge before generating credentials. Copy the clean URL, client ID and optional secret into Gemini. Automatic registration works only if the client supports DCR. Match the browser verification code and authorize locally. Gemini Web does not advertise a fixed bearer header field in the connection dialog.

**Other clients:** choose a supported OAuth option or static token format. Header mode copies the complete Authorization value; raw bearer mode copies only the token; JSON is for clients accepting HTTP MCP configuration; private URL includes a secret query parameter; legacy SSE uses the /sse endpoint and header for both stream and message requests. Localhost only works with clients on the same host. All static credentials retain their previous expiration and revocation behavior. Never share a credential or commit it to Git.

Client support depends on the application, plan and version. The OAuth protocol implementation is tested with synthetic clients; actual web-client interoperability must be verified separately. See [ChatGPT authentication](https://developers.openai.com/plugins/build/auth), [Claude custom connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), and [Gemini Connected Apps](https://support.google.com/gemini/answer/17209137).

## Your control center

| Page     | What it does                                                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------------------- |
| Home     | Connect, disconnect, restart and see gateway health                                                                       |
| Agents   | Create credentials, change expiration, pause, rotate static tokens or revoke; open Access for permissions                 |
| Access   | Manage workspace authorization, default/all-agent/individual-agent security limits, tool groups and operation permissions |
| Activity | Filter calls, inspect permitted details, pause the view and manage jobs                                                             |
| Project  | Shared project memory, tasks, decisions and handoffs                                                                      |
| Settings | Configure providers, device tools, runtime limits and diagnostic capture                                                                |

**Remote connection approval:** Remote providers ask for consent the first time and whenever the configured exposure or resolved workspace roots change. Keep “Remember this connection configuration” checked for one-click reconnects after editor restart. Uncheck it to approve only the current connection. Use Settings → Forget remembered remote-access approval to ask again; agent credentials and workspace grants are unaffected.

## Permissions and privacy

**Agent identity:** Custom labels are independent of the selected OAuth profile or authenticated MCP client information. Known clients use bundled logos; other clients can supply a public HTTPS icon or website, with a bounded local raster cache and initials fallback. In Agents, open More actions → Edit identity to rename, override the visual brand, choose initials or an icon, or import a small local PNG. Brand and client-reported metadata are not proof of identity or permission. Set the machine-level `devbridge.automaticAgentAvatars` setting to `false` to disable automatic remote image retrieval and display.

Open **Access → Agents** to manage an agent's Permission preset (Safe, Auto, Developer, or Turbo), per-workspace profiles, and agent-wide permissions. Each workspace can also use its own Safe, Auto, Developer, or Custom profile. **Workspaces** shows grants grouped by folder, and **Defaults** configures future grants.

| Preset | Behavior |
| --- | --- |
| Safe | Read-only workspace access; changes and command execution are blocked. |
| Auto | Read normally; ask before eligible mutations, execution and external actions. |
| Developer | Normal editing, trusted project build/test/lint/typecheck and Git commits are allowed; destructive actions, arbitrary commands and Git push require review. |
| Turbo | All current and future operations in already-authorized workspaces are allowed, subject to hard security boundaries. |

Selecting a workspace profile replaces that grant's tool/operation overrides and remembered calls; it does not change other workspaces or agent-wide device permissions. Turbo is a locally confirmed overlay; it includes shell execution automatically unless explicitly denied. Global shell Deny and native path protections still apply. Editor and standalone workspaces use the same permission rules. The agent shell settings can impose stricter rules after enabling Turbo. Only enable it for trusted agents.

1. Select an agent (or **All agents (Bulk edit)**) under **Access → Agents**, or open **Workspaces** to manage grants grouped by folder. Use **Defaults** for future grants.
2. Open a workspace's **Details → Advanced permissions** to review security limits and use **All workspace tools** to set Allow, Ask or Deny across the selected scope. Presets reset individual overrides and apply their own operation defaults.
3. Set Allow, Ask, Deny or Inherit on each expandable tool group. Expand a group to set individual operation rules, or search by operation name. Setting a whole tool resets its current operation overrides to Inherit. New operations inherit the saved tool rule. Mixed indicates differing effective decisions. Discovery and authorized workspace listing remain system functions.
4. Select a profile to authorize a connected workspace, or **No access** to revoke its grant. To remove the last grant, revoke the credential under Agents.
5. Save permissions. Broad unattended Allow changes require an additional local confirmation. Unsaved drafts are local; stale drafts must be reset. Existing requests and tracked jobs for changed grants are cancelled; checkpoints remain while the grant is retained.

A denied security limit or tool group takes precedence over individual Allow. Commands, Git mutations, HTTP requests and checkpoint restores ask by default, but an explicit new Allow choice at the operation, tool or all-tools level opts known eligible operations into unattended execution. Existing grants retain their former review defaults until edited. Eligible reviews offer **Allow Always**. After a successful call, DevBridge remembers the operation and a fingerprint of its exact validated arguments for that agent and workspace, not permission for every call to that operation. Changed parameters require a new review. Open the workspace's Details in Access, expand Remembered approvals, revoke the entry and save. Changing the corresponding permission or applying a preset clears the relevant remembered calls. Explicit operation-wide Allow rules remain a separate feature; existing broad permissions from older versions are preserved until edited. Shell execution has a workspace-wide default under Access → Defaults. Global Deny blocks every agent. Under Access → Agents, select an individual agent and use the Shell execution dropdown. Choose Inherit, Allow, Ask, or Deny. Selecting Turbo includes shell by default unless explicitly denied. To restrict shell while Turbo is on, configure the agent shell policy explicitly. With Inherit selected, Include shell execution in Turbo Mode allows unattended shell scripts even when the global default is Ask. Global Deny always applies. Existing agents retain their saved policy until changed. Other agents remain unchanged. Discovery and workspace listing remain protected system functions. Compound operations honor the strictest effective rule of their dependencies (shown in Access). Common shell interpreters must use command.shell; arbitrary executables and project scripts are not an OS sandbox. Client-side confirmation is independent.

**DevBridge is not an operating-system sandbox.** Commands can run with your OS privileges and access files outside the selected folders. Only connect trusted agents to trusted projects. Tunnel providers and AI clients can process the data they receive. Redaction is best effort.

Tool detail capture is off by default for new workspaces; opt in to bounded session-only capture. Existing explicit capture preferences are preserved. Saved static token credentials are represented by digests and survive gateway disconnect. OAuth credentials for completed authorizations also survive restart at the same verified HTTPS URL. Pending approvals and authorization codes are never persisted. Rotate or revoke a leaked credential immediately.

## Developer intelligence and project collaboration

The nine core MCP tools remain unchanged; authorized agents may additionally discover `browser` and `computer` on the modern transport. New operations are discovered through `discover` and controlled through Access. See [Developer tools and project memory](docs/DEVELOPER_TOOLS.md) for operation examples, platform limits, safety and workflow guidance.

- **Project:** view and edit revisioned shared memory, tasks, decisions, archives and agent handoffs, including while a trusted workspace is offline. Legacy notes remain available.
- **Developer commands:** detect runtimes and project scripts; run supported test, build, lint, type-check and dev commands with explicit approval.
- **Local servers:** list candidates from managed jobs, verify the listener, and make locally approved HTTP requests or stop the job.
- **Editing:** inspect eligible changes in the VS Code diff editor; use strict versioned unified hunks and conflict-safe, session-local checkpoints for existing text files.
- **Settings:** choose a managed-command environment, opt into persistent metadata-only audit history, open the control center in a wider editor panel or reset the current workspace's DevBridge data. The right-hand status bar starts or stops the gateway with one click, cancels startup or recovery, retries a failed connection, and opens recovery controls when degraded. Hover for gateway status, provider, enabled credentials, Turbo-enabled credentials and active requests. Startup displays the control without automatically connecting. Required workspace and remote-access confirmations still apply.

## Troubleshooting

- **Connection fails:** check provider configuration and local output in Settings. For a stale ngrok session, Connect can replace an identifiable recorded local tunnel; a matching untracked process may require confirmation. Remote conflicts may need the provider dashboard.
- **Client cannot connect:** verify the gateway is Online, the URL is current, the credential is not expired or paused, and the client supports the selected transport.
- **Operation denied:** check Access and the agent's workspace and operation rules.
- **No command output:** open Activity → Processes and expand the job.

Report reproducible problems in [Issues](https://github.com/abdul-karim-mia/DevBridge/issues). Do not include tokens, private URLs or confidential logs.

## Open source

DevBridge is licensed under the [MIT License](LICENSE). Contributions are welcome! See the [website](https://devbridge-vscode.vercel.app/), [Contributing](CONTRIBUTING.md), [architecture](docs/ARCHITECTURE.md), [security](SECURITY.md) and [changelog](CHANGELOG.md). Third-party dependency and icon attribution is in [Third-party notices](THIRD_PARTY_NOTICES.md).

## Advanced local workflow

The right-hand status bar starts/stops DevBridge, and its adjacent Quick Actions menu provides direct access to agent setup, permissions, settings, activity and existing local service authorization. Optional approved startup is disabled by default and only reuses a previously successful, unchanged selection and stable exposure. Client-specific token configuration exporters support Gemini CLI, VS Code, Cursor and Claude Code. Keep exported credentials private.

Discover `file.changeSet`, `directory.planDelete`, `directory.delete`, `checkpoint.restoreChanges`, `server.authorizedList` and `http.authorizedRequest` for the new bounded workflows. Local HTTPS uses normal certificate verification. Existing service access requires a separate local grant per agent/workspace. See [developer tools](docs/DEVELOPER_TOOLS.md) and [experimental native ngrok SDK](docs/NGROK_SDK.md). The CLI stays the default. Before uninstalling, disconnect and run **DevBridge: Reset Workspace / Prepare for Uninstall** in each workspace whose saved state you want to clear.

## Human-readable agent activity

Agents can now include a short top-level label (up to 80 characters) in any of the nine tool calls, e.g. "Inspect gateway startup logic" or "Verify regression tests". Activity, Home, agent cards, approvals, jobs and the status-bar tooltip display the task purpose beside the actual operation. Labels are untrusted session metadata, not authorization. Legacy clients work without them and receive generated fallback labels. Optional output-log label recording is disabled by default. The latest operation options are documented in [Developer tools](docs/DEVELOPER_TOOLS.md).

## Documentation

- [Getting started](docs/GETTING_STARTED.md) and [connection guide](docs/CONNECTION_GUIDE.md)
- [Permissions](docs/PERMISSIONS.md) and [Activity](docs/ACTIVITY.md)
- [Architecture](docs/ARCHITECTURE.md) and [developer tools](docs/DEVELOPER_TOOLS.md)
- [Security](SECURITY.md), [support](SUPPORT.md) and [release process](docs/RELEASING.md)




[![M8ven Score](https://m8ven.ai/badge/mcp/abdul-karim-mia-devbridge-cpg3ft?v=8580230c1c40670c3707a7e02ec316e4)](https://m8ven.ai/mcp/abdul-karim-mia-devbridge-cpg3ft?s=readme)

[![M8ven Score](https://m8ven.ai/badge/mcp/abdul-karim-mia/devbridge)](https://m8ven.ai/mcp/abdul-karim-mia/devbridge?s=readme)