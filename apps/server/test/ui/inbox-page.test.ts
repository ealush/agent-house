// The Inbox's page where the sidebar is beside it (docs/spec/03-attention.md, ATT-2 "Beside the sidebar"): the sidebar
// has every session, and the page says what needs you, the Chiefs with their message boxes, what works now and what
// agents told you. With the sidebar closed, and on a phone, the sessions' list is on the page. AH_UI_SHOTS saves screenshots.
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
    dist = mkdtempSync(join(tmpdir(), 'ah-inbox-page-'));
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
const YES = [{ key: '1', label: 'Yes' }, { key: '2', label: 'No' }];
const ASK = { kind: 'tool', text: 'Bash command\n  pnpm db:migrate --env staging\n  Apply the new migration to staging\nDo you want to proceed?', cut: false, options: YES };
type Given = { uid: string; title: string; space: string; status?: string; chief?: boolean; by?: string; doing?: string; dirty?: number };
/** Two work, one under the Chief; two need you, one in each Space; one rests. */
const LIVE: Given[] = [
  { uid: 'bbbb0001', title: 'Search index rebuild', space: 'Harbor', status: 'busy', doing: '$ pnpm test search --run', dirty: 11 },
  { uid: 'bbbb0002', title: 'Token refresh race', space: 'Orbit', status: 'waiting' },
  { uid: 'bbbb0003', title: 'Invoice export', space: 'Harbor', status: 'waiting' },
  { uid: 'bbbb0004', title: 'Spring release', space: 'Orbit', chief: true },
  { uid: 'bbbb0005', title: 'Release checklist', space: 'Orbit', by: 'bbbb0004', status: 'busy', doing: 'Reading docs/release.md', dirty: 1 },
  { uid: 'bbbb0006', title: 'Tax papers', space: 'Harbor' },
];
const space = (name: string) => ({ id: name, name, kind: 'space', path: `~/spaces/${name}`, contextPath: `~/spaces/${name}`, exists: true, live: 1, conversations: 1, lastActivityAt: now, roots: [], projects: [] });
const SPACES = { root: '~/spaces', projects: [], removed: [], spaces: ['Harbor', 'Orbit'].map(space) };

function stateNow(live = LIVE) {
  const state = fixture('state');
  const [one] = state.windows;
  state.windows = live.map(({ uid, title, space, status = 'idle', chief, by, doing, dirty }, i) => ({
    ...one, uid, id: `@3${i}`, index: i, name: title, title, agent: 'claude', launch: 'claude', feed: 'claude', harnessId: uid, project: 'studio', projectPath: '/w/studio', cwd: '/w/studio', worktree: null, branch: 'main', space,
    status, limit: null, queued: 0, draft: null, pinned: false, order: null, createdAt: now - 9000 + i, activity: now - 100 - i, busySince: status === 'busy' ? now - 840 : null, turnSince: status === 'busy' ? now - 840 : null,
    supervision: chief ? { role: 'chief', space } : by ? { role: 'worker', managedBy: by } : null, chief: by, reply: { text: 'Five of seven are in.', at: (now - 100) * 1000, userAt: (now - 100) * 1000 },
    askId: status === 'waiting' ? `q-${uid}` : null, answerable: status === 'waiting', ask: status === 'waiting' ? ASK : null, detail: status === 'waiting' ? '$ pnpm db:migrate --env staging' : doing, scm: dirty ? { dirty, pull: null } : null,
  }));
  state.history = [];
  state.jobs = null; state.interruptions = null;
  state.notices = { count: 1, open: [{ id: 'n1', text: 'Version 4.2 is on the test channel.', level: 'info', at: now - 1200, from: { uid: 'bbbb0005', title: 'Release checklist', agent: 'claude' } }] };
  state.review = { fixing: [], branches: [], sessions: [], alerts: [] };
  state.features = { ...state.features, spaces: Math.max(3, state.features?.spaces ?? 0), notices: 1, externalAgents: 0 };
  return state;
}

