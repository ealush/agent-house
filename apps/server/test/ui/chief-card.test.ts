// A Chief stands once on its Space's page: one card with its row as every list has it, its message box, and its workers
// behind the line that counts them. Nothing its row can do is lost, and the box never moves under what you type.
// The built page over a host that isn't there. In Chromium, WebKit and Firefox.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { filterTo } from './filterMenu.ts';
import { overHttp } from './overHttp.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (file: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', file + '.json'), 'utf8'));
const ENGINES = [['Chromium', chromium, chrome], ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()], ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()]] as const;
const browsers = new Map<string, Promise<Browser>>();
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
let made = '';

before(async () => {
  if (dist) return;
  dist = made = mkdtempSync(join(tmpdir(), 'ah-chief-card-'));
  await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
});
after(async () => {
  for (const b of browsers.values()) await (await b).close();
  if (made) rmSync(made, { recursive: true, force: true });
});

const now = Date.now() / 1000;
const base = fixture('state');
type W = Record<string, any>;
const session = (n: number, title: string, status: string, more: W = {}): W => ({
  ...base.windows[0], uid: `bbe9${1000 + n}`, id: `@${100 + n}`, name: title, title, agent: 'claude', launch: 'claude', feed: 'claude', harnessId: `bbe9${1000 + n}`, status, space: 'Launch', project: 'launch-site',
  activity: now - 60 * n - 60, createdAt: now - 86400 + n, reply: { role: 'assistant', text: `${title} says so`, at: (now - 60 * n - 60) * 1000, userAt: (now - 60 * n - 120) * 1000 }, ...more,
});
const chief = session(0, 'Launch plan', 'attention', { supervision: { role: 'chief', space: 'Launch' } });
const under = { supervision: { role: 'worker', managedBy: chief.uid } };
const workers = [session(1, 'Pricing page', 'busy', under), session(2, 'Checkout tests', 'attention', under), session(3, 'Broken links', 'idle', under)];
const others = [session(20, 'Try the new font', 'idle'), session(21, 'Analytics', 'attention')];
const windows = [chief, ...workers, ...others];
const asks = (w: W): W => ({ ...w, status: 'waiting', detail: 'Wants to run pnpm test', waitingSince: now - 5 });
const wake = { id: 'j1', name: 'Every morning', state: 'scheduled', createdBy: `system:chief:${chief.uid}`, trigger: { kind: 'session', on: 'idle' }, action: { kind: 'send', target: chief.uid } };

const CARD = '.space-chiefs .rows:not(.team-rows)';
const row = (page: Page, title = chief.title) => page.locator('.mission-inbox a.row').filter({ has: page.locator('.name', { hasText: title }) });
const field = (page: Page) => page.locator('.space-chiefs textarea').first();
const foot = (page: Page) => page.locator('.space-chiefs .team-disclosure');
/** From the top of the page to these, as laid out now. */
const tops = (page: Page) => page.evaluate(() => Object.fromEntries((['a.row', '.composer', '.team-disclosure'] as const).map((s) => [s, Math.round(document.querySelector(`.space-chiefs ${s}`)?.getBoundingClientRect().top ?? -1)])));
const names = (page: Page, under: string) => page.locator(`${under} .name`).evaluateAll((all) => all.map((e) => e.firstChild!.textContent!.trim()));
const TWICE = () => { const keys = [...document.querySelectorAll<HTMLElement>('.mission-inbox [data-flip^="row:"]')].map((e) => e.dataset.flip); return keys.filter((k, i) => keys.indexOf(k) !== i); };

