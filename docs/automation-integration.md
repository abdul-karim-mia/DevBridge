# Device automation internals

This is the implementation reference for optional [BrowserUse](BROWSER_USE.md) and [ComputerUse](COMPUTER_USE.md). Both are local device services, separate from the nine workspace tool groups and governed by explicit local grants.

## Engines and installation

| Engine | Pinned dependency | Runtime |
| --- | --- | --- |
| BrowserUse | @playwright/mcp@0.0.86 | Managed npm package and isolated browser context |
| ComputerUse | Cua Driver 0.73.0 | Verified release archive, exact-window MCP runtime and embedded native operator |

The VSIX does not bundle managed engine installations. EngineInstaller checks its managed browser version directory and the selected local npm runtime's global package directory. Exact compatible versions are reused; otherwise the pinned package is installed in extension global storage with lifecycle scripts disabled. Supported Chrome/Edge locations are checked before installing Chromium. Existing browser profiles are not attached. The native driver is downloaded from a pinned release, with archive and extracted-binary verification before launch. Telemetry is disabled for the Cua runtime.

## Authorization and lifecycle

The desktop extension host creates an AutomationManager per Gateway. Remote SSH, WSL and container extension hosts do not expose the device tools. Engines are independently enabled in Settings and locally granted per credential in Access. Only trusted local host code can authorize devices. Grants and overrides persist with credentials; OAuth uses existing secure storage. Valid grants restore without launching sidecars until needed. Pausing an agent stops its sessions, and revocation or disabling an engine removes access. Sessions and pending reviews do not persist.

The [permissions guide](PERMISSIONS.md#device-policies) defines preset and engine rule behavior. BrowserUse uses one isolated context per agent; ComputerUse has exclusive desktop ownership. Neither service is a remote administration endpoint. Denied operations are excluded from discovery.

## Cua native safety design

The standard universal release is built on Windows x64 and embeds a compiled C# WinForms guard (Windows .NET Framework runtime; no compiler required at runtime). It owns the driver with a kill-on-close Job Object, shows the operator before dispatch, hides it after 15 seconds idle, and supports the local emergency shortcut. Loss of readiness or cancellation terminates the runtime, rather than retrying an uncertain action.

A separately compiled macOS development package embeds a Swift/AppKit guard. It directly owns the verified daemon, uses a private generation-specific Unix socket and a separate MCP proxy identity, observes parent-stdin liveness, and requires action acknowledgement before dispatch. Pause/resume changes the session epoch; transport loss stops the owned runtime. The preview is background-only. Standard macOS, Linux and Windows ARM64 builds do not expose ComputerUse.

Cua grants bind to the exact provider/version, including the preview identity. Legacy or mismatched grants are not accepted. Before guard startup, a unique armed marker is persisted. Orderly shutdown requires verified driver termination and a matching durable clean receipt. Stale or missing receipts fail closed. Snapshot identifiers are namespaced to the current runtime; a successful action consumes its observation, and stale tokens are refused. Protected targets and unreviewed operations are denied. See [ComputerUse](COMPUTER_USE.md#validation-status) for the distinction between historical tests and outstanding checks.

## MCP contract

Modern MCP exposes browser and/or computer only for the authorized agent and supported host. Refresh discovery after permission changes. Both accept:

```json
{"operation":"list"}
```

Retrieve a reviewed operation's schema before calling it:

```json
{"operation":"list","args":{"name":"browser_navigate"}}
```

Example call:

```json
{"operation":"browser_navigate","label":"Open test page","args":{"url":"https://example.com"}}
```

Use the exact schema returned by the current build, not upstream documentation alone. Ask uses local approval, Allow skips ordinary per-call prompts, and Deny blocks access. Platform-specific restrictions remain in effect. Arbitrary code execution, file uploads, unreviewed tools and forced overrides of upstream safeguards are not exposed. Returned text and supported image parts are bounded. Activity records metadata instead of raw device payloads.

## Verification

Run the current automation regression suites with npm test. Focused tests include tests/automation.test.ts, tests/automation-gateway.test.ts, tests/operator-label.test.ts, tests/cua-trial.test.ts and tests/cua-macos.test.ts. The Windows operator harness is scripts/test-cua-guard.ps1; simulated hotkey tests do not substitute for physical interaction. Native test results must be tied to the actual platform and build. Follow the [release checks](RELEASING.md) before publication.
