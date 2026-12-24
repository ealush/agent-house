#!/usr/bin/env node
// Builds the landing page (https://ealush.com/agent-house/) into site/dist: one HTML file with its CSS,
// JS and agent logos inlined, and the assets it uses. Node only, no dependencies.
//
//   node site/build.mjs            # build
//   node site/build.mjs --serve    # build, then serve it at http://127.0.0.1:4173/agent-house/
//
// It fails on a missing file, an unused one, or a link to a page or heading that isn't in this repository.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { APP_STORE, DESCRIPTION, REPO, TITLE, URL_BASE, page } from './src/page.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const dist = join(here, 'dist');
const assets = join(here, 'assets');
const read = (p) => readFileSync(join(here, p), 'utf8');
const problems = [];

/** A WebP's size in pixels, from its header (VP8, VP8L or VP8X). */
function webpSize(file) {
  const b = readFileSync(file);
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
  if (kind === 'VP8L') { const n = b.readUInt32LE(21); return [(n & 0x3fff) + 1, ((n >> 14) & 0x3fff) + 1]; }
  return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
}

const images = readdirSync(join(assets, 'img'));
/** Every AVIF of a picture as a srcset, smallest first. */
const srcset = (name) => images.map((f) => f.match(new RegExp(`^${name}-(\\d+)\\.avif$`))).filter(Boolean)
  .map((m) => [Number(m[1]), m[0]]).sort((a, b) => a[0] - b[0]).map(([w, f]) => `assets/img/${f} ${w}w`).join(', ');

/** A picture: AVIF in several widths, a WebP for old browsers, and its phone version when there is one. `first` is for the one on screen at load. */
function shot(name, alt, { sizes = '(max-width: 1240px) 92vw, 1160px', cls = '', first = false } = {}) {
  const [w, h] = webpSize(join(assets, `img/${name}.webp`));
  const small = images.includes(`${name}-s.webp`) ? webpSize(join(assets, `img/${name}-s.webp`)) : null;
  const narrow = small ? `<source media="(max-width: 700px)" type="image/avif" srcset="${srcset(`${name}-s`)}" sizes="92vw" width="${small[0]}" height="${small[1]}"><source media="(max-width: 700px)" srcset="assets/img/${name}-s.webp" width="${small[0]}" height="${small[1]}">` : '';
  const picture = `<picture>${narrow}<source type="image/avif" srcset="${srcset(name)}" sizes="${sizes}"><img src="assets/img/${name}.webp" width="${w}" height="${h}" alt="${alt}" ${first ? 'fetchpriority="high"' : 'loading="lazy" decoding="async"'}></picture>`;
  return `<div class="shot ${cls}">${picture}</div>`;
}

/** A silent clip: its last frame as a picture, which main.js covers with the video when it's on screen. */
function clip(name, alt, cls = '') {
  const small = existsSync(join(assets, `video/${name}-s.mp4`));
  const sizes = cls === 'phone' ? '300px' : undefined;
  return shot(name, alt, { cls: `clip ${cls}`, sizes }).replace(/<\/div>$/, `<button type="button" class="play" data-clip="assets/video/${name}.mp4"${small ? ` data-small="assets/video/${name}-s.mp4"` : ''} aria-label="Play the clip"></button></div>`);
}

/** An agent's logo, inline. One-color marks are drawn white for dark grounds: here they take the text's color. */
const logos = new Set();
function logo(id) {
  logos.add(id);
  if (id === 'vibe') return '<i class="logo" aria-hidden="true">V</i>';
  const svg = join(assets, `logos/${id}.svg`);
  if (!existsSync(svg)) return `<img class="logo" src="data:image/webp;base64,${readFileSync(join(assets, `logos/${id}.webp`)).toString('base64')}" width="32" height="32" alt="">`;
  let s = readFileSync(svg, 'utf8').replace(/<\?xml[^>]*>|<title>[^<]*<\/title>|<!--[\s\S]*?-->/g, '').replace(/\s*\n\s*/g, ' ').trim();
  if (['openai', 'grok', 'cursor', 'copilot', 'pi', 'goose', 'kimi'].includes(id)) s = s.replace(/fill="(#fff|white)"/g, 'fill="currentColor"');
  // Two logos on one page may name their gradients alike, and a logo may be drawn twice.
  const key = `${id}${logo.n = (logo.n ?? 0) + 1}`;
  s = s.replace(/\bid="([^"]+)"/g, `id="${key}-$1"`).replace(/url\(#([^)]+)\)/g, `url(#${key}-$1)`).replace(/href="#([^"]+)"/g, `href="#${key}-$1"`);
  return s.replace(/^<svg([^>]*)>/, (_, a) => `<svg class="logo" aria-hidden="true"${a.replace(/\s(class|width|height|role|style)="[^"]*"/g, '')}>`);
}

const squeezeCss = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').replace(/\s*([{};,>])\s*/g, '$1').replace(/;}/g, '}').trim();
const squeezeJs = (s) => s.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//')).join('\n');

