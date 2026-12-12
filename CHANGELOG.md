# Changelog

## 0.11.10 - Persistent gateway across project switches

- Keep the connected gateway, MCP endpoint and agent sessions alive when a VS Code folder is replaced by a new folder; revoke the old root immediately and request explicit consent for the replacement.
- Rejoin the existing gateway from joined editor windows after their project roots change, allowing the owner to review the new roots without recreating agent credentials.
- Add regression coverage for retaining the gateway while a replacement workspace awaits authorization.

## 0.11.9 - Resource-isolated multi-project OAuth profiles

- Store OAuth grants in extension-wide SecretStorage vaults keyed by their exact public MCP resource, allowing multiple projects and endpoints to retain independent agent profiles.
- Migrate both the previous shared vault and workspace-scoped legacy vaults into resource-specific vaults; merge only matching resources and preserve rotated tokens and workspace grants.
- Activate only the OAuth profile matching the connected gateway endpoint so credentials for another public endpoint cannot authenticate against the current gateway.
- Resetting one workspace removes its grants from every saved OAuth profile without clearing other projects or endpoint credentials.
- Add regression coverage for endpoint isolation, grant merging and rotated-token precedence.

## 0.11.8 - Shared OAuth profiles across projects

- Migrate encrypted OAuth agent profiles from workspace SecretStorage into extension-wide SecretStorage so existing connected agents follow the user between projects.
- Merge grants only for the same public OAuth resource, keep the newest rotated token, and preserve each agent's existing workspace-scoped permissions.
- Retain workspace-local OAuth storage when its public resource differs from the shared profile; never overwrite credentials for another endpoint.
- Resetting one workspace now removes only that workspace's grants and preserves other projects' OAuth access.
- Add regression coverage for shared profile migration, workspace grant merging and rotated-token precedence.

## 0.11.7 - Persistent multi-project gateway connections

- Move reusable agent credentials and profile preferences to extension-wide storage with an idempotent migration from existing workspace state; preserve workspace-scoped access grants.
- Use a stable default localhost MCP port so project changes and extension-host restarts do not require changing the agent's endpoint configuration.
- Allow explicitly enabled localhost auto-start in new trusted projects while keeping agent workspace grants separate; newly registered roots are not automatically granted to agents.
- Add a profile-scoped authenticated local IPC endpoint so VS Code windows can discover and join an existing gateway without exchanging a pairing code; both the joining window and gateway owner must approve folder sharing.
- Keep remote-provider startup and exposure approval bound to the exact project and configuration; improve workspace-relative path guidance.
- Add regression coverage for local auto-start scope, reusable multi-window pairing, owner restart recovery and cross-project permission isolation.

## 0.11.6 - Native Cua ComputerUse and verified platform binaries

- Use managed Cua Driver 0.73.0 on Windows x64 with a native agent-branded operator card, local pause/resume/stop, emergency hotkey, parent-liveness protection and capture exclusion.
- Keep exact-window background input as default; require local approval for foreground input, validate fresh window snapshots and bind saved grants to the engine provider.
- Pin and verify release archives and complete extracted binary trees for Windows x64/ARM64, Linux x64/ARM64 and universal macOS. Preserve the existing Windows x64 installation cache.
- Add an opt-in native macOS development build with a Swift operator, private embedded daemon and separate preview grants. Background input follows the authorized device policy; foreground delivery is denied. This preview is excluded from standard releases and requires native platform validation.
- Consolidate ComputerUse on Cua Driver; builds without a supported native guard leave ComputerUse unavailable. BrowserUse remains Playwright.
- Bound stalled engine downloads without rejecting slow, progressing verified archives.
- Add binary integrity regressions and document verified Linux X11 tests and remaining native desktop limitations.
- Refresh the user, developer, security and release guides to reflect the current implementation and supported platforms.
- Improve Marketplace metadata, native Settings categories and Command Palette presentation while preserving existing configuration and command IDs.
- Defer device runtimes and offline project loading until needed, avoid hidden webview snapshots and polling, and reduce repeated audit and project state allocations. Add an opt-in startup benchmark and regression coverage.

## 0.11.5 - Live workspace authorization

