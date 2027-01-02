// The sidebar's own heading (docs/spec/03-attention.md ATT-1): it says whose sessions are listed and its menu chooses one
// Space, the same choice as the Inbox's title; beside it, how they're grouped and ordered (SET-2's, where the list is).
// With a Space chosen only its sessions are listed, and Alt+Down walks those. AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
const skip = !executablePath && 'no Chromium';
const fixture = (name: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', `${name}.json`), 'utf8'));
const SHOTS = process.env.AH_UI_SHOTS;
let browser: Browser;
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
before(async () => {
  if (skip) return;
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), 'ah-side-space-'));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  browser = withoutWorker(await chromium.launch({ executablePath }));
});
after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

const now = Math.floor(Date.now() / 1000);
/** The sessions, in opening order: title, Space (null: none), and how long ago you wrote to it. */
const LIVE: Array<[uid: string, title: string, space: string | null, ago: number]> = [
  ['aaaa0001', 'Rotate the keys', 'Orbit', 50], ['aaaa0002', 'Draft the notes', 'Atlas', 400], ['aaaa0003', 'Tidy the desk', null, 200], ['aaaa0004', 'Count the stars', 'Orbit', 10],
];
const space = (name: string) => ({ id: name, name, kind: 'space', path: `~/spaces/${name}`, contextPath: `~/spaces/${name}`, exists: true, live: 1, conversations: 1, lastActivityAt: now, roots: [], projects: [] });
const SPACES = { root: '~/spaces', projects: [], removed: [], spaces: ['Atlas', 'Empty', 'Orbit'].map(space) };

function stateNow() {
  const state = fixture('state');
  const [one] = state.windows;
  state.windows = LIVE.map(([uid, title, at, ago], i) => ({
    ...one, uid, id: `@2${i}`, index: i, name: title, title, agent: 'claude', launch: 'claude', feed: null, harnessId: uid, project: 'studio', projectPath: '/w/studio', cwd: '/w/studio', worktree: null, space: at ?? undefined,
    status: uid === 'aaaa0002' ? 'waiting' : 'idle', limit: null, queued: 0, draft: null, supervision: null, pinned: false, order: null, createdAt: now - 9000 + i, activity: now - ago, busySince: null, turnSince: null, reply: { text: 'Done.', at: (now - ago) * 1000, userAt: (now - ago) * 1000 },
    askId: null, answerable: false, ask: null,
  }));
  state.history = [];
  state.jobs = null; state.notices = null; state.interruptions = null;
  state.review = { fixing: [], branches: [], sessions: [], alerts: [] };
  state.features = { ...state.features, spaces: Math.max(3, state.features?.spaces ?? 0) };
  return state;
}

/** `spacesLate`: the host's list of Spaces is not answered until released. */
async function open({ at = '', stored = '', spacesLate = false, touch = false } = {}) {
  const ctx = await browser.newContext({ viewport: touch ? { width: 1180, height: 820 } : { width: 1440, height: 900 }, hasTouch: touch, isMobile: touch });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let release = () => {};
  const listed = spacesLate ? new Promise<void>((r) => (release = r)) : Promise.resolve();
  if (stored) await page.addInitScript((name) => localStorage.getItem('ah.inboxProject') ?? localStorage.setItem('ah.inboxProject', JSON.stringify({ name, host: 'host' })), stored);
  await overHttp(page);
  await page.addInitScript(() => {
    const lists: EventTarget[] = [];
    (window as unknown as { push: (s: unknown) => void }).push = (s) => lists.forEach((l) => l.dispatchEvent(new MessageEvent('state', { data: JSON.stringify(s) })));
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        if (!url.includes('/feed/')) lists.push(this);
        setTimeout(async () => {
          this.dispatchEvent(new Event('open'));
          if (!url.includes('/feed/')) this.dispatchEvent(new MessageEvent('state', { data: await (await fetch('/api/state')).text() }));
        }, 10);
      }
      close() { this.readyState = 2; }
    }
    window.EventSource = Events as unknown as typeof EventSource;
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    if (api.endsWith('/spaces')) await listed;
    return route.fulfill({ json: api.endsWith('/state') ? stateNow() : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
      : api.endsWith('/prompts') ? (api === '/api/prompts' ? [] : { prompts: [] }) : api.endsWith('/spaces') ? SPACES
        : api.endsWith('/fleet/tasks') ? { tasks: [] } : api.endsWith('/notes') ? { notes: [], total: 0 } : api.endsWith('/jobs') ? { jobs: [] } : {} });
  });
  await page.goto(`https://ah.test/${at}`);
  await page.locator('.sidebar .side-session').first().waitFor();
  return { ctx, page, errors, release };
}

const titles = (page: Page) => page.locator('.sidebar .side-session .name').allInnerTexts();
const listIs = (page: Page, want: string[]) =>
  page.waitForFunction((w) => JSON.stringify([...document.querySelectorAll('.sidebar .side-session .name')].map((n) => (n as HTMLElement).innerText)) === w, JSON.stringify(want))
    .catch(async () => assert.deepEqual(await titles(page), want));
