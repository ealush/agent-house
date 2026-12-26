// What a session's host answers (its pull request, the pictures of its conversation) is drawn as
// links, and that host may be another machine of the House: only web addresses and pictures become
// one. The components themselves, rendered by Vite as the page's.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';

let vite: ViteDevServer;
before(async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  vite = await createServer({ root, configFile: false, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } });
});
after(() => vite?.close());

const draw = (C: unknown, props: object) => renderToStaticMarkup(createElement(C as ComponentType<any>, props));
const HOSTILE = ['vscode://file/etc/passwd', 'javascript:alert(1)', 'data:text/html,hi', 'ssh://x', '//elsewhere.example/x', ' https://x.example'];

test('a pull request links only to a page on the web', async () => {
  const { PullAnchor } = await vite.ssrLoadModule('/web/PullAnchor.tsx');
  const { GitHubLink } = await vite.ssrLoadModule('/web/GitHubLink.tsx');
  const url = 'https://github.com/me/proj/pull/2';
  assert.match(draw(PullAnchor, { url, number: 2, children: '#2' }), /href="https:\/\/github\.com\/me\/proj\/pull\/2"/);
  assert.match(draw(GitHubLink, { url, number: 2 }), /href="https:/);
  for (const bad of HOSTILE) {
    assert.equal(draw(PullAnchor, { url: bad, number: 2, className: 'pill', children: '#2' }), '<span class="pill">#2</span>', bad);
    assert.equal(draw(GitHubLink, { url: bad, number: 2 }), '', bad);
  }
});

test('a picture is one on the web, a path on this ah or the picture itself', async () => {
  const { Pictures } = await vite.ssrLoadModule('/web/gui/Gallery.tsx');
  for (const src of ['data:image/png;base64,AA==', '/api/fs/file?path=%2Fa.png', 'https://x.example/a.png']) {
    const html = draw(Pictures, { pictures: [{ src, name: 'One' }] });
    assert.ok(html.includes(`href="${src}"`) && html.includes(`src="${src}"`), html);
  }
  for (const src of HOSTILE) {
    const html = draw(Pictures, { pictures: [{ src, name: 'One' }] });
    assert.ok(!/(?:href|src)=/.test(html) && html.includes('alt="One"'), html);
  }
});
