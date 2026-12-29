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
import { overHttp } from './overHttp.ts';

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
  approve: { ask: run('./keys/rotate.sh', 'Rotate the API signing keys'), detail: '$ ./keys/rotate.sh' },
  picker: { ask: { ...run('./keys/rotate.sh', 'Rotate the API signing keys'), options: YES }, detail: '$ ./keys/rotate.sh' },
  long: { ask: run(LONG, 'Rotate the API signing keys'), detail: `$ ${LONG}` },
  // A row of it begins with Codex's mark: told by its hook, and where ah can't tell that all of it is there.
  marked: { ask: { kind: 'command', cut: false, text: 'Bash command\n  rm -rf ~/work\n  $ ls\n  Tidy up\nDo you want to proceed?', options: YES }, detail: '$ rm -rf ~/work\n$ ls' },
  markedPart: { ask: { kind: 'tool', cut: true, unseen: true, text: '(Part of this may be missing: read it in the terminal before you answer.)\nBash command\n  rm -rf ~/work\n  $ ls\nDo you want to proceed?', options: YES }, detail: null, answerable: false },
  // Only its end is on its screen: as that is drawn, and said whole once that's proven (server/wholeCommand.ts).
  part: { ask: { kind: 'tool', text: '(The beginning has scrolled off: read it in the terminal before you answer.)\n  --step 12\nDo you want to proceed?', cut: true, unseen: true, options: YES }, detail: null, answerable: false },
  whole: { ask: { ...run(LONG, 'Rotate the API signing keys'), cut: false, unseen: true, options: YES }, detail: `$ ${LONG}`, answerable: false },
  // The host sees all of it, or can't tell for a moment (its window has a new width, and it isn't drawn anew yet).
  claudePart: { ask: { kind: 'tool', text: '(Part of this may be missing: read it in the terminal before you answer.)\nBash command\n  ./keys/rotate.sh\n  Rotate the API signing keys\nDo you want to proceed?', cut: true, unseen: true, options: YES }, detail: null, answerable: false },
  claudeAll: { ask: { kind: 'tool', text: 'Bash command\n  ./keys/rotate.sh\n  Rotate the API signing keys\nDo you want to proceed?', cut: false, options: YES }, detail: null },
  codexPart: { agent: 'codex', launch: 'codex', ask: { kind: 'tool', text: '(Part of this may be missing: read it in the terminal before you answer.)\nWould you like to run the following command?\n\n  $ ./keys/rotate.sh', cut: true, unseen: true, options: YES }, detail: null, answerable: false },
  codexAll: { agent: 'codex', launch: 'codex', ask: { kind: 'tool', text: 'Would you like to run the following command?\n\n  $ ./keys/rotate.sh', cut: false, options: YES }, detail: null },
  // Its answers say more, the filled one too.
  described: { ask: { ...run('./keys/rotate.sh', 'Rotate the API signing keys'), options: [{ key: '1', label: 'Yes', description: 'The old pair works for a day' }, { key: '2', label: 'No', description: 'Nothing is made' }] }, detail: '$ ./keys/rotate.sh' },
  question: { ask: { kind: 'choice', text: 'Where should sessions live?', questions: [{ question: 'Where should sessions live?', header: 'Store', multiSelect: false, options: [{ label: 'SQLite (Recommended)', description: 'One file beside the others' }, { label: 'Redis', description: 'Shared by every host' }] }] }, detail: undefined },
} as const;
type Kind = keyof typeof ASKS;

/** The page with one session that waits with `kind`, in its Inbox, its conversation or its terminal. `both`: a computer with a mouse whose screen takes a finger too.
 *  `tones`: the part that works a palette's own tones out comes once that's settled, or fails to where it's false. */
