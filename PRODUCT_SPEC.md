# DevBridge — Product & Technical Specification

## Current implementation - v0.11.2

This section supersedes older implementation snapshots below, which are retained as historical design context. The product is a local agent gateway with nine core workspace tools and optional authorized BrowserUse/ComputerUse tools on modern MCP transport. No central DevBridge service is required. Device engines are independently enabled, installed or reused locally, and governed by explicit per-agent device grants and operation policies. Access uses permission and workspace views, preset and shell dropdowns, and expandable tool rules. Activity tracks session totals independently of bounded history and hides successful discovery by default. See [architecture](docs/ARCHITECTURE.md), [permissions](docs/PERMISSIONS.md), [activity](docs/ACTIVITY.md) and [automation internals](docs/automation-integration.md) for the current contract. Older baseline catalogs are not exhaustive; live discovery is authoritative.

**Document version:** 1.0 · 2026-12-01
**Product baseline:** v0.1.0, commit `40680ed` (main)
**Status:** Living specification for the initial release and subsequent development
**Companion:** [Website](https://devbridge-vscode.vercel.app/) · [Implementation plan](PLAN.md) · [Getting started](README.md) · [Security model](SECURITY.md)

## Historical implementation snapshot — v0.10.1

The Control Center uses native themed tabbed views for Home, Agents, Access, Activity, Project and Settings, and can also open in an editor panel. Connection stage tracking, health polling, opt-in stable-host recovery, persisted credential rotation, per-agent Turbo Mode, local structured project memory, developer intelligence, verified loopback HTTP checks, live jobs, shared 64 MiB retention budgeting, and a bounded local approval queue are implemented. OAuth (CIMD, DCR and manual client registration with PKCE, refresh-token rotation and SecretStorage persistence) is supported alongside static bearer headers and opt-in direct URL credentials. Saved digests and grants survive disconnect/restart. Timed credentials default to eight hours; explicit until-revoked credentials are available. Shell execution follows the independent workspace-wide Shell policy. See [README.md](README.md), [SECURITY.md](SECURITY.md) and [docs/DEVELOPER_TOOLS.md](docs/DEVELOPER_TOOLS.md) for current behavior. Historical sections below describe prior milestones.

## Implementation update — v0.3.0

The control center now replaces routine native Quick Pick and Input Box prompts with integrated sidebar forms. The frontend is vanilla TypeScript bundled by esbuild with CSS theme variables. The extension host owns the form definitions, validation, credential handling, authorization and side effects. Webview messages are allowlisted, bound to one-use request IDs, and validated against the active form. User-entered secrets are not persisted by the webview; raw manual tokens and pairing codes are copied from the extension host. The sidebar receives ordinary metadata and local approval details, never token digests or raw issued tokens.

The screens cover provider and transport settings, group presets, per-operation rules, agent management, authorized roots, window pairing, local notes and activity. Native security prompts may be used when hidden; the operating-system folder picker remains. This is an incremental implementation, not a claim that every original UX target has passed visual and accessibility testing.

## Implementation update — v0.2.0

This release supersedes the v0.1.0 single-root transport baseline below. Historical baseline measurements and proposed future requirements remain useful; use the following table and README for current behavior.

| Area                | v0.2.0 implementation                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Transport           | JSON and modern request-scoped Streamable HTTP SSE at /mcp; progress when requested. Opt-in legacy GET /sse + POST /messages using manual bearer credentials. No modern persistent GET stream, resumability, or STDIO.                                                                                                                                 |
| Automatic selection | Gateway instance health verification followed by an authenticated initialize probe using a temporary agent with no workspace grants. Automatic streaming can fall back to JSON; Quick Tunnel always JSON.                                                                                                                                              |
| Public tool catalog | Nine tools unchanged; 32 full-editor internal operations including workspace.list. The top-level workspace argument is optional only when one grant is available.                                                                                                                                                                                      |
| Scheduling          | Lightweight 8/2/16/2, Balanced 16/4/32/4, Performance 32/8/64/8 for global active/per-agent active/queue/global jobs. Additional per-agent pending limits and 30-second queue deadline.                                                                                                                                                                |
| Workspace ownership | One owner gateway, multiple explicitly authorized non-overlapping roots; up to 32 roots. Root grants include a registration generation to prevent stale access after remove/re-add.                                                                                                                                                                    |
| Agent ownership     | Independent per-root rules and overrides, up to 32 agent credentials, pause/resume/revoke, owner+root-scoped jobs/results.                                                                                                                                                                                                                             |
| Mutation safety     | Per-target asynchronous locks, expected hashes, repository mutation lock and outstanding native Git push exclusion. Serialized local approval dialogs; external process and filesystem races remain outside guaranteed isolation.                                                                                                                      |
| Standalone folders  | Explicit local authorization, native file/Git/approved command tools, no editor-only operations, mandatory native file-write approval.                                                                                                                                                                                                                 |
| Cross-window        | Owner window owns gateway/tunnel/scheduler/permissions and native operations. Other trusted VS Code windows on the same machine pair using ephemeral HMAC challenge-response over named pipe/Unix socket; each peer serves only validated editor operations for offered roots. Both windows consent. Up to four joined peers. No automatic root grant. |
| Lifecycle           | Cancellable startup, generation/identity guards, disconnect removes local sessions and closes gateway/tunnel/IPC. Peer departure removes that peer's roots and invalidates grants. Owner closure stops the whole shared gateway; no daemon/failover.                                                                                                   |
| UI                  | Authorized root list, manage workspaces, share/join gateway, agent workspace rules, pause/resume, transport status and local activity updates.                                                                                                                                                                                                         |

### Cross-window trust boundary

The IPC pairing code is local, one-use and expires after three minutes. A mutual HMAC proof establishes possession of the pairing secret before the peer reveals its selected roots. The coordinator then validates canonical root identities and obtains local user approval. The private channel carries bounded typed requests (diagnostics, symbols, definition, references, hover, dirty-editor guard), not arbitrary remote code execution. The coordinator remains the policy authority; a public MCP client cannot register a peer or grant roots. IPC is not a security boundary against a hostile process already controlling the same OS user. The joined editor's dirty check cannot prevent external edits that race afterward.

### Protocol and workspace routing

```json
{ "operation": "workspace.list" }
```

A response lists only the authenticated agent's currently authorized roots, with IDs and root kind. The caller then supplies the selected ID at the top level of any workspace-dependent tool request. There is no globally mutable active workspace. If more than one root is authorized, omitting workspace is rejected. Root generations invalidate pending grants after removal and re-registration.

### Verification boundary

The new automated suite verifies concurrent independent SDK clients over JSON and modern SSE, progress events, legacy session authentication, queue fairness and limits, same-file conflict rejection, per-root permissions/result isolation, stale root grants, standalone write approval and real Windows local IPC with a synthetic editor handler. The single-window real VS Code smoke test verifies activation, commands, localhost probe, the plain Bearer challenge and disconnect. Full interactive two-window VS Code UX, POSIX IPC, public tunnels and hosted client interoperability remain release gates rather than claimed passes.

## 1. Executive summary

DevBridge is a local-first VS Code extension that allows authenticated AI agents to operate a developer's selected workspace over the Model Context Protocol (MCP). It is a bridge to an existing development environment, not a new editor, cloud IDE, AI service, or remote desktop application.

Its differentiator is the combination of a small agent-facing interface, substantial local capability, explicit user control, secure remote pairing, and an uncomplicated native editor experience. A developer should be able to install the extension, select a permission preset, connect, and authorize an agent without learning infrastructure or protocol terminology.

The reference experience is the existing LocalBridge extension: compact sidebar, connection state, copyable URL, localhost/public connection modes, and granular permissions. DevBridge retains that usability while introducing progressive capability discovery, independently revocable agent sessions, stronger authorization architecture, bounded tool results, and modular implementation.

### 1.1 Product principles (normative)

- Local-first: execution, preferences, and temporary result storage live on the user's machine. No mandatory hosted account, database, analytics, or inference service.
- Remote access is opt-in. Localhost is the initial default; external access requires an explicit decision.
- Users own all permissions. No AI agent may grant itself more access, change its own permissions, disable the policy engine, or authorize another agent.
- Defaults are understandable. Common workflows should not require managing individual tool settings.
- The core MCP interface stays small; new internal operations do not automatically become new public tools.
- Prefer platform APIs and well-maintained standard libraries. Introduce dependencies only for a measured or demonstrable need.
- Do not expose incomplete handlers, dummy responses, fake metrics, fake integrations, or placeholder controls.
- Safety, correctness and maintainability outrank raw feature count.
- Open source and self-hostable; no mandatory recurring infrastructure charges. Provider quotas, internet access, domain registration, and third-party client subscriptions are separate considerations.

### 1.2 Users and jobs to be done

| User                        | Goal                                                              | Preferred workflow                                   |
| --------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------- |
| Individual developer        | Let a remote agent inspect and edit an existing project           | Select Developer preset and pair                     |
| Privacy-conscious developer | Share only specific source files and safe project information     | Observer or customized profile                       |
| Power user                  | Run approved builds, tests, Git actions and iterative debugging   | Developer profile with narrowly scoped approvals     |
| Multi-agent developer       | Separate coding, review and testing permissions across AI clients | Distinct agent credentials and rules                 |
| Extension contributor       | Add capabilities without increasing protocol overhead             | Typed registry, reusable services and contract tests |

### 1.3 Scope and non-goals

Core scope: workspace access; safe file changes; code navigation; diagnostics; local command and process management; Git; project context; secure transport; authorization; audit and recovery; performance instrumentation.

Optional extensions: debugger, browser testing, Android/ADB, local artifact transfer, and a user-hosted relay. Optional modules must be disabled or absent until prerequisites and tests pass.

Non-goals: unrestricted computer surveillance, stealth operation, automatic secret collection, remote access to arbitrary machines, an embedded AI model, centralized source-code storage, a multi-tenant hosted service by default, or an assurance of OS-level isolation without actual isolation.

## 2. Current implementation inventory

The following reflects the local source and prior verification of commit `40680ed`, not a fresh security audit.

| Area                 | Current state                                                                                                       | Verification                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Extension shell      | Native VS Code activity-bar webview, commands, Quick Picks and dialogs                                              | Windows Extension Host smoke test passed                       |
| MCP                  | Official SDK, loopback HTTP, stateless Streamable HTTP JSON, nine public tools                                      | SDK client integration passed                                  |
| Authentication       | Random bearer credentials and direct connection URL tokens; no OAuth                                                | Local protocol tests passed                                    |
| Authorization        | Six permission groups, three presets, per-agent rules and individual overrides                                      | Policy tests passed                                            |
| Files                | Directory listing/create, line read, parallel reads, literal search, exact single/multi-replacements, file deletion | Core tests passed; not comprehensive adversarial coverage      |
| Git                  | Status, log, explicit-path diff, commit, push                                                                       | Handlers implemented; mutation E2E not fully verified          |
| Editor               | Diagnostics, symbols, definition, references, hover                                                                 | Implemented; dedicated language-provider E2E outstanding       |
| Jobs                 | Start, list, output, stop; ownership and best-effort process-tree cancellation                                      | Job ownership and output tested                                |
| Context              | Shared project notes and paged in-memory results                                                                    | Result paging tested                                           |
| Localhost            | Dynamic or configured port                                                                                          | SDK and Extension Host tests passed                            |
| Cloudflare binary    | Official release download and SHA-256 verification                                                                  | Windows download succeeded                                     |
| Quick Tunnel         | Adapter, readiness and health checks                                                                                | Live test failed; final provisioning attempt returned HTTP 429 |
| Named Tunnel / ngrok | Adapters implemented                                                                                                | Live tests outstanding                                         |
| Packaging            | Bundled VSIX, GitHub Actions matrix                                                                                 | Local VSIX built; remote CI not demonstrated                   |
| Public AI clients    | Connection URL and manual token interfaces                                                                          | No hosted ChatGPT/Claude/Gemini compatibility claim            |

Recorded verification: 10 automated tests passed; VS Code 1.148.0 on Windows passed the host smoke test; npm production audit reported zero known vulnerabilities at the time; generated VSIX was 505,001 bytes (493.17 KiB). These are historical observations, not guarantees for future versions.

## 3. User experience specification

### 3.1 First run and reconnect

1. Open a trusted local workspace. In an empty/untrusted/unsupported workspace, show a helpful explanation; do not expose an endpoint.
2. Open the DevBridge sidebar. Show the workspace and default connection/preset.
3. Choose Localhost, Quick Connect, Permanent Connection, or Advanced connection. Use friendly labels; show the underlying provider in secondary text.
4. Choose Observer, Developer, or an explicitly configured preset.
5. Connect. If a binary, provider credential or hostname is missing, guide the user through exactly that prerequisite. Never request a provider token unless required.
6. Show readiness progress. Only mark Ready after an identity-bound gateway health check. The present generic 401 check is insufficient to prove the endpoint belongs to this instance.
7. Copy the endpoint, then use **Connect agent** to create the client credential: a connection URL, MCP JSON configuration or bearer token. DevBridge enforces permissions independently of the client.
8. Show the newly authorized agent with its actual scope and expiry.
9. Reconnect using saved nonsecret preferences. Remote restart or reconnection must never silently expand access or reissue credentials.

### 3.2 Main sidebar layout

Use VS Code theme tokens, editor fonts, native icons, compact spacing, accessible keyboard navigation, and narrow-view responsive layout. Avoid a heavy SPA dependency. Do not redraw the entire webview for every log event; preserve focus and scroll via small state updates.

| Section         | Content                                                                         |
| --------------- | ------------------------------------------------------------------------------- |
| Header          | DevBridge icon, name, actual connection status                                  |
| Summary         | Selected workspace, provider, effective new-agent preset, active credentials    |
| Connection      | Primary Connect/Copy endpoint/Connect agent actions, endpoint, credential types |
| Controls        | Permissions, Agents, Connection settings, Activity, Project notes               |
| Session control | Pause, Disconnect all, cancel active operation where supported                  |
| Recent activity | Short metadata-only events; full audit opens separately                         |
| Footer          | Local-first privacy summary; link to actual security limitations                |

Status model (target): Offline, Preparing, Awaiting consent, Connecting, Verifying, Ready, Reconnecting, Paused, Stopping, Error. Credential count is not a live socket-presence indicator; label it accordingly. Errors use actionable guidance and never display tokens.

### 3.3 Permission management

Default view displays preset cards and a concise summary. Advanced view expands categories, individual operations and scopes. Every rule offers Allow, Ask, Block, or Inherit (per-operation only). Explain effective permission where a mandatory approval or group block overrides a selection. Show whether a change affects future agents, existing agents, or all sessions. Changes should have immediate effect; stop/recheck outstanding work as applicable.

Desired controls: save/rename/duplicate/reset presets; import/export nonsecret preset JSON; apply to a selected agent; compare effective rules; temporarily pause agents; revoke credential; revoke all; manage approved command scopes; select allowed workspace roots and sensitive path rules. Full access is not a default and must not imply a sandbox.

### 3.4 Approval and audit UX

Approval cards must identify authenticated agent/session label, operation, workspace, precise target, effect, risk, and expected changes. Show unredacted exact command arguments locally to the user through a secure review surface if needed, without persisting them; redaction alone must not conceal what is being authorized. File changes show a diff; external writes show remote/destination; deletion shows affected paths and recoverability.

Offer Deny and Allow once by default. Time-limited narrowly scoped approvals may be added for repeatable low-risk operations. Never offer a blanket approval for unsafe arbitrary code under a misleading label. Approval must be bound to the actual validated operation, argument digest, workspace generation, policy version and expiry. Any changed argument requires reevaluation.

Audit events: timestamp, agent identifier/label, operation ID, outcome, duration, workspace identifier, request ID, policy decision and optional safe path metadata. No raw file contents, command arguments, URLs containing secrets or credentials. Provide clear/export/retention controls. User should be able to see pending approvals and cancel them.

### 3.5 Accessibility and simplicity acceptance

The first-run flow must be operable entirely by keyboard. All interactive elements have labels, visible focus and sufficient contrast; status is not conveyed by color alone. At narrow sidebar widths no horizontal scroll is required. Primary connection action is visually distinct from advanced settings. Connection failure leaves no unlabelled spinner or orphaned process. Most users need not open Settings.

## 4. Architecture

### 4.1 System boundaries

```mermaid
flowchart LR
  Client[Remote or local MCP client] --> Transport[Localhost or authenticated HTTPS tunnel]
  Transport --> Gateway[Loopback MCP gateway]
  Gateway --> Auth[Authentication and session lifecycle]
  Auth --> Registry[Typed capability registry]
  Registry --> Policy[Central permission and scope engine]
  Policy --> Consent[Local approval when required]
  Consent --> Services[Workspace / editor / jobs / Git services]
  Services --> Results[Redaction and bounded results]
  Results --> Client
  Policy --> Audit[Local audit metadata]
  UI[VS Code controls] --> Auth
  UI --> Policy
  UI --> Transport
  UI --> Audit
```

The policy and authentication boundary is on the user's machine; the transport is not trusted to decide permissions. Optional providers must not receive a general-purpose local execution token. An external relay, if added, forwards authenticated MCP traffic and never becomes the authority for local permissions.

### 4.2 Current stack

| Layer      | Baseline                                             | Rationale                                                                         |
| ---------- | ---------------------------------------------------- | --------------------------------------------------------------------------------- |
| Extension  | TypeScript 5.9.3; VS Code API                        | Native editor integration, strict types                                           |
| Runtime    | Node.js; extension manifest requires VS Code ^1.96.0 | Existing editor runtime, no extra desktop runtime                                 |
| MCP        | @modelcontextprotocol/sdk 1.32.2                     | Standard protocol handling                                                        |
| Auth HTTP  | Node.js http, SDK Streamable HTTP transport          | Bearer header or exact direct URL token; no web framework or authorization server |
| Validation | Zod 4.6.7                                            | Shared runtime validation and JSON Schema                                         |
| UI         | HTML/CSS, native Quick Picks/dialogs                 | Small bundle, native theme, no React requirement                                  |
| Bundle     | esbuild 0.28.2                                       | Single compact extension bundle                                                   |
| Tests      | Node test runner, tsx, @vscode/test-electron         | Fast pure tests and real host checks                                              |
| Packaging  | @vscode/vsce 4.1.1                                   | Standard VSIX                                                                     |
| Storage    | Memory, VS Code workspace state                      | No mandatory DB                                                                   |
| Remote     | cloudflared, ngrok                                   | Optional external executables                                                     |

Versions are the pinned/current local baseline, not a claim that they are the newest available. Keep lockfile reproducible. Any dependency replacement must justify bundle size, security, compatibility and maintenance impact. Do not add Rust, a database, React, Redis or a second server solely for architecture aesthetics.

### 4.3 Current modules and planned decomposition

| Source       | Responsibility                                                        |
| ------------ | --------------------------------------------------------------------- |
| extension.ts | Activation, commands, UI, connection orchestration, VS Code adapters  |
| policy.ts    | Rules, presets, token helpers, sensitive-path detection and redaction |
| registry.ts  | Operation definitions, validation, authorization routing, catalog     |
| server.ts    | HTTP lifecycle, MCP transport, request bounds and public tools        |
| workspace.ts | Path resolution, file reading/searching and mutation                  |
| jobs.ts      | Owned child processes, output, timeout and cancellation               |
| results.ts   | Bounded result handles and paging                                     |
| tunnel.ts    | Provider subprocesses and readiness                                   |
| installer.ts | Official Cloudflare asset validation and installation                 |

As complexity increases, split UI rendering, connection state, agent store, approvals, policy, audit, and domain-specific operations into small modules. Keep one composition root. Do not create empty directories or generic abstractions with only speculative future implementations. Domain services should accept explicit dependencies, avoid global mutable state, and remain independently testable without loading the VS Code runtime.

### 4.4 Request execution contract

1. Validate transport, HTTP method, origin/host policy, content length and rate budget.
2. Authenticate credential and bind immutable agent/session/workspace identity.
3. Resolve operation and verify public tool category matches its registered category.
4. Strictly validate operation arguments, reject unknown fields, normalize scoped targets.
5. Evaluate global, workspace, agent and operation policies.
6. Obtain local approval when required, using immutable action details.
7. Revalidate current policy/session/workspace immediately before effect; check file versions, path identities and operation prerequisites.
8. Execute with bounded time/concurrency/output, cancellation and least privilege.
9. Redact and return a structured result; store owner-scoped continuation if needed.
10. Emit local metadata audit regardless of outcome. Return explicit error if blocked, stale, unsupported or partially complete.

No handler may bypass this pipeline, including nested batch operations, internal helper calls, cached results, language-provider output, Git hooks or optional modules. Where an underlying subsystem cannot enforce a boundary, disclose that boundary and require stronger approval rather than claiming false isolation.

## 5. Remote connectivity and authentication

### 5.1 Providers

| Provider                            | User setup                                            | Endpoint                           | Design                                                             |
| ----------------------------------- | ----------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------ |
| Localhost                           | None                                                  | Loopback HTTP                      | Default, dynamic port or configured fixed port                     |
| Cloudflare Quick Tunnel             | Official cloudflared; guided install                  | Temporary HTTPS                    | Convenience/testing; JSON HTTP, no reliance on SSE                 |
| Cloudflare Named Tunnel             | User-configured tunnel and DNS                        | Stable HTTPS                       | Personal long-lived remote access, preconfigured ingress           |
| ngrok                               | Official CLI and user account configuration           | Provider-assigned/configured HTTPS | Alternative stable remote transport                                |
| Custom (planned)                    | User-provided trusted HTTPS forwarding                | Configured HTTPS                   | Explicit validation, no executable auto-run from remote inputs     |
| User-hosted relay (optional future) | User deploys Worker and Durable Object or other relay | Stable relay URL                   | Outbound device connection; quotas and threat model assessed first |

Direct tunnel is preferred over an obligatory central relay. Free plans and provider capabilities may change; verify official docs and quotas at implementation/release time. No free/unlimited SLA is promised.

### 5.2 Transport lifecycle requirements

Provider adapters implement prepare/start/health/stop with cancellation, bounded startup, structured diagnostics and an instance-generation ID. Keep the service bound to loopback. Ensure endpoint URL and scheme are validated and health checks prove the current gateway's identity, not merely any HTTP 401. Handle provider errors, 429 and Retry-After without aggressive retry loops. For stable reconnect, revoke or explicitly rebind credentials to the verified endpoint; stop old generations before accepting new calls. Temporary URL changes require client reconfiguration.

Install third-party binaries only after consent. Use official release sources, verify platform/architecture, expected size and published digest, use safe temporary paths and atomic placement, and verify executable version. Do not auto-install if integrity metadata is unavailable. Never store provider credentials in tracked files or expose them through tooling. Reuse existing provider login or SecretStorage for explicit future token workflows.

### 5.3 Authentication

Current: 32-byte random credentials, stored as SHA-256 digests in local memory; default eight-hour expiry. Each credential is either a bearer token used in an `Authorization` header or a direct token accepted only on the exact `/mcp?access_token=...` modern route. Credentials are created from one local agent form with explicit workspace grants, preset, lifetime and, for URL mode, a secrecy acknowledgment. Bearer and direct credentials are separate channels and cannot be mixed. Credentials are invalidated on disconnect.

Target: keep the two-channel model simple and auditable. Validate exact routes, reject mixed or duplicate credentials, preserve expiry/revocation/pause, and test with real clients that preserve query parameters. Do not add an unauthenticated fallback. Prefer header bearer credentials where the client supports them; document the URL logging risk.

## 6. Authorization and privacy

### 6.1 Baseline policy

Effective decision is the most restrictive enforced boundary: workspace/global prohibition, group block, per-operation override, then mandatory approval. Current groups: read, edit, delete, execute, gitWrite, external. The current Autonomous preset records gitWrite=allow, but mandatory approval makes actual Git commit behavior Ask; rename or differentiate this preset rather than implying unrestricted autonomy.

| Effective access  | Observer | Developer | Autonomous (current) |
| ----------------- | -------- | --------- | -------------------- |
| Native reads      | Allow    | Allow     | Allow                |
| Scoped edits      | Block    | Allow     | Allow                |
| Delete            | Block    | Ask       | Ask                  |
| Arbitrary command | Block    | Ask       | Ask                  |
| Git commit        | Block    | Ask       | Ask                  |
| External actions  | Block    | Ask       | Ask                  |

Future permission model separates workspace roots, operation groups, individual operations, paths, command patterns, network destinations, data sensitivity, approval lifetime and resource budgets. Hard blocks cannot be weakened by an operation override. A group Ask should be tighten-only by default unless the user explicitly configures a narrower Allow and the operation supports it. Agent-supplied labels or instructions never change policy.

### 6.2 Threat model and mitigations

| Threat                                    | Required mitigation                                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unauthenticated endpoint access           | Every tool request requires current credential; no public tool listing leakage                                                                               |
| OAuth malicious registration / callback   | Not applicable; OAuth routes are not implemented                                                                                                             |
| Direct URL or bearer token theft          | Short expiry, local ephemeral digests, revocation, pause, no-store/no-referrer responses, redacted diagnostics; URL mode carries an explicit logging warning |
| Path traversal or filesystem alias escape | Canonical roots, segment validation, linked-file/reparse handling, handle-based checks where available, fail closed                                          |
| Race with another editor/process          | Version hashes, dirty-editor checks, serialized target writes, atomic replacement, conflict reporting                                                        |
| Secret disclosure in normal files/output  | Block sensitive locations, content filtering, explicit sensitive scopes, safe output limits; no promise of perfect redaction                                 |
| Shell or Git bypass                       | Explicit unsafe-execution consent; scoped structured native operations; actual OS isolation before claiming restricted shell                                 |
| Malicious repo configuration              | Guard Git external diff/textconv, fsmonitor, hooks, filters, credentials, worktrees and parent repo resolution; test each path                               |
| Cross-agent leakage                       | Session-scoped jobs, result handles, approvals and permission versions; revoke/clear on change                                                               |
| Prompt injection in files or tool output  | Treat workspace content as untrusted data; policy enforced independently of model instructions                                                               |
| Resource exhaustion                       | Size caps, per-agent/global rate limits, bounded concurrency, queue timeouts, cleanup and cancellation                                                       |
| Tunnel misrouting                         | Instance-specific health proof, HTTPS validation, stale generation rejection                                                                                 |
| Supply chain                              | Pinned lockfile, verified third-party binary sources, audit, review, signed distribution                                                                     |
| Webview injection                         | Nonce CSP, escaped content, strict message validation, no arbitrary remote scripts                                                                           |
| Unsafe settings from workspace            | Trust review, machine-scoped binary path settings, no silent override from project configuration                                                             |

A remote agent can receive real source data and tool outputs. Tunnel providers may terminate TLS and process traffic. DevBridge does not collect telemetry by design, but this does not remove VS Code's or external clients' own policies. Native path checks are not an OS sandbox; command execution, Git filters/hooks and language providers can exceed workspace boundaries. Do not market the product as a hardened isolation boundary until demonstrated.

### 6.3 Data lifecycle

| Data                  | Baseline storage                                       | Target retention/control                                                       |
| --------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Access tokens         | Hashes in memory; raw credential copied or issued once | Expiry, revoke, disconnect; no logs                                            |
| Provider preferences  | VS Code workspace state/settings                       | Nonsecret only; secrets via OS-backed SecretStorage if added                   |
| Project notes         | VS Code workspace state                                | User-editable, clearable, scoped, no secrets                                   |
| Paged results         | Memory, five-minute logical expiry                     | Owner-bound, bounded, swept; purge on permission/session changes               |
| Job output            | Bounded memory                                         | Owner-bound; expire and purge on revoke/disconnect; avoid raw secret retention |
| Audit                 | Local VS Code output channel                           | Optional local metadata-only journal, clear/export, configurable retention     |
| Checkpoints (planned) | Private local storage                                  | User-selectable retention, explicit recovery, no cloud backup                  |

## 7. Compact MCP contract

### 7.1 Public tools (stable names)

| Tool     | Responsibility                                     | Risk posture               |
| -------- | -------------------------------------------------- | -------------------------- |
| context  | Workspace and shared project context               | Read                       |
| discover | Search permitted operations and fetch exact schema | Read                       |
| read     | Files, directory lists and result continuation     | Read                       |
| search   | Project content and symbol search                  | Read                       |
| edit     | Scoped file or project-note mutation               | Write                      |
| run      | Approved command/build/task execution              | Potential external effects |
| process  | Inspect/cancel owned jobs                          | Mixed                      |
| inspect  | Specialized editor/Git inspection                  | Read                       |
| action   | Specialized state-changing operations              | Mixed/high risk            |

All except discover accept `operation` and `args`; discover accepts `query`, `operation`, and `offset`. Baseline generic schema uses an object with unknown properties for args, followed by strict operation-specific validation. Use descriptions and MCP annotations as client guidance, never as enforcement. Metadata should be conservative for mixed operations. Stable public names reduce tool churn.

### 7.2 Exact baseline operation catalog

| Operation          | Public tool | Group                         |
| ------------------ | ----------- | ----------------------------- |
| workspace.info     | context     | read                          |
| project.get        | context     | read                          |
| project.update     | edit        | edit                          |
| result.read        | read        | read                          |
| file.list          | read        | read                          |
| file.read          | read        | read                          |
| file.readMany      | read        | read                          |
| file.search        | search      | read                          |
| file.replace       | edit        | edit                          |
| file.replaceMany   | edit        | edit                          |
| file.create        | edit        | edit                          |
| directory.create   | edit        | edit                          |
| file.delete        | action      | delete                        |
| command.run        | run         | execute (mandatory approval)  |
| job.list           | process     | execute                       |
| job.output         | process     | execute                       |
| job.stop           | process     | execute                       |
| editor.diagnostics | inspect     | read                          |
| code.symbols       | inspect     | read                          |
| code.definition    | inspect     | read                          |
| code.references    | inspect     | read                          |
| code.hover         | inspect     | read                          |
| git.status         | inspect     | read                          |
| git.log            | inspect     | read                          |
| git.diff           | inspect     | read                          |
| git.commit         | action      | gitWrite (mandatory approval) |
| git.push           | action      | external (mandatory approval) |

Only operations whose host providers are available should be registered. No capability may be advertised as available based only on an installation plan.

### 7.3 Registry design (target)

A typed operation descriptor is the source of truth for id, category, compact description, input/output schema, permission group, risk, prerequisites, scope resolver, execution handler, redaction strategy, timeout and idempotency characteristics. Generate discovery, human docs, effective permissions and optional native tool definitions from that descriptor. Reject duplicate IDs at startup. Validate output schemas where useful. Prefer short descriptions and stable operation IDs; never embed the whole catalog in a single union or enum.

Compact mode is default. Future Standard and Full modes may expose selected operations as individual MCP tools for clients that need strict schemas or distinct tool controls; they must share identical policy and handlers. Do not rely on clients supporting dynamic tools/list_changed until tested.

### 7.4 Examples

```json
{ "operation": "file.read", "args": { "path": "src/server.ts", "start": 1, "count": 40 } }
```

Discover exact schema before invoking unfamiliar operations:

```json
{ "operation": "file.replaceMany" }
```

Large response continuation:

```json
{ "operation": "result.read", "args": { "id": "<resultId returned by server>", "offset": 0 } }
```

The angle-bracket value is an explanatory reference, not a real ID; use the actual returned ID and nextOffset.

Current result envelopes contain resultId, encoding, offset, nextOffset, totalChars, partial and text. A client can concatenate complete json-text pages. If partial is true, retained text was capped and may not reconstruct the original JSON; use a narrower source query. Future envelope should add explicit protocol version, request ID, retryable error codes and safe recovery hints without unnecessary text.

### 7.5 Baseline resource limits

| Resource                | Existing behavior                                       |
| ----------------------- | ------------------------------------------------------- |
| MCP request body        | 512,000 bytes                                           |
| Concurrent MCP requests | 8                                                       |
| File reads              | Up to 2,000,000 bytes and 500 lines per call            |
| Parallel file reads     | Up to 8 files, 200 lines each                           |
| Search                  | Literal, bounded by scanned files, time and match limit |
| Default tool output     | 12,000 characters, not tokens                           |
| Stored continuation     | 500,000 chars/item, 4,000,000 total chars, 100 items    |
| Continuation lifetime   | Five minutes (logical expiration on access/sweep)       |
| Concurrent jobs         | 4                                                       |
| Job output buffer       | 100,000 characters; 8,000-character output segment      |
| Token expiry            | Eight hours by default                                  |

Future limits should be validated independently of configuration UI and enforced before large allocations. Output budgets count actual serialized bytes and/or selected tokenizer tokens; character counts are not token estimates.

## 8. Capability expansion requirements

- Filesystem: tree with pagination, scoped glob, file metadata, batch read, multi-file patch transactions, copy/move with version checks, safe deletion and recovery. Respect ignores and configurable sensitive policies; never silently follow links.
- Search: optional ripgrep/VS Code search integration, incremental cache, ranked bounded results, deterministic paths and line references. Avoid mandatory embedding service.
- Code intelligence: definitions, references, symbols, hover, formatting, code actions, rename with preview, diagnostics filtering and VS Code tasks. Never expose arbitrary command IDs as a remote editor API.
- Git: structured branch, status, log, diff, show, stage/unstage, commit, push/pull, stash, branch/switch; preview mutations and protect remote/destructive actions. Validate repository root, worktree, arguments and configuration.
- Commands: executable + argv as default; explicit shell only with high-risk consent. Resolve approved executable identity, working directory, environment, timeout and process ownership. Use process-group/Job Object/container isolation as supported.
- Testing/builds: project detection, structured tasks, compiler diagnostics, test counts, output references and cancellation. Do not run installs or deploy automatically.
- Debugger: only supported debug sessions; start/stop/step, stack and variable inspection with sensitive data handling.
- Browser: optional Playwright or existing browser integration; only authorized browser context, bounded screenshots, DOM/console/network summaries; separate network permissions.
- Android: optional ADB detection, explicit device selection, emulator lifecycle, scoped logs/screenshots/build/install; block destructive device actions by default.
- Artifacts: local, explicitly authorized binary transfer using scoped handles, size/type/digest checks and expiration; no default cloud upload.
- Shared context: structured task notes, decisions, status and versioned handoff. No hidden cross-agent data sharing; only explicit authorized workspace notes.

## 9. Nonfunctional requirements and quality metrics

The numbers below are proposed release targets, not benchmark results.

| Metric                        | Proposed target / measurement                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Core exposed tools            | 9 in Compact mode                                                                                                |
| Initial metadata              | Under 1,500 tokens using a declared tokenizer, excluding client-added wrappers                                   |
| VSIX                          | Under 1 MiB for core; optional browser binaries not bundled                                                      |
| Idle incremental memory       | Under 50 MiB where feasible, measured vs. same VS Code host baseline                                             |
| Warm local registry discovery | p95 under 10 ms in representative workspace                                                                      |
| Warm local small file read    | p95 under 50 ms excluding network/model                                                                          |
| Result budget                 | Default about 2,000 tokens when tokenizer available; current chars limit retained as compatibility fallback      |
| Usability                     | First local connection in <= 3 main user actions after install/open; hosted clients may require additional steps |
| Reliability                   | No unauthorized handler execution in negative tests; no orphaned tracked processes after controlled stop tests   |
| Portability                   | Windows, Linux, macOS verified against declared minimum and current supported VS Code versions                   |

Record machine, OS, editor, Node runtime, versions, fixture size, cold/warm conditions, iterations and p50/p95. Compare real task completion and model-visible input/output against LocalBridge under equivalent scopes, not merely tool count. Require reproducible commands and raw measurements. Avoid fake performance scores.

## 10. Release and maintenance policy

Use semantic versioning. Keep README short and factual; this spec is the long-form product contract; PLAN.md is the execution backlog; SECURITY.md states current boundaries. Update documentation and tests with each operation. Maintain a changelog and migration notes as versions progress. CI uses locked dependencies, strict type checks, core tests, isolated host tests, security checks, packaging and platform matrices. Remote tests require explicit consent and synthetic fixtures; do not expose real workspaces in CI. Publish only under a verified publisher and repository, with the owner's authorization.

A release may be labeled local preview when remote gates fail. A remote-ready release requires demonstrated tunnel connectivity, client pairing, revocation, policy and error recovery. A production-stable release requires reviewed threat model, documented limitations, cross-platform compatibility and release gates from PLAN.md.

## 11. Definition of done for any capability

Real implementation; strict schema; registered permission and scope; bounded output; positive and negative tests; no secret leakage in fixtures; cancellation/timeout behavior where relevant; clear unsupported errors; UI integration if needed; user documentation; no dead code; no performance regressions outside agreed budgets. A roadmap item is not a completed capability.
