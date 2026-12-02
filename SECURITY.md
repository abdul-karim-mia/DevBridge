# Security model

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting on the repository when available. Do not open public issues containing exploitable details, access tokens, private connection URLs or confidential logs. Include the affected version, impact and a minimal synthetic reproduction. Fixes are best effort; use the latest release.

DevBridge is a development tool, not a security sandbox. Remote access is opt-in and limited to the explicitly authorized non-overlapping roots for native file operations. All MCP tool requests require a locally authorized credential: a connection URL token, static bearer token, or OAuth access token. OAuth discovery, registration and authorization endpoints do not expose workspace data.

## Boundaries

- Blocked operation groups take precedence over individual overrides. Local approval is mandatory for explicit executable commands, stdin and Git mutations. Shell scripts follow the dedicated local Shell execution policy (default Ask), plus workspace execute and operation blocks. Per-operation Allow cannot override the dedicated Ask/Deny policy. Only the explicitly saved Shell execution Allow rule in the Access permission matrix permits unattended scripts.
- Approved commands run with the extension host's OS permissions and can read or modify outside the selected workspace, launch descendants and access networks. Process termination is best-effort.
- Native file path checks reject known unsafe paths and links; they do not provide OS-enforced isolation from a malicious process racing filesystem operations.
- The MCP gateway is bound to loopback. Public tunnel providers route authenticated requests; they can process traffic. AI clients receive tool outputs.
- Redaction is best-effort and cannot detect all secrets, especially across truncated output boundaries. Avoid connecting sensitive workspaces.
- Static credential digests, expiration and grants persist in local VS Code workspace state; raw issued credentials do not. Completed OAuth registrations, grant metadata, access token digests and per-grant refresh signing keys/counters are stored in workspace-scoped VS Code SecretStorage. No raw issued access token, refresh token or client secret is stored. Paged results are ephemeral. Shared notes and preset settings are local. Do not place credentials in notes or command arguments.

## Multi-agent, multi-workspace and streaming controls (v0.2)

- Each credential has explicit per-root grants and operation rules; adding a root grants no existing agent access. Workspace IDs are required when multiple roots are allowed. Root registration generations invalidate stale grants after removal/re-add.
- The request scheduler is bounded by global and per-agent limits. Jobs and result references are agent-and-root scoped. Pause/revoke invalidates queued work and stops tracked jobs; external effects already started may continue.
- File and repository locks coordinate DevBridge's own operations. Other editors/programs, Git worktrees, hooks and unrestricted commands may bypass those locks. File hashes and dirty-editor checks reduce conflicts but do not establish a race-free OS sandbox.
- Modern SSE is request-scoped; legacy SSE is opt-in, manual-bearer only and checks credentials on both stream and message endpoints. Legacy message session IDs are not authentication credentials. Quick Tunnel disables streaming.
- The local endpoint is verified by an instance identifier followed by a bounded MCP initialize probe using an expiring no-workspace credential. Automatic transport may fall back to JSON, never to unauthenticated requests.
- Cross-window pairing uses an ephemeral one-use code, mutual HMAC challenge-response and explicit consent in both windows. IPC uses a local Windows named pipe or private POSIX Unix socket. Peer requests are bounded and limited to editor operations in offered roots. Do not share pairing codes with third parties. A hostile process already controlling the same OS user is not isolated by this mechanism.
- Standalone folders outside the current editor can be authorized only from local UI; native file writes always require approval, and unavailable editor tools are omitted. Dirty buffers in unrelated editor windows cannot be guaranteed.
- The owner gateway controls all remote access. Joining an editor window does not create another public endpoint. Leaving a peer removes its roots; owner shutdown stops the gateway but does not revoke saved credential digests. No persistent daemon, background remote activation or automatic leader failover.
- Tunnel executable paths are machine-scoped preferences. Providers and remote AI clients can process transferred data; redaction remains best-effort.

## Sidebar trust boundary (v0.3)

