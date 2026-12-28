// A table in an agent's reply (web/tableRows.ts, web/gui/ReplyTable.tsx): its rows are quoted one by one, as points
// are, and found again from the quote; a long one on a phone starts with four of them. The page alone, its host stood
// in for (as quote-source.test.ts), so a reply can go on being written as the test says. AH_ROWS_SHOTS=<dir>: pictures.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, webkit, type Browser, type Locator, type Page } from 'playwright-core';
import { build } from 'vite';
import { overHttp } from './overHttp.ts';
import { reviewHost } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const protocol = (file: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol', file), 'utf8'));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p): p is string => !!p && existsSync(p));
const safari = [process.env.AH_WEBKIT, webkit.executablePath()].find((p): p is string => !!p && existsSync(p));
const skip = executablePath ? false : 'no Chromium';
const SHOTS = process.env.AH_ROWS_SHOTS;

let browser: Browser;
let other: Browser | undefined;
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';

before(async () => {
  if (skip) return;
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), 'ah-rows-'));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  browser = withoutWorker(await chromium.launch({ executablePath }));
});
after(async () => {
  await browser?.close();
  await other?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

type Said = { you?: string; agent?: string };
type Way = { phone?: boolean; width?: number; height?: number; dark?: boolean; busy?: boolean; on?: Browser };
const UID = 'a1b2c3d4';
/** Another session, with the same conversation. */
const OTHER = 'b2c3d4e5';
/** 9:41 (UTC, the page's). */
const AT = Date.UTC(2026, 0, 5, 9, 41);
const entry = (s: Said, seq: number) => ({ seq, id: `e${seq}`, role: s.you === undefined ? 'assistant' : 'user', step: 'message', at: AT + seq * 1000, parts: [{ type: 'text', text: s.you ?? s.agent }] });

/** A session whose conversation is `said`. `says`: its agent goes on, `seq` anew or again; `turn`: it works, or is done. */
async function open(said: Said[], { phone = false, width = phone ? 390 : 1280, height = phone ? 844 : 860, dark = false, busy = false, on = browser }: Way = {}) {
  const state = protocol('fixtures/state.json');
  const session = { ...state.windows[0], agent: 'claude', launch: 'claude', feed: 'claude', project: 'orbit', projectPath: '/home/dev/orbit', status: busy ? 'busy' : 'idle', ask: undefined, uid: UID, harnessId: UID, id: '@1', name: 'speed', title: 'Speed of the shop', cwd: '/home/dev/orbit' };
  Object.assign(state, { windows: [session, { ...session, uid: OTHER, harnessId: OTHER, id: '@2', name: 'another', title: 'Another' }], history: [], runs: [], decisions: [], notes: { cursor: 1, count: 0 } });
  const entries = said.map((s, i) => entry(s, i + 1));
  const feed = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, floor: 0, head: entries.length, entries };
  const ctx = await on.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, deviceScaleFactor: SHOTS ? 2 : 1, timezoneId: 'UTC', colorScheme: dark ? 'dark' : 'light' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await overHttp(page);
  await page.addInitScript(({ state, feed, theme }) => {
    localStorage.setItem('ah.view', 'gui');
    localStorage.setItem('ah.theme', theme);
    const open: Events[] = [];
    /** The host's streams: the state's, and the conversation's. */
    class Events extends EventTarget {
      static CLOSED = 2;
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 0;
      onerror: null | (() => void) = null;
      transcript: boolean;
      constructor(url: string) {
        super();
        this.transcript = url.includes('/feed/');
        open.push(this);
        setTimeout(() => {
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
          this.say(this.transcript ? 'snapshot' : 'state', !this.transcript ? state : url.includes('after=') ? { ...feed, reason: 'resume' } : feed);
        }, 30);
      }
      say(type: string, data: unknown) {
        this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
      }
      close() {
        this.readyState = 2;
      }
    }
    const tell = (transcript: boolean, type: string, data: unknown) => open.forEach((e) => e.transcript === transcript && e.readyState === 1 && e.say(type, data));
    Object.assign(window, {
      EventSource: Events,
      says: (e: { seq: number }) => ((feed.entries = [...feed.entries.filter((x) => x.seq !== e.seq), e] as never), tell(true, 'append', { type: 'append', entries: [e], head: e.seq })),
      turn: (status: string) => ((state.windows[0].status = status), tell(false, 'state', state)),
    });
  }, { state, feed, theme: dark ? 'dark' : 'light' });
  const sent: string[] = [];
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    if (api.endsWith('/send')) sent.push((route.request().postDataJSON() as { text: string }).text);
    const json = /\/(queue|projects|commands|files|chats|worktrees|complete|subscriptions)$/.test(api) || api === '/api/prompts' ? [] : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/state') ? state
      : api.endsWith('/auth/status') ? protocol('fixtures/auth-status.json') : api.endsWith('/capabilities') ? protocol('fixtures/capabilities.json')
      : api === '/api/notes' ? { notes: [], cursor: 1, more: false } : api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/prompts') ? { prompts: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {};
    return route.fulfill({ json });
  });
  await page.goto(`https://ah.test/#${UID}`);
  await page.locator('.gui-feed > .msg').last().waitFor();
  await page.waitForTimeout(300);
  return {
    ctx, page, errors, sent,
    says: (s: Said, seq: number) => page.evaluate((e) => (window as unknown as { says: (e: unknown) => void }).says(e), entry(s, seq)),
    turn: (status: string) => page.evaluate((s) => (window as unknown as { turn: (s: string) => void }).turn(s), status),
  };
}

