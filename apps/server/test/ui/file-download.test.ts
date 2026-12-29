// File transfers on the built page. No real host, home path or session.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Browser } from 'playwright-core';
import { build } from 'vite';
import { chrome } from './reviewHost.ts';
import { overHttp } from './overHttp.ts';
import { withoutWorker } from './withoutWorker.ts';
import { FEATURES } from '../../server/features.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (f: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', f + '.json'), 'utf8'));
const engines = [['Chromium', chromium, chrome], ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()], ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()]] as const;
let dist = process.env.AH_UI_DIST || '';
let made = '';
const browsers: Browser[] = [];
const names = ['Orbit notes.txt', 'Atlas 🌍 "draft".txt'];
const base = fixture('state');
const window = { ...base.windows[0], uid: 'abba1234', name: 'Atlas', title: 'Atlas', cwd: '/Atlas', hostId: null, supervision: null, space: null };
const state = { ...base, features: FEATURES, windows: [window], jobs: null };

before(async () => {
  if (dist) return;
  made = dist = mkdtempSync(join(tmpdir(), 'ah-download-'));
  await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
});
after(async () => {
  for (const b of browsers) await b.close();
  if (made) rmSync(made, { recursive: true, force: true });
});

for (const [engine, type, executablePath] of engines) {
  test(`${engine}: visible Download, selection and preview; iPad share keeps its user gesture`, { timeout: 90_000 }, async () => {
    const browser = withoutWorker(await type.launch({ executablePath }));
    browsers.push(browser);
    const ctx = await browser.newContext({ viewport: { width: 1024, height: 900 }, hasTouch: true });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    await overHttp(page);
    await page.addInitScript(({ state }) => {
      localStorage.setItem('ah.view', 'gui');
      localStorage.setItem('ah.theme', 'light');
      localStorage.setItem('ah.panel', 'files');
      class Events extends EventTarget {
        readyState = 1;
        constructor(url: string) {
          super();
          setTimeout(() => {
            this.dispatchEvent(new Event('open'));
            this.dispatchEvent(new MessageEvent(url.includes('/feed/') ? 'snapshot' : 'state', { data: JSON.stringify(url.includes('/feed/') ? { type: 'snapshot', harness: 'claude', hasOlder: false, entries: [] } : state) }));
          }, 20);
        }
        close() {}
      }
      globalThis.EventSource = Events as unknown as typeof EventSource;
      Object.defineProperty(navigator, 'standalone', { value: true });
      Object.defineProperty(navigator, 'canShare', { value: ({ files }: ShareData) => !!files?.length });
      Object.defineProperty(navigator, 'share', { value: async ({ files }: ShareData) => {
        (globalThis as any).shared = { names: files!.map((f) => f.name), active: navigator.userActivation?.isActive };
      } });
    }, { state });
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      const file = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
      if (existsSync(file)) return route.fulfill({ path: file });
      const api = url.pathname;
      if (api === '/api/fs/file') return route.fulfill({ body: 'Orbit notes\n', headers: { 'content-type': 'text/plain', 'content-length': '12' } });
      const json = api === '/api/fs/list' ? { path: '/Atlas', parent: null, roots: ['/Atlas'], entries: names.map((name) => ({ name, type: 'file', size: 12, mtime: 0 })) } :
        api === '/api/fs/archive/plan' ? { name: 'Atlas.zip', files: url.searchParams.has('includeDependencies') ? 4 : 2, bytes: 5 * 1024 ** 3, skipped: 2, revision: url.searchParams.has('includeDependencies') ? 'included' : 'default' } :
        api.endsWith('/state') ? state : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? { ...fixture('capabilities'), features: FEATURES } :
        api.endsWith('/spaces') ? { ...fixture('spaces'), spaces: [] } : api.endsWith('/queue') || api.endsWith('/prompts') ? [] : { commits: [], prompts: [], snapshots: [], tasks: [], notes: [] };
      return route.fulfill({ json }).catch(() => {});
    });
    await page.goto('http://ah.test/#abba1234?view=gui&panel=files');
    const files = page.locator('.fs');
    await files.getByRole('button', { name: names[0], exact: false }).first().waitFor();
    const download = files.getByRole('link', { name: `Download ${names[0]}`, exact: true });
    assert.equal(await download.innerText(), 'Download');
    assert.equal(await download.getAttribute('download'), names[0]);
    assert.equal(new URL((await download.getAttribute('href'))!, 'http://ah.test').searchParams.get('path'), '/Atlas/' + names[0]);
    await files.getByRole('button', { name: 'Select files', exact: true }).click();
    for (const name of names) await files.getByRole('checkbox', { name: `Select ${name}`, exact: true }).check();
    await page.evaluate(() => {
      (globalThis as any).downloads = [];
      document.addEventListener('click', (e) => {
        const a = (e.target as HTMLElement)?.closest<HTMLAnchorElement>('a[download]');
        if (!a) return;
        e.preventDefault();
        (globalThis as any).downloads.push({ name: a.download, path: new URL(a.href).searchParams.get('path') });
      }, true);
    });
    await files.getByRole('button', { name: 'Download 2 files', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => (globalThis as any).downloads), names.map((name) => ({ name, path: '/Atlas/' + name })));
    await files.getByRole('button', { name: 'Save or share…', exact: true }).click();
    await page.getByRole('button', { name: 'Share 2 files', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => (globalThis as any).shared), { names, active: true });
    if (process.env.AH_DOWNLOAD_SHOTS) {
      mkdirSync(process.env.AH_DOWNLOAD_SHOTS, { recursive: true });
      await files.screenshot({ path: join(process.env.AH_DOWNLOAD_SHOTS, `${engine.toLowerCase()}-files.png`) });
    }
    await files.getByRole('button', { name: names[0], exact: false }).first().click();
    await files.locator('.fs-preview').getByRole('link', { name: 'Download', exact: true }).waitFor();
    await files.locator('.fs-preview-path').filter({ hasText: names[0] }).waitFor();
    if (process.env.AH_DOWNLOAD_SHOTS) {
      mkdirSync(process.env.AH_DOWNLOAD_SHOTS, { recursive: true });
      await files.screenshot({ path: join(process.env.AH_DOWNLOAD_SHOTS, `${engine.toLowerCase()}-preview.png`) });
    }
    await ctx.close();
  });
}
