// What needs you respects the Space you're in (docs/spec/17-spaces.md): the main Inbox has everything, a Space's page
// only its own, for every kind of card; what can't be placed is in the main Inbox only. The menu and the sidebar say
// how many need you in each Space, so none is lost. AH_UI_SHOTS=<dir> saves screenshots.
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
    dist = mkdtempSync(join(tmpdir(), 'ah-needs-'));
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
/** The sessions, by id: their title and Space (null: none). `old` have ended. */
const LIVE: Record<string, [string, string | null]> = { 'aaaa0001': ['Rotate the keys', 'Orbit'], 'aaaa0002': ['Draft the notes', 'Atlas'], 'aaaa0003': ['Tidy the desk', null] };
const OLD: Record<string, [string, string | null]> = { 'bbbb0001': ['Plan the move', 'Atlas'], 'bbbb0002': ['Sort the photos', 'Orbit'], 'bbbb0003': ['Label the boxes', 'Orbit'] };
type Kinds = { waits?: string; questions?: Array<[title: string, uid?: string]>; reviews?: Array<[title: string, at?: { project: string; space?: string }]>; told?: Array<[text: string, uid?: string]>; cut?: string[] };

function stateOf(k: Kinds) {
  const state = fixture('state');
  const [one] = state.windows;
  const from = (uid?: string) => (uid ? { from: { uid, title: (LIVE[uid] ?? OLD[uid] ?? ['Gone'])[0], agent: 'claude' } } : {});
  state.windows = Object.entries(LIVE).map(([uid, [title, space]], i) => ({
    ...one, uid, id: `@2${i}`, name: title, title, agent: 'claude', launch: 'claude', feed: 'claude', harnessId: uid, project: 'studio', projectPath: '/w/studio', cwd: '/w/studio', worktree: null, space: space ?? undefined,
    status: uid === k.waits ? 'waiting' : 'busy', limit: null, queued: 0, draft: null, supervision: null, pinned: false, lastActive: now - 240 - 60 * i, activity: now - 240 - 60 * i, busySince: null, turnSince: null,
    askId: uid === k.waits ? 'ask' : null, answerable: uid === k.waits, ask: uid === k.waits ? { kind: 'question', text: 'Where should they live?', options: [{ key: '1', label: 'Here' }, { key: '2', label: 'There' }] } : null,
  }));
  state.history = Object.entries(OLD).map(([ref, [title, space]]) => ({
    ref, host: state.hostname, kind: 'ended', harness: 'claude', harnessId: ref, title, cwd: '/w/studio', project: 'studio', space: space ?? undefined, model: null, at: now - 900, pinned: false, worktree: null, fork: null,
    ...(k.cut?.includes(ref) ? { interrupted: { cause: 'host_restart', at: now - 60, lastSeenAt: now - 90, incident: 'i', lastStatus: 'busy', midTurn: true } } : {}),
  }));
  state.jobs = { next: [], running: [], uncertain: [], waiting: (k.questions ?? []).map(([title, uid], i) => ({ id: `j${i}`, runId: `r${i}`, name: title, title, body: 'Both would do.', options: ['The first', 'The second'], freeText: true, askedAt: now - 60, ...from(uid) })) };
  state.review = { fixing: [], branches: [], sessions: [], alerts: (k.reviews ?? []).map(([title, at], i) => ({ kind: 'ready', stackId: `s${i}`, stackTitle: title, pr: i + 1, role: '', title, at: now - 60, ...at })) };
  state.notices = k.told?.length ? { count: k.told.length, open: k.told.map(([text, uid], i) => ({ id: `n${i}`, level: 'info', text, at: now - 60, ...(uid ? from(uid) : { unknown: true }) })) } : null;
  state.interruptions = k.cut?.length ? { count: k.cut.length, midTurn: k.cut.length, incidents: [{ id: 'i', cause: 'host_restart', at: now - 60, count: k.cut.length, midTurn: k.cut.length }] } : null;
  state.features = { ...state.features, spaces: Math.max(3, state.features?.spaces ?? 0) };
  return state;
}

const SPACES = { root: '~/spaces', projects: [], removed: [], spaces: ['Atlas', 'Orbit'].map((name) => ({ id: name, name, kind: 'space', path: `~/spaces/${name}`, contextPath: `~/spaces/${name}`, exists: true, live: 1, conversations: 1, lastActivityAt: now, roots: [], projects: [] })) };

