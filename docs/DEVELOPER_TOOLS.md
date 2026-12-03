# Developer tools and project collaboration

DevBridge continues to expose nine grouped MCP tools. Ask the client to call discover for the exact operation schema and authorized workspace. New operations inherit existing Access group rules. Sensitive operations ask by default unless explicitly opted in locally; existing permissions do not silently gain unattended access. Standalone-folder write reviews, agent shell policies and the global shell Deny ceiling remain protected.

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
4. Use run/http.request with the same job ID and port, method, relative URL path and optional body/content type. This requires local approval by default, unless explicitly allowed in Access or remembered for the same exact validated call through an eligible approval popup. Use HEAD or GET for a health check.
5. Use process/server.stop to stop the verified job, or job.stop for normal cancellation.

HTTP and HTTPS are restricted to literal IPv4 (127.0.0.1) or IPv6 (::1) loopback, with no redirects, cookies or arbitrary authentication headers. Set protocol=https for TLS; certificates must validate against the selected loopback address. Response bodies are bounded to 128 KB, redacted best-effort and returned via existing result pagination. System utilities must be available; unsupported or ambiguous listeners are rejected. Process ownership is not an OS sandbox or an atomic socket lease. Services that proxy requests and PID/port reuse races remain risks. For an existing local service, use the local command **DevBridge: Manage Local Services** (also in Quick Actions). Select the specific agent and authorized workspace, verify the PID and port yourself, select HTTP or HTTPS, and explicitly approve. The OS must verify the listener identity before connection and again before HTTP request bytes are sent. Use inspect/server.authorizedList and run/http.authorizedRequest with the issued grant ID. These grants are session-local, revocable, and cleared on disconnect or access changes. PID/port or process birth changes invalidate the grant; agents cannot create grants themselves. Arbitrary hosts and automatic trust of existing services remain unsupported.

## Versioned editing and checkpoints

Existing file edits continue to require hashes. For file.patch, pass up to eight existing files, each with path, hash and unified diff hunks. Example patch for replacing line 2:

```diff
@@ -2,1 +2,1 @@
-old
+new
```

The path and SHA-256 are separate fields, so file directives, fuzzy hunks, creation/deletion and newline-change markers are unsupported. Existing trailing-newline state and untouched mixed CRLF/LF lines are preserved. Set preview=true to validate without writes. Eligible approval popups offer **View changes in editor**; each changed file opens a local read-only diff. The preview is not an authorization decision.

Successful existing-file edits return a checkpoint ID where retention permits. inspect/checkpoint.list exposes metadata only; edit/checkpoint.restore asks by default and rechecks every current hash even when explicitly allowed. Restore refuses conflicting human edits and never force-overwrites them. Checkpoints are owner/root scoped, session-local and bounded to 24 records and 16 MB per registry, plus a shared 64 MiB estimated retention limit with result pages and managed job output buffers. Checkpoint restore approval includes affected file metadata and a local diff preview. Use edit/file.changeSet for a mixed batch of up to eight text-file creations, strict patch updates, or deletions. Existing files need hashes, creations must be absent with existing parents, and preview mode performs preflight without writes. The compound operation respects all underlying permissions. Individual file creation, supported text-file deletion and directory creation also record checkpoints where retention permits. For these and mixed checkpoints use edit/checkpoint.restoreChanges, as indicated by checkpoint.list. Restoration refuses conflicts; it does not overwrite newly created content or remove a nonempty created directory. Parent directories created implicitly by file.create are not automatically removed. Binary deletions do not have text checkpoints. For bounded recursive directory deletion, call inspect/directory.planDelete then action/directory.delete with the exact manifest hash. The operation rejects the workspace root, protected paths, links, binary files and trees exceeding 100 entries or 8 MB of text; it records a recovery checkpoint. The preview is not a guarantee against unrelated processes changing files concurrently. Multi-file rollback remains best effort, not an atomic filesystem transaction.

## Project memory

The Project tab provides local editing of summary, objectives, architecture, conventions, known issues, tasks, decisions and handoff notes. Authorized agents use context/project.memory and context/project.history; edit/project.memory.update, edit/project.task, edit/project.decision, edit/project.archive and edit/project.handoff mutate a specific current revision. Read the latest revision before modifying memory; stale updates are rejected. Existing free-form notes remain separate for backward compatibility. Tasks and decisions can be archived/restored with revision checks; trusted editor workspaces are manageable while offline. Memory persists in local workspace state, not a remote database. Never include credentials or trust agent-written notes as instructions.

## Settings and local experience