/** The Space's page with these sessions. `say`: the host's next state. `home`: all sessions. */
async function at([name, type, path]: (typeof ENGINES)[number], ws: W[] = windows, { width = 1280, jobs = [] as unknown[], late = 0, home = false } = {}) {
  if (!browsers.has(name)) browsers.set(name, type.launch({ executablePath: path }).then(withoutWorker));
  const ctx = await (await browsers.get(name)!).newContext({ hasTouch: width < 500, viewport: { width, height: 860 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const state = (windows: W[]) => ({ ...base, windows, jobs: null });
  await overHttp(page);
  await page.addInitScript(({ first, feed }) => {
    localStorage.setItem('ah.view', 'gui');
    // The lists under the Chiefs are on the page while the sidebar is away (beside it: inbox-page.test.ts).
    localStorage.setItem('ah.side', '0');
    const open = new Set<EventTarget>();
    let last: unknown = first;
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        const transcript = url.includes('/feed/');
        if (!transcript) open.add(this);
        setTimeout(() => {
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(new MessageEvent(transcript ? 'snapshot' : 'state', { data: JSON.stringify(transcript ? feed : last) }));
        }, 20);
      }
      close() { this.readyState = 2; open.delete(this); }
    }
    window.EventSource = Events as unknown as typeof EventSource;
    (window as any).hostSays = (s: unknown) => { last = s; for (const e of open) e.dispatchEvent(new MessageEvent('state', { data: JSON.stringify(s) })); };
  }, { first: state(ws), feed: { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, entries: [] } });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const file = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(file)) return route.fulfill({ path: file });
    const api = url.pathname;
    if (api.endsWith('/jobs') && late) await new Promise((r) => setTimeout(r, late));
    const json = api.endsWith('/queue') ? [] : api.endsWith('/state') ? state(ws) : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities') :
      api === '/api/prompts' ? [] : api.endsWith('/spaces') ? { ...fixture('spaces'), spaces: [{ ...fixture('spaces').spaces[0], name: 'Launch' }] } : api.endsWith('/jobs') ? { jobs } :
      api.startsWith('/api/search') ? { results: [], notes: [] } :
      { commits: [], prompts: [], snapshots: [], tasks: [], notes: [] };
    return route.fulfill({ json }).catch(() => {});
  });
  await page.goto('https://ah.test/');
  const toSpace = async () => {
    await page.locator('button.title-pick').click();
    await page.getByRole('menuitemradio', { name: /^Launch/ }).click();
  };
  if (!home) {
    await toSpace();
    await page.locator(CARD).first().waitFor();
    await field(page).waitFor();
  }
  await page.waitForTimeout(300);
  return { page, toSpace, say: (ws: W[]) => page.evaluate((s) => (window as any).hostSays(s), state(ws)), end: async () => (assert.deepEqual(errors, []), await ctx.close()) };
}

