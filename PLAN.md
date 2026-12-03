# DevBridge — Complete Engineering & Release Plan

## Current roadmap checkpoint - v0.11.2

The older milestones below are historical planning records, not a current implementation checklist. Browser and desktop automation are implemented as optional managed sidecars; unified permissions, Activity refinements, scoped credentials and workspace routing are implemented. Current priorities are native macOS/Linux automation smoke tests, ongoing dependency security review, client compatibility validation and documentation/website synchronization. Do not treat historical browser-pack proposals as unimplemented current requirements. See [current product specification](PRODUCT_SPEC.md) and [automation internals](docs/automation-integration.md).

**Plan revision:** 1.0 · 2026-12-01
**Baseline:** v0.1.0, local main commit `40680ed`
**Product contract:** [PRODUCT_SPEC.md](PRODUCT_SPEC.md)
**Execution principle:** Complete and verify each increment before advertising it. This is a prioritized engineering backlog, not a claim that planned work is finished.

## v0.7.0 implementation checkpoint - Activity inspector

Redesigned control center subpages and forms. Implemented gateway-level trace capture, bounded redacted session payloads, on-demand expansion, filtering and local live process console with follow/stop. Retention and sensitive-data boundaries are documented; metadata-only mode is available. Dedicated tests cover actual MCP responses, failed calls, payload limits, redaction, job output and UI validation. Chromium fixture tests expansion and live logs; full installed webview and high-contrast review remain outstanding.

## v0.6.1 implementation checkpoint - Safe restart

Implemented awaited tunnel termination, a manual Restart Gateway workflow, Windows ngrok orphan reclamation using local nonsecret records and process identity checks, and bounded domain-conflict retry. No arbitrary process termination or takeover of live owners. Windows synthetic-process and lifecycle tests verify isolation. Live public-provider restart/reload remains to be verified by the user, and pre-0.6.1 processes are untracked.

## v0.6.0 implementation checkpoint - Control Center

Implemented tabbed responsive UI, connection stages and health monitoring, opt-in stable-endpoint recovery (three attempts), local structured activity, agent credential rotation, compact permission matrix, cancellable approval queue and live job controls. Core state, recovery, activity, approval and credential formatting helpers are separate modules; extension.ts still coordinates VS Code lifecycle and form workflows. Regression tests cover the previous v0.5.1 pending timeout/media fixes, regex isolation, recovery budget, rotation and approval queue. Chromium fixtures cover six views and narrow/wide layout. Hosted provider recovery, full actual webview approval click-through and cross-platform visual validation remain outstanding.

## v0.5.0 implementation checkpoint — credential-only connect

Removed OAuth end to end: no discovery, registration, authorization or token endpoints, and `src/oauth.ts`, `express` and the OAuth SDK handlers are gone. One **Connect agent** form creates either a connection URL token or a bearer credential, with root grants, preset, expiry and URL secrecy acknowledgment. Direct and bearer credentials remain separate channels. Local direct JSON/SSE SDK tests cover discovery, scope, denied writes, expiry, pause/revoke, malformed queries and mixed auth rejection. Remaining: live hosted client interoperability with query preservation and real provider verification.

## v0.4.1 implementation checkpoint — Simple Connect

Implemented explicit opt-in direct URL credentials with a sidebar creation form for root grants, preset, expiry and user acknowledgment. Nine public tools unchanged; no new dependencies. Local direct JSON/SSE SDK tests cover discovery, scope, denied writes, expiry, pause/revoke, malformed queries and mixed auth rejection. URL credentials are a compatibility option with external logging risks.

## v0.4.0 implementation checkpoint — provider onboarding

- Implemented secure ngrok setup in the sidebar: password input, dashboard link, SecretStorage, saved/replace/remove and connect-after-save.
- Managed credential is injected only into the ngrok subprocess environment; token-free private configuration disables local web UI/remote management; inspection disabled.
- Implemented explicit Windows Microsoft Store installation via winget when missing, official installation links on other platforms; no installation performed on the existing Windows machine.
- Classified provider auth, quota, provisioning 429, binary, configuration, routing and network errors. No automatic provisioning retry or provider switching.
- Added regression tests for credentials, environment, error sanitization and conditional UI forms. All 27 local automated tests passed. Installed ngrok validated the managed configuration syntax.
- Remaining: live ngrok with user's token, actual remote client/browser behavior, clean-system installer test, supported POSIX tests, public Quick Tunnel/Named Tunnel verification. Worker + Durable Object relay remains M9 and is not exposed as an implemented provider.

## v0.3.0 implementation checkpoint — Integrated Control Center

Implemented the M3 UI migration without changing the nine-tool MCP contract or adding runtime dependencies.

- Connection provider cards and conditional settings; save then Connect, with explicit remote consent.
- Shared sidebar form engine, typed message validation, request IDs, cancellation and inline validation.
- New-agent permission presets and grouped rules; searchable individual-operation rule editor.
- Agent, workspace and window pairing workflows; one-form clipboard-only manual credential creation.
- Project notes, activity and local settings, inline connection status and errors.
- Exact approval review in sidebar, short native security fallback when hidden, OS folder picker retained.
- Separate UI bundle and stylesheet, theme variables and incremental activity updates.

Verification: 23 automated tests and real Windows Extension Host smoke passed. Remaining M3 acceptance: complete visual/keyboard review in narrow and wide sidebar layouts; automated click-through testing of every management screen and approval flow; interactive two-window UI test; accessibility/high-contrast review; public-provider error and pairing UX. A host smoke test alone is not proof of visual quality.

## v0.2.0 implementation checkpoint

The concurrency, multi-workspace and SSE architecture increment has been implemented. The older v0.1.0 tracker below is historical. These changes advance M1/M2/M3/M4/M6/M7 but do not complete every underlying milestone.