- Detect newly added VS Code workspace folders and offer explicit, scoped agent grants without restarting the gateway.
- Serialize consent, cancel stale pickers, reject overlapping roots and revoke removed folders using their original registration identity.
- Add regression coverage for concurrent folder changes and live MCP workspace isolation.
- Persist authorized workspace registrations across reload and restart, revalidate directory identity, and restore existing scoped grants.
- Use custom DevBridge dialogs for workspace and agent consent.
- Unify permissions for editor and standalone folders; Turbo no longer triggers folder-specific operation reviews.
- Redesign Access around Agents, Workspaces and Defaults, with independent workspace profiles, a separate Turbo switch, compact controls and progressive advanced settings.
- Consolidate the permission editor and remove obsolete UI components; verify workspace grants, revocation, bulk edits and responsive layouts.
- Redesign Activity with compact timelines, dedicated call and process inspectors, stable filtering and pause snapshots.
- Animate shared numerical counters with keyed rolling digits and reduced-motion support.
- Redesign Project around selected workspace context, tasks, decisions, history and archive with animated counters and direct record actions.
- Consolidate legacy notes into revisioned memory, add bounded rollback, validated content backups and local archive deletion, and preserve workspace-scoped MCP permissions.
- Add compact project brief and agent continuity guidance; test migration, concurrent revisions, backup import, archive lifecycle and responsive project navigation.
- Add permission-aware, throttled project memory reminders to successful MCP responses without changing the primary result or forcing tool calls.
- Redesign the OAuth browser verification page with bundled client branding, accessible code cells, copy controls and responsive authorization states.
- Unify sidebar notification styling, add dismissal and expiry, and display OAuth pairing using the server's active pairing deadline.
- Separate agent labels from client identity, recover existing OAuth profiles, capture authenticated MCP client metadata and reuse a shared compact avatar component across agent views.
- Bundle additional client logos and add a bounded local cache for safe public HTTPS PNG/ICO avatars, deterministic initials, local avatar imports, identity overrides and a machine-level privacy setting.
- Add a branded webview startup state with a real host handshake, timeout recovery and no artificial delay; reorder navigation and add a dedicated Project icon.
- Refine Home, group Settings and unify shared switches, empty states and spacing; expose the existing automatic avatar preference.
- Fix notification bottom spacing and Activity avatar dimensions, preserving compact metadata rows and direct-child separators.
- Add mandatory workspace work sessions, bounded local collaborator discovery and messaging, automatic file/task reservations, atomic overlapping-scope guards, managed-job protection and inactivity recovery. Keep nine grouped MCP tools and reuse existing agent status and Activity surfaces. Agents must start a work session before workspace operations and end it when finished.
- Add event-driven collaboration.wait for bounded, cancellable peer replies without polling or occupying a normal scheduler slot.
- Consolidate compact MCP instructions, permission-aware workflow guides, contextual suggestions and structured recovery into a local agent guidance engine. Keep the existing MCP tool count and UI.
- Brand the managed Windows ComputerUse status card, correct PowerShell UTF-8 text encoding, and hide the card after 15 seconds of genuine idle state while retaining upstream operator safety controls. Apply only to the exact reviewed Zavora script; preserve an original backup.

## 0.11.4 - Streamlined CI and animated branding

- Use the official DevBridge bridge mark in the control center with subtle activity-aware motion and reduced-motion support.
- Consolidate routine CI into one Linux job, retain cross-platform release verification and move extended compatibility to manual dispatch.
- Update the strict VSIX allowlist for the new documentation; retain archive integrity, manifest identity and checksum checks.

## 0.11.3 - Release validation fixes

- Normalize source, test and website formatting.
- Correct website SEO description lengths.
- Retry the unpublished 0.11.2 release with the corrected version.

## 0.11.2 - Activity and access refinements

- Track total session calls independently of the 100-record retention limit; reset on clear.
- Collapse advanced Activity filters, hide successful discovery by default, simplify cards and label device tools consistently.
- Consolidate permission presets and shell policy into dropdowns, separate workspace management and unify device controls.
- Verify responsive sidebar fixtures and add counter retention/reset regression assertions.

## 0.11.1 - Unified automation permissions

- Integrate device-level tool and operation permissions into the shared Access editor and agent presets.
- Preserve explicit device authorization, enforce operation-level denies, and reuse custom approval dialogs.

