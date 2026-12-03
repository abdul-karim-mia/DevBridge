# ComputerUse

ComputerUse integrates the pinned Zavora MCP engine for optional local desktop automation. Enable it in Settings > Device tools and explicitly authorize the agent in Access > Permissions. Node.js 20+ and npm are required. Native OS permissions and desktop prerequisites still apply.

Refresh discovery and call `computer` with `operation: list`; inspect individual schemas with `args.name` before invoking reviewed operations. One agent owns the desktop session at a time. Desktop actions may affect applications and data outside workspace folders. Prefer Ask for sensitive workflows. Pause or revoke the agent, or disable the engine, to stop access.

Remote SSH, WSL and container extension hosts do not expose device automation. Windows is the current tested host; other native platforms require smoke testing. See [automation internals](automation-integration.md).