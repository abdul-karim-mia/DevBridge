/**
 * Static site build; esbuild minifies the deployed assets. Source pages remain usable from file://.
 * Production origins come from SITE_URL or Vercel's stable production URL,
 * never the transient preview URL. Only the deployable files go to dist/.
 */
import { readFile, writeFile, mkdir, rm, cp, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { gzipSync } from 'node:zlib';
import { transform } from 'esbuild';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const out = join(root, 'dist');
const pages = ['index', 'features', 'tools', 'guide', 'security', 'download'];
const labels = ['Overview', 'Features', 'MCP tools', 'Setup guide', 'Security', 'Download'];
const repo = 'https://github.com/abdul-karim-mia/DevBridge';
const preview = process.env.VERCEL_ENV === 'preview' || process.env.VERCEL_ENV === 'development';
const rawOrigin =
  process.env.SITE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? 'https://' + process.env.VERCEL_PROJECT_PRODUCTION_URL
    : '');
let origin = '';
if (rawOrigin) {
  const url = new URL(rawOrigin);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw Error('SITE_URL must be an HTTPS origin without a path, query or credentials');
  }
  origin = url.origin;
}
if (process.env.VERCEL_ENV === 'production' && !origin) {
  throw Error('Set SITE_URL or expose Vercel system environment variables for production SEO.');
}
const indexable = !!origin && !preview;
const route = (name) => (name === 'index' ? '/' : '/' + name);
const absolute = (name) => origin + route(name);
const escape = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
const tag = (name, value, property = false) =>
  '<meta ' +
  (property ? 'property' : 'name') +
  '="' +
  name +
  '" content="' +
  escape(value) +
  '" />';
const jsonld = (data) =>
  '<script type="application/ld+json">' +
  JSON.stringify(data).replace(/</g, '\\u003c') +
  '</script>';

