// A request's card (docs/spec/11-design-system.md DS-11): one neutral card in the Inbox, in a conversation and
// over the terminal, its command on a band from edge to edge, the accent only on its mark and its filled
// answer. Measured in a drawn page, on a phone and a desktop. AH_UI_SHOTS=<dir> saves pictures.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { build } from 'vite';
import { contrast } from '../../web/statusColors.ts';
import { readPixels } from './paint.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (file: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', file + '.json'), 'utf8'));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable']
  .find((p): p is string => !!p && existsSync(p));
const skip = executablePath ? false : 'no Chromium';
const SHOTS = process.env.AH_UI_SHOTS;

let browser: Browser;
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';

before(async () => {
  if (skip) return;
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), 'ah-request-card-'));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  browser = withoutWorker(await chromium.launch({ executablePath }));
});

after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

const palettes: Array<{ id: string; mode: 'light' | 'dark'; colors: Record<string, string> }> = JSON.parse(readFileSync(join(root, '../../packages/design/palettes.json'), 'utf8')).palettes;
const now = Math.floor(Date.now() / 1000);
const YES = [{ key: '1', label: 'Yes' }, { key: '2', label: "Yes, and don't ask again for ./keys commands" }, { key: '3', label: 'No, and tell Claude what to do differently (esc)' }];
const run = (command: string, about: string) => ({ kind: 'command', text: `Bash command\n\n  ${command}\n  ${about}\n\nDo you want to proceed?` });
const LONG = Array.from({ length: 12 }, (_, i) => `  ./keys/rotate.sh --step ${i + 1}`).join('\n').trim();
const ASKS = {
  approve: { ask: run('./keys/rotate.sh', 'Rotate the API signing keys'), detail: './keys/rotate.sh' },
  picker: { ask: { ...run('./keys/rotate.sh', 'Rotate the API signing keys'), options: YES }, detail: './keys/rotate.sh' },
  long: { ask: run(LONG, 'Rotate the API signing keys'), detail: LONG },
  question: { ask: { kind: 'choice', text: 'Where should sessions live?', questions: [{ question: 'Where should sessions live?', header: 'Store', multiSelect: false, options: [{ label: 'SQLite', description: 'One file beside the others' }, { label: 'Redis', description: 'Shared by every host' }] }] }, detail: undefined },
} as const;
type Kind = keyof typeof ASKS;

