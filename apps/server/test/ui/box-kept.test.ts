// What's kept beside the words in a session's box: a message that couldn't go stands in the conversation as an outline, to send again
// or change; another device's draft is a card over your words, which Swap trades. Real page → disposable host, a stand-in agent.
// No production state. AH_BOX_SHOTS=<dir> also writes the PR's pictures.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Locator, type Page, type Route } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { chrome } from './reviewHost.ts';
import { edit, empty } from './typing.ts';
import { withoutWorker } from './withoutWorker.ts';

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
  scratch = mkdtempSync(join(tmpdir(), 'ah-kept-'));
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
        models: [{ id: 'opus', name: 'Opus 5.6', args: [], isDefault: true }, { id: 'sonnet', name: 'Sonnet 5.6', args: [] }], modelArgs: ['--model', '{model}'], effort: { args: ['--effort', '{level}'], levels: ['medium', 'high'] },
      }],
    });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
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

async function session(label: string): Promise<string> {
  const cwd = `${ah.dir}/files/${label.replace(/\W/g, '-')}`;
  mkdirSync(cwd, { recursive: true });
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd, label } });
  assert.equal(made.status, 201, made.body);
  const uid = made.json().uid;
  await until(async () => { const w = await windowOf(uid); return ['idle', 'attention'].includes(w?.status) && w.harnessId; }, 20_000, `${label} is up`);
  return uid;
}

async function open(options: BrowserContextOptions, uid: string, theme: 'light' | 'dark' = 'dark') {
  const ctx = await browser.newContext({ ...options, colorScheme: theme });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((theme) => {
    localStorage.setItem('ah.view', 'gui');
    localStorage.setItem('ah.theme', theme);
  }, theme);
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
  const box = page.getByRole('form', { name: 'Message composer' });
  return { ctx, page, errors, box, words: box.getByRole('textbox', { name: 'Message', exact: true }) };
}
const still = (l: Locator) => l.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))).then(() => {}));
const at = async (l: Locator) => (await l.boundingBox())!;
const shot = async (page: Page, name: string) => void (shots && (await page.waitForTimeout(350), await page.screenshot({ path: join(shots, `${name}.png`) })));
const say = (uid: string, text: string) => http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } });
const waits = async (uid: string) => ((await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json() as Array<{ text: string }>).map((q) => q.text);
const refuse = (r: Route) => r.fulfill({ status: 500, json: { error: 'it broke' } });
const drafted = (uid: string, text: string, device: string) => http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text, device, client: 'another-device' } });

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: a message that couldn't go stands where it would, the box empty: sent again as itself, changed, or let go`, T, async () => {
    const uid = await session(`Unsent ${name}`);
    const { ctx, page, errors, box, words } = await open(options, uid);
    const press = (l: Locator) => (name === 'phone' ? l.tap() : l.click());
    const ids: string[] = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /\/send$/.test(r.url())) ids.push(r.postDataJSON().id); });
    await page.route('**/api/sessions/*/send', refuse);
    const go = async (text: string) => { await words.fill(text); await press(box.getByRole('button', { name: 'Send', exact: true })); };
    await go('Add a part for Linux too');
    const it = page.locator('.msg.not-sent');
    await it.waitFor();
    await still(it);
    assert.equal(await words.inputValue(), '', 'the box is free');
    assert.equal(await box.locator('.failed-draft').count(), 0, 'and says nothing about it');
    const [bubble, form] = [await at(it.locator('.bubble')), await at(box)];
    const acts = it.getByRole('button');
    assert.deepEqual(await acts.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? el.textContent)), ['Send again', 'Change it', 'Delete unsent message']);
    const foot = await at(it.locator('.not-sent-acts'));
    assert.ok(foot.y >= bubble.y + bubble.height && foot.y + foot.height <= form.y, `under it, in sight over the box: ${JSON.stringify({ bubble, foot, form })}`);
    if (name === 'phone') for (const b of await acts.all()) { const r = await at(b); assert.ok(r.width >= 44 && r.height >= 44, JSON.stringify(r)); }
    await page.locator('.toast').first().waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {});
    await shot(page, `${name}-not-sent`);
    // Changed: in the box, and no longer there.
    await press(it.getByRole('button', { name: 'Change it' }));
    await until(async () => (await words.inputValue()) === 'Add a part for Linux too', 5000, 'in the box');
    assert.equal(await it.count(), 0);
    await go('Add a part for Linux and Windows');
    await it.getByText('Add a part for Linux and Windows').waitFor();
    // Let go, and back.
    await press(it.getByRole('button', { name: 'Delete unsent message' }));
    await it.waitFor({ state: 'detached' });
    await press(page.locator('.toast', { hasText: 'Unsent message deleted' }).getByRole('button', { name: 'Undo' }));
    await it.waitFor();
    // Sent again: the same message, and what's in the box stays there.
    await page.unroute('**/api/sessions/*/send', refuse);
    await words.fill('something else by now');
    const before = ids.length;
    await press(it.getByRole('button', { name: 'Send again' }));
    await it.waitFor({ state: 'detached' });
    await until(() => ids.length === before + 1, 5000, 'sent');
    assert.equal(ids.at(-1), ids.at(-2), 'under its own id');
    assert.equal(await words.inputValue(), 'something else by now');
    await page.locator('.gui .msg.user:not(.pending)', { hasText: 'Add a part for Linux and Windows' }).waitFor({ timeout: 15_000 });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

