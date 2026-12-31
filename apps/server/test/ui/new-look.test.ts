// The new look of a conversation: its page and your words look the same in every project, its agent's mark stands by the title, what it's doing and for how long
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
import { contrast } from '../../web/statusColors.ts';
import { readPixels } from './paint.ts';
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
const FIRST = 'Which one first: the guide with its pictures, the old pages and links, the list of all words or the page made for print?';
const PLAYS = {
  'What is still open?': [
    ['run', 'gh pr list --state open', 700, '109 110 111'],
    ['say', `## Three pull requests, none waits for another.\n\n- **The guide itself.** Four people read it, nothing is open.\n- **Pictures.** For the first two steps, in light and dark.\n- **Old pages.** Each one leads to its new place.\n\n${ASKS}`],
  ],
  'What is ready to print?': [
    ['say', `Two parts of it.\n\n- The guide, as [its page](https://example.com/guide) has it.\n- The pictures, in both colors.\n\n${ASKS}`],
    ['wait', 1500],
  ],
  // Four that stand one under the other on a phone.
  'What comes first?': [
    ['say', `The guide is done, and four things can follow it.\n\nNothing waits for another.\n\n${FIRST}`],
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
/** Every press the page hears of: what it was on, and when by the page's clock. `after(n)`: the one after the first `n`, as soon as it's there (a finger's comes a moment after it). */
async function presses(page: Page) {
  await page.evaluate(() => {
    const got: Array<[string, number]> = ((window as any).got = []);
    addEventListener('click', (e) => got.push([(e.target as Element).closest('button')?.textContent?.trim() ?? 'no button', e.timeStamp]), true);
  });
  return {
    count: () => page.evaluate(() => ((window as any).got as unknown[]).length),
    after: (n: number) => page.evaluate(async (n) => {
      const got = (window as any).got as Array<[string, number]>, until = performance.now() + 1000;
      while (got.length <= n && performance.now() < until) await new Promise(requestAnimationFrame);
      return got[n] ?? (['nothing', 0] as [string, number]);
    }, n),
  };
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
/** The ground a conversation has in this theme, whatever its project: the reading ground on a phone, the surface on a wide page. */
const themes = (page: Page) => page.evaluate(() => {
  const at = document.createElement('i');
  at.style.background = document.querySelector('.narrow') ? 'var(--reading)' : 'var(--surface)';
  document.body.append(at);
  const own = getComputedStyle(at).backgroundColor;
  at.remove();
  return own;
});
/** As painted: how far an answer's edge is from the page over it, and its fill; the edge is a pixel or less, so it's looked for from just over it to just in it. */
async function drawn(page: Page, answer: Locator): Promise<{ edge: number; fill: number }> {
  const b = (await answer.boundingBox())!, middle = b.x + b.width / 2;
  const [under, fill, ...edge] = (await readPixels(page, [{ x: middle, y: b.y - 4 }, { x: b.x + 6, y: b.y + b.height / 2 }, ...[-1, -0.5, 0, 0.5, 1, 1.5].map((y) => ({ x: middle, y: b.y + y }))]))
    .map((c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join(''));
  return { edge: Math.max(...edge.map((c) => contrast(c, under!))), fill: contrast(fill!, under!) };
}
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
      await until(async () => (await ground(card)) === (await themes(page)), 5000, `${theme}: a card of the page's color`);
      const reads = await settingsRead(page);
      assert.ok(reads >= 4.5, `${theme}, an answer in the box: ${reads.toFixed(2)}`);
      // The other one is a button to weak eyes too: an edge of 3:1, round a fill in dark and round the page's own color in light. The one in the box is all of its own color.
      const [other, picked] = [await drawn(page, answer('No')), await drawn(page, answer('Yes'))];
      assert.ok(other.edge >= 2.95 && (theme === 'light' ? other.fill < 1.02 : other.fill >= 1.14 && other.fill < 1.6), `${theme}: ${JSON.stringify(other)}`);
      assert.ok(picked.edge >= 4.5 && Math.abs(picked.edge - picked.fill) < 0.5, `${theme}, picked: ${JSON.stringify(picked)}`);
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
    const heard = await presses(page);
    // The answers move as the box grows and shrinks: where this one is now, and that it's what is there.
    const point = async (l: Locator, says: string) => {
      const [x, y, there] = await l.evaluate((el) => {
        const r = el.getBoundingClientRect(), [x, y] = [r.x + r.width / 2, r.y + r.height / 2] as const, at = document.elementFromPoint(x, y);
        return [x, y, el.contains(at) ? '' : (at?.outerHTML.slice(0, 120) ?? 'nothing')] as const;
      });
      assert.equal(there, '', `${says}: what is under the middle of it`);
      return [x, y] as const;
    };
    const ways: Record<string, (l: Locator, says: string) => Promise<unknown>> = {
      ...(name === 'phone' ? { finger: async (l, says) => page.touchscreen.tap(...await point(l, says)) } : { mouse: async (l, says) => page.mouse.click(...await point(l, says)) }),
      Enter: async (l) => (await l.focus(), await page.keyboard.press('Enter')),
      Space: async (l) => (await l.focus(), await page.keyboard.press('Space')),
    };
    /** One press, and it was that answer's; when, by the page's clock. One that found it gone from under it is no press of it, and is made again where it is now. */
    const press = async (by: string, l: Locator, says: string): Promise<number> => {
      for (let i = 0; i < 5; i++) {
        const before = await heard.count();
        await ways[by]!(l, says);
        const [on, at] = await heard.after(before);
        if (on === says) return at;
        assert.ok(!['Yes', 'No'].includes(on), `${by}: meant for ${says}, it pressed ${on}`);
      }
      return assert.fail(`${by}: ${says} was never under it`);
    };
    for (const by of Object.keys(ways)) for (const ms of [50, 150, 300]) {
      // As quick as it says, or it proves nothing: slower than a second press of the same answer still counts as one (0.4 s), and it's done again.
      let apart = Infinity;
      for (let i = 0; i < 5 && apart >= 400; i++) {
        if (await no.getAttribute('aria-pressed') !== 'true') await press(by, no, 'No'), await page.waitForTimeout(700);
        assert.equal(await no.getAttribute('aria-pressed'), 'true');
        const first = await press(by, yes, 'Yes');
        await page.waitForTimeout(ms);
        apart = (await press(by, no, 'No')) - first;
        await page.waitForTimeout(500);
        assert.deepEqual([/No$/.test(await words.inputValue()), await yes.getAttribute('aria-pressed'), await no.getAttribute('aria-pressed')], [true, 'false', 'true'], `${by}: Yes, and No ${Math.round(apart)} ms after it`);
      }
      assert.ok(apart < 400, `${by}: never as quick as ${ms} ms, ${Math.round(apart)} at best`);
    }
    assert.deepEqual([sent, errors], [[], []]);
    await ctx.close();
  });

  test(`${name}: the second press of two on an answer does nothing, whatever came under it as the answers moved; the next press counts as ever`, T, async () => {
    const uid = await session('Plan the guide', `orbit-plan-${name}`);
    for (const ask of ['What is still open?', 'What is still open?', 'What comes first?']) await say(uid, ask), await rests(uid);
    const { ctx, page, errors, words } = await open(options, uid);
    const heard = await presses(page);
    const press = (at: readonly [number, number]) => (name === 'phone' ? page.touchscreen.tap(...at) : page.mouse.click(...at));
    const opened = page.locator('dialog[open], [role=dialog], [role=menu], .gui-sel-pills');
    const last = page.locator('.gui .msg.agent').last();
    const answers = ['The guide with its pictures', 'The old pages and links', 'The list of all words', 'The page made for print'];
    // Every answer that lights up (pressLight.ts), by its words.
    await page.evaluate(() => {
      const [w, animate] = [window as unknown as { lit: string[] }, Element.prototype.animate];
      w.lit = [];
      Element.prototype.animate = function (frames, how) {
        if (typeof how === 'object' && how.pseudoElement === '::after' && this.matches('.closing-answer')) w.lit.push(this.textContent ?? '');
        return animate.call(this, frames, how);
      };
    });
    const lit = (now?: string[]) => page.evaluate((now) => { const w = window as unknown as { lit: string[] }; return now ? (w.lit = now) : w.lit; }, now);
    await last.getByRole('button', { name: answers[0]!, exact: true }).waitFor({ timeout: 20_000 });
    const middle = async (l: Locator) => { const b = (await l.boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2] as const; };
    // What one press writes, the question over the answer.
    await press(await middle(last.getByRole('button', { name: answers[0]!, exact: true })));
    await until(async () => (await words.inputValue()).endsWith(answers[0]!), 5000, 'the answer in the box');
    const once = await words.inputValue();
    /** What came under the finger, for the log: the row proves nothing where that's never anything. */
    const under = new Set<string>();
    for (const pick of answers) for (const ms of [120, 250]) {
      const one = last.getByRole('button', { name: pick, exact: true });
      let apart = Infinity;
      // Slower than 0.4 s it's two presses, and the second takes the answer out again: then it's done again.
      for (let i = 0; i < 5 && apart >= 400; i++) {
        await words.fill('');
        await until(async () => (await last.locator('.closing-answer[aria-pressed=true]').count()) === 0, 5000, 'none chosen');
        await page.waitForTimeout(700);
        const [at, n] = [await middle(one), await heard.count()];
        await lit([]);
        await press(at);
        const [on, first] = await heard.after(n);
        assert.equal(on, pick);
        await page.waitForTimeout(ms);
        under.add(await page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y)!; return `${el.closest('.closing-answer') ? 'an answer' : el.closest('.composer') ? 'the box' : el.closest('.msg') ? 'a message' : 'the page'}`; }, at));
        await press(at);
        apart = (await heard.after(n + 1))[1] - first;
      }
      assert.ok(apart < 400, `never as quick as ${ms} ms, ${Math.round(apart)} at best`);
      await page.waitForTimeout(500);
      const says = `${pick}, pressed again ${Math.round(apart)} ms after`;
      assert.deepEqual(await last.locator('.closing-answer[aria-pressed=true]').allTextContents(), [pick], says);
      assert.equal(await words.inputValue(), once.replace(answers[0]!, pick), says);
      assert.deepEqual([await opened.count(), await page.evaluate(() => getSelection()!.toString())], [0, ''], `${says}: nothing opened, nothing selected`);
      assert.deepEqual(await lit(), [pick], `${says}: it alone lights up, once`);
    }
    console.log(`PROBE ${name}: under the second press: ${[...under].join(', ')}`);
    assert.ok(name === 'desktop' || [...under].some((what) => what !== 'the page'), `something came under the finger: ${[...under].join(', ')}`);
    // Half a second after a press, one in that very place is a new one: on the answer that's there now, or on the same.
    const first = last.getByRole('button', { name: answers[0]!, exact: true });
    const fresh = async () => {
      await words.fill('');
      await until(async () => (await last.locator('.closing-answer[aria-pressed=true]').count()) === 0, 5000, 'none chosen');
      await page.waitForTimeout(700);
      const at = await middle(first);
      await press(at);
      return at;
    };
    const at = await fresh();
    await page.waitForTimeout(500);
    const there = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.closing-answer')?.textContent ?? null, at);
    await press(at);
    await page.waitForTimeout(300);
    if (there) assert.deepEqual(await last.locator('.closing-answer[aria-pressed=true]').allTextContents(), there === answers[0] ? [] : [there], 'a new press counts');
    await page.keyboard.press('Escape');
    if (name === 'phone') {
      // A finger that goes on to scroll scrolls, from that very place and right after it. (Only Chromium can be told of such a finger.)
      if (browser.browserType().name() === 'chromium') {
        const cdp = await ctx.newCDPSession(page);
        const top = () => page.locator('.gui-scroll').evaluate((e) => e.scrollTop);
        const [x, y0] = await fresh();
        const finger = (type: string, y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: y0 + y }] } as never);
        await page.waitForTimeout(100);
        const was = await top();
        await finger('touchStart');
        for (let y = 10; y <= 200; y += 10) await finger('touchMove', y);
        await finger('touchEnd');
        await page.waitForTimeout(500);
        assert.ok(was - (await top()) > 60, `it scrolled: ${was} to ${await top()}`);
        assert.equal(await opened.count(), 0);
        // One that begins on an answer that would count lights none: it isn't given.
        await page.waitForTimeout(700);
        await first.scrollIntoViewIfNeeded();
        await lit([]);
        const [x1, y1] = await middle(first);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y: y1 }] } as never);
        for (let y = 10; y <= 200; y += 10) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x1, y: y1 + y }] } as never);
        await finger('touchEnd');
        await page.waitForTimeout(500);
        assert.deepEqual(await lit(), [], 'a finger that scrolls lights no answer');
      }
      // And a tap on a message opens its menu, half a second after. It is scrolled into view first, as a
      // person would: after the scrolls above it can stand below the screen (measured at y 1034 of 844,
      // the feed at its top), where a tap lands on nothing and no menu can open.
      await fresh();
      await page.waitForTimeout(500);
      const para = last.locator('p', { hasText: 'Nothing waits for another.' });
      await para.scrollIntoViewIfNeeded();
      await press(await middle(para));
      await opened.first().waitFor({ timeout: 3000 });
      assert.match(await opened.first().innerText(), /Quote/);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  if (name === 'phone') test(`${name}: a finger that comes after a mouse presses the answer it came down on: none of them moves or grows under it`, T, async () => {
    const uid = await session('Order the guide', `orbit-order-${name}`);
    await say(uid, 'What comes first?');
    await rests(uid);
    const { ctx, page, errors, words } = await open(options, uid);
    const heard = await presses(page);
    const all = page.locator('.gui .msg.agent').last().locator('.closing-answer');
    await all.nth(3).waitFor({ timeout: 20_000 });
    // Where they stand, asked for and as each finger comes down.
    await page.evaluate(() => {
      const w = window as unknown as { boxes: () => string[]; down: string[] };
      w.boxes = () => [...[...document.querySelectorAll('.gui .msg.agent')].at(-1)!.querySelectorAll('.closing-answer')].map((e) => { const r = e.getBoundingClientRect(); return `${Math.round(r.top)}+${Math.round(r.height)}`; });
      addEventListener('pointerdown', () => (w.down = w.boxes()), true);
    });
    for (let i = 0; i < 4; i++) {
      await words.fill('');
      // An iPad's trackpad, a mouse beside a touch screen: until the finger comes down, the page is a mouse's.
      await page.mouse.move(6, 300 + i);
      await page.mouse.move(8, 302 + i);
      await page.waitForFunction(() => !document.documentElement.hasAttribute('data-touch'));
      await page.waitForTimeout(700);
      const [stood, b, n] = [await page.evaluate(() => (window as any).boxes()), (await all.nth(i).boundingBox())!, await heard.count()];
      await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
      assert.equal((await heard.after(n))[0], await all.nth(i).textContent());
      assert.deepEqual(await page.evaluate(() => (window as any).down), stood, 'where they stood, with the finger on one');
      await page.waitForTimeout(500);
      assert.equal(await all.nth(i).getAttribute('aria-pressed'), 'true');
    }
    assert.deepEqual(errors, []);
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

  test(`${name}: a session's page and your message look the same in every project and in none, in the dark and in the light`, T, async () => {
    const [ours, theirs] = apart(`orbit-api-${name}`, COLORS[name]!);
    const all = [await session('Payments review', ours), await session('The shop front', theirs), await session('Around the house', 'Home', `${ah.dir}/home`)];
    for (const uid of all) await say(uid, 'What is still open?');
    const { ctx, page, errors } = await open(options, all[0]!);
    /** The theme's own ground there, and what the page, your message and what's round the page are painted in. */
    const looks = async () => ({ own: await themes(page), ...(await page.evaluate((narrow) => {
      const of = (el: Element) => getComputedStyle(el).backgroundColor;
      return { page: of(document.querySelector('.main')!), said: of(document.querySelector('.gui .msg.user .bubble')!), round: of(narrow ? document.documentElement : document.querySelector('.main')!) };
    }, name === 'phone')) });
    const seen: Record<string, Array<Awaited<ReturnType<typeof looks>>>> = { dark: [], light: [] };
    for (const theme of ['dark', 'light'] as const) {
      await wear(page, theme);
      for (const [i, title] of ['Payments review', 'The shop front', 'Around the house'].entries()) {
        await page.evaluate((uid) => void (location.hash = uid), all[i]!);
        await page.locator('.session-head .name', { hasText: title }).waitFor();
        await page.locator('.gui .msg.user .bubble').first().waitFor();
        // Longer than whatever is fetched once the page is idle.
        await page.waitForTimeout(i ? 600 : 2500);
        seen[theme]!.push(await looks());
        await shot(page, `${name}-${theme}-${i + 1}`);
      }
      const [first, ...more] = seen[theme]!;
      assert.deepEqual([first!.page, first!.round], [first!.own, first!.own], `${theme}: the theme's own ground`);
      assert.deepEqual(more, more.map(() => first), theme);
      const reads = await settingsRead(page);
      assert.ok(reads >= 4.5, `${theme}: model and effort read there: ${reads.toFixed(2)}`);
    }
    assert.notEqual(seen.dark![0]!.said, seen.light![0]!.said);
    const mark = (await page.locator('.session-head .session-disc').boundingBox())!;
    assert.deepEqual([mark.width, mark.height], name === 'phone' ? [18, 18] : [34, 34]);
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
  // An answer has an edge, as in a request's card: another with more contrast asked for (test/answers.test.ts says how strong each is).
  const edge = () => page.locator('.gui .msg.agent').last().getByRole('button', { name: 'No', exact: true }).evaluate((el) => getComputedStyle(el).borderTopColor);
  const plain = await edge();
  assert.notEqual(plain, 'rgba(0, 0, 0, 0)');
  await page.emulateMedia({ contrast: 'more' });
  assert.notEqual(await edge(), plain);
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

test('desktop: beside each other, two projects’ sessions and your messages in them look the same, whichever you’re in', T, async () => {
  const [ours, theirs] = apart('orbit-api-panes', 'lantern-panes');
  const [one, two] = [await session('The left one', ours), await session('The right one', theirs)];
  for (const uid of [one, two]) await say(uid, 'What is still open?');
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } }, one);
  await page.keyboard.press('Control+Shift+P');
  await page.locator('dialog.palette-tree[open] input').fill('The right one');
  await page.locator('.palette-tree .cmd-row.on', { hasText: 'The right one' }).waitFor();
  await page.keyboard.press('Meta+Enter');
  const panes = page.locator('.ws-root > .pane');
  await panes.nth(1).locator('.gui .msg.user .bubble').first().waitFor();
  /** As painted, for a pane has no ground of its own: the page just inside its conversation's corner, and your message's own color. */
  const colors = () => Promise.all([0, 1].map(async (n) => {
    const b = (await panes.nth(n).locator('.gui').first().boundingBox())!;
    return { page: `rgb(${(await readPixels(page, [{ x: b.x + 3, y: b.y + b.height / 2 }]))[0]!.join(', ')})`, said: await ground(panes.nth(n).locator('.gui .msg.user .bubble').first()) };
  }));
  const own = await themes(page);
  const alike = async (when: string) => {
    const [left, right] = await colors();
    assert.equal(left!.page, own, when);
    assert.deepEqual(right, left, when);
  };
  await alike('side by side');
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowLeft']) {
    const from = await page.locator('.ws-root > .pane.focused').getAttribute('data-pane');
    await page.keyboard.press(`Control+Shift+${key}`);
    await until(async () => (await page.locator('.ws-root > .pane.focused').getAttribute('data-pane')) !== from, 5000, 'the other has the focus');
    await alike(key);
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