/** The page with one session that waits with `kind`, in its Inbox, its conversation or its terminal. */
async function open(theme: string, desktop: boolean, where: 'inbox' | 'gui' | 'terminal', kind: Kind) {
  const state = fixture('state');
  const session = { ...state.windows[0], agent: 'claude', launch: 'claude', feed: 'claude', status: 'waiting', answerable: true, askId: 'q1', ...ASKS[kind], uid: 'a1b2c3d4', harnessId: 'a1b2c3d4', id: '@1', name: 'keys', title: 'Rotate API keys', cwd: '/home/me/code/orbit-infra', project: 'orbit-infra', projectPath: '/home/me/code/orbit-infra', branch: 'main', worktree: false, activity: now - 660, createdAt: now - 4000, contentAt: now - 660 };
  Object.assign(state, { windows: [session], history: [], runs: [], decisions: [], notes: { cursor: 1, count: 0 } });
  const said = (seq: number, role: string, text: string) => ({ seq, id: String(seq), role, step: 'message', at: now - 700 + seq * 10, parts: [{ type: 'text', text }] });
  const feed = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, entries: [said(1, 'user', 'The signing keys are a year old. Please rotate them.'), said(2, 'assistant', 'The script makes a new pair and keeps the old one for a day, so nothing signed today breaks.')] };
  const palette = palettes.find((p) => p.id === theme);
  const ctx = await browser.newContext({ viewport: desktop ? { width: 1200, height: 760 } : { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: !desktop, hasTouch: !desktop, colorScheme: palette?.mode ?? (theme as 'light' | 'dark') });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  await page.addInitScript(({ state, feed, theme, palette, view }) => {
    localStorage.setItem('ah.view', view);
    localStorage.setItem('ah.theme', palette ? 'palette' : theme);
    if (palette) localStorage.setItem('ah.palette', JSON.stringify(palette));
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        const transcript = url.includes('/feed/');
        setTimeout(() => {
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(new MessageEvent(transcript ? 'snapshot' : 'state', { data: JSON.stringify(transcript ? feed : state) }));
        }, 30);
      }
      close() { this.readyState = 2; }
    }
    window.EventSource = Events as unknown as typeof EventSource;
  }, { state, feed, theme, palette, view: where === 'terminal' ? 'terminal' : 'gui' });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    const json = /\/(queue|projects|commands|files|chats|worktrees|complete|subscriptions)$/.test(api) || api === '/api/prompts' ? [] : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/state') ? state :
      api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities') :
      api === '/api/notes' ? { notes: [], cursor: 1, more: false } : api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/prompts') ? { prompts: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {};
    return route.fulfill({ json });
  });
  await page.goto(`https://ah.test/${where === 'inbox' ? '' : `#${session.uid}`}`);
  const card = page.locator({ inbox: '.card-needs', gui: '.gui .approval', terminal: '.ask-banner' }[where]);
  await card.waitFor();
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.timeline !== document.timeline || a.effect?.getComputedTiming().endTime === Infinity), null, { timeout: 5000 });
  // It's drawn before the page has made room for its floating header, then moves down: measured where it stays, a third of a second in one place.
  await card.evaluate((el) => new Promise<void>((stands) => {
    let last = '', since = performance.now();
    const look = () => {
      const { x, y, width, height } = el.getBoundingClientRect(), at = [x, y, width, height].join();
      if (at !== last) [last, since] = [at, performance.now()];
      if (performance.now() - since >= 330) stands();
      else requestAnimationFrame(look);
    };
    look();
  }));
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${where}-${kind}-${desktop ? 'desktop' : 'phone'}-${theme}.png`) });
  return { ctx, page, card };
}

const hex = (c: number[]) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
const inkOf = (at: Locator) => at.evaluate((el) => getComputedStyle(el).color.match(/\d+/g)!.slice(0, 3).map(Number)).then(hex);
/** The theme's own `--ask`, however the build wrote it (#fff). */
const cardTone = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ask').trim()).then((c) => (c.length === 4 ? c.replace(/[^#]/g, '$&$&') : c));
const size = async (at: Locator) => (await at.boundingBox())!;

const themes = process.env.AH_THEMES ? process.env.AH_THEMES.split(',') : ['dark', 'light', 'catppuccin-latte', 'solarized-light', 'everforest'];
for (const theme of themes) {
  test(`${theme}: the card is neutral, its command a band across it, its words read and Deny has an edge`, { skip, timeout: 60_000 }, async () => {
    for (const desktop of [false, true]) for (const where of ['inbox', 'gui', 'terminal'] as const) {
      const at = `${theme}, ${desktop ? 'desktop' : 'phone'}, ${where}`;
      const { ctx, page, card } = await open(theme, desktop, where, 'approve');
      const [box, band, deny] = [await size(card), await size(card.locator('.ask-band')), await size(card.getByRole('button', { name: 'Deny', exact: true }))];
      const approve = await size(card.getByRole('button', { name: 'Approve', exact: true }));
      const [ground, code, edge, under, line] = (await readPixels(page, [
        { x: box.x + box.width / 2, y: box.y + 5 }, { x: band.x + band.width - 5, y: band.y + 5 }, { x: deny.x + deny.width / 2, y: deny.y + 0.25 },
        { x: box.x - 4, y: box.y + box.height / 2 }, { x: box.x + box.width / 2, y: box.y + (where === 'inbox' ? -0.5 : 0.25) },
      ])).map(hex);
      assert.equal(ground, await cardTone(page), `${at}: the card's own ground`);
      assert.ok(contrast(code, ground) >= 1.14, `${at}: the band is ${contrast(code, ground).toFixed(2)}:1`);
      assert.ok(contrast(edge, ground) >= 2.95, `${at}: Deny's edge is ${contrast(edge, ground).toFixed(2)}:1`);
      // Off the page by its tone, or by a line where a conversation or a wide page is as light as it is.
      if (where === 'inbox' && !desktop) assert.ok(contrast(ground, under) >= 1.07, `${at}: the card is ${contrast(ground, under).toFixed(2)}:1`);
      else assert.ok(contrast(line, ground) >= 1.2 || contrast(line, under) >= 1.2, `${at}: its line is ${line} between ${under} and ${ground}`);
      assert.ok(Math.abs(band.x - box.x) <= 1 && Math.abs(band.x + band.width - box.x - box.width) <= 1, `${at}: the band goes from edge to edge (${band.x}+${band.width} in ${box.x}+${box.width})`);
      for (const [what, words, on] of [['heading', '.card-kind', ground], ['description', '.ask-desc', ground], ['command', '.ask-command', code], ['its $', '.ask-command .prompt', code], ['Deny', '.btn:not(.primary)', ground], ...(where === 'gui' ? [['More ways', '.ask-way-out', ground]] : []), ...(where === 'inbox' ? [['its place', '.card-from', ground], ['its time', '.card-age', ground]] : [])]) {
        const reads = contrast(await inkOf(card.locator(words).first()), on);
        assert.ok(reads >= 4.5, `${at}: ${what} is ${reads.toFixed(2)}:1`);
      }
      // One text edge: the command starts where the description does.
      const start = (s: string) => card.locator(s).first().evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().x; });
      assert.ok(Math.abs((await start('.ask-command')) - (await start('.ask-desc'))) <= 1, `${at}: one text edge`);
      if (desktop) assert.ok(approve.width < 160 && deny.width < 160 && deny.x - approve.x - approve.width <= 12, `${at}: compact and together (${approve.width}, ${deny.width})`);
      else assert.ok(Math.abs(approve.width - deny.width) <= 1 && approve.width + deny.width >= box.width - 48, `${at}: equally wide (${approve.width}, ${deny.width} in ${box.width})`);
      await ctx.close();
    }
  });
}