- Start from the first-run setup wizard; select a preset and configure the provider. Nothing is exposed until explicitly connected.
- The status bar starts, stops or retries the gateway directly. The adjacent ellipsis opens native Quick Actions with endpoint copy, agent setup, permissions, logs, settings and local services. Settings → Open in editor switches the control center to a wider editor panel.
- Optional approved startup is off by default. It reuses only the last successful, unchanged folder selection and localhost or stable remote configuration. It never installs providers, takes over a tunnel or starts temporary remote URLs automatically.
- The token-client setup and credential rotation flows export Gemini CLI, VS Code, Cursor and Claude Code JSON. Merge the copied entry into private client configuration; do not commit bearer tokens.
- Command environment: Inherited is the compatibility default. Minimal includes essential system variables. Project adds names explicitly approved in local machine settings. This does not sandbox commands or prevent access to files.
- Persistent audit is opt-in; up to 1000 metadata records are stored per workspace. Settings → Saved audit history can copy or clear them. Raw request/response capture is off by default for new workspaces and stays in session memory when enabled. job.output accepts stream=combined (default), stdout or stderr with independent offsets.
- Recursive search and find respect nested .gitignore files. Explicit file searches and reads remain governed by normal path permissions. Git global excludes, repository info/exclude, and tracked-file exceptions are not modeled.
- **DevBridge: Reset Workspace / Prepare for Uninstall** requires a disconnected gateway and explicit local confirmation. Run it in each workspace before uninstalling if you want to remove its DevBridge state. It uses supported extension APIs, never edits VS Code's internal storage database. It revokes saved credentials and clears extension-owned workspace state, not your project files, global VS Code preferences or shared ngrok credential.

See SECURITY.md for the complete trust model. Live browser-client and platform-specific interoperability must be verified before release.

## Task labels and request correlation

All nine core MCP tools accept an optional top-level label of at most 80 characters. Agents should supply a short action-oriented purpose (3–8 words). For example, call read with {"operation":"file.read","label":"Inspect gateway startup logic","args":{"path":"src/extension.ts"}}. Do not put credentials, private content or shell scripts in labels. Omitted or blank labels receive a generic, safe fallback. Labels are untrusted display-only metadata: the real operation, arguments, workspace and permission decision remain authoritative. Concurrent requests use isolated metadata; read-only batch children inherit their parent purpose, and managed jobs keep their original task purpose even when later polled. Joined-window editor RPCs continue to run under the owning gateway's request context; the gateway's Control Center is the activity authority.

Activity, Home, agent cards, reviews and job cards display purpose separately from the operation or command. Filter Activity by agent, workspace, tool and status. Open the originating call from a process when retained. Labels are kept in bounded session metadata even when detailed payload capture is disabled. The persistent audit schema is unchanged. Settings can optionally include sanitized labels in the VS Code output channel (which may be retained by VS Code), and enable/disable failed-job and long-job completion notifications.

## Additional operation options

- edit/file.write replaces existing text with an exact SHA-256, checks write permissions and dirty editors, offers review and creates a checkpoint.
- edit/file.replace and edit/file.replaceMany support explicit replaceAll (false by default); file.editMany supports replaceAll in each replacement. Single matches remain required by default.
- search/file.find supports sort=path, name or modified. Results are sorted within the bounded scanned set. search/file.search supports excludeGlob in addition to include glob.
- inspect/editor.diagnostics accepts path (file or directory), severity and source filters. Results remain workspace-scoped and bounded.
- process/job.output accepts tailLines (1–200) with the existing stream selector; the returned nextOffset can resume normal streaming. Output is still bounded.
- inspect/checkpoint.list accepts path, operation, since, restored and limit. To restore the latest unrestored checkpoint for a file, request restored=false, limit=1 and the exact path, then pass the returned ID to the indicated restore operation. No ambiguous auto-restore.
- inspect/git.show accepts HEAD, a commit SHA or a named ref and returns commit metadata only. inspect/git.diff accepts both from and to for historical comparisons of explicit non-sensitive paths. It resolves both refs to commit hashes and verifies both trees, and never enables external diff drivers or text conversion.
- run/http.request and run/http.authorizedRequest accept a strict lowercase allowlist of headers: accept, accept-language, cache-control, if-none-match, if-modified-since. No custom host, cookie, authorization, connection, framing or proxy headers. Loopback ownership checks and TLS certificate validation remain mandatory.

## Optional device tools

The nine workspace tools are unchanged. Authorized modern MCP clients can also discover `browser` and `computer`. Use `operation: list` and `args.name` to retrieve reviewed upstream schemas; do not assume an upstream operation is exposed. Device permissions are independent of workspace authorization. See [BrowserUse](BROWSER_USE.md), [ComputerUse](COMPUTER_USE.md) and [automation internals](automation-integration.md).
