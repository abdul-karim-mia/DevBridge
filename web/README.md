# DevBridge website

A responsive, static product website with six independently crawlable HTML pages. Open `index.html` directly to preview the source, or use the static production build.

## Deploy on Vercel

Import `abdul-karim-mia/DevBridge` into Vercel. Set:

- Production branch: `main`
- Root Directory: `web`
- Framework Preset: Other
- Build Command: `node scripts/build.mjs`
- Output Directory: `dist`
- Install Command: npm ci --ignore-scripts --no-audit --no-fund

The included vercel.json sets the build, explicit clean-page routes and security/cache headers. Google Search Console verification HTML files are copied byte-for-byte to the deployment root and retain their literal .html URLs; they are not included in the sitemap. Enable automatic exposure of system environment variables so the build can read VERCEL_PROJECT_PRODUCTION_URL (production site: `https://devbridge-vscode.vercel.app/`). For a preferred custom domain, set SITE_URL to the HTTPS origin (no trailing path), in the Production environment, then redeploy. SITE_URL overrides the default production hostname. Preview deployments get noindex and do not publish a sitemap.

The deployment build generates the canonical URLs, Open Graph/Twitter card metadata, JSON-LD and sitemap.xml from the stable production origin. It never uses the transient deployment hostname for canonicals. If production lacks a hostname, the build fails rather than publishing incorrect metadata. For a local build with no hostname, the generated pages are noindex.

After deployment, verify the homepage, all clean routes, robots.txt and sitemap.xml; submit the sitemap in Google Search Console, and inspect the production URLs. The schema describes the actual software; there are no invented review ratings.

## Pages

- Overview: interactive control-center illustration and connection architecture.
- Features: control-center views, workspace and provider capabilities.
- Tools: searchable nine-core-tool MCP reference and optional device tools and a copyable example.
- Setup: installation, connection steps, client formats and troubleshooting.
- Security: permission model, credential lifecycle and limitations.
- Download: Marketplace installation, latest GitHub release, checksum guidance and source links.

## Development

From the repository root:

```powershell
npm run web:build
node tests/test-web-build.cjs
node tests/run-web.cjs "C:\Program Files\Google\Chrome\Application\chrome.exe"
```

Supply the actual Chrome/Chromium path on your system. Browser fixtures test 320, 360, 480, 768, 1024, 1440 and 1920px viewports. The build checks unique titles and descriptions, canonical/structured data consistency, sitemap routes, preview indexing policy, local assets and compressed size budgets. These checks run in CI.

The source pages are directly usable with no build step; production uses a Node build with pinned build-only esbuild to generate SEO metadata and content-hashed CSS/JS. No analytics, external fonts, backend or runtime library. esbuild is only a build-time dependency. JavaScript enhances the theme, mobile navigation, illustration, search and copying. Content and navigation are available without JavaScript.

Artwork is bundled locally. See THIRD_PARTY_NOTICES.md and THIRD_PARTY_LICENSES. Example editor and control-center data are fictional. The website and generated output are excluded from the extension VSIX.
