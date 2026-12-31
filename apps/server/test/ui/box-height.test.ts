// A long message in a session's box: it grows to 13 lines, then has all the height there is, in place; and a long paste is
// one tile. Real page → disposable host, a stand-in agent. No production state.
// AH_BOX_SHOTS=<dir> also writes the PR's pictures.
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
import { edit, paste } from './typing.ts';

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
  scratch = mkdtempSync(join(tmpdir(), 'ah-height-'));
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
  // Safari's engine notes this one as a turned phone's scrollbar comes and goes: the watcher that gives the conversation its room over the
  // box (MobileOverlay.tsx) changes what it watches by 8 px, and is asked again in the next frame. It did before this box too, and nothing is misplaced.
  const known = (e: Error) => browser.browserType().name() === 'webkit' && e.message === 'ResizeObserver loop completed with undelivered notifications.';
  page.on('pageerror', (e) => void (known(e) || errors.push(e.message)));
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
const lines = (n: number) => Array.from({ length: n }, (_, i) => `Point ${i + 1}: keep the total in sight`).join('\n');

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: it grows to 13 lines; from the sixth a button gives it all the height, the bottom line and the conversation where they were`, T, async () => {
    const uid = await session(`Height ${name}`);
    const { ctx, page, errors, box, words } = await open(options, uid);
    const press = (l: Locator) => (name === 'phone' ? l.tap() : l.click());
    await box.getByPlaceholder(/^Message/).waitFor();
    const all = box.getByRole('button', { name: 'All the height for your message' });
    await edit(page, words, lines(5));
    await page.waitForTimeout(200);
    assert.equal(await all.count(), 0, 'five lines need none');
    await edit(page, words, lines(6));
    await all.waitFor();
    // (A quote's card in the box ends where the words do: MentionLayer.tsx.)
    const [field, room, button] = [await at(words), await words.evaluate((el) => parseFloat(getComputedStyle(el).paddingRight)), await at(all)];
    assert.ok(field.x + field.width - room <= button.x + 1, `the words end at ${field.x + field.width - room}, the button begins at ${button.x}`);
    const line = await words.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
    await edit(page, words, lines(13));
    assert.ok((await words.evaluate((el) => el.scrollHeight - el.clientHeight)) <= 1, 'thirteen are all in sight');
    await edit(page, words, lines(40));
    const grown = await at(words);
    assert.ok(grown.height <= 14 * line + 20, `and no more: ${grown.height} for lines of ${line}`);
    await shot(page, `${name}-grown`);
    const said = page.locator('.gui .msg').last();
    const add = box.getByRole('button', { name: 'Add to message' });
    await until(async () => { const [m, b] = [await at(said), await at(box)]; return m.y + m.height <= b.y; }, 3000, 'the last message is over the box');
    const [small, foot, msg] = [await at(box), await at(add), await at(said)];
    await press(all);
    await page.locator('.composer[data-whole]').waitFor();
    await still(box);
    const big = await at(box);
    const under = await page.evaluate(() => (document.querySelector('.mobile-session-chrome') ?? document.querySelector('.session-head'))!.getBoundingClientRect().bottom);
    assert.ok(big.y >= under - 1 && big.y <= under + 24, `up to the header: ${big.y} under ${under}`);
    assert.ok(big.height > small.height + 100);
    assert.deepEqual([await at(add), await at(said)], [foot, msg], 'nothing else moves');
    assert.equal(await all.getAttribute('aria-pressed'), 'true');
    assert.ok((await at(words)).height > big.height - 90, 'the words have it all');
    await shot(page, `${name}-whole`);
    // Fewer words than it has room for: they begin at its top, and stay there with every line you add.
    await edit(page, words, lines(8));
    const begins = await at(words);
    assert.ok(begins.y - big.y <= 40, `at its top: ${begins.y} in a box from ${big.y}`);
    await edit(page, words, lines(9));
    assert.deepEqual(await at(words), begins);
    await edit(page, words, lines(40));
    // It's the same box: + opens over the words, and Escape makes it small again.
    assert.equal(await words.inputValue(), lines(40));
    await words.focus();
    await page.keyboard.press('Escape');
    await page.locator('.composer:not([data-whole])').waitFor();
    assert.deepEqual([await at(box), await at(add), await at(said)], [small, foot, msg], 'as it was');
    await press(all);
    await page.locator('.composer[data-whole]').waitFor();
    // The room changes under it (a keyboard, a turned phone): it ends where it can.
    const { width, height } = page.viewportSize()!;
    await page.setViewportSize({ width, height: height - 260 });
    await until(async () => { const b = await at(box); return b.y >= under - 1 && b.y <= under + 24 && b.y + b.height <= height - 260; }, 5000, 'fits what is left');
    await page.setViewportSize({ width, height });
    await words.fill('');
    await page.locator('.composer:not([data-whole])').waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  });

const sideways: BrowserContextOptions = { ...phone, viewport: { width: 844, height: 390 } };
/** About what a phone's keyboard leaves. */
const low: BrowserContextOptions = { ...phone, viewport: { width: 390, height: 500 } };
/** What of `lid` can't be got at: it lies outside the screen's own part, or one of its rows can't be brought into sight in it. */
const outOfReach = (lid: Locator, overHeader = false) => lid.evaluate((el, overHeader) => {
  const head = overHeader ? 0 : (document.querySelector('.mobile-session-chrome') ?? document.querySelector('.session-head'))!.getBoundingClientRect().bottom;
  const line = document.querySelector('.composer .composer-actions')!.getBoundingClientRect().top;
  const all = el.getBoundingClientRect();
  const cross = () => {
    // (What waits is closed by its line.)
    const b = el.matches('.queue-rows') ? document.querySelector('.queue-fold') : el.querySelector('[aria-label="Close"]');
    const r = b?.getBoundingClientRect();
    return !b || b.contains(document.elementFromPoint(r!.x + r!.width / 2, r!.y + r!.height / 2));
  };
  const out: string[] = [];
  if (all.top < head - 1 || all.bottom > line + 1) out.push(`it stands at ${Math.round(all.top)}-${Math.round(all.bottom)}, between ${Math.round(head)} and ${Math.round(line)}`);
  if (!cross()) out.push('its cross, as it opens');
  const rows = [...el.querySelectorAll<HTMLElement>('button, [role="option"], [role^="menuitem"]')];
  for (const row of rows) {
    row.scrollIntoView({ block: 'nearest' });
    const r = row.getBoundingClientRect();
    if (!row.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) out.push((row.innerText || row.ariaLabel || row.className).replace(/\s+/g, ' ').slice(0, 40));
    if (!cross()) out.push(`its cross, at ${row.innerText.slice(0, 20)}`);
  }
  return { rows: rows.length, out };
}, overHeader);

for (const [name, options] of [['desktop', desktop], ['phone', phone], ['phone on its side', sideways], ['phone, 500 px high', low]] as const) for (const whole of [false, true])
  test(`${name}: over 14 lines${whole ? ' with all the height' : ''}, all of what the box opens can be got at, and nothing else moves`, T, async () => {
    const uid = await session(`Opens ${name} ${whole}`);
    for (const f of ['total.ts', 'total.test.ts', 'Total.tsx', 'totals.md', 'total.css', 'totalled.ts', 'total-old.ts']) writeFileSync(join(ah.dir, 'files', `Opens ${name} ${whole}`.replace(/\W/g, '-'), f), 'x\n');
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'SLOW 60000 refactor', enter: true } })).status, 200);
    await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
    for (const text of ['Then tag it', 'And tell support', 'Then the docs', 'Then the site', 'And the notes']) assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).status, 200);
    const { ctx, page, errors, box, words } = await open(options, uid);
    const press = (l: Locator) => (name === 'desktop' ? l.click() : l.tap());
    await box.locator('.queue-behind', { hasText: '+4' }).waitFor();
    await words.fill(lines(14));
    if (whole) {
      await press(box.getByRole('button', { name: 'All the height for your message' }));
      await page.locator('.composer[data-whole]').waitFor();
    }
    await box.locator('.composer-when').waitFor();
    await still(box);
    const said = page.locator('.gui .msg').last();
    const stood = [await at(box), await at(said)];
    const own = await box.evaluate((el) => { const s = getComputedStyle(el); return [s.backgroundColor, s.boxShadow, 'none']; });
    assert.match(own[1]!, /0px 0px 0px 1px/);
    const reached = async (what: string, lid: Locator, atLeast: number) => {
      await lid.waitFor();
      await page.waitForTimeout(300);
      await still(lid);
      await shot(page, `${name.replace(/\W+/g, '-')}-${whole ? 'whole' : 'small'}-${what.replace(/\W+/g, '-')}`);
      const { rows, out } = await outOfReach(lid);
      assert.deepEqual(out, [], `${what}: out of reach`);
      assert.deepEqual(await lid.evaluate((el) => { const s = getComputedStyle(el.closest('.opens')!, '::before'); return [s.backgroundColor, s.boxShadow, s.backdropFilter]; }), own, `${what}: it's the box, taller: its fill, its line, its shadow`);
      assert.ok(rows >= atLeast, `${what}: ${rows} rows`);
      // (On its side, with a line for what waits too, three lines of your words come first.)
      const least = options === sideways ? 110 : 132;
      assert.ok((await at(lid)).height >= Math.min(least, await lid.evaluate((el) => el.scrollHeight)), `${what}: room for three rows of it: ${(await at(lid)).height}`);
      assert.deepEqual([await at(box), await at(said)], stood, `${what}: nothing else moves`);
    };
    const closed = async (what: string, lid: Locator) => {
      await page.keyboard.press('Escape');
      await lid.waitFor({ state: 'detached' });
      assert.equal(await page.locator('.composer[data-whole]').count(), whole ? 1 : 0, `${what} closed, and only that`);
    };
    for (const [what, button, atLeast] of [
      ['what + holds', box.getByRole('button', { name: 'Add to message' }), 5],
      ['when it goes', box.locator('.composer-when'), 2],
      ['the settings', box.getByRole('button', { name: /^Session settings/ }), 3],
      ['what waits', box.locator('.queue-fold'), 15],
    ] as const) {
      await press(button);
      const lid = box.locator('.popover.up > *');
      await reached(what, lid, atLeast);
      await closed(what, lid);
    }
    // What you're naming, at the words' end and further up: the line you write on stays in sight.
    for (const line of whole ? [30, 12] : [14]) {
      if (whole) await words.fill(lines(30));
      await words.focus();
      await words.evaluate((el: HTMLTextAreaElement, n) => {
        const end = el.value.split('\n').slice(0, n).join('\n').length;
        el.setSelectionRange(end, end);
      }, line);
      await page.keyboard.type(' @total');
      const list = box.locator('.finder');
      await list.locator('[role="option"]').nth(4).waitFor({ timeout: 10_000 });
      await reached(`names, from line ${line}`, list, 5);
      const seen = await words.evaluate((el: HTMLTextAreaElement, n) => {
        const css = getComputedStyle(el);
        const bottom = parseFloat(css.paddingTop) + n * parseFloat(css.lineHeight);
        const lid = document.querySelector('.finder')!.getBoundingClientRect();
        const y = el.getBoundingClientRect().top + bottom - el.scrollTop;
        return { from: bottom - parseFloat(css.lineHeight) - el.scrollTop, to: bottom - el.scrollTop, height: el.clientHeight, over: y > lid.top + 1 && y < lid.bottom };
      }, line);
      // (A line is taller than its letters, by 3 px on either side, and a place in it no whole number.)
      assert.ok(seen.from >= -3.5 && seen.to <= seen.height + 3.5 && !seen.over, `line ${line} is in sight: ${JSON.stringify(seen)}`);
      await closed('names', list);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });

// Each opened with room for it, and the room gone while it's open: the words give way, not the list.
for (const [name, options, size] of [
  ['phone: turned', phone, { width: 844, height: 390 }],
  ['phone: its keyboard comes', phone, { width: 390, height: 500 }],
  ['phone on its side: its keyboard comes', sideways, { width: 844, height: 210 }],
  ['desktop: the window made low', desktop, { width: 1180, height: 420 }],
] as const)
  test(`${name} with a list open over 14 lines: it keeps two or three rows in sight and each can be got at, there and back`, T, async () => {
    const uid = await session(`Room ${name}`);
    for (const f of ['total.ts', 'total.test.ts', 'Total.tsx', 'totals.md', 'total.css', 'totalled.ts', 'total-old.ts']) writeFileSync(join(ah.dir, 'files', `Room ${name}`.replace(/\W/g, '-'), f), 'x\n');
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'SLOW 60000 refactor', enter: true } })).status, 200);
    await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
    for (const text of ['Then tag it', 'And tell support', 'Then the docs', 'Then the site', 'And the notes']) assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).status, 200);
    const { ctx, page, errors, box, words } = await open(options, uid);
    const press = (l: Locator) => (options === desktop ? l.click() : l.tap());
    await box.locator('.queue-behind', { hasText: '+4' }).waitFor();
    await words.fill(lines(14));
    await box.locator('.composer-when').waitFor();
    await still(box);
    const wrong: string[] = [];
    // The phone on its side with its keyboard: what waits steps aside, for the words and Send.
    const tight = size.height < 250;
    if (tight) {
      const line = await at(box.locator('.queue-fold'));
      await page.setViewportSize(size);
      await page.waitForTimeout(400);
      const [send, field] = [await at(box.locator('.send-btn')), await at(words)];
      assert.ok(send.y + send.height <= size.height && field.height >= 40 && field.y >= 56, `Send and the words are in sight: ${JSON.stringify({ send, field })}`);
      await shot(page, 'room-tight-rest');
      await page.setViewportSize(options.viewport!);
      await page.waitForTimeout(400);
      assert.deepEqual(await at(box.locator('.queue-fold')), line, 'back with the height');
    }
    const names = async () => {
      await words.focus();
      await page.keyboard.press('End');
      await page.keyboard.type(' @total');
    };
    for (const [what, open, atLeast] of [
      ['what + holds', () => press(box.getByRole('button', { name: 'Add to message' })), 5],
      ['when it goes', () => press(box.locator('.composer-when')), 2],
      ['the settings', () => press(box.getByRole('button', { name: /^Session settings/ })), 3],
      ['what waits', () => press(box.locator('button.queue-fold')), 15],
      ['names', names, 5],
    ] as const) {
      if (tight && what === 'what waits') continue;
      await open();
      const lid = what === 'names' ? box.locator('.finder') : box.locator('.popover.up > *');
      await lid.waitFor();
      for (const [where, to] of [['there', size], ['back', options.viewport!]] as const) {
        await page.setViewportSize(to);
        await page.waitForTimeout(400);
        await still(lid);
        if (where === 'there') await shot(page, `room-${name.replace(/\W+/g, '-')}-${what.replace(/\W+/g, '-')}`);
        // (With that little, what you're naming goes over the session's header: your words are under it.)
        const { rows, out } = await outOfReach(lid, tight && what === 'names' && where === 'there');
        const [high, whole] = await lid.evaluate((el) => [el.clientHeight, el.scrollHeight]);
        if (out.length || rows < atLeast || high < Math.min(tight ? 88 : 110, whole)) wrong.push(`${what}, ${where}: ${high} px of ${whole}, ${rows} rows, out of reach: ${out.join('; ')}`);
      }
      await page.keyboard.press('Escape');
      await lid.waitFor({ state: 'detached' });
    }
    assert.deepEqual(wrong, []);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: a long paste is one tile that says how long; pressed, its words are in the message; removed, they are not`, T, async () => {
    const uid = await session(`Paste ${name}`);
    const { ctx, page, errors, box, words } = await open(options, uid);
    const press = (l: Locator) => (name === 'phone' ? l.tap() : l.click());
    await box.getByPlaceholder(/^Message/).waitFor();
    await words.fill('The log is from there');
    const log = ['Error: total is not a number', ...Array.from({ length: 37 }, (_, i) => `  at step ${i} (Total.tsx:${i + 40})`)].join('\n');
    await paste(page, words, log);
    const tile = box.getByRole('button', { name: /^Pasted, 38 lines: Error: total is not a number/ });
    await tile.waitFor();
    assert.equal(await words.inputValue(), 'The log is from there', 'your words stay yours');
    await shot(page, `${name}-pasted`);
    await press(box.getByRole('button', { name: 'Remove what you pasted' }));
    await tile.waitFor({ state: 'detached' });
    await paste(page, words, log);
    await press(tile);
    await tile.waitFor({ state: 'detached' });
    assert.equal(await words.inputValue(), `${log}\n\nThe log is from there`);
    await words.fill('Read this');
    await paste(page, words, log);
    await tile.waitFor();
    const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/send'));
    await press(box.getByRole('button', { name: 'Send', exact: true }));
    assert.equal((await sent).postDataJSON().text, `${log}\n\nRead this`, 'sent before your words');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

// Another device's words, a file's tile and your own long message: the words are what gets smaller.
test('phone: with another draft, a file and 14 lines Send is in sight on every low screen, with something waiting too', T, async () => {
  for (const waiting of [false, true]) {
    const uid = await session(`Low ${waiting ? 'waiting' : 'at rest'}`);
    if (waiting) {
      await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'SLOW 60000' } });
      await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
      assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Then tag it' } })).status, 200);
    }
    const { ctx, page, errors, box, words } = await open(phone, uid);
    await words.fill(lines(13));
    await box.locator('input[type=file]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
    await box.locator('.composer-file').first().waitFor();
    await page.waitForTimeout(1500);
    await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: 'Written on the iPad. '.repeat(20), device: 'iPad', client: 'another-device' } });
    await page.waitForTimeout(1500);
    await words.press('End');
    await words.pressSequentially('\nPoint 14');
    await box.locator('.other-words').waitFor({ timeout: 15_000 });
    const wrong: string[] = [];
    for (const [width, height] of [[390, 500], [844, 390], [320, 568]] as const) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(500);
      const send = await at(box.getByRole('button', { name: waiting ? /^(Send|Queue)/ : 'Send', exact: !waiting }).last());
      const [field, form] = [await at(words), await at(box)];
      if (send.y + send.height > height || field.height < 44 || form.y < 40) wrong.push(`${width}x${height}: ${JSON.stringify({ send, field, form })}`);
      await shot(page, `low-${width}-${waiting ? 'waiting' : 'rest'}`);
    }
    assert.deepEqual(wrong, []);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});