async function open(phone: boolean, k: Kinds, at = '', stored?: string) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, deviceScaleFactor: SHOTS ? 2 : 1 } : { viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const posts: Array<[string, unknown]> = [];
  let state = stateOf(k);
  let spaces = SPACES;
  if (stored) await page.addInitScript((name) => localStorage.setItem('ah.inboxProject', JSON.stringify({ name, host: 'host' })), stored);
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
    if (route.request().method() === 'POST') posts.push([api, route.request().postDataJSON()]);
    return route.fulfill({ json: api.endsWith('/state') ? state : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
      : api.endsWith('/prompts') ? (api === '/api/prompts' ? [] : { prompts: [] }) : api.endsWith('/spaces') ? spaces : api.endsWith('/interruptions/restore') ? { restored: [], failed: [] }
        // What a Space's own page asks for besides.
        : api.endsWith('/fleet/tasks') ? { tasks: [] } : api.endsWith('/notes') ? { notes: [], total: 0 } : api.endsWith('/jobs') ? { jobs: [] } : {} });
  });
  await page.goto(`https://ah.test/${at}`);
  await page.locator('h1.page-title').waitFor();
  /** The title's menu, open: each entry with its count (0: none shown). */
  const menu = async () => {
    await page.locator('.title-pick').click();
    const items = page.locator('[role=menu] [role=menuitemradio]');
    await items.filter({ hasText: 'Orbit' }).first().waitFor();
    return items;
  };
  const goTo = async (place: string) => {
    await (await menu()).filter({ hasText: place === 'Inbox' ? 'All sessions' : place }).first().click();
    await page.locator('.title-name', { hasText: place }).waitFor();
    // A phone's sheet slides away first.
    await page.locator('[role=menu]').waitFor({ state: 'detached' });
    await page.locator('.inbox-lists').waitFor();
  };
  /** What the page says needs you, or tells you. */
  const shown = async () => {
    await page.waitForTimeout(150);
    return (await page.locator('.inbox-lists').locator('.card-needs .card-title, .card-decision .card-title, .need-title, .notice p').allInnerTexts()).map((t) => t.trim()).sort();
  };
  /** Orbit gets another name, elsewhere. */
  const renamed = async (name: string) => {
    const said = (x: { space?: string }) => (x.space === 'Orbit' ? { ...x, space: name } : x);
    state = { ...state, windows: state.windows.map(said), history: state.history.map(said), spaces: { ...state.spaces, revision: 'later' } };
    spaces = { ...SPACES, spaces: SPACES.spaces.map((s) => (s.name === 'Orbit' ? { ...s, name, path: `~/spaces/${name}` } : s)) };
    await page.evaluate((s) => (window as unknown as { push: (s: unknown) => void }).push(s), state);
  };
  return { ctx, page, errors, posts, menu, goTo, shown, renamed };
}