| Task | State | Evidence |
| --- | --- | --- |
| V2.01 Modern JSON/SSE transport | Implemented, local-tested | Independent SDK clients, actual initialize media type and progress |
| V2.02 Legacy SSE compatibility | Implemented, local-tested | Manual bearer GET and POST; cross-agent session rejection |
| V2.03 Provider auto probe/fallback | Implemented | Actual local initialize probe; public-provider streaming unverified |
| V2.04 Request scheduling | Implemented, tested | Bounded queue, per-agent/global caps, fair owner rotation, cancellation |
| V2.05 File/Git mutation locking | Implemented, partial verification | Same-file stale writer rejected; repository/linked-worktree edge cases need further tests |
| V2.06 Multiple roots and workspace discovery | Implemented, tested | Explicit top-level workspace ID, isolated root grants, stale generation rejection |
| V2.07 Dynamic local folder access | Implemented, tested at registry level | Explicit user consent, mandatory file-write approval, no unavailable editor tools |
| V2.08 Multiple independent VS Code windows | Implemented, Windows IPC fixture tested | Mutual local pairing, editor RPC, peer removal and revocation; interactive two-window UX pending |
| V2.09 Agent controls | Implemented | Workspace-specific permissions, pause/resume/revoke; real UI interaction tests pending |
| V2.10 Lifecycle and health | Improved, partially verified | Cancel startup, endpoint identity and transport probe, owner/peer cleanup; race review continues |
| V2.11 STDIO / modern resumability | Open | Optional, only implement when a real client requires it |

### Next acceptance work for this increment

- [ ] V2.12 Run an interactive two-window Extension Host scenario: owner connects, secondary pastes code, both approve, explicit per-agent grant, actual language-provider lookup in the peer, dirty-buffer rejection, peer leave and owner shutdown.
- [ ] V2.13 Run equivalent named-pipe/Unix-socket and multi-root tests on supported Windows, Linux and macOS configurations. Include invalid pairing, expiry, concurrent join, disconnect while awaiting approval, socket cleanup and root overlap.
- [ ] V2.14 Verify a real named tunnel/ngrok with modern SSE and connection URLs; verify Quick Tunnel JSON when provisioning permits. Keep legacy mode disabled when provider streaming fails. Test at least one actual target hosted AI client.
- [ ] V2.15 Review stale operation/approval generations and all asynchronous mutation boundaries, resource exhaustion, per-repository/worktree locks, external process cancellation, output/redaction retention and policy changes while work is queued. No claims of OS sandboxing.
- [ ] V2.16 Benchmark simultaneous agents/roots (p50/p95, queue latency, cancellation, memory, metadata size and end-to-end token cost). Preset capacities are configured limits, not measured throughput.
- [ ] V2.17 Polish native multi-root and pairing UX, accessible focus/keyboard behavior, clear owner/peer labels and connection status. Add integration tests for UI selection and per-root permissions.
- [ ] V2.18 Preserve no-dependency-growth baseline; record final VSIX size, CI/host tests and known limitations before release.

The core v0.2.0 release is still a locally tested preview; the larger M1 security and M2 public-client release gates remain.

## 1. Objectives and success conditions

Deliver a lightweight, privacy-first VS Code MCP extension that requires no mandatory paid infrastructure, provides a simple connection experience and gives users precise control of remote agent access. Preserve a nine-tool compact interface while expanding real operations through a typed registry. Build for Windows first, then verify Linux and macOS. Do not introduce a mandatory relay, database, framework or new runtime without clear justification.

The next release must prioritize verified remote access and security over adding dozens of capabilities. The long-term release must demonstrate safe local development workflows, repeatable performance, user-controlled authorization and compatibility with supported MCP clients.

## 2. Baseline and progress tracker

Legend: **DONE** = implemented and listed evidence exists; **PARTIAL** = implementation exists but release acceptance is incomplete; **OPEN** = planned; **BLOCKED** = external dependency prevents verification.

| ID | Baseline item | Status | Evidence / outstanding |
| --- | --- | --- | --- |
| B01 | TypeScript extension and esbuild bundle | DONE | Local typecheck/build/package passed |
| B02 | Nine public MCP tools and registry | DONE | SDK integration test asserts nine |
| B03 | Workspace filesystem and versioned edits | PARTIAL | Positive/core negative tests; adversarial review remains |
| B04 | Presets, group and operation permissions | PARTIAL | Policy tests; effective preset and approval UX improvements remain |
| B05 | Manual bearer and direct URL credentials | PARTIAL | Local protocol tests passed; external clients not verified |
| B06 | Localhost and VS Code host | DONE | Windows 1.148.0 smoke test passed |
| B07 | Cloudflare verified installer | DONE on Windows | Official binary checksum/download/version passed; other platforms pending |
| B08 | Public Quick Tunnel | BLOCKED | Live test failed; final provider response HTTP 429 |
| B09 | ngrok and Named Tunnel | PARTIAL | Adapters present; live testing required |
| B10 | Git and language intelligence | PARTIAL | Handlers present; operation-specific E2E remains |
| B11 | Owned jobs and result paging | PARTIAL | Core tests pass; cleanup/cancellation hardening remains |
| B12 | CI and packaging | PARTIAL | CI configured; local VSIX generated; remote matrix not run |
| B13 | README, security and plan | DONE for baseline | Living documents, update each release |
| B14 | Browser, debugger, Android, relay | OPEN | Not registered; no placeholders |

Baseline measurements: 27 internal operations, 9 public tools, 505,001-byte VSIX, 10 core tests passed, Windows host smoke test passed, production dependency audit reported zero known vulnerabilities at verification time. Working tree was clean at the start of this documentation change.

## 3. Roadmap and dependencies

| Milestone | Outcome | Priority | Depends on |
| --- | --- | --- | --- |
| M0 | Reproducible baseline and design cleanup | P0 | Existing code |
| M1 | Security and lifecycle hardening | P0 | M0 |
| M2 | Verified transport and client interoperability | P0 | M1 security gates |
| M3 | Simple polished UX and permissions | P0/P1 | M1/M2 interfaces |
| M4 | Reliable core filesystem and editing | P1 | M1 |
| M5 | Git, commands, tasks and build/test parity | P1 | M1/M4 |
| M6 | Context and performance optimization | P1 | Stable registry, M4/M5 |
| M7 | Native editor intelligence and agent handoffs | P1 | M1/M4 |
| M8 | Optional debugging, browser, Android and artifacts | P2 | M1/M5/M6 |
| M9 | Optional user-hosted remote relay | P2 | M2 and separate threat review |
| M10 | Platform certification and distribution | P0 release gate | M1–M7; only advertise completed optional modules |

