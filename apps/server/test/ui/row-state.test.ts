// The end of a sidebar's row: what a session is doing there is either whole or not drawn, never cut
// by the row's buttons, and its title neither moves nor changes its width, nor shows under them. Every state, at the narrowest,
// the usual and a wide sidebar, under a pointer, with the keyboard in the row and with its menu open; and
// it's back when nobody is at the row, also when a click left the focus there.
// AH_UI_SHOTS=<dir> saves screenshots.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Locator } from 'playwright-core';
import { build } from 'vite';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const until = async (is: () => Promise<boolean>, what: string) => {
  for (let i = 0; i < 100; i++, await new Promise((r) => setTimeout(r, 20))) if (await is()) return;
  throw new Error(`never: ${what}`);
};

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (file: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', file + '.json'), 'utf8'));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p): p is string => !!p && existsSync(p));
const skip = executablePath ? false : 'no Chromium';
const SHOTS = process.env.AH_UI_SHOTS;
const now = Math.floor(Date.now() / 1000);
let browser: Browser;
let dist = '';

before(async () => {
  if (skip) return;
  dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : mkdtempSync(join(tmpdir(), 'ah-row-'));
  if (!process.env.AH_UI_DIST) await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  browser = withoutWorker(await chromium.launch({ executablePath }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

const waiting = { status: 'waiting', ask: { kind: 'question', text: 'Where should sessions live?', options: [{ key: '1', label: 'Postgres' }] } };
const away = (online: boolean) => ({ id: 'h2', name: 'Workshop machine', online, lastSeenAt: now });
const LONG = 'Move the payment retries to their own queue';
/** What each row says at its end. */
const rows: Record<string, object> = {
  'Welcome flow': waiting,
  [LONG]: waiting,
  'Working for a while': { status: 'busy', busySince: now - 4000, turnSince: now - 4000 },
  [`${LONG} today`]: { status: 'busy', busySince: now - 4000, turnSince: now - 4000 },
  'Just finished': { status: 'attention' },
  'On another machine': { status: 'busy', busySince: now - 70, turnSince: now - 70, runsOn: away(true) },
  'Out of reach': { status: 'idle', runsOn: away(false) },
  'Over its limit': { status: 'idle', limit: 'Session limit · resets 12am' },
  [`${LONG}, idle`]: { status: 'idle' },
  'סידור דף התשלומים והזיכויים מחדש': waiting,
};

/** The row's end as it's drawn: its title, its buttons, and what it says there. */
const look = (row: Locator) => row.evaluate((r) => {
  const box = (e: Element) => { const b = e.getBoundingClientRect(); return { left: b.left, right: b.right }; };
  const seen = (e: Element) => { const s = getComputedStyle(e); return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0 && e.getBoundingClientRect().width > 0; };
  const name = r.querySelector('.name')!;
  const says = [...r.querySelectorAll('.side-session > .side-text ~ *')].filter((e) => getComputedStyle(e).display !== 'none');
  return {
    title: box(name),
    buttons: [...r.querySelectorAll('.row-kill, .row-more')].filter(seen).map(box),
    drawn: says.filter(seen).map((e) => ({ what: e.className, text: (e as HTMLElement).innerText.trim(), ...box(e), cut: e.scrollWidth > e.clientWidth + 1 && !e.matches('.side-machine') })),
    // Out of sight is not out of the row's name: a screen reader still hears it.
    silent: says.filter((e) => getComputedStyle(e).visibility === 'hidden').length,
    ground: box(r),
  };
});

test('Tab, a press and a finger have only what they change styled again, however long the page', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const css = readdirSync(join(dist, 'assets')).filter((f) => f.endsWith('.css')).map((f) => readFileSync(join(dist, 'assets', f), 'utf8'));
  await page.setContent(`<!doctype html><html><head>${css.map((c) => `<style>${c}</style>`).join('')}</head><body><div class="side-row"><a class="side-session" href="#"><span class="side-text">One</span><span class="status-mark"></span></a><button class="row-more" aria-expanded="false">More</button></div>${'<div class="msg"><p>Words <code>x</code></p></div>'.repeat(1000)}</body></html>`);
  const cdp = await ctx.newCDPSession(page);
  /** How many elements the browser styled again for this. */
  const styled = async (change: () => void) => {
    const events: Array<{ name: string; args: { elementCount?: number } }> = [];
    const more = (e: { value: unknown[] }) => void events.push(...(e.value as typeof events));
    cdp.on('Tracing.dataCollected', more);
    const over = new Promise((r) => cdp.once('Tracing.tracingComplete', r));
    await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline'] } });
    await page.evaluate(change);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await cdp.send('Tracing.end');
    await over;
    cdp.off('Tracing.dataCollected', more);
    return events.filter((e) => e.name === 'UpdateLayoutTree').reduce((n, e) => n + (e.args.elementCount ?? 0), 0);
  };
  assert.ok((await styled(() => document.body.style.setProperty('font-size', '15px'))) > 3000, 'the count sees a change of everything');
  const counts = {
    'Tab was used': await styled(() => void (document.documentElement.dataset.tabbed = '')),
    'a press after it': await styled(() => void delete document.documentElement.dataset.tabbed),
    'a menu opens': await styled(() => document.querySelector('.row-more')!.setAttribute('aria-expanded', 'true')),
  };
  for (const [what, n] of Object.entries(counts)) assert.ok(n < 100, `${what}: ${n} elements styled again`);
  await ctx.close();
});

for (const [width, scheme] of [[224, 'dark'], [264, 'light'], [264, 'dark'], [420, 'light']] as const) {
  test(`a sidebar of ${width}, ${scheme}: a row's state is whole or not drawn, and its title doesn't move`, { skip, timeout: 60_000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const state = fixture('state');
    const one = state.windows[0];
    state.windows = Object.entries(rows).map(([title, more], i) => ({
      ...one, uid: `bbe9003${i}`, id: `@3${i}`, key: undefined, name: title, title, agent: 'claude', launch: 'claude', feed: 'claude', harnessId: `bbe9003${i}`,
      status: 'idle', limit: null, queued: 0, draft: null, supervision: null, pinned: false, ask: null, busySince: null, turnSince: null, activity: now - i, ...more,
    }));
    await overHttp(page);
    await page.addInitScript(({ state, scheme }) => {
      localStorage.setItem('ah.theme', scheme);
      class Events extends EventTarget {
        static CLOSED = 2;
        readyState = 1;
        constructor(url: string) {
          super();
          setTimeout(() => {
            this.dispatchEvent(new Event('open'));
            if (!url.includes('/feed/')) this.dispatchEvent(new MessageEvent('state', { data: JSON.stringify(state) }));
          }, 10);
        }
        close() { this.readyState = 2; }
      }
      window.EventSource = Events as unknown as typeof EventSource;
    }, { state, scheme });
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.host !== 'ah.test') return route.abort();
      const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
      if (existsSync(path)) return route.fulfill({ path });
      const api = url.pathname;
      return route.fulfill({ json: api.endsWith('/state') ? state : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
        : api.endsWith('/prompts') ? (api === '/api/prompts' ? [] : { prompts: [] }) : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {} });
    });
    await page.goto('https://ah.test/');
    await page.addStyleTag({ content: `.sidebar.sidebar { width: ${width}px !important; }` });
    await page.locator('.side-row').first().waitFor();

    const wrong: string[] = [];
    /** The end of the first row under the pointer, whose title is short. */
    let clean: string | undefined;
    for (const title of Object.keys(rows)) {
      const row = page.locator('.side-row').filter({ has: page.locator('.name').getByText(title, { exact: true }) });
      await page.mouse.move(900, 600);
      const rest = await look(row);
      assert.equal(rest.buttons.length, 0, `${title}: no buttons at rest`);
      if (!title.endsWith(', idle')) assert.ok(rest.drawn.length, `${title}: says what it's doing at rest`);
      const check = async (how: string, buttons: number) => {
        const l = await look(row);
        const say = (what: string) => wrong.push(`${title} (${how}): ${what}`);
        if (l.buttons.length !== buttons) say(`${l.buttons.length} buttons`);
        const from = Math.min(...l.buttons.map((b) => b.left));
        for (const d of l.drawn) {
          if (d.right > from + 0.5) say(`the buttons cut "${d.text || d.what}"`);
          if (d.cut) say(`"${d.text}" is cut`);
        }
        if (Math.abs(l.title.left - rest.title.left) > 0.5) say('the title moved');
        if (Math.abs(l.title.right - rest.title.right) > 0.5) say('the title changed its width');
        if (l.silent) say('its state is gone for a screen reader');
      };
      await row.hover();
      await check('pointer', 2);
      // The buttons and their ground look the same in every row: nothing shows through, before or behind them.
      // The band a line of text stands in: the row's rounded corners are smoothed a shade differently from row to row.
      await row.evaluate((r) => Promise.all(r.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => {}))));
      const box = (await row.boundingBox())!;
      const end = (await page.screenshot({ clip: { x: box.x + box.width - 64, y: box.y + 10, width: 64, height: box.height - 20 } })).toString('base64');
      if (end !== (clean ??= end)) wrong.push(`${title} (pointer): something shows under the buttons`);
      if (SHOTS && title === 'Welcome flow') await page.locator('.sidebar').screenshot({ path: join(SHOTS, `row-state-${width}-${scheme}.png`) });
      await page.mouse.move(900, 600);
      const back = async (when: string) => {
        const l = await look(row);
        if (l.buttons.length || String(l.drawn.map((d) => d.what)) !== String(rest.drawn.map((d) => d.what))) wrong.push(`${title}: its state isn't back ${when}`);
      };
      await back('when the pointer leaves');
      // Tab goes through the row: to its buttons, and into their menu.
      await row.locator('.side-session').focus();
      await page.keyboard.press('Tab');
      assert.equal(await row.locator('.row-kill').evaluate((e) => e === document.activeElement), true, `${title}: Tab reaches its buttons`);
      await check('keyboard', 2);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      const menu = page.locator('[role=menu]');
      await page.locator('[role=menu]:focus-within').waitFor();
      await check('its menu open', await row.evaluate((r) => (r.matches(':focus-within, :hover') ? 2 : 1)));
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached' });
      // A click leaves the focus in the row: with nobody pointing at it, its state is there.
      await row.locator('.side-session').click();
      assert.equal(await row.evaluate((r) => { (r.querySelector('.side-session') as HTMLElement).focus(); return r.matches(':focus-within'); }), true);
      await page.mouse.move(900, 600);
      await back('after a click, the pointer gone');
      await row.hover();
      await row.locator('.row-more').click();
      await page.locator('[role=menu]:focus-within').waitFor();
      await page.mouse.move(900, 600);
      await check('its menu open, the pointer gone', 1);
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached' });
      await until(() => row.evaluate((r) => r.matches(':focus-within')), 'the focus is back in the row');
      await back('after its menu closed with Escape, the pointer gone');
      await page.evaluate(() => { location.hash = ''; (document.activeElement as HTMLElement | null)?.blur(); });
    }
    assert.deepEqual(wrong, []);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}
