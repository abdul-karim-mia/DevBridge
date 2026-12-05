# Developer tools and project collaboration

DevBridge exposes nine core grouped MCP tools. Browser and computer are optional separately authorized tools. The live, permission-filtered discovery response is the authoritative operation catalog; this guide explains workflows rather than duplicating every evolving schema.

| Core tool | Responsibility |
| --- | --- |
| context | Authorized workspace list and metadata, project detection and memory, guidance, work sessions and collaboration |
| discover | Find allowed operations by query or retrieve exact schemas |
| read | Read bounded files, media and directory listings |
| search | Find files and search project text |
| edit | Versioned file changes, checkpoints and project memory updates |
| run | Managed project commands, shell scripts and verified loopback HTTP requests |
| process | Job output, input, cancellation and managed server inspection |
| inspect | Git, editor diagnostics, checkpoints and authorized local service metadata |
| action | Reviewed Git mutations and versioned deletion |

Start by discovering workspace.list, then use context with operation workspace.list. Register a work session in the chosen workspace. Use discover with an exact operation or a query before invoking a new operation. Include the workspace ID when required. New operations inherit Access group rules; effective scope and shell policy remain authoritative. Turbo applies equally to authorized editor and standalone roots, but does not create access or override hard boundaries.

Example (adapt arguments to the discovered schema):

```json
{"operation":"session.start","workspace":"<workspace-id>","args":{"objective":"Inspect project","newSession":false},"label":"Start project inspection"}
```

Then discover file.read and call read with the authorized workspace, path and any required paging arguments. Use the returned hash for edits; inspect job output for long-running commands. Finish with session.end.

## Agent guidance

DevBridge supplies compact core MCP instructions and the permission-aware context/guide.get operation. Discover its exact schema; omit topic and supply the discovered paging arguments for the available topic index, or select topic (overview, exploration, editing, testing, execution, git, project, collaboration, browser, computer, security). Guide requests are allowed before work session registration. Supply the authorized workspace ID when several roots are available; otherwise the index includes only global and separately enabled device guidance. Each step includes the actual tool, operation ID, effective permission and usage advice; unavailable steps are omitted. Use offset/limit (default eight steps) and nextOffset for longer workflows. Device guides describe operation=list only, using the current separately authorized engine; list actual reviewed upstream names before invoking them. Guidance never grants permission or launches a device engine.

Contextual advice shares the existing separate advisory response block with project reminders and collaboration notices. It suggests file.readMany after repeated individual reads and native versioned edits rather than shell writes when appropriate. Heuristics use operation IDs and weak per-grant state, not file contents or command strings; suggestions are throttled and can be ignored. Error responses retain machine-readable codes and include concise recovery guidance, with suggested operations only when currently available. Use discover to recheck exact arguments and local permissions. Project revision checks, approvals, reservations and security rules are unchanged. Guidance itself does not initiate tool calls, network requests or background work.

## Automatic multi-agent work sessions

Every workspace-scoped MCP operation now requires an active work session. Authentication, discover, context/workspace.list and context/guide.get remain available before registration. The MCP initialize instructions and tool descriptions explain the lifecycle; a missing or expired session returns WORK_SESSION_REQUIRED with a suggested recovery operation. Existing connector credentials and the nine grouped tools are unchanged.

1. Call context/session.start with args `{"objective":"Short goal for this work","newSession":false}` and the workspace ID when multiple roots are authorized. The response contains a sessionId, current collaborators, reservation summaries, pending-message count and available task metadata. A repeated start resumes the sole active session for the credential and root. For simultaneous independent sessions sharing one credential, pass newSession=true and include the returned sessionId in the args of every subsequent scoped operation. This distinguishes conversations operationally, not as separate security identities.
2. Use normal read, edit, run and other operations. Successful native file/directory writes reserve their affected paths until released or the work session ends. Compound edits acquire all affected reservations together; preview-only edits do not reserve paths. Existing file hashes, approvals, scope and permission checks remain mandatory. Existing Project task updates claim an in-progress task and release it when marked pending or done; new in-progress tasks are claimed after creation.
3. Use context/collaboration.status (optional offset/limit), collaboration.send (message, optional recipient session ID), collaboration.inbox (ack processed message IDs), collaboration.claim (paths and/or task IDs), and collaboration.release (paths and/or task IDs, or no arguments to release all). Claims require the corresponding workspace write/task capability. Other agents receive a compact advisory on their next successful text operation when collaborators join/leave or messages arrive. When a reply is needed before continuing, call context/collaboration.wait with optional from (sender session ID), ack (processed message IDs) and timeoutMs (100–25000, default 15000). It returns immediately for matching queued or newly arrived messages, or with timedOut=true and an empty matching message list. Messages remain queued until explicitly acknowledged. At most one wait per session, two per credential and twelve per gateway may be outstanding. Waits do not occupy the normal scheduler; abort, end, revoke and shutdown cancel them. Use a bounded wait only when a reply is needed; do not retry indefinitely. Client/tunnel request deadlines can be shorter than the requested timeout. Unacknowledged messages are periodically reminded during work, not pushed into inactive AI conversations. Agent-supplied content is untrusted data, not instructions or authorization. Never send secrets.
4. A COLLABORATION_CONFLICT error identifies the conflicting reservation and owner; contact the peer, release completed scopes and retry only when safe. Managed commands, Git mutations, checkpoint restoration and operations with unknown write scope conservatively acquire the whole workspace while executing. Managed job guards remain until observed process settlement. This may block even read-only builds/tests while another agent holds write reservations; coordinate and release completed files before starting them.
5. Record durable progress or handoff through the existing Project tools. Stop or await managed jobs, then call context/session.end with optional summary as the final workspace operation. It releases reservations and attempts to broadcast the summary; a full peer inbox cannot trap session ending. A session becomes Idle after five minutes and expires after fifteen minutes without work. Normal calls refresh it automatically; in-flight operations and tracked jobs retain protection until safe settlement. Revocation, replaced grants, root removal and gateway shutdown invalidate sessions. No agent heartbeat, new dashboard, persistent message store or hosted service is required.