M1–M3 may overlap in design, but a public remote-ready release must not bypass M1. Work may be parallelized only when modules and test fixtures are independent. Each phase ends with a reviewable commit and updated status, not a large untested rewrite.

## 4. M0 — Baseline, modularity and development workflow

Goal: make the current foundation reproducible and easier to extend without increasing runtime complexity.

- [ ] M0.01 Record the baseline commit, runtime versions, lockfile, test results, bundle size and platform in a versioned verification note. Use actual command output, not assumptions.
- [ ] M0.02 Run fresh npm ci, npm run check, npm test, npm run build and npm run package on Windows. Record exact failures and warnings. Inspect packaged contents, ensure source secrets/dev fixtures/node_modules are excluded.
- [ ] M0.03 Add formatting/lint rules appropriate to the project. Prefer a lightweight toolchain; decide after measuring dev dependency impact. Format readable code rather than optimizing source line count.
- [ ] M0.04 Extract controller responsibilities into connection lifecycle, agent/session management, UI rendering and local approvals as their responsibilities grow. Keep current behavior and tests while refactoring. Use small typed interfaces and dependency injection.
- [ ] M0.05 Split registry into core registry and domain registration functions (files, Git, jobs, editor, context). Remove duplicated schema and permission logic; reject duplicate IDs.
- [ ] M0.06 Separate production source, unit/protocol tests, real host tests, optional remote smoke tests and fixtures. Ensure all tests isolate temp workspaces, close servers and stop children in finally blocks.
- [ ] M0.07 Validate extension manifest minimum version against runtime APIs used (including AbortSignal helpers). Test the actual minimum supported editor, or raise the declared version with a documented reason.
- [ ] M0.08 Add release checklist, changelog and contributor guidance. Keep repository URL/publisher unset until the owner's real identities are verified.

Acceptance: clean locked install; reproducible build; existing 10 tests and host smoke pass; no behavioral regressions; module boundaries documented; no placeholder service layers or speculative dependencies.

## 5. M1 — Security, privacy and lifecycle hardening (highest priority)

### M1-A: Connection state and cancellation

- [ ] M1.01 Implement an explicit state machine (Offline, Preparing, AwaitingConsent, Connecting, Verifying, Ready, Reconnecting, Paused, Stopping, Error) with a generation ID and AbortController. Prevent double start, late callbacks and stale tunnel events from mutating a new session.
- [ ] M1.02 Keep Disconnect/Cancel available while starting, downloading, verifying or waiting for approval. Abort downloads/probes and clean up partial setup.
- [ ] M1.03 Bind all authenticated operations, result references, jobs and pending approvals to active workspace/session generation. Revalidate immediately before side effects, including asynchronous path validation.
- [ ] M1.04 Define pause versus disconnect: pause rejects new calls and cancels or explicitly handles in-flight work; disconnect revokes credentials and clears results/jobs/pending approvals. Restart must not resurrect an old token without explicit supported rebinding.
- [ ] M1.05 Handle workspace folder change, extension deactivation, trust loss, provider exit and editor shutdown. Ensure cleanup is idempotent.

Acceptance: simulated double-click, disconnect-during-start, tunnel-exit, stale callback, expired token and workspace-switch tests demonstrate no old session becomes active.

### M1-B: Permission engine and approval integrity

- [ ] M1.06 Formalize policy precedence: immutable hard deny > global/workspace restrictions > agent group > per-operation scope > mandatory approval. Define whether group Ask can be narrowed to Allow; defaults must not silently weaken a block.
- [ ] M1.07 Introduce typed risk categories (read, write, delete, execute, external, sensitive, system). Associate each operation with scope resolver, risk, mandatory approval and output sensitivity.
- [ ] M1.08 Add per-agent root and path scopes; allow/deny glob rules with normalized matching; fail closed on invalid rules. Protect special directories and user-selected secret paths.
- [ ] M1.09 Bind approvals to normalized exact arguments, agent/session, workspace generation, policy version and deadline. Reject changes while waiting. Avoid stale approval execution and unsafe retries.
- [ ] M1.10 Replace generic approval strings with operation-specific reviews. Show actual commands, file diffs and external destinations in a local secure review surface. Do not persist raw arguments. Redaction must not hide the actual local action from the approving user.
- [ ] M1.11 Implement a bounded approval queue, explicit cancel/deny, timeout, and optional narrow allow-for-session rules for eligible operations. Do not allow arbitrary executable approval to cover unrelated arguments.
- [ ] M1.12 Recheck permission on job controls and cached result continuation. Clear retained data and cancel eligible active work when policies tighten. Define retrieval for jobs started through external rather than execute permission.
- [ ] M1.13 Ensure nested batch actions, code edits and specialized operations use the same policy pipeline. No unrestricted generic dispatcher or raw editor command ID.

Acceptance: table-driven tests for every group/preset/override combination; malicious operation category mismatches; nested calls; expired/revoked credentials; approval argument mutation; concurrent policy changes; no unauthorized handler invocation.

### M1-C: Filesystem, Git and editor boundaries

- [ ] M1.14 Audit canonicalization on Windows, Linux and macOS: absolute paths, mixed separators, traversal, UNC/device/ADS paths, case aliases, trailing dots/spaces, short names, junctions, symlinks, hardlinks and nonregular files.
- [ ] M1.15 Validate root/path identity as close to use as possible; use safe open flags and handle checks where supported; serialize writes per target; recheck after awaits. Document residual filesystem races and OS limitations.
- [ ] M1.16 Revalidate dirty-editor state, content hash and encoding before applying edits. Reject binary/invalid text or unsupported encoding instead of corrupting data.
- [ ] M1.17 Review Git root/worktree resolution, external diff/textconv, filters, fsmonitor, hooks, credential helpers and config. Treat Git read actions that can execute code as elevated risk or disable such behavior safely; test in synthetic repos.
- [ ] M1.18 Validate VS Code provider outputs, including symbol locations, references and diagnostic paths. Do not expose out-of-scope file content or arbitrary provider commands. Recognize that installed extensions/language servers are part of the trusted local environment.
- [ ] M1.19 Machine-specific executable settings must not be silently controlled by repository settings. Validate provider executable paths; require user confirmation for nonstandard binaries.

