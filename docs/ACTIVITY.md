# Activity and diagnostics

Activity is the local view of authenticated MCP calls and managed processes. It reports the actual operation and outcome; a human-readable label is untrusted display metadata, never authorization.

## Calls

- The Calls counter is the session total since the last clear, not the size of the bounded 100-record history.
- Active calls include queued, running, awaiting approval and stopping states. Successful internal discovery is hidden by default; enable Show discovery calls to inspect it.
- Search and filter by status, agent, workspace and tool. Select a call to open its inspector with request, response and metadata tabs; back returns to the filtered list.
- Pause freezes displayed summaries and elapsed times, not gateway execution. Resume restores live updates. Clear removes retained history; it does not cancel work. Retention and privacy rules continue to apply.

Workspace request/response detail capture is opt-in for new workspaces, bounded, session-only and redacted on a best-effort basis. Device automation traces retain metadata rather than raw arguments or screenshots. Persistent saved audit is optional and metadata-only (up to 1,000 records per workspace). Manage or clear it in Settings. Do not share private logs or credentials.

## Processes

Calls and Processes have separate search state. Open a managed job for bounded logs, follow, wrap, copy and stop controls. A running command may continue after its initial tool response. Agents use process/job.output with independent combined, stdout or stderr offsets and optional tailLines, and job.stop for cancellation. Cancellation is not rollback.

## Notifications and diagnostics

The Control Center and status bar display gateway and agent state. Settings can control job notifications and optional task-label logging in the editor output channel. Use the output channel for connection/provider diagnostics. The OS and editor may retain output independently of Activity.

See [developer tools](DEVELOPER_TOOLS.md) for request labels, managed commands and job output, and [security](../SECURITY.md) for data boundaries.
