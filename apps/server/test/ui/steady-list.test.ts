// The lists stand still (docs/spec/03-attention.md ATT-2): what a session does is a mark on its row, never its place. The state is pushed into
// the page, so each change is exact, and where every row stands is read in every frame.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { filterSays, filterTo } from './filterMenu.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
const skip = executablePath ? false : 'no Chromium';
const fixture = (name: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', `${name}.json`), 'utf8'));
const now = Math.floor(Date.now() / 1000);
const MIN = 60;
const DAY = 24 * 3600;

type Doing = 'waiting' | 'busy' | 'attention' | 'idle' | 'limited' | 'queued';
type One = { is?: Doing; /** When you last wrote to it, in seconds ago. */ you: number; said?: string; pinned?: boolean; order?: number; chief?: true; under?: string; /** An agent started it: you never wrote there. */ theirs?: true; space?: string; project?: string; agent?: string; opened?: number };
export type Many = Record<string, One>;

/** A state with these sessions, by name. `tick`: what an agent says and when moves on, as it does while it works. */
const seen: string[] = [];
export function stateOf(sessions: Many, tick = 0) {
  const state = fixture('state');
  const one = state.windows[0];
  Object.assign(state, { jobs: null, review: null, notices: null, interruptions: null, history: [] });
  const names = Object.keys(sessions);
  // The same session has the same id in every state, whoever comes or goes before it.
  const uid = (name: string) => `bbe9${String(seen.indexOf(name) + 1 || seen.push(name)).padStart(4, '0')}`;
  state.windows = names.map((title, i) => {
    const s = sessions[title];
    const is = s.is ?? 'idle';
    const status = is === 'limited' || is === 'queued' ? 'idle' : is;
    return {
      ...one, uid: uid(title), key: uid(title), id: `@${20 + i}`, name: title, title, agent: s.agent ?? 'claude', launch: s.agent ?? 'claude', feed: s.agent ?? 'claude', harnessId: uid(title), status,
      project: s.project ?? 'orbit', projectPath: `/home/sam/${s.project ?? 'orbit'}`, space: s.space ?? null, limit: is === 'limited' ? 'Session limit · resets at 14:00' : null, queued: is === 'queued' ? 1 : 0, unsent: 0, draft: null,
      supervision: s.chief ? { role: 'chief' } : s.under ? { role: 'worker', managedBy: uid(s.under) } : null, pinned: !!s.pinned, order: s.order ?? null, createdAt: now - (s.opened ?? s.you + DAY) - i,
      activity: now - 40 + tick, busySince: status === 'busy' ? now - 72 : null, turnSince: status === 'busy' ? now - 72 : null, waitingSince: status === 'waiting' ? now - 2 * MIN : undefined, scm: null, fork: null, terminal: null,
      reply: { role: 'assistant', text: `${s.said ?? 'Done, and the tests pass.'}${tick ? ` (${tick})` : ''}`, at: (tick ? now - 40 + tick : now - Math.round(s.you * 0.7)) * 1000, ...(s.theirs ? {} : { userAt: (now - s.you) * 1000 }) },
      askId: status === 'waiting' ? `ask-${title}` : null, detail: status === 'busy' ? '$ pnpm test' : null, ask: status === 'waiting' ? { kind: 'question', text: 'Ship it behind a flag, or to everyone?' } : null,
    };
  });
  return state;
}

/** The lists on the page: a computer's sidebar, which has them otherwise, is put away unless `kept` has it open. */
export async function open(browser: Browser, dist: string, options: Parameters<Browser['newContext']>[0], sessions: Many, kept: Record<string, string> = {}, spaces: unknown[] = []) {
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let state = stateOf(sessions);
  await overHttp(page);
  await page.addInitScript((kept) => {
    for (const [k, v] of Object.entries(kept)) localStorage.setItem(k, v);
    const w = window as unknown as { push: (s: unknown) => void; feeds: EventTarget[] };
    w.feeds = [];
    w.push = (s) => w.feeds.forEach((f) => f.dispatchEvent(new MessageEvent('state', { data: JSON.stringify(s) })));
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        if (!url.includes('/feed/')) w.feeds.push(this);
        setTimeout(async () => {
          this.dispatchEvent(new Event('open'));
          if (!url.includes('/feed/')) this.dispatchEvent(new MessageEvent('state', { data: await (await fetch('/api/state')).text() }));
        }, 10);
      }
      close() { this.readyState = 2; }
    }
    window.EventSource = Events as unknown as typeof EventSource;
  }, { 'ah.side': '0', ...kept });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    return route.fulfill({ json: api.endsWith('/state') ? state : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
      : api.endsWith('/prompts') ? (api === '/api/prompts' ? [] : { prompts: [] }) : api.endsWith('/spaces') ? { spaces, projects: [], folders: [] } : api.endsWith('/fleet/tasks') ? { tasks: [] } : api.endsWith('/notes') ? { notes: [], total: 0 } : {} });
  });
  await page.goto('https://ah.test/');
  await page.locator('h1.page-title').waitFor();
  await page.locator('.inbox-lists .session-entry').first().waitFor();
  const push = (next: Many, tick = 0) => {
    state = stateOf(next, tick);
    return page.evaluate((s) => (window as unknown as { push: (s: unknown) => void }).push(s), state);
  };
  return { ctx, page, errors, push };
}

