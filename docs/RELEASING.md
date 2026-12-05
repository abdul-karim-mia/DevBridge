# Building, verification and releases

The manifest and lockfile are the version authority. Local development builds do not publish anything. The normal universal VSIX is built on Windows x64 to embed the native Cua guard; the separate [macOS development preview](COMPUTER_USE.md#macos-development-preview) is not a release artifact.

## Local development

Use Node.js 22 for parity with default CI and install locked dependencies:

```sh
npm ci --ignore-scripts
npm run format:check
npm run check
npm test
npm run build
```

The format command checks the configured source/test/web paths. For an installable local package, use npm run package, which runs type-checking, tests, build and VSCE packaging. On Windows x64 the native guard is compiled at build time; a non-Windows ordinary build can run workspace and browser functionality but cannot produce the verified universal release package.

For the universal release build, keep only the current versioned VSIX in the repository root, then run:

```sh
python scripts/verify-package.py
```

The verifier checks archive integrity, duplicate paths, the allowed file list, manifest identity and embedded Windows guard, then generates SHA256SUMS.txt. The current docs paths are explicitly allowlisted; update the verifier when adding or renaming packaged documentation. Install the resulting package using the editor's Install from VSIX action or code --install-extension, and reload to activate. A successful installation is not a runtime test.

## Verification matrix

| Workflow | Scope |
| --- | --- |
| CI | Pushes to main, pull requests and manual dispatch; Linux, Node 22 |
| Verify (release mode) | Linux, Windows and macOS, Node 22; stable VS Code host tests on all three; minimum supported VS Code and browser/web fixtures on Linux |
| Extended compatibility | Manual Node 24, Intel macOS and ARM64 matrix; includes selected native host tests |
| Provider smoke | Separate opt-in live provider workflow |
| Release | Stable tag validation, release verification, Windows x64 packaging, checksum and publication |

Linux checks include formatting, dependency audit at high severity, website SEO/performance budgets, generated icons, tracked-file hygiene and workflow lint. Use npm run test:host, npm run test:ui and npm run test:web where the required editor/browser runtime is available. Do not treat synthetic tests as proof of physical-device behavior.

## GitHub release

1. Update package.json and package-lock.json versions together and document changes in CHANGELOG.md.
2. Verify the current source, commit and push to main. Review outstanding platform and security limitations.
3. Create and push a new stable version tag matching the manifest, replacing X.Y.Z with the intended version:

```sh
git tag -a vX.Y.Z -m "DevBridge vX.Y.Z"
git push origin vX.Y.Z
```

The Release workflow requires the tagged commit to be in main's history, checks the manifest and lockfile, runs release verification and builds the universal VSIX. It verifies the checksum, creates a draft GitHub release with generated notes and both assets, then publishes it. Existing releases are never silently overwritten. If draft creation succeeded but publication failed, inspect the draft before retrying. Rerun failed jobs or dispatch Release for the existing version tag as appropriate; do not move an already-published tag.

Users can verify SHA256SUMS.txt with sha256sum -c on Linux, shasum -a 256 -c on macOS, or Get-FileHash -Algorithm SHA256 on Windows (compare the digest manually).

## Visual Studio Marketplace

Listing: [akmia51.devbridge](https://marketplace.visualstudio.com/items?itemName=akmia51.devbridge). The Marketplace job runs only when ENABLE_MARKETPLACE_PUBLISH is true, after successful GitHub publication.

Follow [Microsoft's trusted publishing guide](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing). Verify publisher ownership and configure a GitHub environment named marketplace, restricted to trusted version tags. Configure the publisher's Trusted Publishing policy for owner abdul-karim-mia, repository DevBridge, workflow release.yml and environment marketplace. The job uses OIDC and publishes the same checksum-verified VSIX; no stored PAT is required. A Marketplace failure does not retract the GitHub release. Changing publisher ID creates a different extension identity. Open VSX publication is separate and is not performed by this workflow.

## Release boundaries

Build jobs use read-only permissions, pinned action commits and separate publication permissions. Tracked-file hygiene is not a complete secret scanner. Review changes for private data, verify docs and links, and never bundle credentials or managed engine installations.

Device release checks must cover the actual target build: native consent, exact-window target restrictions, operator readiness, Pause/Resume/Stop, physical emergency shortcut, revocation, process-failure cleanup and ordinary reload. Test across supported platforms and record remaining gaps explicitly. Review upstream pinning, native prerequisites and third-party notices. See [ComputerUse validation](COMPUTER_USE.md#validation-status) and [automation internals](automation-integration.md).