const cutWords = (n: number) => `${n} sessions were interrupted`;
/** Each kind, and what every page has of it. */
const KINDS: Array<[what: string, Kinds, Record<'Inbox' | 'Orbit' | 'Atlas' | 'Not in a Space', string[]>]> = [
  ["a session's request", { waits: 'aaaa0001' }, { Inbox: ['Rotate the keys'], Orbit: ['Rotate the keys'], Atlas: [], 'Not in a Space': [] }],
  ['two Spaces, one question', { questions: [['Which database?', 'aaaa0002']] }, { Inbox: ['Which database?'], Orbit: [], Atlas: ['Which database?'], 'Not in a Space': [] }],
  ['a question of a session that has ended', { questions: [['Which van?', 'bbbb0001']] }, { Inbox: ['Which van?'], Orbit: [], Atlas: ['Which van?'], 'Not in a Space': [] }],
  ['a question of a session in no Space', { questions: [['Which drawer?', 'aaaa0003']] }, { Inbox: ['Which drawer?'], Orbit: [], Atlas: [], 'Not in a Space': ['Which drawer?'] }],
  ["a scheduled job's question, and one of a session nobody knows", { questions: [['Send the letter?'], ['Whose is it?', 'cccc0001']] }, { Inbox: ['Send the letter?', 'Whose is it?'], Orbit: [], Atlas: [], 'Not in a Space': [] }],
  ['reviews', { reviews: [['Sign in twice', { project: 'studio', space: 'Orbit' }], ['A smaller logo', { project: 'loose' }]] }, { Inbox: ['A smaller logo', 'Sign in twice'], Orbit: ['Sign in twice'], Atlas: [], 'Not in a Space': ['A smaller logo'] }],
  ['what agents told you', { told: [['The build is green', 'aaaa0001'], ['The notes are out', 'aaaa0002'], ['The lights are off']] }, { Inbox: ['The build is green', 'The lights are off', 'The notes are out'], Orbit: ['The build is green'], Atlas: ['The notes are out'], 'Not in a Space': [] }],
  ['sessions cut off together', { cut: ['bbbb0001', 'bbbb0002', 'bbbb0003'] }, { Inbox: [cutWords(3)], Orbit: [cutWords(2)], Atlas: ['Plan the move was interrupted'], 'Not in a Space': [] }],
];
for (const phone of [true, false]) for (const [what, kinds, has] of KINDS) test(`${phone ? 'phone' : 'desktop'}: ${what}: a Space shows only its own, the main Inbox everything`, { skip, timeout: 60_000 }, async () => {
  const { ctx, errors, goTo, shown } = await open(phone, kinds);
  const got: Record<string, string[]> = { Inbox: await shown() };
  for (const place of ['Orbit', 'Atlas', 'Not in a Space']) {
    await goTo(place);
    got[place] = await shown();
  }
  assert.deepEqual(got, has);
  assert.deepEqual(errors, []);
  await ctx.close();
});