Acceptance: adversarial fixture suite passes on supported OSes; no access outside authorized root through native file API in tests; no unsupported claims of race-free isolation; restricted modes do not run arbitrary code through Git/editor shortcuts.

### M1-D: Execution containment and secret handling

- [ ] M1.20 Keep arbitrary command execution explicitly unsandboxed and mandatory approval by default. Separate trusted structured native actions from unrestricted executable/argv.
- [ ] M1.21 Improve process-tree ownership and termination: process groups on POSIX; assess Windows Job Objects or appropriate native helper. Handle timeouts, spawn errors, child exits, PID reuse, cancellation and completed-job retention. Avoid broad process-name kills.
- [ ] M1.22 Minimize inherited environment for restricted commands where practical. Never expose environment dumps or credentials through dedicated APIs. Do not falsely claim environment isolation for unrestricted OS-user execution.
- [ ] M1.23 Design an optional OS-enforced restricted execution backend. Evaluate user-selected containers, restricted OS accounts, mounts, networking, and platform-specific sandbox facilities. Require explicit opt-in and capability detection. Fail closed when sandbox cannot be provided; do not substitute regex command filters.
- [ ] M1.24 Centralize secret filtering before serialization, persistence and pagination. Handle escaped values, multi-line keys, nested structures and chunk boundaries; keep original raw logs only when explicitly needed locally with bounded retention. Add high-entropy/known-format detection only if false positives are manageable.
- [ ] M1.25 Ensure result/job output expiry purges stored data and owner-scoped IDs are not reusable. Clear sensitive buffers on revoke where possible. Avoid returning raw exception stack traces to clients.
- [ ] M1.26 Build optional metadata-only audit journal under private extension storage. Configurable retention, maximum size, rotation, clear/export; no raw content, arguments or secrets. Audit failure should not silently change authorization; report local logging failure.

Acceptance: process isolation claims limited to actual backend; synthetic process-tree tests show expected cancellation behavior; redaction tests use synthetic secrets; no raw secrets in audit, cached result or exception fixtures; documented limitations remain accurate.

### M1-E: HTTP authentication attack surface

- [ ] M1.27 Review loopback binding, Host/Origin handling, reverse tunnel headers, request body and header limits, HTTP method handling, CORS and content types. Reject unexpected origins and host routing without blocking supported clients. Do not trust arbitrary forwarding headers.
- [ ] M1.28 Add per-agent and global rate/concurrency budgets, request cancellation, approval deadlines, bounded registration/code stores and connection timeouts. Separate authentication abuse limits from authorized tool workloads.
- [ ] M1.29 Bind public endpoint health proof to this gateway instance via a short-lived nonsecret challenge or authenticated test with an internal credential; avoid generic 401 false positives. Validate HTTPS origin and do not forward credentials across redirects.
- [ ] M1.30 Audit bearer and direct URL credential handling: exact route parsing, mixed/duplicate credential rejection, query stripping, expiry, pause/revoke, channel isolation and response headers. Confirm no OAuth or discovery endpoint is served.
- [ ] M1.31 Review local window-pairing abuse (racing a one-use code, unexpected peers, modal spam). Require explicit consent in both windows, rate-limit pending requests, expire unused codes and revoke roots on disconnect.
- [ ] M1.32 Add security regression tests and update SECURITY.md. Perform independent review before marking remote-ready.

**M1 gate:** All P0 attack paths addressed or blocked with clear rationale; authentication/authorization regression suite passes; no silent remote activation, no uncontrolled fallback; state-machine cleanup tests pass. Severe unresolved vulnerabilities block public release. OS sandboxing may remain an explicitly unsupported optional mode, not a hidden requirement to be falsely marked complete.

## 6. M2 — Remote connection and client compatibility

### M2-A: Transport adapter contract

- [ ] M2.01 Extract typed provider adapters with prepare, start, verify, stop, status and cancellation. Use shared process lifecycle helpers. Track startup deadline and provider-specific errors.
- [ ] M2.02 Localhost: port collision handling, configured fixed port, ephemeral port, loopback-only check, copy endpoint and disconnect.
- [ ] M2.03 Cloudflare installer: verify official release asset naming and digests on each supported platform. Test Windows executable, Linux binary and macOS archive path; safe extraction, cleanup and cached version reuse. Require consent; document offline/manual installation.
- [ ] M2.04 Quick Tunnel: verify registered tunnel plus gateway identity; support HTTP/2 fallback explicitly; handle 429/Retry-After and transient failures without request storms. Do not rely on SSE. Test against synthetic workspace only.
- [ ] M2.05 Named Tunnel: document account/DNS/ingress prerequisites, stable hostname and fixed port. Support user-managed cloudflared configuration without exposing credentials. Validate the endpoint routes to current instance.
- [ ] M2.06 ngrok: detect CLI and supported configuration; use official login or existing authentication, support assigned domain where available, parse readiness robustly, handle occupied domain/agent-session limits. No silent reuse of a different process's tunnel.
- [ ] M2.07 Custom forwarding (optional): allow explicit user-configured HTTPS endpoint and local listener; verify ownership/routing, no arbitrary remote executable strings.
- [ ] M2.08 Reconnect: use bounded backoff with jitter only for user-enabled stable connections. No aggressive Quick Tunnel provisioning retries. Surface changing endpoint and require re-pairing when audience changes. Stop retries when user disconnects.

### M2-B: Client compatibility

- [ ] M2.09 Validate current official MCP specification and SDK behavior at implementation time; keep versioned compatibility notes. Reuse SDK transport handlers rather than custom protocol code.
- [ ] M2.10 Test direct URL and bearer authentication, query preservation, malformed/mixed credential rejection and actual tools/list/tools/call from an independent SDK client across a live verified tunnel.
- [ ] M2.11 Test ChatGPT custom remote MCP connection using eligible account and supported setup flow. Verify consent, tool list, safe read, denied mutation, approved mutation in fixture, revocation. Do not claim compatibility based on local SDK tests.
- [ ] M2.12 Test Claude remote connector and manual-token modes where supported; repeat the same contract. Test other target clients (Gemini, Codex, VS Code MCP clients) only via documented supported interfaces.
- [ ] M2.13 Evaluate whether sessionful transport, SSE, token-in-URL compatibility or additional credential lifetimes are actually required. Implement only verified needs, with tests. Do not weaken authentication to accommodate a client.
- [ ] M2.14 Provide client-specific copy/config actions with validated formats, no tokens in URLs, warnings when copying credentials and instructions for expiry/reconnect. Avoid promising one-click installation when client requires manual steps.

