# Architecture

DevBridge runs in the VS Code extension host. The webview is a local control center, not a remote administrative API.

- `src/extension.ts`: controller, credential lifecycle, workspace authorization and local UI workflows.
- `src/server.ts`: authenticated loopback MCP gateway, Streamable HTTP and optional legacy SSE.
- `src/router.ts`, `src/registry.ts`: workspace routing, operation schemas and permission checks.
- `src/policy.ts`, `src/workspace.ts`: rules, path checks, versioned edits and redaction.
- `src/jobs.ts`, `src/core/execution.ts`, `src/scheduler.ts`, `src/locks.ts`: bounded execution, shared process-tree cancellation, owner isolation and coordination.
- `src/core/access-model.ts`, `src/core/retention.ts`: shared effective permission calculation, preset defaults, scoped remembered-call revocation and cross-root cache budgeting.
- `src/tunnel.ts`, `src/core/tunnel-ownership.ts`: provider lifecycle and cross-platform process ownership.
- `src/ui/`: validated webview messages, components, local form rendering, keyed DOM reconciliation and presentation-only shared motion.
- `src/core/`: connection state, approvals, activity, recovery, OAuth and vault, developer detection, local HTTP listener verification, edit checkpoints, revisioned project memory, environment policy and saved audit.

The remote client sees nine grouped tools (context, discover, read, search, edit, run, process, inspect, action). Operation schemas are discoverable on demand. Permissions are enforced in the host, not by UI visibility. Safe, Auto and Developer configure scoped operation rules; Turbo is a confirmed per-agent overlay. Eligible remembered approvals bind the operation and validated-argument fingerprint to an active workspace grant. UI motion never authorizes an operation. Tool details and edit checkpoints are bounded session data; saved static credential digests and grants live in workspace state, and completed OAuth grants in workspace-scoped SecretStorage. Persistent project memory uses a serialized optimistic-revision store per root. Opt-in audit storage contains only metadata. The sidebar and editor panel share a single host-authorized control surface; switching does not create a new permission authority.

See SECURITY.md for the threat model and limitations. In particular, local commands are not sandboxed, filesystem rollback is best effort, and tunnel providers may process requests.

## Optional device automation (v0.11.2)

The nine workspace tools remain the core contract. The modern gateway conditionally exposes `browser` and `computer` for explicitly authorized agents. `src/core/automation/installer.ts` owns pinned dependency detection and installation; `manager.ts` owns reviewed operation discovery, per-agent policies, sidecar lifecycle and desktop exclusivity. `src/server.ts` authenticates and routes these calls through the shared approval and activity mechanisms. Device authorization is independent of workspace grants. Sidecars are local stdio MCP services, not remote administration endpoints. See [automation internals](automation-integration.md).