for (const [theme, kind] of [['dark', 'picker'], ['light', 'question'], ['dark', 'long']] as const) {
  test(`${theme}, ${kind}: the same card, one mark before what it asks`, { skip, timeout: 60_000 }, async () => {
    for (const desktop of [false, true]) for (const where of ['inbox', 'gui'] as const) {
      const at = `${kind}, ${desktop ? 'desktop' : 'phone'}, ${where}`;
      const { ctx, page, card } = await open(theme, desktop, where, kind);
      const box = await size(card);
      const [ground] = (await readPixels(page, [{ x: box.x + box.width / 2, y: box.y + 5 }])).map(hex);
      assert.equal(ground, await cardTone(page), at);
      const marks = await card.evaluate((el) => [...el.querySelectorAll('*')].filter((e) => getComputedStyle(e, '::before').content.startsWith('"?"')).map((e) => e.textContent!.trim()));
      if (kind === 'picker' && where === 'gui') {
        await card.getByRole('button', { name: 'More ways to answer' }).click();
        await page.getByText('Show terminal text').click();
        const [raw, outer] = [await size(card.locator('.ask-context')), await size(card)];
        assert.ok(Math.abs(raw.x - outer.x) <= 1 && Math.abs(raw.width - outer.width) <= 2, `${at}: the terminal's text is a band too (${raw.x}+${raw.width} in ${outer.x}+${outer.width})`);
      }
      if (kind === 'long') {
        // One text, on the band itself: no box of its own in it, and its $ is on its first line.
        const pre = card.locator('.ask-command');
        assert.deepEqual(await pre.evaluate((el) => { const s = getComputedStyle(el); return [s.borderTopWidth, s.padding, s.display, s.backgroundColor]; }), ['0px', '0px', 'block', 'rgba(0, 0, 0, 0)'], at);
        const band = await size(card.locator('.ask-band'));
        const all = await size(card.getByRole('button', { name: /^Show all/ }));
        assert.ok(all.y + all.height <= band.y + band.height, `${at}: "Show all" is on the band`);
      }
      assert.deepEqual(marks, [kind === 'question' ? 'Where should sessions live?' : 'Wants to run a command'], at);
      await ctx.close();
    }
  });
}
