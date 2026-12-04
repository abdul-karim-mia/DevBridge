# Release process

Everyday CI runs one Linux / Node 22 verification job on pushes to main, pull requests and manual dispatch. Release tags run the same checks on Linux, Windows and macOS with Node 22, plus stable VS Code host tests on all three platforms, minimum supported VS Code and browser fixtures on Linux, and a verified universal VSIX package built on Windows x64 to embed the compiled Cua guard. Formatting, dependency audit, generated icons, tracked-file hygiene, workflow lint and website SEO checks run once on Linux. Additional Node 24, Intel macOS and ARM64 coverage is available through the manual Extended compatibility workflow; live provider smoke tests remain a separate opt-in workflow. No regression tests are removed.

## Publish a GitHub release

1. Update the version in package.json and package-lock.json (MCP server metadata reads the manifest automatically). Update CHANGELOG.md.
2. Run npm run format, npm run check and npm test. Commit and push to main.
3. Create and push a stable version tag that matches the manifest, for example:

```sh
git tag -a v0.11.2 -m "DevBridge v0.11.2"
git push origin v0.11.2
```

The release workflow requires the tagged commit to be in main's history. It runs the required release verification gates, downloads the verified package, checks its SHA-256, creates a draft GitHub release with generated notes and both assets, then publishes it. The tag must not already have a release. If publication fails after draft creation, inspect the draft before retrying; the workflow does not silently overwrite existing releases. To retry, rerun failed jobs or dispatch Release with the existing version tag selected. Do not move an already-published version tag.

Users can verify the download with sha256sum -c SHA256SUMS.txt (Linux), shasum -a 256 -c SHA256SUMS.txt (macOS), or Get-FileHash -Algorithm SHA256 on Windows. Compare the reported digest to SHA256SUMS.txt from the same release.

## Visual Studio Marketplace publication

Public listing: [DevBridge](https://marketplace.visualstudio.com/items?itemName=akmia51.devbridge).

GitHub Releases work without Marketplace setup. The Marketplace job is disabled unless the repository variable ENABLE_MARKETPLACE_PUBLISH is true.

Follow Microsoft's [publishing guide](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing). Register or confirm ownership of the publisher ID in package.json (currently akmia51; verify ownership before publishing). If changing that ID, note that VS Code treats the new publisher/extension pair as a different extension.

Create a GitHub environment named marketplace and restrict deployment to trusted version tags. Configure required reviewers where supported. In Marketplace publisher management, configure a Trusted Publishing policy with owner abdul-karim-mia, repository DevBridge, workflow release.yml and environment marketplace. Then set the repository variable ENABLE_MARKETPLACE_PUBLISH to true. The job requests an OIDC identity and publishes the exact verified VSIX; it does not need a stored PAT. GitHub release publication precedes Marketplace publication. A Marketplace failure does not retract the GitHub release.

For initial distribution, confirm publisher ownership and the production extension listing before enabling the publication job. The current publisher ID is not proof of Marketplace registration. Open VSX can accept a verified VSIX through an independently configured namespace and authorized access token; do not reuse Marketplace credentials. No public release or registry upload is performed by a local package build.

## Security and limitations

The workflow uses pinned action commits, read-only build permissions, a separate release write job and no credentials on pull request builds. The path hygiene check is not a complete secret scanner; review changes before pushing. The dependency audit includes dev dependencies and fails at high severity. Public-tunnel tests are deliberately excluded from CI because they need external provider setup.

## Device automation release checks

Review pinned upstream versions, native prerequisites and third-party notices. Run TypeScript checks, regression tests, responsive Chromium fixtures and isolated extension-host tests before packaging. Record native platform smoke-test gaps rather than claiming unverified support. Verify the packaged manifest version and documentation links; do not include managed engine installations or credentials in the VSIX.
