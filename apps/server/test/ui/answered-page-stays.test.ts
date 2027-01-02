// After an answer the page stays where you left it (docs/spec/03-attention.md): what stood under the card closes up,
// and nothing above it moves. A worker folds into its Chief's line, so the keyboard goes to the next item instead of
// the session's own row; that one is still gliding in from under the window, and the page went after it.
// Answered by a key, the item that gets the keyboard is seen whole: scrolled to once it stands, and no further than it needs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, type Browser, type Locator, type Page } from 'playwright-core';
import { build } from 'vite';
import { overHttp } from './overHttp.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (name: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', `${name}.json`), 'utf8'));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
const skip = executablePath ? false : 'no Chromium';

let browser: Browser;
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
before(async () => {
  if (skip) return;
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), 'ah-stays-'));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  browser = withoutWorker(await chromium.launch({ executablePath }));
});
after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

type Status = 'waiting' | 'busy' | 'attention' | 'idle';
type Sessions = Record<string, Status>;
const CHIEF = 'bbe90020';
const WORKERS = ['Studio', 'Tides', 'Labels', 'Customs', 'Pallets', 'Badges'];
const ASKING = ['Atlas', 'Orbit', 'Studio', 'Harvest', 'Tides'];
/** A Chief, sessions at work enough for a page longer than its window, five that ask, and some done. */
const sessions = (chief: Status): Sessions => Object.fromEntries([
  ['Chief', chief],
  ...['Labels', 'Customs', 'Pallets', 'Badges', 'Quays', 'Cranes', 'Ferries', 'Buoys'].map((n) => [n, 'busy']),
  ...ASKING.map((n) => [n, 'waiting']),
  ...['Triage', 'Server'].map((n) => [n, 'attention']),
  ...['Crates', 'Weights', 'Dates'].map((n) => [n, 'idle']),
]);
const now = Math.floor(Date.now() / 1000);
const ANSWERS = [{ key: '1', label: 'Yes' }, { key: '2', label: "Yes, and don't ask again" }, { key: '3', label: 'No, and tell Claude what to do differently (esc)' }];
const CHOICE = { kind: 'choice', text: 'Where should it live?', dialog: { question: 'Where should it live?', multiSelect: false, options: ['Postgres', 'Redis', 'Signed cookies'].map((label) => ({ label, description: 'What that would mean' })), total: 2, answered: 0 } };

function stateOf(all: Sessions) {
  const state = fixture('state');
  const one = state.windows[0];
  Object.assign(state, { review: null, interruptions: null, history: [], notices: null });
  state.jobs = { next: [], running: [], uncertain: [], waiting: [{ id: 'j', runId: 'r', name: 'Nightly', title: 'Deploy to staging?', body: 'It would go out.', askedAt: now - 900, options: ['Deploy', 'Skip'], freeText: true }] };
  state.windows = Object.entries(all).map(([name, status], i) => ({
    ...one, uid: `bbe900${20 + i}`, id: `@${20 + i}`, name, title: name, agent: 'claude', launch: 'claude', feed: 'claude', harnessId: `bbe900${20 + i}`, status, limit: null, queued: 0, unsent: 0, draft: null, pinned: false,
    supervision: name === 'Chief' ? { role: 'chief', space: 'Harbour', tags: [] } : WORKERS.includes(name) ? { role: 'worker', managedBy: CHIEF, space: 'Harbour', tags: [] } : null,
    lastActive: now - 60 * (i + 1), busySince: status === 'busy' ? now - 5 : null, turnSince: status === 'idle' ? null : now - 300,
    askId: status === 'waiting' ? `ask-${name}` : null, answerable: status === 'waiting',
    ask: status !== 'waiting' ? null : name === 'Atlas' ? CHOICE : { kind: 'command', text: `Bash command\n\n  ./${name.toLowerCase()}/run.sh\n  Run it\n\nDo you want to proceed?`, options: ANSWERS },
  }));
  return state;
}

const ANSWER = /\/(choose|answer)$/;