const NUMBERS = '| p95, ms | Before | After |\n|---|---|---|\n| `GET /users` | 820 | 310 |\n| `GET /orders` | 640 | 590 |\n| `GET /search` | 1,410 | 405 |\n| `GET /refunds` | 380 | **520** |';
const PROSE = '| Reader | Stopped at | Now |\n|---|---|---|\n| New to Macs | Looked for Terminal in the App Store | The first step shows where it is |\n| Uses Windows | Pressed Ctrl where it said ⌘ | Keys are drawn, not named |\n| Knows Docker | Had an old version already | The guide checks the version first |\n| No GitHub yet | Step 2 | GitHub is the last step, see [the guide](https://example.com/guide) |';
const HEBREW = '| עמוד | מצב | ms |\n|---|---|---|\n| הזמנות | נטען פעמיים | 590 |\n| `GET /refunds` | איטי | 1,520 |';
const long = (n: number, from = 1) => `| Page | What was wrong | What it does now |\n|---|---|---|\n${Array.from({ length: n }, (_, i) => `| Page ${i + from} | It read every order twice before it drew number ${i + from} | It reads them once and keeps them |`).join('\n')}`;
const REPLY = `**Users got much faster. Refunds got slower.**\n\n${NUMBERS}\n\nWho read the guide, and where each of them stopped:\n\n${PROSE}\n\nThat is all of it.`;
const filler = (n: number): Said[] => Array.from({ length: n }, (_, i) => (i % 2 ? { agent: `Reply ${i}. ${'Enough words here to take a line or two of the conversation, so that it is longer than its window. '.repeat(3)}` } : { you: `Message ${i}.` }));

const table = (page: Page, nth = 0) => page.locator('.msg.agent .md-table').nth(nth);
const row = (page: Page, words: string) => page.locator('.msg.agent .md-table tbody tr', { hasText: words }).first();
const cards = (page: Page) => page.locator('.composer .snippet.quote');
const seen = (page: Page, nth = 0) => table(page, nth).locator('tbody tr:not([hidden])').count();
const more = (page: Page) => page.getByRole('button', { name: /more rows$/ });
/** Settled: nothing on the page moves any more. */
const still = (page: Page) => page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect!.getComputedTiming().endTime === Infinity || !(a.timeline instanceof DocumentTimeline)));
async function picture(page: Page, name: string, of?: Locator) {
  if (!SHOTS) return;
  await page.waitForTimeout(300);
  await (of ?? page).screenshot({ path: join(SHOTS, `${name}.png`) });
}

/** To `el` as a hand goes there: the conversation follows its end until one does. */
async function wheelTo(page: Page, el: Locator) {
  const room = (await page.locator('.gui-scroll').boundingBox())!;
  // Well under the header, which on a phone lies over the conversation's top.
  await page.mouse.move(room.x + room.width / 2, room.y + room.height / 3);
  const went: number[] = [];
  for (let i = 0; i < 80; i++) {
    const r = (await el.boundingBox())!;
    went.push(Math.round(r.y));
    if (r.y >= room.y + 60 && r.y + r.height <= room.y + room.height - 120) return page.waitForTimeout(300);
    await page.mouse.wheel(0, r.y < room.y + 60 ? -120 : 120);
    await page.waitForTimeout(50);
  }
  assert.fail(`the row never came into view (${Math.round(room.y)} to ${Math.round(room.y + room.height)}): ${went.join(' ')}`);
}

/** A finger across `el`, to the right (`to` > 0: quote) or to the left (react). */
async function swipe(page: Page, el: Locator, to: number, hold?: () => Promise<void>) {
  await el.scrollIntoViewIfNeeded();
  await page.waitForTimeout(150);
  const r = (await el.boundingBox())!;
  const [x, y] = [to > 0 ? r.x + 60 : r.x + r.width - 60, r.y + Math.min(r.height / 2, 24)];
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', dx = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx, y }] });
  await touch('touchStart');
  for (let i = 1; i <= 12; i++) await touch('touchMove', (to * i) / 12);
  await hold?.();
  await touch('touchEnd');
  await page.waitForTimeout(400);
}