## 0.11.0 - Managed browser and desktop automation

- Add optional BrowserUse (Playwright MCP) and ComputerUse (Zavora MCP), with automatic version-pinned installation and compatible local engine reuse.
- Expose device-level tools only to locally authorized agents, with separate per-action approval, isolated browser sessions, bounded media responses, metadata-only audit and emergency stop.
- Integrate automation controls into Access, Settings and the command palette while preserving the existing nine tools.
- Add installer, policy and authenticated MCP gateway regressions.
- Simplify per-agent permissions to Safe, Auto, Developer and Turbo, with advanced individual tool and operation controls. Preserve workspace authorization, hard security limits and existing saved grants.
- Remember only exact validated calls after successful eligible Allow Always approvals; expose individual revocation in Access and clear affected approvals when permissions change.
- Harden Git filename filtering and command environment handling; strengthen bounded native file reads and local HTTP listener identity checks before sending request bytes.
- Recheck OAuth authorization-code expiry after reading requests and separate verified credential request budgets from public route budgets. Tighten best-effort credential redaction.
- Simplify activity status icons and tool labels; add shared, reduced-motion-aware animation across the control center, with 440ms new activity entrances.
- Add focused security, permission and browser regressions. Include integrated regression coverage.

## 0.10.8 - Individual shell execution permissions

- Add per-agent Inherit, Allow, Ask and Deny shell policy and a separate, locally confirmed Turbo shell opt-in. Global Deny remains a hard ceiling; legacy grants retain their behavior.
- Show shell configuration in Access and Agents, update effective permission explanations and invalidate outstanding work on policy changes.
- Add persistence, isolation and live registry regression coverage.

## 0.10.7 - Task-aware agent activity and operation improvements

- Add an optional 80-character human-readable label to all nine MCP tool schemas, with sanitized fallback labels and isolated request correlation. Older clients remain compatible.
- Show task purpose in Activity, Home, agent cards, approval reviews, jobs and status-bar tooltips. Add activity dimensions, call/process links and configurable important-job notifications. Keep label persistence opt-in for the output channel; saved audit stays metadata-only.
- Add full-file versioned writes, explicit replace-all, file sorting and search exclusion, diagnostics filters, process output tails, checkpoint filtering, safe Git revision comparisons and restricted loopback HTTP headers.
- Extend regression tests for concurrency, permission isolation, hash checks, UI and security.

## 0.10.6 - Workflow and developer capability upgrade

- Add native status-bar Quick Actions and command palette shortcuts; optional remembered startup for unchanged successful local or stable remote configurations.
- Export client-specific Gemini CLI, VS Code, Cursor and Claude Code configurations.
- Add mixed versioned file change sets, bounded recursive directory removal, and owner-scoped create/delete recovery checkpoints.
- Support TLS-verified HTTPS and explicit session-local grants for existing loopback development services, with process identity revalidation.
- Add an experimental opt-in official native ngrok SDK adapter; the universal verified CLI remains default. Add a supported workspace reset / prepare-for-uninstall command.
- Expand regression tests and update developer, release and security documentation.

## 0.10.5 - Marketplace publisher and responsive website

- Correct publisher to `akmia51` and host-test identity. Fix mobile table overflow.

## 0.10.4 - Remote consent build validation

- Correct the explicit workspace preparation type and format remote consent changes for CI.

## 0.10.3 - Remember remote connection approval

- Remember explicit remote-access consent for the exact provider configuration and resolved workspace roots, with an opt-out checkbox and a Settings reset.
- Reuse the approved scope on manual reconnect and editor restart; request fresh approval for changed exposure. Preserve workspace grants and independent security reviews.

## 0.10.2 - One-click gateway control

- Show a right-aligned status-bar control at editor startup without automatically connecting.
- Start, stop, cancel or retry the gateway with one click; open recovery controls when degraded and leave joined gateways.
- Show contextual status icons, warnings, action hints and credential/Turbo/request counts without exposing endpoint URLs or credentials.
- Reuse the existing gateway lifecycle and security confirmations; add status-action and extension-host regression coverage.

## 0.10.1 - Per-agent Turbo Mode

