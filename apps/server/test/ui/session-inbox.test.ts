// The Inbox beside an open session (docs/spec/04-session.md, "Side panels"): the side panel's first tab has what the
// other sessions need, the Chiefs and the notices, and says how many need you, as the panel's button does while it's
// closed. What the open session asks stays in its conversation. AH_UI_SHOTS=<dir> saves screenshots.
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
    dist = mkdtempSync(join(tmpdir(), 'ah-beside-'));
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
type Given = { uid: string; title: string; space: string; status?: string; chief?: boolean; by?: string };
/** The open one works; two others need you, one in each Space; a Chief with a worker. */
const LIVE: Given[] = [
  { uid: 'bbbb0001', title: 'Search index rebuild', space: 'Harbor', status: 'busy' },
  { uid: 'bbbb0002', title: 'Token refresh race', space: 'Orbit', status: 'waiting' },
  { uid: 'bbbb0003', title: 'Invoice export', space: 'Harbor', status: 'waiting' },
  { uid: 'bbbb0004', title: 'Spring release', space: 'Orbit', chief: true },
  { uid: 'bbbb0005', title: 'Release checklist', space: 'Orbit', by: 'bbbb0004' },
];
const line = (seq: number, role: string, text: string) => ({ seq, id: String(seq), role, step: 'message', at: now - 900 + seq * 10, parts: [{ type: 'text', text }] });
const SAID = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, entries: [line(1, 'user', 'Rebuild the search index without taking search offline.'), line(2, 'assistant', 'The new index is filled beside the old one. I switch over once both give the same answers, then remove the old one.')] };
const space = (name: string) => ({ id: name, name, kind: 'space', path: `~/spaces/${name}`, contextPath: `~/spaces/${name}`, exists: true, live: 1, conversations: 1, lastActivityAt: now, roots: [], projects: [] });
const SPACES = { root: '~/spaces', projects: [], removed: [], spaces: ['Harbor', 'Orbit'].map(space) };

function stateNow(live = LIVE) {
  const state = fixture('state');
  const [one] = state.windows;
  state.windows = live.map(({ uid, title, space, status = 'idle', chief, by }, i) => ({
    ...one, uid, id: `@3${i}`, index: i, name: title, title, agent: 'claude', launch: 'claude', feed: 'claude', harnessId: uid, project: 'studio', projectPath: '/w/studio', cwd: '/w/studio', worktree: null, branch: 'main', space,
    status, limit: null, queued: 0, draft: null, pinned: false, order: null, createdAt: now - 9000 + i, activity: now - 100 - i, busySince: status === 'busy' ? now - 840 : null, turnSince: status === 'busy' ? now - 840 : null,
    supervision: chief ? { role: 'chief', space } : by ? { role: 'worker', managedBy: by } : null, chief: by, reply: { text: 'Five of seven are in.', at: (now - 100) * 1000, userAt: (now - 100) * 1000 },
    askId: status === 'waiting' ? `q-${uid}` : null, answerable: status === 'waiting', ask: status === 'waiting' ? ASK : null, detail: status === 'waiting' ? '$ pnpm db:migrate --env staging' : undefined,
  }));
  state.history = [];
  state.jobs = null; state.interruptions = null;
  state.notices = { count: 1, open: [{ id: 'n1', text: 'Version 4.2 is on the test channel.', level: 'info', at: now - 1200, from: { uid: 'bbbb0005', title: 'Release checklist', agent: 'claude' } }] };
  state.review = { fixing: [], branches: [], sessions: [], alerts: [] };
  state.features = { ...state.features, spaces: Math.max(3, state.features?.spaces ?? 0), notices: 1, externalAgents: 0 };
  return state;
}