/** What a jump lit, and how far under the room's top it stands once the scroll has settled. */
async function marked(page: Page) {
  const el = page.locator('.gui-feed .jump-mark');
  await el.waitFor({ state: 'attached' });
  return (await el.elementHandle())!.evaluate(async (el) => {
    const box = el.closest<HTMLElement>('.gui-scroll')!;
    for (let last = NaN, still = 0; still < 8; ) {
      await new Promise(requestAnimationFrame);
      still = box.scrollTop === last ? still + 1 : 0;
      last = box.scrollTop;
    }
    return { tag: el.localName, says: [...el.children].map((c) => c.textContent).join(' | '), hidden: el.hasAttribute('hidden'), at: Math.round(el.getBoundingClientRect().top - box.getBoundingClientRect().top - (parseFloat(getComputedStyle(box).scrollPaddingTop) || 0)) };
  });
}

/** How a table stands: its box, and each row's bullet, height and cells' words. */
const drawn = (page: Page, nth: number) =>
  table(page, nth).evaluate((box) => {
    const at = (r: DOMRect) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    const words = (cell: Element) => {
      const range = document.createRange();
      range.selectNodeContents(cell.querySelector('.cell') ?? cell);
      // Where its name stands, drawn before it: a box of its own there takes the same line.
      const name = getComputedStyle(cell, '::before');
      const [box, line] = [cell.getBoundingClientRect(), parseFloat(name.height)];
      return { ...at(range.getBoundingClientRect()), name: name.display === 'block' && name.content !== 'none' && line ? { top: box.top, bottom: box.top + line } : null, figures: getComputedStyle(cell).fontVariantNumeric, size: getComputedStyle(cell).fontSize };
    };
    const css = getComputedStyle(box);
    return {
      stacked: box.classList.contains('stacked'), radius: css.borderTopLeftRadius, wide: box.scrollWidth - box.clientWidth, box: at(box.getBoundingClientRect()),
      heads: [...box.querySelectorAll('th')].map(words),
      rows: [...box.querySelectorAll('tbody tr')].map((tr) => {
        const dot = tr.querySelector('.row-mark')!;
        return { height: tr.getBoundingClientRect().height, ...at(tr.getBoundingClientRect()), mark: at(dot.getBoundingClientRect()), dot: [getComputedStyle(dot, '::before').width, getComputedStyle(dot, '::before').height], cells: [...tr.children].map(words) };
      }),
    };
  });
const near = (a: number, b: number, by = 1) => Math.abs(a - b) <= by;

for (const [engine, exe] of [['Chromium', executablePath], ['WebKit', safari]] as const)
  for (const phone of [false, true])
    for (const dark of engine === 'Chromium' ? [false, true] : [false])
      test(`${engine}, ${phone ? 'phone' : 'computer'}, ${dark ? 'dark' : 'light'}: a row has its bullet and a hand’s room, numbers stand under each other`, { skip: skip || (exe ? false : `no ${engine}`), timeout: 60_000 }, async () => {
        if (engine === 'WebKit') other ??= withoutWorker(await webkit.launch({ executablePath: exe }));
        const { ctx, page, errors } = await open([{ you: 'What changed?' }, { agent: `${REPLY}\n\n${HEBREW}` }], { phone, dark, on: engine === 'WebKit' ? other : browser, height: 1500 });
        await picture(page, `${phone ? 'phone' : 'computer'}-${dark ? 'dark' : 'light'}${engine === 'WebKit' ? '-webkit' : ''}`);
        const [numbers, prose, hebrew] = [await drawn(page, 0), await drawn(page, 1), await drawn(page, 2)];
        assert.deepEqual([numbers.stacked, prose.stacked, hebrew.stacked], [false, phone, false]);
        for (const [name, t] of Object.entries({ numbers, prose, hebrew })) {
          for (const r of t.rows) {
            assert.ok(r.height >= (phone ? 48 : 38) - 0.5, `${name}: a hand's room (${r.height})`);
            assert.deepEqual(r.dot, ['5px', '5px']);
            assert.ok(near(r.mark.right - r.mark.left, 24), `${name}: 24 px for it`);
            // Beside the row's first line, at the table's own start, and no word under it.
            const lead = r.cells[0];
            assert.ok(name === 'hebrew' ? r.mark.left >= lead.right - 1 && near(r.mark.right, r.right - 12) : r.mark.right <= lead.left + 1 && near(r.mark.left, r.left + (t.stacked ? 0 : 12)), `${name}: ${JSON.stringify(r)}`);
            assert.ok(near(name === 'hebrew' ? r.mark.left - lead.right : lead.left - r.mark.right, 0), `${name}: its first words right beside it`);
            assert.ok(r.mark.top < lead.top + 12 && r.mark.bottom > lead.top + 8, `${name}: on its first line`);
          }
          if (!t.stacked) assert.equal(t.radius, '20px');
          // One way for the whole of it: a value under its column's name, all from one edge.
          else for (const r of t.rows) assert.ok(r.cells.every((c, i) => !i || (c.name && c.top >= c.name.bottom - 1 && c.name.top >= r.cells[i - 1].bottom - 1)) && r.cells.every((c) => near(c.left, r.cells[0].left)), `${name}: ${JSON.stringify(r.cells)}`);
          assert.equal(new Set(t.rows.flatMap((r) => r.cells.map((c) => c.size))).size, 1, `${name}: its words are of one size`);
          assert.equal(t.wide, 0, `${name}: nothing to scroll`);
        }
        // The columns stand: each number ends where the one over it does, its column's name too.
        for (const [t, i] of [[numbers, 1], [numbers, 2], [hebrew, 2]] as const) {
          const ends = [t.heads[i], ...t.rows.map((r) => r.cells[i])];
          assert.ok(ends.every((c) => near(c.right, ends[0].right)), `column ${i}: ${ends.map((c) => c.right)}`);
          assert.ok(t.rows.every((r) => r.cells[i].figures.includes('tabular-nums')));
        }
        assert.ok(await page.locator('.msg.agent').last().evaluate((m) => m.scrollWidth <= m.clientWidth + 1), 'nothing is wider than the message');
        assert.deepEqual(errors, []);
        await ctx.close();
      });

