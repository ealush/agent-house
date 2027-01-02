// The Inbox leads with what needs you; every session has a place under it that only you change (docs/spec/03-attention.md
// ATT-2; steady-list.test.ts measures that in every frame), and nothing moves under the pointer or
// away from the keyboard. The state is pushed into the page, so each change is exact.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { build } from 'vite';
import type { Ask } from '../../web/api.ts';
import { PAUSE_MS } from '../../web/askGuard.ts';
import { fittedTones } from '../../web/fittedTones.ts';
import { contrast } from '../../web/statusColors.ts';
import { omarchyVars, type OmarchyPalette } from '../../web/theme.ts';
import { withoutWorker } from './withoutWorker.ts';
import { stood } from './stood.ts';
import { overHttp } from './overHttp.ts';
import { filterSays, filterTo } from './filterMenu.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
const fixture = (name: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', `${name}.json`), 'utf8'));

type Status = 'waiting' | 'busy' | 'attention' | 'idle';
const now = Math.floor(Date.now() / 1000);
type More = { /** The sidebar is open: it has the sessions then, and the page what needs you and who works. */ beside?: true; pins?: string[]; /** What a session said last, and when you last wrote to it: hours ago. */ wrote?: Record<string, number>; /** What was left in a session's box. */ drafts?: Record<string, string>; /** Its plan's limit. */ limits?: Record<string, string>; /** The session used last. */ used?: string; /** The command a session's hook told of. */ told?: Record<string, string>; /** What a session asks, when it isn't the usual question. */ asks?: Record<string, string>; /** Or a request as the host reads it off the screen. */ requests?: Record<string, Ask>; /** What waits in a session, and its pull request. */ marks?: Record<string, { queued: number; checks: string }>; /** Or the part of a question of several it's at. */ dialog?: Record<string, NonNullable<Ask['dialog']>>; /** When the turn of what waits began. */ turn?: number | null; /** When what waits asked. */ since?: number; /** The host's name for a request, when it isn't made of its words; null: an older host, which sends none. */ askId?: string | null; /** The answers of a session that asks, when they aren't the usual one. */ choices?: Array<{ key: string; label: string; description?: string }>; /** Who was there before, in their order: a session keeps its id when one before it has gone. */ ids?: string[]; /** A decision that waits, by its title. */ decision?: string; /** What it can be answered with, when it isn't a go-ahead. */ answers?: string[]; /** Last used on another device. */ from?: { client: string; device: string; title: string } };
/** The fixture's state with these sessions, by name. */
function stateOf(sessions: Record<string, Status>, more: More = {}) {
  const state = fixture('state');
  const one = state.windows[0];
  state.jobs = more.decision ? { next: [], running: [], uncertain: [], waiting: [{ id: 'job-1', runId: 'run-1', name: 'Nightly', title: more.decision, body: 'It would go out to everyone.', askedAt: now - 60, ...(more.answers ? { options: more.answers, freeText: true } : {}) }] } : null;
  state.review = null;
  state.notices = null;
  state.interruptions = null;
  // As the host names it: by its words and its choices.
  const askId = (title: string) => (more.askId !== undefined ? more.askId : JSON.stringify([more.dialog?.[title]?.question, more.dialog?.[title]?.answered, more.asks?.[title]]));
  const ids = [...new Set([...(more.ids ?? []), ...Object.keys(sessions)])];
  state.windows = Object.entries(sessions).map(([title, status]) => [title, status, ids.indexOf(title)] as const).map(([title, status, i]) => ({
    ...one, uid: `bbe9002${i}`, id: `@2${i}`, name: title, title, agent: 'claude', launch: 'claude', feed: 'claude', harnessId: `bbe9002${i}`,
    status, limit: more.limits?.[title] ?? null, queued: more.marks?.[title]?.queued ?? 0, draft: more.drafts?.[title] ? { text: more.drafts[title], at: now } : null, supervision: null, pinned: !!more.pins?.includes(title), lastActive: now - 60 * (i + 1),
    ...(more.marks?.[title] ? { scm: { branch: 'b', dirty: 0, pull: { number: 10422, title: 'It', url: 'https://github.com/a/b/pull/10422', state: 'open', checks: more.marks[title].checks } } } : {}),
    reply: more.wrote?.[title] === undefined ? one.reply : { role: 'assistant', text: 'Done.', at: (now - 60) * 1000, userAt: (now - more.wrote[title] * 3600) * 1000 },
    activity: title === more.used ? now + 60 : one.activity,
    busySince: status === 'busy' ? now - 5 : null, turnSince: status === 'busy' ? now - 5 : status === 'waiting' ? (more.turn === undefined ? now - 300 : more.turn) : null,
    ...(status === 'waiting' && more.since ? { waitingSince: more.since } : {}),
    askId: status === 'waiting' ? askId(title) : null,
    ...(more.told?.[title] ? { detail: `$ ${more.told[title]}` } : {}),
    ask: status !== 'waiting' ? null : more.requests?.[title] ?? (more.dialog?.[title] ? { kind: 'choice', text: more.dialog[title].question, dialog: more.dialog[title] } : { kind: 'question', text: more.asks?.[title] ?? 'Where should sessions live?', options: more.choices ?? [{ key: '1', label: 'Postgres' }] }),
  }));
  return state;
}

/** The lists on the page: a computer's sidebar, which has them otherwise, is put away unless it's asked for. */
async function open(browser: Browser, dist: string, size: { width: number; height: number }, sessions: Record<string, Status>, more?: More) {
  const ctx = await browser.newContext({ viewport: size, hasTouch: size.width < 500 });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let state = stateOf(sessions, more);
  if (more?.from) state.focus = { client: more.from.client, device: more.from.device, at: Date.now(), key: state.windows.find((w: { title: string }) => w.title === more.from!.title).uid };
  const sent: string[] = [];
  await overHttp(page);
  await page.addInitScript((beside) => {
    if (localStorage.getItem('ah.side') === null) localStorage.setItem('ah.side', beside ? '1' : '0');
    const w = window as unknown as { push: (s: unknown) => void; feeds: EventTarget[] };
    w.feeds = [];
    w.push = (s) => w.feeds.forEach((f) => f.dispatchEvent(new MessageEvent('state', { data: JSON.stringify(s) })));
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        if (!url.includes('/feed/')) w.feeds.push(this);
        // As the host's stream does: open, then the whole state.
        setTimeout(async () => {
          this.dispatchEvent(new Event('open'));
          if (!url.includes('/feed/')) this.dispatchEvent(new MessageEvent('state', { data: await (await fetch('/api/state')).text() }));
        }, 10);
      }
      close() { this.readyState = 2; }
    }
    window.EventSource = Events as unknown as typeof EventSource;
  }, !!more?.beside);
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    if (route.request().method() === 'POST' && /\/(choose|answer|questions|decide)$/.test(api)) sent.push(api);
    return route.fulfill({ json: api.endsWith('/state') ? state : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
      : api.endsWith('/prompts') ? (api === '/api/prompts' ? [] : { prompts: [] }) : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {} });
  });
  await page.goto('https://ah.test/');
  await page.locator('h1.page-title').waitFor();
  const push = (next: Record<string, Status>, more?: More) => {
    state = stateOf(next, more);
    return page.evaluate((s) => (window as unknown as { push: (s: unknown) => void }).push(s), state);
  };
  return { ctx, page, errors, push, /** The answers the host was sent. */ sent };
}

/** Puts the sidebar away: the sessions it had are on the page then. */
const putAway = async (page: Page) => {
  await page.getByRole('button', { name: 'Hide sidebar' }).click();
  await page.locator('.sidebar').waitFor({ state: 'detached' });
};

/** The page's own clock stands still from here, but for the time let pass: a pause of 600 ms can't run out between two looks from out here. */
async function still(page: Page) {
  await page.clock.install();
  const now = () => page.evaluate(() => Date.now());
  await page.clock.pauseAt(await now() + 50).catch(async (e: Error) => {
    // On a busy machine those 50 ms are over before it's asked. The clock stands still by then all the same: the time it shows can't be over.
    if (!e.message.includes('Cannot fast-forward to the past')) throw e;
    await page.clock.pauseAt(await now());
  });
  return (ms: number) => page.clock.runFor(ms);
}

/** What the page lists, in order: its headings, cards and rows. */
const lists = (page: Page) => page.locator('main .inbox-lists').evaluate((box) =>
  [...box.querySelectorAll<HTMLElement>('.section-name, .quiet-toggle, .card-title, .need-title, .rows .name')].map((el) => el.textContent!.trim()));
const reads = async (page: Page, want: string[], why: string) => {
  const end = Date.now() + 8000;
  let got: string[] = [];
  while (Date.now() < end) {
    got = await lists(page);
    if (JSON.stringify(got) === JSON.stringify(want)) return;
    await page.waitForTimeout(50);
  }
  assert.deepEqual(got, want, why);
};

const until = async (is: () => boolean, why: string) => {
  for (const end = Date.now() + 8000; !is(); await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end, why);
};

/** The row of the session called just that. `hasText: 'C'` also takes one from "Dec 24", as any row says once its day is over. */
const named = (p: Page, rows: string, name: string) => p.locator(rows).filter({ has: p.getByText(name, { exact: true }) });

const skip = !executablePath && 'no Chromium';
/** One column; from 1240 px beside the sidebar what needs you has a side of its own, from 1680 every group has (their own tests, below). */
const desktop = { width: 1180, height: 900 };
const wide = { width: 1440, height: 900 };
const wider = { width: 1920, height: 1080 };
const all: Record<string, Status> = { Asks: 'waiting', Works: 'busy', Done: 'attention', Rests: 'idle', Sleeps: 'idle' };
/** Two more, that you wrote to days ago: the first five always show. */
const many: Record<string, Status> = { ...all, Old: 'idle', Older: 'idle' };
const wrote = { Asks: 1, Works: 2, Done: 3, Rests: 4, Sleeps: 5, Old: 50, Older: 60 };
let dist: string;
let browser: Browser;

// One page and one browser for all; each test has its own window, and its own time.
before(async () => {
  if (skip) return;
  dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : mkdtempSync(join(tmpdir(), 'ah-inbox-'));
  if (!process.env.AH_UI_DIST) await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  browser = withoutWorker(await chromium.launch({ executablePath }));
});
after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