| Test scenario | Local SDK | Quick Tunnel | Named Tunnel | ngrok | Hosted AI client |
| --- | --- | --- | --- | --- | --- |
| Endpoint identity / health | Required | Required | Required | Required | Required |
| Direct URL and bearer authentication | Required | Required | Required | Required | Where supported |
| Safe read and discovery | Required | Required | Required | Required | Required |
| Blocked operation | Required | Required | Required | Required | Required |
| Approved mutation (fixture) | Required | Required | Required | Required | Required |
| Revocation and expiry | Required | Required | Required | Required | Required |
| Disconnect and stale endpoint | Required | Required | Required | Required | Required |

**M2 gate:** At least one actual remote provider and one intended external client pass the full documented flow before labeling remote-ready. Unverified providers remain marked experimental. Cloudflare 429 is a known external blocker; test later only with consent or select another provider. Never report a successful remote test without a real authenticated request.

## 7. M3 — Native UI, permissions and user control

- [ ] M3.01 Split webview rendering and event state from business logic. Use small state updates rather than replacing the entire DOM on activity events. Maintain keyboard focus and scroll. Validate message schema and reject unknown actions.
- [ ] M3.02 Build compact sidebar based on the LocalBridge reference: header/status, workspace, provider/preset, endpoint, primary connection action, permissions/agents/settings/activity, disconnect. Use theme variables and native controls.
- [ ] M3.03 Implement guided first-run connection setup with explanatory provider cards, prerequisite detection, clear consent, cancellable progress and actionable errors.
- [ ] M3.04 Add Connect & Copy / Pair / Manual token flows, saved nonsecret connection preferences, clear credential expiry and pairing countdown. Restore clipboard only in tests, never silently overwrite during ordinary operation unless user initiated copy.
- [ ] M3.05 Provide preset cards with effective permission summaries. Fix Developer/Autonomous distinction; either define safe differences (e.g. approved structured tasks) or rename/remove redundant preset. No hidden command escalation.
- [ ] M3.06 Build individual-operation permission view with category/search/filter, Allow/Ask/Block/Inherit, effective decision and hard-guard explanation. Support save/reset and nonsecret import/export.
- [ ] M3.07 Agent management: named credential list, scopes, expiry, pending jobs/approvals, pause/resume, revoke, clear results and emergency disconnect all. Clearly distinguish active credentials from connected client sockets.
- [ ] M3.08 Approval review UI: exact action details, diff preview, local-only arguments, risk explanation, allow once/deny/cancel. Add time-limited eligible approvals after M1 policy gate.
- [ ] M3.09 Activity panel: recent events, filter by agent/outcome, local output/audit log, clear/export, pending approval indication; no fabricated usage metrics.
- [ ] M3.10 Settings: organize General, Connections, Privacy, Permissions, Agents, Performance, Advanced. Sensible defaults; machine-scope executable config; user-controlled storage/retention.
- [ ] M3.11 Accessibility: keyboard-only flows, focus, screen-reader labels, contrast, light/dark/high-contrast themes, sidebar widths, no color-only meaning. Manual visual review and host tests.
- [ ] M3.12 Add native status bar action only if useful; no clutter. Consider notification suppression for repetitive noncritical events.

Acceptance: first local setup can be completed without Settings; remote prerequisite errors recover cleanly; permission changes show effective behavior; revoke/disconnect controls always reachable; UI test exercises real actions, not screenshot-only mockups.

## 8. M4 — Filesystem and editing quality

| ID | Capability | Design and acceptance |
| --- | --- | --- |
| M4.01 | file.tree / file.list improvements | Paginated deterministic entries, metadata, depth and entry limits, respect exclusions; test large directory and hidden paths |
| M4.02 | file.stat / file.readRange | Byte/line limits, encoding/EOL/hash; avoid allocating whole huge file; explicit unsupported binary |
| M4.03 | file.readMany | Shared total byte/output cap, bounded concurrency, per-file error, owner-scoped continuation |
| M4.04 | file.search | Respect gitignore and user exclusions, support literal/regex/glob only with bounded execution, use ripgrep if available with safe argv and path validation |
| M4.05 | file.replace / file.replaceMany | Preserve encoding/EOL/mode, unique match, optimistic version hash, atomic write, conflict reporting, dirty-buffer guard |
| M4.06 | edit.patch transaction | Validated multi-file changes, dry-run preview, expected hashes, journal, rollback on supported failure paths; no arbitrary shell patch |
| M4.07 | file.copy / file.move | Validate both paths and destination version/collision, no overwrite unless explicit approved option; protect links |
| M4.08 | directory.create / deletion | Bounded recursive creation if needed; deletion preview and explicit approval, no broad destructive recursive default |
| M4.09 | checkpoints | Local snapshot before eligible mutations, bounded retention and quota, version-aware restore, no rollback over unrelated edits |
| M4.10 | concurrency | Per-target write locks and deterministic ordering, detect competing agents/editor writes, release locks on failure |

Tests: stale hashes, zero/multiple matches, CRLF/LF/BOM, Unicode, binary, dirty editor, concurrent edits, link swaps, path escapes, disk full/write failure simulation, rollback partial failure, maximum payload, file creation races, permission denial. Validate on real Windows and POSIX filesystems.

Acceptance: reliable edits without lost updates in supported scenarios; no data corruption on validation failure; partial transactions explicitly reported; recovery never blindly overwrites newer user changes.

## 9. M5 — Git, terminal, processes, builds and tests

### M5-A: Git