test('computer: a row is quoted by the pointer’s button, let go in the box, sent, and found again from its quote', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, sent } = await open([...filler(4), { you: 'What changed?' }, { agent: REPLY }, ...filler(8)]);
  const refunds = row(page, 'GET /refunds');
  const acts = page.locator('.block-acts');
  const quote = async (of: Locator) => {
    await wheelTo(page, of);
    await of.locator('td').nth(1).hover();
    await acts.waitFor();
    // Beside the row, over none of its words; and there still as a hand gets to it.
    const [r, a, last] = [(await of.boundingBox())!, (await acts.boundingBox())!, (await of.locator('.cell').last().boundingBox())!];
    assert.ok(a.x >= last.x + last.width && near(a.y + a.height / 2, r.y + r.height / 2, 2), JSON.stringify({ r, a, last }));
    const to = (await acts.getByRole('button', { name: 'Quote in Reply' }).boundingBox())!;
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 14 });
    await page.waitForTimeout(300);
    await picture(page, 'computer-quote');
    const stood = (await cards(page).count()) + 1;
    await page.mouse.down();
    await page.mouse.up();
    await cards(page).nth(stood - 1).waitFor();
    await page.waitForTimeout(300);
    assert.ok(near((await of.boundingBox())!.y, r.y), 'the box grows; the row stays where it is');
  };
  await quote(refunds);
  assert.equal(await cards(page).first().innerText(), 'GET /refunds · Before 380 · After 520');
  await quote(row(page, 'Uses Windows'));
  assert.deepEqual(await cards(page).allInnerTexts(), ['GET /refunds · Before 380 · After 520', 'Uses Windows · Stopped at Pressed Ctrl where it said ⌘ · Now Keys are drawn, not named']);
  // Let go: the other stays.
  await cards(page).last().getByRole('button', { name: /^Remove/ }).click();
  assert.equal(await cards(page).count(), 1);
  await page.keyboard.type('Why?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const mine = page.locator('.msg.user .quote-goes', { hasText: 'GET /refunds' });
  await mine.waitFor();
  assert.deepEqual(sent, ['> GET /refunds · Before 380 · After 520\n\nWhy?']);
  await mine.click();
  const lit = await marked(page);
  assert.deepEqual([lit.tag, lit.says], ['tr', 'GET /refunds | 380 | 520']);
  assert.ok(near(lit.at, 12, 2), `${lit.at} px under the top`);
  await picture(page, 'computer-found');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('computer: a press on a row, words selected in it and a link there do what they did; its names’ row is the whole table; a reaction is about the row', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, sent } = await open([{ you: 'What changed?' }, { agent: REPLY }]);
  const windows = row(page, 'Uses Windows');
  await windows.scrollIntoViewIfNeeded();
  const selected = () => page.evaluate(() => getSelection()!.toString().trim());
  const cell = (await windows.locator('td').nth(2).boundingBox())!;
  await page.mouse.click(cell.x + 30, cell.y + 18);
  await page.mouse.move(cell.x + 12, cell.y + 18);
  await page.mouse.down();
  await page.mouse.move(cell.x + 90, cell.y + 18, { steps: 6 });
  await page.mouse.up();
  assert.match('Keys are drawn, not named', new RegExp((await selected()) || 'nothing was selected'));
  await page.locator('.gui-quote-pill', { hasText: 'Quote' }).waitFor();
  assert.equal(await cards(page).count(), 0, 'nothing is quoted by a press, nor by the one that ends a selection');
  await page.mouse.click(cell.x + 30, cell.y + 18);
  const opened = ctx.waitForEvent('page');
  await row(page, 'No GitHub yet').getByRole('link', { name: 'the guide' }).click();
  await (await opened).close();
  assert.equal(await cards(page).count(), 0);
  const acts = page.locator('.block-acts');
  await table(page).locator('th').first().hover();
  await acts.getByRole('button', { name: 'Quote in Reply' }).click();
  assert.match(await cards(page).first().innerText(), /^p95, ms\s+Before\s+After/);
  await cards(page).first().getByRole('button', { name: /^Remove/ }).click();
  await windows.locator('td').first().hover();
  await acts.getByRole('button', { name: 'React' }).click();
  await page.getByRole('toolbar', { name: 'React' }).waitFor();
  await still(page);
  await picture(page, 'computer-react');
  await page.getByRole('button', { name: '❓ Explain' }).click();
  await page.locator('.msg.user', { hasText: 'Explain' }).waitFor();
  assert.deepEqual(sent, ['> Uses Windows · Stopped at Pressed Ctrl where it said ⌘ · Now Keys are drawn, not named\n\n❓ Explain']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('computer: a table too wide for its message scrolls on its ground, and a row’s buttons are where you see its end', { skip, timeout: 60_000 }, async () => {
  const names = Array.from({ length: 12 }, (_, i) => `Measured ${i}`);
  const wide = `| Page | ${names.join(' | ')} |\n|---|${'---|'.repeat(12)}\n${['Orders', 'Refunds'].map((n) => `| ${n} | ${names.map((_, i) => 1000 + i).join(' | ')} |`).join('\n')}`;
  const { ctx, page, errors } = await open([{ you: 'And all of it?' }, { agent: wide }]);
  assert.ok((await drawn(page, 0)).wide > 100);
  await row(page, 'Refunds').locator('td').nth(2).hover();
  await page.locator('.block-acts').waitFor();
  await picture(page, 'computer-wide');
  const [box, acts] = [(await table(page).boundingBox())!, (await page.locator('.block-acts').boundingBox())!];
  assert.ok(near(acts.x, box.x + box.width, 8), JSON.stringify({ box, acts }));
  await page.locator('.block-acts').getByRole('button', { name: 'Quote in Reply' }).click();
  assert.equal(await cards(page).first().innerText(), `Refunds · ${names.map((n, i) => `${n} ${1000 + i}`).join(' · ')}`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a finger to the right quotes a row, in columns or stacked; to the left it reacts; sent, the quote finds it', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, sent } = await open([...filler(4), { you: 'What changed?' }, { agent: REPLY }, ...filler(6)], { phone: true });
  const places = () => page.locator('.msg.agent .md-table').evaluateAll((all) => all.flatMap((t) => { const top = t.closest('.msg')!.getBoundingClientRect().top; return [...t.querySelectorAll('td')].map((c) => Math.round(c.getBoundingClientRect().top - top)); }));
  const was = await places();
  await swipe(page, row(page, 'GET /orders'), 90, async () => {
    await picture(page, 'phone-swipe');
    const others = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.swiping')].map((e) => e.localName));
    assert.deepEqual(others, ['tr'], 'that row alone slides');
    assert.deepEqual(await places(), was, 'and no other moves for it');
  });
  await cards(page).first().waitFor();
  await swipe(page, row(page, 'No GitHub yet'), 90);
  assert.deepEqual(await cards(page).allInnerTexts(), ['GET /orders · Before 640 · After 590', 'No GitHub yet · Stopped at Step 2 · Now GitHub is the last step, see the guide']);
  assert.equal(await page.locator('.swipe-badge').count(), 0);
  await swipe(page, row(page, 'Knows Docker'), -90);
  await page.getByRole('toolbar', { name: 'React' }).waitFor();
  await still(page);
  await picture(page, 'phone-react');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Send', exact: true }).tap();
  const mine = page.locator('.msg.user .quote-goes', { hasText: 'No GitHub yet' });
  await mine.waitFor();
  assert.deepEqual(sent, ['> GET /orders · Before 640 · After 590\n\n> No GitHub yet · Stopped at Step 2 · Now GitHub is the last step, see the guide']);
  await mine.tap();
  assert.equal((await marked(page)).says, 'No GitHub yet | Step 2 | GitHub is the last step, see the guide');
  await picture(page, 'phone-found');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a long stacked table starts with four rows; “18 more” brings the others where they belong, and nothing above moves', { skip, timeout: 60_000 }, async () => {
  const said = [...filler(4), { you: 'And the pages?' }, { agent: `All of them:\n\n${long(22)}` }];
  const { ctx, page, errors } = await open(said, { phone: true });
  const button = more(page);
  assert.equal((await button.innerText()).trim(), '18 more');
  assert.equal(await seen(page), 4);
  assert.ok((await row(page, 'Page 5').boundingBox())!.height < 1, 'no room is taken by the others');
  assert.ok((await button.boundingBox())!.height >= 44);
  assert.equal(await page.getByRole('cell', { name: 'Page 7', exact: true }).count(), 0, 'nor are they read out');
  await picture(page, 'phone-folded');
  // At the conversation's end, which else follows what comes.
  const tops = () => page.locator('.msg.agent .md-table tbody tr').evaluateAll((all) => all.slice(0, 4).map((r) => Math.round(r.getBoundingClientRect().top)));
  const was = await tops();
  await button.tap();
  await page.waitForTimeout(400);
  assert.deepEqual(await tops(), was, 'the rows you were reading stay');
  assert.deepEqual([await seen(page), await button.count()], [22, 0]);
  assert.equal(await page.getByRole('menu').count(), 0, 'and it opens no menu of the message');
  assert.equal(await page.getByRole('cell', { name: 'Page 22', exact: true }).count(), 1);
  await page.getByRole('button', { name: /^Jump to the newest message/ }).waitFor();
  await picture(page, 'phone-unfolded');
  // Gone to the Inbox and back: whole still.
  await page.evaluate(() => (location.hash = ''));
  await table(page).waitFor({ state: 'detached' });
  await page.evaluate((uid) => (location.hash = uid), UID);
  await table(page).waitFor();
  await page.waitForTimeout(400);
  assert.deepEqual([await seen(page), await more(page).count()], [22, 0]);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: the row you read is where you left it, the page loaded again or another one between; what you left folded stays folded', { skip, timeout: 60_000 }, async () => {
  const said = [...filler(4), { you: 'And the pages?' }, { agent: `The old ones:\n\n${long(9, 101)}\n\nAll of them:\n\n${long(22)}\n\nThat is all.` }, ...filler(8)];
  const { ctx, page, errors } = await open(said, { phone: true });
  const [old, all] = [table(page, 0), table(page, 1)];
  await wheelTo(page, all.getByRole('button', { name: '18 more rows' }));
  await all.getByRole('button', { name: '18 more rows' }).tap();
  const read = row(page, 'Page 15');
  await wheelTo(page, read);
  await page.waitForTimeout(600);
  const at = (await read.boundingBox())!.y;
  const there = async (when: string) => {
    await page.waitForFunction(() => document.querySelectorAll('.md-table').length === 2);
    await page.waitForTimeout(500);
    assert.deepEqual([await old.locator('tbody tr:not([hidden])').count(), await all.locator('tbody tr:not([hidden])').count()], [4, 22], `${when}: one open, one folded`);
    const now = (await read.boundingBox())!.y;
    assert.ok(near(now, at, 2), `${when}: the row you read is at ${now}, it was at ${at}`);
  };
  await there('before');
  await page.reload();
  await there('loaded again');
  await page.evaluate(() => (location.hash = ''));
  await old.waitFor({ state: 'detached' });
  await page.evaluate((uid) => (location.hash = uid), UID);
  await there('back from the Inbox');
  await page.evaluate((uid) => (location.hash = uid), OTHER);
  await page.locator('.session-title', { hasText: 'Another' }).waitFor();
  await page.waitForTimeout(300);
  await page.evaluate((uid) => (location.hash = uid), UID);
  await there('back from another session');
  // Nothing of what the tables say is kept for it.
  assert.doesNotMatch((await page.evaluate(() => localStorage.getItem('ah.tables')))!, /Page|every order/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a folded table told anew says how many follow now, and with few enough it’s whole', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, says } = await open([{ you: 'And the pages?' }, { agent: `All of them:\n\n${long(9)}` }], { phone: true });
  const shown = () => page.locator('.md-table tbody tr:not([hidden]) td:first-child').allInnerTexts();
  for (const n of [12, 7]) {
    await says({ agent: `All of them:\n\n${long(n)}` }, 2);
    await page.getByRole('button', { name: `${n - 4} more rows` }).waitFor();
    assert.deepEqual((await shown()).map((t) => t.trim()), ['Page 1', 'Page 2', 'Page 3', 'Page 4']);
  }
  await says({ agent: `All of them:\n\n${long(3)}` }, 2);
  await more(page).waitFor({ state: 'detached' });
  assert.equal((await shown()).length, 3);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: by the keyboard, it goes on from the first row that came', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open([{ you: 'And the pages?' }, { agent: `All of them:\n\n${long(9)}\n\nThat is all.` }], { phone: true });
  await more(page).focus();
  await page.keyboard.press('Enter');
  await more(page).waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement?.firstElementChild?.textContent), 'Page 5');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('not folded: five rows, one whose columns fit, a computer’s narrow window', { skip, timeout: 60_000 }, async () => {
  const fits = `| n | ms |\n|---|---|\n${Array.from({ length: 12 }, (_, i) => `| ${i} | ${i * 7} |`).join('\n')}`;
  const phone = await open([{ you: 'And the pages?' }, { agent: `${long(5)}\n\n${fits}` }], { phone: true });
  assert.deepEqual(await phone.page.locator('.md-table').evaluateAll((all) => all.map((t) => t.classList.contains('stacked'))), [true, false]);
  assert.deepEqual([await seen(phone.page, 0), await seen(phone.page, 1), await more(phone.page).count()], [5, 12, 0]);
  await phone.ctx.close();
  const { ctx, page, errors } = await open([{ you: 'And the pages?' }, { agent: long(22) }], { width: 480 });
  assert.match((await table(page).getAttribute('class'))!, /stacked/);
  assert.deepEqual([await seen(page), await more(page).count()], [22, 0]);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('tablet: a table that fits, and then gets wider inside, can be scrolled by a finger; narrow again, a finger quotes its rows', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open([{ you: 'How fast is it now?' }, { agent: `Faster:\n\n${NUMBERS}` }], { phone: true, width: 834, height: 1112 });
  const box = table(page);
  const scrolls = () => box.evaluate((el) => [el.classList.contains('scrolls'), el.scrollWidth > el.clientWidth + 1]);
  assert.deepEqual(await scrolls(), [false, false], 'it fits');
  // As letters that come late do, only more so.
  const wider = await page.addStyleTag({ content: '.md-table :is(td, th) { letter-spacing: 2em; white-space: nowrap; }' });
  await box.and(page.locator('.scrolls')).waitFor();
  assert.deepEqual(await scrolls(), [true, true], 'there is more of it to the side');
  await wider.evaluate((el) => (el as Element).remove());
  await page.waitForFunction(() => !document.querySelector('.md-table.scrolls'));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: turned to where it fits, a folded table is whole, and stays so', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open([{ you: 'And the pages?' }, { agent: long(9) }], { phone: true });
  assert.equal(await seen(page), 4);
  await page.setViewportSize({ width: 844, height: 390 });
  await more(page).waitFor({ state: 'detached' });
  assert.equal(await seen(page), 9);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.querySelector('.md-table.stacked'));
  assert.deepEqual([await seen(page), await more(page).count()], [9, 0]);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: what goes to a row folded away opens it first: its quote, a link to its message, the browser’s own search', { skip, timeout: 60_000 }, async () => {
  const pages: Said[] = [...filler(2), { you: 'And the pages?' }, { agent: `All of them:\n\n${long(22)}` }, ...filler(8)];
  const says = 'Page 17 · What was wrong It read every order twice before it drew number 17 · What it does now It reads them once and keeps them';
  const quoted = await open([...pages, { you: `> ${says}\n\nWhy?` }], { phone: true });
  assert.equal(await seen(quoted.page), 4);
  await quoted.page.locator('.msg.user .quote-goes').last().tap();
  const lit = await marked(quoted.page);
  assert.match(lit.says, /^Page 17 \|/);
  assert.equal(lit.hidden, false);
  assert.ok(near(lit.at, 12, 2), `${lit.at} px under the top`);
  assert.equal(await seen(quoted.page), 22);
  assert.deepEqual(quoted.errors, []);
  await quoted.ctx.close();

  const linked = await open(pages, { phone: true });
  assert.equal(await seen(linked.page), 4);
  await linked.page.evaluate((uid) => (location.hash = `${uid}?m=4`), UID);
  await linked.page.locator('.jump-mark').waitFor({ state: 'attached' });
  assert.equal(await seen(linked.page), 22);
  await linked.ctx.close();

  // As Chromium does when its search finds words in one: the event, then the row is shown.
  const { ctx, page } = await open(pages, { phone: true });
  assert.equal(await row(page, 'Page 9').getAttribute('hidden'), 'until-found');
  await row(page, 'Page 9').evaluate((r) => r.dispatchEvent(new Event('beforematch', { bubbles: true })));
  await more(page).waitFor({ state: 'detached' });
  assert.equal(await seen(page), 22);
  await ctx.close();
});

for (const phone of [false, true])
  test(`${phone ? 'phone' : 'computer'}: in a reply still being written its rows are there to quote, never folded, and the place you read stays`, { skip, timeout: 60_000 }, async () => {
    const before = [...filler(8), { you: 'And the pages?' }];
    const { ctx, page, errors, says, turn } = await open([...before, { agent: `All of them:\n\n${long(3)}` }], { phone, busy: true });
    const seq = before.length + 1;
    const quote = async () => (phone ? swipe(page, row(page, 'Page 2'), 90) : (await row(page, 'Page 2').locator('td').first().hover(), await page.locator('.block-acts').getByRole('button', { name: 'Quote in Reply' }).click()));
    await quote();
    assert.match(await cards(page).first().innerText(), /^Page 2 · What was wrong It read/);
    // You read on further up as it writes.
    await page.locator('.gui-scroll').evaluate((el) => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
      el.scrollBy({ top: -200, behavior: 'instant' });
    });
    await page.waitForTimeout(300);
    const reading = page.locator('.msg.agent', { hasText: 'Reply 7.' });
    const at = (await reading.boundingBox())!.y;
    for (const n of [6, 14, 22]) {
      await says({ agent: `All of them:\n\n${long(n)}` }, seq);
      await page.waitForFunction((n) => document.querySelectorAll('.md-table tbody tr').length === n, n);
      assert.deepEqual([await seen(page), await more(page).count()], [n, 0]);
      assert.ok(near((await reading.boundingBox())!.y, at), `${n} rows: the place you read`);
    }
    // Over, with you looking at it: nothing goes from under your eyes.
    await turn('idle');
    await page.waitForTimeout(400);
    assert.deepEqual([await seen(page), await more(page).count()], [22, 0]);
    assert.ok(near((await reading.boundingBox())!.y, at));
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('a table in your own message is as it was', { skip, timeout: 60_000 }, async () => {
  for (const phone of [false, true]) {
    const { ctx, page } = await open([{ you: `Look:\n\n${long(9)}` }, { agent: 'Read.' }], { phone });
    const mine = page.locator('.msg.user .md-table');
    assert.deepEqual([await mine.locator('.row-mark').count(), await mine.locator('tr[hidden]').count(), await more(page).count()], [0, 0, 0]);
    assert.equal(await mine.evaluate((t) => t.className.includes('picks')), false);
    await ctx.close();
  }
});

test('a pull request’s name in a cell opens its card, as anywhere, and the row says it by that name (a real host, its GitHub stood in for)', { skip, timeout: 120_000 }, async () => {
  const host = await reviewHost(undefined, { agent: true, says: '| Change | Pull request | p95, ms |\n|---|---|---|\n| Confirmation | PR #2 | 380 |\n| `refunds.ts` | https://github.com/me/proj/pull/3 | 520 |' });
  try {
    const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 860 } }, host.agentUid!, 'light');
    const chip = row(page, 'Confirmation').locator('a.pull-chip');
    await chip.waitFor({ timeout: 20_000 });
    await chip.click();
    await page.locator('.pull-card').waitFor();
    assert.equal(await cards(page).count(), 0, 'and quotes nothing');
    await page.keyboard.press('Escape');
    await page.locator('.pull-card').waitFor({ state: 'detached' });
    for (const [n, words] of [['Confirmation', 'Confirmation · Pull request PR #2 · p95, ms 380'], ['refunds.ts', 'refunds.ts · Pull request proj#3 · p95, ms 520']] as const) {
      await row(page, n).locator('td').last().hover();
      await page.locator('.block-acts').getByRole('button', { name: 'Quote in Reply' }).click();
      assert.equal(await cards(page).last().innerText(), words);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally {
    await host.stop();
  }
});

/** What the judge of a look needs to see: a row reacted to, and one whose quote stands in the box. */
for (const phone of [false, true])
  for (const dark of [false, true])
    test(`${phone ? 'phone' : 'computer'}, ${dark ? 'dark' : 'light'}: pictures of a row that's picked`, { skip: skip || (SHOTS ? false : 'no pictures asked for'), timeout: 60_000 }, async () => {
      const { ctx, page } = await open([{ you: 'What changed?' }, { agent: REPLY }], { phone, dark });
      const name = `picked-${phone ? 'phone' : 'computer'}-${dark ? 'dark' : 'light'}`;
      for (const [words, which] of [['GET /refunds', 'numbers'], ['Uses Windows', 'words']] as const) {
        const of = row(page, words);
        if (phone) await swipe(page, of, 90);
        else {
          await of.locator('td').nth(1).hover();
          await page.locator('.block-acts').getByRole('button', { name: 'Quote in Reply' }).click();
        }
        await cards(page).first().waitFor();
        await page.mouse.move(400, 5);
        await picture(page, `${name}-quoted-${which}`);
        await cards(page).first().getByRole('button', { name: /^Remove/ }).click();
        if (phone) await swipe(page, of, -90);
        else {
          await of.locator('td').nth(1).hover();
          await page.locator('.block-acts').getByRole('button', { name: 'React' }).click();
        }
        await page.getByRole('toolbar', { name: 'React' }).waitFor();
        await still(page);
        await picture(page, `${name}-reacting-${which}`);
        await page.keyboard.press('Escape');
        await page.getByRole('toolbar', { name: 'React' }).waitFor({ state: 'detached' });
      }
      await ctx.close();
    });
