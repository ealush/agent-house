// The sidebar's own heading (docs/spec/03-attention.md ATT-1): it says whose sessions are listed and its menu chooses one
// Space, the same choice as the Inbox's title; beside it, how they're grouped and ordered (SET-2's, where the list is) and a filter. Under each title stands what the session asks or last said.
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

/** One at work, and one that said more than its line has room for. */
function doingThings() {
  const state = stateNow();
  for (const w of state.windows) {
    if (w.title === 'Count the stars') Object.assign(w, { status: 'busy', busySince: now - 90, turnSince: now - 90 });
    if (w.title === 'Rotate the keys') w.reply = { ...w.reply, role: 'assistant', text: 'Both keys are new. Restart when you like, nothing else needs doing here today.' };
  }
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
  await page.locator('.sidebar').getByRole('button', { name: 'Filter, group and order' }).click();
  await page.getByRole('menu', { name: 'Filter, group and order' }).getByRole('group', { name: group }).getByRole('menuitemradio', { name, exact: true }).click();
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
  await page.locator('.sidebar').getByRole('button', { name: 'Filter, group and order' }).click();
  await shot(page, 'side-space-4-arrange.png');
  assert.deepEqual(await page.getByRole('menuitemradio', { checked: true }).allInnerTexts(), ['All', 'Space', 'As arranged']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

// The owner's rule (ATT-1): what's pinned, then each Chief with its sessions, then the rest; what one does moves none.
for (const [group, order, want] of [
  ['None', 'Your latest message', ['Tidy the desk', 'Plan the week', 'Do its errand', 'Count the stars', 'Rotate the keys', 'Draft the notes']],
  // (One list has no blocks to arrange within: your latest message leads there too.)
  ['None', 'As arranged', ['Tidy the desk', 'Plan the week', 'Do its errand', 'Count the stars', 'Rotate the keys', 'Draft the notes']],
  ['Space', 'Your latest message', ['Tidy the desk', 'Plan the week', 'Do its errand', 'Count the stars', 'Rotate the keys', 'Draft the notes']],
  ['Space', 'As arranged', ['Tidy the desk', 'Plan the week', 'Do its errand', 'Rotate the keys', 'Count the stars', 'Draft the notes']],
] as const) {
  test(`group by ${group}, ${order}: pinned first, then the Chief with its own, and nothing anyone does or says moves a row`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors } = await open();
    const house = (is: Record<string, string> = {}, said = 0) => {
      const state = stateNow();
      const [one] = state.windows;
      // The Chief was opened last and you never wrote to either: only its role puts them there.
      const more = [['aaaa0005', 'Plan the week', { role: 'chief', space: 'Orbit' }], ['aaaa0006', 'Do its errand', { role: 'worker', managedBy: 'aaaa0005' }]]
        .map(([uid, title, supervision], i) => ({ ...one, uid, harnessId: uid, id: `@3${i}`, index: 9 + i, name: title, title, space: 'Orbit', supervision, createdAt: now - 100 + i, reply: null }));
      state.windows = [...state.windows, ...more].map((w) => {
        const status = is[w.title] ?? 'idle';
        return { ...w, status, pinned: w.title === 'Tidy the desk', ...(status === 'busy' ? { busySince: now, turnSince: now } : status === 'waiting' ? { waitingSince: now } : {}),
          ...(w.title in is ? { activity: now + said, reply: { ...w.reply, role: 'assistant', text: 'Said just now.', at: (now + said) * 1000 } } : {}) };
      });
      return state;
    };
    const push = (state: unknown) => page.evaluate((s) => (window as unknown as { push: (s: unknown) => void }).push(s), state);
    await push(house());
    await arrange(page, 'Group by', group);
    await arrange(page, 'Order', order);
    await page.locator('.sidebar .side-more').click();
    await page.mouse.move(1000, 600);
    await listIs(page, [...want]);
    let said = 0;
    for (const status of ['busy', 'waiting', 'attention', 'idle']) for (const title of want) {
      await push(house({ [title]: status, 'Draft the notes': 'busy' }, ++said));
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      assert.deepEqual(await titles(page), want, `${title}: ${status}`);
    }
    // You choose the latest message: who spoke last leads the rest, and still none of those before it.
    await arrange(page, 'Order', 'Latest message');
    await page.mouse.move(1000, 600);
    await push(house({ 'Draft the notes': 'attention' }, 99));
    await page.waitForFunction((g) => {
      const names = [...document.querySelectorAll<HTMLElement>('.sidebar .side-session .name')].map((n) => n.innerText);
      return names.slice(0, 3).join() === 'Tidy the desk,Plan the week,Do its errand' && (g === 'Space' || names[3] === 'Draft the notes');
    }, group).catch(async () => assert.fail(`the order you chose: ${await titles(page)}`));
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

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
  assert.equal(await page.locator('.sidebar .side-session .side-space').count(), 0, 'under its Space a row doesn’t say it again');
  for (const b of [pick(page), page.locator('.sidebar .side-arrange')]) {
    const height = await b.evaluate((el) => Math.max(el.getBoundingClientRect().height, parseFloat(getComputedStyle(el, '::after').height) || 0));
    assert.ok(height >= 44, `a finger's height, not ${height}`);
  }
  await page.locator('.sidebar .side-arrange').tap();
  const box = (await page.getByRole('menu', { name: 'Filter, group and order' }).boundingBox())!;
  assert.ok(box.x >= 0 && box.x + box.width <= 1180 && box.y + box.height <= 820, JSON.stringify(box));
  await shot(page, 'side-space-5-touch.png');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a row has a second line: what the session asks or last said, with the time beside a resting one', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open();
  const row = (title: string) => page.locator('.sidebar .side-session', { hasText: title });
  await page.evaluate((s) => (window as unknown as { push: (s: unknown) => void }).push(s), doingThings());
  await row('Count the stars').locator('.working-time').waitFor();
  assert.equal(await row('Rotate the keys').locator('.side-line').innerText(), 'Both keys are new. Restart when you like, nothing else needs doing here today.');
  assert.equal(await row('Rotate the keys').locator('.side-age').count(), 1, 'a resting one says when');
  assert.equal(await row('Count the stars').locator('.side-age').count(), 0, 'a working one has its own time');
  assert.equal(await row('Draft the notes').locator('.side-age').count(), 0, '"Needs you" stands there');
  const boxes = await page.locator('.sidebar .side-row').evaluateAll((rows) => rows.map((r) => {
    const box = (s: string) => r.querySelector(s)!.getBoundingClientRect();
    const [name, line, all] = [box('.name'), box('.side-line'), r.getBoundingClientRect()];
    return { high: Math.round(all.height), under: line.top >= name.bottom - 1, edge: Math.abs(line.left - box('.side-text').left) < 1, inside: line.right <= all.right && line.bottom <= all.bottom };
  }));
  assert.equal(new Set(boxes.map((b) => b.high)).size, 1, `every row as high, whatever its session does: ${JSON.stringify(boxes)}`);
  for (const b of boxes) assert.ok(b.under && b.edge && b.inside, JSON.stringify(b));
  // The row's buttons stand by its title: they cover nothing of what it said.
  await row('Rotate the keys').hover();
  const [more, line] = await Promise.all([page.locator('.side-row:hover .row-more').boundingBox(), row('Rotate the keys').locator('.side-line').boundingBox()]);
  assert.ok(more!.y + more!.height <= line!.y + 3, JSON.stringify([more, line]));
  await shot(page, 'side-space-6-lines.png');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the filter shows those that work, says so over them, and keeps what it showed until you choose again', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open();
  const push = (s: unknown) => page.evaluate((s) => (window as unknown as { push: (s: unknown) => void }).push(s), s);
  const button = page.locator('.sidebar .side-arrange');
  await push(doingThings());
  await page.locator('.sidebar .working-time').waitFor();
  await button.click();
  const show = page.getByRole('menu', { name: 'Filter, group and order' }).getByRole('group', { name: 'Show' });
  assert.deepEqual(await show.getByRole('menuitemradio').evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim())), ['All', 'Working 1', 'Finished 0', 'Held up 0']);
  await shot(page, 'side-space-7-filter.png');
  await show.getByRole('menuitemradio', { name: /^Working/ }).click();
  await listIs(page, ['Count the stars']);
  assert.equal(await button.getAttribute('aria-label'), 'Filter, group and order: Working');
  const said = page.locator('.sidebar .side-only > span');
  assert.equal(await said.innerText(), 'Working 1');
  await shot(page, 'side-space-8-working.png');
  await push(stateNow());
  await page.waitForFunction(() => document.querySelector('.sidebar .side-only > span')?.textContent === 'Working 0 · 1 changed');
  assert.deepEqual(await titles(page), ['Count the stars'], 'it stays, though it rests now');
  await page.locator('.sidebar').getByRole('button', { name: 'Show all' }).click();
  await listIs(page, ['Count the stars', 'Rotate the keys', 'Draft the notes', 'Tidy the desk']);
  assert.equal(await said.count(), 0);
  assert.equal(await button.evaluate((el) => el === document.activeElement), true, 'the keyboard is on the button that brings it back');
  assert.deepEqual(errors, []);
  await ctx.close();
});
