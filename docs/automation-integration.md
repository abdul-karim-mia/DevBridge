# Automation backend integration

DevBridge owns two optional local stdio MCP services, independently of the workspace registry.

- BrowserUse: `@playwright/mcp@0.0.86`
- ComputerUse: Cua Driver `0.73.0` on Windows x64 with the embedded native guard; pinned Zavora `@zavora-ai/computer-use-mcp@7.8.0` elsewhere.

The extension downloads both ComputerUse engines and Playwright separately, rather than bundling or forking them. Cua uses a checksummed release archive in managed storage. For the npm-based engines, `EngineInstaller` checks its managed version directory, then the selected local npm runtime's global package directory. An exact compatible version is reused. Otherwise it installs the pinned package under extension global storage with lifecycle scripts disabled and optional native packages enabled. BrowserUse checks standard installed Chrome/Edge paths before installing Playwright Chromium. Existing logged-in browser profiles are not attached.

## Local lifecycle

The desktop extension host creates an `AutomationManager` per Gateway. Remote SSH/container/WSL extension hosts do not expose device automation. Enable BrowserUse and ComputerUse independently in **Settings → Device tools**. The **Access → Permissions** tool list provides per-agent Inherit, Allow, Ask and Deny controls and expandable operation rules. Initial authorization confirms device-level access and installs or reuses the engine automatically. Explicit device grants and operation overrides persist with the credential in workspace storage (OAuth credentials use the existing secure storage). Valid grants restore on gateway startup without launching sidecars until needed. Pausing an agent stops its active sessions; revoking the credential or disabling an engine removes access. Sessions and per-call approvals do not persist.

Only trusted local host code may grant device access. Workspace presets cannot authorize a disabled engine. Safe revokes device grants; Auto and Developer reset already-enabled engines to Ask and clear their operation overrides. Turbo preserves explicit device policies and resolves an authorized Inherit rule to Allow; otherwise Inherit resolves to Ask. No preset silently enables a disabled engine. Engine Deny is a hard block. Changing an engine rule clears its operation overrides; individual rules can then inherit or override an enabled engine's rule. Device changes apply immediately after any required confirmation, independently of workspace permission drafts. Operation-level Deny also hides the operation from device discovery. ComputerUse retains exclusive desktop ownership. The Access page displays effective per-agent policies and setup status; Agents shows the same status. The command palette and Quick Actions also expose management.

## Zavora fallback status card on Windows

The managed Windows Zavora 7.8.0 installation receives a checksum-checked presentation-only customization on first use. DevBridge branding, the locally configured agent label, dark controls, and a UTF-8 BOM improve appearance and Windows PowerShell text encoding. The original script is backed up; unrecognized scripts, global npm packages and other OS platforms are not modified. The upstream engine and permission system are unchanged.

The card hides after 15 seconds of a valid idle running state, reappears when the engine publishes activity, and stays visible for active screen watching, approval, paused or stopped states. It fails visible if its state cannot be read. The upstream Pause/Resume/Stop control file, emergency shortcut, native stop latch, capture exclusion and engine-exit checks remain intact. The engine stays warm while the card is hidden. A new engine session is required to load the customized script or refresh the agent label. Device actions are still governed by the local operator and DevBridge grants.

## Cua Driver (Windows x64)

The universal VSIX is built on Windows x64 and embeds the compiled guard. At runtime it selects Cua Driver 0.73.0 on Windows x64 and Zavora on other supported desktop hosts. Local builds on non-Windows hosts do not embed the guard and use Zavora. An older standard VSIX remains a rollback option. Do not publish until the remaining live safety validation is complete.

The Cua provider verifies the pinned archive and every extracted binary before launch, uses a private direct MCP runtime and deny-by-default native tool policy, and disables telemetry. ComputerUse grants are bound to the selected provider (including Cua version). An existing Zavora grant or older session-only Cua grant cannot authorize Cua. Authorize once locally, then clean reloads restore the saved rule and overrides without starting the engine. Before the guard starts, a unique armed marker is persisted. After confirmed driver termination during an orderly idle shutdown, the guard atomically writes a matching durable receipt. Startup accepts that receipt even if VS Code terminated the extension host before cleanup; stale or missing receipts fail closed. A stop, unclean exit, interrupted action, or paused guard at shutdown requires fresh local authorization. Exact-window observation and input use current snapshots; stale element tokens are rejected even after a runtime restart. Input defaults to background mode; explicit foreground input always requires a local approval, including Turbo. Foreground input may move the real cursor or switch focus; no automatic focus restoration is promised.

The Windows x64 build compiles a small C# WinForms operator executable using the Windows .NET Framework compiler, then embeds it in the extension bundle. No PowerShell/WPF host or compiler is needed at runtime for this guard. The repeatable local Windows guard fixture is `scripts/test-cua-guard.ps1`; its simulated hotkey does not substitute for a physical hotkey test. Zavora fallback builds retain their existing behavior.

The Windows operator guard uses a native kill-on-close Job Object and Ctrl+Alt+Esc emergency shortcut, excludes its card from screen capture, shows before dispatch, and hides after 15 seconds idle. Pause terminates the runtime; local Resume permits a fresh runtime. Stop latches until a new local grant. Loss of operator readiness prevents dispatch. Cancellation terminates the runtime rather than retrying a possibly delivered action. This does not undo input already delivered.

Cua scope is limited to reviewed exact-window operations, not app launching, clipboard, dragging, desktop-wide capture, scripts, or browser tools. Windows fixture tests verified background input without moving the real cursor or foreground, explicit foreground input, Pause/Resume/Stop, and rejection of old element tokens. Physical hotkey interaction, human-input takeover parity, complex applications and prolonged stress still require validation before public release. macOS, Linux and Windows ARM64 retain Zavora; their native automation still requires smoke testing.

## MCP contract

Nine original tools remain. The modern MCP transport exposes `browser` and/or `computer` only for the locally granted agent. Refresh tool discovery after enabling. Both accept:

```json
{ "operation": "list" }
```

To obtain an exact tool schema:

```json
{ "operation": "list", "args": { "name": "browser_navigate" } }
```

Then call the exact reviewed upstream name:

```json
{
  "operation": "browser_navigate",
  "label": "Open test page",
  "args": { "url": "https://example.com" }
}
```

Actual operations follow the locally selected policy: Ask uses the shared approval queue, Allow skips per-call prompts, and Deny removes access. Turbo does not override explicit device permissions or authorize an ungranted device. Returned text and supported image parts are bounded. Activity logs record operation metadata, not raw automation arguments or results. ComputerUse allows one desktop owner per manager. BrowserUse uses an isolated browser context per agent. Arbitrary code execution, file uploads, unreviewed upstream tools, and forced overrides of upstream user-control protections are not exposed.

## Requirements and limitations

Local Node.js 20+ and npm are required for BrowserUse and Zavora. Cua uses the pinned native binary and the Windows .NET Framework runtime. Native OS permissions and Linux desktop prerequisites still apply. Do not bypass them. Native platforms beyond the current Windows test host require smoke testing. Existing logged-in browser session integration is not part of the initial isolated mode. The current backend uses exact version compatibility and does not search arbitrary workspace or npx caches.

Tests: `npx tsx --test tests/automation.test.ts tests/automation-gateway.test.ts tests/windows-card.test.ts tests/cua-trial.test.ts`. The Windows native guard harness is `scripts/test-cua-guard.ps1`.