async function open(theme: string, desktop: boolean, where: 'inbox' | 'gui' | 'terminal', kind: Kind, slow = 0, talk: 'long' | 'short' | 'none' = slow ? 'long' : 'short', both = false, tones?: Promise<boolean>) {
  const state = fixture('state');
  const session = { ...state.windows[0], agent: 'claude', launch: 'claude', feed: 'claude', status: 'waiting', answerable: true, askId: 'q1', ...ASKS[kind], uid: 'a1b2c3d4', harnessId: 'a1b2c3d4', id: '@1', name: 'keys', title: 'Rotate API keys', cwd: '/home/me/code/orbit-infra', project: 'orbit-infra', projectPath: '/home/me/code/orbit-infra', branch: 'main', worktree: false, activity: now - 660, createdAt: now - 4000, contentAt: now - 660 };
  Object.assign(state, { windows: [session], history: [], runs: [], decisions: [], notes: { cursor: 1, count: 0 } });
  const said = (seq: number, role: string, text: string) => ({ seq, id: String(seq), role, step: 'message', at: now - 700 + seq * 10, parts: [{ type: 'text', text }] });
  const long = talk === 'long' ? Array.from({ length: 24 }, (_, i) => said(i - 30, i % 2 ? 'assistant' : 'user', 'Enough words here to take a line or two, on a phone at least. '.repeat(3))) : [];
  const feed = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, entries: [...long, said(1, 'user', 'The signing keys are a year old. Please rotate them.'), said(2, 'assistant', 'The script makes a new pair and keeps the old one for a day, so nothing signed today breaks.')] };
  const palette = palettes.find((p) => p.id === theme);
  const ctx = await browser.newContext({ viewport: desktop ? { width: 1200, height: 760 } : { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: !desktop, hasTouch: !desktop || both, colorScheme: palette?.mode ?? (theme as 'light' | 'dark') });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const first = talk === 'none' ? { type: 'unavailable', reason: 'no-transcript' } : feed;
  await overHttp(page);
  await page.addInitScript(({ state, feed, theme, palette, view, slow }) => {
    localStorage.setItem('ah.view', view);
    localStorage.setItem('ah.theme', palette ? 'palette' : theme);
    if (palette) localStorage.setItem('ah.palette', JSON.stringify(palette));
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        const transcript = url.includes('/feed/');
        if (!transcript) (window as unknown as { hear: (next: unknown) => void }).hear = (next) => this.dispatchEvent(new MessageEvent('state', { data: JSON.stringify(next) }));
        setTimeout(() => {
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(new MessageEvent(transcript ? feed.type : 'state', { data: JSON.stringify(transcript ? feed : state) }));
        }, transcript && slow ? slow : 30);
      }
      close() { this.readyState = 2; }
    }
    window.EventSource = Events as unknown as typeof EventSource;
  }, { state, feed: first, theme, palette, view: where === 'terminal' ? 'terminal' : 'gui', slow });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (tones && /\/fittedTones-[^/]*\.js$/.test(path) && !(await tones)) return route.abort();
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    const json = /\/(queue|projects|commands|files|chats|worktrees|complete|subscriptions)$/.test(api) || api === '/api/prompts' ? [] : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/state') ? state :
      api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities') :
      api === '/api/notes' ? { notes: [], cursor: 1, more: false } : api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/prompts') ? { prompts: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {};
    return route.fulfill({ json });
  });
  await page.goto(`https://ah.test/${where === 'inbox' ? '' : `#${session.uid}`}`);
  const card = page.locator({ inbox: REQUEST, gui: '.gui .approval', terminal: '.ask-banner' }[where]);
  await card.waitFor();
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.timeline !== document.timeline || a.effect?.getComputedTiming().endTime === Infinity), null, { timeout: 5000 });
  // In a conversation the card is drawn at once, under the line that says it's loading, and goes under the messages as they come.
  if (where === 'gui' && !slow) await page.locator('.gui .gui-feed .msg.agent').waitFor();
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${where}-${kind}-${desktop ? 'desktop' : 'phone'}-${theme}.png`) });
  /** The same request, as the host has more of it in sight or less: under the same id (server/sessions.ts readRequest); `id`: another one. */
  const becomes = (next: Kind, id?: number) => page.evaluate((next) => (window as unknown as { hear: (next: unknown) => void }).hear(next), { ...state, windows: [{ ...session, ...ASKS[next], ...(id === undefined ? {} : { askId: `q${id}`, lastAskAt: now + id }) }] });
  return { ctx, page, card, becomes };
}

/** In the Inbox, where a decision stands open as well. */
const REQUEST = '.card-needs:not(.card-decision)';
const hex = (c: number[]) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
/** The color its words have, as the screen shows it: a mix is said as `color(srgb …)`, so it's painted to be read. */
const inkOf = (at: Locator) => at.evaluate((el) => {
  const paint = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')!;
  paint.fillStyle = getComputedStyle(el).color;
  paint.fillRect(0, 0, 1, 1);
  return [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3);
}).then(hex);
/** The tone a card has wherever it stands, however the build wrote it (#fff): the theme's own `--ask`. */
async function cardTone(page: Page) {
  const tone = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ask').trim());
  return tone.length === 4 ? tone.replace(/[^#]/g, '$&$&') : tone;
}
const size = async (at: Locator) => (await at.boundingBox())!;
/** A request that just came takes no press for a moment (askGuard.ts): once this one does. */
const takesPress = async (at: Locator) => {
  await at.scrollIntoViewIfNeeded();
  await at.page().waitForFunction((el) => {
    const { x, y, width, height } = el!.getBoundingClientRect();
    return el!.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  }, await at.elementHandle());
};

const themes = process.env.AH_THEMES ? process.env.AH_THEMES.split(',') : ['dark', 'light', 'catppuccin-latte', 'solarized-light', 'everforest'];
for (const theme of themes) {
  test(`${theme}: the card is neutral, its command a band across it, its words read, Deny has an edge, in dark a fill besides, and Approve’s own color an edge as clear`, { skip, timeout: 60_000 }, async () => {
    for (const desktop of [false, true]) for (const where of ['inbox', 'gui', 'terminal'] as const) {
      const at = `${theme}, ${desktop ? 'desktop' : 'phone'}, ${where}`;
      const { ctx, page, card } = await open(theme, desktop, where, 'approve');
      const tone = await cardTone(page);
      const [box, band, deny] = [await size(card), await size(card.locator('.ask-band')), await size(card.getByRole('button', { name: 'Deny', exact: true }))];
      const yes = card.getByRole('button', { name: 'Approve', exact: true });
      const approve = await size(yes);
      // In the Inbox the line is round its group, which has 6 px over its first row.
      const around = where === 'inbox' ? await size(page.locator('.mission-inbox .requests')) : box;
      const [ground, code, edge, fill, under, line, leadEdge, lead] = (await readPixels(page, [
        { x: box.x + box.width / 2, y: box.y + 5 }, { x: band.x + band.width - 5, y: band.y + 5 }, { x: deny.x + deny.width / 2, y: deny.y + 0.25 },
        { x: deny.x + 8, y: deny.y + deny.height / 2 },
        { x: box.x - 4, y: box.y + box.height / 2 }, { x: box.x + box.width / 2, y: around.y + (where === 'inbox' ? -0.5 : 0.25) },
        { x: approve.x + approve.width / 2, y: approve.y + 0.25 }, { x: approve.x + 8, y: approve.y + approve.height / 2 },
      ])).map(hex);
      assert.equal(ground, tone, `${at}: the card's own ground`);
      assert.ok(contrast(code, ground) >= 1.14, `${at}: the band is ${contrast(code, ground).toFixed(2)}:1`);
      assert.ok(contrast(edge, ground) >= 3, `${at}: Deny's edge is ${contrast(edge, ground).toFixed(2)}:1`);
      // On a light card it's the card's own color: grey there looked like one you can't press.
      if (contrast(ground, '#000000') > 10) assert.equal(fill, ground, `${at}: Deny's fill`);
      else assert.ok(contrast(fill, ground) >= 1.15, `${at}: Deny's fill is ${contrast(fill, ground).toFixed(2)}:1`);
      assert.ok(contrast(leadEdge, ground) >= 3, `${at}: Approve's edge is ${contrast(leadEdge, ground).toFixed(2)}:1`);
      // Off the page by its tone, or by a line where a conversation or a wide page is as light as it is.
      if (where === 'inbox' && !desktop) assert.ok(contrast(ground, under) >= 1.07, `${at}: the card is ${contrast(ground, under).toFixed(2)}:1`);
      else assert.ok(contrast(line, ground) >= 1.2 || contrast(line, under) >= 1.2, `${at}: its line is ${line} between ${under} and ${ground}`);
      // In the Inbox it's a block of its own: on the title's edge, and on a phone as wide as the answers.
      const [from, to] = [where !== 'inbox' ? box.x : (await size(desktop ? card.locator('.card-title') : yes)).x, box.x + box.width - (where !== 'inbox' ? 0 : desktop ? 16 : 12)];
      assert.ok(Math.abs(band.x - from) <= 1 && Math.abs(band.x + band.width - to) <= 1, `${at}: the band goes from edge to edge (${band.x}+${band.width} in ${box.x}+${box.width})`);
      for (const [what, words, on] of [['heading', '.card-kind', ground], ['description', '.ask-desc', ground], ['command', '.ask-command', code], ['its $', '.ask-command .prompt', code], ['Deny', '.btn:not(.primary)', fill], ['Approve', '.btn.primary', lead], ...(where === 'gui' ? [['More ways', '.ask-way-out', ground]] : []), ...(where === 'inbox' ? [['its place', '.card-from', ground], ['its time', '.card-age', ground]] : [])]) {
        const reads = contrast(await inkOf(card.locator(words).first()), on);
        assert.ok(reads >= 4.5, `${at}: ${what} is ${reads.toFixed(2)}:1`);
      }
      // One text edge: the command starts where the description does, and in the Inbox the description where the title does.
      const start = (s: string) => card.locator(s).first().evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().x; });
      assert.ok(Math.abs((await start(where === 'inbox' ? '.card-title' : '.ask-command')) - (await start('.ask-desc'))) <= 1, `${at}: one text edge`);
      assert.ok(Math.abs(approve.width - deny.width) <= 1 && Math.abs(deny.x - approve.x - approve.width - 8) <= 1, `${at}: equally wide, beside each other (${approve.width}, ${deny.width})`);
      const both = deny.x + deny.width - approve.x;
      assert.ok(desktop ? Math.abs(both - 480) <= 1 : both >= box.width - 48, `${at}: ${both} px for the two, in ${box.width}`);
      await ctx.close();
    }
  });
}