- Add a confirmed, persistent and reversible Turbo Mode for each agent, with effective permissions displayed in the permission editor.
- Preserve workspace authorization, global shell policy and mandatory standalone-folder write reviews; restore saved rules when Turbo is disabled.
- Cancel in-flight agent work on permission mode changes and cover the overlay with regression tests.

## 0.10.0 - Stabilization and developer collaboration

- Validate Git path selections against tracked history and apply strictest compound-operation permissions in Access and execution.
- Add confirmation for broad unattended permissions and consolidate the permission editor.
- Harden OAuth request budgets and unused registration cleanup, serialize credential writes, and preserve old stored grants.
- Improve Linux process identity, Windows runtime probes and cleanup, mixed line endings, subprocess cancellation, stream-specific logs and checkpoint previews.
- Add offline project memory, task/decision archive and restore, shared retention budgets and metadata-only defaults.
- Update the package verification allowlist and remediate development dependency advisories.
- Distinguish denied, expired, cancelled, revoked and unavailable approvals; improve Windows listener verification and process completion tests.
- Introduce scoped OAuth and token connection guides, unified tool and operation permissions, and refreshed MCP metadata.

### Developer intelligence and project collaboration

- Add project/runtime detection, approved project commands, active editor context and expanded Git inspection.
- Add owner-scoped managed server discovery, listener verification and bounded local HTTP testing.
- Add strict unified patch hunks, native visual diff review, existing-file edit checkpoints and conflict-safe restore.
- Add revisioned project memory, tasks, decisions, handoffs and the Project control-center page.
- Add command environment policy, opt-in metadata audit, nested gitignore filtering, workspace reset, setup wizard, status bar and optional editor panel.

## 0.9.2 - Open-source release and nested agent UI

- Replace legacy radio selections with accessible, high-contrast selectable cards; streamline agent management and lifetime selection, and skip unnecessary single-workspace selection.
- Format the source, document module boundaries and improve the installation and troubleshooting guide displayed on the extension page.
- Add contributor, architecture, support and community documentation; exclude local configuration, credentials and generated artifacts from Git.

## 0.9.1 - Icons and contrast

- Replace navigation glyphs with locally bundled filled Remix SVG icons; add recognizable SVG Logos client/provider marks, action icons, folder and activity status icons. Enlarge navigation icons to 22-23px and client logos to 26-29px.
- Give secondary actions distinct theme-derived surfaces and visible borders, stronger active tabs, destructive-action accents and focus outlines, including forced-colors support.
- Pin icon source collections as development-only dependencies and bundle a generated subset; no network image requests or runtime icon library. Include third-party notices.
- Add browser assertions for actual SVG sizes, text contrast and button-boundary contrast, including a theme where secondary buttons originally matched the sidebar background.

## 0.9.0 - UI/UX refinement

- Consolidate the stylesheet into one responsive, VS Code-theme-aware component system. Keep the five existing pages; compact Home and navigation, collapse secondary agent actions, and show runtime settings summaries.
- Reconcile keyed DOM nodes rather than replacing the whole sidebar on live updates. Preserve expanded calls, console nodes, focus and scroll anchors. Add keyboard navigation.
- Inline default permissions and workspace-wide shell policy with explicit Save/Reset, draft tracking and stale-state checks. Existing credentials and per-agent grant enforcement are unchanged.
- Remember the selected client, add lifetime shortcuts, required consent, form deadline and submission feedback. Retain existing secure clipboard issuance.
- Compact Activity rows, Request/Response/Info detail tabs, local copy, pause feed, wrap controls, elapsed times and active process prioritization. Prefer retaining active calls within the existing 100-record bound; clear retained previews when capture/history is cleared.
- Test actual iframe viewport widths at 180, 260, 480 and 640 px including forced high contrast, and stress-test 100 rows across 20 refreshes. No added runtime dependencies or public MCP tools.

## 0.8.2 - Simplified permissions

- Remove the Approvals tab and its status-bar indicator. Requests that need review use a serial inline sidebar form with full arguments, Allow once and Deny; no native per-operation popups.
- Move the saved Shell execution Allow / Ask / Deny control from runtime settings into the Access permission matrix. Existing stored rules are preserved. Saving Allow requires no additional confirmation and permitted scripts run without further prompts. Workspace hard blocks and stricter overrides still apply.
- Redesigned Connect agent with client tabs, contextual help, shared workspace/lifetime controls and explicit custom connection formats. Use Create & copy to issue credentials without showing the raw secret in the sidebar.
- Update five-tab navigation and Chromium interaction fixtures. Mandatory approvals for other sensitive operations remain enforced.

