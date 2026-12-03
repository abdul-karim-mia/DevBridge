# BrowserUse

BrowserUse integrates pinned Playwright MCP as an optional local service. Enable it in Settings > Device tools and authorize the agent in Access > Permissions. DevBridge reuses an exact compatible installation or installs the pinned engine; it checks installed Chrome/Edge before installing Chromium. Node.js 20+ and npm are required.

Refresh the MCP tool list. Call `browser` with `operation: list` to discover reviewed operations; pass `args.name` to inspect a specific schema. For example, use `browser_navigate` with `args.url` after discovery confirms it. Each agent uses an isolated browser context; existing logged-in profiles are not attached. Arbitrary code execution and file uploads are not exposed. Disable the engine or revoke the credential to remove access.

See [automation internals](automation-integration.md) for policy and platform limitations.