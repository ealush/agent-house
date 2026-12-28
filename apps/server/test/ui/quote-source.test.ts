// A press on a quote in one of your messages goes to where it's from (docs/spec, 04 Session). The page alone, its
// host stood in for, so a conversation can be any length and earlier messages come when the test says.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { comparable, type Source, type SourceBlock, type SourceMessage } from '../../web/quoteSource.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const protocol = (file: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol', file), 'utf8'));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p): p is string => !!p && existsSync(p));
const skip = executablePath ? false : 'no Chromium';
const SHOTS = process.env.AH_UI_SHOTS;
const FILM = process.env.AH_UI_FILM;

let browser: Browser;
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';

before(async () => {
  if (skip) return;
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), 'ah-quote-'));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  browser = withoutWorker(await chromium.launch({ executablePath }));
});

after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

const PAGE = 40;
const FILLER = 'Enough words here to take a line or two of the conversation, so that it is longer than its window. ';
type Said = { you?: string; agent?: string };
type Way = { phone?: boolean; calm?: boolean; earlier?: () => Promise<unknown> | undefined; dark?: boolean };

/** A session whose conversation is `said`, oldest first; the page has its newest 40. */
async function open(said: Said[], { phone = false, calm = false, earlier, dark = false }: Way = {}) {
  const entries = said.map((s, i) => ({ seq: i + 1, id: `e${i + 1}`, role: s.you === undefined ? 'assistant' : 'user', step: 'message', at: 1_760_000_000 + i * 60, parts: [{ type: 'text', text: s.you ?? s.agent }] }));
  const state = protocol('fixtures/state.json');
  const session = { ...state.windows[0], agent: 'claude', launch: 'claude', feed: 'claude', status: 'idle', ask: undefined, uid: 'a1b2c3d4', harnessId: 'a1b2c3d4', id: '@1', name: 'tides', title: 'Harbour tides', cwd: '/home/dev/orbit' };
  Object.assign(state, { windows: [session], history: [], runs: [], decisions: [], notes: { cursor: 1, count: 0 } });
  const feed = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: entries.length > PAGE, floor: 0, head: entries.length, entries: entries.slice(-PAGE) };
  const size = phone ? { width: 390, height: 844 } : { width: 1100, height: 720 };
  const ctx = await browser.newContext({ viewport: size, isMobile: phone, hasTouch: phone, reducedMotion: calm ? 'reduce' : 'no-preference', colorScheme: dark ? 'dark' : 'light', ...(FILM ? { recordVideo: { dir: FILM, size } } : {}) });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await overHttp(page);
  await page.addInitScript(({ state, feed }) => {
    localStorage.setItem('ah.view', 'gui');
    /** The host's streams: the state's, and the conversation's. */
    class Events extends EventTarget {
      static CLOSED = 2;
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 0;
      onerror: null | (() => void) = null;
      constructor(url: string) {
        super();
        setTimeout(() => {
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
          const transcript = url.includes('/feed/');
          this.dispatchEvent(new MessageEvent(transcript ? 'snapshot' : 'state', { data: JSON.stringify(!transcript ? state : url.includes('after=') ? { ...feed, reason: 'resume', entries: [] } : feed) }));
        }, 30);
      }
      close() {
        this.readyState = 2;
      }
    }
    (window as unknown as { EventSource: unknown }).EventSource = Events;
  }, { state, feed });
  const asked: number[] = [];
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    if (api.endsWith('/feed') && url.searchParams.has('before')) {
      const before = Number(url.searchParams.get('before'));
      asked.push(before);
      await earlier?.();
      const from = Math.max(1, before - PAGE);
      return route.fulfill({ json: { entries: entries.slice(from - 1, before - 1), hasOlder: from > 1 } }).catch(() => {});
    }
    const json = /\/(queue|projects|commands|files|chats|worktrees|complete|subscriptions)$/.test(api) || api === '/api/prompts' ? [] : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/state') ? state
      : api.endsWith('/auth/status') ? protocol('fixtures/auth-status.json') : api.endsWith('/capabilities') ? protocol('fixtures/capabilities.json')
      : api === '/api/notes' ? { notes: [], cursor: 1, more: false } : api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/prompts') ? { prompts: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {};
    return route.fulfill({ json });
  });
  await page.goto(`https://ah.test/#${session.uid}`);
  await page.locator('.gui-feed > .msg.user').last().waitFor();
  if (SHOTS || FILM) await page.addStyleTag({ content: '.msg-time, .turn-at { visibility: hidden !important }' });
  await page.waitForTimeout(250);
  return { ctx, page, errors, asked };
}