/** The Inbox's page; `side`: whether the sidebar is open beside it. */
/** `outside`: the answer to the page's nth question for the outside agents that ask to join; `first`: what's there once it's up. */
async function open({ stored = '', state = stateNow(), phone = false, touch = false, dark = false, side = true, first = 'Token refresh race', outside = undefined as ((nth: number) => unknown) | undefined } = {}) {
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : touch ? { width: 1180, height: 820 } : { width: 1440, height: 900 }, hasTouch: touch || phone, isMobile: touch || phone, colorScheme: dark ? 'dark' : 'light' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  let asked = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  if (!side) await page.addInitScript(() => localStorage.setItem('ah.side', '0'));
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
    if (outside && api === '/api/external/agents') return route.fulfill({ json: await outside(++asked) });
    return route.fulfill({ json: api.endsWith('/state') ? state : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
      : api.endsWith('/prompts') ? (api === '/api/prompts' ? [] : { prompts: [] }) : api.endsWith('/spaces') ? SPACES
        : api.endsWith('/fleet/tasks') ? { tasks: [] } : api.endsWith('/notes') ? { notes: [], total: 0 } : /\/(queue|projects|commands|files|chats|worktrees|complete|subscriptions)$/.test(api) ? [] : api.endsWith('/jobs') ? { jobs: [] } : api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/changes') ? { root: '/w/studio', branch: 'main', files: [], stat: '', patch: '', truncated: false } : {} });
  });
  await page.goto('https://ah.test/#inbox');
  await main(page).getByText(first).first().waitFor();
  return { ctx, page, errors };
}

const main = (page: Page) => page.locator('main .mission-inbox');
const push = (page: Page, state: unknown) => page.evaluate((s) => (window as unknown as { push: (s: unknown) => void }).push(s), state);
const headings = async (page: Page) => (await main(page).locator('.section-label').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
const rows = (page: Page) => main(page).getByRole('region', { name: 'Working now' }).locator('.session-entry');
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SHOTS, name) });
};

test('beside the sidebar: what needs you, the Chief, what works now, the notices, and no list of sessions', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open();
  assert.deepEqual(await headings(page), ['Needs you 2', 'Chief', 'Working now 2', 'Notices 1']);
  assert.ok(await main(page).locator('.space-chief-quick textarea').isVisible(), 'the Chief takes a message here');
  assert.equal(await main(page).getByText('Tax papers').count(), 0, 'a resting session is in the sidebar');
  assert.equal(await page.locator('.sidebar .side-session', { hasText: 'Tax papers' }).count(), 1);
  assert.equal(await main(page).getByRole('button', { name: /^Filter sessions/ }).count(), 0, 'the filter is where the list is');
  await shot(page, 'inbox-page-desktop.png');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a working session says what it does now, and how many files it has changed', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open();
  const row = (title: string) => rows(page).filter({ has: page.locator('.name', { hasText: title }) });
  assert.equal(await row('Search index rebuild').locator('.mono').innerText(), '$ pnpm test search --run');
  assert.ok(await row('Search index rebuild').getByText('11 files').isVisible());
  assert.ok(await row('Search index rebuild').locator('.working-time').isVisible());
  assert.match(await row('Release checklist').innerText(), /Under Spring release[\s\S]*Reading docs\/release\.md/);
  assert.ok(await row('Release checklist').getByText('1 file', { exact: true }).isVisible());
  const ends = await row('Search index rebuild').evaluate((el) => ['.working-time', '.marks'].map((s) => Math.round(el.querySelector(`.when ${s}`)!.getBoundingClientRect().right)));
  assert.ok(Math.abs(ends[0]! - ends[1]!) <= 1, `the time stands over them, at the row's end: ${ends}`);
  await row('Search index rebuild').locator('a').click();
  await page.waitForURL(/#bbbb0001/);
  await ctx.close();
});

test('one that stops leaves, but not from under your pointer; nothing at work says so', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open();
  await rows(page).first().waitFor();
  assert.equal(await rows(page).count(), 2);
  const rest = stateNow(LIVE.map((s) => (s.status === 'busy' ? { ...s, status: 'idle' } : s)));
  await rows(page).first().hover();
  await page.mouse.move(700, 600);
  await rows(page).first().hover();
  await push(page, rest);
  await rows(page).first().locator('.working-time').waitFor({ state: 'detached' });
  assert.equal(await rows(page).count(), 2, 'they stand while you are at them');
  await page.mouse.move(2, 2);
  await main(page).getByText('Nothing is working.').waitFor();
  assert.deepEqual(await headings(page), ['Needs you 2', 'Chief', 'Working now', 'Notices 1']);
  await ctx.close();
});