await rm(out, { recursive: true, force: true });
await mkdir(join(out, 'assets'), { recursive: true });
await cp(join(root, 'assets'), join(out, 'assets'), { recursive: true });
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_LICENSES']) {
  await cp(join(root, file), join(out, file), { recursive: true });
}
// Google Search Console requires the original filename and unmodified payload at the site root.
// Only copy recognized verification filenames, never arbitrary files from the source directory.
for (const entry of await readdir(root, { withFileTypes: true })) {
  if (!entry.isFile() || !/^google[a-f0-9]+\.html$/i.test(entry.name)) continue;
  const payload = await readFile(join(root, entry.name));
  if (payload.toString('utf8').trim() !== 'google-site-verification: ' + entry.name)
    throw Error('Invalid Google verification file: ' + entry.name);
  await writeFile(join(out, entry.name), payload);
}
// Use a real parser for minification; hash the exact deployed content.
const assets = {};
for (const file of ['site.css', 'site.js']) {
  const source = await readFile(join(root, 'assets', file), 'utf8');
  const content = (
    await transform(source, {
      loader: file.endsWith('.css') ? 'css' : 'js',
      minify: true,
      target: 'es2022',
      legalComments: 'inline',
    })
  ).code;
  const hash = createHash('sha256').update(content).digest('hex').slice(0, 12);
  const [name, ext] = file.split('.');
  const hashed = name + '.' + hash + '.' + ext;
  assets[file] = hashed;
  await writeFile(join(out, 'assets', hashed), content);
  await rm(join(out, 'assets', file));
  console.log(hashed + ': ' + gzipSync(content).length + ' gzip bytes');
}
for (const [i, page] of pages.entries()) {
  let html = await readFile(join(root, page + '.html'), 'utf8');
  const title = html.match(/<title>([\s\S]*?)<\/title>/)?.[1].trim();
  const description = html.match(/<meta\s+name="description"\s+content="([^"]+)"/)?.[1];
  if (!title || !description) throw Error('Missing SEO metadata: ' + page);
  const meta = [
    tag('robots', indexable ? 'index, follow, max-image-preview:large' : 'noindex, follow'),
    tag('og:type', 'website', true),
    tag('og:site_name', 'DevBridge', true),
    tag('og:locale', 'en_US', true),
    tag('og:title', title, true),
    tag('og:description', description, true),
    tag('twitter:card', 'summary_large_image'),
    tag('twitter:title', title),
    tag('twitter:description', description),
  ];
  if (origin) {
    meta.push(
      '<link rel="canonical" href="' + absolute(page) + '" />',
      tag('og:url', absolute(page), true),
      tag('og:image', origin + '/assets/social.png', true),
      tag('og:image:type', 'image/png', true),
      tag('og:image:width', '1200', true),
      tag('og:image:height', '630', true),
      tag('og:image:alt', 'DevBridge: Connect AI to VS Code. Keep your rules.', true),
      tag('twitter:image', origin + '/assets/social.png'),
      tag('twitter:image:alt', 'DevBridge: Connect AI to VS Code. Keep your rules.'),
    );
    const nodes = [
      { '@type': 'WebSite', '@id': origin + '/#website', name: 'DevBridge', url: origin + '/' },
    ];
    if (page === 'index') {
      nodes.push({
        '@type': 'SoftwareApplication',
        '@id': origin + '/#application',
        name: 'DevBridge',
        url: origin + '/',
        description,
        applicationCategory: 'DeveloperApplication',
        operatingSystem: 'Windows, macOS, Linux',
        isAccessibleForFree: true,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        downloadUrl: repo + '/releases/latest',
        license: 'https://opensource.org/license/mit',
        softwareRequirements:
          'Visual Studio Code 1.96+ or compatible VSIX editors (Cursor, Windsurf, VSCodium, Trae, Kiro, Positron)',
      });
    }
    nodes.push({
      '@type': 'WebPage',
      '@id': absolute(page) + '#webpage',
      url: absolute(page),
      name: title,
      description,
      isPartOf: { '@id': origin + '/#website' },
    });
    if (i > 0)
      nodes.push({
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'DevBridge', item: origin + '/' },
          { '@type': 'ListItem', position: 2, name: labels[i], item: absolute(page) },
        ],
      });
    meta.push(jsonld({ '@context': 'https://schema.org', '@graph': nodes }));
  }
  // The public deployment uses clean, root-relative routes. Source links stay relative.
  html = html.replace(
    /href="(index|features|tools|guide|security|download)\.html(#[^"]*)?"/g,
    (_, name, hash = '') => 'href="' + route(name) + hash + '"',
  );
  html = html.replace(
    /(href|src)="assets\/(site\.css|site\.js)"/g,
    (_, attr, file) => attr + '="/assets/' + assets[file] + '"',
  );
  html = html.replace('</head>', '  ' + meta.join('\n    ') + '\n  </head>');
  await writeFile(join(out, page + '.html'), html);
}
let notFound = await readFile(join(root, '404.html'), 'utf8');
notFound = notFound
  .replace(
    /href="(index|features|tools|guide|security|download)\.html(#[^"]*)?"/g,
    (_, name, hash = '') => 'href="' + route(name) + hash + '"',
  )
  .replace(
    /(href|src)="assets\/(site\.css|site\.js)"/g,
    (_, attr, file) => attr + '="/assets/' + assets[file] + '"',
  )
  .replace('</head>', '  ' + tag('robots', 'noindex, follow') + '\n  </head>');
await writeFile(join(out, '404.html'), notFound);
const lastmod = new Date().toISOString().slice(0, 10);
const sitemap =
  '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
  pages
    .map(
      (page) =>
        '  <url><loc>' + escape(absolute(page)) + '</loc><lastmod>' + lastmod + '</lastmod></url>',
    )
    .join('\n') +
  '\n</urlset>\n';
if (indexable) await writeFile(join(out, 'sitemap.xml'), sitemap);
await writeFile(
  join(out, 'robots.txt'),
  'User-agent: *\nAllow: /\n' + (indexable ? 'Sitemap: ' + origin + '/sitemap.xml\n' : ''),
);
console.log(
  'Built ' +
    pages.length +
    ' static pages; ' +
    (indexable ? 'indexable at ' + origin : 'noindex preview/local build'),
);