for (const [name, options, theme] of [['desktop', desktop, 'light'], ['phone', phone, 'dark']] as const)
  test(`${name}: refused while you read further up, the box says so in one line, and a press brings you there`, T, async () => {
    const uid = await session(`Read back ${name}`);
    const { ctx, page, errors, box, words } = await open(options, uid, theme);
    const press = (l: Locator) => (name === 'phone' ? l.tap() : l.click());
    let answer!: () => void;
    const later = new Promise<void>((r) => (answer = r));
    await page.route('**/api/sessions/*/send', async (route) => (await later, refuse(route)));
    await words.fill('Say what delivery costs, too, before the last page');
    await press(box.getByRole('button', { name: 'Send', exact: true }));
    // Reading on while it's under way.
    const chat = page.locator('.gui-scroll');
    await page.waitForTimeout(600);
    await page.mouse.move(195, 300);
    await chat.dispatchEvent('wheel', { deltaY: -900 });
    await chat.evaluate((el) => el.scrollBy(0, -1200));
    await page.waitForTimeout(300);
    const line = box.getByRole('button', { name: /^Not sent: Say what delivery costs/ });
    assert.equal(await line.count(), 0, 'nothing is wrong yet');
    const before = await chat.evaluate((el) => el.scrollTop);
    answer();
    await line.waitFor({ timeout: 8000 });
    assert.ok(Math.abs((await chat.evaluate((el) => el.scrollTop)) - before) <= 2, 'what you read stays where it is');
    const [l, w, form] = [await at(line), await at(words), await at(box)];
    assert.ok(l.y > form.y && l.y + l.height <= w.y + 1 && l.height >= 44 && l.height < 60, `one line, in the box over your words: ${JSON.stringify({ l, w, form })}`);
    await page.locator('.toast').first().waitFor({ state: 'detached', timeout: 20_000 }).catch(() => {});
    assert.equal(await line.count(), 1, 'the notice gone, it still says so');
    await shot(page, `${name}-kept-aside`);
    await press(line);
    await line.waitFor({ state: 'detached' });
    // And stays away: the room it leaves is enough for the message.
    for (let i = 0; i < 12; i++) await page.waitForTimeout(100).then(async () => assert.equal(await line.count(), 0, 'it doesn’t come and go'));
    const it = page.locator('.msg.not-sent');
    await page.waitForTimeout(500);
    const acts = await at(it.locator('.not-sent-acts'));
    assert.ok(acts.y > 0 && acts.y + acts.height <= (await at(box)).y + 1, 'there it is, over the box');
    // Two of them, by keys: the keyboard goes along, and an Enter pressed twice sends neither.
    await words.fill('And the same for pick-up');
    await press(box.getByRole('button', { name: 'Send', exact: true }));
    await until(async () => (await it.count()) === 2, 8000, 'two');
    await page.waitForTimeout(400);
    await chat.dispatchEvent('wheel', { deltaY: -900 });
    await chat.evaluate((el) => el.scrollBy(0, -1500));
    const both = box.getByRole('button', { name: /^2 messages not sent/ });
    await both.waitFor({ timeout: 5000 });
    if (name === 'desktop') {
      await both.focus();
      await page.waitForTimeout(700);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(150);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.activeElement?.matches('.msg.not-sent'), null, { timeout: 3000 });
      await page.waitForTimeout(500);
      assert.equal(await it.count(), 2);
    } else await press(both);
    await both.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: a short message refused right after a long one was in the box: said once, in the conversation where you see it`, T, async () => {
    const uid = await session(`Once ${name}`);
    const { ctx, page, errors, box, words } = await open(options, uid);
    await page.route('**/api/sessions/*/send', refuse);
    // Every line the box ever had for it, however short.
    await page.evaluate(() => {
      const w = window as unknown as { asides: number };
      w.asides = 0;
      new MutationObserver((all) => all.forEach((m) => m.addedNodes.forEach((n) => { if (n instanceof HTMLElement && (n.matches('.kept-aside') || n.querySelector('.kept-aside'))) w.asides++; }))).observe(document.body, { childList: true, subtree: true });
    });
    await words.fill(Array.from({ length: 14 }, (_, i) => `Point ${i + 1}: keep the total in sight`).join('\n'));
    await page.waitForTimeout(800);
    await words.fill('Never mind, only the first');
    const send = box.getByRole('button', { name: 'Send', exact: true });
    await (name === 'phone' ? send.tap() : send.click());
    const it = page.locator('.msg.not-sent');
    await it.waitFor();
    await page.waitForTimeout(1500);
    const [foot, form] = [await at(it.locator('.not-sent-acts')), await at(box)];
    assert.ok(foot.y + foot.height <= form.y + 1, `in sight over the box: ${JSON.stringify({ foot, form })}`);
    assert.equal(await box.locator('.kept-aside').count(), 0, 'not in the box as well');
    assert.equal(await page.evaluate(() => (window as unknown as { asides: number }).asides), 0, 'at no moment');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: gone to another session and back, the line for a message out of sight is there again, each session's its own`, T, async () => {
    const [one, two] = [await session(`One ${name}`), await session(`Two ${name}`)];
    const { ctx, page, errors, box, words } = await open(options, one);
    const press = (l: Locator) => (name === 'phone' ? l.tap() : l.click());
    await page.route('**/api/sessions/*/send', refuse);
    const chat = page.locator('.gui-scroll');
    const upFrom = async () => {
      await chat.dispatchEvent('wheel', { deltaY: -900 });
      await chat.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 900 && el.scrollBy(0, -1200));
    };
    const go = async (uid: string) => {
      await page.evaluate((to) => void (location.hash = to), uid);
      await page.locator('.gui .msg').first().waitFor();
      await page.waitForTimeout(900);
      await upFrom();
    };
    const line = (text: string) => box.getByRole('button', { name: `Not sent: ${text}`, exact: true });
    const fails = async (text: string) => {
      await words.fill(text);
      await press(box.getByRole('button', { name: 'Send', exact: true }));
      await page.locator('.msg.not-sent', { hasText: text }).waitFor();
      await upFrom();
      await line(text).waitFor({ timeout: 5000 });
    };
    await fails('Said in the first');
    await go(two);
    assert.equal(await box.locator('.kept-aside').count(), 0, 'nothing failed here');
    await fails('Said in the second');
    for (const [uid, text] of [[one, 'Said in the first'], [two, 'Said in the second'], [one, 'Said in the first']] as const) {
      await go(uid);
      await line(text).waitFor({ timeout: 4000 });
      assert.equal(await box.locator('.kept-aside').count(), 1);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });

for (const [name, options, theme] of [['desktop', desktop, 'light'], ['phone', phone, 'dark']] as const)
  test(`${name}: another device's draft is a card over your words, three lines of it, and Swap trades the two`, T, async () => {
    const uid = await session(`Drafts ${name}`);
    const { ctx, page, errors, box, words } = await open(options, uid, theme);
    const press = (l: Locator) => (name === 'phone' ? l.tap() : l.click());
    const theirs = `Shorten the part about the total: what it does first, then how to set it up. ${'Then the notes, line by line. '.repeat(12)}`.trim();
    await press(words);
    await words.fill('Add a part for Linux too');
    await until(async () => (await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft?.text === 'Add a part for Linux too', 8000, 'saved');
    // By its name, here where nobody signs in: not the one this page has.
    const other = name === 'phone' ? 'Mac' : 'iPhone';
    await drafted(uid, theirs, other);
    await page.waitForTimeout(1500);
    await words.press('End');
    await words.pressSequentially(', and Windows');
    const card = box.locator('.other-words');
    await card.waitFor({ timeout: 8000 });
    assert.ok((await card.locator('.hint').innerText()).startsWith(`From ${other}, `));
    const [c, w, b, form] = [await at(card), await at(words), await at(card.locator('bdi')), await at(box)];
    assert.ok(c.y > form.y && c.y + c.height <= w.y + 1 && c.x > form.x && c.x + c.width < form.x + form.width, 'in the box, over your words');
    const line = await card.locator('bdi').evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
    assert.equal(Math.round(b.height / line), 3, 'three lines of it');
    const swap = card.getByRole('button', { name: 'Swap' });
    if (name === 'phone') for (const l of await card.getByRole('button').all()) { const r = await at(l); assert.ok(r.width >= 44 && r.height >= 44, JSON.stringify(r)); }
    await shot(page, `${name}-two-drafts`);
    await press(swap);
    await until(async () => (await words.inputValue()) === theirs, 5000, 'theirs in the box');
    await until(async () => (await card.locator('bdi').innerText()) === 'Add a part for Linux too, and Windows', 5000, 'yours in the card');
    await press(swap);
    await until(async () => (await words.inputValue()) === 'Add a part for Linux too, and Windows', 5000, 'and back');
    // With nothing in the box there's nothing to trade.
    await words.fill('');
    await card.getByRole('button', { name: 'Use' }).waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  });

for (const changed of [true, false])
  test(`phone: it looked lost and the host had it, its answer was: ${changed ? 'changed, the new one goes under an id of its own and the old one never' : 'sent as it was, it stays the one it is'}`, T, async () => {
    const uid = await session(`Arrived ${changed}`);
    assert.equal((await say(uid, 'SLOW 15000 refactor')).status, 200);
    await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
    const { ctx, page, box, words } = await open(phone, uid);
    const [old, fresh] = ['Add a part for Linux too', 'Add a part for Linux and Windows'];
    const ids: string[] = [];
    let cut = false;
    await page.route('**/api/**', async (route) => {
      const r = route.request();
      const sends = r.method() === 'POST' && /\/send$/.test(r.url());
      if (sends) ids.push(r.postDataJSON().id);
      // The first one gets there, and with its answer the line is gone.
      if (sends && !cut && ids.length === 1) (cut = true), await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: r.postDataJSON() });
      return cut ? route.abort('internetdisconnected') : route.continue();
    });
    await words.fill(old);
    await box.getByRole('button', { name: /^Send/ }).tap();
    const kept = page.locator('.msg.not-sent', { hasText: old });
    await kept.waitFor({ timeout: 30_000 });
    assert.deepEqual(await waits(uid), [old], 'the host has it');
    await kept.getByRole('button', { name: 'Change it' }).tap();
    await until(async () => (await words.inputValue()) === old, 5000, 'in the box');
    if (changed) await words.fill(fresh);
    cut = false;
    const tried = ids.length;
    await box.getByRole('button', { name: /^Send/ }).tap();
    await until(() => ids.length > tried, 10_000, 'sent');
    await until(async () => (await waits(uid)).join() === (changed ? fresh : old), 10_000, 'one waits, and only that');
    assert.equal(ids.at(-1) === ids[0], !changed, 'its id');
    // The turn over, it goes in: that one, once.
    const said = async () => (await page.locator('.gui .msg.user:not(.pending)').allInnerTexts()).filter((t) => t.includes('Add a part for Linux')).map((t) => t.split('\n')[0]);
    await until(async () => (await said()).length > 0 && !(await waits(uid)).length, 30_000, 'it went in');
    await page.waitForTimeout(2500);
    assert.deepEqual(await said(), [changed ? fresh : old]);
    assert.equal(await page.locator('.msg.not-sent').count(), 0);
    await ctx.close();
  });

