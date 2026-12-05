# Getting started

DevBridge is a local MCP gateway for desktop VS Code and compatible editors. It lets an authorized AI client work with selected project folders, Git, editor information and managed commands. Optional device tools have separate permissions. No DevBridge account or hosted backend is required.

## Install and connect

1. Install [DevBridge from Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=akmia51.devbridge), or install a compatible VSIX from [GitHub Releases](https://github.com/abdul-karim-mia/DevBridge/releases) using Extensions → Install from VSIX.
2. Open a trusted folder in a desktop editor supporting VS Code API 1.96 or later. Reload after installation if prompted. Web-only, virtual and untrusted workspaces are unsupported.
3. Open DevBridge in the Activity Bar. Use Settings → Connection setup to choose Localhost or a remote provider. Set the default permissions in Access → Defaults.
4. Connect the gateway from Home. Review the exact folders and remote exposure before confirming. See the [connection guide](CONNECTION_GUIDE.md).
5. Choose Connect agent, select the client and authentication method, grant only the necessary folders, and set the credential lifetime. Complete the generated client instructions.
6. Open Access → Agents and review the effective workspace permissions and shell policy. Start with a read-only request. See [permissions](PERMISSIONS.md).
7. If needed, enable [BrowserUse](BROWSER_USE.md) or [ComputerUse](COMPUTER_USE.md) in Settings → Device tools and authorize the individual agent locally. Availability depends on the host and build.
8. Monitor [Activity](ACTIVITY.md). Pause or revoke credentials when no longer needed.

## Control Center

| Page | Purpose |
| --- | --- |
| Home | Gateway state, connection controls, health and recent activity |
| Agents | Credentials, identity, expiration, pause, rotation and revocation |
| Access | Agent policies, workspace grants and defaults |
| Activity | Calls, request details and managed processes |
| Project | Shared tasks, memory, decisions and handoffs |
| Settings | Provider, device tools, performance, logs and diagnostic preferences |

The status bar and Quick Actions provide shortcuts. Settings can open the Control Center in an editor panel. Approved startup and automatic reconnect are opt-in; installing DevBridge does not itself authorize remote exposure.

## Runtime settings reference

The Control Center stores connection and device selections locally. In VS Code Settings, DevBridge organizes the following settings into Connection, Execution, Performance, Security & Privacy, and Notifications & Logging. All setting IDs retain the devbridge namespace; the manifest is the authoritative list of defaults and validation rules.

| Setting suffix | Default / meaning |
| --- | --- |
| cloudflaredPath / ngrokPath | cloudflared / ngrok; trusted local executables |
| ngrokSdkPath | Empty; optional experimental SDK package |
| shell | auto; PowerShell on Windows, sh elsewhere; explicit supported shells can be selected |
| executionEnvironment | inherited; alternatives minimal and project |
| executionEnvironmentVariables | Empty list; locally approved variable names for project environment |
| notifyJobs / logTaskLabels | true / false; job notifications and optional purpose logging |
| automaticAgentAvatars | true; public HTTPS avatar retrieval; disable for privacy |
| persistAudit | false; opt-in local metadata history |
| maxOutputChars | 12000; bounded command output |
| sessionHours | 8; default credential lifetime |
| localPort | 0; dynamically assigned port, or configure a fixed port |
| cloudflareProtocol | auto; http2 or quic alternatives |
| transport | Automatic; JSON or SSE alternatives where supported |
| performance | Balanced; Lightweight or Performance alternatives |
| legacySse | false; optional legacy transport for compatible clients |
| autoReconnect | false; bounded recovery for supported configurations |

Settings do not replace credential, workspace or device authorization. See the [developer reference](DEVELOPER_TOOLS.md) for command environments and local workflows.

## Troubleshooting

- Gateway offline: review provider settings, output and current endpoint.
- Tool absent: refresh client discovery; check the credential, workspace grant, transport and device availability.
- Operation denied: inspect the effective permission rather than assuming a preset grants everything.
- Job appears stalled: inspect Activity → Processes for its output and state.
- To remove saved workspace-specific DevBridge state, disconnect and use **DevBridge: Reset Workspace / Prepare for Uninstall** before uninstalling.

See the [README](../README.md), [security model](../SECURITY.md) and [support](../SUPPORT.md). Never send private MCP URLs or credentials in bug reports.