const css = squeezeCss(read('src/style.css'));
const js = squeezeJs(read('src/main.js'));
const about = {
  '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'Agent House', url: URL_BASE, description: DESCRIPTION,
  applicationCategory: 'DeveloperApplication', operatingSystem: 'Linux, macOS, iOS, iPadOS', license: 'https://opensource.org/license/mit',
  image: `${URL_BASE}assets/og.png`, downloadUrl: `${URL_BASE}#install`, installUrl: APP_STORE, sameAs: [REPO, APP_STORE],
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, author: { '@type': 'Person', name: 'Evyatar Alush', url: 'https://ealush.com' },
};
const body = page({ shot, clip, logo }).trim();
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${TITLE}</title>
<meta name="description" content="${DESCRIPTION}">
<link rel="canonical" href="${URL_BASE}">
<meta name="theme-color" content="#ffffff">
<meta property="og:type" content="website"><meta property="og:url" content="${URL_BASE}"><meta property="og:site_name" content="Agent House">
<meta property="og:title" content="${TITLE}"><meta property="og:description" content="${DESCRIPTION}">
<meta property="og:image" content="${URL_BASE}assets/og.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="One Inbox for all your coding agents: the Agent House Inbox on a computer and a phone.">
<meta name="twitter:card" content="summary_large_image">
<meta name="apple-itunes-app" content="app-id=6834570872">
<link rel="icon" href="assets/icon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="assets/apple-touch-icon.png">
<link rel="preload" href="assets/fonts/rubik.woff2" as="font" type="font/woff2" crossorigin>
<style>${css}</style>
<script type="application/ld+json">${JSON.stringify(about)}</script>
</head>
<body>
${body}
<script>${js}</script>
</body>
</html>
`;

// Every file the page names is there, and every file that's there is named.
const inHtml = html.replaceAll(URL_BASE, '');
const used = new Set([...inHtml.matchAll(/assets\/[\w./-]+\.\w+/g)].map((m) => m[0].slice('assets/'.length)));
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [relative(assets, join(d, f))]));
const files = walk(assets).filter((f) => !f.startsWith('logos/'));
for (const f of used) if (!files.includes(f)) problems.push(`missing file: assets/${f}`);
for (const f of files) if (!used.has(f)) problems.push(`unused file: assets/${f}`);
for (const f of readdirSync(join(assets, 'logos'))) if (!logos.has(f.replace(/\.\w+$/, ''))) problems.push(`unused file: assets/logos/${f}`);

// Links into this repository name a file, and a heading, that exist in this checkout.
const slug = (h) => h.trim().toLowerCase().replace(/[`*]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
for (const [, path, hash] of html.matchAll(/href="https:\/\/github\.com\/ealush\/agent-house\/blob\/main\/([^"#]+)(?:#([^"]+))?"/g)) {
  const file = join(root, path);
  if (!existsSync(file)) { problems.push(`no such file in the repository: ${path}`); continue; }
  if (hash && !readFileSync(file, 'utf8').split('\n').some((l) => /^#+ /.test(l) && slug(l.replace(/^#+ /, '')) === hash)) problems.push(`no such heading: ${path}#${hash}`);
}
for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) if (!html.includes(`id="${id}"`)) problems.push(`no such section: #${id}`);

// The install steps and the agent's prompt are the README's, word for word.
const readme = readFileSync(join(root, 'README.md'), 'utf8');
for (const [, id, text] of html.matchAll(/<pre id="([\w-]+)"[^>]*><code>([\s\S]*?)<\/code>/g)) if (!readme.includes(text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'))) problems.push(`#${id} isn't what README.md says`);

if (problems.length) { console.error(problems.map((p) => `✗ ${p}`).join('\n')); process.exit(1); }

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
for (const f of files) cpSync(join(assets, f), join(dist, 'assets', f));
writeFileSync(join(dist, 'index.html'), html);
writeFileSync(join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${URL_BASE}</loc></url></urlset>\n`);
console.log(`built site/dist: index.html ${(html.length / 1024).toFixed(0)} KB, ${(gzipSync(html).length / 1024).toFixed(0)} KB gzipped, ${files.length} assets, ${createHash('sha256').update(html).digest('hex').slice(0, 8)}`);

if (process.argv.includes('--serve')) {
  const types = { html: 'text/html; charset=utf-8', avif: 'image/avif', webp: 'image/webp', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2', mp4: 'video/mp4', xml: 'application/xml' };
  const port = Number(process.env.PORT ?? 4173);
  http.createServer((req, res) => {
    let path;
    try { path = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end('Bad request'); return; }
    const name = path.replace(/^\/agent-house\/?/, '') || 'index.html';
    const file = join(dist, name);
    if (!path.startsWith('/agent-house') || !file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404).end('Not found'); return; }
    const data = readFileSync(file);
    const type = types[name.split('.').pop()] ?? 'application/octet-stream';
    const headers = { 'content-type': type, 'cache-control': 'max-age=600', 'accept-ranges': 'bytes' };
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (range) {
      const from = Number(range[1]), to = range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
      res.writeHead(206, { ...headers, 'content-range': `bytes ${from}-${to}/${data.length}`, 'content-length': to - from + 1 }).end(data.subarray(from, to + 1));
    } else if (/html|svg|xml/.test(type) && /gzip/.test(req.headers['accept-encoding'] ?? '')) res.writeHead(200, { ...headers, 'content-encoding': 'gzip' }).end(gzipSync(data));
    else res.writeHead(200, { ...headers, 'content-length': data.length }).end(data);
  }).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/agent-house/`));
}