for (const [theme, kind] of [['dark', 'picker'], ['light', 'question'], ['dark', 'long']] as const) {
  test(`${theme}, ${kind}: the same card, one mark before what it asks`, { skip, timeout: 60_000 }, async () => {
    for (const desktop of [false, true]) for (const where of ['inbox', 'gui'] as const) {
      const at = `${kind}, ${desktop ? 'desktop' : 'phone'}, ${where}`;
      const { ctx, page, card } = await open(theme, desktop, where, kind);
      const tone = await cardTone(page);
      const box = await size(card);
      const [ground] = (await readPixels(page, [{ x: box.x + box.width / 2, y: box.y + 5 }])).map(hex);
      assert.equal(ground, tone, at);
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
      // In the Inbox the agent's own sign stands there.
      assert.deepEqual(marks, where === 'inbox' ? [] : [kind === 'question' ? 'Where should sessions live?' : 'Wants to run a command'], at);
      await ctx.close();
    }
  });
}

test('a computer whose screen takes a finger too: as one comes down, no answer moves, nor does a line of the conversation break elsewhere', { skip, timeout: 60_000 }, async () => {
  for (const where of ['inbox', 'gui', 'terminal'] as const) for (const kind of ['long', 'part', 'question'] as const) {
    if (where === 'terminal' && kind === 'question') continue;
    const at = `${kind}, ${where}`;
    const { ctx, page, card } = await open('dark', true, where, kind, 0, 'short', true);
    const touched = (is: boolean) => page.waitForFunction((is) => document.documentElement.hasAttribute('data-touch') === is, is);
    const places = () => page.evaluate(() => [...document.querySelectorAll('.gui .gui-feed, .gui .msg.agent p, :is(.card-needs, .approval, .ask-banner) :is(.btn:not(.ghost), .ask-option, .ask-row)')].map((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return `${el.className || el.tagName} ${[x, y, width, height].map(Math.round).join(' ')}`;
    }));
    await page.mouse.move(600, 20);
    await page.mouse.move(610, 24);
    await touched(false);
    const mouse = await places();
    assert.ok(mouse.length > (where === 'gui' ? 3 : 1), `${at}: ${mouse.join(', ')}`);
    const { x, y } = await size(card);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + 3, y: y + 3 }] });
    await touched(true);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.deepEqual(await places(), mouse, at);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await ctx.close();
  }
});