const ALL: Kinds = { waits: 'aaaa0001', questions: [['Which database?', 'aaaa0002'], ['Which van?', 'bbbb0001'], ['Send the letter?']], reviews: [['Sign in twice', { project: 'studio', space: 'Orbit' }]] };
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: beside each Space stands how many need you there, and the Inbox's number is still all of them`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, menu, goTo } = await open(phone, ALL);
  await goTo('Orbit');
  const badge = page.locator(phone ? '.tabbar .badge, .tabdock .badge' : '.sidebar .nav-item', phone ? {} : { hasText: 'Inbox' }).first();
  assert.match((await badge.innerText()).trim(), /5$/, 'also while a Space is on the page');
  const items = await menu();
  const said = await items.evaluateAll((all) => all.map((e) => [e.querySelector('.menu-item-text')!.textContent, e.querySelector('.menu-needs')?.textContent ?? '', e.getAttribute('aria-label') ?? '']));
  assert.deepEqual(said, [['All sessions', '5', 'All sessions, 5 need you'], ['Atlas', '2', 'Atlas, 2 need you'], ['Orbit', '2', 'Orbit, 2 need you'], ['Not in a Space', '', '']]);
  if (SHOTS) await page.waitForTimeout(400), await page.screenshot({ path: join(SHOTS, `needs-menu-${phone ? 'phone' : 'desktop'}.png`) });
  await page.keyboard.press('Escape');
  if (!phone) {
    // The sidebar lists the chosen Space alone: every Space again.
    await goTo('Inbox');
    const blocks = page.locator('.sidebar .side-block');
    const needs = (name: string) => blocks.filter({ has: page.getByRole('button', { name: `Fold ${name}`, exact: true }) }).locator('.side-needs');
    assert.equal(await needs('Atlas').innerText(), '2', 'the questions of a session there, running or past, too');
    assert.equal(await needs('Orbit').innerText(), '2');
    assert.equal(await needs('studio').count(), 0, 'none waits in the project beside them');
    await page.getByRole('button', { name: 'Fold Atlas', exact: true }).click();
    assert.equal(await needs('Atlas').innerText(), '2', 'folded too');
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('in the sidebar a session that asks says so on its row, and the number stands on its Space only where no row does', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open(false, { waits: 'aaaa0001' });
  const orbit = page.locator('.sidebar .side-block').filter({ has: page.getByRole('button', { name: 'Fold Orbit', exact: true }) });
  await orbit.locator('.need-label').waitFor();
  assert.equal(await orbit.locator('.side-needs').count(), 0, 'its row says it');
  await page.getByRole('button', { name: 'Fold Orbit', exact: true }).click();
  assert.equal(await orbit.locator('.side-needs').innerText(), '1', 'folded, no row does');
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: on a Space's page a row names its folder only where they differ`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, goTo } = await open(phone, {});
  const push = (second: string) => page.evaluate((s) => (window as unknown as { push: (s: unknown) => void }).push(s), (() => {
    const state = stateOf({});
    for (const w of state.windows) if (w.title !== 'Rotate the keys') Object.assign(w, { space: 'Orbit', project: second });
    return state;
  })());
  // The page has the rows while the sidebar is away.
  if (!phone) await page.getByRole('button', { name: 'Hide sidebar' }).click();
  const names = page.locator('main .rows .row .of');
  assert.match(await names.first().innerText(), /studio/, 'among all sessions each says where it is');
  await goTo('Orbit');
  await push('studio');
  await page.locator('main .rows .row', { hasText: 'Tidy the desk' }).waitFor();
  assert.equal(await names.count(), 0, 'one folder: every row would say it');
  await push('atelier');
  await names.first().waitFor();
  assert.deepEqual((await names.allInnerTexts()).sort(), ['atelier', 'atelier', 'studio']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const verb of ['Restore all', 'Dismiss']) test(`${verb} on a Space's page is for its own sessions, not for the others cut off with them`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, posts, goTo } = await open(false, { cut: ['bbbb0001', 'bbbb0002', 'bbbb0003'] });
  await goTo('Orbit');
  assert.deepEqual((await page.locator('.interrupted-row .grow').allInnerTexts()).sort(), ['Label the boxes', 'Sort the photos']);
  await page.locator('.card-interrupted').getByRole('button', { name: verb, exact: true }).click();
  for (const end = Date.now() + 5000; !posts.some(([p]) => p.includes('/interruptions/')); await page.waitForTimeout(30)) assert.ok(Date.now() < end, 'sent');
  const [, body] = posts.find(([p]) => p.includes('/interruptions/'))!;
  assert.deepEqual((body as { uids?: string[] }).uids?.sort(), ['bbbb0002', 'bbbb0003']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const phone of [true, false]) for (const at of ['#all', '#interrupted']) test(`${phone ? 'phone' : 'desktop'}: an alert that leads to the Inbox (${at}) shows all of it, though the page was left on one Space; also a second one`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, goTo, shown } = await open(phone, { questions: [['Which database?', 'aaaa0002']] }, at, 'Orbit');
  assert.deepEqual(await shown(), ['Which database?']);
  await goTo('Orbit');
  assert.deepEqual(await shown(), []);
  await page.evaluate((at) => void (location.hash = at), at);
  await page.locator('.title-name', { hasText: 'Inbox' }).waitFor();
  assert.deepEqual(await shown(), ['Which database?']);
  assert.equal(new URL(page.url()).hash, '');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the Space on the page gets another name elsewhere: Restore all is for all of them now, and a press right then restores none', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, posts, goTo, renamed } = await open(false, { cut: ['bbbb0001', 'bbbb0002', 'bbbb0003'] });
  await goTo('Orbit');
  await page.waitForTimeout(700);
  const all = page.locator('.card-interrupted').getByRole('button', { name: 'Restore all', exact: true });
  await renamed('Comet');
  await page.locator('.card-interrupted .card-title', { hasText: '3 sessions' }).waitFor();
  for (const wait of [100, 500, 600]) {
    await page.waitForTimeout(wait);
    const b = (await all.boundingBox())!;
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  }
  assert.deepEqual(posts.filter(([p]) => p.includes('/interruptions/')), []);
  await page.locator('.card-interrupted .btn.primary:not([data-rests])').waitFor();
  await all.click();
  for (const end = Date.now() + 5000; !posts.some(([p]) => p.includes('/interruptions/')); await page.waitForTimeout(30)) assert.ok(Date.now() < end, 'sent');
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: words begun in a question are there again after a look into another Space`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, goTo } = await open(phone, { questions: [['Which database?', 'aaaa0002']] });
  await page.locator('.card-decision input').fill('The small one');
  await goTo('Orbit');
  assert.equal(await page.locator('.card-decision').count(), 0);
  await goTo('Atlas');
  assert.equal(await page.locator('.card-decision input').inputValue(), 'The small one');
  assert.deepEqual(errors, []);
  await ctx.close();
});
