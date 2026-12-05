# BrowserUse

BrowserUse is an optional local integration with pinned Playwright MCP 0.0.86. It operates an isolated browser context per authorized agent; it does not attach existing logged-in profiles. It requires local Node.js 20+ and npm. Remote SSH, WSL and container extension hosts do not expose device automation.

## Enable and use

1. Enable BrowserUse in Settings → Device tools.
2. Select the agent in Access → Permissions and explicitly authorize the engine. DevBridge reuses an exact compatible installation or installs the pinned package. It checks supported installed Chrome/Edge locations before installing Playwright Chromium.
3. Set the engine and individual operation policies. Refresh the client's MCP tool list.
4. Use the browser tool with operation list to discover available reviewed operations. Pass args.name to inspect an individual schema before invoking it.

Example (after schema discovery):

```json
{"operation":"browser_navigate","label":"Open test page","args":{"url":"https://example.com"}}
```

Reviewed operations include navigation, snapshots, clicks, text/form input, hover, selection, keyboard input, tabs, screenshots, waiting, resize, dialogs and close. The live list is authoritative and may omit denied operations. Arbitrary code execution, uploads and unreviewed upstream tools are not exposed.

Browser access is independent of workspace grants and may expose sensitive pages or perform actions outside the project. Choose Ask for sensitive operations. Pause the agent, revoke its credential or disable the engine to terminate access. See [permissions](PERMISSIONS.md) and [automation internals](automation-integration.md) for installation, policies, lifecycle and the MCP contract.
