# ComputerUse

ComputerUse uses pinned Cua Driver 0.73.0 exclusively, with a native local operator guard. It is optional, disabled by default, and separately authorized per agent.

## Availability

| Extension host / package | ComputerUse |
| --- | --- |
| Windows x64 with embedded native guard | Available; native desktop limitations and remaining release validation apply |
| macOS Apple Silicon or Intel, explicitly built native preview | Development-only, background input only; platform-specific validation required |
| Standard macOS package, Linux, Windows ARM64 | Unavailable |
| Remote SSH, WSL or container host | Unavailable |

Binary artifacts exist for additional platforms, but downloading a driver does not enable unsupported hosts. There is no legacy Zavora fallback. BrowserUse is independent.

## Use and control

Enable ComputerUse in Settings → Device tools, then authorize the specific agent in Access → Permissions. DevBridge verifies the pinned driver archive and binaries; the native OS must independently permit the required access. Refresh the MCP tool list.

The computer tool accepts operation list to discover reviewed operations and args.name to inspect a specific schema. Operations include list_apps, list_windows, check_permissions, get_screen_size, get_cursor_position, get_window_state, click, type_text, set_value, press_key and scroll. The actual permission-filtered list is authoritative.

Observation is exact-window scoped: identify the target PID and window, then obtain a fresh window state with a screenshot and/or accessibility tree. Inputs use validated window-relative coordinates or current element tokens as applicable. Re-observe after input; stale snapshots and protected targets are rejected. Uncertain input is not automatically retried. The engine does not expose arbitrary app launching, clipboard, scripts or desktop-wide capture.

Background input is the default and follows the authorized device rule. Windows foreground input requires local approval even with Turbo. The macOS preview refuses foreground delivery. Native guard readiness, target restrictions and authorization checks remain enforced. Desktop access may affect applications and data outside workspace folders; choose Ask for sensitive workflows.

Only one agent owns the desktop session at a time. The visible local operator provides Pause, Resume and Stop. Windows uses Ctrl+Alt+Esc; the macOS preview uses Control+Option+Esc. Stop latches access until fresh local authorization. Unclean shutdown or an interrupted session can also require reauthorization; an orderly idle shutdown with a matching receipt preserves the provider-bound grant. Pausing/revoking an agent or disabling ComputerUse stops its session. Input already delivered cannot be undone by stopping.

## macOS development preview

Use a native Mac with Xcode Command Line Tools and supported Node/npm. Native OS consent is required for Accessibility and Screen Recording where applicable; use the OS-provided privacy UI and relaunch the responsible editor after changes. Do not alter TCC databases or bypass OS restrictions.

```sh
npm ci --ignore-scripts
npm run check
npm test
DEVBRIDGE_CUA_MAC_PREVIEW=1 npm exec -- vsce package --no-dependencies --no-rewrite-relative-links --out devbridge-mac-preview.vsix
```

The opt-in build embeds a locally compiled and signed Swift guard for the host architecture. Install locally, reload the editor and grant ComputerUse through the normal local UI. Preview grants are provider-specific. This is not a publishable universal package; the release verifier rejects the preview build banner.

## Validation status

Prior Apple Silicon development runs documented verified archive/signature checks, exact-window Finder capture and accessibility, semantic and coordinate background input, set_value, protected-target refusal, native Pause/Resume/Stop and hotkey, process-failure cleanup, revocation and clean-reload recovery. These are historical test observations, not a fresh end-to-end result for the latest Windows-built source. Pointer preservation under controlled macOS conditions, scroll coverage, Intel macOS and the latest native preview remain to be validated. AppKit window-sharing exclusion is not a guarantee against all screen capture.

Windows fixtures cover guard lifecycle, exact-window background input, foreground review and stale tokens; physical emergency-stop interaction, human-input takeover, complex applications and prolonged stress remain release checks. Isolated Linux X11 experiments do not constitute production support; native guard/liveness and real desktop validation are still required. Do not enable unsupported platforms or weaken OS protections.

See [automation internals](automation-integration.md) for the runtime architecture, [permissions](PERMISSIONS.md) for access rules and [releasing](RELEASING.md) for verification gates.
