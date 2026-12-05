# ComputerUse

ComputerUse integrates Cua Driver 0.73.0 on Windows x64 and the pinned Zavora MCP engine elsewhere. Enable it in Settings > Device tools and explicitly authorize the agent in Access > Permissions. Zavora requires Node.js 20+ and npm. Cua uses a managed native binary and the compiled Windows safety card. Native OS permissions and desktop prerequisites still apply.

Refresh discovery and call `computer` with `operation: list`; inspect individual schemas with `args.name` before invoking reviewed operations. One agent owns the desktop session at a time. Desktop actions may affect applications and data outside workspace folders. Prefer Ask for sensitive workflows. Pause or revoke the agent, or disable the engine, to stop access. Cua defaults to exact-window background input. Foreground input requires local approval even with Turbo. Its safety card exposes Pause/Resume/Stop and Ctrl+Alt+Esc; a safety stop or unclean shutdown requires reauthorization, while ordinary idle reloads retain the provider-bound grant.

Remote SSH, WSL and container extension hosts do not expose device automation. Windows x64 is the current tested Cua host; other native platforms retain Zavora and require smoke testing. Physical emergency-stop and extended live validation remain pending before public release. See [automation internals](automation-integration.md).

## Cross-platform Cua migration

The pinned binary manifest and managed installer support release verification for Windows x64/ARM64, Linux x64/ARM64 and the universal macOS binary. Platform selection remains guarded separately: binary installation does not enable ComputerUse or transfer an existing Zavora grant.

An isolated Ubuntu X11 (Xvfb/Openbox/GTK) trial verified native Cua MCP discovery, exact-window capture and AT-SPI, background semantic text/click and window-relative coordinate click without foreground or physical pointer movement. Raw background keyboard and wheel input are refused by Xvfb's virtual-input limits. Do not broaden `/dev/uinput` access or auto-escalate to foreground to work around a refusal. Linux activation requires an independent local operator stop/liveness implementation and native desktop validation; macOS needs native privacy permission, operator and lifecycle tests. Keep Zavora available until each platform's replacement passes its own safety gates. WSLg Wayland is not equivalent to a native X11 desktop.

### macOS native validation

The pinned universal Cua 0.73.0 archive passed SHA-256 verification, extraction, signature verification and native version execution on an Apple Silicon Mac. The existing Zavora host passed all applicable diagnostics after local macOS consent and a VS Code reload. Cua MCP initialization and actual Cua window input remain unverified. Do not interpret successful archive verification or Zavora diagnostics as permission inheritance or runtime support for Cua.

Grant native OS permissions locally to the responsible editor application. On older macOS releases, check Privacy & Security > Accessibility and Screen & System Audio Recording. On newer systems that expose System & App Protection Override instead of the traditional Accessibility add control, use the OS-provided consent UI; follow its warnings and restrict scope when available. Reload the editor or fully relaunch it after changing grants, then rerun the engine's diagnostics. Never alter TCC databases or bypass consent.

The development adapter now implements a native Swift/AppKit operator that directly owns a verified embedded daemon, a private generation-specific Unix socket, separate MCP proxy identity, visible per-action acknowledgement, pause/resume epoch invalidation, and a matching clean-shutdown receipt. The daemon receives the pinned upstream parent-stdin liveness contract. The normal universal build does not compile or activate the macOS adapter.

### Build the local macOS preview

This is an experimental development package, not a public release. Build on the native Mac, with Xcode Command Line Tools and supported Node.js/npm. Use the exact current source tree:

```sh
npm ci --ignore-scripts
npm run check
npm test
DEVBRIDGE_CUA_MAC_PREVIEW=1 npm exec -- vsce package --no-dependencies --no-rewrite-relative-links --out devbridge-mac-preview.vsix
```

The opt-in compiles and locally signs the native guard for the host architecture. Install the resulting VSIX locally, reload the editor and grant the agent ComputerUse again through the normal local UI. Preview grants are distinct from both stable Cua and Zavora grants. All background input requires fresh local review, foreground is denied, and the native guard must acknowledge activity before dispatch. Normal builds continue using Zavora on macOS. Do not publish the preview; the universal release verifier rejects its build banner.

Before changing production platform selection, verify the compiled guard on both native architectures, TCC permission inheritance, exact-window capture and background input with the user working in a different app, actual capture exclusion and card visibility, physical Control+Option+Esc, Pause/Resume/Stop, revocation, proxy/daemon/host death, and clean versus unclean reload. The Swift guard is not yet compiled or tested on a Mac, and its configured window sharing exclusion is not proof of actual capture exclusion on modern macOS. If any check fails, keep the normal Zavora package and fix the preview locally.