/** Ten sessions: two pinned, a Chief with three workers, and the rest. */
export const TEN: Many = {
  'Release notes': { you: 5 * DAY, pinned: true, order: 100, said: 'The notes for 2.4 are ready to read.' },
  'Checkout page': { you: 2 * DAY, pinned: true, order: 200, said: 'The total stays in sight while the list scrolls.' },
  'Payments lead': { you: 3 * 3600, chief: true, said: 'Two of three parts are in; the last one waits for its tests.' },
  'Refund flow': { you: DAY, under: 'Payments lead', opened: 3 * DAY, said: 'Refunds go back to the card they came from.' },
  'Card checks before the payment goes out': { you: DAY, under: 'Payments lead', opened: 2 * DAY, said: 'All 48 tests pass.' },
  'Receipts': { you: DAY, under: 'Payments lead', opened: DAY, said: 'The receipt says what was paid, and how.' },
  'Welcome flow for people who come from the old app': { you: 9 * MIN, said: 'Three screens instead of five.' },
  'Search is slow': { you: 26 * MIN, said: 'It was one missing index: 900 ms down to 40.' },
  'Dark theme': { you: 2 * 3600, said: 'Every page has its colors from the tokens now.' },
  'Rotate API keys': { you: 5 * 3600, said: 'The old keys end on Friday.' },
};
/** A long one: a pinned Chief with nineteen workers, two others pinned, a dozen others. */
export const LOTS: Many = {
  'Chief of staff': { you: 20 * MIN, chief: true, pinned: true, order: 50, opened: 9 * DAY, said: 'Six are at work, one waits for you, the rest are done.' },
  'Release 2.4': { is: 'attention', you: 2 * DAY, pinned: true, order: 100, said: 'The notes are ready to read, and nothing is left open.' },
  'Checkout page': { is: 'busy', you: 3 * 3600, pinned: true, order: 200, said: 'Making the total stick to the top on a phone.' },
  ...Object.fromEntries(['Refund flow', 'Card checks', 'Receipts', 'Welcome flow', 'Push alerts', 'Offline mode', 'Search index', 'Image sizes', 'Sign in again', 'Team roles', 'Audit log', 'Export to CSV', 'Usage page', 'Invite links', 'Date picker', 'Empty states', 'Error pages', 'Old browsers', 'Font loading']
    .map((name, i): [string, One] => [name, { is: ({ 0: 'busy', 1: 'waiting', 2: 'attention', 6: 'busy', 7: 'busy', 9: 'busy', 11: 'attention', 15: 'busy' } as Record<number, Doing>)[i] ?? 'idle', you: 3600, theirs: true, under: 'Chief of staff', opened: 6 * DAY - i * 7 * 3600,
      said: ['Refunds go back to the card they came from.', 'All 48 tests pass.', 'A receipt says what was paid, and how.', 'Three screens instead of five.', 'They arrive in a second.'][i % 5] }])),
  'Search is slow': { is: 'busy', you: 6 * MIN, said: 'It was one missing index.' },
  'Dark theme': { is: 'attention', you: 25 * MIN, said: 'Every page takes its colors from one place now.' },
  'Rotate API keys': { you: 2 * 3600, said: 'The old keys end on Friday.' },
  'Import from CSV': { is: 'limited', you: 5 * 3600, said: 'Half of the columns map by themselves.' },
  'Team page copy': { you: 9 * 3600, agent: 'gemini', said: 'Shorter by half, and your two names are in.' },
  'Landing page': { is: 'busy', you: 11 * 3600, agent: 'codex', said: 'The pictures load after the words now.' },
  'Billing emails': { you: 2 * DAY, said: 'They say the amount in the subject.' },
  'Old dashboard': { you: 4 * DAY, said: 'Nothing links to it any more.' },
  'Backup drill': { you: 6 * DAY, said: 'Back in eleven minutes.' },
  'Logo sizes': { you: 7 * DAY, said: 'Four sizes, one file.' },
  'Nightly report': { you: 8 * DAY, said: 'It leaves at six.' },
  'Typo hunt': { you: 9 * DAY, said: 'Eleven found, eleven fixed.' },
};
/** This device left the Chief's workers open, in the Inbox and in the sidebar: all ten have a row. */
const OPENED = () => {
  const chief = stateOf(TEN).windows.find((w: { title: string }) => w.title === 'Payments lead').key;
  return { 'ah.foldedGroups.v1': JSON.stringify([`team:${chief}`, `side:${chief}`]) };
};
const DOES: Doing[] = ['busy', 'attention', 'idle', 'limited', 'queued', 'waiting'];
/** What each does at a step: another thing each time, each at its own pace. */
/** What each says last changes its length every time: a word, a line, and more than a row has room for. */
const SAID = ['Done.', 'All 48 tests pass, and the page is as fast as it was.', 'I moved the check in front of the payment, so a card that can’t be charged is refused before anything is written. The receipt says what was paid and how, the refund goes back to the same card, and the old path is gone. Two tests were red because of it; both are green.'];
export const at = (sessions: Many, step: number, does = DOES): Many => Object.fromEntries(Object.entries(sessions).map(([name, s], i) => [name, { ...s, is: does[(step * (1 + (i % 3)) + i) % does.length], ...(step ? { said: SAID[(step + i) % SAID.length] } : {}) }]));

/** From now on, in every frame: which rows stand where (by name), in the page, and how high each is. */
export const watch = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { seen: Record<string, [number, number]>[]; stop?: boolean };
  w.seen = [];
  w.stop = false;
  const look = () => {
    if (w.stop) return;
    const top = document.querySelector('.inbox-lists')!.getBoundingClientRect().top;
    w.seen.push(Object.fromEntries([...document.querySelectorAll<HTMLElement>('.inbox-lists .session-entry-link')].map((el) => {
      const r = el.getBoundingClientRect();
      return [el.querySelector('.name')!.firstChild!.textContent!.trim(), [Math.round((r.top - top) * 10) / 10, Math.round(r.height * 10) / 10]];
    })));
    requestAnimationFrame(look);
  };
  look();
});
/** Of those frames: how many there were, how often a row stood elsewhere, was another height, went or came since the frame before, and how often two rows changed places. */
export const moves = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { seen: Record<string, [number, number]>[]; stop?: boolean };
  w.stop = true;
  let [moved, grew, went, order, rested] = [0, 0, 0, 0, true];
  let still = new Map<string, number>();
  const sorted = (f: Record<string, [number, number]>) => Object.keys(f).sort((a, b) => f[a][0] - f[b][0]).join('|');
  w.seen.forEach((f, i) => {
    const was = w.seen[i - 1];
    if (!was) return void (still = new Map(Object.entries(f).map(([k, v]) => [k, v[0]])));
    const names = new Set([...Object.keys(f), ...Object.keys(was)]);
    // (Less than half a pixel is how a browser rounds, not a move.)
    const off = (a: number, b: number) => Math.abs(a - b) >= 0.5;
    const same = [...names].every((n) => f[n] && was[n] && !off(f[n][0], was[n][0]));
    for (const n of names) if (!f[n] || !was[n]) went++; else if (off(f[n][1], was[n][1])) grew++;
    if (sorted(f) !== sorted(was)) order++;
    // A row that glides is one that moved, however many frames it takes.
    if (same && !rested) { for (const [n, v] of Object.entries(f)) if (still.has(n) && off(still.get(n)!, v[0])) moved++; still = new Map(Object.entries(f).map(([k, v]) => [k, v[0]])); }
    rested = same;
  });
  return { frames: w.seen.length, moved, grew, went, order };
});