test('desktop: a waiting message, changed, that couldn’t go: sent again it goes back to its place', T, async () => {
  const uid = await session('Place');
  await say(uid, 'SLOW 120000 refactor');
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
  for (const text of ['first', 'second', 'third']) await say(uid, text);
  const { ctx, page, errors, box, words } = await open(desktop, uid);
  await box.locator('.queue-behind', { hasText: '+2' }).waitFor();
  await box.locator('.queue-fold').click();
  await box.getByRole('button', { name: 'Change: second' }).click();
  await until(async () => (await words.inputValue()) === 'second', 5000, 'in the box');
  await page.route('**/api/sessions/*/send', refuse);
  await words.fill('second, changed');
  await box.getByRole('button', { name: 'Send after this turn' }).click();
  const it = page.locator('.msg.not-sent', { hasText: 'second, changed' });
  await it.waitFor();
  assert.deepEqual(await waits(uid), ['first', 'third']);
  await page.unroute('**/api/sessions/*/send', refuse);
  await it.getByRole('button', { name: 'Send again' }).click();
  await until(async () => (await waits(uid)).join() === 'first,second, changed,third', 10_000, 'between the two');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// It looks lost, and the host has it: the line is cut as it arrives. Such a message is the one it is by its own id, wherever its words are meanwhile.
async function losing(page: Page, uid: string, press: (l: Locator) => Promise<void>) {
  const sent: Array<{ id: string; text: string }> = [];
  /** The ids of those that never left. */
  const kept = new Set<string>();
  let [next, cut] = [false, false];
  await page.route('**/api/**', async (route) => {
    const r = route.request();
    const sends = r.method() === 'POST' && r.url().endsWith(`/${uid}/send`);
    if (cut && sends) kept.add(r.postDataJSON().id);
    if (!cut && sends) {
      sent.push(r.postDataJSON());
      if (next) [next, cut] = [false, true], await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: r.postDataJSON() });
    }
    return cut ? route.abort('internetdisconnected') : route.continue();
  });
  const [box, words] = [page.getByRole('form', { name: 'Message composer' }), page.getByRole('textbox', { name: 'Message', exact: true })];
  const send = () => press(box.getByRole('button', { name: /^Send/ }).first());
  const outline = (text: string) => page.locator('.msg.not-sent', { hasText: text });
  return {
    sent, send, outline,
    /** The host has it, and it stands as one that may have been sent. */
    async lose(text: string) {
      next = true;
      await words.fill(text);
      await send();
      await outline(text).waitFor({ timeout: 30_000 });
      cut = false;
    },
    away: (is: boolean) => void (cut = is),
    async change(text: string) {
      await press(outline(text).getByRole('button', { name: 'Change it' }));
      await until(async () => (await words.inputValue()) === text, 5000, `${text}: in the box`);
    },
    /** It never reached the host, and stands the same. Returns its id. */
    async never(text: string) {
      cut = true;
      kept.clear();
      await words.fill(text);
      await send();
      await outline(text).waitFor({ timeout: 30_000 });
      cut = false;
      assert.equal(kept.size, 1, 'one message, however often it was tried');
      return [...kept][0]!;
    },
    async again(text: string) {
      const n = sent.length;
      if ((await words.inputValue()) !== text) await edit(page, words, text);
      await send();
      await until(() => sent.length > n, 10_000, `${text}: sent`);
      return sent.at(-1)!;
    },
    async reload() {
      const was = await words.inputValue();
      await until(async () => ((await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft?.text ?? '') === was, 8000, 'on the host');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
      await until(async () => (await words.inputValue()) === was, 8000, 'in the box again');
      await page.waitForTimeout(500);
    },
  };
}
async function busy(label: string) {
  const uid = await session(label);
  await say(uid, 'SLOW 120000 refactor');
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
  return uid;
}
/** These wait for it, in this order, and a moment later no other has come. */
async function onlyWaits(uid: string, texts: string[]) {
  await until(async () => (await waits(uid)).join() === texts.join(), 10_000, '').catch(() => {});
  await new Promise((r) => setTimeout(r, 700));
  assert.deepEqual(await waits(uid), texts);
}
const press = (name: string) => (l: Locator) => (name === 'phone' ? l.tap() : l.click());

for (const reloaded of [false, true])
  for (const changed of [false, true])
    test(`desktop: two that looked lost, both taken to change, swapped${reloaded ? ', the page loaded again' : ''}: each goes ${changed ? 'as what it became, and never as it was' : 'as the one it is, once'}`, T, async () => {
      const uid = await busy(`Two ${reloaded} ${changed}`);
      const { ctx, page, errors, box } = await open(desktop, uid);
      const m = await losing(page, uid, press('desktop'));
      const [one, two] = ['Add a part for Linux too', 'Add a part for the Mac too'];
      for (const text of [one, two]) await m.lose(text);
      assert.deepEqual(await waits(uid), [one, two], 'the host has both');
      for (const text of [one, two]) await m.change(text);
      if (reloaded) await m.reload();
      const card = box.locator('.other-words');
      await card.getByRole('button', { name: 'Swap' }).click();
      await card.getByText(two).waitFor();
      if (reloaded) await m.reload();
      const became = (text: string) => (changed ? `${text}, and test it` : text);
      const ids = [await m.again(became(one))];
      await card.getByRole('button', { name: 'Use' }).click();
      await card.waitFor({ state: 'detached' });
      ids.push(await m.again(became(two)));
      await onlyWaits(uid, [one, two].map(became));
      assert.deepEqual(ids.map((s, i) => s.id === m.sent[i]!.id), [!changed, !changed], 'its id');
      assert.equal(await page.locator('.msg.not-sent').count(), 0);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

for (const changed of [false, true])
  test(`phone: it looked lost and the host had it, taken to change, and the page loaded again: ${changed ? 'changed, the old one never goes' : 'sent as it was, it stays the one it is'}`, T, async () => {
    const uid = await busy(`Thrown away ${changed}`);
    const { ctx, page, errors } = await open(phone, uid);
    const m = await losing(page, uid, press('phone'));
    const [old, fresh] = ['Add a part for Linux too', 'Add a part for Linux and Windows'];
    await m.lose(old);
    await m.change(old);
    await m.reload();
    assert.equal(await m.outline(old).count(), 0, 'it is in the box, and only there');
    const { id } = await m.again(changed ? fresh : old);
    await onlyWaits(uid, [changed ? fresh : old]);
    assert.equal(id === m.sent[0]!.id, !changed, 'its id');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('phone: changed while the host is out of reach, the page loaded again: sent again, the one it was never goes', T, async () => {
  const uid = await busy('Away');
  const { ctx, page, box, words } = await open(phone, uid);
  const m = await losing(page, uid, press('phone'));
  const [old, fresh] = ['Add a part for Linux too', 'Add a part for Linux and Windows'];
  await m.lose(old);
  await m.change(old);
  await edit(page, words, fresh);
  m.away(true);
  await box.getByRole('button', { name: /^Send/ }).tap();
  await m.outline(fresh).waitFor({ timeout: 30_000 });
  m.away(false);
  assert.deepEqual(await waits(uid), [old], 'the host has the old one still');
  await m.reload();
  await m.outline(fresh).getByRole('button', { name: 'Send again' }).tap();
  await onlyWaits(uid, [fresh]);
  await ctx.close();
});

test('desktop: taken to change and cleared, the page loaded again: the same words written later are another message', T, async () => {
  const uid = await session('Cleared');
  const { ctx, page, words } = await open(desktop, uid);
  const m = await losing(page, uid, press('desktop'));
  await m.lose('go on');
  await until(async () => (await windowOf(uid))?.status !== 'busy' && !(await waits(uid)).length, 20_000, 'it was taken');
  await m.change('go on');
  await words.fill('');
  await m.reload();
  const { id } = await m.again('go on');
  assert.notEqual(id, m.sent[0]!.id);
  await until(async () => (await page.locator('.gui .msg.user:not(.pending)').allInnerTexts()).filter((t) => t.startsWith('go on')).length === 2, 20_000, 'said twice, as you did');
  await ctx.close();
});

// What the words in the box were holds while they're in it. Yours gone, or written over at once, the one they were stands for itself.
const [OLD, NEW] = ['Add a part for Linux too', 'Write the changelog'];
/** By its own hand each, and what's written next is another message: the host has both, and the page says so. */
const goes = {
  'cleared and written at once': async (page: Page, words: Locator) => empty(page, words),
  'cleared and left 3 s': async (page: Page, words: Locator) => (await empty(page, words), page.waitForTimeout(3000)),
  'the page loaded again, then cleared': async (page: Page, words: Locator, m: Awaited<ReturnType<typeof losing>>) => (await m.reload(), empty(page, words)),
  'written over at once': async () => {},
  'cut out': async (page: Page, words: Locator) => (await words.focus(), await page.keyboard.press('ControlOrMeta+a'), page.keyboard.press('ControlOrMeta+x')),
  'taken out a letter at a time': async (page: Page, words: Locator) => {
    await words.press('ControlOrMeta+End');
    for (let n = OLD.length; n; n--) await page.keyboard.press('Backspace');
  },
  'all but spaces taken out': async (page: Page, words: Locator) => (await words.press('ControlOrMeta+End'), await page.keyboard.type('  '), await words.evaluate((el, n) => (el as HTMLTextAreaElement).setSelectionRange(0, n), OLD.length), await page.keyboard.press('Backspace'), words.press('ControlOrMeta+End')),
  'pasted over': async () => {},
  'cleared but for its file': async (page: Page, words: Locator) => {
    await page.locator('.composer input[type=file]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
    await until(async () => (await words.inputValue()).includes('@notes.txt'), 5000, 'its chip');
    await page.waitForTimeout(800);
    await words.evaluate((el, n) => (el as HTMLTextAreaElement).setSelectionRange(0, n), OLD.length);
    await page.keyboard.press('Backspace');
    await words.press('ControlOrMeta+End');
  },
};
for (const name of ['desktop', 'phone'] as const)
  for (const [how, does] of Object.entries(goes))
    test(`${name}: it looked lost and the host had it, taken to change, ${how}: it waits as before, and what’s written next is another message`, T, async () => {
      const uid = await busy(`Tie ${name} ${how}`);
      const { ctx, page, errors, words } = await open(name === 'phone' ? phone : desktop, uid);
      const m = await losing(page, uid, press(name));
      await m.lose(OLD);
      await m.change(OLD);
      await does(page, words, m);
      if (how.startsWith('written')) await words.fill(NEW);
      else if (how === 'pasted over') await ctx.grantPermissions(['clipboard-read', 'clipboard-write']), await page.evaluate((t) => navigator.clipboard.writeText(t), NEW), await words.focus(), await page.keyboard.press('ControlOrMeta+a'), await page.keyboard.press('ControlOrMeta+v');
      else await page.keyboard.insertText(NEW);
      const all = await words.inputValue();
      const n = m.sent.length;
      await m.send();
      await until(() => m.sent.length > n, 10_000, 'sent');
      await until(async () => (await waits(uid)).length === 2, 10_000, 'both wait');
      await page.waitForTimeout(700);
      const now = await waits(uid);
      assert.equal(now[0], OLD);
      assert.ok(now[1]!.includes(NEW) && now.length === 2, `${all}: ${JSON.stringify(now)}`);
      assert.notEqual(m.sent.at(-1)!.id, m.sent[0]!.id, 'its own id');
      assert.equal(await page.locator('.msg.not-sent').count(), 0, 'nothing says it may not have arrived');
      assert.deepEqual(errors, []);
      await ctx.close();
    });

for (const name of ['desktop', 'phone'] as const)
  test(`${name}: “go on” the agent had read, taken to change, cleared and written again: the agent has the second too`, T, async () => {
    const uid = await session(`Go on ${name}`);
    const { ctx, page, words } = await open(name === 'phone' ? phone : desktop, uid);
    const m = await losing(page, uid, press(name));
    await m.lose('go on');
    await until(async () => (await windowOf(uid))?.status !== 'busy' && !(await waits(uid)).length, 20_000, 'it was taken');
    await m.change('go on');
    await empty(page, words);
    const { id } = await m.again('go on');
    assert.notEqual(id, m.sent[0]!.id);
    await until(async () => (await page.locator('.gui .msg.user:not(.pending):not(.not-sent)').allInnerTexts()).filter((t) => t.startsWith('go on')).length === 2, 20_000, 'said twice, as you did');
    assert.equal(await page.locator('.msg.not-sent').count(), 0);
    await ctx.close();
  });

test('phone: it never reached the host, taken to change and cleared: it stands again as one that may have arrived, and goes when you say so', T, async () => {
  const uid = await busy('Never there');
  const { ctx, page, words } = await open(phone, uid);
  const m = await losing(page, uid, press('phone'));
  const first = await m.never(OLD);
  await m.change(OLD);
  assert.equal(await m.outline(OLD).count(), 0);
  await empty(page, words);
  await m.outline(OLD).getByText('May have been sent').waitFor({ timeout: 10_000 });
  assert.equal(await words.inputValue(), '', 'the box stays as you left it');
  await m.again(NEW);
  await onlyWaits(uid, [NEW]);
  await m.reload();
  await m.outline(OLD).getByRole('button', { name: 'Send again' }).tap();
  await onlyWaits(uid, [NEW, OLD]);
  assert.equal(m.sent.at(-1)!.id, first, 'the one it is');
  await ctx.close();
});

for (const how of ['cleared and undone', 'a letter at a time and undone', 'written over at once and undone', 'cut out and pasted back'] as const)
  for (const changed of [false, true])
    test(`desktop: taken to change, ${how}: it’s the one it is again, and ${changed ? 'changed then, the old one never goes' : 'sent as it was, it goes once'}`, T, async () => {
      const uid = await busy(`Back ${how} ${changed}`);
      const { ctx, page, words } = await open(desktop, uid);
      const m = await losing(page, uid, press('desktop'));
      await m.lose(OLD);
      await m.change(OLD);
      await words.focus();
      if (how.startsWith('cleared')) await empty(page, words);
      else if (how.startsWith('a letter')) await goes['taken out a letter at a time'](page, words);
      else await page.keyboard.press('ControlOrMeta+a'), how.startsWith('cut') ? await page.keyboard.press('ControlOrMeta+x') : await page.keyboard.type('Wri');
      await page.waitForTimeout(500);
      if (how.startsWith('cut')) await page.keyboard.press('ControlOrMeta+v');
      else for (let n = 0; n < 40 && (await words.inputValue()) !== OLD; n++) await page.keyboard.press('ControlOrMeta+z');
      assert.equal(await words.inputValue(), OLD, 'back');
      const to = changed ? `${OLD}, and test it` : OLD;
      const { id } = await m.again(to);
      await onlyWaits(uid, [to]);
      assert.equal(id === m.sent[0]!.id, !changed, 'its id');
      assert.equal(await page.locator('.msg.not-sent').count(), 0);
      await ctx.close();
    });

test('desktop: one the host refused, taken to change and cleared, is gone with its words', T, async () => {
  const uid = await busy('Refused');
  const { ctx, page, words } = await open(desktop, uid);
  const m = await losing(page, uid, press('desktop'));
  await page.route('**/api/sessions/*/send', refuse);
  await words.fill(OLD);
  await m.send();
  await m.outline(OLD).waitFor();
  await page.unroute('**/api/sessions/*/send', refuse);
  await m.change(OLD);
  await empty(page, words);
  await m.again(NEW);
  await onlyWaits(uid, [NEW]);
  assert.equal(await page.locator('.msg.not-sent').count(), 0);
  await ctx.close();
});

test('desktop: one that couldn’t go with its file on the way, set aside from the box and taken back: sent as it was, it stays the one it is', T, async () => {
  const uid = await busy('With a file');
  const { ctx, page, box, words } = await open(desktop, uid);
  const m = await losing(page, uid, press('desktop'));
  const [other, text] = ['Add a part for Linux too', 'Compare it with this one'];
  await m.lose(other);
  await page.route('**/api/**/upload*', async (route) => { await new Promise((r) => setTimeout(r, 2500)); return route.fallback(); });
  await box.locator('input[type=file]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await box.locator('.composer-file').first().waitFor();
  await m.lose(text).catch(() => {});
  m.away(false);
  await until(async () => (await words.inputValue()).includes(text), 30_000, 'its words are in the box');
  const had = await waits(uid);
  assert.equal(had.length, 2, `the host has both: ${JSON.stringify(had)}`);
  await m.change(other);
  await m.again(`${other}, and test it`);
  await box.locator('.other-words').getByRole('button', { name: 'Use' }).click();
  await until(async () => (await words.inputValue()).includes(text), 5000, 'back in the box');
  await m.send();
  await page.waitForTimeout(2500);
  assert.deepEqual((await waits(uid)).filter((t) => t.includes(text)), [had[1]], 'once');
  assert.equal(await page.locator('.msg.not-sent').count(), 0);
  await ctx.close();
});

test('desktop: taken to change, and another device’s draft takes its place in the box: that one goes for itself, and the message is still the one it is', T, async () => {
  const uid = await busy('Written over');
  const { ctx, page, box, words } = await open(desktop, uid);
  const m = await losing(page, uid, press('desktop'));
  const [text, theirs] = ['Add a part for Linux too', 'Write the changelog'];
  await m.lose(text);
  await m.change(text);
  await until(async () => (await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft?.text === text, 8000, 'on the host');
  await words.evaluate((el) => (el as HTMLElement).blur());
  await drafted(uid, theirs, 'iPhone');
  await until(async () => (await page.evaluate(() => void window.dispatchEvent(new Event('focus'))), await page.waitForTimeout(300), (await words.inputValue()) === theirs), 10_000, 'theirs is in the box');
  const card = box.locator('.other-words', { hasText: text });
  await card.waitFor();
  await m.again(theirs);
  await onlyWaits(uid, [text, theirs]);
  await card.getByRole('button', { name: 'Use' }).click();
  await until(async () => (await words.inputValue()) === text, 5000, 'back in the box');
  const { id } = await m.again(text);
  await onlyWaits(uid, [text, theirs]);
  assert.equal(id, m.sent[0]!.id, 'its id');
  await ctx.close();
});

for (const what of ['its page is loaded again', 'it’s refused', 'it’s refused, another session open by then'] as const)
  test(`desktop: taken to change, sent with a file still on its way, and ${what}: the words are back, and sent as they were, still the one it is`, T, async () => {
    const other = await session(`Beside ${what}`);
    const uid = await busy(`Its file ${what}`);
    const { ctx, page, box, words } = await open(desktop, uid);
    const m = await losing(page, uid, press('desktop'));
    const text = 'Compare the two of them';
    await m.lose(text);
    await m.change(text);
    let refused = () => {};
    const over = new Promise<void>((ok) => (refused = ok));
    await page.route('**/api/**/upload*', async (route) => { await over; return refuse(route).catch(() => {}); });
    await box.locator('input[type=file]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
    await box.locator('.composer-file').first().waitFor();
    await m.send();
    await until(async () => (await words.inputValue()) === '', 5000, 'on its way');
    if (what.startsWith('its page')) await page.reload({ waitUntil: 'domcontentloaded' });
    if (what.endsWith('by then')) {
      await page.evaluate((to) => void (location.hash = to), other);
      await page.locator('.session-head .name', { hasText: 'Beside' }).waitFor();
    }
    refused();
    if (what.endsWith('by then')) {
      await page.locator('.toast', { hasText: "Couldn't send" }).first().waitFor();
      await page.evaluate((to) => void (location.hash = to), uid);
    }
    await until(async () => (await words.inputValue()).includes(text), 15_000, 'back in the box');
    await edit(page, words, text);
    if (await box.locator('.composer-file').count()) await box.locator('.composer-file').getByRole('button', { name: /^Remove/ }).first().click();
    const { id } = await m.again(text);
    await onlyWaits(uid, [text]);
    assert.equal(id, m.sent[0]!.id, 'its id');
    await ctx.close();
  });

test('desktop: a waiting message’s place is its own: another taken to change doesn’t get it, and set aside it isn’t lost', T, async () => {
  const uid = await busy('Two places');
  for (const text of ['first', 'second', 'third']) await say(uid, text);
  const { ctx, page, errors, box, words } = await open(desktop, uid);
  await box.locator('.queue-behind', { hasText: '+2' }).waitFor();
  await box.locator('.queue-fold').click();
  await box.getByRole('button', { name: 'Change: second' }).click();
  await until(async () => (await words.inputValue()) === 'second', 5000, 'in the box');
  await page.route('**/api/sessions/*/send', refuse);
  const it = (text: string) => page.locator('.msg.not-sent', { hasText: text });
  for (const text of ['second, changed', 'fourth']) {
    await words.fill(text);
    await box.getByRole('button', { name: /^Send/ }).first().click();
    await it(text).waitFor();
  }
  await page.unroute('**/api/sessions/*/send', refuse);
  for (const text of ['second, changed', 'fourth']) {
    await it(text).getByRole('button', { name: 'Change it' }).click();
    await until(async () => (await words.inputValue()) === text, 5000, 'in the box');
  }
  await box.getByRole('button', { name: /^Send/ }).first().click();
  await onlyWaits(uid, ['first', 'third', 'fourth']);
  await box.locator('.other-words').getByRole('button', { name: 'Use' }).click();
  await until(async () => (await words.inputValue()) === 'second, changed', 5000, 'back in the box');
  await box.getByRole('button', { name: /^Send/ }).first().click();
  await onlyWaits(uid, ['first', 'second, changed', 'third', 'fourth']);
  assert.deepEqual(errors, []);
  await ctx.close();
});