// The owner's pick for this card: equal buttons. Measured where a pane is wide and where it's narrow.
for (const theme of [...themes, 'solarized-dark', 'one-dark', 'gruvbox-light']) {
  test(`${theme}: an answer's words, and what says more under them, read at rest, with the mouse over it and pressed`, { skip, timeout: 60_000 }, async () => {
    for (const where of ['inbox', 'gui', 'terminal'] as const) for (const kind of ['question', 'described'] as const) {
      // Over a terminal a mouse answers a question in the terminal itself.
      if (where === 'terminal' && kind === 'question') continue;
      const { ctx, page, card } = await open(theme, true, where, kind);
      const answers = card.locator('.ask-option, .ask-row:not(.ask-other)');
      assert.equal(await answers.count(), 2);
      for (const i of [0, 1]) {
        const answer = answers.nth(i), box = await size(answer);
        for (const state of ['at rest', 'pointed at', 'pressed'] as const) {
          if (state === 'at rest') await page.mouse.move(2, 2);
          else await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          if (state === 'pressed') await page.mouse.down();
          await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.timeline !== document.timeline || a.effect?.getComputedTiming().endTime === Infinity));
          const [fill] = (await readPixels(page, [{ x: box.x + 5, y: box.y + box.height / 2 }])).map(hex);
          for (const words of ['.ask-label', '.ask-desc']) {
            const reads = contrast(await inkOf(answer.locator(words)), fill);
            assert.ok(reads >= (state === 'pressed' ? 4 : 4.5), `${theme}, ${where}, ${kind}, answer ${i + 1} ${state}: ${words} is ${reads.toFixed(2)}:1 on ${fill}`);
          }
        }
        // Let go beside it: nothing is answered.
        await page.mouse.move(2, 2);
        await page.mouse.up();
      }
      await ctx.close();
    }
  });
}