let browser: Browser;
let dist = '';
let own = '';
before(async () => {
  if (skip) return;
  dist = process.env.AH_UI_DIST ?? '';
  if (!dist) {
    own = mkdtempSync(join(tmpdir(), 'ah-steady-'));
    dist = join(own, 'dist');
    await build({ root: join(root, 'web'), configFile: join(root, 'vite.config.ts'), build: { outDir: dist, emptyOutDir: true }, logLevel: 'error' });
  }
  browser = withoutWorker(await chromium.launch({ executablePath }));
});
after(async () => {
  await browser?.close();
  if (own) rmSync(own, { recursive: true, force: true });
});

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const DESK = { viewport: { width: 1440, height: 900 } };
const WIDE = { viewport: { width: 2100, height: 1100 } };
const T = { skip, timeout: 180_000 };

for (const [where, options] of [['phone', PHONE], ['computer', DESK], ['wide window', WIDE]] as const) {
  test(`${where}: ten sessions change what they do and say thirty times, and no row moves, grows, goes or comes`, T, async () => {
    const { ctx, page, errors, push } = await open(browser, dist, options, at(TEN, 0, DOES.slice(0, 5)), OPENED());
    try {
      await page.waitForTimeout(600);
      await watch(page);
      for (let i = 1; i <= 30; i++) {
        await push(at(TEN, i, DOES.slice(0, 5)), i);
        await page.waitForTimeout(400);
      }
      const saw = await moves(page);
      console.log(`SAW ${where}`, JSON.stringify(saw));
      assert.ok(saw.frames > 100, `${saw.frames} frames`);
      assert.deepEqual({ ...saw, frames: 0 }, { frames: 0, moved: 0, grew: 0, went: 0, order: 0 });
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });
}

const webkitPath = process.env.AH_WEBKIT || webkit.executablePath();
const ENGINES = [['Chromium', chromium, executablePath], ['WebKit', webkit, webkitPath], ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()]] as const;
const place = (page: Page, of: string) => page.locator(of).evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, middle: r.y + r.height / 2 }; });
const textAt = (page: Page, percent: number) => page.evaluate((percent) => { const root = document.documentElement, w = window as unknown as { base?: number }; w.base ??= parseFloat(getComputedStyle(root).fontSize); root.style.fontSize = `${(w.base * percent) / 100}px`; }, percent);
const shown = (page: Page) => page.locator('.inbox-lists .session-entry-link .name').allInnerTexts();
const SOME: Many = { Builds: { is: 'busy', you: 60 }, Tests: { is: 'busy', you: 120 }, Reads: { is: 'attention', you: 180 }, Rests: { you: 240 } };

for (const [name, engine, path] of ENGINES) {
  test(`${name}: one button filters the lists; while it does it is filled and a heading says so, with the way back`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 90_000 }, async () => {
    const mine = withoutWorker(await engine.launch({ executablePath: path }));
    try {
      const { page, errors, push } = await open(mine, dist, { viewport: { width: 390, height: 844 } }, SOME);
      const button = page.locator('.filter-btn'), heading = page.locator('.section-row');
      const says = async () => (await heading.innerText()).replace(/\s+/g, ' ').trim();
      // Off: a button among the round ones at the top, and nothing in the list for it.
      // Its size settles as it comes: nothing is measured until that is over.
      await button.evaluate(async (e) => { for (let same = 0, last = ''; same < 10; ) { await new Promise(requestAnimationFrame); const r = e.getBoundingClientRect(), now = `${r.x} ${r.y} ${r.width}`; same = now === last ? same + 1 : 0; last = now; } });
      const was = await place(page, '.filter-btn'), first = await place(page, '.inbox-lists .rows');
      assert.equal(await heading.count(), 0);
      assert.equal(await button.getAttribute('aria-label'), 'Filter sessions: All');
      assert.deepEqual(await filterSays(page), ['All', 'Working 2', 'Finished 1', 'Held up 0']);
      await push({ ...SOME, Reads: { is: 'busy', you: 180 }, Rests: { is: 'limited', you: 240 } }, 1);
      assert.deepEqual([await place(page, '.filter-btn'), (await place(page, '.inbox-lists .rows')).y], [was, first.y], 'a count moves nothing');
      await push(SOME, 2);
      // By keys alone: one that nobody does takes no press.
      await button.focus();
      await page.keyboard.press('Enter');
      const choice = (says: string) => page.getByRole('menuitemradio', { name: says });
      await choice('All').waitFor();
      await page.waitForFunction(() => document.activeElement?.closest('[role=menu]'));
      assert.equal(await choice('Held up').getAttribute('aria-disabled'), 'true');
      assert.equal(await choice('All').getAttribute('aria-checked'), 'true');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await heading.waitFor();
      assert.deepEqual([await says(), await shown(page)], ['Working 2 Show all', ['Builds', 'Tests']]);
      assert.deepEqual([await button.getAttribute('aria-label'), await button.getAttribute('data-on')], ['Filter sessions: Working', 'working']);
      assert.deepEqual(await place(page, '.filter-btn'), was, 'it stands where it stood');
      await page.waitForFunction(() => document.activeElement?.matches('.filter-btn'));
      // Those you were shown stay, whatever they do next, and the heading counts what stands under it: never "Nothing" over a row.
      await push({ ...SOME, Tests: { you: 120 } }, 3);
      await page.getByText('1 changed').waitFor();
      assert.deepEqual([await says(), await shown(page)], ['Working 1 · 1 changed Show all', ['Builds', 'Tests']]);
      await push({ ...SOME, Builds: { you: 60 }, Tests: { you: 120 } }, 4);
      await page.getByText('2 changed').waitFor();
      assert.deepEqual([await says(), await shown(page)], ['Working 0 · 2 changed Show all', ['Builds', 'Tests']]);
      // Once they've ended too it's still not an empty page.
      await push({ Reads: SOME.Reads!, Rests: SOME.Rests! }, 5);
      await page.locator('.inbox-lists .session-entry-link').first().waitFor({ state: 'detached' });
      assert.equal(await says(), 'Nothing working Show all');
      await page.getByRole('button', { name: 'Show all' }).focus();
      await page.keyboard.press('Enter');
      await heading.waitFor({ state: 'detached' });
      assert.deepEqual(await shown(page), ['Reads', 'Rests']);
      assert.equal(await page.evaluate(() => document.activeElement?.matches('.filter-btn')), true, 'the keyboard is on the button that brings it back');
      assert.deepEqual(errors, []);
    } finally { await mine.close(); }
  });
}