type Frame = { scroll: number; tops: Record<string, number>; on: string };
type Page_ = { push: (state: unknown) => void; frames: Frame[] };

const SIZES = { desktop: { width: 1440, height: 900 }, 'low desktop': { width: 1440, height: 560 }, 'small window': { width: 1024, height: 768 }, phone: { width: 393, height: 852 } };
/** The Inbox, one of its closed lines opened and answered, and what its Chief does then: every frame since the answer. */
async function answer(by: Browser, size: keyof typeof SIZES, who: string, how: 'press' | 'key', then: (push: (to: Sessions) => Promise<void>, at: Sessions, page: Page) => Promise<void>, chief: Status, /** Of the sessions, only these. */ few?: string[], /** The sidebar is put away: the sessions' lists are on the page, beside the cards. */ lists = false) {
  const phone = size === 'phone';
  const ctx = await by.newContext({ viewport: SIZES[size], ...(phone ? { isMobile: true, hasTouch: true } : {}) });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  let at = Object.fromEntries(Object.entries(sessions(chief)).filter(([name]) => !few || few.includes(name)));
  let sent = 0;
  if (lists) await page.addInitScript(() => localStorage.setItem('ah.side', '0'));
  await overHttp(page);
  await page.addInitScript(() => {
    const w = window as unknown as Page_;
    const lists: EventTarget[] = [];
    w.push = (state) => lists.forEach((l) => l.dispatchEvent(new MessageEvent('state', { data: JSON.stringify(state) })));
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor() {
        super();
        lists.push(this);
        setTimeout(async () => {
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(new MessageEvent('state', { data: await (await fetch('/api/state')).text() }));
        }, 10);
      }
      close() { this.readyState = 2; }
    }
    window.EventSource = Events as unknown as typeof EventSource;
    w.frames = [];
    const look = () => {
      const box = document.querySelector('.inbox-lists')?.closest<HTMLElement>('.page');
      if (box) {
        const drawn = [...box.querySelectorAll<HTMLElement>('[data-need], [data-line]')];
        w.frames.push({ scroll: box.scrollTop, on: document.activeElement?.closest<HTMLElement>('[data-flip], [data-need]')?.innerText.split('\n')[0] ?? '', tops: Object.fromEntries(drawn.map((e) => [e.dataset.need ?? e.dataset.line, e.getBoundingClientRect().top])) });
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    if (route.request().method() === 'POST' && ANSWER.test(api)) sent++;
    return route.fulfill({ json: api.endsWith('/state') ? stateOf(at) : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities') : api.endsWith('/draft') ? { text: '', device: null, rev: 1, at: now }
      : /\/(queue|projects|commands|files|chats|worktrees|complete|subscriptions)$/.test(api) || api === '/api/prompts' ? [] : api.endsWith('/prompts') ? { prompts: [] } : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {} });
  });
  const push = (to: Sessions) => {
    at = to;
    return page.evaluate((s) => (window as unknown as Page_).push(s), stateOf(to));
  };
  /** Scrolled to by you, if it's lower: a click of the test's own would scroll at the press. */
  const see = async (what: Locator) => {
    const b = (await what.boundingBox())!;
    const low = b.y + b.height - (SIZES[size].height - (phone ? 120 : 20));
    if (low > 0) {
      await page.evaluate((by) => {
        dispatchEvent(new WheelEvent('wheel'));
        document.querySelector('.inbox-lists')!.closest('.page')!.scrollTop += by;
      }, Math.ceil(low));
      await page.waitForTimeout(900);
    }
  };
  const press = async (what: Locator) => {
    const { x, y, width, height } = (await what.boundingBox())!;
    const [px, py] = [x + Math.min(40, width / 2), y + height / 2];
    await (phone ? page.touchscreen.tap(px, py) : page.mouse.click(px, py));
  };
  await page.goto('https://ah.test/');
  const line = page.locator('[data-line]', { hasText: who });
  const open = page.locator('[data-need]', { hasText: who });
  await line.or(open).first().waitFor();
  await page.waitForTimeout(500);
  // One of the first two is open already.
  const key = (await open.count()) ? (await open.getAttribute('data-need'))! : (await line.getAttribute('data-line'))!;
  if (await open.count()) await open.locator('.card-title').first().focus();
  else {
    await see(line);
    await press(line);
  }
  const yes = page.locator(`[data-need="${key}"] button`, { hasText: 'Yes' }).first();
  await yes.waitFor();
  // An answer that only just came takes no press (web/askGuard.ts).
  await page.waitForTimeout(1000);
  await see(yes);
  await page.evaluate(() => void ((window as unknown as Page_).frames = []));
  const got = page.waitForResponse((r) => r.request().method() === 'POST' && ANSWER.test(r.url()));
  if (how === 'key') await page.keyboard.press('1');
  else await press(yes);
  await got;
  assert.equal(sent, 1, 'the answer is sent');
  const scrolledTo = await page.evaluate(() => document.querySelector('.inbox-lists')!.closest('.page')!.scrollTop);
  await push({ ...at, [who]: 'busy' });
  await then(push, at, page);
  const frames = await page.evaluate(() => (window as unknown as Page_).frames);
  return { ctx, page, frames, scrolledTo, key };
}

for (const [size, who, chief] of [
  ['desktop', 'Tides', 'busy'],
  ['desktop', 'Tides', 'attention'],
  ['small window', 'Studio', 'busy'],
  ['small window', 'Studio', 'attention'],
  ['phone', 'Studio', 'busy'],
  ['phone', 'Studio', 'attention'],
] as Array<[keyof typeof SIZES, string, Status]>)
  test(`${size}: a Chief's worker answered by a press, ${chief === 'busy' ? 'and folded into its line at once' : 'and its Chief goes to work 3.5 s later'}: the page doesn't scroll, and nothing over the card moves`, { skip, timeout: 60_000 }, async () => {
    const { ctx, frames, scrolledTo, key } = await answer(browser, size, who, 'press', async (push, at) => {
      if (chief === 'busy') return void (await new Promise((r) => setTimeout(r, 1000)));
      await new Promise((r) => setTimeout(r, 3500));
      await push({ ...at, Chief: 'busy' });
      await new Promise((r) => setTimeout(r, 1000));
    }, chief);
    const [first, last] = [frames[0]!, frames.at(-1)!];
    assert.ok(!(key in last.tops), 'its card is gone');
    assert.ok(last.on && last.on !== who, `the keyboard went on to another item (${last.on})`);
    const far = Math.max(...frames.map((f) => Math.abs(f.scroll - scrolledTo)));
    assert.ok(far < 1, `the page scrolled by itself, ${Math.round(far)} px`);
    for (const [k, top] of Object.entries(first.tops)) {
      if (k === key) continue;
      const by = frames.map((f) => (f.tops[k] ?? top) - top);
      if (top < first.tops[key]!) assert.ok(by.every((d) => Math.abs(d) < 1), `over the card, ${k} moved ${Math.round(Math.max(...by.map(Math.abs)))} px`);
      else assert.ok(by.every((d) => d < 1), `under it, ${k} went down ${Math.round(Math.max(...by))} px`);
    }
    await ctx.close();
  });

test('desktop: a card gone at the page’s end leaves the page where it is; the room under it goes as you scroll up', { skip, timeout: 60_000 }, async () => {
  // Few enough that the cards reach further down than the lists beside them.
  const { ctx, page, scrolledTo } = await answer(browser, 'low desktop', 'Tides', 'press', () => new Promise((r) => setTimeout(r, 1500)), 'busy', ['Chief', ...ASKING], true);
  const now = () => page.evaluate(() => {
    const box = document.querySelector('.inbox-lists')!.closest('.page')!;
    return { at: box.scrollTop, most: box.scrollHeight - box.clientHeight };
  });
  const kept = await now();
  assert.ok(scrolledTo > 0 && Math.abs(kept.at - scrolledTo) < 1, JSON.stringify({ scrolledTo, ...kept }));
  assert.ok(kept.most - kept.at < 1, `no further down than you had gone: ${JSON.stringify(kept)}`);
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, -4);
  await page.waitForTimeout(300);
  const up = await now();
  assert.ok(Math.abs(up.at - kept.at + 4) <= 1 && up.most - up.at < 1, `4 px up, and no way back down: ${JSON.stringify({ kept, up })}`);
  await page.mouse.wheel(0, -2000);
  await page.waitForTimeout(500);
  const top = await now();
  assert.ok(top.at === 0 && top.most < up.most - 4, `at the top the page is as long as what's left on it: ${JSON.stringify({ up, top })}`);
  await ctx.close();
});

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
for (const [name, engine, path] of [['Chromium', null, ''], ['Firefox', firefox, process.env.AH_FIREFOX]] as const)
  for (const [what, size, who, chief, moves] of [
    ["its own row is in view: the page doesn't scroll", 'desktop', 'Harvest', 'busy', false],
    ['the next item, seconds later, is under the window', 'small window', 'Studio', 'attention', true],
    ["an ordinary session's own row, seconds later, is under the window", 'small window', 'Orbit', 'attention', true],
  ] as Array<[string, keyof typeof SIZES, string, Status, boolean]>)
    test(`${name}, answered by a key: ${what}${moves ? ': it is scrolled to once it stands, whole, and no further' : ''}`, { skip: skip || (engine && !existsSync(path || engine.executablePath()) ? `no ${name}` : false), timeout: 60_000 }, async (t) => {
      const by = engine ? withoutWorker(await engine.launch(path ? { executablePath: path } : {})) : browser;
      if (engine) t.after(() => by.close());
      const { ctx, page, frames, scrolledTo } = await answer(by, size, who, 'key', async (push, at, page) => {
        // Its row comes first in its list for as long as the lists hold still for your key (inboxLayout.ts), sooner
        // where the browser says the mouse left them. Then it goes to its own place, the last.
        if (who === 'Orbit')
          return void (await page.waitForFunction(() => {
            const at = document.activeElement!.closest<HTMLElement>('[data-flip]');
            const list = [...document.querySelectorAll<HTMLElement>('.inbox-lists [data-flip]')].map((e) => e.innerText.split('\n')[0]);
            return at?.innerText.startsWith('Orbit') && list.indexOf('Orbit') > list.indexOf('Buoys') && !document.getAnimations().some((a) => a.id === 'flip');
          }, null, { polling: 'raf' }).then(() => pause(300)));
        await pause(who === 'Studio' ? 3500 : 1000);
        if (who === 'Studio') await push({ ...at, Chief: 'busy' });
        await pause(1000);
      }, chief);
      const row = await page.evaluate(() => {
        const at = document.activeElement!;
        const box = document.querySelector('.inbox-lists')!.closest<HTMLElement>('.page')!;
        const [r, b] = [at.getBoundingClientRect(), box.getBoundingClientRect()];
        const over = [r.top + 2, r.bottom - 2].every((y) => at.contains(document.elementFromPoint(r.left + r.width / 2, y)));
        return { is: at.matches('a.row, a.side-session, .need-line, .quiet-toggle, .team-disclosure'), over, under: r.bottom - b.bottom, above: b.top - r.top, scroll: box.scrollTop };
      });
      assert.ok(row.is, 'the keyboard is on a row, or on the line of the Chief it stands behind');
      assert.ok(row.over && row.under < 1 && row.above < 1, `it is seen whole: ${JSON.stringify(row)}`);
      if (!moves) assert.ok(frames.every((f) => Math.abs(f.scroll - scrolledTo) < 1), 'nothing scrolled');
      else {
        assert.ok(row.scroll > scrolledTo + 1, 'it was out of view');
        assert.ok(Math.abs(row.under) < 2, `no further than it needs: ${row.under} px`);
        // One way, once: not to where it was drawn on its way.
        assert.ok(frames.every((f) => f.scroll < row.scroll + 1), `it went ${Math.round(Math.max(...frames.map((f) => f.scroll)) - row.scroll)} px too far`);
      }
      await ctx.close();
    });
