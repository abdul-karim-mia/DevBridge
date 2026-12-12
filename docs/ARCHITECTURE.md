# Architecture

DevBridge runs in the desktop editor extension host. The webview is a local Control Center, not a remote administrative API. Clients connect to an authenticated loopback MCP gateway, optionally exposed through an operator-configured tunnel. There is no centralized DevBridge backend.

## Components

| Area | Implementation |
| --- | --- |
| Controller and UI | src/extension.ts; src/ui/ — state, validated local messages, forms, keyed DOM reconciliation and presentation |
| Gateway and protocol | src/server.ts, src/router.ts, src/registry.ts — authentication, transport, grouped operation schemas and workspace routing |
| Access and filesystem | src/policy.ts, src/workspace.ts, src/core/access-model.ts, src/core/workspace-roots.ts — grants, effective rules, checked paths and versioned edits |
| Credentials | src/credentials.ts, src/core/oauth.ts, src/core/oauth-vault.ts — static credentials, OAuth authorization and persistence |
| Execution | src/jobs.ts, src/core/execution.ts, src/scheduler.ts, src/locks.ts — managed jobs, process termination, bounded scheduling and coordination |
| Connection | src/tunnel.ts, src/installer.ts, src/core/tunnel-ownership.ts, src/core/recovery.ts, src/core/native-ngrok.ts — provider installation, ownership, health and recovery |
| Collaboration | src/core/collaboration.ts, src/core/project-memory.ts, src/core/guidance.ts, src/ipc.ts — sessions, reservations, project context and joined-window RPC |
| Observability | src/core/activity.ts, src/core/retention.ts, src/core/saved-audit.ts, src/core/request-task.ts — bounded metadata, detail retention and audit |
| Device tools | src/core/automation/ — pinned Playwright MCP and native Cua integration, device grants, sessions and guard lifecycle |

## Request path and trust boundaries

1. The gateway authenticates the credential, selects the workspace and validates its live grant.
2. Discovery supplies permission-filtered operation schemas. Workspace calls require an active work session.
3. The host checks validated arguments, scope, effective operation policy and collaboration conflicts. Required reviews go through the local approval queue.
4. The operation runs within its applicable limits; results and activity are bounded. Managed commands run as the local OS user, not in an OS sandbox.

The nine core tool groups are context, discover, read, search, edit, run, process, inspect and action. Modern MCP may additionally expose browser and computer for separately authorized agents. Device sessions are not constrained to workspace folders. See [developer tools](DEVELOPER_TOOLS.md), [permissions](PERMISSIONS.md) and [automation internals](automation-integration.md).

## State and isolation

Reusable static credential digests and profile preferences use extension-wide state. Completed OAuth grants use extension-wide VS Code SecretStorage vaults keyed to the exact public MCP resource; legacy workspace vaults migrate without moving credentials into ordinary settings. Only the profile matching the connected endpoint is activated. Agent access grants remain explicitly scoped to their registered workspace roots, and resetting one workspace removes only its grants across all profiles. Replacing a folder keeps the gateway alive while a new root awaits consent; the removed root is revoked immediately, and the new root receives no agent access until explicitly granted. Joined editor windows rejoin the existing gateway after their root set changes, with owner approval required for each newly offered root. Pending approvals and work sessions are transient. Project memory is a serialized optimistic-revision store per root. Edit checkpoints and tool details are bounded session data; optional saved audit is metadata-only. Joined editor windows use authenticated local IPC and explicitly registered roots.

The sidebar and editor panel share the same host authorization authority. UI labels, animation and client-reported identities do not grant permission. Workspace policies are not an OS sandbox, filesystem rollback is best effort, and external providers may process transmitted data. See the [security model](../SECURITY.md).