- [ ] M5.01 Consolidate Git executable invocation, repository/worktree verification, safe environment and bounded output.
- [ ] M5.02 Structured read operations: status with staged/unstaged/untracked counts, branch, log with pagination, show, diff with explicit paths, staged diff; no arbitrary revision expression without validation.
- [ ] M5.03 Structured writes: stage/unstage explicit files, commit with proper preview and message, branch creation/switch, stash with clear effect. Ensure staged unrelated changes are not committed accidentally.
- [ ] M5.04 External Git operations: fetch/pull/push with explicit remote and branch, network permission, no hidden force push, credentials remain in system helpers. Conflict, non-fast-forward and missing upstream errors are actionable.
- [ ] M5.05 High-risk Git operations (reset/clean/rebase/force/merge) remain blocked or require dedicated preview and explicit consent; never expose generic destructive action casually.
- [ ] M5.06 Add synthetic repositories for branch, merge conflicts, untracked paths, worktrees, hooks/filters, nested repo roots, external diffs and staging isolation. External push tests use local bare fixture or explicitly authorized test remote.

### M5-B: Commands and jobs

- [ ] M5.07 Stable executable+argv contract; support Windows .cmd/.bat and shell syntax through explicit reviewed shell mode, not broken quote splitting. Test spaces, Unicode, empty args, exit codes, stderr and timeout.
- [ ] M5.08 Separate finite command result and long-running job. Return job ID quickly; output cursor, exit code, duration, state, truncation and cancellation semantics. No hidden background work after disconnect.
- [ ] M5.09 Add bounded stdin only where necessary and separately authorized; avoid sending credentials. Job output and controls must be owner-scoped and policy-aware.
- [ ] M5.10 Implement server-port discovery only for tracked processes or explicitly authorized local checks. Local HTTP testing must restrict destination to allowed loopback endpoints, reject redirects outside scope, cap response size and time.
- [ ] M5.11 Integrate native VS Code tasks and terminal workflows only through explicitly allowed tasks/commands; no unrestricted editor command execution.
- [ ] M5.12 Project detection and structured build/test adapters: npm/pnpm/yarn/bun, Cargo, Gradle, Maven, Python and .NET where installed. Detect manifest/scripts; let user/agent choose actual target; never install dependencies automatically. Start with common adapters, expand only after real tests.
- [ ] M5.13 Parse common diagnostics/test summaries from real output. Preserve actual exit code, failure lines and raw bounded log reference. Never infer success from a truncated log.

Acceptance: CLI works on Windows/Linux/macOS for supported executable types; owned jobs and cancellation pass; build/test results are accurate; Git commits and push destinations match approval; no unintended remote writes.

## 10. M6 — Tool metadata, context and speed

### M6-A: Public interface

- [ ] M6.01 Preserve exactly nine default public tools. Define typed operation descriptors once and generate catalog, discovery schemas, documentation and optional individual tool definitions.
- [ ] M6.02 Improve discover search and pagination: category, query, exact ID, cursor/offset, availability and effective permission. Return short descriptions by default; detailed schema only when requested. Avoid a giant enum/union.
- [ ] M6.03 Define stable response/error envelope with operation, request ID, status, data, retryable flag and continuation where needed. Use machine-readable errors (DENIED, NOT_FOUND, STALE_VERSION, UNSUPPORTED, TIMEOUT, CANCELLED, RATE_LIMITED, PARTIAL).
- [ ] M6.04 Consider Standard/Full visibility modes for clients requiring individual schemas; same handlers and authorization; verify actual clients honor list changes before relying on dynamic registration.
- [ ] M6.05 Validate metadata annotations and credential security metadata for mixed tools. Do not mislabel external-effect operations as read-only. Keep short descriptions in generated catalog.

### M6-B: Output management

- [ ] M6.06 Replace approximate char-only caps with measured serialized byte limits and optional tokenizer-based budgets; keep a deterministic compatibility fallback. Prevent output amplification via JSON escaping, repeated logs or batches.
- [ ] M6.07 Continuation protocol: owner/session/policy binding, explicit partial flag, safe offsets, valid JSON for complete results, bounded storage, time-based cleanup and revocation.
- [ ] M6.08 Add file version-aware reads and optional unchanged response/delta. Do not cache before authorization or share cached sensitive content between agents.
- [ ] M6.09 Parallel/batch reads and structured operation batching only after per-item permission checks, independent failure reporting, bounded concurrency and cancellation.
- [ ] M6.10 Optimize search with ripgrep or VS Code provider, incremental indexing and cache invalidation from file watchers. Respect ignored/sensitive paths. No network embedding or mandatory semantic-index service.

### M6-C: Benchmark harness

Fixtures: small (100 files), medium (1,000 files), large (10,000+ files), text-heavy build output, CRLF source, multi-agent parallel reads. Generate synthetic files, not the user's source.

Record: OS/CPU/RAM, VS Code/Node versions, SDK version, fixture size, transport, warm/cold state, iteration count, p50/p95 latency, bytes, tokenizer and token counts, CPU, RSS/heap deltas, package size and task success. Compare direct SDK, LocalBridge baseline if available and DevBridge Compact under equivalent functionality.

| Benchmark | Proposed acceptance target |
| --- | --- |
| Compact tools/list metadata | 9 tools; <1,500 tokens using named tokenizer |
| Cold/warm discovery | p95 warm <10 ms locally |
| Small scoped read | p95 warm <50 ms locally |
| Core VSIX size | <1 MiB, unless documented justified exception |
| Idle overhead | Target <50 MiB incremental memory, measure actual host baseline |
| Large output | Bounded default response; continuation reconstructs complete retained result |
| Repeated project task | Fewer model-visible metadata/output tokens and no correctness regression |
| Parallel load | Bounded concurrency, stable p95 and no starvation/authorization bypass |

All numerical targets are proposed, not achieved metrics. Report actual measurement and exceptions; do not optimize benchmark-only workloads. Measure end-to-end task completion including additional discovery calls, not just schema size.

## 11. M7 — VS Code intelligence and shared agent context