for (const theme of [...themes, 'solarized-dark', 'one-dark', 'gruvbox-light']) {
  test(`${theme}: Approve and Deny read with the mouse over them and held down, by a mouse, a key or a finger, and stay as large as they are`, { skip, timeout: 60_000 }, async () => {
    for (const where of ['inbox', 'gui', 'terminal'] as const) for (const by of ['mouse', 'Space', 'finger'] as const) {
      const { ctx, page, card } = await open(theme, by !== 'finger', where, 'approve');
      for (const name of ['Approve', 'Deny']) {
        const at = `${theme}, ${where}, ${name}, ${by}`, it = card.getByRole('button', { name, exact: true });
        await takesPress(it);
        const box = await size(it), middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        const seen = async () => {
          await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.timeline !== document.timeline || a.effect?.getComputedTiming().endTime === Infinity));
          const fill = hex((await readPixels(page, [{ x: box.x + 8, y: middle.y }]))[0]!);
          return { fill, reads: contrast(await inkOf(it), fill), dim: await it.evaluate((el) => getComputedStyle(el).opacity), box: await size(it) };
        };
        const picture = async (state: string) => {
          if (SHOTS) await page.screenshot({ path: join(SHOTS, `held-${where}-${name}-${by}-${state}-${theme}.png`), clip: await size(card) });
        };
        const rest = await seen(), cdp = await ctx.newCDPSession(page);
        await picture('rest');
        assert.ok(rest.reads >= 4.5, `${at}: ${rest.reads.toFixed(2)}:1 at rest`);
        if (by === 'mouse') {
          await page.mouse.move(middle.x, middle.y);
          const over = await seen();
          assert.ok(over.reads >= 4.5, `${at}: ${over.reads.toFixed(2)}:1 with it over it, on ${over.fill}`);
          assert.notEqual(over.fill, rest.fill, at);
          await page.mouse.down();
        } else if (by === 'Space') {
          await it.focus();
          await page.keyboard.down('Space');
        } else {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [middle] });
          // On a screen it's :active too. A finger sent this way makes nothing so, not on an empty page either: it's told.
          await it.evaluate((el) => el.setAttribute('data-here', ''));
          for (const on of ['DOM.enable', 'CSS.enable'] as const) await cdp.send(on);
          const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: (await cdp.send('DOM.getDocument')).root.nodeId, selector: '[data-here]' });
          await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['active'] });
        }
        const held = await seen();
        await picture('held');
        assert.notEqual(held.fill, rest.fill, `${at}: held down, it's seen`);
        assert.ok(held.reads >= 4, `${at}: ${held.reads.toFixed(2)}:1 held down, on ${held.fill}`);
        assert.deepEqual([held.box, held.dim], [rest.box, '1'], `${at}: neither smaller nor fainter`);
        // Let go of without pressing: nothing is answered.
        if (by === 'mouse') {
          await page.mouse.move(2, 2);
          await page.mouse.up();
        } else if (by === 'Space') {
          await it.evaluate((el) => (el as HTMLElement).blur());
          await page.keyboard.up('Space');
        } else {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
          await it.evaluate((el) => el.removeAttribute('data-here'));
        }
        await cdp.detach();
      }
      await ctx.close();
    }
  });
}

for (const theme of ['nord', 'solarized-light']) for (const come of [true, false]) {
  test(`${theme}, worn for the first time: ${come ? 'until its own tones are there' : 'its own tones never come'}, Approve has its accent all over, and none of ah's pink`, { skip, timeout: 60_000 }, async () => {
    const accent = palettes.find((p) => p.id === theme)!.colors.accent!.toLowerCase();
    for (const where of ['inbox', 'gui'] as const) {
      let settle!: (come: boolean) => void;
      const tones = new Promise<boolean>((done) => (settle = done));
      if (!come) settle(false);
      const asked = { times: 0 };
      const { ctx, page, card } = await open(theme, true, where, 'approve', 0, 'short', false, { then: (...a: Parameters<typeof tones.then>) => (asked.times++, tones.then(...a)) } as Promise<boolean>);
      // One that can't be had: the page loads once more for it (web/newBuild.ts), and the card to press is that one's.
      if (!come) await page.waitForFunction(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type === 'reload').then(() => card.waitFor());
      const it = card.getByRole('button', { name: 'Approve', exact: true });
      await takesPress(it);
      const box = await size(it), y = box.y + box.height / 2;
      const colors = async () => {
        await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.timeline !== document.timeline || a.effect?.getComputedTiming().endTime === Infinity));
        return (await readPixels(page, [{ x: box.x, y }, { x: box.x + 8, y }])).map(hex);
      };
      assert.ok(asked.times > 0, 'the part with its tones was asked for');
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `first-${where}-${come ? 'late' : 'never'}-${theme}.png`), clip: await size(card) });
      assert.deepEqual(await colors(), [accent, accent], `${where}: its edge and its fill`);
      await page.mouse.move(box.x + box.width / 2, y);
      await page.mouse.down();
      assert.deepEqual(await colors(), [accent, accent], `${where}: held down`);
      if (come) {
        settle(true);
        await page.waitForFunction((accent) => !['', accent].includes(getComputedStyle(document.documentElement).getPropertyValue('--accent-press').trim().toLowerCase()), accent);
        assert.notEqual((await colors())[1], accent, `${where}: with its tones, held down is seen`);
      }
      await page.mouse.move(2, 2);
      await page.mouse.up();
      await ctx.close();
    }
  });
}

