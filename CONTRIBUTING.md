# Contributing to DevBridge

Thanks for helping improve DevBridge! Start with an issue describing the problem, expected behavior and a reproducible example. Never post private endpoints, tokens or workspace contents.

## Develop locally

Install Node.js 22+, npm and VS Code 1.96+.

```sh
git clone https://github.com/abdul-karim-mia/DevBridge.git
cd DevBridge
npm ci
npm run build
npm run check
npm test
```

Open the folder in VS Code and press F5 to launch an isolated extension development host. The source is readable TypeScript, not generated bundles. Use `npm run format` before submitting changes; regenerate icons with `npm run icons` only when changing the icon set.

Run `npm run test:ui -- /path/to/chrome` for browser fixture tests and `npm run test:host -- /path/to/code` for host tests. `npm run package` builds a VSIX. Public tunnel tests are opt-in and use synthetic fixtures.

## Pull requests

Keep changes focused, include regression tests and explain any permission, credential or network behavior changes. Preserve the nine-tool architecture and the fail-closed permission boundaries. Document new user-visible behavior. Do not commit generated VSIX packages, local settings, credentials or dependency folders.

Report security concerns privately as described in SECURITY.md. By contributing you agree that your contributions are licensed under the MIT license, subject to applicable third-party licenses.

## Releases

See [the release process](docs/RELEASING.md) for CI verification, version tagging, package checksums and optional Marketplace Trusted Publishing.

## Automation and UI regression coverage

Preserve the nine core tools and conditional device-tool exposure. Test installer reuse, explicit device grants, revocation, operation filtering and metadata-only audit. Run `npx tsx --test tests/automation.test.ts tests/automation-gateway.test.ts tests/activity-inspector.test.ts`. After building, run `node tests/run-ui.cjs "path/to/chrome"` and `node tests/run-host.cjs "path/to/Code"` directly when executable paths contain spaces. Native automation smoke tests must use safe fixtures and explicit local consent.