- The webview is a presentation surface, not the permission authority. The host validates action names, current form IDs, allowed options, required fields and field types; approval submissions contain no editable operation arguments.
- The webview uses local bundled assets, a restrictive CSP and text rendering rather than inserting untrusted HTML. Only the selected navigation tab is persisted by the webview; no credentials or forms.
- Manual tokens and local pairing codes are copied by the extension host. Approval details may contain sensitive arguments and are displayed locally only as needed; they are not audit events.
- Remote operation approvals use a bounded internal queue (16) and a shared sidebar modal with exact arguments and a two-minute expiry. Administrative forms and confirmations use the same request-bound component. Escape, closing a prompt, timeout and disconnect deny pending approvals; concurrent unrelated prompts fail closed. OAuth approval requires explicit confirmation of the browser comparison code. Manual OAuth credentials are copied by host-side allowlisted callbacks bound to the active form ID, never rendered in the webview. Only the OS folder picker remains native.
- Automated Chromium fixtures cover major UI interactions at 180, 260 and 480 px. Full interactive VS Code/multi-window, high-contrast and independent security review remain necessary.

## Direct URL authentication (v0.5.0)

Direct URL credentials are an explicit opt-in compatibility option, not anonymous access. Only a separately issued direct credential is accepted on the exact modern /mcp access_token query route. Mixing an Authorization header with a query token, supplying duplicate parameters, expired/revoked/paused credentials, or reusing a header credential in a URL is rejected. Direct credentials are not accepted in bearer headers or legacy SSE. The gateway strips the query before SDK dispatch, avoids reflecting credentials, and returns no-store/no-referrer headers. Unauthenticated /mcp requests receive a Bearer challenge, with OAuth protected-resource metadata on an HTTPS gateway. No raw token or generated private URL is persisted in DevBridge; the clipboard and client receive the full secret. Provider and client logging, clipboard history, shared configuration and OS-level access remain risks outside this guarantee. Prefer bearer headers when available.

## Local OAuth authorization (unreleased)

- Remote HTTPS only. A local Connect agent action opens a 15-minute pairing window for a selected client profile and registration method. Registration never authorizes access; the browser and VS Code show a matching comparison code, and local user consent is mandatory.
- Authorization codes are one-use, expire after 60 seconds and bind the exact registered redirect, client and S256 PKCE challenge. OAuth sessions are bound to this gateway resource; mismatched resource indicators and unsupported scopes are rejected. The issuer is derived from the verified endpoint, not request headers.
- CIMD fetches are restricted to documented ChatGPT and Claude HTTPS metadata URLs, without redirects, with bounded response size and a timeout. Dynamic registrations are bounded and accepted only during locally initiated pairing. Other clients need an exact locally supplied HTTPS callback.
- Access tokens are opaque and expire within an hour or at grant expiry, whichever comes first. Only digests are retained. Refresh tokens rotate; reuse revokes the grant. Pause, expiry and revocation are enforced by the existing agent policy, not by the browser.
- Completed OAuth grants are restored only for the original verified HTTPS resource. Workspace generations, grant expiry, pause and revocation remain enforced. Authorization codes and pending approvals are ephemeral. Durable writes are serialized and awaited before token issuance and refresh; storage failure disables OAuth and attempts to erase stale state and record a separate recovery marker. A signed, rotating refresh sequence detects old-token replay across restart without retaining an unbounded token history. Static tokens remain separate and unchanged. PKCE public clients and client-secret methods are supported, not private_key_jwt or OIDC. Published client metadata describes a client but does not itself authenticate a user. Do not approve unexpected comparison codes.
- Synthetic protocol and live tunnel tests are not an independent security audit or proof of interoperability with every web-client version.

## Provider credentials (v0.4)

The ngrok Authtoken entered in the sidebar is stored in VS Code SecretStorage. The host does not return it to the UI, include it in command arguments, or write it into project settings or audit events. It is supplied to the ngrok child process using its supported environment variable. This does not protect against a malicious process with the same OS privileges; unrestricted approved local commands are not sandboxed. A managed token uses an isolated nonsecret config with local inspection UI and remote management disabled; HTTP inspection is also disabled on launches using existing configuration. External provider configuration and credentials are not changed or deleted by DevBridge. Raw provider logs are not returned in connection errors; recognized codes and safe guidance are displayed. A provider can still process transmitted traffic according to its own policies.

## Shell, stdin and media (v0.4.1)