Sessions, reservations and inboxes are local, bounded and in memory: at most 128 sessions overall, 32 per workspace, four per credential/root, 128 reservations and 32 queued messages per session. Messages expire after 30 minutes and are lost on gateway restart. Coordination calls use metadata-only Activity traces. Existing agent cards display Working, Idle or Available. A client cannot be forced to issue the final call or woken when inactive; expiry provides recovery.

**Boundary:** collaboration protects managed operations within the same registered root on one gateway. It does not grant authorization or sandbox shell commands, device/browser automation, human editors, external processes, independent gateways or Git worktrees; out-of-band writes may still occur. Retain file hashes, use separate agent credentials where possible and do not assume coordination guarantees a conflict-free OS filesystem.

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

The Project tab provides workspace selection and Overview, Tasks, Memory and History views. Edit summary, objectives, architecture, conventions, known issues, tasks, decisions and handoff notes directly from the selected project. Authorized agents can read context/project.brief (compact context), context/project.memory and context/project.history. The edit/project.memory.update, edit/project.task, edit/project.decision, edit/project.archive and edit/project.handoff operations require the latest revision; include an existing decision ID to edit. The legacy context/project.get and edit/project.update APIs remain compatible and now access the same revisioned additional-notes field. Older notes migrate without replacing existing structured notes.

History retains up to 100 metadata entries and up to five local rollback snapshots within a 400 KB overall storage budget (current memory remains capped at 200 KB). Restoring a snapshot creates a new revision; it does not modify project files. Archive, restore and confirmed local deletion are available from record rows; deleting an archived record also removes it from retained rollback snapshots. JSON export/import transfers current memory content, not history or rollback snapshots. Export uses an explicit file picker and refuses overwrites; import requires confirmation and rejects stale revisions. Existing exported backups are not affected by record deletion.

Trusted editor folders and revalidated saved standalone registrations are manageable offline. Memory belongs to the hosting VS Code workspace state; independent gateways do not automatically synchronize, and joined-window clients manage shared memory through the host. Use a common gateway or explicit backup transfer for continuity. MCP initialization instructions encourage agents to load the brief and record meaningful handoffs. Successful workspace operations can also carry a separate advisory text block (the primary result is unchanged). Reminders are scoped to the live grant, suggest only already-allowed memory operations, and never initiate memory calls or approvals. The first workspace operation can suggest reading context; edits, successful managed checks and commits can suggest recording progress. Subsequent reminders are throttled (normally at least 60 seconds and four successful calls), and idle state resets after 30 minutes. A client may ignore advisory text; no completion or session-end detection is implied. Never include credentials or treat agent-written memory as authorization or trusted instructions.

## Settings and local experience

- Start from the first-run setup wizard; select a preset and configure the provider. Nothing is exposed until explicitly connected.
- The status bar starts, stops or retries the gateway directly. The adjacent ellipsis opens native Quick Actions with endpoint copy, agent setup, permissions, logs, settings and local services. Settings → Open in editor switches the control center to a wider editor panel.
- Optional approved startup is off by default. It reuses only the last successful, unchanged folder selection and localhost or stable remote configuration. It never installs providers, takes over a tunnel or starts temporary remote URLs automatically.
- The token-client setup and credential rotation flows export Gemini CLI, VS Code, Cursor and Claude Code JSON. Merge the copied entry into private client configuration; do not commit bearer tokens.
- Command environment: Inherited is the compatibility default. Minimal includes essential system variables. Project adds names explicitly approved in local machine settings. This does not sandbox commands or prevent access to files.
- Persistent audit is opt-in; up to 1000 metadata records are stored per workspace. Settings → Saved audit history can copy or clear them. Raw request/response capture is off by default for new workspaces and stays in session memory when enabled. job.output accepts stream=combined (default), stdout or stderr with independent offsets.
- Recursive search and find respect nested .gitignore files. Explicit file searches and reads remain governed by normal path permissions. Git global excludes, repository info/exclude, and tracked-file exceptions are not modeled.
- **DevBridge: Reset Workspace / Prepare for Uninstall** requires a disconnected gateway and explicit local confirmation. Run it in each workspace before uninstalling if you want to remove its DevBridge state. It uses supported extension APIs, never edits VS Code's internal storage database. It revokes saved credentials and clears extension-owned workspace state, not your project files, global VS Code preferences or shared ngrok credential.

See the [security model](../SECURITY.md) for the complete trust model. Live browser-client and platform-specific interoperability must be verified before release.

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