test("beside what needs you the filter's heading is level with that one, and so are the cards under both", T, async () => {
  const { ctx, page, errors, push } = await open(browser, dist, { ...DESK, reducedMotion: 'reduce' }, { ...SOME, Asks: { is: 'waiting', you: 60 } });
  try {
    await filterTo(page, 'Working');
    await push({ ...SOME, Tests: { you: 120 }, Asks: { is: 'waiting', you: 60 } }, 1);
    await page.getByText('1 changed').waitFor();
    const [needs, only] = [await place(page, '.inbox-col .section-label'), await place(page, '.section-row .section-label')];
    assert.ok(Math.abs(needs.middle - only.middle) <= 1, JSON.stringify({ needs, only }));
    const [card, rows] = [await place(page, '.requests'), await place(page, '.inbox-lists .rows')];
    assert.ok(Math.abs(card.y - rows.y) <= 1, JSON.stringify({ card, rows }));
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});

test('the filter is 44 px to a finger and on the page at every size of text, on or off', T, async () => {
  for (const [width, percent] of [[320, 100], [320, 160], [320, 200], [390, 100], [390, 230]] as const) {
    const { ctx, page, errors, push } = await open(browser, dist, { ...PHONE, viewport: { width, height: 844 } }, SOME);
    try {
      await textAt(page, percent);
      for (const on of [false, true]) {
        if (on) {
          await filterTo(page, 'Working');
          await push({ ...SOME, Tests: { you: 120 } }, 1);
          await page.locator('.section-row').waitFor();
        }
        await page.waitForTimeout(300);
        const out = await page.evaluate(() => {
          const out: string[] = [];
          for (const b of document.querySelectorAll<HTMLElement>('.filter-btn, .section-row .btn')) {
            const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
            if (r.left < 0 || r.right > innerWidth) out.push(`${b.className} is off the page`);
            for (const [dx, dy] of [[0, -21], [0, 21], ...(b.matches('.filter-btn') ? [[-21, 0], [21, 0]] : [])]) if (!b.contains(document.elementFromPoint(x + dx, y + dy))) out.push(`${b.className}: a finger ${dx}, ${dy} px from its middle isn't on it`);
          }
          const head = [...document.querySelectorAll<HTMLElement>('.title-pick, .page-head .icon-btn')].map((e) => e.getBoundingClientRect());
          if (head.some((r, i) => head.slice(0, i).some((q) => r.left < q.right && r.top < q.bottom))) out.push('the buttons at the top lie on each other');
          if (new Set(head.slice(1).map((r) => Math.round(r.top + r.height / 2))).size > 1) out.push('the buttons at the top are not in one line');
          const title = document.querySelector<HTMLElement>('.title-name')!;
          if (title.scrollWidth > title.clientWidth + 1) out.push(`the title is cut: ${title.clientWidth} of ${title.scrollWidth}`);
          const [label, all] = ['.section-row .section-label', '.section-row .btn'].map((q) => document.querySelector(q)?.getBoundingClientRect());
          if (label && all && label.right > all.left && label.bottom > all.top) out.push('the heading runs into Show all');
          for (const e of document.querySelectorAll<HTMLElement>('.section-row .section-label, .section-row .section-label > *')) if (e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().height > 1.7 * parseFloat(getComputedStyle(e).fontSize)) out.push(`cut or broken: ${e.textContent}`);
          if (document.documentElement.scrollWidth > innerWidth) out.push('the page goes over its side');
          return out;
        });
        assert.deepEqual(out, [], `${width} px, text at ${percent} %, ${on ? 'on' : 'off'}`);
      }
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  }
});

// The button and the heading leave the screen with the rows, but not that some are left out.
for (const [name, engine, path] of ENGINES) for (const [where, options, percent] of [['phone', PHONE, 100], ['phone, large text', { ...PHONE, viewport: { width: 320, height: 844 } }, 160], ['computer', DESK, 100]] as const) {
  test(`${name}, ${where}: scrolled down, the bar at the top says the filter after a name that may be cut`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async (t) => {
    const mine = withoutWorker(await engine.launch({ executablePath: path }));
    try {
      const long = 'Orbit and all of its many smaller moons, near and far';
      const many: Many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`Work ${i + 1}`, { is: 'busy', you: 60 * (i + 1), space: long }]));
      const spaces = [{ id: long, name: long, kind: 'space', path: '~/spaces/Orbit', contextPath: '~/spaces/Orbit', exists: true, live: 1, conversations: 1, lastActivityAt: Math.floor(Date.now() / 1000), roots: [], projects: [], memory: [], artifacts: [] }];
      const { isMobile: _, ...plain } = options as typeof options & { isMobile?: boolean };
      for (const [title, kept] of [['Inbox', {}], [long, { 'ah.inboxProject': JSON.stringify({ name: long, host: 'host' }) }]] as const) {
        const { ctx, page, errors } = await open(mine, dist, name === 'Firefox' ? plain : options, many, kept, spaces);
        if (!(await page.evaluate(() => CSS.supports('animation-timeline: scroll()')))) { await ctx.close(); return t.skip('no bar in this browser'); }
        await textAt(page, percent);
        const head = await place(page, '.title-pick');
        await filterTo(page, 'Working');
        const bar = page.locator('.page-bar');
        const sees = () => bar.evaluate((e) => {
          const r = e.getBoundingClientRect(), [name, what] = [...e.children].map((c) => c.getBoundingClientRect());
          return { says: e.textContent, opacity: Number(getComputedStyle(e).opacity), top: Math.round(r.top - e.parentElement!.getBoundingClientRect().top), whole: e.lastElementChild!.scrollWidth <= Math.ceil(what.width), apart: what.left >= name.right - 1, on: what.left >= 0 && what.right <= innerWidth };
        });
        assert.deepEqual(await sees().then((s) => [s.says, s.opacity]), [`${title} · Working`, 0], 'not over the title itself');
        assert.deepEqual(await place(page, '.title-pick'), head, 'the title stands where it stood');
        await page.locator('.page.mission-inbox').evaluate((e) => e.scrollTo(0, 700));
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.page-bar')!).opacity === '1', undefined, { timeout: 5000 });
        assert.deepEqual(await sees(), { says: `${title} · Working`, opacity: 1, top: 0, whole: true, apart: true, on: true }, title);
        assert.equal(await page.locator('.page.mission-inbox').evaluate((e) => getComputedStyle(e, '::before').content), 'none', 'one bar');
        assert.deepEqual(errors, []);
        await ctx.close();
      }
    } finally { await mine.close(); }
  });
}