## 0.8.1 - ngrok domain takeover

- Explicit Connect replaces recorded previous Windows ngrok tunnels in the same workspace, including live former extension hosts after an extension update.
- Retire the previous lease before termination and suppress automatic recovery for superseded updated gateways.
- On domain conflicts, inspect exact-hostname local single-endpoint ngrok HTTP processes, confirm untracked takeover locally, revalidate identities, await exit, and retry up to three times. No global process-name kill or pooling.
- Three additional lifecycle regression tests, including actual Windows synthetic processes with different hostnames.

## 0.8.0 - Tool engine and audit hardening

- Dedicated local Shell execution Allow / Ask / Deny setting; default Ask, explicit Allow confirmation, operation overrides cannot weaken Ask/Deny. Existing hard blocks preserved.
- Add file.stat, file.editMany (preview and conflict-aware rollback), file.editLines, read/search/inspect batches, multi-schema discovery and structured error hints; nine public tools retained.
- CRLF editing, invalid UTF-8 rejection, more cache and sensitive-path exclusions, token-pattern additions, permission-override preservation, Git index cleanup, awaited job termination, selective workspace removal, local connection preferences, localhost Host validation, idle health polling backoff and UI state fixes.
- Six focused regression tests, including an actual 15.5-second SSE approval delay, failed Git hook, shell permission enforcement and multi-file edit rollback. Full unified patches, rename/move, undo checkpoints and optional tool exposure profiles remain future work.

## 0.7.0 - Activity inspector

- Refreshed all six control center views and forms with compact navigation, agent identity cards, permission summaries, grouped settings, and approval status.
- Tool-call inspector tracks queued/running/terminal status, agent, workspace, timing and bounded expandable request and actual response previews.
- Separate Processes view with live combined stdout/stderr tail, follow toggle, exit state and stop action. Related command results link to tracked process logs.
- Local-only session detail retention, redaction, stdin/media omission, capture preference and clear-history control. On-demand validated inspector messages avoid sending all payloads on every refresh.
- Five dedicated regression tests and expanded Chromium UI fixtures. No new runtime dependencies or public MCP tools.

## 0.6.1 - Safe tunnel restart

- Restart Gateway action and command, awaited and coalesced tunnel shutdown, no overlapping startup in one tunnel manager.
- Windows ngrok ownership records and exact process identity checks for orphan cleanup, scoped to the same workspace. Live owners and unrelated sessions are untouched.
- Two bounded retries for domain conflict; retry/dashboard recovery controls; no pooling.
- Seven lifecycle regression tests, including a real Windows synthetic-process test.
- Existing credentials preserved; untracked older sessions may require manual cleanup.

## 0.6.0 - Control Center

- Responsive Home, Agents, Access, Activity, Approvals and Settings views with compact theme-aware components, persistent tab selection, permission segments and direct agent/job actions.
- Connection state stages, live health checks, degraded status and explicitly opt-in bounded stable-endpoint recovery. Persisted credentials are withheld during endpoint verification.
- Agent credential rotation preserving grants and lifetime; last operation tracking, local structured activity and live job status.
- Bounded cancellable approval queue with full argument review, expiry, status-bar indicator and explicit deny.
- No new runtime dependencies; nine public MCP tools retained. Added eight regression tests and a real Chromium sidebar fixture at three widths.
- Prior v0.5.1 fixes include bounded endpoint deadline, isolated regex, bounded glob matching, media concurrency limit, timed credentials by default, shell risk warnings, and complete approval review.

## 0.5.0 — Credential-only connect