- [ ] M7.01 Test current diagnostics, symbols, definition, references and hover on actual language providers in fixture workspaces. Report unsupported provider explicitly.
- [ ] M7.02 Add document/ workspace symbol search, diagnostics filters and structured locations with line/column semantics. Scope results and redact provider text.
- [ ] M7.03 Implement rename preview and code-action/format operations using native WorkspaceEdit. Validate every changed URI, file operation and expected version; preview, authorize, apply atomically where supported. Reject arbitrary command-executing actions unless separately approved.
- [ ] M7.04 Expose scoped editor state (active file, cursor, selection, dirty status) only when authorized and inside workspace. Avoid leaking unrelated open documents.
- [ ] M7.05 Shared project context: structured summary, objective, active task, status, decisions, known issues, next steps, version and updated timestamp. Keep local, bounded, user-viewable/editable/clearable; separate notes from authoritative instructions.
- [ ] M7.06 Versioned agent handoffs and concurrent update conflict checks. Do not silently overwrite another agent's notes. No automatic cross-agent transfer of tokens or private tool results.

Acceptance: real language-provider integration tests, cross-workspace result filtering, versioned edits/notes, UI review for shared state. No fabricated code intelligence if the installed language provider lacks a feature.

## 12. M8 — Optional capability packs

Each pack is separately enabled and lazily loaded. Capability discovery lists only supported, authorized operations. Keep heavy dependencies and binaries out of the core VSIX unless a separate approved distribution decision is made.

### Debugger pack
- [ ] M8.01 Detect supported VS Code debug configurations and active authorized sessions.
- [ ] M8.02 Start/stop, breakpoints, continue/step, stack/scopes/variables via supported APIs and DAP integration. Avoid evaluation of arbitrary expressions by default; treat it as code execution.
- [ ] M8.03 Test with a real Node fixture, redacted variables and cancellation; do not promise all debuggers support all operations.

### Browser pack
- [ ] M8.04 Evaluate Playwright or existing browser integration; optional install with consent and verified sources. Use dedicated temporary browser profile, not the user's cookies/history.
- [ ] M8.05 Scoped navigation, screenshot, DOM, console, network summary, click/fill and test flow. Require destination permission; redact headers/cookies/form data; no bypass of login/security protections.
- [ ] M8.06 Test local fixture app, screenshots, redirects, timeout, resource limits and cleanup. Do not expose unrestricted desktop control.

### Android pack
- [ ] M8.07 Detect ADB/SDK/emulator tools and let user choose authorized device.
- [ ] M8.08 List devices, app build/install with confirmation, emulator start/stop, scoped logcat, screenshots and basic app testing. Block arbitrary device reset/destructive system operations by default.
- [ ] M8.09 Test emulator fixture; no claim of access to physical device unless explicitly selected and verified.

### Artifact pack
- [ ] M8.10 Scoped local artifact handles, metadata, checksums, chunked upload/download with type and size limits, explicit overwrite approval, no path escape.
- [ ] M8.11 Never store binaries in model text when a supported artifact transfer exists. Verify client can consume binary resources; otherwise document limitation.
- [ ] M8.12 Owner/session expiry, cleanup, cancellation and no automatic cloud upload.

Pack gate: real implementation + operation schema + permission/scope + functional test + negative tests + user documentation. If unsupported, do not expose it.

## 13. M9 — Optional user-hosted free-tier relay

This is not required for the core product or direct tunnel connectivity. Proceed only if direct provider setup remains an obstacle and a relay materially improves the user experience.

- [ ] M9.01 Verify current Cloudflare Workers and Durable Objects availability, free quotas, CPU/request/WebSocket limits, billing behavior, OAuth/transport requirements, domain options and provider terms from official docs.
- [ ] M9.02 Threat model: relay sees/forwards traffic, device impersonation, tenant mix-up, replay, unauthorized routing, queue abuse, stale device state, denial of service and credential compromise.
- [ ] M9.03 Design outbound device WebSocket and stable public MCP endpoint, authenticated device pairing, per-device identity, bounded request correlation, timeouts and cancellation. Local policy remains authoritative.
- [ ] M9.04 Prefer user-deployed Worker + Durable Object for routing if verified feasible. No mandatory central database or source-code persistence. Provide simple deployment and uninstall instructions; avoid requiring broad Cloudflare API credentials.
- [ ] M9.05 Implement reconnect/heartbeat with bounded backoff and idle resource accounting, revoke device credentials, fail closed when local agent offline. Do not accept operations after session invalidation.
- [ ] M9.06 Measure free-tier usage under realistic workload; disclose quotas, optional costs and ownership. Never promise an unlimited free shared relay.
- [ ] M9.07 Test deployment under an explicitly authorized account and fixture machine; inspect no-code-persistence and multi-device separation. Independent security review before public multi-user distribution.

Acceptance: actual deployment, authenticated tool roundtrip, device revoke, offline failure and isolation tests. If free-tier/operational/security requirements fail, retain direct tunnels and omit relay.

## 14. M10 — Testing, cross-platform release and distribution

### 14.1 Testing layers

| Layer | Required coverage |
| --- | --- |
| Unit | Schemas, policy precedence, paths, hashes, redaction, result bounds, asset validation, state transitions |
| Protocol | Initialize/list/call, invalid arguments, auth, direct/bearer deny/replay/revoke, request limits |
| Integration | Synthetic filesystem and Git, real process behavior, task/build/test fixtures, provider adapters |
| Extension Host | Activation, real webview commands, trusted/untrusted workspace, connect/disconnect, approval, agent scope, editor providers |
| Remote smoke | Real provider + independent client, synthetic workspace, no real source/credentials in fixtures |
| Compatibility | Supported client versions, VS Code minimum/current, Windows/Linux/macOS |
| Security | Adversarial paths, authorization bypass, stale generations, resource exhaustion, token leaks, policy race, supply chain |
| Performance | Reproducible benchmarks defined in M6 |
| Manual UX | Visual review, keyboard/accessibility, provider errors, connection and permission workflows |

