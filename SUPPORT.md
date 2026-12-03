# Support

Official installation: [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=akmia51.devbridge).

For setup and reference guides, visit [devbridge-vscode.vercel.app](https://devbridge-vscode.vercel.app/) or see the README. For bugs and feature requests, use GitHub Issues. Include DevBridge version, OS, VS Code version, provider, steps to reproduce and a redacted error message. Never include credentials, private connection URLs or confidential tool output.

Security concerns should follow SECURITY.md. Support is provided on a best-effort basis.

## Troubleshooting device tools and Activity

- Missing browser/computer tools: enable the engine, grant the agent access locally and refresh MCP discovery. Check that the extension host is local and Node.js 20+ and npm are available.
- Desktop unavailable: check native OS permissions and whether another agent owns the desktop session.
- Unexpected approval: inspect effective workspace or device policy; Turbo does not bypass explicit device Deny or mandatory reviews.
- Missing discovery calls: open Activity Filters and enable Show discovery calls. The total counter can exceed retained history.

See [permissions](docs/PERMISSIONS.md) and [automation internals](docs/automation-integration.md).