- Removed OAuth end to end: no discovery, registration, authorization or token endpoints. Deleted `src/oauth.ts` and dropped the `express` dependency.
- Unauthenticated `/mcp` requests now return a plain `WWW-Authenticate: Bearer` challenge instead of resource metadata.
- Merged the separate connection-URL and bearer-token forms into one **Connect agent** form with connection URL, MCP JSON configuration, bearer token and optional legacy SSE output.
- Removed the OAuth pairing action and pairing state from the sidebar and status model.
- Removed `authSource: 'oauth'`, OAuth security metadata and the OAuth route branches from the gateway.
- Simplified **Connect agent**: name, authorized workspaces, AI client (Claude / ChatGPT / Gemini), lifetime and private-credential consent. Claude gets an MCP JSON config with a Bearer header; ChatGPT and Gemini get a connection URL for No authentication.
- Renamed sidebar button **Copy credential URL** → **Copy credential** (copies the last created credential, URL or JSON).
- 32 local automated tests pass. Extension Host smoke now checks the Bearer challenge and that OAuth discovery returns 404. Live hosted client compatibility remains unverified.

## 0.4.1 — Simple Connect

- Explicit opt-in direct token URL credentials for modern Streamable HTTP JSON and SSE clients, without OAuth.
- Primary Generate & copy connection URL sidebar action, workspace/preset/lifetime form, explicit URL secrecy acknowledgment, and agent authentication-mode labels.
- Credential channel isolation, strict query parsing, removal of the query before MCP SDK handling, no OAuth metadata on authenticated direct connections, and standard permission/expiry/revocation checks.
- Added `command.shell` (mandatory approval, single script argument), optional `waitMs` on both command operations, `job.input` stdin with mandatory approval, `file.append`, optional `file.create` parent creation, and `file.readMedia` image/audio/PDF/video content capped at 4 MB.
- Quick Tunnel endpoint verification now retries DNS propagation for up to one minute, logs each attempt and gives a provider-specific error message.
- OAuth and bearer modes retained. OAuth pairing is armed only when selected explicitly.
- Local real SDK integration tests pass (33 total). Hosted client compatibility remains unverified; token-bearing URLs may be logged by external infrastructure.

## 0.4.0 — Provider onboarding and connection recovery

- Integrated ngrok Authtoken password input, official dashboard link, secure save/replace/remove controls and optional connect-after-save.
- SecretStorage and subprocess-only credential environment; nonsecret ngrok configuration disables the inspection UI and remote management, plus HTTP inspection disabled by CLI flag.
- Consent-based Windows Store installation option, official installer links, classified safe provider errors, Cloudflare provisioning-limit recovery and disconnect status.
- Four new regression tests (27 total); existing core tests pass. Windows ngrok configuration syntax checked against the installed agent. Actual remote authentication, automatic installation on a clean machine, cross-platform testing and optional relay remain unverified or outstanding.

## 0.3.0 — Integrated Control Center

- Dedicated theme-aware sidebar forms for connection configuration, presets, agent and workspace management, window pairing, notes, activity and settings.
- Conditional provider fields, input validation, searchable operation permissions, and direct clipboard-only manual credential creation.
- In-sidebar approval review with an explicit native security fallback when hidden. Retains OS folder selection; removes routine Quick Pick and Input Box flows.
- Typed and validated webview messages, request-bound form IDs, content security policy, local UI assets and incremental activity updates.
- No new runtime dependencies; 23 automated tests and real Windows host smoke passed. Full visual and interactive multi-window UI testing remains pending.

## 0.2.0 — Multi-agent, multi-workspace preview

- Modern request-scoped Streamable HTTP SSE, progress notifications, JSON mode and automatic endpoint verification/fallback.
- Opt-in authenticated legacy SSE for compatible manual-token clients.
- Configurable bounded concurrency presets, fair scheduling, cancellation, per-file locks and repository mutation protection.
- Multiple authorized workspace roots, independent agent grants and scoped jobs/results/project notes.
- Explicit local folder authorization, root removal and stale-grant protection.
- Authenticated same-machine window pairing through named pipes/Unix sockets; the owner manages one gateway and tunnel, peers provide their own editor services.
- Agent pause/resume, serialized approval reviews, machine-scoped tunnel executable preferences and cancellable connection setup.
- Additional protocol, concurrency, scope and IPC tests; no new runtime dependencies.

Limitations: remote provider/client interoperability, interactive two-window UI, POSIX IPC and OS-level execution isolation remain unverified or outstanding. STDIO and modern resumable/stateful streaming are not implemented.

## 0.1.0 — Local preview

Initial compact MCP gateway, OAuth and manual credentials, permission presets, filesystem/Git/editor/process operations, local connection, tunnel adapters and VSIX packaging.