for (const engine of ENGINES) describe(engine[0], { concurrency: 3, skip: !engine[2] || !existsSync(engine[2]) ? `no ${engine[0]}` : false }, () => {
  for (const width of [1280, 393]) for (const pinned of [false, true]) test(`${width}: a Chief${pinned ? ', pinned,' : ''} stands once: its row, its box, its workers' line, and no group of its own`, async () => {
    const { page, end } = await at(engine, [{ ...chief, pinned }, ...workers, ...others], { width });
    assert.equal(await row(page).count(), 1);
    assert.equal(await page.locator('[data-flip="h:chiefs"], .mission-inbox .worker-chip').count(), 0, 'no Chiefs heading and no chips');
    const y = await tops(page);
    assert.ok(y['a.row'] < y['.composer'] && y['.composer'] < y['.team-disclosure'], JSON.stringify(y));
    assert.equal((await foot(page).innerText()).trim(), '3 workers · 1 working · 1 finished');
    assert.match(await row(page).innerText(), /Launch plan says so/);
    await foot(page).click();
    assert.deepEqual(await names(page, '.space-chiefs .team-rows'), workers.map((w) => w.title));
    assert.deepEqual(await names(page, '.inbox-lists'), others.map((w) => w.title));
    assert.deepEqual(await page.evaluate(TWICE), []);
    assert.equal(await page.locator('.inbox-lists').count(), 1, 'the lists are one place');
    await end();
  });

  test('a Chief of this Space that works in another folder has its card here too, with its workers', async () => {
    const { page, end } = await at(engine, [{ ...chief, space: 'Elsewhere' }, ...workers.map((w) => ({ ...w, space: 'Elsewhere' })), ...others]);
    assert.equal(await row(page).count(), 1);
    assert.equal((await foot(page).innerText()).trim(), '3 workers · 1 working · 1 finished');
    await end();
  });

  for (const width of [1280, 393]) test(`${width}: the box stays where it is, whatever comes or opens`, async () => {
    const { page, say, end } = await at(engine, windows, { width, jobs: [wake], late: 900 });
    const first = await tops(page);
    await page.locator('.wake-pill').waitFor();
    assert.deepEqual(await tops(page), first, 'what wakes it comes late, under all');
    const long = 'A line far longer than any row is wide, '.repeat(6);
    const step = async (what: string, ws: W[]) => {
      await say(ws);
      await page.waitForTimeout(350);
      assert.deepEqual(await tops(page), first, what);
    };
    await step('it says something long', [{ ...chief, reply: { ...chief.reply, text: long } }, ...windows.slice(1)]);
    await step('it works', [{ ...chief, status: 'busy', detail: long }, ...windows.slice(1)]);
    await step('its words wait in its box', [{ ...chief, queued: 2 }, ...windows.slice(1)]);
    await step('it asks', [asks(chief), ...windows.slice(1)]);
    await page.locator('[data-flip="h:waiting"]').waitFor();
    await step('a worker asks', [chief, asks(workers[0]), ...windows.slice(2)]);
    await step('another worker', [...windows, session(4, 'Footer', 'busy', under)]);
    await foot(page).click();
    await page.locator('.team-rows').waitFor();
    await page.waitForTimeout(350);
    assert.deepEqual(await tops(page), first, 'its workers open');
    await step('one of them ends', windows.filter((w) => w !== workers[1]));
    await end();
  });

  test('you type on in its box while the host tells news, and a request comes at once', async () => {
    const { page, say, end } = await at(engine);
    await field(page).click();
    await page.keyboard.type('half a wo');
    await field(page).evaluate((e) => ((window as any).was = e));
    await say([{ ...chief, pinned: true, status: 'busy' }, workers[0], ...others, session(5, 'New here', 'busy', under)]);
    await page.keyboard.type('rd');
    await say([chief, asks(workers[0]), ...others]);
    await page.locator('[data-flip="h:waiting"]').waitFor();
    // With one there, another waits while you choose from the lists. Writing isn't that.
    await page.keyboard.type('s');
    await say([chief, asks(workers[0]), asks(others[0]), others[1]]);
    await page.locator(`.need-open, .need-line`).filter({ hasText: others[0].title }).waitFor({ timeout: 2000 });
    await say(windows);
    await foot(page).click();
    await filterTo(page, 'Working');
    await filterTo(page, 'All');
    assert.equal(await field(page).inputValue(), 'half a words');
    assert.ok(await field(page).evaluate((e) => (window as any).was === e), 'the same box all along');
    await end();
  });

  test('with a request under the card the box stays too: as its workers open, by a press or a key, and as one joins while you type', async () => {
    const { page, say, end } = await at(engine, [chief, ...workers, asks(others[0]), others[1]]);
    await page.locator('.need-open').waitFor();
    const first = await tops(page);
    const still = async (what: string) => (await page.waitForTimeout(400), assert.deepEqual(await tops(page), first, what));
    await foot(page).click();
    await page.locator('.space-chiefs .team-rows').waitFor();
    await still('opened by a press');
    await foot(page).press('Enter');
    await page.locator('.space-chiefs .team-rows').waitFor({ state: 'detached' });
    await foot(page).press('Enter');
    await page.locator('.space-chiefs .team-rows').waitFor();
    await still('and by a key');
    await field(page).click();
    await page.keyboard.type('Look at', { delay: 40 });
    // Long enough after the last press that nothing counts it as your doing.
    await page.waitForTimeout(2500);
    await say([chief, ...workers, session(4, 'Footer', 'busy', under), asks(others[0]), others[1]]);
    await page.locator('.space-chiefs .team-rows .name', { hasText: 'Footer' }).waitFor();
    await still('one joins while you write');
    await end();
  });

  test('two Chiefs on a phone: you write to the second while a worker joins the first one’s open card, and your box stands still', async () => {
    const second = session(30, 'Newsletter', 'idle', { supervision: { role: 'chief', space: 'Launch' } });
    const more = Array.from({ length: 8 }, (_, i) => session(40 + i, `Other ${i}`, 'idle'));
    const { page, say, end } = await at(engine, [chief, ...workers, second, ...others, ...more], { width: 393 });
    await foot(page).click();
    await page.locator('.space-chiefs .team-rows').waitFor();
    const box = page.locator('.space-chiefs textarea').nth(1);
    await box.click();
    await page.keyboard.type('Hold the', { delay: 40 });
    await page.waitForTimeout(2500);
    const y = async () => Math.round((await box.boundingBox())!.y);
    const first = await y();
    await say([chief, ...workers, session(4, 'Footer', 'busy', under), second, ...others, ...more]);
    await page.locator('.space-chiefs .team-rows .name', { hasText: 'Footer' }).waitFor();
    await page.waitForTimeout(400);
    assert.equal(await y(), first);
    // Scrolled by you, it goes where you scroll it, and news brings nothing back.
    await page.locator('.mission-inbox').evaluate((e) => (e.scrollTop += 40));
    await say([{ ...chief, status: 'busy' }, ...workers, session(4, 'Footer', 'busy', under), second, ...others, ...more]);
    await page.waitForTimeout(400);
    assert.equal(await y(), first - 40);
    assert.equal(await box.inputValue(), 'Hold the');
    await end();
  });

  test('its row does what every row does: opens it, has its menu under a finger, is a link, and says what is new', async () => {
    const menu = async (page: Page) => {
      // Lists have it for a finger; a computer's sidebar has the row's menu.
      if (!(await page.evaluate(() => matchMedia('(pointer: coarse)').matches))) return ['', '', '', ''];
      await row(page).click({ button: 'right' });
      await page.getByRole('menuitem').first().waitFor();
      const says = await page.getByRole('menuitem').allInnerTexts();
      await page.keyboard.press('Escape');
      await page.getByRole('menuitem').first().waitFor({ state: 'detached' });
      return says;
    };
    const { page, toSpace, end } = await at(engine, windows, { width: 393, home: true });
    const says = await menu(page);
    const looks = () => row(page).evaluate((e) => [e.className, e.getAttribute('href'), !!e.closest('.swipe')]);
    const [listed, was] = [await looks(), await row(page).innerText()];
    await toSpace();
    await field(page).waitFor();
    assert.deepEqual(await menu(page), says);
    assert.ok(says.length > 3, says.join());
    assert.deepEqual(await looks(), listed);
    assert.equal((await row(page).innerText()).replace(/\s+/g, ' '), was.replace(/\s+/g, ' ').replace('Launch · launch-site · ', ''), "its Space's own page names neither the Space again nor the one folder all its rows are in");
    await row(page).click();
    await page.waitForURL((u) => u.hash.includes(chief.uid));
    await end();
  });

  test('its workers stay open or shut as you left them, here and in the Inbox', async () => {
    const { page, toSpace, end } = await at(engine);
    await foot(page).click();
    await page.locator('.space-chiefs .team-rows').waitFor();
    await page.locator('button.title-pick').click();
    await page.getByRole('menuitemradio', { name: /^All sessions/ }).click();
    await page.locator('.space-chiefs').waitFor({ state: 'detached' });
    await page.locator('.team-rows').waitFor();
    await page.locator('.team-disclosure').click();
    await toSpace();
    await foot(page).waitFor();
    assert.equal(await foot(page).getAttribute('aria-expanded'), 'false');
    await end();
  });

  test('a filter leaves the card where it is and picks from its workers', async () => {
    const { page, end } = await at(engine, [chief, ...workers, { ...others[0], queued: 1 }, others[1]]);
    const first = await tops(page);
    await filterTo(page, 'Working');
    assert.deepEqual(await names(page, '.space-chiefs .team-rows'), ['Pricing page']);
    assert.match(await page.locator('[data-flip="h:only"]').innerText(), /^Working\s*1$/);
    assert.equal((await tops(page))['.composer'], first['.composer']);
    await filterTo(page, 'Held up');
    assert.equal(await row(page).count(), 1);
    assert.equal(await page.locator('.space-chiefs .team-rows').count(), 0);
    assert.match(await page.locator('[data-flip="h:only"]').innerText(), /^Held up\s*1$/, 'the card is not counted');
    await end();
  });

  test('no workers, no line for them; two Chiefs, a card each, as you arranged them', async () => {
    const second = { ...session(30, 'Newsletter', 'idle', { supervision: { role: 'chief', space: 'Launch' } }), order: 1 };
    const { page, say, end } = await at(engine, [{ ...chief, order: 2 }, ...workers, second, ...others]);
    assert.deepEqual(await names(page, CARD), ['Newsletter', 'Launch plan']);
    assert.equal(await page.locator(CARD).count(), 2);
    assert.equal(await foot(page).count(), 1);
    assert.deepEqual(await page.locator('.space-chiefs textarea').evaluateAll((all) => all.map((e) => (e as HTMLTextAreaElement).placeholder)), ['Message Newsletter', 'Message Launch plan']);
    await say([{ ...chief, order: 2, pinned: true }, ...workers, second, ...others]);
    await page.waitForFunction(() => document.querySelector('.space-chiefs .name')!.textContent!.startsWith('Launch plan'));
    await end();
  });

  test('a Space whose last Chief ends keeps no empty card, and the row goes nowhere else meanwhile', async () => {
    const { page, say, end } = await at(engine);
    // Pointed at, the lists hold still: the card stays as it was, and its row doesn't come up in them.
    await row(page, others[0].title).hover();
    await say(windows.slice(1));
    await page.waitForTimeout(400);
    assert.equal(await page.locator(CARD).count(), 1);
    assert.equal(await page.locator('.inbox-lists a.row').filter({ hasText: chief.title }).count(), 0);
    await page.mouse.move(5, 5);
    await page.locator(CARD).waitFor({ state: 'detached', timeout: 6000 });
    assert.equal(await page.locator('.space-chiefs').isVisible(), false);
    await end();
  });

  test('the arrows walk its row, its workers’ line and its workers; Enter opens them with the page still', async () => {
    const { page, end } = await at(engine);
    await row(page).focus();
    await page.keyboard.press('ArrowDown');
    assert.ok(await foot(page).evaluate((e) => e === document.activeElement), 'on the line');
    const y = await tops(page);
    await page.keyboard.press('Enter');
    await page.locator('.space-chiefs .team-rows').waitFor();
    await page.waitForTimeout(350);
    assert.deepEqual(await tops(page), y);
    await page.keyboard.press('ArrowDown');
    assert.match((await page.evaluate(() => document.activeElement!.textContent))!, /^Pricing page/);
    await end();
  });

  test('a search finds it as any session, once', async () => {
    const { page, end } = await at(engine);
    await page.keyboard.press('/');
    await page.getByRole('searchbox').or(page.locator('.mission-inbox input[type="search"], .mission-inbox input')).first().fill('Launch plan');
    await page.locator('.search-lists').waitFor();
    await row(page).first().waitFor();
    assert.equal(await row(page).count(), 1);
    await end();
  });

  test('320 px, and letters twice as large: nothing is wider than the page; on a phone the words stand level with +', async () => {
    for (const large of [false, true]) {
      const { page, end } = await at(engine, windows, { width: 320 });
      if (large) await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
      await foot(page).click();
      await page.waitForTimeout(350);
      const over = await page.evaluate(() => [...document.querySelectorAll('.space-chiefs, .space-chiefs :is(.rows, .swipe, .composer, .team-disclosure, .session-entry-link)')].filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5).map((e) => e.className));
      assert.deepEqual(over, []);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      if (!large && (await page.evaluate(() => matchMedia('(pointer: coarse)').matches))) {
        const off = await page.evaluate(() => { const mid = (s: string) => { const r = document.querySelector(`.space-chiefs ${s}`)!.getBoundingClientRect(); return r.top + r.height / 2; }; return mid('textarea') - mid('.composer-add'); });
        assert.ok(Math.abs(off) <= 1, `${off} px off`);
      }
      await end();
    }
  });
  for (const width of [1440, 393]) test(`${width}: at home no heading over the Chiefs; the badge says it, and the cards keep a card's gap`, async () => {
    const pinned = session(40, 'Pinned note', 'idle', { pinned: true });
    const second = { ...session(30, 'Newsletter', 'idle', { supervision: { role: 'chief', space: 'Launch' } }), order: 1 };
    const { page, end } = await at(engine, [pinned, { ...chief, order: 2 }, ...workers, second, ...others], { width, home: true });
    await page.locator('.chiefs-group > .rows').first().waitFor();
    await page.waitForTimeout(300);
    assert.equal(await page.getByRole('heading', { name: /^Chiefs?$/ }).count(), 0, 'no Chiefs heading');
    assert.equal(await page.getByRole('group', { name: 'Chiefs' }).count(), 1, 'a screen reader hears the group');
    assert.deepEqual(await page.locator('.chiefs-group .chief-badge').allInnerTexts(), ['Chief', 'Chief']);
    assert.equal(await page.getByRole('heading', { name: 'Sessions' }).count(), 1, 'Sessions keeps its heading');
    const gaps = await page.evaluate(() => {
      const pinnedCard = document.querySelector('.inbox-col > .rows')!.getBoundingClientRect();
      const chiefCards = [...document.querySelectorAll('.chiefs-group > .rows')].map((e) => e.getBoundingClientRect());
      return [Math.round(chiefCards[0].top - pinnedCard.bottom), Math.round(chiefCards[1].top - chiefCards[0].bottom)];
    });
    assert.deepEqual(gaps, [12, 12], 'a card above and a card below, the same gap');
    await end();
  });

  test('only Chiefs, a pinned Chief, and the filter on: still no heading, the badge always there', async () => {
    const second = session(30, 'Newsletter', 'busy', { supervision: { role: 'chief', space: 'Launch' } });
    const only = await at(engine, [{ ...chief, status: 'busy' }, second], { width: 393, home: true });
    await only.page.locator('.chiefs-group > .rows').first().waitFor();
    assert.equal(await only.page.getByRole('heading', { name: /^Chiefs?$/ }).count(), 0);
    assert.equal(await only.page.getByRole('heading', { name: 'Sessions' }).count(), 0, 'no sessions, no Sessions heading');
    assert.deepEqual(await only.page.locator('.chiefs-group .chief-badge').allInnerTexts(), ['Chief', 'Chief']);
    await filterTo(only.page, 'Working');
    assert.equal(await only.page.getByRole('heading', { name: /^Chiefs?$/ }).count(), 0, 'the filter brings no heading back');
    assert.equal(await only.page.getByRole('group', { name: 'Chiefs' }).count(), 1);
    assert.deepEqual(await only.page.locator('.chiefs-group .chief-badge').allInnerTexts(), ['Chief', 'Chief']);
    await only.end();

    const pinnedChief = await at(engine, [{ ...chief, pinned: true }, ...others], { width: 393, home: true });
    await row(pinnedChief.page).waitFor();
    assert.equal(await pinnedChief.page.locator('.chiefs-group').count(), 0, 'a pinned Chief stands with what is pinned');
    assert.equal(await pinnedChief.page.getByRole('heading', { name: /^Chiefs?$/ }).count(), 0);
    assert.deepEqual(await pinnedChief.page.locator('.chief-badge').allInnerTexts(), ['Chief']);
    await pinnedChief.end();
  });

});
