# Developer tools and project collaboration

DevBridge continues to expose nine grouped MCP tools. Ask the client to call discover for the exact operation schema and authorized workspace. New operations inherit existing Access group rules. Sensitive operations ask by default unless explicitly opted in locally; existing permissions do not silently gain unattended access. Standalone-folder write reviews and global shell policy remain protected.

## Developer intelligence

| Tool    | Operation                                                                     | Purpose                                                                                      |
| ------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| context | project.detect                                                                | Detect package manager, marker files and supported command plans in a workspace-relative cwd |
| context | environment.info                                                              | Bounded runtime version probes; requires execute permission and approval                     |
| run     | project.test / project.build / project.lint / project.typecheck / project.dev | Run detected project commands using managed jobs and explicit local approval                 |
| inspect | editor.active                                                                 | Active file, cursor, selection bounds and dirty state, only in the authorized editor root    |
| inspect | git.branch / git.show                                                         | Branch status and commit metadata for an explicit commit SHA                                 |

Node package scripts (including check as a type-check fallback) are detected from package.json; pnpm, npm, Yarn and Bun are supported. Rust, Go, Python, Maven and Gradle expose supported conventional commands. Missing commands are not guessed; use project.detect first. Project scripts run as your OS user. No dependencies are installed automatically. Some runtimes need a manually installed executable or shim on PATH.

## Local development servers

1. Run an approved development command, such as project.dev, or start a managed command directly.
2. Call process/server.list to list ports advertised by your running jobs. These are candidates, not verified listeners. Ports are retained independently of rotating log tails; previous HTTP responses include the last status and timestamp.
3. Call process/server.inspect with the job ID and port. DevBridge checks the OS listener owner. Windows uses netstat and time-consistent process ancestry; Linux uses ss and process groups; macOS uses lsof and process groups.
4. Use run/http.request with the same job ID and port, method, relative URL path and optional body/content type. This requires local approval by default, unless explicitly allowed in Access or remembered through an eligible approval popup. Use HEAD or GET for a health check.
5. Use process/server.stop to stop the verified job, or job.stop for normal cancellation.

HTTP is restricted to literal IPv4 (127.0.0.1) or IPv6 (::1) loopback, with no redirects, cookies or arbitrary authentication headers. Response bodies are bounded to 128 KB, redacted best-effort and returned via existing result pagination. System utilities must be available; unsupported or ambiguous listeners are rejected. Process ownership is not an OS sandbox or an atomic socket lease. Services that proxy requests and PID/port reuse races remain risks. DevBridge does not support HTTPS local servers or arbitrary desktop processes.

## Versioned editing and checkpoints

Existing file edits continue to require hashes. For file.patch, pass up to eight existing files, each with path, hash and unified diff hunks. Example patch for replacing line 2:

```diff
@@ -2,1 +2,1 @@
-old
+new
```

The path and SHA-256 are separate fields, so file directives, fuzzy hunks, creation/deletion and newline-change markers are unsupported. Existing trailing-newline state and untouched mixed CRLF/LF lines are preserved. Set preview=true to validate without writes. Eligible approval popups offer **View changes in editor**; each changed file opens a local read-only diff. The preview is not an authorization decision.

Successful existing-file edits return a checkpoint ID where retention permits. inspect/checkpoint.list exposes metadata only; edit/checkpoint.restore asks by default and rechecks every current hash even when explicitly allowed. Restore refuses conflicting human edits and never force-overwrites them. Checkpoints are owner/root scoped, session-local and bounded to 24 records and 16 MB per registry, plus a shared 64 MiB estimated retention limit with result pages and managed job output buffers. Checkpoint restore approval includes affected file metadata and a local diff preview. Creation/deletion and directory operations are not checkpointed in this version. Multi-file rollback remains best effort, not an atomic filesystem transaction.

## Project memory

The Project tab provides local editing of summary, objectives, architecture, conventions, known issues, tasks, decisions and handoff notes. Authorized agents use context/project.memory and context/project.history; edit/project.memory.update, edit/project.task, edit/project.decision, edit/project.archive and edit/project.handoff mutate a specific current revision. Read the latest revision before modifying memory; stale updates are rejected. Existing free-form notes remain separate for backward compatibility. Tasks and decisions can be archived/restored with revision checks; trusted editor workspaces are manageable while offline. Memory persists in local workspace state, not a remote database. Never include credentials or trust agent-written notes as instructions.

## Settings and local experience

- Start from the first-run setup wizard; select a preset and configure the provider. Nothing is exposed until explicitly connected.
- The status bar opens the current control center. Settings → Open in editor switches the control center to a wider editor panel. Close the panel to return to the sidebar.
- Command environment: Inherited is the compatibility default. Minimal includes essential system variables. Project adds names explicitly approved in local machine settings. This does not sandbox commands or prevent access to files.
- Persistent audit is opt-in; up to 1000 metadata records are stored per workspace. Settings → Saved audit history can copy or clear them. Raw request/response capture is off by default for new workspaces and stays in session memory when enabled. job.output accepts stream=combined (default), stdout or stderr with independent offsets.
- Recursive search and find respect nested .gitignore files. Explicit file searches and reads remain governed by normal path permissions. Git global excludes, repository info/exclude, and tracked-file exceptions are not modeled.
- Reset workspace data requires a disconnected gateway and explicit local confirmation. It revokes saved credentials and clears extension-owned workspace state, not your project files, global VS Code preferences or shared ngrok credential.

See SECURITY.md for the complete trust model. Live browser-client and platform-specific interoperability must be verified before release.