for (const theme of ['light', 'dark', 'nord']) {
  test(`${theme}: Approve and Deny reached by keyboard, then Approve pressed: the ring stands off the button's own edge`, { skip, timeout: 60_000 }, async () => {
    for (const where of ['inbox', 'gui', 'terminal'] as const) {
      const { ctx, page, card } = await open(theme, true, where, 'approve');
      const button = (name: string) => card.getByRole('button', { name, exact: true });
      // Tab from the answer before it or, where it's the first, back from the one after.
      await button('Deny').focus();
      for (const [name, key] of [['Approve', 'Shift+Tab'], ['Deny', 'Tab'], ['Approve', 'Shift+Tab'], ['Approve', 'Space']] as const) {
        const at = `${theme}, ${where}, ${name}, ${key}`, pressed = key === 'Space', it = button(name);
        if (pressed) await page.keyboard.down(key);
        else await page.keyboard.press(key);
        assert.deepEqual(await it.evaluate((el) => [el === document.activeElement, el.matches(':active')]), [true, pressed], `${at}: [the keyboard is on it, held down], on ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 90))}`);
        await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.timeline !== document.timeline || a.effect?.getComputedTiming().endTime === Infinity));
        const box = await size(it), y = box.y + box.height / 2;
        const [ring, between, line] = (await readPixels(page, [-3, -1.25, 0].map((dx) => ({ x: box.x + dx, y })))).map(hex);
        const seen = JSON.stringify({ ring, between, line });
        assert.ok(contrast(ring, between) >= 4.5, `${at}: the ring reads on the card, ${seen}`);
        // (Never the one against the other: they don't touch, and a light accent's edge may be nearly as light as the ring.)
        assert.ok(contrast(line, between) >= 3, `${at}: the card is between the ring and the edge, ${seen}`);
        if (SHOTS) {
          const b = await size(card), as = `ring-${where}-${name}-${key}-${theme}`;
          await page.screenshot({ path: join(SHOTS, `${as}.png`), clip: { x: b.x - 8, y: b.y - 8, width: Math.min(b.width, 640) + 16, height: b.height + 16 } });
          await page.screenshot({ path: join(SHOTS, `${as}-near.png`), clip: { x: box.x - 8, y: box.y - 8, width: 60, height: 40 } });
        }
      }
      await ctx.close();
    }
  });
}

for (const theme of ['light', 'dark']) {
  test(`${theme}: every answer is as wide as the others, its words and its key on the same lines; only the fill says which is first`, { skip, timeout: 60_000 }, async () => {
    for (const [width, desktop] of [[1200, true], [340, true], [390, false]] as const) for (const where of ['inbox', 'gui', 'terminal'] as const) for (const kind of ['picker', 'question', 'approve'] as const) {
      // Over a terminal a mouse answers a question in the terminal itself.
      if (where === 'terminal' && kind === 'question') continue;
      const at = `${theme}, ${width}, ${where}, ${kind}`;
      const { ctx, card } = await open(theme, desktop, where, kind);
      // A pane beside another one: the wide page's layout, in little room.
      if (desktop && width < 480) await card.evaluate((el, w) => Object.assign((el as HTMLElement).style, { boxSizing: 'border-box', width: `${w}px` }), width);
      const answers = await card.locator(kind === 'approve' ? ':is(.actions, .card-foot) > .btn' : '.ask-option, .ask-row').evaluateAll((all) => all.map((el) => {
        const box = el.getBoundingClientRect(), words = document.createRange();
        const label = el.querySelector('.ask-label');
        words.selectNodeContents(label ?? el);
        return { x: box.x, y: box.y, width: box.width, words: words.getBoundingClientRect().x, key: el.querySelector('kbd')?.getBoundingClientRect().right ?? null, own: el.matches('.ask-other'), fill: getComputedStyle(el).backgroundColor };
      }));
      assert.ok(answers.length >= 2, `${at}: ${answers.length} answers`);
      const [first, ...rest] = answers;
      for (const [i, a] of rest.entries()) {
        assert.ok(Math.abs(a.width - first.width) <= 1, `${at}: answer ${i + 2} is ${a.width} wide, the first ${first.width}`);
        if (kind === 'approve') {
          assert.ok(Math.abs(a.y - first.y) <= 1, `${at}: beside each other`);
          continue;
        }
        assert.ok(Math.abs(a.x - first.x) <= 1, `${at}: answer ${i + 2} starts at ${a.x}, the first at ${first.x}`);
        // "Something else…" has its key in its own button.
        if (!a.own) assert.ok(Math.abs(a.words - first.words) <= 1 && Math.abs(a.key! - first.key!) <= 1, `${at}: answer ${i + 2}'s words start at ${a.words} and its key ends at ${a.key}, the first's at ${first.words} and ${first.key}`);
      }
      if (kind !== 'approve') assert.ok(Math.abs(first.words - first.x - 16) <= 1, `${at}: its words start ${first.words - first.x} in`);
      assert.equal(new Set(answers.map((a) => a.fill)).size, kind === 'question' ? 1 : 2, `${at}: ${kind === 'question' ? 'none' : 'only the first'} is filled`);
      await ctx.close();
    }
  });
}