test("on a Space's page the filter stands right of Sessions and Notes, as high; on Notes it goes and the switch stays; it lasts into another Space, not over a reload", T, async () => {
  const names = ['Orbit', 'Atlas'];
  const spaces = names.map((name) => ({ id: name, name, kind: 'space', path: `~/spaces/${name}`, contextPath: `~/spaces/${name}`, exists: true, live: 1, conversations: 1, lastActivityAt: now, roots: [], projects: [], memory: [], artifacts: [] }));
  const there: Many = { ...Object.fromEntries(Object.entries(SOME).map(([k, v]) => [k, { ...v, space: 'Orbit' }])), Draws: { is: 'busy', you: 60, space: 'Atlas' }, Waits: { you: 60, space: 'Atlas' } };
  for (const [where, options, percent] of [['phone', PHONE, 100], ['phone, large text', { ...PHONE, viewport: { width: 320, height: 844 } }, 160], ['computer', DESK, 100]] as const) {
    const { ctx, page, errors } = await open(browser, dist, options, there, { 'ah.inboxProject': JSON.stringify({ name: 'Orbit', host: 'host' }) }, spaces);
    try {
      await textAt(page, percent);
      await page.locator('.space-portal-tabs').waitFor();
      await page.waitForTimeout(300);
      assert.equal(await page.locator('.filter-btn').count(), 1, `${where}: one of it`);
      const seg = await place(page, '.space-portal-tabs'), button = await place(page, '.filter-btn');
      assert.ok(Math.abs(button.height - seg.height) <= 4 && Math.abs(button.middle - seg.middle) <= 1 && button.x - seg.right >= 8 && button.x - seg.right <= 12, `${where}: ${JSON.stringify({ seg, button })}`);
      await page.locator('.space-portal-tabs button', { hasText: 'Notes' }).click();
      await page.locator('.filter-btn').waitFor({ state: 'detached' });
      const { x, y, height } = await place(page, '.space-portal-tabs');
      assert.deepEqual([x, y, height], [seg.x, seg.y, seg.height], `${where}: the switch stands still`);
      await page.locator('.space-portal-tabs button', { hasText: 'Sessions' }).click();
      await filterTo(page, 'Working');
      assert.deepEqual(await shown(page), ['Builds', 'Tests'], where);
      await page.locator('button.title-pick').click();
      await page.getByRole('menuitemradio', { name: /^Atlas/ }).click();
      await page.locator('.section-row', { hasText: 'Working' }).waitFor();
      assert.deepEqual(await shown(page), ['Draws'], `${where}: in another Space`);
      await page.reload();
      await page.locator('.filter-btn').waitFor();
      // (This device starts in Orbit, each time.)
      assert.deepEqual([await page.locator('.section-row').count(), await shown(page)], [0, ['Builds', 'Tests', 'Reads', 'Rests']], `${where}: a new start shows all`);
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  }
});

test("what's pinned stands first with a pin under its time, after what it's at, and no heading", T, async () => {
  for (const [where, options] of [['phone', PHONE], ['a window without columns', { viewport: { width: 1100, height: 900 } }], ['computer', DESK], ['wide window', WIDE]] as const) {
    const { ctx, page, errors } = await open(browser, dist, options, { ...TEN, 'Release notes': { ...TEN['Release notes']!, is: 'attention' } });
    try {
      assert.equal(await page.getByText('Pinned', { exact: true }).count(), 0, `${where}: no heading`);
      const rows = await page.locator('.inbox-lists .session-entry-link').evaluateAll((all) => all.map((e) => {
        const pin = e.querySelector('.pin-mark')?.getBoundingClientRect(), age = e.querySelector('.age')?.getBoundingClientRect(), sub = e.querySelector('.sub')!.getBoundingClientRect(), name = e.querySelector('.name')!.getBoundingClientRect();
        const mark = [...e.querySelectorAll('.marks > :not(.pin-mark)')].map((m) => m.getBoundingClientRect()).filter((m) => m.width);
        return { name: e.querySelector('.name')!.firstChild!.textContent!.trim(), pin: !!pin, under: !pin || (pin.top >= age!.bottom - 3 && Math.abs(pin.right - age!.right) < 3), free: !pin || (pin.left >= sub.right - 1 && pin.top >= name.bottom - 3), after: !pin || mark.every((m) => m.right <= pin.left), marks: mark.length };
      }));
      assert.deepEqual(rows.filter((r) => r.pin).map((r) => r.name), ['Release notes', 'Checkout page'], where);
      assert.deepEqual(rows.slice(0, 2).map((r) => r.pin), [true, true], `${where}: they are the first`);
      assert.deepEqual(rows.filter((r) => !r.under || !r.free || !r.after), [], where);
      assert.deepEqual(rows.slice(0, 2).map((r) => r.marks), [1, 0], `${where}: with something to say, and without`);
      assert.equal(await page.locator('.inbox-lists').getByRole('img', { name: 'Pinned' }).count(), 2, `${where}: a screen reader hears it`);
      if (!('hasTouch' in options)) await page.getByRole('button', { name: 'Show sidebar' }).click(), await page.locator('.side-pinned').waitFor(), assert.equal(await page.locator('.side-pinned').getByRole('img', { name: 'Pinned' }).count(), 2, `${where}: in the sidebar too`);
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  }
});

// A card over the rows moves them, and the finger on its way to one lands on another. When it came or went, when the finger came down and on which row, all by the page's own clock.
type Tapped = { came: number; down: number; row: string | null };
const QUIET: Many = { ...at(TEN, 0, DOES.slice(0, 5)), 'Who may sign': { is: 'idle', you: 40 * MIN } };
const ASKS: Many = { ...QUIET, 'Who may sign': { is: 'waiting', you: 40 * MIN } };
const soon = async (page: Page) => {
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const t: Tapped = { came: 0, down: 0, row: null };
    (window as unknown as { tapped: Tapped }).tapped = t;
    const count = () => document.querySelectorAll('.need-open, .need-line').length;
    const were = count();
    new MutationObserver(() => { if (!t.came && count() !== were) t.came = performance.now(); }).observe(document.body, { subtree: true, childList: true });
    addEventListener('pointerdown', (e) => { t.down = e.timeStamp; t.row = (e.target as Element).closest('a.row')?.querySelector('.name')?.firstChild?.textContent?.trim() ?? null; }, true);
  });
};
/** The middle of a row in sight, clear of the tabs. */
const aRow = (page: Page, nth: number) => page.evaluate((nth) => {
  const all = [...document.querySelectorAll('.inbox-lists a.row')].map((e) => e.getBoundingClientRect()).filter((r) => r.top > 250 && r.bottom < 730);
  const r = all[nth % all.length]!;
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}, nth);
const opened = async (page: Page) => {
  await page.waitForTimeout(150);
  const key = await page.evaluate(() => location.hash.slice(1));
  return key ? (stateOf(ASKS).windows.find((w: { key: string }) => key.includes(w.key))?.title ?? key) : null;
};
for (const [name, engine, path] of [['Chromium', chromium, executablePath], ['WebKit', webkit, webkitPath]] as const) for (const [how, from, to] of [['comes', QUIET, ASKS], ['goes', ASKS, QUIET]] as const) {
  test(`${name}, phone: for 0.4 s after a card ${how} over the rows a tap on one opens nothing, and then the one under the finger`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 120_000 }, async () => {
    const mine = withoutWorker(await engine.launch({ executablePath: path }));
    const once = async (wait: number, nth: number) => {
      const { ctx, page, push } = await open(mine, dist, PHONE, from);
      try {
        // Under Reduce Motion the rows stand in their new places at once. Gliding, they begin outside their group, which cuts them off, and for a moment a finger finds none anywhere.
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await soon(page);
        await push(to);
        await page.waitForFunction((wait) => { const { came } = (window as unknown as { tapped: Tapped }).tapped; return came && performance.now() - came >= wait; }, wait, { polling: 'raf' });
        const { x, y } = await aRow(page, nth);
        await page.touchscreen.tap(x, y);
        const went = await opened(page);
        const { came, down, row } = await page.evaluate(() => (window as unknown as { tapped: Tapped }).tapped);
        const after = Math.round(down - came);
        // (Between the two nobody can say which it was.)
        if (after < 395) assert.equal(went, null, `a tap on ${row} ${after} ms after`);
        assert.ok(row, `the finger came down on a row, ${after} ms after`);
        if (after > 420) assert.equal(went, row, `a tap ${after} ms after`);
        return after;
      } finally { await ctx.close(); }
    };
    try {
      for (const [least, most, first] of [[0, 140, 10], [140, 300, 170], [300, 395, 310], [420, 640, 440]] as const) {
        const seen: number[] = [];
        // How late a tap comes is the machine's: as often as it takes for one in that time.
        for (let wait: number = first, ms = -1; ms < least || ms >= most; seen.push(ms)) {
          assert.ok(seen.length < 14, `none between ${least} and ${most} ms: ${seen}`);
          ms = await once(wait, seen.length);
          if (ms >= most) wait = Math.max(0, wait - (ms - most) - 15);
          else if (ms < least) wait += least - ms + 15;
        }
      }
    } finally { await mine.close(); }
  });
}
// The card itself comes to stand where the rows were: its Yes was given to a command nobody had read.
for (const [name, engine, path] of [['Chromium', chromium, executablePath], ['WebKit', webkit, webkitPath]] as const) {
  test(`${name}: on a phone a card that opens by itself takes no finger for 0.75 s, a key as ever; on a computer 0.4 s`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 180_000 }, async () => {
    const mine = withoutWorker(await engine.launch({ executablePath: path }));
    const asks = stateOf(ASKS);
    asks.windows.find((w: { title: string }) => w.title === 'Who may sign').ask = { kind: 'permission', text: 'Clear the build folder?', options: [{ key: '1', label: 'Yes' }, { key: '2', label: 'No' }] };
    const ask = (page: Page) => page.evaluate((s) => (window as unknown as { push: (s: unknown) => void }).push(s), asks);
    /** A page with nothing asked; under Reduce Motion, so the card stands in its place at once. */
    const quiet = async (options: typeof PHONE | typeof DESK) => {
      const it = await open(mine, dist, options, QUIET);
      await it.page.emulateMedia({ reducedMotion: 'reduce' });
      return { ...it, yes: it.page.locator('.need-open button', { hasText: 'Yes' }).first() };
    };
    /** Where its Yes comes to stand. */
    const where = async (options: typeof PHONE | typeof DESK) => {
      const { ctx, page, yes } = await quiet(options);
      await ask(page);
      await page.waitForTimeout(500);
      const { x, y, width, height } = (await yes.boundingBox())!;
      await ctx.close();
      return [x + width / 2, y + height / 2] as const;
    };
    /** A press there so long after the card came: when it came down, and whether the Yes was given. */
    const once = async (options: typeof PHONE | typeof DESK, [x, y]: readonly [number, number], wait: number, how: 'finger' | 'mouse' | 'key') => {
      const { ctx, page, yes } = await quiet(options);
      try {
        let given = 0;
        page.on('request', (r) => void (r.url().endsWith('/choose') && given++));
        await soon(page);
        await page.evaluate(() => addEventListener('keydown', (e) => ((window as unknown as { tapped: Tapped }).tapped.down = e.timeStamp), true));
        await ask(page);
        await page.waitForFunction((wait) => { const { came } = (window as unknown as { tapped: Tapped }).tapped; return came && performance.now() - came >= wait; }, wait, { polling: 'raf' });
        if (how === 'finger') await page.touchscreen.tap(x, y);
        else if (how === 'mouse') await page.mouse.click(x, y);
        else {
          await yes.focus();
          await page.keyboard.press('Enter');
        }
        await page.waitForTimeout(150);
        const { came, down } = await page.evaluate(() => (window as unknown as { tapped: Tapped }).tapped);
        return { after: Math.round(down - came), given };
      } finally { await ctx.close(); }
    };
    try {
      // (Within 30 ms of the end nobody can say which it was.)
      for (const [options, how, least, most, first, takes] of [
        [PHONE, 'finger', 200, 395, 280, 0], [PHONE, 'finger', 430, 560, 450, 0], [PHONE, 'finger', 580, 720, 600, 0], [PHONE, 'finger', 800, 1200, 900, 1],
        [PHONE, 'key', 460, 700, 480, 1], [DESK, 'mouse', 460, 700, 480, 1],
      ] as const) {
        const seen: number[] = [], place = await where(options);
        // How late a press comes is the machine's: as often as it takes for one in that time.
        for (let wait: number = first; ; ) {
          assert.ok(seen.length < 14, `${how}: none between ${least} and ${most} ms: ${seen}`);
          const { after, given } = await once(options, place, wait, how);
          seen.push(after);
          if (after >= least && after <= most) {
            assert.equal(given, takes, `${how}, ${options === PHONE ? 'phone' : 'computer'}: ${after} ms after it came`);
            break;
          }
          wait = Math.max(0, wait + (after > most ? most - after - 20 : least - after + 20));
        }
      }
    } finally { await mine.close(); }
  });
}
test('a row opens at once where no card moved it: after a filter you chose, beside the cards on a computer, and by a key', T, async () => {
  const phone = await open(browser, dist, PHONE, QUIET);
  const desk = await open(browser, dist, DESK, QUIET);
  const key = await open(browser, dist, PHONE, QUIET);
  try {
    await soon(phone.page);
    await filterTo(phone.page, 'Working');
    const { x, y } = (await phone.page.locator('.inbox-lists a.row').last().boundingBox())!;
    await phone.page.touchscreen.tap(x + 80, y + 20);
    const went = await opened(phone.page);
    assert.ok(went && went === (await phone.page.evaluate(() => (window as unknown as { tapped: Tapped }).tapped.row)), `opened ${went}`);

    await soon(desk.page);
    const row = desk.page.locator('.inbox-lists a.row', { hasText: 'Dark theme' });
    const box = (await row.boundingBox())!;
    await desk.push(ASKS);
    await desk.page.waitForFunction(() => (window as unknown as { tapped: Tapped }).tapped.came);
    await desk.page.mouse.click(box.x + 80, box.y + 20);
    assert.equal(await opened(desk.page), 'Dark theme');

    await soon(key.page);
    await key.page.locator('.inbox-lists a.row', { hasText: 'Dark theme' }).focus();
    await key.push(ASKS);
    await key.page.waitForFunction(() => (window as unknown as { tapped: Tapped }).tapped.came);
    await key.page.keyboard.press('Enter');
    assert.equal(await opened(key.page), 'Dark theme');
  } finally { for (const { ctx } of [phone, desk, key]) await ctx.close(); }
});