const toast = (page: Page, says: string) => page.locator('.toast', { hasText: says });
/** What's marked: its words, and how far under the room's top it stands once the scroll has settled. */
async function marked(page: Page) {
  const el = page.locator('.gui-feed .jump-mark');
  await el.waitFor({ state: 'attached' });
  const handle = (await el.elementHandle())!;
  return handle.evaluate(async (el) => {
    const box = el.closest<HTMLElement>('.gui-scroll')!;
    for (let last = NaN, still = 0; still < 8; ) {
      await new Promise(requestAnimationFrame);
      still = box.scrollTop === last ? still + 1 : 0;
      last = box.scrollTop;
    }
    return { tag: el.localName, says: [...(el.matches('tr') ? el.children : [el])].map((c) => c.textContent).join(' '), at: Math.round(el.getBoundingClientRect().top - box.getBoundingClientRect().top - (parseFloat(getComputedStyle(box).scrollPaddingTop) || 0)) };
  });
}

const PARAGRAPH = 'The tide table now reads every harbour once and keeps it.';
const TABLE = '| Harbour | High tide | Depth |\n| --- | --- | --- |\n| Orbit | 04:10 | 3.2 m |\n| Atlas | 05:25 | 4.0 m |\n| Studio | 06:40 | 2.8 m |';
const REPLY = `First, the plan. See [the notes](https://example.com/notes).\n\n${PARAGRAPH}\n\nThree changes:\n\n- Moved the sort\n  - out of the drawing\n- Memoized the selector\n\n${TABLE}\n\n\`\`\`ts\nexport const neapTide = 1;\nexport const springTide = 2;\n\`\`\`\n\nIts tests pass on both machines.`;
const filler = (n: number): Said[] => Array.from({ length: n }, (_, i) => (i % 2 ? { agent: `Reply ${i}. ${FILLER.repeat(3)}` } : { you: `Message ${i}.` }));
const quoted = (text: string, words = 'Tell me more.') => ({ you: `${text.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n')}\n\n${words}` });

test('every case of the shared list, as the page draws it', { skip, timeout: 240_000 }, async () => {
  const list: { cases: { name: string; quote: string; before: SourceMessage[]; goes: Source | null }[] } = protocol('quote-cases.json');
  const md = (b: SourceBlock) => (typeof b === 'string' ? b : [b.rows[0], b.rows[0].replace(/[^|]+/g, ' --- '), ...b.rows.slice(1)].join('\n'));
  const wrong: string[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let c; (c = list.cases[next++]); ) {
      const said = c.before.flatMap((m, i): Said[] => {
        const text = m.blocks.map(md).join('\n\n');
        // Two replies in a row would be one message.
        return [...(m.by === 'agent' && c!.before[i - 1]?.by === 'agent' ? [{ you: 'Go on.' }] : []), m.by === 'you' ? { you: text } : { agent: text }];
      });
      const { ctx, page } = await open([...said, quoted(c.quote)], { calm: true });
      await page.locator('.msg.user').last().locator('.quote-go').press('Enter');
      const missing = toast(page, 'Not found in this conversation');
      await page.locator('.jump-mark').or(missing).first().waitFor({ state: 'attached' });
      const got = (await missing.count()) ? null : (await marked(page)).says;
      const block = c.goes && c.before[c.goes.message].blocks[c.goes.block];
      const want = block && comparable(typeof block === 'string' ? block : c.goes!.row ? block.rows[c.goes!.row] : block.rows.join('\n'));
      if ((got && comparable(got).replace(/\s/g, '')) !== (want && want.replace(/\s/g, ''))) wrong.push(`${c.name}: ${got} for ${want}`);
      await ctx.close();
    }
  }));
  assert.deepEqual(wrong, []);
});

