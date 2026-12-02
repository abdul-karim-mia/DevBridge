# DevBridge

**Connect your AI assistant to your local VS Code workspace. Stay in control of what it can do.**

DevBridge is a free, open-source VS Code extension that lets compatible MCP clients work with your project files, editor diagnostics, Git and local tools. You choose the folders, permissions and credentials. No DevBridge account or hosted backend is required.

## What you can do

- Connect ChatGPT, Claude, Gemini or another compatible MCP client.
- Let your assistant read, search and edit selected projects, run tests and inspect Git.
- Choose Allow, Ask or Deny for each permission group.
- View tool requests, responses and running command logs in the Activity page.
- Pause, rotate or revoke an agent credential at any time.
- Share multiple authorized folders or VS Code windows through one gateway.

## Get started

### 1. Install DevBridge

Download the latest `.vsix` from [GitHub Releases](https://github.com/abdul-karim-mia/DevBridge/releases). In VS Code, open **Extensions**, select the **…** menu, then **Install from VSIX**. Reload VS Code if prompted.

Alternatively, run `code --install-extension path/to/devbridge.vsix`.

### Platform support

DevBridge uses one VSIX for Windows, macOS and Linux (desktop VS Code 1.96 or newer). Git and project-specific runtimes must be installed to use their respective operations.

| Platform | Managed cloudflared | Managed ngrok |
| --- | --- | --- |
| Windows x64 | Verified release | Microsoft Store via winget |
| Windows ARM64 | Native release if available, otherwise x64 on Windows 11 emulation | Microsoft Store via winget |
| macOS Intel / Apple Silicon | Verified release | Pinned, checksum-verified archive; signature checked |
| Linux x64 / ARM64 | Verified release | Pinned, checksum-verified archive |

Unix downloads require tar; other architectures can use manually installed provider binaries configured in VS Code Settings. The ngrok archive version is maintained in src/installer.ts and should be refreshed for security updates. Unix orphan recovery is restricted to the same OS user, verified process identity and exact matching metadata or explicitly confirmed loopback domain; POSIX PID signalling has a residual identity race, and ambiguous or uninspectable processes must be handled manually.

Use the machine-level DevBridge: Shell setting to select PowerShell, PowerShell 7, CMD, sh, Bash, Zsh or Fish. Auto uses PowerShell on Windows and /bin/sh elsewhere. The chosen shell must already be installed; script permissions still apply.

Remote SSH, WSL and Dev Containers run workspace operations in the extension host environment, not necessarily on the desktop. Web-only VS Code and untrusted or virtual workspaces are unsupported.

### 2. Choose a connection

Open a trusted local project and select DevBridge in the VS Code Activity Bar. Choose a provider in **Settings → Connection setup**.

| Provider | When to use it |
| --- | --- |
| Localhost | A client running on your own computer |
| ngrok | Remote access with a configured stable hostname |
| Cloudflare Quick Tunnel | Temporary remote testing without a fixed hostname |
| Cloudflare Named Tunnel | Remote access with your own configured tunnel |

Remote providers may have account requirements, usage limits or costs. DevBridge itself is free. Temporary endpoints may change after reconnecting.

### 3. Set permissions and connect

Go to **Access** and select a permission preset or customize the rules. Select **Connect gateway** on Home, review the folders and remote-access confirmation, then wait for the verified connection.

### 4. Connect your AI client

Select **Connect agent**, choose ChatGPT Web, Claude Web, Gemini Web or Other, select the authentication method, workspace grants and lifetime, then select **Connect & copy**.

| Web client | OAuth registration | Existing token options |
| --- | --- | --- |
| ChatGPT | Published identity (CIMD), automatic (DCR), own client | Private MCP URL; other formats if supported |
| Claude | Published identity (CIMD), automatic (DCR), own client | Private MCP URL, bearer JSON or header if supported |
| Gemini | Automatic (DCR), own client | Token formats remain available in DevBridge; use only if the web client supports them |
| Other | Automatic (DCR) or own client, exact HTTPS redirect required | Private URL, bearer JSON, token, optional legacy SSE |

**OAuth (recommended for compatible web clients):** a public HTTPS gateway is required. Copy the clean MCP URL and add it to the web client's MCP settings using the corresponding OAuth registration option. For manual registration, enter the exact redirect URI in DevBridge first, then copy the generated client ID and optional secret into the web client. Complete authorization within the 15-minute pairing window. Compare the code shown in your browser with the DevBridge authorization popup, confirm the matching code, review permissions and approve only if you initiated the connection. Registration itself does not grant access. Access tokens expire within an hour and can be refreshed until the approved grant expires or is revoked. Completed OAuth grants, associated client registrations and token validation state are saved in workspace-scoped VS Code SecretStorage. Reconnecting to the same verified HTTPS URL restores access until the original grant expires, is paused or is revoked. Use a stable ngrok or Cloudflare Named Tunnel URL for persistent connections. Changing the public HTTPS endpoint invalidates prior OAuth grants. Temporary Cloudflare Quick Tunnel URLs normally change after restart, so they require a new authorization. If pairing expires, start Connect agent again. CIMD fetches only the allowlisted published ChatGPT/Claude metadata documents. Public PKCE clients and client secrets are supported; private_key_jwt and OIDC login are not supported.

**Token mode (unchanged):** copy a private URL, JSON configuration, bearer token, or legacy SSE configuration as appropriate. For a private MCP URL, choose No authentication if available in the client (the URL itself contains a credential). Existing token credentials keep their previous persistence and revocation behavior. Never share a private URL, access token or client secret.

Client support depends on the application, plan and version. The OAuth protocol implementation is tested with synthetic clients; actual web-client interoperability must be verified separately. See [ChatGPT authentication](https://developers.openai.com/plugins/build/auth), [Claude custom connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), and [Gemini OAuth](https://developers.google.com/connected-apps/mcp/oauth).

## Your control center

| Page | What it does |
| --- | --- |
| Home | Connect, disconnect, restart and see gateway health |
| Agents | Create credentials, change expiration, pause, rotate static tokens or revoke; open Access for permissions |
| Access | Manage workspace authorization, default/all-agent/individual-agent security limits, tool groups and operation permissions |
| Activity | Expand requests/responses, inspect process logs and stop jobs |
| Settings | Configure providers, runtime limits and diagnostic capture |

## Permissions and privacy

Start with Observer for read-only access or Developer for scoped editing. All permission management is in **Access**.

1. Select **Default permissions** for new agents, **All agents** for bulk changes to existing grants, or one specific agent. For existing agents, select a workspace or all existing grants. Bulk changes never add workspace authorization.
2. Review the six security limits and choose a preset if desired. Selecting a preset resets the selected tool and operation overrides to Inherit.
3. Set Allow, Ask, Deny or Inherit on each expandable tool group. Expand a group to set individual operation rules, or search by operation name. Setting a whole tool resets its current operation overrides to Inherit. New operations inherit the saved tool rule. Mixed indicates differing effective decisions. Discovery and authorized workspace listing remain system functions.
4. Select one agent and one connected workspace to authorize or block it explicitly. To remove the last grant, revoke the credential under Agents.
5. Save permissions. Unsaved drafts are local; stale drafts must be reset. Existing requests and tracked jobs for changed grants are cancelled.

A denied security limit or tool group takes precedence over individual Allow. Mandatory approvals remain enforced. Shell execution is a separate workspace-wide rule under Default permissions: Allow permits unattended scripts unless a stricter rule applies; Ask requests review; Deny blocks scripts. Some sensitive operations always need approval.

**DevBridge is not an operating-system sandbox.** Commands can run with your OS privileges and access files outside the selected folders. Only connect trusted agents to trusted projects. Tunnel providers and AI clients can process the data they receive. Redaction is best effort.

Tool detail capture stays in bounded session memory and can be disabled. Saved static token credentials are represented by digests and survive gateway disconnect. OAuth credentials for completed authorizations also survive restart at the same verified HTTPS URL. Pending approvals and authorization codes are never persisted. Rotate or revoke a leaked credential immediately.

## Troubleshooting

- **Connection fails:** check provider configuration and local output in Settings. For a stale ngrok session, Connect can replace an identifiable recorded local tunnel; a matching untracked process may require confirmation. Remote conflicts may need the provider dashboard.
- **Client cannot connect:** verify the gateway is Online, the URL is current, the credential is not expired or paused, and the client supports the selected transport.
- **Operation denied:** check Access and the agent's workspace and operation rules.
- **No command output:** open Activity → Processes and expand the job.

Report reproducible problems in [Issues](https://github.com/abdul-karim-mia/DevBridge/issues). Do not include tokens, private URLs or confidential logs.

## Open source

DevBridge is licensed under the [MIT License](LICENSE). Contributions are welcome! See [Contributing](CONTRIBUTING.md), [architecture](docs/ARCHITECTURE.md), [security](SECURITY.md) and [changelog](CHANGELOG.md). Third-party icon attribution is in [Third-party notices](THIRD_PARTY_NOTICES.md).
