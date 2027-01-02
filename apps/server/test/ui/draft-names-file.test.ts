// A draft with an attached file summarizes the attachment in Inbox rows and tooltips instead of printing its host path.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Browser } from 'playwright-core';
import { build } from 'vite';
import { overHttp } from './overHttp.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (name: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', `${name}.json`), 'utf8'));
const engines = [['Chromium', chromium, chrome], ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()], ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()]] as const;
const browsers = new Map<string, Browser>();
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
let made = '';
const now = new Date('2026-12-29T16:00:00Z');
const atSec = Math.floor(now.getTime() / 1000);
const photo = '/home/me/.local/state/ah/uploads/2026-12-29T12-00-00Z-photo.jpeg';
const notes = '/home/me/.local/state/ah/uploads/2026-12-29T12-00-00Z-notes.txt';

before(async () => {
  if (dist) return;
  dist = made = mkdtempSync(join(tmpdir(), 'ah-draft-file-'));
  await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
});
after(async () => { for (const b of browsers.values()) await b.close(); if (made) rmSync(made, { recursive: true, force: true }); });

async function open([name, type, path]: (typeof engines)[number], { width = 1440, theme = 'light' } = {}) {
  if (!browsers.has(name)) browsers.set(name, withoutWorker(await type.launch({ executablePath: path })));
  const context = await browsers.get(name)!.newContext({ viewport: { width, height: 860 }, timezoneId: 'UTC', colorScheme: theme as 'light' | 'dark' });
  const page = await context.newPage();
  await page.clock.install({ time: now });
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const base = fixture('state');
  const win = (n: number, title: string, agent: string, project: string, text: string) => ({
    ...base.windows[0],
    uid: `atlas-draft-${n}`, id: `@${10 + n}`, name: title, title, agent, launch: agent, feed: agent, harnessId: `atlas-draft-${n}`,
    status: 'idle', project, projectPath: `/made-up/${project}`, cwd: `/made-up/${project}`,
    activity: atSec - 60 * (n + 1), createdAt: atSec - 3600, contentAt: atSec - 60 * (n + 1),
    draft: { text, at: now.getTime() - 10_000 }, reply: null, ask: null, detail: null,
  });
  const state = {
    ...base,
    windows: [
      win(0, 'Atlas', 'claude', 'Atlas', `${photo} check the spacing`),
      win(1, 'Orbit', 'codex', 'Orbit', notes),
    ],
    history: [], jobs: null, review: null, interruptions: null, notices: null,
  };
  await overHttp(page);
  await page.addInitScript(({ state, theme }) => {
    localStorage.setItem('ah.theme', theme);
    localStorage.setItem('ah.view', 'gui');
    // The page has the rows while the sidebar is away.
    if (localStorage.getItem('ah.side') === null) localStorage.setItem('ah.side', '0');
    window.EventSource = class extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor() { super(); setTimeout(() => { this.dispatchEvent(new Event('open')); this.dispatchEvent(new MessageEvent('state', { data: JSON.stringify(state) })); }, 10); }
      close() { this.readyState = 2; }
    } as unknown as typeof EventSource;
  }, { state, theme });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const file = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(file)) return route.fulfill({ path: file });
    const json = url.pathname.endsWith('/auth/status') ? fixture('auth-status') : url.pathname.endsWith('/state') ? state :
      url.pathname.endsWith('/capabilities') ? fixture('capabilities') : url.pathname.endsWith('/history') ? { items: [] } :
      url.pathname.endsWith('/jobs') ? { jobs: [] } : url.pathname.endsWith('/spaces') ? { spaces: [], projects: [] } : { tasks: [], notes: [], prompts: [] };
    return route.fulfill({ json }).catch(() => {});
  });
  await page.goto('https://ah.test/#');
  await page.locator('.mission-inbox .rows .row', { hasText: 'Atlas' }).waitFor();
  return { page, end: async () => { assert.deepEqual(errors, []); await context.close(); } };
}

for (const engine of engines) describe(engine[0], { skip: !engine[2] || !existsSync(engine[2]) ? `no ${engine[0]}` : false }, () => {
  test('a draft with an attached file summarizes the upload in the Inbox row and sidebar tooltip, never its host path', async () => {
    const { page, end } = await open(engine);
    const atlas = page.locator('.mission-inbox .rows .row', { hasText: 'Atlas' });
    const orbit = page.locator('.mission-inbox .rows .row', { hasText: 'Orbit' });
    assert.match(await atlas.innerText(), /Draft:\s*1 image · check the spacing/);
    assert.doesNotMatch(await atlas.innerText(), /\/uploads\/|\/home\//);
    assert.match(await orbit.innerText(), /Draft:\s*1 file/);
    assert.doesNotMatch(await orbit.innerText(), /\/uploads\/|\/home\//);
    await page.getByRole('button', { name: 'Show sidebar' }).click();
    const side = page.locator('.side-session', { hasText: 'Atlas' });
    assert.match((await side.getAttribute('title')) ?? '', /^Draft: 1 image · check the spacing$/m);
    if (engine[0] === 'Chromium' && process.env.AH_DRAFT_SHOTS) {
      await page.addStyleTag({ content: '.side-host { visibility: hidden !important; }' });
      await page.evaluate(() => document.fonts.ready);
      mkdirSync(process.env.AH_DRAFT_SHOTS, { recursive: true });
      await page.screenshot({ path: join(process.env.AH_DRAFT_SHOTS, 'draft-file-1440-light.png') });
    }
    await end();
  });

  if (engine[0] === 'Chromium') test('picture: 393 dark', async () => {
    const { page, end } = await open(engine, { width: 393, theme: 'dark' });
    const atlas = page.locator('.mission-inbox .rows .row', { hasText: 'Atlas' });
    assert.match(await atlas.innerText(), /Draft:\s*1 image · check the spacing/);
    assert.doesNotMatch(await atlas.innerText(), /\/uploads\/|\/home\//);
    if (process.env.AH_DRAFT_SHOTS) {
      await page.evaluate(() => document.fonts.ready);
      mkdirSync(process.env.AH_DRAFT_SHOTS, { recursive: true });
      await page.screenshot({ path: join(process.env.AH_DRAFT_SHOTS, 'draft-file-393-dark.png') });
    }
    await end();
  });
});