test('desktop: a click on a quote goes to its paragraph, its row, its nested item; the end is one press away', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await open([...filler(6), { you: 'What changed?' }, { agent: REPLY }, ...filler(8), quoted(PARAGRAPH), { agent: 'Of course.' }, quoted('| Atlas | 05:25 | 4.0 m |\n| Studio | 06:40 | 2.8 m |', 'And these?'), { agent: 'Those too.' }, quoted('out of the drawing', 'Why?')]);
  const quote = (says: string) => page.locator('.msg.user .quote-goes', { hasText: says }).last();
  assert.equal(await quote(PARAGRAPH).evaluate((el) => getComputedStyle(el).cursor), 'pointer');
  const end = await page.locator('.gui-scroll').evaluate((el) => el.scrollTop);
  for (const [press, tag, says] of [[PARAGRAPH, 'p', PARAGRAPH], ['Atlas', 'tr', 'Atlas 05:25 4.0 m'], ['out of the drawing', 'li', 'out of the drawing']] as const) {
    await quote(press).click();
    const at = await marked(page);
    assert.deepEqual([at.tag, at.says], [tag, says]);
    assert.ok(Math.abs(at.at - 12) <= 2, `${press}: ${at.at} px under the top`);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `desktop-${tag}.png`) });
    await page.getByRole('button', { name: /^Jump to the newest message/ }).click();
    await page.waitForFunction((end) => Math.abs(document.querySelector('.gui-scroll')!.scrollTop - end) < 1, end);
    await page.locator('.jump-mark').waitFor({ state: 'detached' });
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a lit row has the air a lit paragraph has, and no word of the table moves for it', { skip, timeout: 60_000 }, async () => {
  const wide = '| Harbour | What the master says | When the gate opens |\n| --- | --- | --- |\n| Orbit | Keep to the north side of the channel | An hour before high water |\n| Atlas | Wait for the green light at the outer mole | Two hours before high water |\n| Studio | Call before you come in after dark | At high water only |';
  const all = (t: string) => t;
  const row = (t: string) => t.split('\n').slice(3).join('\n');
  for (const [name, phone, table, part] of [['row', false, TABLE, row], ['table', false, TABLE, all], ['phone-row', true, TABLE, row], ['stacked-row', true, wide, row], ['stacked-table', true, wide, all]] as const) {
    const { ctx, page } = await open([{ you: 'What changed?' }, { agent: `The tides:\n\n${table}\n\nThat is all.` }, ...filler(8), quoted(part(table))], { phone, calm: true });
    const places = () => page.locator('.md-table').first().evaluate((el) => {
      const left = el.closest('.turn')!.getBoundingClientRect();
      return { stacked: el.classList.contains('stacked'), cells: [...el.querySelectorAll('tbody td')].map((c) => { const r = c.getBoundingClientRect(); return [Math.round((r.left - left.left) * 10), Math.round((r.top - left.top) * 10), Math.round(r.width * 10)]; }) };
    });
    const was = await places();
    assert.equal(was.stacked, name.startsWith('stacked'), name);
    await page.locator('.msg.user .quote-goes').last().click();
    await marked(page);
    assert.deepEqual(await places(), was, `${name}: the words stay`);
    const { wash, words, room, air } = await page.locator('.jump-mark').evaluate((el) => {
      const first = el.matches('tr') ? el.firstElementChild! : el.querySelector('tbody td')!;
      const wash = getComputedStyle(first, '::after');
      const box = el.closest('.md-table')!.getBoundingClientRect();
      const row = el.getBoundingClientRect(), last = el.querySelector('tbody td:last-child, td:last-child')!;
      return { wash: [wash.left, wash.right, parseFloat(wash.width)], words: row.width, room: [box.left - row.left, box.right - row.right], air: [el.querySelector('.row-mark')!.getBoundingClientRect().left - row.left, parseFloat(getComputedStyle(last).paddingRight)] };
    });
    // In columns a row has its air inside it; stacked it stands on the page as a paragraph does.
    const past = was.stacked ? 12 : 0;
    assert.deepEqual(wash.slice(0, 2), [`${-past}px`, `${-past}px`], `${name}: 12 px on both sides`);
    assert.ok(Math.abs(Number(wash[2]) - words - 2 * past) < 1, `${name}: as long as the row, and the air`);
    if (!was.stacked) assert.ok(room[0] <= 0 && room[1] >= 0 && air.every((a) => a >= 11.5), `${name}: cut off by nothing (${room}), its words clear of its edges (${air})`);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `lit-${name}.png`) });
    await ctx.close();
  }
});