/** The page on a session, with its side panel on `panel` ('' closed). `frame`: what becomes of the panel's own part. */
async function open({ at = '#bbbb0001', stored = '', panel = 'inbox', state = stateNow(), phone = false, touch = false, dark = false, frame = 'there' as 'there' | 'missing' | 'late' } = {}) {
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : touch ? { width: 1180, height: 820 } : { width: 1440, height: 900 }, hasTouch: touch || phone, isMobile: touch || phone, colorScheme: dark ? 'dark' : 'light' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let release = () => {};
  const let_ = new Promise<void>((r) => (release = r));
  const posted: string[] = [];
  await page.addInitScript((panel) => { localStorage.getItem('ah.panel') ?? localStorage.setItem('ah.panel', panel); localStorage.setItem('ah.view', 'gui'); }, panel);
  if (stored) await page.addInitScript((name) => localStorage.getItem('ah.inboxProject') ?? localStorage.setItem('ah.inboxProject', JSON.stringify({ name, host: 'host' })), stored);
  await overHttp(page);
  await page.addInitScript((said) => {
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
          this.dispatchEvent(url.includes('/feed/') ? new MessageEvent('snapshot', { data: JSON.stringify(said) }) : new MessageEvent('state', { data: await (await fetch('/api/state')).text() }));
        }, 10);
      }
      close() { this.readyState = 2; }
    }
    window.EventSource = Events as unknown as typeof EventSource;
  }, SAID);
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (/\/SidePanel-[^/]*\.js$/.test(path) && frame === 'missing') return route.abort();
    if (/\/SidePanel-[^/]*\.js$/.test(path) && frame === 'late') await let_;
    if (existsSync(path)) return route.fulfill({ path });
    if (route.request().method() === 'POST') posted.push(url.pathname);
    const api = url.pathname;
    return route.fulfill({ json: api.endsWith('/state') ? state : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
      : api.endsWith('/prompts') ? (api === '/api/prompts' ? [] : { prompts: [] }) : api.endsWith('/spaces') ? SPACES
        : api.endsWith('/fleet/tasks') ? { tasks: [] } : api.endsWith('/notes') ? { notes: [], total: 0 } : /\/(queue|projects|commands|files|chats|worktrees|complete|subscriptions)$/.test(api) ? [] : api.endsWith('/jobs') ? { jobs: [] } : api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/changes') ? { root: '/w/studio', branch: 'main', files: [], stat: '', patch: '', truncated: false } : {} });
  });
  await page.goto(`https://ah.test/${at}`);
  await page.locator('.session-head, .mobile-session-chrome').first().waitFor();
  return { ctx, page, errors, release, posted };
}

const panel = (page: Page) => page.locator('.side-panel');
const tab = (page: Page) => panel(page).getByRole('tab', { name: /^Inbox/ });
const push = (page: Page, state: unknown) => page.evaluate((s) => (window as unknown as { push: (s: unknown) => void }).push(s), state);
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SHOTS, name) });
};

test('the Inbox is the first tab: what the others need, the Chief, the notices, and how many on the tab', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open();
  const box = panel(page).locator('.inbox-beside');
  await box.getByText('Token refresh race').waitFor();
  assert.deepEqual(await panel(page).getByRole('tab').evaluateAll((all) => all.slice(0, 3).map((t) => (t.getAttribute('aria-label') ?? t.textContent)!.trim())), ['Inbox, 2 need you elsewhere', 'Diff', 'Files']);
  assert.equal(await tab(page).getAttribute('aria-selected'), 'true');
  assert.deepEqual((await box.locator('.section-label').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()), ['Needs you 2', 'Chief', 'Notices 1']);
  assert.ok(await box.getByText('Invoice export').isVisible());
  assert.ok(await box.locator('.space-chief-quick textarea').isVisible(), 'the Chief takes a message here');
  assert.ok(await box.getByText('Version 4.2 is on the test channel.').isVisible());
  assert.equal(await box.getByText('Search index rebuild').count(), 0, 'the open session is not in it');
  await shot(page, 'session-inbox-desktop.png');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('an answer there goes to its session, and you stay in yours', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, posted } = await open();
  const card = panel(page).locator('[data-need="bbbb0002"]');
  await card.getByRole('button', { name: /Yes$/ }).waitFor();
  // A card that just came takes no press yet.
  await page.waitForTimeout(1500);
  await card.getByRole('button', { name: /Yes$/ }).click();
  await page.waitForFunction(() => true);
  for (let i = 0; i < 40 && !posted.some((p) => p.includes('bbbb0002')); i++) await page.waitForTimeout(50);
  assert.ok(posted.some((p) => p.includes('bbbb0002')), `posted: ${posted}`);
  assert.equal(new URL(page.url()).hash, '#bbbb0001');
  await ctx.close();
});

test('answered by key, the keyboard is on that session in the sidebar once its card has gone', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, posted } = await open();
  const card = panel(page).locator('[data-need="bbbb0002"]');
  await card.getByRole('button', { name: /Yes$/ }).focus();
  await page.waitForTimeout(900);
  await page.keyboard.press('Enter');
  await card.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.matches('.side-session'));
  assert.match(await page.evaluate(() => (document.activeElement as HTMLElement).innerText), /Token refresh race/);
  assert.equal(posted.filter((p) => /\/(choose|answer)$/.test(p)).length, 1);
  // Left from there, it isn't called back.
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await push(page, stateNow());
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('what the open session asks stays in its conversation: the tab neither lists nor counts it', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open({ at: '#bbbb0002' });
  const box = panel(page).locator('.inbox-beside');
  await box.getByText('Invoice export').waitFor();
  assert.equal(await box.getByText('Token refresh race').count(), 0);
  assert.equal(await panel(page).locator('.panel-needs').innerText(), '1');
  // Nor its own card, in a Chief.
  await page.locator('.sidebar .side-session', { hasText: 'Spring release' }).click();
  await box.getByText('Token refresh race').waitFor();
  assert.equal(await box.locator('.space-chief-quick').count(), 0);
  assert.equal(await tab(page).getAttribute('aria-selected'), 'true', 'the tab stays from session to session');
  await ctx.close();
});

