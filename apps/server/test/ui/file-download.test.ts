// File transfers on the built page. No real host, home path or session.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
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
// A real one-file zip (log.txt), so a downloaded folder can be opened with unzip -t.
const zip = Buffer.from('UEsDBBQAAAAAAI+lnV0ORdhmBQAAAAUAAAAHAAAAbG9nLnR4dGxpbmUKUEsBAhQDFAAAAAAAj6WdXQ5F2GYFAAAABQAAAAcAAAAAAAAAAAAAAIABAAAAAGxvZy50eHRQSwUGAAAAAAEAAQA1AAAAKgAAAAAA', 'base64');
const base = fixture('house-state');
const window = { ...base.windows[2], uid: 'abba1234', name: 'Atlas', title: 'Atlas', cwd: '/Atlas', host: null, hostId: null, supervision: null, space: null, status: 'idle', project: 'Atlas', projectPath: '/Atlas' };
const state = { ...base, features: FEATURES, windows: [window], jobs: null, history: [], notices: null, interruptions: null, review: null };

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
    const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, hasTouch: true, acceptDownloads: true });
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
          if (!url.includes('/feed/')) (globalThis as any).streams = ((globalThis as any).streams ?? 0) + 1;
          setTimeout(() => {
            this.dispatchEvent(new Event('open'));
            this.dispatchEvent(new MessageEvent(url.includes('/feed/') ? 'snapshot' : 'state', { data: JSON.stringify(url.includes('/feed/') ? { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, floor: 0, head: 0, entries: [] } : state) }));
          }, 20);
        }
        close() {}
      }
      globalThis.EventSource = Events as unknown as typeof EventSource;
    }, { state });
    let refusePlan = false;
    let refuseArchive = false;
    // A folder an agent is working in: its log is written every 100 ms, so the
    // revision moves between the page's plan and the server's own plan. The flag
    // holds the press's plan for 3 s, as a 60,000-file folder would.
    let logRevision = 0;
    const logTimer = setInterval(() => { logRevision++; }, 100); logTimer.unref();
    let holdPlan = false;
    let archiveAsks = 0;
    let archiveServed: Buffer | null = null;
    let draft: unknown = null;
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      const file = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
      if (existsSync(file)) return route.fulfill({ path: file });
      const api = url.pathname;
      if (api.endsWith('/draft')) {
        if (route.request().method() === 'PUT') { const body = route.request().postDataJSON(); draft = body.text ? { text: body.text, at: Date.now(), device: 'test', client: body.client } : null; }
        return route.fulfill({ json: { draft } });
      }
      if (api === '/api/fs/file') return route.fulfill({ body: 'Orbit notes\n', headers: { 'content-type': 'text/plain', 'content-length': '12' } });
      if (api === '/api/fs/archive/plan' && refusePlan) return route.fulfill({ status: 409, json: { error: 'a file changed; check the size and download again' } });
      if (api === '/api/fs/archive/plan' && holdPlan) await new Promise((r) => setTimeout(r, 3000));
      if (api === '/api/fs/archive') {
        archiveAsks++;
        if (refuseArchive) return route.fulfill({ status: 409, json: { error: 'the folder is gone' } });
        const asked = url.searchParams.get('revision');
        if (asked !== null && asked !== String(logRevision)) return route.fulfill({ status: 409, json: { error: 'a file changed; check the size and download again' } });
        archiveServed = zip;
        return route.fulfill({ body: zip, headers: { 'content-type': 'application/zip', 'content-length': String(zip.length), 'content-disposition': 'attachment; filename="Atlas.zip"' } });
      }
      const json = api === '/api/fs/list' ? { path: '/Atlas', parent: null, roots: ['/Atlas'], entries: names.map((name) => ({ name, type: 'file', size: 12, mtime: 0 })) } :
        api === '/api/fs/archive/plan' ? { name: 'Atlas.zip', files: url.searchParams.has('includeDependencies') ? 4 : 2, bytes: 5 * 1024 ** 3, skipped: 5, links: 2, excluded: url.searchParams.has('includeDependencies') ? 0 : 2, other: 0, unreadable: 1, revision: String(logRevision) } :
        api.endsWith('/state') ? state : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? { ...fixture('capabilities'), features: FEATURES } :
        api.endsWith('/spaces') ? { ...fixture('spaces'), spaces: [] } : api.endsWith('/prompts') ? { prompts: [] } : /\/(queue|projects|commands|files|chats|worktrees|complete|subscriptions)$/.test(api) ? [] : { commits: [], prompts: [], snapshots: [], tasks: [], notes: [] };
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
        const href = new URL(a.href);
        (globalThis as any).downloads.push({ name: a.download, path: href.searchParams.get('path'), revision: href.searchParams.get('revision'), target: a.target, pathname: href.pathname });
        if (href.pathname !== '/api/fs/archive') e.preventDefault();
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
    assert.deepEqual(await page.evaluate(() => (globalThis as any).downloads), names.map((name) => ({ name, path: '/Atlas/' + name, revision: null, target: '_blank', pathname: '/api/fs/file' })));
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
    const box = page.locator('.composer textarea');
    await box.pressSequentially('words stay here');
    await files.getByRole('button', { name: 'This folder: more', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Download folder', exact: true }).click();
    const folder = page.getByRole('dialog', { name: 'Download folder', exact: true });
    await folder.getByText('Atlas.zip · 2 files · 5.0 GB before zip', { exact: true }).waitFor();
    await folder.getByText('2 links are left out.', { exact: true }).waitFor();
    await folder.getByText("1 file ah can't read is left out.", { exact: true }).waitFor();
    await folder.getByRole('checkbox', { name: 'Include .git and node_modules' }).check();
    await folder.getByText('Atlas.zip · 4 files · 5.0 GB before zip', { exact: true }).waitFor();
    // One press in a folder that keeps changing, its plan held 3 s: one zip,
    // no revision sent for the server to compare, no new tab for a pop-up
    // blocker to refuse after the wait.
    holdPlan = true;
    await folder.getByRole('button', { name: 'Download', exact: true }).click();
    holdPlan = false;
    // The one archive answer is a zip that opens, not a 409 in a new tab.
    for (let i = 0; i < 50 && !archiveServed; i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(archiveServed);
    const zipPath = join(mkdtempSync(join(tmpdir(), 'ah-zip-')), 'Atlas.zip');
    writeFileSync(zipPath, archiveServed);
    await promisify(execFile)('unzip', ['-t', zipPath]);
    assert.equal(archiveAsks, 1);
    // A refusal on the press is said in the sheet, not opened as JSON in a new tab.
    refusePlan = true;
    const before = await page.evaluate(() => (globalThis as any).downloads.length);
    await folder.getByRole('button', { name: 'Download', exact: true }).click();
    await folder.getByRole('alert').filter({ hasText: 'a file changed' }).waitFor();
    assert.equal(await page.evaluate(() => (globalThis as any).downloads.length), before);
    assert.equal(archiveAsks, 1);
    // The plan answers and the archive then refuses: a download that never
    // starts, not a page change to a line of JSON. Address, open session,
    // state stream and the words in the box all stay.
    refusePlan = false;
    refuseArchive = true;
    await new Promise((r) => setTimeout(r, 700));
    const address = page.url();
    const streams = await page.evaluate(() => (globalThis as any).streams);
    await folder.getByRole('button', { name: 'Download', exact: true }).click();
    for (let i = 0; i < 50 && archiveAsks < 2; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(archiveAsks, 2);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(page.url(), address);
    assert.equal(await page.evaluate(() => (globalThis as any).streams), streams);
    assert.equal(await box.inputValue(), 'words stay here');
    await folder.getByText('Atlas.zip · 4 files · 5.0 GB before zip', { exact: true }).waitFor();
    const frame = await page.evaluate(() => document.querySelector('iframe')?.src ?? '');
    assert.equal(new URL(frame).pathname, '/api/fs/archive');
    assert.equal(new URL(frame).searchParams.get('revision'), null);
    clearInterval(logTimer);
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
    let padPlanAsks = 0;
    await pad.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      const file = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
      if (existsSync(file)) return route.fulfill({ path: file });
      const api = url.pathname;
      if (api === '/api/fs/file') return route.fulfill({ body: 'Orbit notes\n', headers: { 'content-type': 'text/plain', 'content-length': '12' } });
      if (api === '/api/fs/archive') {
        await new Promise((r) => setTimeout(r, 800));
        return route.fulfill({ body: zip, headers: { 'content-type': 'application/zip', 'content-length': String(zip.length), 'content-disposition': 'attachment; filename="Atlas.zip"' } });
      }
      const json = api === '/api/fs/list' ? { path: '/Atlas', parent: null, roots: ['/Atlas'], entries: names.map((name) => ({ name, type: 'file', size: 12, mtime: 0 })) } :
        api === '/api/fs/archive/plan' ? { name: 'Atlas.zip', files: 2, bytes: zip.length, skipped: 0, links: 0, excluded: 0, other: 0, unreadable: 0, revision: String(++padPlanAsks) } :
        api.endsWith('/state') ? state : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? { ...fixture('capabilities'), features: FEATURES } :
        api.endsWith('/spaces') ? { ...fixture('spaces'), spaces: [] } : api.endsWith('/draft') ? { draft: null } : api.endsWith('/prompts') ? { prompts: [] } : /\/(queue|projects|commands|files|chats|worktrees|complete|subscriptions)$/.test(api) ? [] : { commits: [], prompts: [], snapshots: [], tasks: [], notes: [] };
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
    // The folder too, on the home screen: press, Preparing…, second press, and
    // the sheet gets the zip. The plan's revision moves on every ask, as a
    // working folder's does; the press must not abort itself.
    await padFiles.locator('.fs-transfer').getByRole('button', { name: 'Cancel', exact: true }).click();
    await padFiles.getByRole('button', { name: 'This folder: more', exact: true }).click();
    await pad.getByRole('menuitem', { name: 'Download folder', exact: true }).click();
    const padFolder = pad.getByRole('dialog', { name: 'Download folder', exact: true });
    await padFolder.getByText('Atlas.zip · 2 files', { exact: false }).waitFor();
    const padFolderDownload = padFolder.getByRole('button', { name: 'Download', exact: true });
    await padFolderDownload.click();
    await padFolder.getByRole('button', { name: /Preparing/ }).waitFor();
    await pad.waitForFunction(() => {
      const b = [...document.querySelectorAll('.folder-download-actions button')].find((x) => x.textContent === 'Download');
      return !!b && !(b as HTMLButtonElement).disabled;
    });
    await padFolderDownload.click();
    assert.deepEqual(await pad.evaluate(() => (globalThis as any).shared), { names: ['Atlas.zip'], active: true });
    await ipad.close();
  });
}
