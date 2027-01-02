// The message box fetches what it opens or shows only at times once the page is up. A part that doesn't come takes nothing with it:
// not the page, not your words or files, and the page never loads itself again for it. Real page → disposable host, a stand-in
// agent. No production state. AH_BOX_SHOTS=<dir> also writes the PR's pictures.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Locator, type Page } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';
import { paste } from './typing.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_BOX_SHOTS;
const agent = fileURLToPath(new URL('../fixtures/session-agent.js', import.meta.url));
const desktop: BrowserContextOptions = { viewport: { width: 1180, height: 760 } };
const phone: BrowserContextOptions = { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } };
const T = { skip, timeout: 90_000 };
let ah: Ah;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-parts-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({
      auth: { mode: 'off' },
      idleAfter: 1,
      presets: [{
        id: 'claude', name: 'Claude', command: `exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude', interruptKeys: ['Escape'],
        models: [{ id: 'opus', name: 'Opus 5.6', args: [], isDefault: true }, { id: 'sonnet', name: 'Sonnet 5.6', args: [] }], modelArgs: ['--model', '{model}'], switchModel: '/model {model}',
      }],
    });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
  if (shots) mkdirSync(shots, { recursive: true });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const windowOf = async (uid: string) => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid);
async function session(label: string): Promise<string> {
  const cwd = `${ah.dir}/files/${label.replace(/\W/g, '-')}`;
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, 'ledger.md'), 'The ledger\n');
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd, label } });
  assert.equal(made.status, 201, made.body);
  const uid = made.json().uid;
  await until(async () => { const w = await windowOf(uid); return ['idle', 'attention'].includes(w?.status) && w.harnessId; }, 20_000, `${label} is up`);
  return uid;
}
const drafted = (uid: string, text: string) => http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text, device: 'iPad', client: 'another-device' } });
const say = (uid: string, text: string) => http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } });

/** How a part doesn't come: the line drops, or the host has it no more. */
type Way = 'dropped' | 503 | 404;

/** The session on screen, without `part` until it's let `come`. */
async function without(part: string, way: Way, options: BrowserContextOptions, uid: string, times = Infinity) {
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  let gone = true;
  let asked = 0;
  await ctx.route(`**/assets/${part}-*.js`, (route) => {
    asked++;
    if (!gone || asked > times) return route.continue();
    return way === 'dropped' ? route.abort('connectionreset') : route.fulfill({ status: way, body: 'Not there' });
  });
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
  let loads = 0;
  page.on('load', () => loads++);
  await page.waitForLoadState('load');
  await page.waitForTimeout(300);
  loads = 0;
  const box = page.getByRole('form', { name: 'Message composer' });
  const words = box.getByRole('textbox', { name: 'Message', exact: true });
  const press = (l: Locator) => (options === phone ? l.tap() : l.click());
  /** The page is as it was: its conversation, its box with `text`, and it didn't load again. */
  const whole = async (text: string, what: string) => {
    await page.waitForTimeout(600);
    assert.equal(await page.getByText('Something broke').count(), 0, `${what}: the page stands`);
    assert.equal(await words.inputValue(), text, `${what}: your words`);
    assert.ok(await page.locator('.gui .msg').first().isVisible(), `${what}: the conversation`);
    assert.equal(loads, 0, `${what}: the page didn't load again`);
    assert.deepEqual(errors, [], what);
  };
  return { ctx, page, box, words, press, whole, asked: () => asked, come: () => void (gone = false) };
}
const picked = (box: Locator, ...names: string[]) => box.locator('input[type=file]').first().setInputFiles(names.map((name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(name) })));
const TEXT = 'Rename the ledger, then its tests';

test("what's fetched ahead with a part of it missing doesn't load the page again; opened, it still gets the new build", T, async () => {
  const uid = await session('Ahead');
  const ctx = await browser.newContext(desktop);
  const page = await ctx.newPage();
  // From before the page's first load on.
  let loads = 0;
  page.on('load', () => loads++);
  const asked: string[] = [];
  page.on('request', (r) => void asked.push(r.url()));
  const wants = (part: string) => until(() => asked.some((url) => url.includes(`/${part}-`)), 15_000, `${part} asked for`);
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await ctx.route('**/assets/launchChange-*.js', (route) => route.fulfill({ status: 503, body: 'Not there' }));
  // The palette comes by itself, after the rest of the first round: while anything is fetched quietly, every miss is. So the settings,
  // which wait for it too, aren't there at all.
  await ctx.route('**/assets/Settings-*.js', (route) => route.fulfill({ status: 503, body: 'Not there' }));
  let go!: () => void;
  const alone = new Promise<void>((r) => (go = r));
  await ctx.route('**/assets/CommandPalette-*.js', async (route) => (await alone, route.continue()));
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await wants('CommandPalette');
  await page.waitForTimeout(1500);
  const came = page.waitForResponse(/CommandPalette-/).then((r) => r.finished());
  go();
  await came;
  await page.waitForTimeout(1000);
  assert.equal(loads, 1, 'the palette (main.tsx)');
  // A session's dialogs, five seconds in.
  await wants('ForkDialog');
  await wants('ContinueDialog');
  await page.waitForTimeout(1500);
  assert.equal(loads, 1, "a session's dialogs (Session.tsx)");
  await page.keyboard.press('Control+Shift+P');
  await until(() => loads === 2, 10_000, 'opened: the new build');
  await ctx.close();
});

for (const [on, options] of [['desktop', desktop], ['phone', phone]] as const) for (const way of ['dropped', 503] as const) {
  test(`${on}, ${way}: a file's tiles don't come: each stands by its name, can be taken out, and goes with your words`, T, async () => {
    const uid = await session(`Tiles ${on} ${way}`);
    const { ctx, page, box, words, press, whole, asked } = await without('AttachmentTiles', way, options, uid);
    await words.fill(TEXT);
    await picked(box, 'notes.txt', 'plan.txt', 'old.txt');
    const tiles = box.locator('.composer-file');
    await until(async () => (await tiles.count()) === 3, 5000, 'a tile for each');
    assert.deepEqual((await tiles.allInnerTexts()).map((t) => t.trim()), ['notes.txt', 'plan.txt', 'old.txt']);
    await until(() => asked() >= 2, 10_000, 'asked for again');
    await whole(`${TEXT} @notes.txt @plan.txt @old.txt `, 'three files in');
    if (shots) await page.screenshot({ path: join(shots, `parts-tiles-${on}.png`) });
    // (Its chip in the words has one of that name too.)
    await press(tiles.getByRole('button', { name: 'Remove old.txt' }));
    await until(async () => (await tiles.count()) === 2, 3000, 'one taken out');
    const left = await words.inputValue();
    assert.equal(left.trimEnd(), `${TEXT} @notes.txt @plan.txt`, 'its name out of your words too');
    // Your own reload finds them there too.
    await page.waitForTimeout(900);
    await page.reload();
    await until(async () => (await tiles.count()) === 2, 20_000, 'after your own reload');
    assert.equal(await page.getByText('Something broke').count(), 0);
    assert.equal((await words.inputValue()).trimEnd(), left.trimEnd());
    await press(box.getByRole('button', { name: 'Send', exact: true }));
    await page.locator('.msg.user', { hasText: TEXT }).first().waitFor({ timeout: 10_000 });
    const sent = await page.locator('.msg.user', { hasText: TEXT }).first().innerText();
    assert.ok(/notes\.txt/.test(sent) && /plan\.txt/.test(sent) && !/old\.txt/.test(sent), `with its files: ${sent}`);
    assert.equal(await tiles.count(), 0);
    await ctx.close();
  });

  test(`${on}, ${way}: a file's tiles come the second time: no page loads again for the first`, T, async () => {
    const uid = await session(`Second ${on} ${way}`);
    const { ctx, page, box, words, whole, asked } = await without('AttachmentTiles', way, options, uid, 1);
    await until(() => asked() >= 1, 10_000, 'fetched ahead, in vain');
    await words.fill(TEXT);
    await picked(box, 'notes.txt');
    await box.locator('.composer-files').getByRole('button', { name: 'Open notes.txt' }).waitFor({ timeout: 15_000 });
    await whole(`${TEXT} @notes.txt `, 'the tile itself');
    assert.ok(page);
    await ctx.close();
  });
}

/** What waits, as the conversation's queue has it. */
for (const [on, options] of [['desktop', desktop], ['phone', phone]] as const) {
  // It's on the host, so it stood in the way of every load: no press of yours needed to lose the page.
  for (const way of ['dropped', 503] as const)
    test(`${on}, ${way}: you write and another device does too, and its card never comes: the page stays, also as you load it again, and the card is there once it comes`, T, async () => {
      const uid = await session(`Theirs ${on} ${way}`);
      const { ctx, page, box, words, whole, asked, come } = await without('OtherWords', way, options, uid);
      await words.fill(TEXT);
      await page.waitForTimeout(900);
      await ctx.setOffline(true);
      await words.fill(`${TEXT} too`);
      await drafted(uid, 'Written on the iPad');
      await ctx.setOffline(false);
      const plain = box.locator('.composer-file-open');
      await plain.waitFor({ timeout: 15_000 });
      await until(() => asked() >= 2, 15_000, 'asked for again');
      const [mine, theirs] = [await words.inputValue(), await plain.innerText()];
      assert.deepEqual([mine, theirs].sort(), [`${TEXT} too`, 'Written on the iPad'].sort(), 'both are there');
      await whole(mine, 'their words');
      for (let n = 0; n < 2; n++) {
        await page.reload({ waitUntil: 'domcontentloaded' });
        await plain.waitFor({ timeout: 20_000 });
        await page.waitForTimeout(1500);
        assert.equal(await page.getByText('Something broke').count(), 0, 'loaded again: the page stands');
        assert.deepEqual([await words.inputValue(), await plain.innerText()], [mine, theirs], 'and both are there');
      }
      come();
      await box.locator('.other-words', { hasText: theirs }).waitFor({ timeout: 45_000 });
      assert.equal(await words.inputValue(), mine);
      await ctx.close();
    });

  test(`${on}: another device's words, a long paste, what waits: each part missing, what it's for is there to use or let go`, T, async () => {
    const uid = await session(`Kept ${on}`);
    // Another device's draft, over your own words.
    let at = await without('OtherWords', 503, options, uid);
    await at.words.fill(TEXT);
    await at.page.waitForTimeout(900);
    await at.page.context().setOffline(true);
    await at.words.fill(`${TEXT} too`);
    await drafted(uid, 'Written on the iPad');
    await at.page.context().setOffline(false);
    const theirs = at.box.getByRole('button', { name: 'Written on the iPad', exact: true }).or(at.box.getByRole('button', { name: `${TEXT} too`, exact: true }));
    await theirs.first().waitFor({ timeout: 15_000 });
    await at.whole(await at.words.inputValue(), 'another draft');
    const before = await at.words.inputValue();
    await at.press(theirs.first());
    await until(async () => (await at.words.inputValue()) !== before, 3000, 'put in the box');
    await at.ctx.close();
    await drafted(uid, '');
    // A long paste: a pill or tile of its own.
    at = await without('SnippetChips', 503, options, uid);
    await at.words.fill('');
    await at.words.fill('Read this');
    await paste(at.page, at.words, `First of many\n${'x'.repeat(4990)}\nthe end`);
    const tile = at.box.locator('.composer-file', { hasText: 'First of many' });
    await tile.waitFor({ timeout: 5000 });
    await at.whole('Read this', 'a long paste');
    await at.press(tile.getByRole('button', { name: /^Remove/ }));
    await tile.waitFor({ state: 'detached' });
    await at.words.fill('');
    await at.page.waitForTimeout(600);
    await at.ctx.close();
    // What waits for the turn's end.
    at = await without('QueueTray', 503, options, uid);
    await say(uid, 'SLOW 40000');
    await until(async () => (await windowOf(uid)).status === 'busy', 20_000, 'at work');
    await at.words.fill('Then tag it');
    await at.press(at.box.getByRole('button', { name: /^Send/ }).first());
    await at.box.locator('.queue-fold', { hasText: 'Then tag it' }).waitFor({ timeout: 10_000 });
    await until(() => at.asked() >= 2, 15_000, 'asked for again');
    await at.whole('', 'what waits');
    assert.equal(await at.box.locator('.queue-fold', { hasText: 'Then tag it' }).count(), 1, 'its line stays');
    at.come();
    await at.box.locator('button.queue-fold').waitFor({ timeout: 45_000 });
    await at.ctx.close();
  });

  test(`${on}: what a press opens doesn't come: it says so where you opened it, and Try again brings it`, T, async () => {
    const uid = await session(`Opened ${on}`);
    for (const [part, name, dialog] of [['AddMenu', 'Add to message', 'menu'], ['WhenMenu', /^When it goes/, 'menu'], ['pickerPages', /^Session settings/, 'dialog'], ['launchChange', /^Session settings/, 'dialog']] as const) {
      if (part === 'WhenMenu') {
        await say(uid, 'SLOW 40000');
        await until(async () => (await windowOf(uid)).status === 'busy', 20_000, 'at work');
      }
      const { ctx, page, box, words, press, whole, come } = await without(part, 503, options, uid);
      const text = part === 'AddMenu' ? '' : TEXT;
      await words.fill(text);
      await press(box.getByRole('button', { name }).first());
      const said = box.getByRole('alert').filter({ hasText: 'couldn’t load' });
      await said.waitFor({ timeout: 5000 });
      await whole(text, part);
      if (shots) await page.screenshot({ path: join(shots, `parts-${part}-${on}.png`) });
      await press(said.getByRole('button', { name: 'Try again' }));
      await said.getByRole('button', { name: 'Try again' }).waitFor();
      come();
      await press(said.getByRole('button', { name: 'Try again' }));
      await said.waitFor({ state: 'detached', timeout: 5000 });
      await box.locator('[role^="menuitem"], .picker button, .composer-options-head').first().waitFor();
      assert.ok(await page.evaluate((role) => !!document.activeElement?.closest(`[role="${role}"]`), dialog) || on === 'phone', `${part}: what you opened has the keys`);
      await whole(text, part);
      await ctx.close();
    }
  });

  test(`${on}: what a choice of model does is late: there's nothing to choose till it's here, then a choice is done on the spot, once`, T, async () => {
    for (const from of on === 'phone' ? ['the settings'] : ['the settings', 'the palette']) {
      // One each: the first one's draft, from the host, would come as the second fills its box, and stand before what's filled in.
      const uid = await session(`Model ${on} ${from}`);
      const { ctx, page, box, words, press, whole } = await without('launchChange', 503, options, uid, 0);
      const posts: unknown[] = [];
      await ctx.route(`**/api/sessions/${uid}/switch`, (route) => (posts.push(route.request().postDataJSON()), route.fulfill({ json: { outcome: 'delivered' } })));
      let go!: () => void;
      const here = new Promise<void>((r) => (go = r));
      let held = 0;
      await ctx.route('**/assets/launchChange-*.js', async (route) => (held++, await here, route.continue()));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await words.fill(TEXT);
      const sonnet = page.getByRole(from === 'the palette' ? 'option' : 'button', { name: /Sonnet 5\.6/ });
      const menu = page.getByRole('dialog', { name: 'Session settings' });
      if (from === 'the palette') await page.keyboard.press('Control+Shift+P');
      else await press(box.getByRole('button', { name: /^Session settings/ }));
      await until(() => held > 0, 10_000, `${from}: its code asked for`);
      await page.waitForTimeout(600);
      assert.equal(await page.locator('.picker button, .palette-tree [role="option"]').count(), 0, `${from}: nothing to choose yet`);
      go();
      if (from === 'the palette') await page.getByRole('dialog').getByRole('combobox').fill('Sonnet');
      else await press(menu.getByRole('button', { name: /^Model/ }));
      await press(sonnet.first());
      await until(() => posts.length > 0, 1000, `${from}: done`);
      await page.waitForTimeout(500);
      assert.deepEqual(posts, [{ model: 'sonnet' }], from);
      assert.equal(await words.inputValue(), TEXT);
      await ctx.close();
    }
  });

  // What draws the list, and what looks for what's in it: neither is there without the other.
  for (const part of ['Finder', 'suggestions'] as const) test(`${on}: the list for @ doesn't come (${part}): it says so over your words, and Enter does what Send says`, T, async () => {
    const uid = await session(`Names ${on} ${part}`);
    const { ctx, page, box, words, press, whole, come } = await without(part, 'dropped', options, uid);
    await words.click();
    await page.keyboard.type('Read @');
    const said = box.getByRole('alert').filter({ hasText: 'couldn’t load' });
    await said.waitFor({ timeout: 15_000 });
    await whole('Read @', '@');
    if (shots) await page.screenshot({ path: join(shots, `parts-names-${on}.png`) });
    if (on === 'desktop') {
      await page.keyboard.press('Enter');
      await page.locator('.msg.user', { hasText: 'Read @' }).first().waitFor({ timeout: 10_000 });
      await words.fill('');
      await page.keyboard.type('Read @');
      await said.waitFor();
    }
    come();
    await press(said.getByRole('button', { name: 'Try again' }));
    await box.getByRole('option').first().waitFor({ timeout: 10_000 });
    await ctx.close();
  });

  test(`${on}: what "/" and "#" find comes late: your words go on, and the list is for them as they are by then`, T, async () => {
    const other = await session(`Harbour ${on}`);
    const uid = await session(`Late ${on}`);
    const { ctx, page, box, words } = await without('suggestions', 503, options, uid, 0);
    // (Nothing more typed: it's for what stands there already.)
    for (const [typed, more, chosen] of [['/comp', '', '/compact '], ['/co', 'mpact', '/compact '], ['Ask #har', `bour ${on}`.slice(0, 4), `Ask #${other} `]]) {
      let go!: () => void;
      const here = new Promise<void>((r) => (go = r));
      let held = 0;
      await ctx.unroute('**/assets/suggestions-*.js');
      await ctx.route('**/assets/suggestions-*.js', async (route) => (held++, await here, route.continue()));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await words.waitFor({ timeout: 20_000 });
      await words.fill('');
      await words.click();
      await page.keyboard.type(typed, { delay: 40 });
      await until(() => held > 0, 10_000, `${typed}: it's asked for`);
      await page.waitForTimeout(400);
      assert.equal(await box.getByRole('option').count(), 0, `${typed}: no list yet`);
      assert.equal(await box.getByRole('alert').count(), 0, `${typed}: nor is it missing`);
      assert.equal(await words.getAttribute('aria-controls'), null, `${typed}: the keys are the box's`);
      // It comes in the middle of a word.
      await page.keyboard.type(more.slice(0, 2), { delay: 40 });
      go();
      await page.keyboard.type(more.slice(2), { delay: 40 });
      await box.getByRole('option').first().waitFor({ timeout: 10_000 });
      assert.equal(await words.inputValue(), typed + more, 'every letter, once and in its place');
      // A phone's Return is for paragraphs: there you tap it.
      if (on === 'phone') await box.getByRole('option', { selected: true }).tap();
      else await page.keyboard.press('Enter');
      await until(async () => (await words.inputValue()) === chosen, 5_000, `${typed}: what's chosen stands for it`);
      assert.equal(await page.locator('.msg.user', { hasText: typed }).count(), 0, 'and nothing was sent');
      assert.ok(await words.evaluate((e) => e === document.activeElement), 'the box has the keys');
    }
    await page.waitForTimeout(300);
    await ctx.close();
  });

  test(`${on}: what "/" finds fails once, and the host's commands once: the next try brings them, and the page stays`, T, async () => {
    const uid = await session(`Once ${on}`);
    const { ctx, page, box, words, whole, asked } = await without('suggestions', 'dropped', options, uid, 1);
    let commands = 0;
    await ctx.route(`**/api/sessions/${uid}/commands*`, (route) => (commands++ ? route.continue() : route.fulfill({ status: 503, body: '{}' })));
    await words.click();
    await page.keyboard.type('/');
    await until(() => asked() > 1, 20_000, 'asked for again');
    await until(() => commands > 0, 10_000, 'the commands asked for');
    await page.waitForTimeout(300);
    assert.equal(await box.getByRole('option').count(), 0, 'none came');
    await page.keyboard.type('co');
    await box.getByRole('option', { name: /\/compact/ }).waitFor({ timeout: 5_000 });
    await whole('/co', 'once');
    await ctx.close();
  });

  test(`${on}: "/" as the first thing on a page just loaded: every letter stays, and the list comes`, T, async () => {
    const uid = await session(`At once ${on}`);
    const { ctx, page, box, words } = await without('nothing', 503, options, uid, 0);
    await page.reload({ waitUntil: 'commit' });
    await words.waitFor({ timeout: 20_000 });
    await words.focus();
    await page.keyboard.type('/comp');
    await box.getByRole('option', { name: /\/compact/ }).waitFor({ timeout: 10_000 });
    assert.equal(await words.inputValue(), '/comp');
    await page.keyboard.press('Tab');
    await until(async () => (await words.inputValue()) === '/compact ', 5_000, 'taken');
    await ctx.close();
  });

  test(`${on}: a list you scrolled comes back to what Enter takes as you type on`, T, async () => {
    const uid = await session(`Scrolled ${on}`);
    const { ctx, page, box, words } = await without('nothing', 503, options, uid, 0);
    await words.click();
    await page.keyboard.type('/');
    const taken = box.getByRole('option', { selected: true });
    await taken.waitFor({ timeout: 10_000 });
    await box.getByRole('option').last().scrollIntoViewIfNeeded();
    const inSight = () => taken.evaluate((e) => {
      const [row, list] = [e.getBoundingClientRect(), e.closest('[role="listbox"]')!.getBoundingClientRect()];
      return row.top >= list.top - 1 && row.bottom <= list.bottom + 1;
    });
    assert.equal(await inSight(), false, 'scrolled away from it');
    // Its own first letter: it stays the best one, so nothing about which row is taken changes.
    const best = (await taken.locator('.suggest-label').innerText()).trim();
    await page.keyboard.type(best[1]);
    await until(async () => (await words.inputValue()) === best.slice(0, 2), 2_000, 'typed');
    assert.equal((await taken.locator('.suggest-label').innerText()).trim(), best, 'the same row');
    await until(inSight, 3_000, 'the row Enter takes is in sight');
    await ctx.close();
  });

  if (on === 'desktop') test('the palette has its rows of waiting messages and of projects, and each does what it says', T, async () => {
    const uid = await session('Palette rows');
    const { ctx, page, words } = await without('nothing', 503, options, uid, 0);
    await say(uid, 'SLOW 60000');
    await until(async () => (await windowOf(uid))?.status === 'busy', 15_000, 'it works');
    assert.equal((await say(uid, 'Then the harbour lights')).json().outcome, 'queued');
    await until(async () => (await windowOf(uid))?.queued === 1, 10_000, 'one waits');
    await page.waitForTimeout(500);
    const palette = async (find: string) => {
      await page.keyboard.press('Control+Shift+P');
      await page.getByRole('dialog').getByRole('combobox').fill(find);
    };
    await palette('harbour lights');
    const option = (name: RegExp) => page.getByRole('option', { name }).first();
    await option(/harbour lights/).waitFor({ timeout: 10_000 });
    if (!(await option(/Edit/).isVisible().catch(() => false))) await option(/harbour lights/).click();
    await option(/Edit/).click();
    await until(async () => (await words.inputValue()) === 'Then the harbour lights', 10_000, 'back in the box');
    await until(async () => (await windowOf(uid))?.queued === 0, 10_000, 'and out of the queue');
    await words.fill('');
    const before = (await http(ah, 'GET', '/api/state')).json().windows.length;
    await palette('New Claude');
    await option(/New Claude/).click();
    await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.length === before + 1, 15_000, 'a session starts in that project');
    await ctx.close();
  });

  test(`${on}: Try again pressed while the page is trying by itself gets a try of its own`, T, async () => {
    const uid = await session(`Again ${on}`);
    const { ctx, page, box, words, press } = await without('Finder', 'dropped', options, uid);
    await words.click();
    await page.keyboard.type('Read @');
    const again = box.getByRole('alert').getByRole('button', { name: 'Try again' });
    await again.waitFor({ timeout: 15_000 });
    // Its next try is on its way and fails late: that's when you press, with the line back by then.
    let fails!: () => void;
    const late = new Promise<void>((r) => (fails = r));
    let held = 0, after = 0;
    await ctx.route('**/assets/Finder-*.js', async (route) => (held ? (after++, route.continue()) : (held++, await late, route.abort('connectionreset'))));
    await words.fill('');
    await page.keyboard.type('Read @');
    // (At once as the list is asked for again, or ten seconds later if the try before was still under way.)
    await until(() => held > 0, 15_000, 'it tries by itself');
    await press(again);
    await page.waitForTimeout(100);
    assert.equal(after, 0, 'one at a time');
    fails();
    await box.getByRole('option').first().waitFor({ timeout: 5000 });
    assert.equal(after, 1, 'asked for once');
    await ctx.close();
  });

  test(`${on}: all the height can't be had: it says so, and the page stays`, T, async () => {
    const uid = await session(`Height ${on}`);
    const long = Array.from({ length: 14 }, (_, i) => `Point ${i + 1}`).join('\n');
    const at = await without('wholeBox', 503, options, uid);
    await at.words.fill(long);
    await at.press(at.box.getByRole('button', { name: 'All the height for your message' }));
    await at.page.getByText('Couldn’t make it taller').first().waitFor({ timeout: 5000 });
    await at.whole(long, 'all the height');
    await at.words.fill('');
    await at.page.waitForTimeout(600);
    await at.ctx.close();
  });
}
