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
  test(`${engine}: visible Download, selection, preview and folder size; iPad share keeps its user gesture`, { skip: executablePath && existsSync(executablePath) ? false : `no ${engine}`, timeout: 90_000 }, async () => {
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
    }, { state });
    let planAsks = 0;
    let refusePlan = false;
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      const file = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
      if (existsSync(file)) return route.fulfill({ path: file });
      const api = url.pathname;
      if (api === '/api/fs/file') return route.fulfill({ body: 'Orbit notes\n', headers: { 'content-type': 'text/plain', 'content-length': '12' } });
      if (api === '/api/fs/archive/plan' && refusePlan) return route.fulfill({ status: 409, json: { error: 'a file changed; check the size and download again' } });
      const json = api === '/api/fs/list' ? { path: '/Atlas', parent: null, roots: ['/Atlas'], entries: names.map((name) => ({ name, type: 'file', size: 12, mtime: 0 })) } :
        api === '/api/fs/archive/plan' ? { name: 'Atlas.zip', files: url.searchParams.has('includeDependencies') ? 4 : 2, bytes: 5 * 1024 ** 3, skipped: 5, links: 2, excluded: url.searchParams.has('includeDependencies') ? 0 : 2, other: 0, unreadable: 1, revision: ++planAsks > 2 ? 'fresh' : url.searchParams.has('includeDependencies') ? 'included' : 'default' } :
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
        (globalThis as any).downloads.push({ name: a.download, path: new URL(a.href).searchParams.get('path'), revision: new URL(a.href).searchParams.get('revision') });
      }, true);
    });
    await files.getByText('2 selected', { exact: true }).waitFor();
    assert.equal(await files.getByRole('button', { name: 'Save or share…', exact: true }).count(), 0);
    const line = await files.evaluate((panel) => {
      const el = panel.querySelector('.fs-transfer')!;
      const before = (panel as HTMLElement).style.width;
      (panel as HTMLElement).style.width = '393px';
      const tops = [...el.children].map((c) => Math.round(c.getBoundingClientRect().top));
      const fits = el.scrollWidth <= el.clientWidth;
      (panel as HTMLElement).style.width = before;
      return { tops, fits };
    });
    assert.ok(line.fits && Math.max(...line.tops) - Math.min(...line.tops) < 16, `selection bar wraps at 393: ${JSON.stringify(line)}`);
    await files.locator('.fs-transfer').getByRole('button', { name: 'Download', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => (globalThis as any).downloads), names.map((name) => ({ name, path: '/Atlas/' + name, revision: null })));
    await files.locator('.fs-transfer').getByRole('button', { name: 'Cancel', exact: true }).click();
    if (process.env.AH_DOWNLOAD_SHOTS) {
      mkdirSync(process.env.AH_DOWNLOAD_SHOTS, { recursive: true });
      await files.screenshot({ path: join(process.env.AH_DOWNLOAD_SHOTS, `${engine.toLowerCase()}-files.png`) });
    }
    await files.getByRole('button', { name: names[0], exact: false }).first().click();
    await files.locator('.fs-preview').getByRole('link', { name: 'Download', exact: true }).waitFor();
    assert.equal(await files.locator('.fs-preview-path').innerText(), '/Atlas/');
    if (process.env.AH_DOWNLOAD_SHOTS) {
      mkdirSync(process.env.AH_DOWNLOAD_SHOTS, { recursive: true });
      await files.screenshot({ path: join(process.env.AH_DOWNLOAD_SHOTS, `${engine.toLowerCase()}-preview.png`) });
    }
    await files.locator('.fs-preview').getByRole('button', { name: 'Close', exact: true }).click();
    await files.getByRole('button', { name: 'This folder: more', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Download folder', exact: true }).click();
    const folder = page.getByRole('dialog', { name: 'Download folder', exact: true });
    await folder.getByText('Atlas.zip · 2 files · 5.0 GB before zip', { exact: true }).waitFor();
    await folder.getByText('2 links are left out.', { exact: true }).waitFor();
    await folder.getByText("1 file ah can't read is left out.", { exact: true }).waitFor();
    await folder.getByRole('checkbox', { name: 'Include .git and node_modules' }).check();
    await folder.getByText('Atlas.zip · 4 files · 5.0 GB before zip', { exact: true }).waitFor();
    // The press asks the plan again and goes on with the fresh revision.
    await folder.getByRole('button', { name: 'Download', exact: true }).click();
    await page.waitForFunction(() => (globalThis as any).downloads.at(-1)?.revision === 'fresh');
    // A refusal on the press is said in the sheet, not opened as JSON in a new tab.
    refusePlan = true;
    const before = await page.evaluate(() => (globalThis as any).downloads.length);
    await folder.getByRole('button', { name: 'Download', exact: true }).click();
    await folder.getByRole('alert').filter({ hasText: 'a file changed' }).waitFor();
    assert.equal(await page.evaluate(() => (globalThis as any).downloads.length), before);
    if (process.env.AH_DOWNLOAD_SHOTS) await folder.screenshot({ path: join(process.env.AH_DOWNLOAD_SHOTS, `${engine.toLowerCase()}-folder.png`) });
    await folder.getByRole('button', { name: 'Cancel', exact: true }).click();
    await ctx.close();

    // Home-screen iPad: the one Download button prepares, then a fresh tap opens the sheet.
    const ipad = await browser.newContext({
      viewport: { width: 834, height: 1112 }, hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    });
    const pad = await ipad.newPage();
    pad.setDefaultTimeout(10_000);
    await overHttp(pad);
    await pad.addInitScript(({ state }) => {
      localStorage.setItem('ah.view', 'gui');
      localStorage.setItem('ah.theme', 'light');
      localStorage.setItem('ah.panel', 'files');
      class Events extends EventTarget {
        readyState = 1;
        constructor(url: string) {
          super();
          setTimeout(() => {
            this.dispatchEvent(new Event('open'));
            this.dispatchEvent(new MessageEvent(url.includes('/feed/') ? 'snapshot' : 'state', { data: JSON.stringify(url.includes('/feed/') ? { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, floor: 0, head: 0, entries: [] } : state) }));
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
    await pad.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      const file = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
      if (existsSync(file)) return route.fulfill({ path: file });
      const api = url.pathname;
      if (api === '/api/fs/file') return route.fulfill({ body: 'Orbit notes\n', headers: { 'content-type': 'text/plain', 'content-length': '12' } });
      const json = api === '/api/fs/list' ? { path: '/Atlas', parent: null, roots: ['/Atlas'], entries: names.map((name) => ({ name, type: 'file', size: 12, mtime: 0 })) } :
        api.endsWith('/state') ? state : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? { ...fixture('capabilities'), features: FEATURES } :
        api.endsWith('/spaces') ? { ...fixture('spaces'), spaces: [] } : api.endsWith('/queue') || api.endsWith('/prompts') ? [] : { commits: [], prompts: [], snapshots: [], tasks: [], notes: [] };
      return route.fulfill({ json }).catch(() => {});
    });
    await pad.goto('http://ah.test/#abba1234?view=gui&panel=files');
    const padFiles = pad.locator('.fs');
    await padFiles.getByRole('button', { name: 'Select files', exact: true }).click();
    for (const name of names) await padFiles.getByRole('checkbox', { name: `Select ${name}`, exact: true }).check();
    const padDownload = padFiles.locator('.fs-transfer').getByRole('button', { name: 'Download', exact: true });
    await padDownload.click();
    await pad.waitForFunction(() => {
      const b = document.querySelector('.fs-transfer button:not([disabled])');
      return b?.textContent === 'Download';
    });
    await padDownload.click();
    assert.deepEqual(await pad.evaluate(() => (globalThis as any).shared), { names, active: true });
    await ipad.close();
  });
}
