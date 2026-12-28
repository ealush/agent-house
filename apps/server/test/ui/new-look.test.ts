// The new look of a conversation: its page has its project's color, its agent's mark stands by the title, what it's doing and for how long
// is one line, and the question a reply ends in has its answers under it, which write into the message box and send nothing.
// Real page → disposable host, a stand-in agent. AH_LOOK_SHOTS=<dir> also writes the PR's pictures.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Locator, type Page } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { projectHue } from '../../web/projectColor.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_LOOK_SHOTS;
const agent = fileURLToPath(new URL('../fixtures/play-agent.js', import.meta.url));
const SCREENS: Array<['desktop' | 'phone', BrowserContextOptions]> = [
  ['desktop', { viewport: { width: 1180, height: 760 } }],
  ['phone', { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } }],
];
const T = { skip, timeout: 90_000 };
const ASKS = 'Should I merge #109 now?';
const PLAYS = {
  'What is still open?': [
    ['run', 'gh pr list --state open', 700, '109 110 111'],
    ['say', `## Three pull requests, none waits for another.\n\n- **The guide itself.** Four people read it, nothing is open.\n- **Pictures.** For the first two steps, in light and dark.\n- **Old pages.** Each one leads to its new place.\n\n${ASKS}`],
  ],
  'What is ready to print?': [
    ['say', `Two parts of it.\n\n- The guide, as [its page](https://example.com/guide) has it.\n- The pictures, in both colors.\n\n${ASKS}`],
    ['wait', 1500],
  ],
  'Run the tests': [
    ['say', 'I start with the whole list.'],
    ['wait', 900],
    ['run', 'pnpm test:e2e --project phone', 2600, '41 passed'],
    ['wait', 900],
    ['run', 'pnpm lint', 1500, 'clean'],
    ['wait', 700],
    ['say', 'All 41 pass, and the lint is clean.'],
  ],
};
let ah: Ah;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-look-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const play = join(scratch, 'play.json');
  writeFileSync(play, JSON.stringify(PLAYS));
  const saved = { AH_DIST: process.env.AH_DIST, AH_HOSTNAME: process.env.AH_HOSTNAME };
  Object.assign(process.env, { AH_DIST: dist, AH_HOSTNAME: 'studio' });
  try {
    ah = await startAh({
      auth: { mode: 'off' },
      idleAfter: 1,
      presets: [{ id: 'claude', name: 'Claude', command: `FAKE_PLAY=${play} exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude', interruptKeys: ['Escape'],
        models: [{ id: 'opus', name: 'Opus 5.6', args: [], isDefault: true }, { id: 'sonnet', name: 'Sonnet 5.6', args: [] }], modelArgs: ['--model', '{model}'], effort: { args: ['--effort', '{level}'], levels: ['medium', 'high'] } }],
    });
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  browser = withoutWorker(await chromium.launch({ executablePath: chrome, args: ['--disable-lcd-text'] }));
  if (shots) mkdirSync(shots, { recursive: true });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const windowOf = async (uid: string) => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid);
const rests = (uid: string, said = true) => until(async () => { const w = await windowOf(uid); return ['idle', 'attention'].includes(w?.status) && (!said || w.harnessId); }, 20_000, `${uid} is at rest`);
async function session(title: string, project: string, cwd = `${ah.dir}/files/${project}`): Promise<string> {
  mkdirSync(cwd, { recursive: true });
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd, label: title } });
  assert.equal(made.status, 201, made.body);
  await rests(made.json().uid, false);
  return made.json().uid;
}
const say = async (uid: string, text: string) => assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).status, 200);
async function open(options: BrowserContextOptions, uid: string, theme: 'light' | 'dark' = 'dark') {
  const ctx = await browser.newContext({ ...options, colorScheme: theme });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((theme) => (localStorage.setItem('ah.view', 'gui'), localStorage.setItem('ah.theme', theme)), theme);
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
  const box = page.getByRole('form', { name: 'Message composer' });
  return { ctx, page, errors, box, words: box.getByRole('textbox', { name: 'Message', exact: true }) };
}
/** A picture for the pull request, with no real time in it. */
async function shot(page: Page, name: string) {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const words = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (words.nextNode()) words.currentNode.nodeValue = words.currentNode.nodeValue!.replace(/\b\d{1,2}:\d\d [AP]M\b/, '9:41 AM');
  });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}
/** The page in the other theme, as another tab would put it on. */
const wear = (page: Page, theme: 'light' | 'dark') => page.evaluate((theme) => (localStorage.setItem('ah.theme', theme), window.dispatchEvent(new StorageEvent('storage', { key: 'ah.theme' }))), theme);
/** Where an answer's word begins and ends in its button, and its check: from the button's left, in px. */
const inked = (l: Locator) => l.evaluate((el) => {
  const word = document.createRange();
  word.selectNodeContents(el.lastChild!);
  const [b, w, c] = [el.getBoundingClientRect(), word.getBoundingClientRect(), el.querySelector('.icon')!.getBoundingClientRect()];
  return { word: [w.left - b.left, w.right - b.left].map(Math.round), check: [c.left - b.left, c.right - b.left].map(Math.round), wide: Math.round(b.width) };
});
const ground = (l: Locator) => l.evaluate((el) => getComputedStyle(el).backgroundColor);
/** The box's sign for model and effort is there, says which, and reads on what it lies on: how far its words are from that. */
async function settingsRead(page: Page): Promise<number> {
  const sign = page.getByRole('form', { name: 'Message composer' }).getByRole('button', { name: /^Session settings: Opus 5\.6/ });
  await sign.waitFor();
  return sign.evaluate((el) => {
    const at = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const lay = (color: string) => (at.fillStyle = color, at.fillRect(0, 0, 1, 1), [...at.getImageData(0, 0, 1, 1).data.slice(0, 3)]);
    const light = (rgb: number[]) => rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
    const under: Element[] = [];
    for (let up: Element | null = el; up; up = up.parentElement) under.unshift(up);
    const ground = light(under.map((e) => lay(getComputedStyle(e).backgroundColor)).at(-1)!);
    const ink = light(lay(getComputedStyle(el.querySelector('span') ?? el).color));
    return (Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05);
  });
}

/** The second project on each screen: one with another color than the first's (projectColor.ts has seven). */
const COLORS: Record<string, string> = { desktop: 'kite-shop', phone: 'lantern-phone' };
/** Two projects whose names have two colors: with seven of them, two names can have the same. */
const apart = (one: string, two: string) => (assert.notEqual(projectHue(one), projectHue(two), `${one} and ${two} have one color: take another name`), [one, two] as const);

for (const [name, options] of SCREENS) {
  const press = (l: Locator) => (name === 'phone' ? l.tap() : l.click());

  test(`${name}: the question a reply ends in has its answers under it: one pressed is in the box, and only Send sends it`, T, async () => {
    const uid = await session('Rewrite the setup guide', `orbit-docs-${name}`);
    await say(uid, 'What is still open?');
    const { ctx, page, errors, box, words } = await open(options, uid);
    const sent: string[] = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /\/send$/.test(r.url())) sent.push(r.postDataJSON().text); });
    const asks = page.getByRole('group', { name: ASKS });
    await asks.waitFor({ timeout: 20_000 });
    assert.deepEqual(await asks.getByRole('button').allInnerTexts(), ['Yes', 'No']);
    const answer = (pick: string) => asks.getByRole('button', { name: pick, exact: true });
    const boxes = async () => Promise.all(['Yes', 'No'].map(async (p) => (await answer(p).boundingBox())!));
    const were = await boxes();
    if (name === 'phone') for (const b of were) assert.ok(b.height >= 44 && b.width >= 44, JSON.stringify(b));
    assert.ok((await settingsRead(page)) >= 4.5);
    await shot(page, `${name}-asks`);
    const before = await inked(answer('Yes'));
    await press(answer('Yes'));
    const inBox = (text: string) => until(async () => (await words.inputValue()).replace(/\u2063*>.*\n>\n?/g, '') === text, 5000, `“${text}” is in the box`);
    await inBox('Yes');
    assert.equal(await box.locator('.snippet.quote').count(), 1, 'under its question');
    assert.equal(await answer('Yes').getAttribute('aria-pressed'), 'true');
    if (name === 'phone') assert.equal(await words.evaluate((el) => el === document.activeElement), false, 'and the keyboard stays away');
    // The word stayed where it was; the check has room on both its sides.
    const now = await inked(answer('Yes'));
    assert.deepEqual(now, before);
    assert.ok(now.check[0] >= 10 && now.word[0] - now.check[1] >= 4, JSON.stringify(now));
    // The question's card is of the page's own color, in the box.
    const card = box.locator('.snippet.quote');
    for (const theme of ['light', 'dark'] as const) {
      await wear(page, theme);
      await until(async () => (await page.locator('html').getAttribute('data-theme')) === theme, 5000, theme);
      await until(async () => (await ground(card)) === (await ground(page.locator('[data-colored]').first())), 5000, `${theme}: a card of the page's color`);
      const reads = await settingsRead(page);
      assert.ok(reads >= 4.5, `${theme}, an answer in the box: ${reads.toFixed(2)}`);
      await shot(page, `${name}-answered${theme === 'light' ? '-light' : ''}`);
    }
    await press(answer('No'));
    await inBox('No');
    assert.deepEqual([await answer('Yes').getAttribute('aria-pressed'), await answer('No').getAttribute('aria-pressed')], ['false', 'true']);
    // Neither moved nor grew, pressed or picked.
    assert.deepEqual((await boxes()).map((b) => [b.x, b.width, b.height]), were.map((b) => [b.x, b.width, b.height]));
    // Again, a moment later, and it's gone with its question.
    await page.waitForTimeout(450);
    await press(answer('No'));
    await inBox('');
    assert.equal(await box.locator('.snippet.quote').count(), 0);
    await press(answer('Yes'));
    await inBox('Yes');
    await words.press('ControlOrMeta+End');
    await page.keyboard.type(', and tell me when it is in');
    assert.equal(await answer('Yes').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(sent, [], 'nothing was sent by any of it');
    await press(box.getByRole('button', { name: /^Send/ }));
    await asks.waitFor({ state: 'detached', timeout: 5000 });
    assert.deepEqual(sent, [`> ${ASKS}\n\nYes, and tell me when it is in`]);
    await page.locator('.gui .msg.user:not(.pending)', { hasText: 'tell me when it is in' }).waitFor({ timeout: 15_000 });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test(`${name}: a double press on an answer is one press, and words selected in the reply stay so as its turn ends`, T, async () => {
    const uid = await session('Print the guide', `orbit-print-${name}`);
    for (let i = 0; i < 2; i++) await say(uid, 'What is still open?'), await rests(uid);
    const { ctx, page, errors, words } = await open(options, uid);
    const sent: string[] = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /\/send$/.test(r.url())) sent.push(r.postDataJSON().text); });
    await say(uid, 'What is ready to print?');
    // Its words are there and its turn goes on for a moment.
    const last = page.locator('.gui .msg.agent').last();
    await page.waitForFunction(() => document.querySelectorAll('.gui .msg.agent').length === 3 && [...document.querySelectorAll('.gui .msg.agent')].at(-1)!.textContent!.includes('in both colors') && !!document.querySelector('.gui .working-time'), undefined, { timeout: 20_000, polling: 'raf' });
    await last.locator('li', { hasText: 'in both colors' }).evaluate((li) => getSelection()!.selectAllChildren(li));
    const selected = await page.evaluate(() => getSelection()!.toString());
    const parts = await last.evaluateHandle((el) => [...el.querySelectorAll('.md *')]);
    const links = await parts.evaluate((all) => all.filter((x) => x.matches('a')).length);
    const yes = last.getByRole('button', { name: 'Yes', exact: true });
    await yes.waitFor({ timeout: 20_000 });
    assert.equal(await page.evaluate(() => getSelection()!.toString()), selected, 'the words selected');
    assert.ok(links > 0, 'it has a link');
    assert.deepEqual(await parts.evaluate((all) => all.filter((x) => !x.isConnected).map((x) => x.outerHTML.slice(0, 80))), [], 'made anew as the turn ended');
    await page.evaluate(() => getSelection()!.removeAllRanges());
    await page.waitForTimeout(500);
    const was = (await yes.boundingBox())!;
    const at = [was.x + was.width / 2, was.y + was.height / 2] as const;
    if (name === 'phone') await page.touchscreen.tap(...at), await page.waitForTimeout(120), await page.touchscreen.tap(...at);
    else await page.mouse.dblclick(...at, { delay: 40 });
    await page.waitForTimeout(700);
    console.log(`PROBE ${name}: the answers move ${Math.round((await yes.boundingBox())!.y - was.y)} px as the box takes one`);
    assert.match(await words.inputValue(), /Yes$/, 'in the box, not out of it again');
    assert.equal(await yes.getAttribute('aria-pressed'), 'true');
    // Another answer is no second press of this one: a change of mind counts at once.
    const no = last.getByRole('button', { name: 'No', exact: true });
    const middle = async (l: Locator) => { const b = (await l.boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2] as const; };
    const [onYes, onNo] = [await middle(yes), await middle(no)];
    const presses: Record<string, (l: Locator, at: readonly [number, number]) => Promise<unknown>> = {
      ...(name === 'phone' ? { finger: (_, at) => page.touchscreen.tap(...at) } : { mouse: (_, at) => page.mouse.click(...at) }),
      Enter: async (l) => (await l.focus(), await page.keyboard.press('Enter')),
      Space: async (l) => (await l.focus(), await page.keyboard.press('Space')),
    };
    for (const [by, press] of Object.entries(presses)) for (const ms of [50, 150, 300]) {
      await press(no, onNo);
      await page.waitForTimeout(700);
      if (await no.getAttribute('aria-pressed') !== 'true') await press(no, onNo), await page.waitForTimeout(700);
      await press(yes, onYes);
      await page.waitForTimeout(ms);
      await press(no, onNo);
      await page.waitForTimeout(500);
      assert.deepEqual([/No$/.test(await words.inputValue()), await yes.getAttribute('aria-pressed'), await no.getAttribute('aria-pressed')], [true, 'false', 'true'], `${by}: Yes, and No ${ms} ms after it`);
    }
    assert.deepEqual([sent, errors], [[], []]);
    await ctx.close();
  });

  test(`${name}: at work there is one clock, on the line that says what it does, and never two or none`, T, async () => {
    const uid = await session('Checkout redesign', `orbit-web-${name}`);
    await say(uid, 'What is still open?');
    await rests(uid);
    const { ctx, page, errors } = await open(options, uid);
    await page.locator('.gui .msg.agent', { hasText: ASKS }).waitFor({ timeout: 20_000 });
    await until(async () => (await page.locator('.gui .working-time').count()) === 0, 10_000, 'the first turn is over');
    await page.evaluate(() => {
      const seen: string[] = ((window as any).seen = []);
      const look = () => {
        const clocks = [...document.querySelectorAll('.gui .working-time')];
        const line = clocks[0]?.closest('.tool-head, .working');
        const now = `${clocks.length} ${line?.classList.contains('working') ? 'Working' : (line?.querySelector('.tool-label')?.textContent ?? '')} ${line?.querySelector('.tool-summary')?.textContent ?? ''}`.trim();
        if (seen.at(-1) !== now) seen.push(now);
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await say(uid, 'Run the tests');
    const line = page.locator('.gui .tool-head', { hasText: 'pnpm test:e2e' });
    await line.waitFor({ timeout: 15_000 });
    await line.locator('.working-time').waitFor();
    assert.equal(await page.locator('.gui .working').count(), 0, 'no second line');
    await until(async () => (await page.locator('.session-head .session-disc').getAttribute('data-is')) === 'works', 5000, 'its mark turns');
    assert.ok((await settingsRead(page)) >= 4.5, 'at work too');
    await shot(page, `${name}-works`);
    await page.locator('.gui .msg.agent', { hasText: 'All 41 pass' }).waitFor({ timeout: 25_000 });
    await until(async () => (await page.locator('.gui .working-time').count()) === 0, 10_000, 'no clock once it is done');
    const seen = await page.evaluate(() => (window as any).seen as string[]);
    const from = seen.findIndex((s) => s.startsWith('1'));
    const to = seen.findLastIndex((s) => s.startsWith('1'));
    assert.ok(from >= 0 && seen.slice(from, to + 1).every((s) => s.startsWith('1')), `one clock from its start to its end: ${JSON.stringify(seen)}`);
    assert.ok(seen.includes('1 Running pnpm test:e2e --project phone'), JSON.stringify(seen));
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test(`${name}: what the agent said stays where it is as its next step begins, and as the turn ends`, T, async () => {
    const uid = await session('Release notes', `orbit-notes-${name}`);
    for (let i = 0; i < 3; i++) await say(uid, 'What is still open?'), await rests(uid);
    const { ctx, page, errors } = await open(options, uid);
    await until(async () => (await page.locator('.gui .msg.agent', { hasText: ASKS }).count()) === 3, 20_000, 'a conversation longer than the page');
    // Where each of its two sentences stands, on every frame it's there at the conversation's end.
    await page.evaluate(() => {
      const seen: Record<string, Array<[number, string]>> = ((window as any).seen = { first: [], last: [] });
      const scroll = document.querySelector<HTMLElement>('.gui-scroll')!;
      const look = () => {
        const last = [...document.querySelectorAll<HTMLElement>('.gui .msg.agent')].at(-1)!;
        for (const [key, words] of [['first', 'I start with the whole list'], ['last', 'All 41 pass']] as const) {
          const p = [...last.querySelectorAll('p')].find((e) => e.textContent!.includes(words));
          // The first one until a second line comes under it.
          if (!p || (key === 'first' && last.querySelectorAll('.tool-head').length + (document.querySelector('.gui .working') ? 1 : 0) > 1)) continue;
          const at = Math.round(p.getBoundingClientRect().top);
          const under = document.querySelector('.gui .working') ? 'Working' : last.querySelector('.turn-footer') ? 'its time' : last.querySelector('.working-time') ? 'a step' : 'nothing';
          if (seen[key]!.at(-1)?.join() !== [at, under].join()) seen[key]!.push([at, under]);
        }
        requestAnimationFrame(look);
      };
      if (scroll.scrollHeight <= scroll.clientHeight) throw new Error('nothing to scroll');
      requestAnimationFrame(look);
    });
    await say(uid, 'Run the tests');
    await page.locator('.gui .msg.agent', { hasText: 'All 41 pass' }).locator('.turn-footer').waitFor({ timeout: 25_000 });
    await page.waitForTimeout(600);
    const seen = (await page.evaluate(() => (window as any).seen)) as Record<string, Array<[number, string]>>;
    for (const [key, under] of [['first', ['Working', 'a step']], ['last', ['Working', 'its time']]] as const) {
      const places = seen[key]!.filter(([, what]) => (under as readonly string[]).includes(what));
      assert.deepEqual([...new Set(places.map(([, what]) => what))].sort(), [...under].sort(), `seen with both under it: ${JSON.stringify(seen[key])}`);
      // From where they came to rest (they rise a little as they come) through every frame of what's next.
      const tops = places.slice(places.findLastIndex(([, what]) => what === under[0])).map(([at]) => at);
      assert.ok(Math.max(...tops) - Math.min(...tops) <= 1, `${key}: it moved: ${JSON.stringify(seen[key])}`);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test(`${name}: a session's page has its project's color, two projects two, and the Inbox none`, T, async () => {
    const [ours, theirs] = apart(`orbit-api-${name}`, COLORS[name]!);
    const [one, two] = [await session('Payments review', ours), await session('The shop front', theirs)];
    for (const uid of [one, two]) await say(uid, 'What is still open?');
    const { ctx, page, errors } = await open(options, one);
    const frame = page.locator('[data-colored]').first();
    await frame.waitFor();
    const first = await ground(frame);
    const surface = await page.evaluate(() => { const at = document.createElement('i'); at.style.background = 'var(--surface)'; document.body.append(at); const c = getComputedStyle(at).backgroundColor; at.remove(); return c; });
    assert.notEqual(first, surface);
    await shot(page, `${name}-room-1`);
    await page.evaluate((uid) => void (location.hash = uid), two);
    await page.locator('.session-head .name', { hasText: 'The shop front' }).waitFor();
    await until(async () => (await ground(frame)) !== first, 5000, 'the other one’s');
    // The page's own things keep theirs: the box and code are toned for it, the mark is its agent's.
    const mark = (await page.locator('.session-head .session-disc').boundingBox())!;
    assert.deepEqual([mark.width, mark.height], name === 'phone' ? [18, 18] : [34, 34]);
    const reads = [await settingsRead(page)];
    await shot(page, `${name}-room-2`);
    // In another theme it's that theme's.
    const dark = await ground(frame);
    await wear(page, 'light');
    await until(async () => (await ground(frame)) !== dark, 5000, 'the light one');
    reads.push(await settingsRead(page));
    assert.ok(reads.every((c) => c >= 4.5), `model and effort read on both grounds: ${reads.map((c) => c.toFixed(2))}`);
    await shot(page, `${name}-room-light`);
    await page.evaluate(() => void (location.hash = ''));
    await page.locator('.mission-inbox').waitFor();
    assert.equal(await page.locator('[data-colored]').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--room') + [...document.querySelectorAll<HTMLElement>('.main, .pane')].map((e) => e.style.getPropertyValue('--read-bubble')).join('')), '', 'nothing of it stays behind');
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

for (const from of ['its menu', 'the button beside its words', 'the button under words selected']) {
  test(`desktop: a reply quoted by Enter from ${from}, the key held or pressed again, is in the box and sends nothing`, T, async () => {
    const uid = await session('Quote the notes', `orbit-quote-${from.split(' ').at(-1)}`);
    await say(uid, 'What is still open?');
    const { ctx, page, errors, box, words } = await open(SCREENS[0]![1], uid);
    const sent: string[] = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /\/send$/.test(r.url())) sent.push(r.postDataJSON().text); });
    const reply = page.locator('.gui .msg.agent').last();
    await reply.getByText(ASKS).waitFor({ timeout: 20_000 });
    await rests(uid);
    for (const ms of [60, 250, 0]) {
      await words.fill('');
      let quote = page.getByRole('menuitem', { name: 'Quote in Reply' });
      if (from === 'its menu') await reply.focus(), await page.keyboard.press('m');
      else if (from === 'the button beside its words') await page.mouse.move(5, 5), await reply.getByText(ASKS).hover(), (quote = page.getByRole('button', { name: 'Quote in Reply' }));
      else await reply.getByText(ASKS).evaluate((p) => getSelection()!.selectAllChildren(p)), (quote = page.getByRole('button', { name: 'Quote', exact: true }));
      await quote.focus();
      await page.waitForTimeout(700);
      if (ms) await page.keyboard.press('Enter'), await page.waitForTimeout(ms), await page.keyboard.press('Enter');
      else {
        await page.keyboard.down('Enter');
        await page.waitForTimeout(330);
        for (let i = 0; i < 20; i++) await page.keyboard.down('Enter'), await page.waitForTimeout(33);
        await page.keyboard.up('Enter');
      }
      await page.waitForTimeout(500);
      assert.deepEqual(sent, [], ms ? `again after ${ms} ms` : 'held');
      assert.equal(await box.locator('.snippet.quote').count(), 1, ms ? `quoted, again after ${ms} ms` : 'quoted, held');
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test('desktop: an answer pressed by a key is in the box, and that key sends nothing: held, or pressed again', { skip, timeout: 150_000 }, async () => {
  const uid = await session('Ship the notes', 'orbit-notes-keys');
  await say(uid, 'What is still open?');
  const { ctx, page, errors, box, words } = await open(SCREENS[0]![1], uid);
  const sent: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && /\/send$/.test(r.url())) sent.push(r.postDataJSON().text); });
  const yes = page.locator('.gui .msg.agent').last().getByRole('button', { name: 'Yes', exact: true });
  /** As a keyboard does it: down, and after a third of a second down again some thirty times a second. */
  const held = async (key: string) => {
    await page.keyboard.down(key);
    await page.waitForTimeout(330);
    for (const until = Date.now() + 700; Date.now() < until; await page.waitForTimeout(33)) await page.keyboard.down(key);
    await page.keyboard.up(key);
  };
  const again = (ms: number) => async (key: string) => (await page.keyboard.press(key), await page.waitForTimeout(ms), await page.keyboard.press(key));
  const answered = async () => (await words.inputValue()).replace(/\u2063*>.*\n>\n?/g, '').trim();
  for (const key of ['Enter', 'Space']) for (const [how, act] of [['held a second', held], ...[50, 120, 200, 500].map((ms) => [`again after ${ms} ms`, again(ms)] as const)] as const) {
    await words.fill('');
    await yes.focus();
    await page.waitForTimeout(700);
    await act(key);
    await page.waitForTimeout(500);
    assert.deepEqual([sent, await answered(), await box.locator('.snippet.quote').count()], [[], 'Yes', 1], `${key} ${how}: what was sent, what is in the box, its question`);
  }
  // With more contrast asked for, an answer has an edge, as in a request's card.
  const edge = () => yes.evaluate((el) => getComputedStyle(el).boxShadow);
  assert.equal(await edge(), 'none');
  await page.emulateMedia({ contrast: 'more' });
  assert.match(await edge(), /inset/);
  await page.emulateMedia({ contrast: null });
  // After words of your own Enter sends at once: no pause is asked for.
  await words.fill('');
  await yes.focus();
  await page.waitForTimeout(700);
  await page.keyboard.press('Enter');
  await until(async () => (await answered()) === 'Yes', 5000, 'in the box');
  await page.keyboard.type(', today');
  await page.keyboard.press('Enter');
  await until(async () => sent.length > 0, 5000, 'sent at once');
  assert.deepEqual(sent.map((t) => t.replace(/\s+/g, ' ').trim()), ['> Should I merge #109 now? Yes, today']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: beside each other, each session has its own project’s color, and keeps it as you go from one to the other', T, async () => {
  const [ours, theirs] = apart('orbit-api-panes', 'lantern-panes');
  const [one, two] = [await session('The left one', ours), await session('The right one', theirs)];
  for (const uid of [one, two]) await say(uid, 'What is still open?');
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } }, one);
  await page.keyboard.press('Control+Shift+P');
  await page.locator('dialog.palette-tree[open] input').fill('The right one');
  await page.locator('.palette-tree .cmd-row.on', { hasText: 'The right one' }).waitFor();
  await page.keyboard.press('Meta+Enter');
  const panes = page.locator('.ws-root > .pane[data-colored]');
  await panes.nth(1).waitFor();
  const colors = () => Promise.all([0, 1].map((n) => ground(panes.nth(n))));
  const were = await colors();
  assert.notEqual(were[0], were[1]);
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowLeft']) {
    const from = await page.locator('.ws-root > .pane.focused').getAttribute('data-pane');
    await page.keyboard.press(`Control+Shift+${key}`);
    await until(async () => (await page.locator('.ws-root > .pane.focused').getAttribute('data-pane')) !== from, 5000, 'the other has the focus');
    assert.deepEqual(await colors(), were, key);
  }
  await shot(page, 'desktop-panes');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: the mark stands before the project’s name, and the title has the whole line', T, async () => {
  const uid = await session('Rewrite the setup guide', 'orbit-docs-title');
  await say(uid, 'What is still open?');
  const { ctx, page, errors } = await open(SCREENS[1][1], uid);
  const head = page.locator('.session-head');
  const title = head.locator('.name');
  assert.equal(await title.evaluate((el) => el.scrollWidth <= el.clientWidth), true, 'not cut');
  const at = async (l: Locator) => (await l.boundingBox())!;
  const [back, name, mark, place] = [await at(head.locator('[data-back]')), await title.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().left; }), await at(head.locator('.session-disc')), await at(head.locator('.session-location'))];
  assert.ok(name - (back.x + back.width) <= 9, `right after Back: ${name} and ${back.x + back.width}`);
  assert.ok(Math.abs(mark.x - name) <= 1 && place.x > mark.x + mark.width && Math.abs(place.y + place.height / 2 - mark.y - mark.height / 2) <= 1, JSON.stringify({ name, mark, place }));
  assert.ok((await at(head)).height <= 56);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a session in your home folder is in no project, so its page has no color', T, async () => {
  const uid = await session('Around the house', 'Home', `${ah.dir}/home`);
  await say(uid, 'What is still open?');
  assert.equal((await windowOf(uid)).project, 'Home');
  const { ctx, page, errors } = await open({ viewport: { width: 1180, height: 760 } }, uid);
  // Long after another's color would be there (useRoom.ts fetches them once the page is idle).
  await page.locator('.session-head .session-disc').waitFor();
  await page.waitForTimeout(2500);
  assert.equal(await page.locator('[data-colored]').count(), 0);
  assert.equal(await ground(page.locator('.main')), await page.evaluate(() => { const at = document.createElement('i'); at.style.background = 'var(--surface)'; document.body.append(at); const c = getComputedStyle(at).backgroundColor; at.remove(); return c; }));
  assert.deepEqual(errors, []);
  await ctx.close();
});