- [ ] M10.01 Expand existing Node tests with table-driven fixtures and negative tests; require tests for each operation and security rule.
- [ ] M10.02 Run real Extension Host tests in isolated profile/workspace. Add headless-capable CI for Linux where appropriate. Avoid modifying user's clipboard or persistent settings except isolated tests with restoration.
- [ ] M10.03 CI matrix: Windows, Linux and macOS; supported Node/editor versions; locked npm ci; typecheck, tests, build, audit, packaging. Add conditional host tests and artifact upload. Verify CI has actually run before claiming platform support.
- [ ] M10.04 Supply-chain review: dependency audit, license inventory, lockfile changes, package contents, SBOM if useful, GitHub Actions pinning/review, signed hashes for distribution. Zero audit results are not a security certification.
- [ ] M10.05 Versioned changelog, upgrade/migration notes, compatibility matrix, README, product spec, plan and security notes. Remove outdated claims and screenshots.
- [ ] M10.06 Set real repository, publisher, support contact, license and marketplace metadata with owner authorization. Verify name availability and branding; no fake account or URL.
- [ ] M10.07 Produce reproducible VSIX, SHA-256 digest, release notes and test report. Publish GitHub release/Marketplace/Open VSX only after user authorization and actual credential availability.

### 14.2 Release gates

| Gate | Requirements |
| --- | --- |
| Local preview | Typecheck/tests/build/VSIX and real local host smoke pass; limitations clearly documented |
| Remote-ready preview | M1 P0 security/lifecycle gates plus verified remote provider/client, pairing, revoke, disconnect and error handling |
| Feature-complete beta | M3–M7 accepted for advertised capabilities, measured context/size/latency, supported platform test matrix |
| Stable v1.0 | Independent security review, reproducible release, supported client/platform matrix, migration docs, no known blocking bugs |
| Optional packs | Each pack-specific tests, permission model and documentation pass; not required for core release |

Current v0.1.0 qualifies as a locally tested preview, not a fully verified remote-ready or stable release.

## 15. Priority backlog — next execution order

For the next developer/agent session, begin here. Do not skip ahead to optional features merely to increase feature count.

| Order | Task | IDs | Completion evidence |
| --- | --- | --- | --- |
| 1 | Establish reproducible baseline and source boundaries | M0.01–M0.05 | Fresh checks, module tests, no behavior regressions |
| 2 | Fix connection generation/cancel lifecycle | M1.01–M1.05 | State-machine and disconnect-during-start tests |
| 3 | Strengthen policy and approval binding | M1.06–M1.13 | Permission matrix and stale approval tests |
| 4 | Review filesystem/Git/editor scope | M1.14–M1.19 | Adversarial fixtures and explicit limitations |
| 5 | Process/secret/HTTP authentication hardening | M1.20-M1.32 | Negative tests and security review |
| 6 | Verify a stable remote provider and MCP client | M2.01-M2.14 | Real fixture tool call, revocation and endpoint proof |
| 7 | Polish onboarding and effective permission UX | M3.01–M3.12 | Real host and manual UX review |
| 8 | Expand filesystem/Git/jobs/testing | M4/M5 | Operation-specific tests and verified workflows |
| 9 | Benchmark metadata and optimize results/search | M6 | Recorded reproducible numbers |
| 10 | Native editor intelligence and handoffs | M7 | Actual provider/notes integration tests |
| 11 | Cross-platform and release gates | M10 | CI and release evidence |
| 12 | Optional packs/relay | M8/M9 | Separate gates; only if needed |

## 16. Development rules for coding agents

1. Read PRODUCT_SPEC.md, this plan, SECURITY.md and actual source before editing. Inspect git status and existing changes. Do not overwrite unrelated user changes.
2. Select a small task or dependency-compatible batch; state intended behavior, files and acceptance tests. Reuse existing code. Use native APIs and SDK rather than implementing duplicate protocol/auth logic.
3. Add tests alongside code. No placeholder handlers, invented outputs, hardcoded demo credentials, fake endpoints, fake test results or unnecessary packages.
4. Run relevant focused tests during iteration; run full check/test/build before marking a task done. Remote or destructive tests use synthetic fixtures and explicit user approval.
5. Verify security and output budgets: path scope, agent policy, expiry, cancellation, redaction, error handling and bounds. Update docs and manifest when behavior changes.
6. Record completed IDs, exact verification commands/results, remaining blockers and decisions. Commit coherent changes when authorized; do not publish or deploy without authorization.
7. Keep source readable, typed and modular. Optimize measured bottlenecks, not source line count. Remove obsolete code and unused dependencies.
8. If a required provider/API/tool is unavailable, leave the feature disabled and document why. Do not work around safety checks or claim completion.
9. Keep user workflows simple. Advanced controls are discoverable but not required for the common connect/pair/disconnect flow.
10. Never promise absolute privacy, free unlimited remote service, universal client compatibility or sandboxed execution without actual evidence.

## 17. Risk register

| Risk | Impact | Mitigation / release decision |
| --- | --- | --- |
| Provider quotas or outages | Remote setup fails | Alternative adapter, bounded retry, explicit provider status |
| Client incompatibility | Connection attempt fails despite local test | Independent actual client tests, documented support matrix |
| Permission bypass through shell/Git/editor | High security impact | Mandatory consent, scoped native operations, hardening and actual isolation |
| Filesystem races and Windows aliases | Unauthorized data or corruption | Adversarial tests, revalidation, handle/atomic operations, disclose residual limits |
| Concurrent agents/editors | Lost changes | Hashes, locks, conflict detection, checkpoints |
| Secret leakage in outputs | Privacy failure | Sensitive scopes, redaction, bounded caches, local-only metadata audit |
| Excessive tool metadata or discovery calls | Context and latency overhead | Benchmarks including total task cost, compact defaults |
| Heavy optional libraries | Larger footprint/activation time | Lazy packs, external binaries, measured dependency decisions |
| Test fixture exposes real data | Privacy failure | Synthetic workspaces, explicit remote test consent, cleanup |
| Supply-chain compromise | Execution of untrusted binary | Official sources, digests, lockfile, review, signed releases where possible |
| Scope creep | Delayed secure remote-ready release | P0 gate before optional capabilities; no speculative code |
| Unsupported platform/client assumptions | User frustration | Evidence-based compatibility and honest limitations |

## 18. Definition of complete

A task is complete only when its actual implementation exists, relevant tests pass, security review is appropriate to risk, documentation matches behavior, no incomplete tool is registered, and verification evidence is recorded. A provider-blocked test is not a pass. A successful local SDK test is not external client verification. A generated VSIX is not a published or security-certified release.

Update this plan as work progresses. Keep completed milestone history and remaining tasks accurate rather than silently deleting unresolved requirements.