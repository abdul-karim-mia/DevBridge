# Architecture

DevBridge runs in the VS Code extension host. The webview is a local control center, not a remote administrative API.

- `src/extension.ts`: controller, credential lifecycle, workspace authorization and local UI workflows.
- `src/server.ts`: authenticated loopback MCP gateway, Streamable HTTP and optional legacy SSE.
- `src/router.ts`, `src/registry.ts`: workspace routing, operation schemas and permission checks.
- `src/policy.ts`, `src/workspace.ts`: rules, path checks, versioned edits and redaction.
- `src/jobs.ts`, `src/scheduler.ts`, `src/locks.ts`: bounded execution, owner isolation and coordination.
- `src/tunnel.ts`, `src/core/tunnel-ownership.ts`: provider lifecycle and Windows process ownership.
- `src/ui/`: validated webview messages, components, local form rendering and DOM reconciliation.
- `src/core/`: connection state, approvals, activity and recovery.

The remote client sees nine grouped tools (context, discover, read, search, edit, run, process, inspect, action). Operation schemas are discoverable on demand. Permissions are enforced in the host, not by UI visibility. Tool details are bounded session data; saved credential digests and grants live in workspace state. No OAuth authorization server is provided.

See SECURITY.md for the threat model and limitations. In particular, local commands are not sandboxed, filesystem rollback is best effort, and tunnel providers may process requests.
