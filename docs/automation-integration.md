# Automation backend integration

DevBridge owns two optional local stdio MCP services, independently of the workspace registry.

- BrowserUse: `@playwright/mcp@0.0.86`
- ComputerUse: `@zavora-ai/computer-use-mcp@7.8.0`

The extension does not bundle or fork either engine. `EngineInstaller` checks its managed version directory, then the selected local npm runtime's global package directory. An exact compatible version is reused. Otherwise it installs the pinned package under extension global storage with lifecycle scripts disabled and optional native packages enabled. BrowserUse checks standard installed Chrome/Edge paths before installing Playwright Chromium. Existing logged-in browser profiles are not attached.

## Local lifecycle

The desktop extension host creates an `AutomationManager` per Gateway. Remote SSH/container/WSL extension hosts do not expose device automation. Enable BrowserUse and ComputerUse independently in **Settings → Device tools**. The **Access → Permissions** tool list provides per-agent Inherit, Allow, Ask and Deny controls and expandable operation rules. Initial authorization confirms device-level access and installs or reuses the engine automatically. Explicit device grants and operation overrides persist with the credential in workspace storage (OAuth credentials use the existing secure storage). Valid grants restore on gateway startup without launching sidecars until needed. Pausing an agent stops its active sessions; revoking the credential or disabling an engine removes access. Sessions and per-call approvals do not persist.

Only trusted local host code may grant device access. Workspace presets cannot authorize a disabled engine. Safe revokes device grants; Auto and Developer reset already-enabled engines to Ask and clear their operation overrides. Turbo preserves explicit device policies and resolves an authorized Inherit rule to Allow; otherwise Inherit resolves to Ask. No preset silently enables a disabled engine. Engine Deny is a hard block. Changing an engine rule clears its operation overrides; individual rules can then inherit or override an enabled engine's rule. Device changes apply immediately after any required confirmation, independently of workspace permission drafts. Operation-level Deny also hides the operation from device discovery. ComputerUse retains exclusive desktop ownership. The Access page displays effective per-agent policies and setup status; Agents shows the same status. The command palette and Quick Actions also expose management.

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

Local Node.js 20+ and npm are required. Native OS permissions and Linux desktop prerequisites still apply. Do not bypass them. Native platforms beyond the current Windows test host require smoke testing. Existing logged-in browser session integration is not part of the initial isolated mode. The current backend uses exact version compatibility and does not search arbitrary workspace or npx caches.

Tests: `npx tsx --test tests/automation.test.ts tests/automation-gateway.test.ts`.