for (const desktop of [false, true]) for (const talk of ['long', 'short', 'none'] as const) {
  const comes = { long: 'as its messages come', short: 'as its few messages come', none: "as it's said there are none yet" }[talk];
  test(`${desktop ? 'desktop' : 'phone'}: a request drawn before its conversation has come stays where it is ${comes}`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, card } = await open('dark', desktop, 'gui', 'picker', 1500, talk);
    await card.waitFor();
    // Said after a moment, not at once: the conversation is still on its way.
    await page.locator('.gui .gui-empty', { hasText: 'Connecting' }).waitFor();
    // Where it is in every frame from here on.
    await card.evaluate((el) => {
      const seen: string[] = ((window as unknown as { seen: string[] }).seen = []);
      const look = () => {
        const r = el.getBoundingClientRect();
        const now = `${Math.round(r.top)}, ${Math.round(r.height)} high`;
        if (el.isConnected && seen.at(-1) !== now) seen.push(now);
        requestAnimationFrame(look);
      };
      look();
    });
    await page.locator('.gui .gui-empty', { hasText: 'Connecting' }).waitFor({ state: 'detached' });
    if (talk === 'none') await page.locator('.gui .gui-empty').waitFor();
    else await page.locator('.gui .gui-feed .msg.agent').first().waitFor();
    await page.waitForTimeout(500);
    assert.equal(await card.evaluate((el) => el.isConnected), true);
    const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
    assert.equal(seen.length, 1, `it stood at ${seen.join(', then at ')}`);
    await ctx.close();
  });
}

for (const desktop of [false, true]) test(`${desktop ? 'desktop' : 'phone'}: a command with a row that begins with "$ " stands whole in its band`, { skip, timeout: 60_000 }, async () => {
  for (const kind of ['marked', 'markedPart'] as const) for (const where of ['inbox', 'gui'] as const) {
    const { ctx, page } = await open('light', desktop, where, kind);
    const card = page.locator(where === 'inbox' ? REQUEST : '.gui .approval');
    assert.match((await card.locator('.ask-command').first().innerText()).trim(), /^\$ rm -rf ~\/work\n\$ ls$/, `${kind}, ${where}`);
    assert.equal(await card.locator('.ask-desc', { hasText: 'rm -rf' }).count(), 0, `${kind}, ${where}: no part of it is words about it`);
    await ctx.close();
  }
});

for (const desktop of [false, true]) test(`${desktop ? 'desktop' : 'phone'}: a command said whole says nothing is missing, and all its answers are there; one seen in part says so`, { skip, timeout: 60_000 }, async () => {
  for (const [kind, notes] of [['part', 1], ['whole', 0]] as const) for (const where of ['inbox', 'gui'] as const) {
    const { ctx, page } = await open('light', desktop, where, kind);
    const card = page.locator(where === 'inbox' ? REQUEST : '.gui .approval');
    await card.locator('.ask-option').nth(2).waitFor();
    assert.equal(await card.locator('.ask-cut').count(), notes, `${kind}, ${where}`);
    assert.match(await card.locator('.ask-command').first().innerText(), kind === 'whole' ? /--step 1\n/ : /--step 12/);
    await ctx.close();
  }
});

for (const desktop of [false, true]) test(`${desktop ? 'desktop' : 'phone'}: folded over the terminal as its whole command is found, or lost again, a request comes back with what is so by then`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, card, becomes } = await open('light', desktop, 'terminal', 'part');
  const says = async (what: string, notes: number, command: RegExp) => {
    await card.locator('.ask-option').nth(2).waitFor();
    assert.equal(await card.locator('.ask-cut:visible').count(), notes, what);
    assert.match((await card.locator('.ask-command').first().textContent())!, command, what);
  };
  await says('in part', 1, /^\W*--step 12$/);
  for (const [next, notes, command] of [['whole', 0, /--step 1\n[^]*--step 12$/], ['part', 1, /^\W*--step 12$/]] as const) {
    await card.getByRole('button', { name: 'Fold this card' }).click();
    await page.locator('.ask-folded').waitFor();
    await becomes(next);
    await page.waitForTimeout(400);
    assert.ok(await page.locator('.ask-folded').isVisible() && !(await card.isVisible()), `${next}: it stays folded`);
    await page.getByRole('button', { name: 'Answer', exact: true }).click();
    await says(`${next}, as it comes back`, notes, command);
  }
  // Open all along, too.
  await becomes('whole');
  await card.locator('.ask-cut').waitFor({ state: 'hidden' });
  await says('whole, never folded', 0, /--step 1\n[^]*--step 12$/);
  await ctx.close();
});