const names = (page: Page, rows: string) => page.locator(rows).evaluateAll((all) => all.map((e) => (e.querySelector('.name, .side-name') ?? e).firstChild!.textContent!.trim()));
const until = async (page: Page, is: () => Promise<boolean>, why: string) => {
  for (const end = Date.now() + 9000; !(await is()); await page.waitForTimeout(40)) assert.ok(Date.now() < end, why);
};

for (const [where, options] of [['phone', PHONE], ['computer', DESK]] as const) {
  test(`${where}: a Chief with nineteen workers has them behind one line until you open it; what you left open stays, and no state opens or closes it`, T, async () => {
    const { ctx, page, errors, push } = await open(browser, dist, options, LOTS);
    try {
      const rows = '.team-rows .session-entry-link';
      const line = page.locator('main .team-disclosure');
      const says = async () => (await line.innerText()).trim();
      assert.deepEqual([await names(page, rows), await says()], [[], '19 workers · 5 working · 2 finished']);
      // Each card is one group: the Chief's, then the two others pinned, then the rest.
      const cards = () => page.locator('.inbox-lists .rows:not(.team-rows)').evaluateAll((all) => all.map((e) => e.querySelectorAll(':scope > .session-entry').length));
      assert.deepEqual((await cards()).slice(0, 2), [1, 2]);
      if (options === PHONE) {
        const fold = 844 - 90;
        for (const name of ['Chief of staff', 'Release 2.4', 'Checkout page']) {
          const box = (await page.locator('main .session-entry-link', { hasText: name }).boundingBox())!;
          assert.ok(box.y + box.height < fold, `${name} is on the first screen (${Math.round(box.y + box.height)} of ${fold})`);
        }
      }
      // One behind the line needs you: its card is on top, and the line stays as it is.
      assert.equal(await page.locator('.need-open .card-title').first().innerText(), 'Card checks');
      await push({ ...LOTS, 'Card checks': { ...LOTS['Card checks']!, is: 'idle' }, 'Audit log': { ...LOTS['Audit log']!, is: 'waiting' }, 'Refund flow': { ...LOTS['Refund flow']!, is: 'idle' } });
      await page.locator('.need-open .card-title', { hasText: 'Audit log' }).waitFor();
      assert.deepEqual([await names(page, rows), await says()], [[], '19 workers · 4 working · 2 finished']);
      await line.click();
      await until(page, async () => (await names(page, rows)).length === 19, 'all of them');
      assert.equal(await says(), '19 workers', 'open, their rows say what they do');
      assert.deepEqual((await names(page, rows)).slice(0, 3), ['Refund flow', 'Card checks', 'Receipts'], 'by when they were opened');
      const asks = page.locator(rows, { hasText: 'Audit log' });
      assert.match(await asks.innerText(), /Asked a question/);
      assert.doesNotMatch(await asks.innerText(), /Ship it behind a flag/, 'the question stands on its card only');
      assert.equal(await asks.locator('.pill').count(), 0);
      await page.reload();
      await line.waitFor();
      assert.equal((await names(page, rows)).length, 19, 'kept on this device');
      await line.click();
      await until(page, async () => (await names(page, rows)).length === 0, 'and closed again');
      if (options === DESK) {
        // The sidebar has the same line; the session on screen is never behind it.
        await page.getByRole('button', { name: 'Show sidebar' }).click();
        await page.locator('.sidebar .side-row').first().waitFor();
        const side = page.locator('.sidebar .side-row.of-team');
        assert.equal(await side.count(), 0);
        const more = page.locator('.side-more');
        assert.match((await more.innerText()).replace(/\s+/g, ' ').trim(), /^Audit log needs you$/, 'the one that waits, named');
        assert.equal((await more.boundingBox())!.height, 32, 'one line, whatever its numbers');
        const pink = await more.locator('b').evaluate((el) => { const own = getComputedStyle(el).color; (el as HTMLElement).style.color = 'var(--accent)'; const accent = getComputedStyle(el).color; (el as HTMLElement).style.color = ''; return [own, accent, getComputedStyle(el.parentElement!).color]; });
        assert.ok(pink[0] === pink[1] && pink[0] !== pink[2], `in the color of what needs you: ${pink}`);
        const now = { ...LOTS, 'Card checks': { ...LOTS['Card checks']!, is: 'idle' as const }, 'Audit log': { ...LOTS['Audit log']!, is: 'waiting' as const } };
        await push({ ...now, 'Audit log': { ...now['Audit log'], is: 'idle' } });
        await until(page, async () => (await more.innerText()).trim() === '19 workers · 5 working · 2 finished', 'no one waits: what they do');
        assert.equal((await more.boundingBox())!.height, 32, 'only its words change');
        await push(now);
        await until(page, async () => /needs you/.test(await more.innerText()), 'and one does again');
        assert.equal(await more.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)', 'a line, not a button on a ground');
        await more.click();
        assert.equal(await side.count(), 19);
        await side.filter({ hasText: 'Audit log' }).locator('a').click();
        await more.click();
        await until(page, async () => (await side.count()) === 1, 'only the one on screen');
      }
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });
}

test('one an agent starts comes in at the end of its list; one you write to is the first', T, async () => {
  const { ctx, page, errors, push } = await open(browser, dist, DESK, TEN, OPENED());
  try {
    const rows = '.inbox-lists .session-entry-link';
    const was = await names(page, rows);
    assert.deepEqual(was, Object.keys(TEN), 'pinned, the Chief and its workers, the rest');
    await push({ ...TEN, 'By an agent': { is: 'busy', you: 0, theirs: true, opened: 0 }, 'Its worker': { is: 'busy', you: 0, theirs: true, under: 'Payments lead', opened: 0 } });
    await until(page, async () => (await names(page, rows)).length === 12, 'both are there');
    assert.deepEqual(await names(page, rows), [...was.slice(0, 6), 'Its worker', ...was.slice(6), 'By an agent']);
    await push({ ...TEN, 'By an agent': { is: 'busy', you: 1 } });
    await until(page, async () => (await names(page, rows))[6] === 'By an agent', 'yours now, the first of the rest');
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});

const BESIDE = { 'ah.side': '1' };
test("the sidebar has what's pinned in one group over the projects, in your order, and not a second time under its own", T, async () => {
  const HOUSE: Many = {
    'Release notes': { is: 'busy', you: 60, pinned: true, order: 200, project: 'orbit-web', opened: 650 },
    'Payments lead': { is: 'idle', you: 60, pinned: true, order: 100, chief: true, project: 'orbit-pay', opened: 900 },
    'Refund flow': { is: 'waiting', you: 60, under: 'Payments lead', project: 'orbit-api', opened: 800 },
    'Search is slow': { is: 'idle', you: 60, project: 'orbit-api', opened: 700 },
    'Dark theme': { is: 'idle', you: 60, project: 'orbit-web', opened: 600 },
  };
  const { ctx, page, errors, push } = await open(browser, dist, DESK, HOUSE, BESIDE);
  try {
    const reads = () => page.locator('.side-scroll').evaluate((el) => [...el.querySelectorAll('.side-label > .grow, .side-row .name, .side-more, .side-needs')].map((x) => x.textContent!.trim()));
    const PINNED = ['Payments lead', 'Refund flow needs you', 'Release notes'];
    assert.deepEqual(await reads(), [...PINNED, 'Projects', 'orbit-api', 'Search is slow', 'orbit-web', 'Dark theme'], 'orbit-pay has nothing left to show');
    await push({ ...HOUSE, 'Dark theme': { ...HOUSE['Dark theme']!, pinned: true, order: 300 } });
    await until(page, async () => (await reads()).join() === [...PINNED, 'Dark theme', 'Projects', 'orbit-api', 'Search is slow'].join(), 'pinned: up there');
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});

test('the sidebar stands under the pointer too: who comes or ends does it once you are off the list, or by your own hand', T, async () => {
  const { ctx, page, errors, push } = await open(browser, dist, DESK, TEN, { ...OPENED(), ...BESIDE });
  try {
    const rows = '.side-row .side-session';
    const all = async () => (await page.locator(`${rows} .name`).allInnerTexts()).map((x) => x.trim());
    const was = await all();
    assert.equal(was.length, 10);
    const row = page.locator('.side-row', { hasText: 'Search is slow' });
    const at = (await row.boundingBox())!;
    await page.mouse.move(at.x + 60, at.y + 12, { steps: 3 });
    const { 'Release notes': _, ...rest } = TEN;
    await push({ ...rest, 'By an agent': { is: 'busy', you: 0, theirs: true, opened: 0 } });
    await page.waitForTimeout(1200);
    assert.deepEqual(await all(), was, 'nothing under the pointer');
    assert.equal((await row.boundingBox())!.y, at.y);
    await page.mouse.move(900, 500);
    await until(page, async () => (await all()).join() === [...was.filter((n) => n !== 'Release notes'), 'By an agent'].join(), 'and then as they are');
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});