const pick = (page: Page) => page.locator('.sidebar .side-pick');
const choose = async (page: Page, name: string | RegExp) => {
  await pick(page).click();
  await page.getByRole('menu', { name: 'Show sessions from' }).getByRole('menuitemradio', { name }).click();
};
const arrange = async (page: Page, group: string, name: string) => {
  await page.locator('.sidebar').getByRole('button', { name: 'Group and order' }).click();
  await page.getByRole('menu', { name: 'Group and order' }).getByRole('group', { name: group }).getByRole('menuitemradio', { name, exact: true }).click();
};
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(SHOTS, name) });
};

test('the heading chooses a Space: only its sessions, under no second heading, in the Inbox too, and kept on this device', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open();
  await listIs(page, ['Count the stars', 'Rotate the keys', 'Draft the notes', 'Tidy the desk']);
  assert.equal(await pick(page).innerText(), 'All sessions');
  await shot(page, 'side-space-1-all.png');
  await pick(page).click();
  const menu = page.getByRole('menu', { name: 'Show sessions from' });
  await menu.waitFor();
  assert.deepEqual(await menu.getByRole('menuitemradio').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? e.textContent)), ['All sessions, 1 needs you', 'Atlas, 1 needs you', 'Empty', 'Orbit', 'Not in a Space']);
  await shot(page, 'side-space-2-menu.png');
  await menu.getByRole('menuitemradio', { name: 'Orbit' }).click();
  // The pointer is on the list, which holds its rows still: a choice shows at once all the same.
  await listIs(page, ['Count the stars', 'Rotate the keys']);
  assert.equal(await pick(page).innerText(), 'Orbit');
  assert.equal(await page.locator('.sidebar .side-block > .side-label').count(), 0, 'its name is said once');
  await page.locator('button.title-pick', { hasText: 'Orbit' }).waitFor();
  await shot(page, 'side-space-3-orbit.png');
  // From the Inbox's title, the sidebar follows.
  await page.locator('button.title-pick').click();
  await menu.getByRole('menuitemradio', { name: 'Not in a Space' }).click();
  await listIs(page, ['Tidy the desk']);
  assert.equal(await pick(page).innerText(), 'Not in a Space');
  await choose(page, 'Empty');
  await page.locator('.sidebar').getByText('Nothing running in Empty.').waitFor();
  assert.deepEqual(await titles(page), []);
  await choose(page, /^Atlas/);
  await listIs(page, ['Draft the notes']);
  await page.reload();
  await listIs(page, ['Draft the notes']);
  await choose(page, /^All sessions/);
  await listIs(page, ['Count the stars', 'Rotate the keys', 'Draft the notes', 'Tidy the desk']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('grouping and order are beside the list, at once, and are Settings’ own', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open({ at: '#settings/appearance' });
  await arrange(page, 'Group by', 'None');
  await listIs(page, ['Count the stars', 'Rotate the keys', 'Tidy the desk', 'Draft the notes']);
  assert.equal(await page.getByRole('radio', { name: 'All sessions', exact: true }).getAttribute('aria-checked') ?? String(await page.getByRole('radio', { name: 'All sessions', exact: true }).isChecked()), 'true');
  await arrange(page, 'Order', 'As arranged');
  await page.getByRole('radio', { name: 'As arranged', exact: true }).waitFor();
  await arrange(page, 'Group by', 'Space');
  await listIs(page, ['Rotate the keys', 'Count the stars', 'Draft the notes', 'Tidy the desk']);
  await page.locator('.sidebar').getByRole('button', { name: 'Group and order' }).click();
  await shot(page, 'side-space-4-arrange.png');
  assert.deepEqual(await page.getByRole('menuitemradio', { checked: true }).allInnerTexts(), ['Space', 'As arranged']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('with a Space chosen, next session walks its sessions only', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open({ stored: 'Orbit' });
  await listIs(page, ['Count the stars', 'Rotate the keys']);
  const on = (title: string) => page.locator('.sidebar .side-session.on', { hasText: title }).waitFor();
  await page.locator('.sidebar .side-session', { hasText: 'Count the stars' }).click();
  await on('Count the stars');
  await page.keyboard.press('Alt+ArrowDown');
  await on('Rotate the keys');
  await page.keyboard.press('Alt+ArrowDown');
  await on('Count the stars');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('before the host has listed its Spaces the chosen one is narrowed to already, not the whole list first', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, release } = await open({ stored: 'Orbit', spacesLate: true });
  assert.deepEqual(await titles(page), ['Count the stars', 'Rotate the keys']);
  release();
  await page.waitForTimeout(300);
  assert.deepEqual(await titles(page), ['Count the stars', 'Rotate the keys']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('with a finger: both menus have a full target and stay inside the page', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open({ touch: true });
  for (const b of [pick(page), page.locator('.sidebar .side-arrange')]) {
    const height = await b.evaluate((el) => Math.max(el.getBoundingClientRect().height, parseFloat(getComputedStyle(el, '::after').height) || 0));
    assert.ok(height >= 44, `a finger's height, not ${height}`);
  }
  await page.locator('.sidebar .side-arrange').tap();
  const box = (await page.getByRole('menu', { name: 'Group and order' }).boundingBox())!;
  assert.ok(box.x >= 0 && box.x + box.width <= 1180 && box.y + box.height <= 820, JSON.stringify(box));
  await shot(page, 'side-space-5-touch.png');
  assert.deepEqual(errors, []);
  await ctx.close();
});