for (const agent of ['claude', 'codex'] as const) for (const way of ['comes', 'goes'] as const) test(`${agent}: the note that part may be missing ${way} without moving an answer, in the Inbox, the conversation and over the terminal`, { skip, timeout: 60_000 }, async () => {
  const wrong: string[] = [];
  await Promise.all(([[true, null], [false, null], [false, { width: 844, height: 390 }]] as const).map(async ([desktop, size]) => {
    for (const where of ['inbox', 'gui', 'terminal'] as const) {
      const [from, to] = way === 'comes' ? ['All', 'Part'] as const : ['Part', 'All'] as const;
      const { ctx, page, card, becomes } = await open('light', desktop, where, `${agent}${from}`);
      if (size) await page.setViewportSize(size);
      await page.waitForTimeout(500);
      const what = `${desktop ? 'desktop' : size ? 'phone on its side' : 'phone'}, ${where}`;
      const places = () => card.locator('.ask-option').evaluateAll((all) => all.map((e) => Math.round(e.getBoundingClientRect().top)).join(' '));
      const note = card.locator('.ask-cut:visible');
      const before = await places();
      assert.equal(before.split(' ').length, 3, what);
      assert.equal(await note.count(), way === 'comes' ? 0 : 1, what);
      await becomes(`${agent}${to}`);
      await card.locator('.ask-cut').waitFor({ state: way === 'comes' ? 'visible' : 'hidden' });
      await page.waitForTimeout(300);
      const after = await places();
      if (after !== before) wrong.push(`${what}: ${before}, then ${after}`);
      assert.equal(/may be missing/.test(await card.innerText()), way === 'comes', what);
      await ctx.close();
    }
  }));
  assert.deepEqual(wrong, []);
});

for (const [size, desktop, width] of [['desktop', true, 1280], ['phone', false, 390], ['phone on its side', false, 844]] as const) test(`${size}: at any height, wherever its card is scrolled to, the note comes and goes over the terminal without moving an answer`, { skip, timeout: 90_000 }, async () => {
  const wrong: string[] = [];
  let held = 0;
  await Promise.all((['claude', 'codex'] as const).map(async (agent) => {
    const { ctx, page, card, becomes } = await open('light', desktop, 'terminal', `${agent}All`);
    const settled = () => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 30)))));
    // An answer that's there, and where; none where the card has no room for what it asks.
    const places = () => card.locator('.ask-option').evaluateAll((all) => all.filter((e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true })).map((e) => Math.round(e.getBoundingClientRect().top)).join(' '));
    let id = 0;
    for (let height = 760; height >= 220; height -= 30) for (const to of ['begin', 'top', 'end'] as const) {
      await page.setViewportSize({ width, height });
      await becomes(`${agent}All`, ++id);
      await settled();
      if (to !== 'begin') await page.locator('.term-foot').evaluate((e, end) => { e.scrollTop = end ? e.scrollHeight : 0; }, to === 'end');
      await settled();
      const before = await places();
      for (const next of ['Part', 'All', 'Part'] as const) {
        await becomes(`${agent}${next}`, id);
        await settled();
        assert.equal(/may be missing/.test(await card.locator('.ask-summary').evaluate((e) => (e.querySelector('.ask-cut:not(.gone)') as HTMLElement | null)?.textContent ?? '')), next === 'Part');
        const after = await places();
        if (before && after === before) held++;
        if (after && after !== before) wrong.push(`${agent}, ${height} px, ${to}, ${next}: ${before || 'none'}, then ${after}`);
      }
    }
    await ctx.close();
  }));
  assert.deepEqual(wrong, []);
  assert.ok(held > 150, `answers held ${held} times`);
});

for (const desktop of [false, true]) for (const [after, says] of [[60, false], [1500, true]] as const)
  test(`${desktop ? 'desktop' : 'phone'}: a conversation that comes ${says ? 'late says so meanwhile, after a moment' : 'at once is all there is to see: no "Connecting…" before it'}`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open('light', desktop, 'gui', 'picker', after);
    await page.addInitScript(() => {
      const w = window as unknown as { stood?: number; said?: number };
      const look = () => {
        const empty = document.querySelector('.gui-empty');
        if (empty) w.stood ??= performance.now();
        if (empty?.textContent!.trim()) w.said ??= performance.now();
        requestAnimationFrame(look);
      };
      look();
    });
    await page.reload();
    await page.locator('.gui .gui-feed .msg.agent').first().waitFor();
    const { stood, said } = await page.evaluate(() => { const { stood, said } = window as unknown as { stood?: number; said?: number }; return { stood, said }; });
    if (!says) assert.equal(said, undefined);
    else assert.ok(said! - stood! > 200, `${Math.round(said! - stood!)} ms after the page`);
    await ctx.close();
  });