test('desktop: needs you, then every session in its own place; the old ones are a line that closes, and remembers', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors, push } = await open(browser, dist, desktop, many, { wrote, beside: true });
  await page.locator('.need-open').waitFor();
  assert.equal(await page.locator('main .new-btn, main .inbox-search').count(), 0, 'the sidebar has New session and Search');
  assert.equal(await page.locator('.nav-item', { hasText: 'Inbox' }).locator('.count').innerText(), '1', 'its count is what needs you');
  await putAway(page);
  const closed = ['Needs you', 'Asks', 'Sessions', 'Asks', 'Works', 'Done', 'Rests', 'Sleeps', '2 older'];
  const old = page.locator('.quiet-toggle');
  await reads(page, [...closed, 'Old', 'Older'], 'the page lists them now, so they start open');
  await old.click();
  await reads(page, closed, 'closed, the old ones are one line');
  // The pointer goes: the rows under it stay as they are.
  await page.mouse.move(2, 2);
  assert.equal(await old.getAttribute('aria-expanded'), 'false');
  // What one of those does is said on the line, and it stays there until you come back to the page; one you write to is back at once.
  await push({ ...many, Older: 'busy' }, { wrote });
  await reads(page, [...closed.slice(0, -1), '2 older · 1 working'], 'it works');
  await push(many, { wrote: { ...wrote, Older: 0 } });
  await reads(page, ['Needs you', 'Asks', 'Sessions', 'Older', 'Asks', 'Works', 'Done', 'Rests', 'Sleeps', '1 older'], 'you wrote to it');
  await push(many, { wrote });
  await page.reload();
  await reads(page, closed, 'opened again');
  await old.click();
  await reads(page, [...closed, 'Old', 'Older'], 'opened by a click');
  await page.reload();
  await reads(page, [...closed, 'Old', 'Older'], 'and still open after a reload');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the filter counts who works, who finished and who is held up; it shows only those, and they stay while they change', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors, push } = await open(browser, dist, desktop, all, { wrote, limits: { Sleeps: 'Weekly limit' } });
  await page.locator('.filter-btn').waitFor();
  assert.deepEqual(await filterSays(page), ['All', 'Working 1', 'Finished 1', 'Held up 1']);
  await filterTo(page, 'Working');
  await reads(page, ['Needs you', 'Asks', 'Working', 'Works'], 'only who works; what needs you stays');
  await push({ ...all, Works: 'attention', Rests: 'busy' }, { wrote, limits: { Sleeps: 'Weekly limit' } });
  await reads(page, ['Needs you', 'Asks', 'Working', 'Works', 'Rests'], 'one that is done stays, one that starts joins');
  assert.deepEqual(await filterSays(page), ['All', 'Working 1', 'Finished 2', 'Held up 1']);
  await push({ ...all, Works: 'idle' }, { wrote });
  await reads(page, ['Needs you', 'Asks', 'Working', 'Works', 'Rests'], 'none works now, and those you were shown stay');
  // (The names were the same before: its heading says when this one is here.)
  await page.locator('.section-row', { hasText: /^\s*Working\s*0\s*· 2 changed\s*Show all\s*$/ }).waitFor({ timeout: 8000 });
  await page.getByRole('button', { name: 'Show all' }).click();
  await reads(page, ['Needs you', 'Asks', 'Sessions', 'Asks', 'Works', 'Done', 'Rests', 'Sleeps'], 'all again');
  assert.deepEqual(await filterSays(page), ['All', 'Working 0', 'Finished 1', 'Held up 0']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a card says how long it has waited for you, not when its session last spoke', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors, push } = await open(browser, dist, desktop, { Asks: 'waiting' }, { since: now });
  const age = page.locator('.card-age');
  await page.getByText('now', { exact: true }).and(age).waitFor({ timeout: 8000 });
  await push({ Asks: 'waiting' }, { since: now - 2 * 3600 });
  await page.getByText('2h', { exact: true }).and(age).waitFor({ timeout: 8000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

// "individual buttons are indistinguishable", said of the plain rows they were.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: every answer looks like a button, closing a question doesn't`, { skip, timeout: 120_000 }, async () => {
  const size = phone ? { width: 393, height: 852 } : desktop;
  type Look = { name: string; x: number; y: number; width: number; height: number; ground: string; edge: number; line: string; round: number; text: number };
  const looks = (page: Page, css: string) => page.locator(css).evaluateAll((all) => all.map((el): Look => {
    const [r, cs] = [el.getBoundingClientRect(), getComputedStyle(el)];
    const words = document.createRange();
    words.selectNodeContents(el.querySelector('.ask-label') ?? el);
    return { name: el.textContent!.trim(), x: r.x, y: r.y, width: r.width, height: r.height, ground: cs.backgroundColor, edge: parseFloat(cs.borderTopWidth), line: cs.borderTopColor, round: Math.min(parseFloat(cs.borderTopLeftRadius), r.height / 2), text: words.getBoundingClientRect().x - r.x };
  }));
  const corner = 14;
  const clear = 'rgba(0, 0, 0, 0)';

  const long = 'No, pin `better-sqlite3` to the last version that builds, and look at it again when Node 26 has been out for a month';
  const asked = await open(browser, dist, size, { Rests: 'idle' }, { decision: 'Drop `node:sqlite`?', answers: ['Yes, drop it', long, 'Wait for me'] });
  const card = asked.page.locator('.card-decision');
  await card.waitFor();
  const answers = await looks(asked.page, '.card-decision .ask-option');
  assert.deepEqual(answers.map((a) => a.name), ['Yes, drop it', long.replaceAll('`', ''), 'Wait for me']);
  assert.deepEqual([await card.locator('.card-title code').innerText(), await card.locator('.ask-option code').innerText()], ['node:sqlite', 'better-sqlite3'], 'code, without its ticks');
  const [field] = await looks(asked.page, '.decision-text input');
  for (const a of [...answers, field]) {
    assert.ok(a.edge >= 1 && Math.abs(a.x - answers[0].x) < 1 && Math.abs(a.width - field.width) < 1, `an edge, in one column: ${JSON.stringify(a)}`);
    assert.ok(phone ? a.height >= 48 : a.height >= 36, `${a.name}: ${a.height} high`);
  }
  for (const a of answers) {
    assert.ok(a.ground !== clear && a.ground === answers[0].ground, `${a.name}: a ground, and none leads (${a.ground})`);
    assert.ok(a.line !== clear && a.line === answers[0].line, `${a.name}: an edge you can see, the same on each (${a.line})`);
    assert.ok(Math.abs(a.text - 16) <= 1, `${a.name}: its words start ${a.text} in`);
  }
  assert.ok(answers[1].height > answers[0].height + 10, 'the long one has more lines');
  assert.deepEqual([...answers, field].map((a) => a.round), [corner, corner, corner, corner], 'one corner, however many lines, and the field beside them has it too');
  assert.ok(field.line === answers[0].line && field.ground !== answers[0].ground, 'where you write has that edge too, and is not filled');
  const down = [...answers, field].slice(1).map((a, i) => Math.round(a.y - answers[i].y - answers[i].height));
  assert.deepEqual(down, [8, 8, 8], 'one group');
  // Closing it: words only, smaller, further off; Answer comes with something to send.
  const [out] = await looks(asked.page, '.card-decision .card-foot button');
  assert.deepEqual([out.name, out.ground], ['Dismiss', clear]);
  assert.ok(out.y - field.y - field.height >= 12 && (!phone || out.height >= 44), `${JSON.stringify(out)} under ${JSON.stringify(field)}`);
  const answer = card.getByRole('button', { name: 'Answer', exact: true });
  assert.equal(await answer.count(), 0);
  await card.getByRole('textbox', { name: 'Your answer to “Drop node:sqlite?”' }).fill('Next week');
  const [send] = await looks(asked.page, '.decision-text .btn');
  assert.ok(send.height === field.height && Math.abs(send.x + send.width - field.x - field.width) < 1, 'beside the words, as tall');
  assert.deepEqual(asked.errors, []);
  await asked.ctx.close();

  // You read all of what you're asked before its answers, near the most it may be (500 characters) too.
  const three = 'The refund is recorded before the provider confirms it. I can move it into the provider’s callback, or keep it where it is and undo it if they say no. Which do you want?';
  const whole = await open(browser, dist, size, { Rests: 'idle' }, { decision: `${three} ${three} ${three}`.slice(0, 480), answers: ['Move it', 'Undo it'] });
  const title = whole.page.locator('.card-decision .card-title');
  await title.waitFor();
  assert.equal(await title.evaluate((el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1), true, 'nothing of the question is cut');
  const [asks, who, first] = await Promise.all(['.card-title', '.card-from', '.ask-option'].map(async (c) => (await whole.page.locator(`.card-decision ${c}`).first().boundingBox())!));
  assert.ok(first.y >= asks.y + asks.height, 'over its answers');
  if (phone) assert.ok(asks.width > 280 && who.y >= asks.y + asks.height - 5, `the card's width, who asks under it: ${JSON.stringify([asks, who])}`);
  assert.deepEqual(whole.errors, []);
  await whole.ctx.close();

  // A closed one between two open ones: as far from the card over it as from the one under it, and no hairline anywhere in the group.
  const rows = await open(browser, dist, size, { A: 'waiting', B: 'waiting', C: 'waiting', D: 'waiting', E: 'waiting' });
  await named(rows.page, '.need-line', 'D').click();
  await rows.page.waitForFunction(() => document.querySelectorAll('.need-open').length === 3);
  await rows.page.waitForTimeout(500);
  const [over, row, under] = await Promise.all([rows.page.locator('.need-open').nth(1), rows.page.locator('.need-line').first(), rows.page.locator('.need-open').last()].map(async (l) => (await l.boundingBox())!));
  const [air, below] = [row.y - over.y - over.height, under.y - row.y - row.height];
  assert.ok(air >= 0 && Math.abs(air - below) < 1, `${air} over it, ${below} under it`);
  const hairline = (l: Locator) => l.evaluate((el, phone) => { const s = getComputedStyle(el, phone ? undefined : '::after'); return s.content !== 'none' && parseFloat(s.borderBottomWidth) > 0 && s.borderBottomColor !== 'rgba(0, 0, 0, 0)'; }, phone);
  for (const line of await rows.page.locator('.need-line').all()) assert.equal(await hairline(line), false, 'the card holds them together, no lines between them');
  await rows.ctx.close();

  const wants = await open(browser, dist, size, { A: 'waiting' }, { choices: [{ key: '1', label: 'Yes' }, { key: '2', label: 'Yes, and always', description: 'For this folder' }, { key: '3', label: 'No' }] });
  await wants.page.locator('.need-open .ask-option').first().waitFor();
  const [yes, always, no] = await looks(wants.page, '.need-open .ask-option');
  assert.ok(yes.ground !== always.ground && always.ground === no.ground && no.ground !== clear, 'one filled, the others alike');
  assert.deepEqual([yes.round, always.round, no.round], [corner, corner, corner], 'one corner, with a description too');
  assert.ok(always.line !== clear && always.line === no.line, 'with an edge you can see');
  assert.equal(yes.line, yes.ground, 'the filled one needs none: its edge is its own color, so all are the same size');
  assert.deepEqual(wants.errors, []);
  await wants.ctx.close();
});

test('phone: nothing else lists them, so the old ones start open', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await open(browser, dist, { width: 393, height: 852 }, many, { wrote });
  await reads(page, ['Needs you', 'Asks', 'Sessions', 'Asks', 'Works', 'Done', 'Rests', 'Sleeps', '2 older', 'Old', 'Older'], 'every session');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('one text edge: headings, titles, questions and answers start on it; a phone gives the card its own margins', { skip, timeout: 120_000 }, async () => {
  const edge = (page: Page, sel: string) => page.locator(sel).first().evaluate((e) => {
    const r = document.createRange();
    r.selectNodeContents(e);
    return Math.round(r.getBoundingClientRect().left);
  });
  for (const width of [1440, 1180, 1000]) {
    const { ctx, page, errors } = await open(browser, dist, { width, height: 900 }, { A: 'waiting', B: 'waiting', C: 'waiting', D: 'attention' });
    await page.locator('.need-line').waitFor();
    // Beside the marks: titles, what's asked, what's said. In a column each group has that edge of its own.
    const at = await edge(page, '.card-title');
    for (const sel of ['.need-title', '.need-ask', '.need-open .ask-panel', ...(width === 1440 ? [] : ['.rows .name', '.rows .sub'])]) assert.ok(Math.abs((await edge(page, sel)) - at) <= 1, `${width}: ${sel} at ${await edge(page, sel)}, the card's title at ${at}`);
    // A group's heading stands over its marks.
    const mark = await page.locator('.need-line .session-disc').evaluate((e) => e.getBoundingClientRect().left);
    assert.ok(Math.abs((await edge(page, '.section-name')) - mark) <= 1, `${width}: the heading at ${await edge(page, '.section-name')}, the marks at ${mark}`);
    const list = await page.locator('.inbox-lists').evaluate((e) => e.getBoundingClientRect().width);
    assert.ok(list <= (width === 1440 ? 1280 : 920), `${list} wide`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  const { ctx, page } = await open(browser, dist, { width: 393, height: 852 }, { A: 'waiting', B: 'attention' });
  await page.locator('.card-needs').waitFor();
  const card = (await page.locator('.card-needs').boundingBox())!;
  assert.deepEqual([card.x, card.width], [16, 361], '16 px on each side');
  assert.equal(await edge(page, '.need-open .ask-panel'), 28, 'the question starts on the padding, not after the mark');
  // The mark stands for the agent's name: it's in its tooltip and read aloud, not written beside the title again.
  const mark = page.locator('.card-needs .card-head .glow');
  assert.match((await mark.getAttribute('title')) ?? '', /^Claude Code/);
  assert.match((await mark.locator('.sr-only').textContent()) ?? '', /^Claude Code/);
  assert.doesNotMatch(await page.locator('.card-needs .card-from').innerText(), /Claude/);
  for (const m of ['.card-head .session-disc img', '.rows .row .session-disc img']) assert.equal((await page.locator(m).first().boundingBox())!.width, 20, `${m}: 20 beside a title of 17`);
  await ctx.close();
});

test("a request's line says what waits, not the question every request ends in; one whose beginning has scrolled off says where to read it", { skip, timeout: 120_000 }, async () => {
  const requests: Record<string, Ask> = {
    Tool: { kind: 'tool', cut: false, text: 'Tool use\n  github - create_issue(title: "Rounding")\nDo you want to proceed?' },
    Command: { kind: 'command', cut: false, text: 'Bash command\n  ./keys/rotate.sh --all\n  Rotate the API signing keys\nDo you want to proceed?' },
    Long: { kind: 'tool', cut: true, text: '(The beginning has scrolled off: read it in the terminal before you answer.)\n  psql --file verify.sql\n  rm -rf ./dist\nDo you want to proceed?' },
    // As a host reads one off the screen.
    Seen: { kind: 'screen', cut: false, text: 'Bash command\n  ./keys/check.sh\n  Check the keys\nDo you want to proceed?' },
  };
  for (const size of [desktop, { width: 393, height: 852 }]) {
    const { ctx, page, errors } = await open(browser, dist, size, { First: 'waiting', Second: 'waiting', Tool: 'waiting', Command: 'waiting', Long: 'waiting', Seen: 'waiting' }, { requests, told: { Command: './keys/rotate.sh --all' } });
    await reads(page, ['Needs you', 'First', 'Second', 'Tool', 'Command', 'Long', 'Seen', 'Sessions', 'First', 'Second', 'Tool', 'Command', 'Long', 'Seen'], 'six');
    if (process.env.AH_UI_SHOTS) await page.screenshot({ path: join(process.env.AH_UI_SHOTS, `inbox-lines-${size.width}.png`) });
    const line = (name: string) => named(page, '.need-line', name).locator('.need-ask').innerText();
    assert.equal(await line('Tool'), 'github - create_issue(title: "Rounding")');
    assert.equal(await line('Command'), 'Wants to run ./keys/rotate.sh --all');
    assert.equal(await line('Long'), 'Wants your permission: read it in the terminal', 'never a piece of it, which would read as all of it');
    // In the list the row says what kind of thing it is, as the card does once it's open.
    for (const name of Object.keys(requests)) {
      const row = await named(page, 'main .rows .row', name).locator('.asks').innerText();
      const card = named(page, '.need-open', name);
      if (!(await card.count())) await named(page, '.need-line', name).click();
      assert.equal(row, await card.locator('.card-kind').innerText(), name);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('phone: the last row scrolls clear of the tab bar', { skip, timeout: 120_000 }, async () => {
  const many = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`S${i}`, 'idle' as const]));
  const { ctx, page } = await open(browser, dist, { width: 393, height: 852 }, many);
  await page.locator('main .rows .row').last().waitFor();
  await page.locator('main .page').evaluate((e) => (e.scrollTop = e.scrollHeight));
  const gap = () => page.evaluate(() => document.querySelector('.tabbar')!.getBoundingClientRect().top - [...document.querySelectorAll('main .rows .row')].at(-1)!.getBoundingClientRect().bottom);
  assert.ok((await gap()) >= 16, `${await gap()} px between them`);
  await ctx.close();
});

test('the first two that need you are open, the next a line each; the count is one, everywhere', { skip, timeout: 120_000 }, async () => {
  for (const size of [desktop, { width: 393, height: 852 }]) {
    const { ctx, page, errors, push } = await open(browser, dist, size, { A: 'waiting', Z: 'waiting', B: 'waiting', C: 'waiting' }, { beside: true });
    await page.locator('.need-line').first().waitFor();
    assert.equal(await page.locator(size.width > 500 ? '.nav-item .count' : '.tabbar .badge').first().innerText(), '4');
    if (size.width > 500) await putAway(page);
    await reads(page, ['Needs you', 'A', 'Z', 'B', 'C', 'Sessions', 'A', 'Z', 'B', 'C'], 'four');
    assert.equal(await page.locator('.card-needs').count(), 2, 'two cards');
    const lines = page.locator('.need-line');
    assert.match(await lines.first().innerText(), /B[\s\S]*Where should sessions live\?/, 'its question on the line');
    assert.match(await page.locator('.section-label').first().innerText(), /4$/);
    assert.match(await page.title(), /^\(4\) /);
    // Opened in place, with the keyboard in it; the first two stay open.
    await named(page, '.need-line', 'C').focus();
    await page.keyboard.press('Enter');
    await page.locator('.card-needs').filter({ has: page.locator('.card-title', { hasText: /^C$/ }) }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.closest('.card-needs')?.querySelector('.card-title')?.textContent), 'C');
    assert.equal(await page.locator('.card-needs').count(), 3);
    // All three answered: the one left opens by itself, and lets a press meant for the last one pass.
    await page.evaluate(() => {
      const w = window as unknown as { settled: boolean[] };
      w.settled = [];
      new MutationObserver(() => {
        const b = [...document.querySelectorAll('.need-open')].find((e) => e.querySelector('.card-title')?.textContent === 'B');
        if (b) w.settled.push(b.hasAttribute('inert'));
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['inert'] });
    });
    await push({ A: 'idle', Z: 'idle', B: 'waiting', C: 'idle' });
    await page.locator('.need-open:not([inert]) .card-title', { hasText: 'B' }).waitFor();
    assert.equal(await page.evaluate(() => (window as unknown as { settled: boolean[] }).settled[0]), true, 'inert at first');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('the keyboard stays on a row whose session comes to need you', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors, push } = await open(browser, dist, desktop, { Asks: 'waiting', Also: 'waiting', One: 'busy', Two: 'busy' });
  await page.locator('main .rows .row', { hasText: 'Two' }).focus();
  await push({ Asks: 'waiting', Also: 'waiting', One: 'busy', Two: 'waiting' });
  await page.locator('.need-line', { hasText: 'Two' }).waitFor();
  assert.match(await page.evaluate(() => document.activeElement?.className + ' ' + document.activeElement?.textContent), /^row .*Two/);
  // On its line over the lists Enter opens it, and lands on its title: a second Enter gives no answer.
  await page.locator('.need-line', { hasText: 'Two' }).focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.classList.contains('card-title') && document.activeElement.textContent === 'Two');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a question read off the screen: its answer names its request, and its ticks go with it, not on to the same words with other rows', { skip, timeout: 120_000 }, async () => {
  const asks = (labels: string[], askId: string, more = {}): More => ({ askId, dialog: { A: { question: 'Which ones go?', multiSelect: true, options: labels.map((label) => ({ label })), total: 1, answered: 0, ...more } } });
  const { ctx, page, errors, push } = await open(browser, dist, { width: 1440, height: 900 }, { A: 'waiting' }, asks(['The old logs', 'The drafts'], 'ask-1'));
  const bodies: unknown[] = [];
  page.on('request', (r) => void (r.method() === 'POST' && r.url().endsWith('/questions') && bodies.push(r.postDataJSON())));
  const row = (label: string) => page.locator('.ask-row', { hasText: label });
  const ticked = () => page.locator('.ask-row.on').allInnerTexts();
  await row('The old logs').waitFor();
  await page.waitForTimeout(700);
  await row('The old logs').click();
  assert.equal((await ticked()).length, 1);
  // The same request, drawn again with the cursor elsewhere: what's ticked stays.
  await push({ A: 'waiting' }, asks(['The old logs', 'The drafts'], 'ask-1', { cursor: 2 }));
  await page.waitForTimeout(200);
  assert.match((await ticked()).join(), /The old logs/, 'the same request keeps its tick');
  // Asked again in the same words, about other things.
  await push({ A: 'waiting' }, asks(['The database', 'The drafts'], 'ask-2'));
  await row('The database').waitFor();
  assert.deepEqual(await ticked(), [], 'nothing is ticked that was ticked for the one before');
  assert.deepEqual(bodies, []);
  await page.waitForTimeout(700);
  await row('The drafts').click();
  await page.locator('.need-open .ask-submit').click();
  await until(() => bodies.length === 1, 'the answer');
  assert.deepEqual(bodies, [{ current: { question: 'Which ones go?', answer: { picked: [1] } }, prompt: 'ask-2' }]);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a question open on the page is begun in the terminal: what was ticked there is ticked here, and stays in the answer', { skip, timeout: 120_000 }, async () => {
  const q = { question: 'Which ones go?', multiSelect: true, options: [{ label: 'The old logs' }, { label: 'The drafts' }] };
  const whole: More = { askId: 'ask-1', requests: { A: { kind: 'choice', text: q.question, questions: [q] } as Ask } };
  const begun: More = { askId: 'ask-1', dialog: { A: { ...q, options: [{ label: 'The old logs', checked: true }, { label: 'The drafts', checked: false }], total: 1, answered: 0 } } };
  const { ctx, page, errors, push } = await open(browser, dist, { width: 1440, height: 900 }, { A: 'waiting' }, whole);
  const bodies: unknown[] = [];
  page.on('request', (r) => void (r.method() === 'POST' && r.url().endsWith('/questions') && bodies.push(r.postDataJSON())));
  await page.locator('.ask-row', { hasText: 'The old logs' }).waitFor();
  await page.waitForTimeout(700);
  await push({ A: 'waiting' }, begun);
  await page.waitForTimeout(700);
  assert.match((await page.locator('.ask-row.on').allInnerTexts()).join(), /The old logs/, 'ticked in the terminal');
  await page.locator('.ask-row', { hasText: 'The drafts' }).click();
  await page.locator('.need-open .ask-submit').click();
  await until(() => bodies.length === 1, 'the answer');
  assert.deepEqual((bodies[0] as { current: { answer: unknown } }).current.answer, { picked: [0, 1] });
  assert.deepEqual(errors, []);
  await ctx.close();
});

// What a tap on the Inbox answers, on a phone.
{
  const part = (n: number, total = 3) => ({ question: `Part ${n + 1}: which one?`, multiSelect: false, options: [{ label: `First of ${n + 1}` }, { label: `Second of ${n + 1}` }], total, answered: n });
  const asks = (dialog: ReturnType<typeof part>) => ({ dialog: { A: dialog } });
  const start = async (first: More = {}) => {
    const o = await open(browser, dist, { width: 393, height: 852 }, { A: 'waiting' }, { ...asks(part(0)), ...first });
    const box = (await o.page.locator('.ask-row', { hasText: 'First of 1' }).boundingBox())!;
    // Not on a text: only where the finger is counts. Both parts have an answer there.
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const tap = () => o.page.touchscreen.tap(at.x, at.y);
    const under = () => o.page.evaluate(({ x, y }) => document.elementsFromPoint(x, y).some((e) => e.closest('.ask-row, .ask-option')), at);
    // The card stands in the same place for every part (measured: it never moves), but a hit test
    // made in the same frame the card stops being inert can still miss it under load. Count frames,
    // not time: two frames after inert goes, the answer is under the finger or the row is red, so a
    // card that comes to its place late still fails. Slow machines get slow frames.
    const settled = async () => {
      await o.page.locator('.need-open:not([inert])').waitFor();
      await o.page.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
    };
    /** The session asks this now; whether its card took no press as it first stood there. */
    const next = (sessions: Record<string, Status>, more: More, words: string) => o.page.evaluate(async ({ s, words }) => {
      (window as unknown as { push: (s: unknown) => void }).push(s);
      while (!document.querySelector('.need-open')?.textContent?.includes(words)) await new Promise(requestAnimationFrame);
      return document.querySelector('.need-open')!.hasAttribute('inert');
    }, { s: stateOf(sessions, more), words });
    return { ...o, tap, under, next, settled };
  };

  // Two taps in a row are one answer, with a host that's quick, one that answers between them, and a slow one.
  for (const [gap, host] of [[80, 10], [150, 10], [250, 10], [250, 150], [80, 600], [250, 600]]) test(`phone: two taps ${gap} ms apart, the next part after ${host} ms: only the first answers`, { skip, timeout: 120_000 }, async () => {
    const { ctx, page, errors, sent, tap, next, under, settled } = await start();
    await tap();
    const first = Date.now();
    await until(() => sent.length === 1, 'the first answers');
    const arrives = page.waitForTimeout(Math.max(0, host - (Date.now() - first))).then(() => next({ A: 'waiting' }, asks(part(1)), 'Part 2'));
    await page.waitForTimeout(Math.max(0, gap - (Date.now() - first)));
    await tap();
    await arrives;
    assert.ok(await page.evaluate(() => document.querySelector('.need-open')!.textContent!.includes('Part 2')));
    await settled();
    assert.ok(await under(), 'an answer is where the finger was');
    await page.waitForTimeout(100);
    assert.equal(sent.length, 1, `taps ${gap} ms apart, the next part after ${host} ms: only the first answers`);
    // The next tap, meant for this part, does.
    await tap();
    await until(() => sent.length === 2, 'and the next one answers the part you see');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  // Another request that looks like the next part: a second tap meant for the first answers nothing, however late it stands there.
  // `bare`: it isn't what was asked there, and stands under that place (docs/spec/03-attention.md); a part of the same question stays in it.
  const others: Array<[string, Record<string, Status>, More, string, boolean, More?]> = [
    ['another session, whose question was half answered elsewhere', { A: 'idle', B: 'waiting' }, { dialog: { B: { ...part(1), question: 'B asks part 2?' } } }, 'B asks part 2?', true],
    ['the same session, a new question of as many parts', { A: 'waiting' }, { dialog: { A: { ...part(0), question: 'Something else?' } } }, 'Something else?', true],
    ['the same session a turn later, half answered elsewhere', { A: 'waiting' }, { dialog: { A: { ...part(1), question: 'A later part 2?' } }, turn: now }, 'A later part 2?', true],
    ['a part from an older host, which doesn’t name the turn', { A: 'waiting' }, { ...asks(part(1)), turn: null }, 'Part 2', false, { turn: null }],
  ];
  for (const [what, sessions, more, words, bare, first] of others) test(`phone: a second tap meant for the first answers nothing: ${what}`, { skip, timeout: 120_000 }, async () => {
    const { ctx, page, errors, sent, tap, next, under } = await start(first);
    await tap();
    await until(() => sent.length === 1, 'the first answers');
    // Past the 400 ms from the tap: only from when it stands does it still wait.
    await page.waitForTimeout(450);
    assert.equal(await next(sessions, more, words), true, `${what}: takes no press at first`);
    await page.waitForTimeout(100);
    await tap();
    await page.locator('.need-open:not([inert])').waitFor();
    // Asked now: nothing is under a finger while the card takes no press.
    assert.equal(await under(), !bare, `${what}: ${bare ? 'no answer' : 'an answer'} is where the finger was`);
    await page.waitForTimeout(100);
    assert.equal(sent.length, 1, `${what}: not answered by it`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
  // And right after the tap, as a double tap finds it.
  test('phone: the second of two taps answers no other session', { skip, timeout: 120_000 }, async () => {
    const { ctx, page, sent, tap, next } = await start();
    await tap();
    await until(() => sent.length === 1, 'the first answers');
    await next({ A: 'idle', B: 'waiting' }, { dialog: { B: part(1) } }, 'Part 2');
    await page.waitForTimeout(150);
    await tap();
    await page.locator('.need-open:not([inert])').waitFor();
    await page.waitForTimeout(100);
    assert.equal(sent.length, 1, 'the second of two taps answers no other session');
    await ctx.close();
  });

  // The session works for a moment in between: its card goes, and what comes in its place is new there.
  type Back = [what: string, sessions: Record<string, Status>, more: More, words: string, waits: boolean[]];
  const push = (page: Page, state: unknown) => page.evaluate((s) => (window as unknown as { push: (s: unknown) => void }).push(s), state);
  for (const [what, sessions, more, words, waits] of [
    ['the look back', { A: 'waiting' }, { asks: { A: 'Ready to submit your answers?' } }, 'Ready to submit', [true, true]],
    ['its next request', { A: 'waiting' }, { asks: { A: 'And where should events live?' } }, 'And where', [true, true]],
    ['another session’s request', { A: 'idle', B: 'waiting' }, { asks: { B: 'B asks this?' } }, 'B asks this', [true, true]],
    // Still the next part of what stood before: 400 ms from your last press, which are over in the second case.
    ['the next part', { A: 'waiting' }, asks(part(1)), 'Part 2', [true, false]],
    ['a later turn’s second part', { A: 'waiting' }, { ...asks(part(1)), turn: now }, 'Part 2', [true, true]],
  ] as Back[]) for (const [i, gap] of [30, 600].entries()) test(`phone: ${what}, back after ${gap} ms`, { skip, timeout: 120_000 }, async () => {
    const { ctx, page, sent, tap, next } = await start();
    await tap();
    await until(() => sent.length === 1, 'the first answers');
    await push(page, stateOf({ A: 'busy' }));
    await page.locator('.need-open').waitFor({ state: 'detached' });
    await page.waitForTimeout(gap);
    const asked = Date.now();
    assert.equal(await next(sessions, more, words), waits[i], waits[i] ? 'takes no press at first' : 'waits for nothing');
    assert.ok(Date.now() - asked < 1500, `its card is there at once, not once the lists may regroup (${Date.now() - asked} ms)`);
    // On its first answer, where a finger could be.
    const box = (await page.locator('.need-open').locator('.ask-row, .ask-option').first().boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await page.locator('.need-open:not([inert])').waitFor();
    await page.waitForTimeout(100);
    assert.equal(sent.length, waits[i] ? 1 : 2, waits[i] ? 'the tap answered nothing' : 'the tap answers it');
    await ctx.close();
  });

  // A quick host, or a slow page: the card goes in the very step that sends, with no "Sending" drawn between.
  test('phone: your answer and its card go in one step: the next part, 600 ms later, takes your tap at once', { skip, timeout: 120_000 }, async () => {
    const { ctx, page, errors, sent, tap, next } = await start();
    await page.evaluate((busy) => {
      const send = window.fetch;
      window.fetch = (...a) => {
        if (a[1]?.method === 'POST' && document.querySelector('.need-open')) (window as unknown as { push: (s: unknown) => void }).push(busy);
        return send(...a);
      };
    }, stateOf({ A: 'busy' }));
    await tap();
    await until(() => sent.length === 1, 'the first answers');
    await page.locator('.need-open').waitFor({ state: 'detached' });
    await page.waitForTimeout(600);
    assert.equal(await next({ A: 'waiting' }, asks(part(1)), 'Part 2'), false, 'waits for nothing');
    await tap();
    await until(() => sent.length === 2, 'the tap answers it');
    assert.equal(await page.locator('[data-not-sent]').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  // The first request there is, in an Inbox with nothing or only rows: it comes under a finger that was after one of those.
  for (const [what, before] of [['nothing', {}], ['rows', { A: 'busy', B: 'idle', C: 'idle' }]] as Array<[string, Record<string, Status>]>) test(`phone: the first request comes over ${what}`, { skip, timeout: 120_000 }, async () => {
    const { ctx, page, sent, errors } = await open(browser, dist, { width: 393, height: 852 }, before);
    await page.locator(what === 'rows' ? 'main .row' : '.empty-state').first().waitFor();
    const pass = await still(page);
    await push(page, stateOf({ ...before, A: 'waiting' }));
    await pass(100);
    const card = page.locator('.need-open');
    await card.waitFor();
    const box = (await card.locator('.ask-option').first().boundingBox())!;
    assert.equal(await card.evaluate((e) => e.hasAttribute('inert')), true, 'takes no press at first');
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await pass(PAUSE_MS + 100);
    await page.locator('.need-open:not([inert])').waitFor();
    await page.waitForTimeout(100);
    assert.equal(sent.length, 0, 'the tap answered nothing');
    await page.clock.resume();
    await card.locator('.ask-option').first().tap();
    await until(() => sent.length === 1, 'a tap on what stands answers');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('phone: Back from a session, pressed twice: the second press comes down on the Inbox', { skip, timeout: 120_000 }, async () => {
    const { ctx, page, sent } = await open(browser, dist, { width: 393, height: 852 }, { A: 'waiting', B: 'idle' });
    // This stand-in host has no conversation to show.
    await page.route('**/api/sessions/**', (route) => route.fulfill({ status: 404, json: { error: 'none here' } }));
    const box = (await page.locator('.need-open .ask-option').first().boundingBox())!;
    await named(page, 'main .row', 'B').first().tap();
    const back = page.locator('.session-head').getByRole('button', { name: 'Back' });
    await back.waitFor();
    await page.waitForTimeout(500);
    const pass = await still(page);
    await back.tap();
    await pass(100);
    await page.locator('.need-open').waitFor();
    assert.equal(await page.locator('.need-open').evaluate((e) => e.hasAttribute('inert')), true, 'back from a session: takes no press at first');
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await pass(PAUSE_MS + 100);
    await page.locator('.need-open:not([inert])').waitFor();
    await page.waitForTimeout(100);
    assert.equal(sent.length, 0, 'the second press of Back answered nothing');
    await ctx.close();
  });

  for (const [first, then] of [['A', 'B'], ['B', 'A']]) test(`phone: one that comes while another stands goes below it: ${then} after ${first}`, { skip, timeout: 120_000 }, async () => {
    // The host lists A before B.
    const of = (status: Status): Record<string, Status> => ({ A: first === 'A' ? 'waiting' : status, B: first === 'B' ? 'waiting' : status });
    const { ctx, page } = await open(browser, dist, { width: 393, height: 852 }, of('busy'));
    const row = page.locator('.need-open .ask-option').first();
    const was = await row.boundingBox();
    await push(page, stateOf(of('waiting')));
    await page.locator('.need-open .card-title, .need-line .need-title', { hasText: new RegExp(`^${then}$`) }).waitFor();
    // At rest. Not counted: what never ends, the ring of one that works and the header's fade, which follows the scroll.
    await page.waitForFunction(() => document.getAnimations().every((x) => x.playState !== 'running' || x.timeline !== document.timeline || x.effect?.getComputedTiming().endTime === Infinity));
    assert.deepEqual(await row.boundingBox(), was, 'the answers stay where they were');
    await ctx.close();
  });

  // Nothing was pressed in it: answered on another device, or the agent went on.
  for (const [what, from, to, holds] of [
    ['another request in its place', { asks: { A: 'Rename a file?' } }, { asks: { A: 'Delete the folder?' } }, true],
    ['the next part, the one before answered elsewhere', asks(part(0)), asks(part(1)), true],
    ['the same request, drawn again with its words on other lines', { asks: { A: 'Rename a file?' }, askId: 'same' }, { asks: { A: 'Rename a  file?' }, askId: 'same' }, false],
    ['an older host, which names no request: its words may only be drawn again', { asks: { A: 'Rename a file?' }, askId: null }, { asks: { A: 'Rename a file now?' }, askId: null }, false],
  ] as Array<[string, More, More, boolean]>) for (const between of holds ? [0, 200] : [0]) test(`phone: not touched: ${what}${between ? ', after working for a moment' : ''}`, { skip, timeout: 120_000 }, async () => {
    const { ctx, page, sent } = await open(browser, dist, { width: 393, height: 852 }, { A: 'waiting' }, from);
    const words = (m: More) => m.dialog?.A?.question ?? m.asks!.A!;
    await page.locator('.need-open:not([inert])', { hasText: words(from) }).waitFor();
    if (between) {
      await push(page, stateOf({ A: 'busy' }, from));
      await page.locator('.need-open').waitFor({ state: 'detached' });
      await page.waitForTimeout(between);
    }
    const held = await page.evaluate(async ({ s, words }) => {
      (window as unknown as { push: (s: unknown) => void }).push(s);
      const said = () => document.querySelector('.need-open')?.textContent?.replace(/\s+/g, ' ');
      while (!said()?.includes(words.replace(/\s+/g, ' '))) await new Promise(requestAnimationFrame);
      // Drawn: a request of the same words is there from before.
      await new Promise((f) => requestAnimationFrame(() => requestAnimationFrame(f)));
      return document.querySelector('.need-open')!.hasAttribute('inert');
    }, { s: stateOf({ A: 'waiting' }, to), words: words(to) });
    assert.equal(held, holds, holds ? 'takes no press at first' : 'takes your press as before');
    await page.locator('.need-open:not([inert])').waitFor();
    assert.equal(sent.length, 0);
    await ctx.close();
  });

  // However late the part comes: 400 ms after your tap it takes the next at once, and the keyboard has a place.
  test('phone: the next part of a question counts from your last tap, another request from when it stands', { skip, timeout: 120_000 }, async () => {
    const { ctx, page, errors, sent, tap, next } = await start();
    await tap();
    await until(() => sent.length === 1, 'answered');
    await page.waitForTimeout(450);
    assert.equal(await next({ A: 'waiting' }, asks(part(1)), 'Part 2'), false, 'the next part waits for nothing');
    await tap();
    await until(() => sent.length === 2, 'so a tap answers it at once');
    // The look back sends it all, and another request can't be taken back: both wait from when they stand.
    await page.waitForTimeout(450);
    assert.equal(await next({ A: 'waiting' }, { asks: { A: 'Ready to submit your answers?' } }, 'Ready to submit'), true, 'the look back');
    await tap();
    await page.locator('.need-open:not([inert])').waitFor();
    await page.locator('.need-open .ask-option').tap();
    await until(() => sent.length === 3, 'sent');
    await page.waitForTimeout(450);
    assert.equal(await next({ A: 'waiting' }, asks(part(0)), 'Part 1'), true, 'another question, at its first part');
    await page.locator('.need-open:not([inert])').waitFor();
    assert.equal(sent.length, 3, 'the tap on the look back before it could be read sent nothing');
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test('on a busy page too, the next question’s title has the keyboard once it takes a press', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors, push, sent } = await open(browser, dist, desktop, { A: 'waiting' }, { asks: { A: 'Read the file?' } });
  // Whatever waits as long as a card does runs in one go, as on a page that was busy when it came due.
  await page.evaluate(() => {
    const real = window.setTimeout;
    let due: Array<() => void> = [];
    window.setTimeout = ((f: () => void, ms = 0, ...rest: unknown[]) => {
      if (ms <= 300 || ms > 400) return real(f, ms, ...rest);
      if (due.push(f) === 1) real(() => due.splice(0).forEach((g) => g()), ms + 20);
      return 0;
    }) as typeof window.setTimeout;
  });
  await page.locator('.card-needs .card-title').focus();
  await stood(page.locator('.need-open .ask-option').first());
  await page.keyboard.press('1');
  await until(() => sent.length === 1, 'answered');
  await push({ A: 'waiting' }, { asks: { A: 'Write the file?' } });
  const card = page.locator('.need-open', { hasText: 'Write the file?' });
  await card.waitFor();
  await page.locator('.need-open[inert]').waitFor({ state: 'detached' });
  await page.waitForFunction(() => !!document.activeElement?.closest('.need-open'));
  assert.match(await page.evaluate(() => document.activeElement!.className), /card-title/);
  assert.equal(sent.length, 1);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('an answer is never given by a key meant for something else', { skip, timeout: 120_000 }, async () => {
  const settled = (page: Page, name: string) => page.locator('.need-open:not([inert])').filter({ has: page.locator('.card-title', { hasText: new RegExp(`^${name}$`) }) });
  const on = (page: Page) => page.evaluate(() => document.activeElement?.className ?? '');
  // Presses closer together than this are one burst, which belongs to what was there when it began (web/askGuard.ts).
  const pause = (page: Page) => page.waitForTimeout(PAUSE_MS + 50);
  // A key held down as a keyboard sends it: again and again until it's let go, whatever the page does meanwhile.
  const hold = async (page: Page, key: string) => {
    await page.keyboard.down(key);
    let held = true;
    const repeats = (async () => {
      while (held) {
        await page.waitForTimeout(40);
        if (held) await page.keyboard.down(key);
      }
    })();
    return async () => {
      held = false;
      await repeats;
      await page.keyboard.up(key);
    };
  };

  // A decision opened with Enter, pressed twice: the second finds its title, not Go ahead.
  let { ctx, page, errors, push, sent } = await open(browser, dist, desktop, { A: 'waiting', Also: 'waiting' }, { decision: 'Ship it' });
  await page.locator('.need-line', { hasText: 'Ship it' }).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  assert.match(await on(page), /card-title/);
  // Nor does a third, already on Go ahead.
  await page.locator('.card-decision').getByRole('button', { name: 'Go ahead' }).press('Enter');
  await pause(page);
  assert.deepEqual(sent, []);
  await page.locator('.card-decision').getByRole('button', { name: 'Go ahead' }).press('Enter');
  await until(() => sent.length === 1, 'pressed on purpose, it goes ahead');
  await ctx.close();

  // Enter held on a permission's Yes: one answer, whatever has the keyboard while it repeats.
  ({ ctx, page, errors, push, sent } = await open(browser, dist, desktop, { A: 'waiting', B: 'waiting' }));
  await settled(page, 'A').locator('.ask-option').focus();
  await stood(settled(page, 'A').locator('.ask-option'));
  let release = await hold(page, 'Enter');
  await until(() => sent.length === 1, 'answered');
  await push({ A: 'idle', B: 'waiting' });
  await settled(page, 'B').waitFor();
  await settled(page, 'B').locator('.ask-option').focus();
  await page.waitForTimeout(250);
  await release();
  await page.keyboard.press('Enter');
  await pause(page);
  assert.equal(sent.length, 1, 'the next one is not answered by the same press, nor by one right after it');
  await page.keyboard.press('Enter');
  await until(() => sent.length === 2, 'a new press answers it');
  await ctx.close();

  // The same session asks again in the same card: a number held, or pressed again at once, answers only the first.
  ({ ctx, page, errors, push, sent } = await open(browser, dist, desktop, { A: 'waiting' }, { asks: { A: 'Read the file?' } }));
  await page.locator('.card-needs .card-title').focus();
  await stood(page.locator('.need-open .ask-option').first());
  release = await hold(page, '1');
  await until(() => sent.length === 1, 'answered');
  const inert = await page.evaluate(async (s) => {
    (window as unknown as { push: (s: unknown) => void }).push(s);
    while (!document.querySelector('.need-open')?.textContent?.includes('Delete the file?')) await new Promise(requestAnimationFrame);
    return document.querySelector('.need-open')!.hasAttribute('inert');
  }, stateOf({ A: 'waiting' }, { asks: { A: 'Delete the file?' } }));
  assert.equal(inert, true, 'what it asks now takes no press at first');
  await settled(page, 'A').waitFor();
  // The keyboard is in the card again, on the choice the held key names, and answers nothing.
  await page.waitForFunction(() => !!document.activeElement?.closest('.need-open'));
  await page.waitForTimeout(250);
  await release();
  await page.keyboard.press('1');
  await pause(page);
  assert.equal(sent.length, 1, 'the new question is not answered by the old press, nor by one right after it');
  await page.keyboard.press('1');
  await until(() => sent.length === 2, 'a new press answers it');
  // Answered with one press, not held: the next question's title has the keyboard.
  await push({ A: 'waiting' }, { asks: { A: 'Write the file?' } });
  await page.locator('.need-open', { hasText: 'Write the file?' }).waitFor();
  await settled(page, 'A').waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains('card-title'));
  assert.equal(sent.length, 2);
  assert.deepEqual(errors, []);
  await ctx.close();

  // One that comes up over the rows takes no click at first: it could be meant for one of them.
  ({ ctx, page, errors, push, sent } = await open(browser, dist, desktop, { A: 'busy' }));
  await named(page, 'main .rows .row', 'A').waitFor();
  const first = await page.evaluate(async (s) => {
    (window as unknown as { push: (s: unknown) => void }).push(s);
    while (!document.querySelector('.need-open')) await new Promise(requestAnimationFrame);
    return document.querySelector('.need-open')!.hasAttribute('inert');
  }, stateOf({ A: 'waiting' }));
  assert.equal(first, true);
  await settled(page, 'A').locator('.ask-option').click();
  await until(() => sent.length === 1, 'a click answers it');
  assert.deepEqual(errors, []);
  await ctx.close();

  // A finger's first tap answers, with the keyboard anywhere else: on a prompt, and on a go-ahead.
  for (const [card, more] of [['A', undefined], ['Ship it', { decision: 'Ship it' }]] as const) {
    ({ ctx, page, errors, push, sent } = await open(browser, dist, { width: 393, height: 852 }, more ? { B: 'idle' } : { A: 'waiting' }, more));
    const choice = settled(page, card).locator(more ? 'button:has-text("Go ahead")' : '.ask-option').first();
    await choice.waitFor();
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.need-open')), false, 'the keyboard is elsewhere');
    await choice.tap();
    await until(() => sent.length === 1, `one tap answers ${card}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('a session that finishes: its ring closes into the green dot in the sidebar, once', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors, push } = await open(browser, dist, desktop, { Works: 'busy' }, { beside: true });
  await page.locator('.side-session .dot.busy').waitFor();
  await push({ Works: 'attention' });
  const dot = page.locator('.side-session .dot.attention');
  await dot.waitFor();
  assert.deepEqual(await dot.evaluate((e) => ['', '::before'].map((part) => { const c = getComputedStyle(e, part || null); return [c.animationName, c.animationDuration, c.animationIterationCount]; })), [['dot-fill', '0.14s', '1'], ['ring-out', '0.14s', '1']]);
  // Half-way (or already done, on a machine slower than 140 ms).
  const left = await dot.evaluate((e) => {
    for (const a of e.getAnimations({ subtree: true })) { a.pause(); a.currentTime = 70; }
    return Number(getComputedStyle(e, '::before').opacity);
  });
  assert.ok(left < 1, 'the ring is leaving');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a tooltip is for what you point at or reach by key, not for what a closing menu gives focus back to', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await open(browser, dist, desktop, all, { beside: true });
  const tip = page.locator('#ah-tooltip');
  await page.locator('.title-pick').click();
  await page.getByRole('menu').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.classList.contains('title-pick'));
  // Longer than a resting pointer's tooltip takes to show (500 ms).
  await page.waitForTimeout(700);
  assert.equal(await tip.isVisible(), false, 'back on the title: nothing said about it');
  const usage = page.locator('.side-foot').getByRole('button', { name: 'Usage', exact: true });
  await usage.hover();
  await tip.filter({ hasText: 'Usage' }).waitFor();
  await page.mouse.move(700, 600);
  await tip.waitFor({ state: 'hidden' });
  await page.keyboard.press('Tab');
  await usage.focus();
  await tip.filter({ hasText: 'Usage' }).waitFor();
  // Something new under the pointer, which lies still: the keyboard's tooltip stays.
  await page.evaluate(() => new Promise<void>((done) => {
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;left:600px;top:500px;width:200px;height:200px;z-index:9';
    el.addEventListener('pointerover', () => done(), { once: true });
    document.body.append(el);
  }));
  assert.equal(await tip.isVisible(), true, 'still said to the keyboard');
  await page.mouse.move(300, 400);
  await tip.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a session last used on another device says so on its own row, and only there', { skip, timeout: 120_000 }, async () => {
  for (const size of [desktop, { width: 393, height: 852 }]) {
    const { ctx, page, errors, push } = await open(browser, dist, size, { Here: 'busy', There: 'attention' }, { from: { client: 'another', device: 'iPad', title: 'There' } });
    const mark = page.locator('main .from-device');
    await mark.waitFor();
    assert.equal(await mark.count(), 1);
    assert.equal(await page.locator('main .rows .row', { hasText: 'There' }).locator('.from-device').innerText(), 'From iPad');
    if (size.width > 500) {
      await page.getByRole('button', { name: 'Show sidebar' }).click();
      await page.locator('.side-row .from-device').waitFor();
      assert.equal(await page.locator('.side-row .from-device').count(), 1);
      // Its menu stops it saying so.
      await page.locator('.side-row', { hasText: 'There' }).locator('.side-session').click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Hide “From iPad”' }).click();
      await page.locator('.side-row .from-device').waitFor({ state: 'detached' });
      assert.equal(await page.locator('.from-device').count(), 0);
      await putAway(page);
      await page.locator('main .rows .row', { hasText: 'There' }).waitFor();
      assert.equal(await page.locator('.from-device').count(), 0, 'nor on the page');
    }
    assert.deepEqual(errors, []);
    await push({ Here: 'busy' });
    await ctx.close();
  }
});

test('on a card too, in line with where it is from', { skip, timeout: 120_000 }, async () => {
  for (const size of [desktop, { width: 393, height: 852 }]) {
    const { ctx, page, errors } = await open(browser, dist, size, { There: 'waiting' }, { from: { client: 'another', device: 'iPhone', title: 'There' } });
    await page.locator('.card-needs .from-device').waitFor();
    const [mark, from, title] = await page.locator('.card-needs .card-head').evaluate((head) => ['.from-device svg', '.card-from', '.card-title bdi'].map((q) => {
      const r = document.createRange();
      const el = head.querySelector(q)!;
      q.endsWith('svg') ? r.selectNode(el) : r.selectNodeContents(el);
      const b = r.getBoundingClientRect();
      return b.top + b.height / 2;
    }));
    for (const [what, at] of [['its folder', from], ['its title', title]] as const) assert.ok(Math.abs(mark - at) <= 2, `${size.width}: the device's middle is ${mark - at} px off ${what}'s`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('a long title takes two lines at most, and pushes nothing off the page', { skip, timeout: 120_000 }, async () => {
  const long = 'Rewrite the billing importer so a retried webhook never creates a second invoice for the same customer';
  const { ctx, page, errors, push } = await open(browser, dist, { width: 393, height: 852 }, { [long]: 'waiting', Also: 'waiting', [`${long} again`]: 'waiting', [`${long} later`]: 'attention' });
  await page.locator('.need-line').waitFor();
  for (const sel of ['a.card-title', '.need-title', '.rows .name']) {
    const { lines, right } = await page.locator(sel).first().evaluate((e) => ({ lines: e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight), right: e.getBoundingClientRect().right }));
    assert.ok(lines < 2.3, `${sel} takes ${lines} lines`);
    assert.ok(right <= 393, `${sel} stays on the page`);
  }
  // A job's question is what you're asked: it stands whole.
  await push({ Also: 'waiting' }, { decision: `${long}, or leave it as it is until the next version goes out to everyone?` });
  const asked = page.locator('.card-decision .card-title');
  await asked.waitFor();
  const { lines, whole } = await asked.evaluate((e) => ({ lines: e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight), whole: e.scrollHeight <= e.clientHeight + 1 }));
  assert.ok(whole && lines > 2.7, `the question has all its ${lines} lines`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 393);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the keyboard reaches an old session and opens it', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await open(browser, dist, desktop, { Works: 'busy', B: 'idle', C: 'idle', D: 'idle', E: 'idle', Rests: 'idle' }, { wrote: { Works: 1, B: 2, C: 3, D: 4, E: 5, Rests: 70 } });
  const closed = ['Sessions', 'Works', 'B', 'C', 'D', 'E', '1 older'];
  await reads(page, [...closed, 'Rests'], 'open at first');
  await page.locator('.quiet-toggle').focus();
  await page.keyboard.press('Enter');
  await reads(page, closed, 'closed');
  await page.keyboard.press('Enter');
  await reads(page, [...closed, 'Rests'], 'open');
  await page.keyboard.press('ArrowDown');
  assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ''), /Rests/, 'the arrows go on into it');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => location.hash.length > 1);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('nothing comes or goes under the pointer: who ended leaves once it has gone, and who asks says so on its row meanwhile', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors, push } = await open(browser, dist, desktop, { Asks: 'waiting', One: 'busy', Two: 'busy', Done: 'attention' });
  const before = ['Needs you', 'Asks', 'Sessions', 'Asks', 'One', 'Two', 'Done'];
  await reads(page, before, 'before');
  const row = page.locator('main .rows .row', { hasText: 'Two' });
  const at = (await row.boundingBox())!;
  await page.mouse.move(at.x + 200, at.y + at.height / 2, { steps: 3 });
  await push({ Asks: 'waiting', Two: 'waiting', Done: 'attention', New: 'busy' }, { ids: ['Asks', 'One', 'Two', 'Done'] });
  // In words of its own: "Needs you" stands over the cards, and the row's ring is pink.
  await row.locator('.asks').waitFor();
  assert.match(await row.locator('.asks').innerText(), /^(Asked|Wants|Waiting)/);
  assert.doesNotMatch(await row.innerText(), /needs you/i);
  assert.doesNotMatch(await row.innerText(), /working/i, 'it asks: nothing in its row says it works');
  assert.equal(await row.locator('.busy, .ring, .spinner').count(), 0, 'nor its mark');
  assert.match(await page.locator('.section-label').first().innerText(), /2$/, 'and it is counted at once');
  assert.match(await page.title(), /^\(2\) /);
  assert.deepEqual(await lists(page), before, 'each row stays where it was, One too, which has ended');
  assert.ok(Math.abs((await row.boundingBox())!.y - at.y) < 1, 'and the one under the pointer has not moved');
  await page.mouse.move(100, 500);
  await reads(page, ['Needs you', 'Asks', 'Two', 'Sessions', 'Asks', 'Two', 'Done', 'New'], 'the pointer gone, they are as they are');
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const [where, size] of [['desktop', desktop], ['wide', wide], ['phone', { width: 393, height: 852 }]] as const) test(`${where}: a row says what its session does, and stays as high and where it was`, { skip, timeout: 60_000 }, async () => {
  const title = 'Two, with a name so long that it may well need the second line on a phone';
  const { ctx, page, errors, push } = await open(browser, dist, size, { Asks: 'waiting', One: 'attention', [title]: 'attention' });
  const row = page.locator('main .rows .row', { hasText: 'Two' });
  /** Drawn, and not only there for a screen reader: nothing it stands in, up to its row, is clipped. */
  const seen = (what: string) => row.locator(what).evaluateAll((all) => all.some((e) => {
    for (let at: Element | null = e; at && !at.matches('.row'); at = at.parentElement) if (getComputedStyle(at).clipPath !== 'none') return false;
    return e.getBoundingClientRect().width > 1;
  }));
  await reads(page, ['Needs you', 'Asks', 'Sessions', 'Asks', 'One', title], 'before');
  assert.equal(await seen('.status-mark'), true, 'finished: a dot says it');
  const stands = async () => { const [box, top] = [(await row.boundingBox())!, (await page.locator('.inbox-lists').boundingBox())!.y]; return { y: Math.round((box.y - top) * 10), height: Math.round(box.height * 10) }; };
  const was = await stands();
  for (const [what, status, more, sign] of [
    ['it works', 'busy', undefined, '.status-mark .working-time'], ['it finished again', 'attention', undefined, '.status-mark'],
    ['at its limit', 'attention', { limits: { [title]: 'weekly' } }, '.held'], ['it rests', 'idle', undefined, null],
  ] as const) {
    await push({ Asks: 'waiting', One: 'attention', [title]: status }, more);
    if (sign) await row.locator(sign).first().waitFor();
    else await row.locator('.held').waitFor({ state: 'detached' });
    await page.waitForTimeout(350);
    if (sign) assert.equal(await seen(sign), true, what);
    assert.deepEqual(await stands(), was, what);
    if (process.env.AH_UI_SHOTS) await page.screenshot({ path: join(process.env.AH_UI_SHOTS, `held-${where}-${what.replaceAll(' ', '-')}.png`) });
  }
  await push({ Asks: 'waiting', One: 'attention', [title]: 'waiting' });
  await row.locator('.asks').waitFor();
  assert.equal(await seen('.asks'), true, 'it asks: its card comes over the lists, and its row says it');
  assert.equal((await stands()).height, was.height);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('with no card open, a request opens as one at once, also under a pointer on the lists', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors, push, sent } = await open(browser, dist, desktop, { One: 'busy', Two: 'busy', Done: 'attention' });
  const at = (await page.locator('main .rows .row', { hasText: 'Two' }).boundingBox())!;
  await page.mouse.move(at.x + 200, at.y + at.height / 2, { steps: 3 });
  const asked = Date.now();
  await push({ One: 'busy', Two: 'waiting', Done: 'attention' });
  const card = page.locator('.need-open');
  await card.waitFor();
  assert.ok(Date.now() - asked < 1500, `not once the lists may regroup (${Date.now() - asked} ms)`);
  assert.equal(await card.evaluate((e) => e.hasAttribute('inert')), true, 'and takes no press at first');
  await reads(page, ['Needs you', 'Two', 'Sessions', 'One', 'Two', 'Done'], 'the rows keep their places, its own too');
  await page.locator('.need-open:not([inert]) .ask-option').first().click();
  await until(() => sent.length === 1, 'a click on what stands answers');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the keyboard stays on its session when its row moves, and when its card goes', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors, push } = await open(browser, dist, desktop, { One: 'busy', Two: 'busy' }, { wrote: { One: 2, Two: 1 } });
  await reads(page, ['Sessions', 'Two', 'One'], 'before');
  const on = () => page.evaluate(() => document.activeElement?.textContent ?? '');
  await named(page, 'main .rows .row', 'One').focus();
  // You wrote to it, from your phone say.
  await push({ One: 'busy', Two: 'busy' }, { wrote: { One: 0, Two: 1 } });
  await reads(page, ['Sessions', 'One', 'Two'], 'moved');
  assert.match(await on(), /One/, 'the focus went with it');
  await push({ One: 'busy', Two: 'waiting' }, { wrote: { One: 0, Two: 1 } });
  await page.locator('.need-open:not([inert]) .card-title').focus();
  await push({ One: 'busy', Two: 'busy' }, { wrote: { One: 0, Two: 1 } });
  await reads(page, ['Sessions', 'One', 'Two'], 'answered elsewhere');
  await page.waitForFunction(() => /Two/.test(document.activeElement?.textContent ?? '') && !!document.activeElement!.closest('.rows'));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the highlight stays on the session on screen when the sidebar puts it in another place', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, push, errors } = await open(browser, dist, desktop, { A: 'attention', B: 'waiting', C: 'idle' }, { wrote: { A: 1, B: 2, C: 3 }, beside: true });
  const on = page.locator('.side-session.on');
  await named(page, '.side-session', 'B').first().click();
  await on.waitFor();
  // How far the highlight is from its row, once nothing in the sidebar moves any more.
  const off = async () => {
    await page.waitForFunction(() => document.getAnimations().every((a) => !(a.effect as KeyframeEffect).target?.closest('.sidebar') || a.playState !== 'running' || a.effect!.getComputedTiming().iterations === Infinity));
    return on.evaluate((row) => {
      const lit = [...document.querySelectorAll('.side-glide.shown')].find((g) => g.parentElement!.contains(row))!.getBoundingClientRect();
      const at = row.getBoundingClientRect();
      return Math.round(Math.abs(lit.top - at.top) + Math.abs(lit.height - at.height));
    });
  };
  const top = () => on.evaluate((e) => Math.round(e.getBoundingClientRect().top));
  assert.ok((await off()) <= 1);
  const was = await top();
  // You wrote to it: it's the first now.
  await push({ A: 'attention', B: 'busy', C: 'idle' }, { wrote: { A: 1, B: 0, C: 3 } });
  await page.waitForFunction((y) => document.querySelector('.side-session.on')!.getBoundingClientRect().top < y - 20, was);
  assert.ok((await off()) <= 1, 'the highlight went with it');
  assert.deepEqual(errors, []);
  await ctx.close();
});

const tops = (page: Page) => page.locator('.need-open').evaluateAll((all) => Object.fromEntries(all.map((e) => [e.querySelector('.card-title')!.textContent!.trim(), Math.round(e.getBoundingClientRect().top)])));
const cards = async (page: Page) => Object.keys(await tops(page)).join(' ');
/** When a card of that name comes up, ms from now by the page's own clock, and whether it takes a press then. */
const comes = (page: Page, name: string, most = 9000) => page.evaluate(({ name, most }) => new Promise<{ ms: number; inert: boolean } | null>((done) => {
  const from = performance.now();
  const look = () => {
    const card = [...document.querySelectorAll('.need-open')].find((e) => e.querySelector('.card-title')?.textContent?.trim() === name);
    if (card) return done({ ms: performance.now() - from, inert: card.hasAttribute('inert') });
    if (performance.now() - from > most) return done(null);
    requestAnimationFrame(look);
  };
  look();
}), { name, most });

test('the second one that goes by itself leaves a line under the open card, and that opens only once no hand is near: nothing open moves', { skip, timeout: 120_000 }, async () => {
  const three = { A: 'waiting', B: 'waiting', C: 'waiting' } as Record<string, Status>;
  // A mouse that rests on the lists: for as long as it does, and then a second.
  {
    const { ctx, page, errors, push } = await open(browser, dist, desktop, three);
    await reads(page, ['Needs you', 'A', 'B', 'C', 'Sessions', 'A', 'B', 'C'], 'three');
    assert.equal(await cards(page), 'A B');
    const was = await tops(page);
    const lists = (await page.locator('.inbox-lists').boundingBox())!;
    await page.mouse.move(lists.x + lists.width - 20, lists.y + 60, { steps: 3 });
    await push({ A: 'waiting', B: 'idle', C: 'waiting' });
    assert.equal(await comes(page, 'C', 6500), null, 'not under the mouse');
    await page.mouse.move(60, 500);
    const at = await comes(page, 'C');
    assert.ok(at && at.ms >= 900 && at.ms < 2500, `a second after it left: ${at?.ms}`);
    assert.equal(at!.inert, true, 'and it takes no press at first');
    assert.equal((await tops(page)).A, was.A, 'the open one stays');
    await page.locator('.need-open:not([inert])', { hasText: 'C' }).waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  // Nobody near: 5 s after it went, since a finger may have been on its way there.
  for (const size of [desktop, { width: 393, height: 852 }]) {
    const { ctx, page, push } = await open(browser, dist, size, three);
    await reads(page, ['Needs you', 'A', 'B', 'C', 'Sessions', 'A', 'B', 'C'], 'three');
    const was = await tops(page);
    await push({ A: 'waiting', B: 'idle', C: 'waiting' });
    const at = await comes(page, 'C');
    assert.ok(at && at.ms > 4500 && at.ms < 6500, `${size.width}: ${at?.ms}`);
    assert.equal((await tops(page)).A, was.A);
    await ctx.close();
  }
  // Keys pressed, or a finger scrolling: each holds it off for a second.
  for (const [what, act] of [
    ['keys', (page: Page) => page.keyboard.press('Shift')],
    ['a scroll', (page: Page) => page.evaluate(() => void document.querySelector('main .page')!.dispatchEvent(new Event('scroll')))],
  ] as Array<[string, (page: Page) => Promise<unknown>]>) {
    const { ctx, page, push } = await open(browser, dist, { width: 393, height: 852 }, three);
    await reads(page, ['Needs you', 'A', 'B', 'C', 'Sessions', 'A', 'B', 'C'], 'three');
    await push({ A: 'waiting', B: 'idle', C: 'waiting' });
    for (const end = Date.now() + 7000; Date.now() < end; await page.waitForTimeout(300)) await act(page);
    assert.equal(await cards(page), 'A', `${what}: a hand is there`);
    const at = await comes(page, 'C');
    assert.ok(at && at.ms > 300 && at.ms < 2500, `${what}: ${at?.ms}`);
    await ctx.close();
  }
});

test('your answer sends the first away: the next stays, and the line under it opens a second later at the soonest', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors, push, sent } = await open(browser, dist, { width: 393, height: 852 }, { A: 'waiting', B: 'waiting', C: 'waiting' });
  const card = (name: string) => page.locator('.need-open:not([inert])').filter({ has: page.locator('.card-title', { hasText: new RegExp(`^${name}$`) }) });
  await stood(card('A').locator('.ask-option').first());
  await card('A').locator('.ask-option').first().click();
  await until(() => sent.length === 1, 'answered');
  await push({ A: 'busy', B: 'waiting', C: 'waiting' });
  await reads(page, ['Needs you', 'B', 'C', 'Sessions', 'A', 'B', 'C'], 'A is off');
  assert.equal(await cards(page), 'B');
  // (The mouse that pressed it goes; a finger would have.)
  await page.mouse.move(0, 0);
  const at = await comes(page, 'C');
  assert.ok(at && at.ms > 600 && at.ms < 3500, `${at?.ms}`);
  assert.equal(sent.length, 1);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('one that comes over the open ones is a line, and stays one: it would push them down', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, push } = await open(browser, dist, desktop, { A: 'waiting' }, { decision: 'Ship it' });
  await page.locator('.card-decision').waitFor();
  assert.equal(await page.locator('.need-open').count(), 2, 'a request and a decision');
  const was = (await page.locator('.card-decision').boundingBox())!;
  await push({ A: 'waiting', B: 'waiting' }, { decision: 'Ship it' });
  await page.locator('.need-line', { hasText: 'B' }).waitFor();
  await page.waitForTimeout(7000);
  assert.equal(await page.locator('.need-open').count(), 2);
  assert.deepEqual(await page.locator('.card-decision').boundingBox(), was);
  await ctx.close();
});

for (const size of [{ width: 1240, height: 900 }, wide, { width: 1679, height: 900 }, { width: 1680, height: 900 }, wider]) {
  const three = size.width >= 1680;
  test(`${size.width} wide: what needs you is the widest and always in one place, the rest ${three ? 'beside it' : 'at its side, one under the other'}; keys and a screen reader go in that order`, { skip, timeout: 120_000 }, async () => {
    // 37 letters: as long as a push of a branch, and on one line.
    const push37 = 'git push origin fix/checkout-refunds2';
    assert.equal(push37.length, 37);
    const asks: Ask = { kind: 'command', cut: false, text: `Bash command\n  ${push37}\n  Push the branch\nDo you want to proceed?`, options: [{ key: '1', label: 'Yes' }, { key: '2', label: 'No' }] };
    const more = { requests: { Asks: asks }, told: { Asks: push37 }, pins: ['Works', 'Rests'] };
    const none = { pins: more.pins };
    const { ctx, page, errors, push } = await open(browser, dist, size, all, more);
    const cols = () => page.locator('.inbox-lists.columns > .inbox-col').evaluateAll((all) => all.map((c) => { const r = c.getBoundingClientRect(); return { head: c.querySelector('.section-name')?.textContent, x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), b: Math.round(r.bottom) }; }));
    const command = page.locator('.need-open .ask-command');
    await command.waitFor();
    const [needs, pinned, rest] = await cols();
    assert.deepEqual([needs!.head, pinned!.head, rest!.head], ['Needs you', undefined, 'Sessions']);
    const seen = JSON.stringify([needs, pinned, rest]);
    assert.ok(Math.abs(needs!.width / pinned!.width - (three ? 4 / 3 : 1.5)) < 0.02 && rest!.width === pinned!.width, `their widths: ${seen}`);
    assert.ok(pinned!.x > needs!.x + needs!.width && pinned!.y === needs!.y, `at its side: ${seen}`);
    if (three) assert.ok(rest!.x > pinned!.x + pinned!.width && rest!.y === needs!.y, `and the third beside that: ${seen}`);
    else assert.deepEqual([rest!.x, rest!.y], [pinned!.x, pinned!.b + 24], `a list's gap under the other: ${seen}`);
    const lines = await command.evaluate((e) => {
      const range = document.createRange();
      range.selectNodeContents(e);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    });
    assert.equal(lines, 1, 'the command is on one line');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), size.width, 'nothing goes over the side');
    // More that wait make it taller than the side: nothing beside it moves.
    const others = { Another: 'waiting', Third: 'waiting' } as const;
    await push({ ...all, Another: 'idle', Third: 'idle' }, more);
    await page.locator('main .rows .row', { hasText: 'Third' }).waitFor();
    const before = await cols();
    await push({ ...all, ...others }, more);
    await page.locator('.need-line', { hasText: 'Third' }).waitFor();
    const tall = await cols();
    assert.ok(tall[0]!.b > needs!.b + 100, 'it is taller');
    assert.deepEqual(tall.slice(1), before.slice(1), 'and the others stand still');
    // Nothing waits, and nobody works either: its place is kept, as wide, and the lists stay as they are.
    await push({ ...all, Asks: 'idle', Works: 'idle' }, none);
    await page.locator('.inbox-none', { hasText: 'Nothing needs you.' }).waitFor();
    const calm = await cols();
    assert.deepEqual([calm[0]!.x, calm[0]!.y, calm[0]!.width], [needs!.x, needs!.y, needs!.width], 'nothing needs you: its place stays');
    assert.deepEqual(calm.slice(1), [pinned, rest]);
    if (process.env.AH_UI_SHOTS) {
      await push({ ...all, Another: 'waiting', Third: 'waiting' }, more);
      await command.waitFor();
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(process.env.AH_UI_SHOTS, `inbox-columns-${size.width}.png`) });
    }
    // (Last: a list the keyboard is in keeps its places.)
    // Down from the top, as the eye goes: what needs you, what's pinned, and the rest.
    await push(all, more);
    // (A card that has just come takes nothing yet.)
    await page.locator('.need-open:not([inert]) .ask-command').waitFor();
    await page.locator('.need-open .card-title').first().focus();
    const went: string[] = [];
    for (let i = 0; i < 5; i++) {
      went.push(await page.evaluate(() => { const e = document.activeElement as HTMLElement; return (e.querySelector('.name') ?? e).textContent!.trim(); }));
      await page.keyboard.press('ArrowDown');
    }
    assert.deepEqual(went, ['Asks', 'Works', 'Rests', 'Asks', 'Done']);
    const said = await page.locator('.inbox-lists').ariaSnapshot();
    const order = ['Needs you', 'img "Pinned"', 'Sessions'].map((w) => said.indexOf(w));
    assert.ok(order.every((at, i) => at > (order[i - 1] ?? -1)), `read out in that order: ${order}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test('wider: the lists stand side by side, whatever their sessions do, and words run under the time; with nothing pinned they are one', { skip, timeout: 120_000 }, async () => {
  const pins = { pins: ['Works'] };
  const { ctx, page, errors, push } = await open(browser, dist, wider, all, pins);
  const heads = () => page.locator('.inbox-col').evaluateAll((cols) => cols.map((c) => [c.querySelector('.section-name')?.textContent, Math.round(c.getBoundingClientRect().left), Math.round(c.getBoundingClientRect().top)]));
  const three = await heads();
  assert.deepEqual(three.map((h) => h[0]), ['Needs you', undefined, 'Sessions']);
  assert.equal(new Set(three.map((h) => h[2])).size, 1, 'on one line');
  assert.ok((three[0]![1] as number) < (three[1]![1] as number) && (three[1]![1] as number) < (three[2]![1] as number));
  await push({ ...all, Asks: 'busy', Works: 'attention', Done: 'idle' }, pins);
  await page.locator('.inbox-none', { hasText: 'Nothing needs you.' }).waitFor();
  assert.deepEqual(await heads(), three, 'the places stay');
  const line = (sel: string) => page.locator(sel).first().evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); const b = r.getBoundingClientRect(); return b.top + b.height / 2; });
  assert.ok(Math.abs((await line('.inbox-none')) - (await line('main .rows .name'))) <= 1.5, `its words are on the line of the names beside it: ${await line('.inbox-none')}, ${await line('main .rows .name')}`);
  await push(all, pins);
  const row = page.locator('main .rows .row', { hasText: 'Rests' });
  const [sub, time] = [(await row.locator('.sub').boundingBox())!, (await row.locator('.age').boundingBox())!];
  assert.ok(sub.x + sub.width >= time.x + time.width - 1 && sub.y >= time.y + time.height - 2, `under it: ${JSON.stringify({ sub, time })}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), wider.width);
  await push(all);
  await page.locator('.inbox-lists .pin-mark').waitFor({ state: 'detached' });
  assert.deepEqual((await heads()).map((h) => h[0]), ['Needs you', 'Sessions']);
  assert.equal(await page.locator('.inbox-none').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const size of [wide, { width: 1680, height: 900 }]) test(`${size.width} wide: a title has its words before a queue and a pull request have their marks, and larger text gives up the columns`, { skip, timeout: 120_000 }, async () => {
  const [works, done] = ['Rework the checkout page', 'Rework the settings page'];
  const long = { [works]: 'busy', [done]: 'attention', Asks: 'waiting' } as const;
  const marks = { [works]: { queued: 128, checks: 'fail' }, [done]: { queued: 128, checks: 'pass' } };
  const { ctx, page, errors } = await open(browser, dist, size, long, { marks });
  const seen = () => page.locator('main .rows .row').evaluateAll((rows) => rows.map((row) => {
    const box = (s: string) => { const r = row.querySelector(s)!.getBoundingClientRect(); return { x: r.x, y: r.y, r: r.right, b: r.bottom }; };
    const name = row.querySelector('.name')!;
    const range = document.createRange();
    range.selectNodeContents(name);
    return { whole: name.scrollWidth <= name.clientWidth && name.scrollHeight <= name.clientHeight + 1, lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size, width: name.clientWidth, name: box('.name'), sub: box('.sub'), marks: box('.marks'), time: box('.when > :not(.marks)'), row: { x: row.getBoundingClientRect().x, r: row.getBoundingClientRect().right } };
  }));
  await page.locator('.inbox-lists.columns .queue-count').first().waitFor();
  const wideRows = await seen();
  assert.equal(wideRows.length, 3);
  for (const r of wideRows.slice(0, 2)) {
    assert.ok(r.whole && r.lines <= (size === wide ? 1 : 2), `the title has all its words: ${JSON.stringify(r)}`);
    assert.ok(r.marks.y >= r.name.b - 2 && r.marks.x >= r.sub.r - 1 && r.marks.r <= r.row.r, `its marks are beside what it says: ${JSON.stringify(r)}`);
    assert.ok(r.time.y < r.name.b && r.time.x >= r.name.r - 1, `the time stays beside the title: ${JSON.stringify(r)}`);
  }
  const cdp = await ctx.newCDPSession(page);
  // Text at 20 px takes the groups apart under 1550 px, and the third's own place under 2100: there each has as much room for its larger words.
  if (size.width === 1680) {
    await cdp.send('Page.setFontSizes', { fontSizes: { standard: 20 } });
    for (const [width, share] of [[1680, 1.5], [2100, 1.5]] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.reload();
      await page.locator('.inbox-lists.columns .queue-count').first().waitFor();
      const [needs, side] = await page.locator('.inbox-col').evaluateAll((all) => all.map((c) => c.getBoundingClientRect().width));
      assert.ok(Math.abs(needs! / side! - share) < 0.02, `${width}: ${needs} and ${side}`);
      for (const r of await seen()) assert.ok(r.whole, `text at 20, ${width} wide: ${JSON.stringify(r)}`);
    }
    await page.setViewportSize(size);
  }
  for (const standard of size === wide ? [20, 24, 32] : [24, 32]) {
    // The page isn't told that it changed: it's seen as the Inbox draws next, or as the page loads.
    await cdp.send('Page.setFontSizes', { fontSizes: { standard } });
    await page.reload();
    await page.locator('.inbox-lists:not(.columns) .queue-count').first().waitFor();
    for (const r of await seen()) assert.ok(r.width >= 280, `text at ${standard}: the title has ${r.width} px`);
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a computer: the title stands still whatever the page holds; only what is under it is narrower', { skip, timeout: 120_000 }, async () => {
  for (const size of [wide, { width: 1920, height: 1080 }]) {
    const { ctx, page, errors, push } = await open(browser, dist, size, all);
    const title = () => page.locator('h1.page-title').evaluate((e) => { const { left, top } = e.getBoundingClientRect(); return [Math.round(left), Math.round(top)]; });
    const under = () => page.locator('.inbox-lists').evaluate((e) => Math.max(...[...e.children].map((c) => Math.round(c.getBoundingClientRect().width))));
    const at = await title();
    await push({ Works: 'busy' });
    await page.locator('.inbox-none').first().waitFor();
    assert.deepEqual(await title(), at, `${size.width}: nothing needs you`);
    await push({});
    const none = page.locator('.empty-state');
    await none.waitFor();
    assert.deepEqual(await title(), at, `${size.width}: nothing runs`);
    const [box, main] = [(await none.locator('.empty-title').boundingBox())!, (await page.locator('.page.mission-inbox').boundingBox())!];
    assert.ok(Math.abs(box.x + box.width / 2 - main.x - main.width / 2) <= 8, 'and that stands in the middle');
    await push(all);
    await page.locator('.inbox-lists.columns').waitFor();
    await page.locator('h1.page-title button').first().click();
    await page.getByRole('menuitemradio', { name: 'Space', exact: true }).click();
    await page.locator('.inbox-lists:not(.columns)').waitFor();
    assert.deepEqual(await title(), at, `${size.width}: by project`);
    assert.ok((await under()) <= 920, `${await under()} wide`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test("a row's ground answers the mouse, on the group's card too", { skip, timeout: 120_000 }, async () => {
  const { ctx, page } = await open(browser, dist, desktop, all);
  const row = page.locator('main .rows .session-entry-link', { hasText: 'Done' });
  await row.waitFor();
  const seen = () => row.evaluate((e) => getComputedStyle(e).backgroundColor);
  const rest = await seen();
  await row.hover();
  await page.waitForTimeout(300);
  assert.notEqual(await seen(), rest);
  assert.notEqual(await seen(), await page.locator('main .rows').first().evaluate((e) => getComputedStyle(e).backgroundColor), 'not the card it is on');
  await ctx.close();
});

// Two lines of one size read as one title: on a computer what's asked is the bigger and the bolder one. (On a phone, with less room beside them, both are bold.)
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: what a session asks leads its card, and its name doesn't`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open(browser, dist, phone ? { width: 393, height: 852 } : wide, { Asks: 'waiting', Waits: 'waiting' }, {
    requests: { Asks: { kind: 'command', text: 'Bash command\n  ./keys/rotate.sh\n  Rotate the API signing keys\nDo you want to proceed?', cut: false } as Ask }, told: { Asks: './keys/rotate.sh' },
  });
  for (const [name, asks] of [['Asks', 'Wants to run a command'], ['Waits', 'Where should sessions live?']] as const) {
    const card = named(page, '.need-open', name);
    const look = (at: Locator) => at.evaluate((el) => { const s = getComputedStyle(el); return { size: parseFloat(s.fontSize), weight: Number(s.fontWeight) }; });
    const [title, question] = [await look(card.locator('.card-title')), await look(card.getByText(asks, { exact: true }))];
    assert.deepEqual([title, question], phone ? [{ size: 16, weight: 600 }, { size: 15, weight: 600 }] : [{ size: 14, weight: 400 }, { size: 17, weight: 600 }], name);
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a session at its limit is counted once, as held up', { skip, timeout: 60_000 }, async () => {
  for (const [rests, says] of [[['Stops'], 'Held up 1'], [['Rests'], 'Held up 0'], [['Rests', 'Stops', 'Sleeps'], 'Held up 1']] as const) {
    const { ctx, page } = await open(browser, dist, { width: 1440, height: 900 }, { Works: 'busy', ...Object.fromEntries(rests.map((r) => [r, 'idle'])) }, { limits: { Stops: 'Resets at 5 pm' } });
    assert.deepEqual(await filterSays(page), ['All', 'Working 1', 'Finished 0', says]);
    await ctx.close();
  }
});

// What needs you stands on a request's own tone, the other groups on a card's: the words there, an answer's line and fill and a command's
// band are each measured on what they stand on, as the page has it, in every theme it can wear (ah's two, ours, and Omarchy's own).
const themes: Array<{ id: string; mode?: 'dark' | 'light'; palette?: OmarchyPalette }> = [
  { id: 'dark', mode: 'dark' }, { id: 'light', mode: 'light' },
  ...JSON.parse(readFileSync(join(root, '../../packages/design/palettes.json'), 'utf8')).palettes.map((p: OmarchyPalette & { id: string }) => ({ id: p.id, palette: p })),
  ...Object.entries(JSON.parse(readFileSync(join(root, 'test/fixtures/desktop-themes.json'), 'utf8')) as Record<string, Record<string, string>>).map(([id, colors]) => ({
    id: `the desktop's ${id}`, palette: { id, name: id, mode: contrast(colors.background!, '#000000') < contrast(colors.background!, '#ffffff') ? 'dark' : 'light', colors } as OmarchyPalette,
  })),
];
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: in every theme the Inbox's words read, and an answer has its line, and in the dark its fill, on what they stand on`, { skip, timeout: 120_000 }, async () => {
  assert.equal(themes.length, 41);
  const yes = [{ key: '1', label: 'Yes' }, { key: '2', label: "Yes, and don't ask again for ./keys commands" }, { key: '3', label: 'No, and tell Claude what to do differently (esc)' }];
  const { ctx, page, errors } = await open(browser, dist, phone ? { width: 393, height: 852 } : wide, { Asks: 'waiting', Waits: 'waiting', Third: 'waiting', Works: 'busy', Done: 'attention', Writes: 'attention', Stops: 'attention' }, {
    pins: ['Done'], drafts: { Writes: 'Then tag it' }, limits: { Stops: 'Resets at 5 pm' },
    requests: { Asks: { kind: 'command', text: 'Bash command\n  ./keys/rotate.sh\n  Rotate the API signing keys\nDo you want to proceed?', cut: false, options: yes } as Ask }, told: { Asks: './keys/rotate.sh', Works: './keys/check.sh' },
  });
  const faults: string[] = [];
  for (const { id, mode, palette } of themes) {
    await page.evaluate(({ mode, palette }) => {
      localStorage.setItem('ah.theme', mode ?? 'palette');
      if (palette) localStorage.setItem('ah.palette', JSON.stringify(palette));
      // The quiet ones too, one at its limit among them: beside a sidebar they're closed.
      localStorage.setItem('ah.inbox.quiet', 'open');
    }, { mode, palette });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.addStyleTag({ content: '*, ::before, ::after { transition: none !important; }' });
    await page.locator('.need-open .ask-option').first().waitFor();
    // A palette's own tones come with a part of the page.
    const ask = palette && fittedTones(omarchyVars(palette))['--ask'];
    await page.waitForFunction(({ mode, ask }) => (mode ? document.documentElement.dataset.theme === mode && !document.documentElement.style.getPropertyValue('--ask') : document.documentElement.style.getPropertyValue('--ask') === ask), { mode, ask });
    if (process.env.AH_UI_SHOTS && mode) await page.screenshot({ path: join(process.env.AH_UI_SHOTS, `ground-${phone ? 'phone' : 'desktop'}-${id}.png`) });
    const measure = () => page.evaluate(() => {
      const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })!;
      /** These colors, laid one over the other. */
      const laid = (colors: string[]) => {
        for (const c of colors) ((pen.fillStyle = c), pen.fillRect(0, 0, 1, 1));
        return '#' + [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('');
      };
      const under = (el: Element | null): string[] => (el ? [...under(el.parentElement), getComputedStyle(el).backgroundColor] : []);
      const out: Array<{ what: string; of: string; on: string; least: number }> = [];
      const put = (what: string, el: Element, color: string, on: Element, least: number) => out.push({ what, of: laid([...under(on), color]), on: laid(under(on)), least });
      const plain: boolean[] = [];
      const lists = document.querySelector('.inbox-lists')!;
      for (const el of lists.querySelectorAll('*')) {
        const says = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent!.trim()).join(' ').trim();
        const box = el.getBoundingClientRect();
        // The words on the first answer's own fill, and those behind a row until it's swiped, stand on neither ground.
        if (el.closest('.lead, .swipe-act')) continue;
        if (!says || box.width < 2 || box.height < 2 || !el.checkVisibility({ opacityProperty: true })) continue;
        put(`"${says.slice(0, 24)}" (${el.className || el.tagName})`, el, getComputedStyle(el).color, el, 4.5);
      }
      for (const el of lists.querySelectorAll('.ask-option:not(.lead)')) {
        put('an answer\'s line', el, getComputedStyle(el).borderTopColor, el.parentElement!, 3);
        // On a light page it has the card's own color: a grey one looked switched off.
        if (document.documentElement.dataset.theme === 'light') plain.push(laid([...under(el.parentElement), getComputedStyle(el).backgroundColor]) === laid(under(el.parentElement)));
        else put('an answer\'s fill', el, getComputedStyle(el).backgroundColor, el.parentElement!, 1.15);
      }
      const filter = document.querySelector('.filter-btn[data-on]');
      if (filter) {
        put('the edge of the filter that\'s on', filter, getComputedStyle(filter).borderTopColor, filter.parentElement!, 3);
        put('its icon', filter, getComputedStyle(filter.firstElementChild!).backgroundColor, filter, 3);
      }
      for (const el of lists.querySelectorAll('.pin-mark')) put('the pin', el, getComputedStyle(el).color, el, 3);
      for (const el of lists.querySelectorAll('.ask-band')) put('the command\'s band', el, getComputedStyle(el).backgroundColor, el.parentElement!, 1.14);
      if (plain.includes(false)) out.push({ what: 'an answer\'s fill on a light page, not the card\'s own', of: '#000000', on: '#000000', least: 3 });
      return out;
    });
    const found = await measure();
    for (const part of ['.ask-option .ask-label', '.need-line .need-title', '.rows .doing', '.rows .age', '.rows .draft-label', '.rows .held', '.rows .asks', '.pin-mark']) assert.ok(await page.locator(part).count(), part);
    await filterTo(page, 'Working');
    await page.locator('.section-row .btn').waitFor();
    found.push(...await measure());
    assert.ok(found.filter((f) => f.what.startsWith('an answer')).length >= 6 && found.some((f) => f.what.startsWith('the command')), `${found.map((f) => f.what)}`);
    // (Painted in whole steps of color: a hundredth is nobody's.)
    for (const { what, of, on, least } of found) if (contrast(of, on) < least - 0.01) faults.push(`${id}: ${what} is ${contrast(of, on).toFixed(2)}:1, ${of} on ${on}`);
  }
  assert.deepEqual(faults, []);
  assert.deepEqual(errors, []);
  await ctx.close();
});
