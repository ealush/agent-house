// A point and a pull request's name as the page draws them (web/gui/Points.tsx), rendered by Vite as the
// page's: where the host can't say how a pull request stands, or hasn't yet, nothing hints at more.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createElement, type ComponentType, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';

let vite: ViteDevServer;
before(async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  vite = await createServer({ root, configFile: false, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } });
});
after(() => vite?.close());

type Any = ComponentType<any>;
const pull = { repo: 'orbit/web', number: 12 };
const href = 'https://github.com/orbit/web/pull/12';

async function draw(pulls: object | undefined) {
  const { Point, PullChip } = (await vite.ssrLoadModule('/web/gui/Points.tsx')) as { Point: Any; PullChip: Any };
  const { GuiContext } = (await vite.ssrLoadModule('/web/gui/context.ts')) as { GuiContext: Any };
  const name: ReactNode = pulls ? createElement(PullChip, { pull, href }, '#12') : '#12';
  return renderToStaticMarkup(createElement(GuiContext, { value: { pulls } }, createElement(Point, { className: 'point', 'data-pull': 'orbit/web#12' }, name, ' The guide')));
}
const words = (html: string) => html.replace(/<[^>]+>/g, '');
const host = { repos: new Set(['orbit/web']), open() {} };

test('an older host: the plain bullet, and the name opens its review at once', async () => {
  const html = await draw({ ...host, stands: false });
  assert.match(html, /^<li class="point" data-pull="orbit\/web#12"><span class="point-mark" aria-hidden="true"><\/span>/, 'a dot: no picture in it, nothing to wait for');
  assert.match(html, /title="Open web#12 in Review"/);
  assert.doesNotMatch(html, /aria-haspopup|is-(pass|fail|pending|old)/);
  assert.equal(words(html), '#12 The guide');
});

test('not known yet: the same plain bullet; the name says it opens a card', async () => {
  const html = await draw({ ...host, stands: true });
  assert.match(html, /<span class="point-mark" aria-hidden="true"><\/span>/);
  assert.match(html, /aria-haspopup="dialog"/);
  assert.equal(words(html), '#12 The guide', 'the mark adds no words: an item is quoted and found by them');
});

test('a repository this host doesn’t review: the plain bullet', async () => {
  assert.match(await draw({ ...host, repos: new Set(['orbit/docs']), stands: true }).then((h) => h.slice(0, 200)), /<span class="point-mark" aria-hidden="true"><\/span>/);
  assert.match(await draw(undefined), /<span class="point-mark" aria-hidden="true"><\/span>#12 The guide/);
});