test('with nothing for you it says so, and everything else is there', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open();
  await push(page, stateNow(LIVE.map((s) => (s.status === 'waiting' ? { ...s, status: 'idle' } : s))));
  await main(page).getByText('Nothing needs you.').waitFor();
  assert.deepEqual(await headings(page), ['Chief', 'Working now 2', 'Notices 1']);
  await shot(page, 'inbox-page-quiet.png');
  await ctx.close();
});

test('only an outside agent asks: its card stays, asked for once, and decided the page says nothing needs you', { skip, timeout: 60_000 }, async () => {
  const state = stateNow(LIVE.map((s) => (s.status === 'waiting' ? { ...s, status: 'idle' } : s)));
  state.features = { ...state.features, externalAgents: 1 };
  let times = 0;
  // A second question would wait for ever: whatever asks it has nothing to show.
  const { ctx, page, errors } = await open({ state, first: 'Working now', outside: (nth) => ((times = nth), nth > 1 ? new Promise(() => {}) : { pending: [{ id: 'r1', name: 'Harbor bot' }], agents: [], spaces: [] }) });
  const card = main(page).locator('[data-outside-ask="r1"]');
  await card.waitFor();
  await page.waitForTimeout(600);
  assert.deepEqual([await card.count(), times, await main(page).getByText('Nothing needs you.').count()], [1, 1, 0]);
  assert.deepEqual((await headings(page))[0], 'Needs you 1');
  await card.getByRole('button', { name: 'Deny' }).click();
  await main(page).getByText('Nothing needs you.').waitFor();
  await page.waitForTimeout(300);
  assert.deepEqual([await card.count(), times, errors], [0, 1, []]);
  await ctx.close();
});

test('with the sidebar closed the sessions are on the page, with their filter; opened, they go back', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open({ side: false });
  await main(page).getByText('Tax papers').waitFor();
  assert.equal(await main(page).getByRole('button', { name: /^Filter sessions/ }).count(), 1);
  assert.equal(await main(page).getByRole('region', { name: 'Working now' }).count(), 0);
  await page.keyboard.press('Control+Shift+E');
  await main(page).getByRole('region', { name: 'Working now' }).waitFor();
  assert.equal(await main(page).getByText('Tax papers').count(), 0);
  await ctx.close();
});

test('a Space: the same of that Space, under its own page', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open({ stored: 'Orbit' });
  await rows(page).first().waitFor();
  assert.deepEqual(await rows(page).locator('.name').allInnerTexts(), ['Release checklist']);
  assert.equal(await main(page).locator('.space-chief-quick textarea').count(), 1, 'its Chief once');
  assert.ok(await main(page).getByRole('tab', { name: 'Inbox', exact: true }).or(main(page).getByRole('radio', { name: 'Inbox', exact: true })).first().isVisible(), 'the page is not named after a list it has not');
  assert.equal(await main(page).getByText('Invoice export').count(), 0);
  await shot(page, 'inbox-page-space.png');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a phone keeps its list', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open({ phone: true });
  await main(page).getByText('Tax papers').first().waitFor();
  assert.equal(await main(page).getByRole('region', { name: 'Working now' }).count(), 0);
  await shot(page, 'inbox-page-phone.png');
  await ctx.close();
});

test('pictures, dark and on a tablet', { skip: skip || (!SHOTS && 'AH_UI_SHOTS is not set'), timeout: 60_000 }, async () => {
  for (const [name, how] of [['desktop-dark', { dark: true }], ['tablet', { touch: true }], ['tablet-dark', { touch: true, dark: true }], ['phone-dark', { phone: true, dark: true }]] as const) {
    const { ctx, page } = await open(how);
    await shot(page, `inbox-page-${name}.png`);
    await ctx.close();
  }
});
