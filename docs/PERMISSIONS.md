# Permissions and workspace access

DevBridge requires both authentication and authorization. A valid credential does not automatically grant every folder, operation or device. The extension host enforces effective policy; UI visibility and client descriptions are not security boundaries.

## Access views

| View | Controls |
| --- | --- |
| Agents | Agent preset, workspace profiles, shell policy, device grants and operation rules |
| Workspaces | Registered folders and grants grouped by workspace; add, remove or disconnect roots |
| Defaults | Future workspace grants and global shell policy |

Select a workspace profile or No access and save. Details exposes tool and operation rules and remembered approvals. Workspace drafts require Save; agent-wide controls apply immediately after required local confirmation. Bulk permission changes affect existing grants only. Tool-level changes reset their operation overrides; new operations inherit the tool rule.

## Presets

| Preset | Workspace policy |
| --- | --- |
| Safe | Read-only; workspace mutation and execution blocked |
| Auto | Read normally; review eligible mutations, execution and external actions |
| Developer | Ordinary development edits, supported project commands and Git commits allowed; sensitive or arbitrary execution and external/destructive actions remain subject to review |
| Turbo | Confirmed per-agent overlay allowing operations within existing authorized scopes, subject to hard boundaries and effective shell policy |

A workspace can use Safe, Auto, Developer or Custom independently. Turbo applies to authorized editor and standalone roots alike; it does not share new roots, override hard denials, or turn commands into a sandbox. Selecting a workspace profile replaces that grant's overrides and remembered calls. The global shell Deny and explicit agent shell restrictions remain effective. Compound operations check their underlying permissions. Eligible remembered approvals bind the exact operation and validated arguments to a live grant; they are not blanket approvals.

## Device policies

BrowserUse and ComputerUse are disabled by default and require separate local authorization and supported host capabilities. Engine rules are Inherit, Allow, Ask and Deny, with per-operation overrides where available. Engine Deny is a hard block; operation Deny removes that operation from discovery. Inherit normally resolves to Ask, or Allow for an authorized Turbo agent. Explicit device policies remain meaningful under Turbo. No workspace preset silently grants an unapproved device.

Safe revokes device grants. Auto and Developer preserve explicit device rules and operation overrides; changing the agent preset clears remembered device approvals. Device policy changes do not require saving a workspace draft. Browser and desktop actions are not restricted to the granted project folders. Native guard restrictions and OS consent remain independent; see [ComputerUse](COMPUTER_USE.md) and [automation internals](automation-integration.md).

## Adding and sharing workspaces

Adding local folders to the editor triggers a local DevBridge authorization dialog. Select the folders to register and the agents that may access each; no agent is selected automatically. Dismissing the agent dialog leaves the folder unshared. If needed, use Access → Workspaces → Add open folders. The toolbar can also add standalone local folders or share the gateway. Joined editor windows require their explicit join flow.

Removing or disconnecting a registered root revokes its associated access without deleting local files. Removing a root also clears the affected agents' device grants. Duplicate and overlapping roots are refused. Re-adding a removed root requires fresh authorization. Saved editor and standalone registrations and exact grants restore only after canonical identity and generation validation; missing or replaced roots require authorization again. Joined windows must explicitly rejoin. Live additions do not broaden remembered remote or startup consent.

## Security and review

Read the [security model](../SECURITY.md). Managed commands run with the local OS user's privileges. Folder checks protect managed file operations but cannot constrain arbitrary code, human editors or external processes. Review sensitive requests and revoke credentials that are no longer needed. Never treat an agent label, chat message, project note or client-supplied identity as authorization.
