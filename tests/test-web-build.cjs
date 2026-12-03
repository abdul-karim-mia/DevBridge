/** Verify the production output, preview indexing policy and page budgets. */
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { gzipSync } = require('node:zlib');
const web = path.resolve(__dirname, '../web');
const dist = path.join(web, 'dist');
const origin = 'https://devbridge.example.test';
const pages = ['index', 'features', 'tools', 'guide', 'security', 'download'];
const route = (page) => (page === 'index' ? '/' : '/' + page);
const read = (file) => fs.readFileSync(path.join(dist, file), 'utf8');

function build(env) {
  const clean = { ...process.env };
  for (const key of ['SITE_URL', 'VERCEL_ENV', 'VERCEL_PROJECT_PRODUCTION_URL']) delete clean[key];
  execFileSync(process.execPath, [path.join(web, 'scripts/build.mjs')], {
    env: { ...clean, ...env },
    stdio: 'pipe',
  });
  // Verification files must remain byte-for-byte identical and retain their .html URLs.
  for (const name of fs.readdirSync(web).filter((name) => /^google[a-f0-9]+\.html$/i.test(name))) {
    assert.deepEqual(fs.readFileSync(path.join(dist, name)), fs.readFileSync(path.join(web, name)));
  }
}
try {
  build({ SITE_URL: origin, VERCEL_ENV: 'production' });
  const routing = JSON.parse(fs.readFileSync(path.join(web, 'vercel.json'), 'utf8'));
  assert.equal(routing.cleanUrls, false, 'Google verification needs literal .html URLs');
  for (const page of pages.filter((page) => page !== 'index')) {
    assert.ok(
      routing.rewrites.some(
        (rule) => rule.source === route(page) && rule.destination === route(page) + '.html',
      ),
    );
  }
  const titles = new Set();
  const descriptions = new Set();
  const assets = fs
    .readdirSync(path.join(dist, 'assets'))
    .filter((name) => /site\.[a-f0-9]{12}\.(css|js)$/.test(name));
  assert.equal(assets.length, 2);
  const assetSize = assets.reduce(
    (n, name) => n + gzipSync(fs.readFileSync(path.join(dist, 'assets', name))).length,
    0,
  );
  assert.ok(assetSize < 12000, 'Shared CSS/JS exceeds 12 KB gzip');
  for (const page of pages) {
    const html = read(page + '.html');
    const startup = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    const hash = createHash('sha256').update(startup).digest('base64');
    assert.ok(
      fs.readFileSync(path.join(web, 'vercel.json'), 'utf8').includes("'sha256-" + hash + "'"),
      'Startup script CSP hash mismatch',
    );
    const title = html.match(/<title>([^<]+)<\/title>/)[1];
    const description = html.match(/<meta\s+name="description"\s+content="([^"]+)"/)[1];
    assert.ok(title.length >= 25 && title.length <= 75, page + ' title length');
    assert.ok(description.length >= 100 && description.length <= 165, page + ' description length');
    titles.add(title);
    descriptions.add(description);
    assert.equal((html.match(/<h1\b/g) || []).length, 1);
    assert.ok(html.includes('href="' + origin + route(page) + '"'));
    assert.ok(html.includes('content="index, follow, max-image-preview:large"'));
    assert.ok(html.includes('content="' + origin + '/assets/social.png"'));
    const structured = JSON.parse(
      html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1],
    );
    assert.equal(structured['@context'], 'https://schema.org');
    assert.ok(
      structured['@graph'].some((x) => x['@type'] === 'WebPage' && x.url === origin + route(page)),
    );
    assert.ok(
      structured['@graph'].some(
        (x) => x['@type'] === (page === 'index' ? 'SoftwareApplication' : 'BreadcrumbList'),
      ),
    );
    assert.ok(gzipSync(html).length + assetSize < 20000, page + ' core page exceeds 20 KB gzip');
    for (const match of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const url = match[1];
      if (/^[a-z]+:/i.test(url) || url.startsWith('#')) continue;
      const target = url.split('#')[0].replace(/^\//, '');
      const file = !target ? 'index.html' : pages.includes(target) ? target + '.html' : target;
      assert.ok(fs.existsSync(path.join(dist, file)), page + ': broken local link ' + url);
    }
  }
  assert.equal(titles.size, 6);
  assert.equal(descriptions.size, 6);
  const sitemap = read('sitemap.xml');
  assert.equal((sitemap.match(/<loc>/g) || []).length, 6);
  for (const page of pages) assert.ok(sitemap.includes('<loc>' + origin + route(page) + '</loc>'));
  assert.ok(read('robots.txt').includes('Sitemap: ' + origin + '/sitemap.xml'));
  const image = fs.readFileSync(path.join(dist, 'assets/social.png'));
  assert.equal(image.readUInt32BE(16), 1200);
  assert.equal(image.readUInt32BE(20), 630);
  assert.ok(image.length < 100000);
  console.log(
    'Production SEO: 6 unique titles/descriptions, canonical URLs, structured data, valid sitemap, local assets and gzip budgets passed.',
  );
  build({ VERCEL_ENV: 'preview', VERCEL_PROJECT_PRODUCTION_URL: 'devbridge.example.test' });
  for (const page of pages) assert.ok(read(page + '.html').includes('content="noindex, follow"'));
  assert.ok(!fs.existsSync(path.join(dist, 'sitemap.xml')));
  assert.ok(!read('robots.txt').includes('Sitemap:'));
  console.log('Preview noindex and sitemap exclusion passed.');
  build({ VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'devbridge.example.test' });
  assert.ok(read('index.html').includes('href="' + origin + '/"'));
  console.log('Vercel production hostname fallback passed.');
} finally {
  // Leave a safe local build rather than a fixture hostname in deployable files.
  build({});
}