test('closed, its button says how many; it never opens, nor changes its tab, by itself', { skip, timeout: 60_000 }, async () => {
  const quiet = LIVE.map((s) => (s.status === 'waiting' ? { ...s, status: 'idle' } : s));
  const { ctx, page } = await open({ panel: '', state: stateNow(quiet) });
  const toggle = page.getByRole('button', { name: /^Toggle panel/ });
  await toggle.waitFor();
  assert.equal(await toggle.locator('.panel-needs').count(), 0);
  await push(page, stateNow());
  await toggle.locator('.panel-needs').waitFor();
  assert.equal(await toggle.innerText(), '2');
  assert.equal(await toggle.getAttribute('aria-label'), 'Toggle panel, 2 need you elsewhere');
  const fits = await toggle.evaluate((el) => { const [all, icon, number] = [el, el.querySelector('svg')!, el.querySelector('.panel-needs')!].map((x) => x.getBoundingClientRect()); return { icon: icon!.width, in: icon!.left >= all!.left && number!.right <= all!.right, apart: number!.left - icon!.right }; });
  assert.ok(fits.icon === 16 && fits.in && fits.apart >= 2, `its sign is whole, and the number beside it: ${JSON.stringify(fits)}`);
  await shot(page, 'session-inbox-closed.png');
  assert.equal(await panel(page).count(), 0);
  await page.keyboard.press('Control+Alt+0');
  await tab(page).waitFor();
  assert.equal(await toggle.locator('.panel-needs').count(), 0, 'then its tab says it');
  await panel(page).getByRole('tab', { name: 'Diff' }).click();
  await push(page, stateNow(LIVE.map((s) => ({ ...s, status: s.uid === 'bbbb0001' ? 'busy' : 'waiting' }))));
  await page.waitForFunction(() => document.querySelector('.side-panel .panel-needs')?.textContent === '4');
  assert.equal(await panel(page).getByRole('tab', { name: 'Diff' }).getAttribute('aria-selected'), 'true');
  await ctx.close();
});

test('the Space chosen in the sidebar is the tab\'s too', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open({ stored: 'Orbit' });
  const box = panel(page).locator('.inbox-beside');
  await box.getByText('Token refresh race').waitFor();
  assert.equal(await box.getByText('Invoice export').count(), 0);
  assert.equal(await panel(page).locator('.panel-needs').innerText(), '1');
  await page.locator('.sidebar .side-pick').click();
  await page.getByRole('menuitemradio', { name: /^All sessions/ }).click();
  await box.getByText('Invoice export').waitFor();
  assert.equal(await panel(page).locator('.panel-needs').innerText(), '2');
  await ctx.close();
});

test('a phone has no such tab', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open({ phone: true });
  await page.locator('.composer textarea').first().waitFor();
  assert.equal(await page.locator('.side-panel, .inbox-beside').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the panel\'s own part late holds its place, and missing says so with Try again', { skip, timeout: 60_000 }, async () => {
  const late = await open({ frame: 'late' });
  const held = (await panel(late.page).boundingBox())!;
  late.release();
  await tab(late.page).waitFor();
  const came = (await panel(late.page).boundingBox())!;
  assert.deepEqual([came.width, came.x + came.width], [held.width, held.x + held.width], 'nothing beside it moved');
  await late.ctx.close();
  const missing = await open({ frame: 'missing' });
  await missing.page.getByRole('button', { name: 'Try again' }).waitFor();
  assert.ok(await missing.page.locator('.composer textarea').isVisible(), 'the conversation goes on');
  assert.deepEqual(missing.errors, []);
  await missing.ctx.close();
});

test('pictures, dark and on a phone', { skip: skip || (!SHOTS && 'AH_UI_SHOTS is not set'), timeout: 60_000 }, async () => {
  for (const [name, how] of [['desktop-dark', { dark: true }], ['tablet', { touch: true }], ['tablet-dark', { touch: true, dark: true }], ['phone', { phone: true }], ['phone-dark', { phone: true, dark: true }]] as const) {
    const { ctx, page } = await open(how);
    await (('phone' in how) ? page.locator('.composer textarea') : panel(page).getByText('Token refresh race')).first().waitFor();
    await shot(page, `session-inbox-${name}.png`);
    await ctx.close();
  }
});