- `command.shell` runs a reviewed script through the platform shell. Dedicated Shell execution permission governs scripts, subject to workspace and operation blocks. Ask shows the complete script; explicitly saved Allow runs it without individual approval unless a stricter operation rule applies. The script is a single argument; it is not interpolated into another shell string.
- `job.input` writes stdin to an already approved process. This can execute code inside that process, so approval is mandatory and the job-control exemption does not apply.
- `file.readMedia` returns MCP image or audio content, and an embedded resource for PDF or video. Raw media is capped at 4 MB, read through a bounded buffer, and bypasses the text output character cap. Two simultaneous modern HTTP media transfers are admitted; legacy SSE media is disabled. Clients may reject large or unsupported media.
- `file.append` keeps the version-hash check. `file.create` parent creation validates the resolved target and never writes outside the root.

## Tool engine hardening (v0.8.0)

The dedicated Shell execution policy is stored in local workspace state rather than in project configuration; default Ask cannot be bypassed by legacy Allow overrides. Localhost rejects mismatched Host headers. Remote provider traffic retains its existing authentication and Origin checks. Read-only batches validate each child operation; nesting, media bodies and result pagination inside batches are excluded. Multi-file editing requires replacement permission as well as its own operation permission, validates all file versions before writing, serializes matching paths and attempts conflict-aware rollback. There is no cross-file filesystem transaction or OS sandbox. Git commits avoid pre-staging existing paths; only newly introduced intent-to-add entries are cleaned on failure when their index state still matches. Job cancellation distinguishes stopping from confirmed closure; descendant termination remains best effort. Sensitive-path rules and common token redaction are expanded, not a guarantee against arbitrary secrets.

## Local activity inspector (v0.7.0)

The local control center can retain the latest 100 dispatched tool calls and redacted request/response previews in extension host memory, with up to 16,000 characters per payload. The setting defaults to enabled and may be disabled to immediately discard retained payloads. Only the capture preference persists. No raw HTTP headers, binary media data or stdin input text are retained by the inspector. Source text and arbitrary secrets may still appear because redaction is best effort; disable capture in sensitive workspaces. The existing output channel remains metadata-only for tool audits. Job logs are bounded process buffers, and the local console requests a redacted tail of at most 32,000 characters. Tool and job detail requests are validated and rate-limited webview messages; they do not add remote MCP operations or bypass workspace permissions. Clear history clears tool-call payloads; job buffers are managed separately. Do not share screenshots containing private output.

## Tunnel ownership (v0.8.1)

New Windows ngrok processes carry a random endpoint metadata marker, with a nonsecret ownership record in local extension storage scoped to the workspace. Stale cleanup matches that exact marker and verifies the former owner's PID and process creation time; termination revalidates the target creation time and process identity. An explicit Connect may replace an earlier recorded tunnel in the same workspace even if its host remains live. Automatic recovery cannot preempt a live owner. Untracked exact-hostname local ngrok HTTP processes require local confirmation and a repeated PID, birth time, domain and loopback-port check before termination. Unverifiable identities and remote sessions are not stopped. Tracked subprocess termination uses its child-process handle and awaits exit; a verified marked descendant is handled separately. Termination remains best effort: if shutdown cannot be confirmed, a fresh launch is blocked. No pooling or arbitrary process-kill endpoint. Domain-conflict retry is capped at three retries. The ownership record is not a defense against a hostile same-OS-user process that can modify extension storage or spoof process metadata. Older unmarked sessions may require confirmed exact-domain takeover or manual cleanup. Only updated hosts recognize a superseded lease; old hosts with automatic recovery enabled may attempt a competing restart.

## Runtime recovery and monitoring (v0.6.0)

Saved credentials are not accepted until public endpoint identity and MCP initialization are verified. Periodic unauthenticated health checks distinguish degraded routing. Automatic tunnel restart is opt-in, limited to three attempts per manually started session and the same configured stable endpoint, unchanged settings and authorized editor roots. Manual disconnect cancels retries; no automatic provider switching or temporary URL reprovisioning. Credential rotation preserves grants/expiry and replaces the digest, cancels tracked old work, and copies the new credential locally. Keep the client configuration private. Regex evaluation is isolated in bounded workers; glob matching has no backtracking. UI activity is metadata-only and local, and status labels do not imply a persistent agent connection.

## Safe operation

Prefer localhost or a trusted named tunnel. Use Observer when no changes are needed. Use separate credentials for each client and revoke them when done. Disconnect immediately if unexpected activity occurs; revoke the affected saved credentials as well. Never expose a tunnel without authentication. Review each command and Git mutation before approval.

## Reporting

Report suspected vulnerabilities privately to the project owner. Include the affected version, reproduction and expected behavior, but do not include real secrets or personal workspace data in reports.