test('a point is lit as a paragraph is, its mark with it, and never past the edge of a phone', { skip, timeout: 60_000 }, async () => {
  const says = 'Smaller pictures: half the size and the same look, on the front page and in every list of orders.';
  const points = `Three things:\n\n- **Gift cards:** paid in part or in full, at the checkout.\n- ${says.replace('Smaller pictures:', '**$&**')}\n- **Address search**`;
  for (const phone of [true, false]) {
    const { ctx, page, errors } = await open([...filler(6), { you: 'What changed?' }, { agent: points }, ...filler(8), quoted(says)], { phone });
    await page.locator('.msg.user').last().locator('.quote-go').press('Enter');
    assert.equal((await marked(page)).says, says);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `point-${phone ? 'phone' : 'desktop'}.png`) });
    const at = await page.locator('.jump-mark').evaluate((el) => {
      const item = el.getBoundingClientRect(), wash = getComputedStyle(el, '::after'), bar = getComputedStyle(el, '::before');
      return { mark: el.querySelector('.point-mark')!.getBoundingClientRect().left - item.left, wash: [parseFloat(wash.left), parseFloat(wash.right)], bar: parseFloat(bar.left), left: item.left };
    });
    assert.deepEqual([at.mark, at.wash, at.bar], [0, [-12, -12], -12]);
    assert.ok(at.left + at.bar >= 0, 'on the screen');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test("desktop: a quote's words still select, a link in it still opens, and the keyboard has its button", { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open([{ you: 'What changed?' }, { agent: REPLY }, ...filler(8), quoted('First, the plan. See [the notes](https://example.com/notes).')]);
  const quote = page.locator('.msg.user .quote-goes').last();
  const top = () => page.locator('.gui-scroll').evaluate((el) => el.scrollTop);
  const was = await top();
  const words = quote.locator('p');
  // A double click selects a word; a drag, words; the click after it puts them away.
  await words.dblclick({ position: { x: 12, y: 8 } });
  assert.equal((await page.evaluate(() => getSelection()!.toString())).trim(), 'First');
  await page.waitForTimeout(400);
  await words.click({ position: { x: 40, y: 8 } });
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.jump-mark').count(), 0, 'nothing went anywhere');
  assert.equal(await top(), was);
  const [tab] = await Promise.all([ctx.waitForEvent('page'), quote.getByRole('link', { name: 'the notes' }).click()]);
  await tab.close();
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.jump-mark').count(), 0, 'a link opens, and goes nowhere here');
  const button = quote.getByRole('button', { name: 'Go to the quoted text' });
  await button.focus();
  await page.keyboard.press('Enter');
  assert.match((await marked(page)).says, /^First, the plan/);
  assert.ok(await page.evaluate(() => !!document.activeElement?.matches('.msg.agent') && !!document.activeElement.querySelector('.jump-mark')), 'the keyboard goes along');
  await ctx.close();
});

test('phone: a tap goes there and opens no menu; without motion it is there at once', { skip, timeout: 60_000 }, async () => {
  for (const calm of [false, true]) {
    const { ctx, page } = await open([{ you: 'What changed?' }, { agent: REPLY }, ...filler(8), quoted(PARAGRAPH)], { phone: true, calm });
    await page.locator('.msg.user .quote-goes').last().tap();
    const at = await marked(page);
    assert.equal(at.says, PARAGRAPH);
    assert.ok(Math.abs(at.at - 12) <= 2, `${at.at} px under the header`);
    assert.equal(await page.getByRole('menu').count(), 0, 'no menu');
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `phone${calm ? '-calm' : ''}.png`) });
    await ctx.close();
  }
});

test('further back than what is loaded: earlier messages are read, and it says so', { skip, timeout: 60_000 }, async () => {
  let go = () => {};
  const held = new Promise<void>((r) => (go = r));
  const { ctx, page, asked } = await open([{ you: 'What changed?' }, { agent: REPLY }, ...filler(120), quoted(PARAGRAPH)], { earlier: () => held });
  await page.locator('.msg.user .quote-goes').last().click();
  await toast(page, 'Looking in earlier messages…').waitFor();
  go();
  const at = await marked(page);
  assert.equal(at.says, PARAGRAPH);
  assert.ok(Math.abs(at.at - 12) <= 2, `${at.at} px under the top`);
  assert.deepEqual(asked, [84, 44, 4], 'a page at a time, no further than it is');
  await toast(page, 'Looking in earlier messages…').waitFor({ state: 'detached' });
  await ctx.close();
});

test('while it looks, a second press or a scroll gives up; what is nowhere is said once', { skip, timeout: 90_000 }, async () => {
  for (const way of ['press', 'scroll'] as const) {
    let go = () => {};
    const held = new Promise<void>((r) => (go = r));
    const { ctx, page, asked } = await open([{ you: 'What changed?' }, { agent: REPLY }, ...filler(120), quoted(PARAGRAPH)], { earlier: () => held });
    const quote = page.locator('.msg.user .quote-goes').last();
    await quote.click();
    await toast(page, 'Looking in earlier messages…').waitFor();
    if (way === 'press') await quote.click();
    else await page.mouse.wheel(0, -40);
    await toast(page, 'Looking in earlier messages…').waitFor({ state: 'detached' });
    go();
    await page.waitForTimeout(700);
    assert.equal(await page.locator('.jump-mark').count(), 0, `${way}: nothing is gone to`);
    assert.equal(asked.length, 1, `${way}: nothing more is read`);
    await ctx.close();
  }
  const { ctx, page } = await open([{ you: 'What changed?' }, ...filler(60), quoted('The lighthouse is painted every spring.')]);
  const top = () => page.locator('.gui-scroll').evaluate((el) => el.scrollHeight - el.scrollTop);
  const was = await top();
  await page.locator('.msg.user .quote-goes').last().click();
  await toast(page, 'Not found in this conversation').waitFor();
  assert.equal(await page.locator('.toast').count(), 1);
  assert.ok(Math.abs((await top()) - was) < 2, 'and nothing moved');
  await ctx.close();
});
