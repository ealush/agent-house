// Real page → HTTP send/upload → disposable host → transcript fixture. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit, devices, type Browser, type BrowserContextOptions, type Locator } from 'playwright-core';
import { startAh, cleanup, http, until, type Ah } from '../helpers.ts';
import { readPixels } from './paint.ts';
import { withoutWorker } from './withoutWorker.ts';
import { asOlderHost } from './olderHost.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const webkitPath = process.env.AH_COMPOSER_WEBKIT;
const skip = chrome || webkitPath ? false : 'no Chromium or WebKit';
const shots = process.env.AH_COMPOSER_SHOTS;
let ah: Ah;
let browser: Browser;
let scratch: string;
let uid: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-composer-'));
  const runner = join(scratch, 'agent.mjs');
  const fixture = new URL('../fixtures/transcript-agent.js', import.meta.url).href;
  // Behave normally until the queue test asks this same, already adopted agent to work.
  // Its work runs a command, as an agent's tool does: busy however long a loaded machine
  // leaves its output still (idleAfter is 1 s here), so a message sent then is queued.
  writeFileSync(runner, `import ${JSON.stringify(fixture)};\nimport { spawn } from 'node:child_process';\nlet input = '', working = false;\nprocess.stdin.on('data', (chunk) => {\n  input += chunk.toString();\n  if (!working && input.includes('BEGIN_COMPOSER_WORK')) {\n    working = true;\n    spawn('/bin/sh', ['-c', 'sleep 600'], { stdio: 'ignore' });\n    setInterval(() => console.log('Working', Date.now()), 100);\n  }\n});\n`);
  // For the tests that start a session from New session: it only shows what it's given.
  const idle = join(scratch, 'idle.mjs');
  writeFileSync(idle, 'setInterval(() => {}, 1 << 30);\n');
  // AH_UI_DIST: a page already built (another commit's, to compare), not built again here.
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{
      id: 'claude', name: 'Composer test', command: `exec ${process.execPath} ${runner}`,
      match: '^node$', feed: 'claude', models: [{ id: 'sonnet', name: 'Sonnet', args: [], isDefault: true }],
      modelArgs: ['--model', '{model}'], effort: { args: ['--effort', '{level}'], levels: ['medium', 'high'] },
      modes: [{ id: 'default', name: 'Ask before changes' }, { id: 'plan', name: 'Plan', args: [] }],
    }, { id: 'starter', name: 'Starter', command: `${process.execPath} ${idle}`, match: '^never-detected$' }] });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label: 'Composer test' } });
  assert.equal(created.status, 201, created.body);
  uid = created.json().uid;
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid && w.harnessId && ['idle', 'attention'].includes(w.status)), 20_000, 'ready transcript fixture');
  // Grey-scale text, as on a phone or a Retina screen: where fontconfig asks for LCD text (CI's
  // runners) Chromium tints the box's own letters but not the layer's, and the line-up check
  // would read those colors as letters out of place. On screen only the layer's are seen.
  browser = withoutWorker(webkitPath ? await webkit.launch({ executablePath: webkitPath }) : await chromium.launch({ executablePath: chrome, args: ['--disable-lcd-text'] }));
  if (shots) mkdirSync(shots, { recursive: true });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** The agent at rest: for a moment after its reply is in, the host still takes it to be working. Until then "Working…" is the
 *  conversation's last line, and goes from under whoever measures it, and what's sent waits in the queue over the box. */
const atRest = () => until(async () => (await http(ah, 'GET', '/api/state')).json().windows.some((w: any) => w.uid === uid && ['idle', 'attention'].includes(w.status) && !w.queued), 15_000, 'the agent at rest');

async function open(options: BrowserContextOptions, target = uid, theme: 'light' | 'dark' = 'light', setup?: (page: import('playwright-core').Page) => Promise<void>) {
  // A preceding assertion failure must not leave an old page attached to the host.
  for (const previous of browser.contexts()) await previous.close();
  // Each test starts from an empty box: a draft an earlier one left on the host keeps its files,
  // and would bring them back as tiles into this one's.
  await http(ah, 'PUT', `/api/sessions/${target}/draft`, { body: { text: '' } });
  const ctx = await browser.newContext(options);
  const errors: string[] = [];
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await setup?.(page);
  await page.addInitScript((theme) => { localStorage.setItem('ah.view', 'gui'); localStorage.setItem('ah.theme', theme); }, theme);
  // The app keeps live streams open; readiness is the composer, not network silence.
  await page.goto(`http://localhost:${ah.port}/#${target}`, { waitUntil: 'domcontentloaded' });
  const composer = page.getByRole('form', { name: 'Message composer' });
  try {
    await composer.waitFor();
  } catch (e) {
    console.error('Composer failed to open:', await page.locator('body').innerText(), errors);
    if (shots) await page.screenshot({ path: join(shots, 'open-failure.png'), timeout: 5000 });
    throw e;
  }
  assert.equal(await composer.locator('.composer-file').count(), 0, 'the box starts with no files: an earlier test left a draft behind');
  return { ctx, page, composer, input: composer.getByRole('textbox', { name: 'Message', exact: true }), errors };
}

test('mobile: the box fits narrow phones, landscape and iPad; drafts grow without moving Send', { skip, timeout: 90_000 }, async () => {
  for (const [name, options] of [
    ['phone', devices['iPhone 15 Pro']],
    ['small-phone', { ...devices['iPhone SE'], viewport: { width: 320, height: 640 } }],
    ['landscape', devices['iPhone 15 Pro landscape']],
    ['ipad', devices['iPad Pro 11']],
  ] as const) {
    const { ctx, page, composer, input, errors } = await open(options);
    assert.equal(await composer.locator('.tool-chip:visible, .composer-model:visible').count(), 0, 'settings do not compete with the draft');
    // Send comes up with something to send (the app's), in the box's corner.
    const action = composer.locator('.send-btn');
    await input.fill('A message');
    await action.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {}))));
    const initial = (await action.boundingBox())!;
    await input.fill('A longer message\nwith room to think\nand a third line.');
    const after = (await action.boundingBox())!;
    assert.ok(Math.abs(initial.x - after.x) < 1, 'Send stays in the same column');
    assert.ok(Math.abs(initial.y - after.y) < 1, 'the composer grows upward while Send stays anchored');
    const box = (await composer.boundingBox())!;
    assert.ok(box.x >= 0 && box.x + box.width <= page.viewportSize()!.width, `${name}: composer fits`);
    assert.ok(after.width >= 44 && after.height >= 44, 'Send is a full touch target');
    assert.ok((await input.boundingBox())!.height >= 72, 'multiline input grows');
    await input.fill(Array.from({ length: 40 }, (_, i) => `Line ${i + 1}`).join('\n'));
    const height = await input.evaluate((el) => ({ height: el.clientHeight, scroll: el.scrollHeight, line: parseFloat(getComputedStyle(el).lineHeight) }));
    assert.ok(height.height <= 13 * height.line + 22 && height.scroll > height.height, `${name}: long drafts scroll within 13 lines: ${JSON.stringify(height)}`);
    const grown = (await composer.boundingBox())!;
    const under = await page.evaluate(() => (document.querySelector('.mobile-session-chrome') ?? document.querySelector('.session-head'))!.getBoundingClientRect().bottom);
    assert.ok(grown.y >= under && grown.y + grown.height <= page.viewportSize()!.height, `${name}: and the box stays between the header and the foot: ${JSON.stringify({ grown, under })}`);
    const send = (await action.boundingBox())!;
    assert.ok(Math.abs(initial.y - send.y) < 1 && Math.abs(initial.x - send.x) < 1, 'Send still where it was');
    await input.fill('');
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

// Chromium's own way to press a key no keyboard layout here has.
for (const [key, code] of [['Enter', 13], ['MediaPlayPause', 179], ['Unidentified', 0]] as const)
  test(`phone: ${key} once with nothing there to write in is no keyboard: Return still makes a new line`, { skip: skip || (webkitPath ? 'needs Chromium' : false), timeout: 60_000 }, async () => {
    const { ctx, page, input } = await open(devices['Pixel 7']);
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      window.addEventListener('keydown', (e) => (document.body.dataset.heard = `${e.key} ${e.isTrusted} ${(e.target as Element).tagName}`), { capture: true, once: true });
    });
    const cdp = await ctx.newCDPSession(page);
    for (const type of ['rawKeyDown', 'keyUp'] as const) await cdp.send('Input.dispatchKeyEvent', { type, key, code: key === 'Unidentified' ? '' : key, windowsVirtualKeyCode: code });
    await page.waitForFunction(() => document.body.dataset.heard);
    assert.equal(await page.evaluate(() => document.body.dataset.heard), `${key} true BODY`);
    await input.tap();
    await page.keyboard.type('first line');
    await page.keyboard.press('Enter');
    await page.keyboard.type('second');
    assert.equal(await input.inputValue(), 'first line\nsecond');
    assert.deepEqual(await page.evaluate(() => [document.documentElement.dataset.hwKeyboard ?? null, localStorage.getItem('ah.keyboard')]), [null, null], 'and nothing is remembered');
    await ctx.close();
  });

test('phone: Return makes a paragraph; Send reaches the host once and keeps editing focus', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, composer, input, errors } = await open(devices['iPhone 15 Pro']);
  const sends: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && /\/send$/.test(r.url())) sends.push(r.postDataJSON().text); });
  await input.fill('First paragraph');
  await input.press('Enter');
  assert.equal(await input.inputValue(), 'First paragraph\n');
  assert.deepEqual(sends, [], 'Return does not send on the software keyboard');
  await input.fill('A message from the phone');
  await input.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true })));
  assert.deepEqual(sends, [], 'IME confirmation never sends');
  await composer.getByRole('button', { name: 'Send', exact: true }).tap();
  try {
    await until(() => sends.length === 1, 5000, 'one send request');
  } catch (e) {
    if (shots) await page.screenshot({ path: join(shots, 'send-failure.png') });
    console.error('Send failure:', await composer.evaluate((el) => ({ html: el.outerHTML, active: document.activeElement?.outerHTML })), errors);
    throw e;
  }
  assert.deepEqual(sends, ['A message from the phone']);
  assert.equal(await input.inputValue(), '');
  assert.equal(await input.evaluate((el) => el === document.activeElement), true, 'Send keeps the writing focus');
  await until(() => ah.tmux('capture-pane', '-p', '-t', 'it:').includes('RECEIVED:A message from the phone'), 8000, 'message arrives in the fixture');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("iPhone Safari: Send's haptic (a hidden switch flipped through its label) leaves the writing focus in the box", { skip, timeout: 60_000 }, async () => {
  // As iOS Safari: no vibrate(), so a tap's haptic flips the switch; a label's click focuses its control.
  const { ctx, page, composer, input, errors } = await open(devices['iPhone 15 Pro'], uid, 'light', (page) =>
    page.addInitScript(() => {
      delete (Navigator.prototype as unknown as { vibrate?: unknown }).vibrate;
      const click = HTMLLabelElement.prototype.click;
      HTMLLabelElement.prototype.click = function (this: HTMLLabelElement) {
        click.call(this);
        (this.control as HTMLElement | null)?.focus();
      };
    }),
  );
  await input.tap();
  await input.fill('A message with a haptic');
  await composer.getByRole('button', { name: 'Send', exact: true }).tap();
  await until(async () => (await input.inputValue()) === '', 5000, 'sent');
  assert.equal(await input.evaluate((el) => el === document.activeElement), true, 'Send keeps the writing focus');
  assert.equal(await page.locator('label[aria-hidden="true"] input[switch]').count(), 1, 'the haptic was given');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('touch: settings are a sheet with Back on phones, landscape and iPad; drafts stay intact', { skip, timeout: 60_000 }, async () => {
  for (const [name, options] of [['phone', devices['iPhone 15 Pro']], ['landscape', devices['iPhone 15 Pro landscape']], ['ipad', devices['iPad Pro 11']]] as const) {
    const { ctx, page, composer, input, errors } = await open(options);
    await input.fill('Keep this draft while choosing settings');
    // Behind the button that says the model and effort. The words have the box's whole width, over its buttons;
    // a phone's empty box is one line, with no room for them: there the button is a sign, and still one press away.
    if (name === 'phone') {
      const at = (sel: string) => composer.locator(sel).evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, width: r.width }; });
      const [words, plus, box] = [await at('textarea'), await at('.composer-add'), (await composer.boundingBox())!];
      assert.ok(words.bottom <= plus.top + 1, `the words are over the buttons: ${JSON.stringify({ words, plus })}`);
      assert.ok(words.width >= box.width - 40, `and as wide as the box: ${words.width} of ${box.width}`);
      await input.fill('Keep this');
      assert.ok((await at('textarea')).bottom <= (await at('.composer-add')).top + 1, 'back under a line, it stays where it is');
      await input.fill('');
      await input.fill('Keep this');
      // In + too, while its button is the sign alone beside your words.
      await composer.getByRole('button', { name: 'Add to message', exact: true }).tap();
      await composer.getByRole('menuitem', { name: 'Session settings', exact: true }).tap();
      await page.getByRole('dialog', { name: 'Session settings', exact: true }).getByRole('button', { name: /^Model/ }).waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog', { name: 'Session settings', exact: true }).waitFor({ state: 'detached' });
      await input.fill('');
      await input.blur();
      await until(async () => (await composer.boundingBox())!.height === 56, 3000, 'one line again');
      assert.ok(await composer.locator('.composer-options-btn').isVisible(), 'the settings are beside your words');
      await input.fill('Keep this draft while choosing settings');
    }
    await composer.getByRole('button', { name: /^Session settings(:|$)/ }).tap();
    // Each setting with what it's at; it opens its own page, and Back goes to the list of them.
    const sheet = page.getByRole('dialog', { name: 'Session settings', exact: true });
    await sheet.getByRole('button', { name: /^Model\s*\S/ }).tap();
    await sheet.getByRole('heading', { name: 'Model' }).waitFor();
    await sheet.getByRole('button', { name: 'Back to Session settings' }).tap();
    await sheet.getByRole('button', { name: /^Model\s*\S/ }).waitFor();
    // Measured where it comes to rest, not on its way up out of the box: a screenshot
    // doesn't wait for the rise.
    await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {}))));
    await sheet.screenshot(shots ? { path: join(shots, `${name}-settings-open.png`) } : {});
    const box = (await sheet.boundingBox())!;
    assert.ok(box.y > 0 && box.y + box.height <= (await composer.boundingBox())!.y + 1, `it stands on the box, and inside the screen: ${JSON.stringify(box)}`);
    await sheet.getByRole('button', { name: /^Effort/ }).tap();
    await sheet.getByRole('heading', { name: 'Effort' }).waitFor();
    await sheet.getByRole('button', { name: 'Back to Session settings' }).tap();
    await sheet.getByRole('button', { name: /^Model\s*\S/ }).waitFor();
    if (shots) await page.screenshot({ path: join(shots, `${name}-settings.png`) });
    // What opened it closes it.
    await composer.getByRole('button', { name: /^Session settings(:|$)/ }).tap();
    await sheet.waitFor({ state: 'detached' });
    assert.equal(await input.inputValue(), 'Keep this draft while choosing settings');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('phone: add menu uploads a real file; a failed send keeps text and file, changed it is the box as it was, and it goes once', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, composer, input, errors } = await open(devices['iPhone 15 Pro']);
  await composer.getByRole('button', { name: 'Add to message', exact: true }).tap();
  await composer.getByRole('menuitem', { name: 'Attach a file', exact: true }).waitFor();
  await composer.getByRole('menuitem', { name: 'Photos', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await composer.locator('input[type=file]').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('A real upload in a disposable host.') });
  await composer.locator('.composer-file:not(.uploading)').waitFor();
  await input.fill('Send with the attachment');
  await page.route('**/api/sessions/*/send', (route) => route.abort('failed'));
  await composer.getByRole('button', { name: 'Send', exact: true }).tap();
  await page.locator('.toast.error', { hasText: "Couldn't send" }).waitFor();
  const kept = page.locator('.msg.not-sent');
  await kept.getByText('Send with the attachment').waitFor();
  assert.match(await kept.locator('.bubble').innerText(), /note\.txt/, 'its file with it');
  assert.equal(await input.inputValue(), '', 'the box is free');
  assert.equal(await composer.locator('.composer-file').count(), 0);
  // Changed: the box as it was before sending, its tile and your words, the file named once.
  await kept.getByRole('button', { name: 'Change it' }).tap();
  await kept.waitFor({ state: 'detached' });
  assert.equal(await input.inputValue(), 'Send with the attachment');
  assert.deepEqual((await composer.locator('.composer-file').allInnerTexts()).map((t) => t.trim()), ['note.txt']);
  // Sent again it goes with its file, once: the same message to the host as long as it's unchanged.
  const bodies: Array<{ id: string; text: string }> = [];
  page.on('request', (r) => { if (r.method() === 'POST' && /\/send$/.test(r.url())) bodies.push(r.postDataJSON()); });
  await composer.getByRole('button', { name: 'Send', exact: true }).tap();
  await kept.waitFor();
  const tried = bodies.length;
  await page.unroute('**/api/sessions/*/send');
  await kept.getByRole('button', { name: 'Send again' }).tap();
  await kept.waitFor({ state: 'detached' });
  await until(() => bodies.length === tried + 1, 10_000, 'sent');
  assert.match(bodies[0].text, /note\.txt Send with the attachment$/);
  assert.equal(new Set(bodies.map((b) => `${b.id} ${b.text}`)).size, 1, 'the same message each time');
  await until(async () => (await hostHas(bodies[0].text)) === 1, 20_000, 'the host has it once');
  await page.waitForTimeout(1500);
  assert.ok((await received(bodies[0].text)) <= 1, 'never typed twice');
  assert.deepEqual(errors, []);
  await ctx.close();
});

/**
 * How many times the host has `said`: typed into the fixture (it prints RECEIVED:<text> for each),
 * or still waiting in its queue. Right after a send the session reads as working for 5 s, and what's
 * sent then waits there before it's typed in (longer on a loaded CI runner): either way the host has
 * it, and a message sent twice shows as two.
 */
// Read off the session's own window (a relaunch moves it; `it:` is whichever window is current).
const received = async (said: string) => {
  const id = ((await http(ah, 'GET', '/api/state')).json().windows as Array<{ uid: string; id: string }>).find((w) => w.uid === uid)?.id;
  return id ? ah.tmux('capture-pane', '-p', '-J', '-S', '-400', '-t', id).split(`RECEIVED:${said}`).length - 1 : 0;
};
// Counted between the two, it can read one short for a moment (taken off the queue, not yet typed): wait for a count.
const hostHas = async (said: string) => (await received(said)) + ((await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json() as Array<{ text: string }>).filter((q) => q.text === said).length;

/** Sends `said` from the box; the first request (only) meets `first`, the rest go through. Returns each request's body. */
async function sendWithFirst(page: import('playwright-core').Page, composer: import('playwright-core').Locator, input: import('playwright-core').Locator, said: string, first: (route: import('playwright-core').Route) => Promise<void>) {
  const bodies: Array<{ id?: string; text: string }> = [];
  let n = 0;
  await page.route('**/api/sessions/*/send', async (route) => {
    bodies.push(route.request().postDataJSON());
    if (n++ === 0) return first(route);
    return route.continue();
  });
  await input.fill(said);
  // Queue, while the agent works.
  await composer.getByRole('button', { name: /^Send( after this turn)?$/ }).click();
  return bodies;
}
const lostAnswer = async (route: import('playwright-core').Route) => {
  await route.fetch();
  await route.abort('connectionreset');
};
const neverArrived = (route: import('playwright-core').Route) => route.abort('internetdisconnected');

test('desktop: a send whose answer was lost is asked again under its id, and typed in once', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, composer, input, errors } = await open({ viewport: { width: 1280, height: 900 } });
  const said = `Answer lost on the way back ${Date.now()}`;
  const bodies = await sendWithFirst(page, composer, input, said, lostAnswer);
  await until(async () => (await hostHas(said)) > 0, 20_000, 'the host has it');
  await page.locator('.gui .msg.user', { hasText: said }).first().waitFor({ timeout: 15_000 });
  await page.waitForTimeout(3000);
  assert.equal(await page.locator('.toast.error', { hasText: "Couldn't send" }).count(), 0, 'no failure');
  assert.equal(await input.inputValue(), '', 'not back in the box');
  assert.ok(bodies.length >= 2, 'asked again');
  assert.match(bodies[0].id ?? '', /^[\w-]{1,40}$/, 'the send carries its outbox id');
  assert.deepEqual(new Set(bodies.map((b) => b.id)).size, 1, 'every ask under the same id');
  await until(async () => (await hostHas(said)) === 1, 20_000, 'the host has it once');
  assert.ok((await received(said)) <= 1, 'never typed twice');
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const how of ['Send again', 'Change it'] as const) test(`desktop: a send that never reached the host stands in the conversation, and by “${how}” it is the same message to the host`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, composer, input, errors } = await open({ viewport: { width: 1280, height: 900 } });
  const said = `Never reached the host, ${how} ${Date.now()}`;
  const ids: Array<string | undefined> = [];
  const offline = (route: import('playwright-core').Route) => (ids.push(route.request().postDataJSON().id), route.abort('internetdisconnected'));
  await page.route('**/api/sessions/*/send', offline);
  await input.fill(said);
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  const failed = page.locator('.toast.error', { hasText: "Couldn't send" });
  await failed.waitFor({ timeout: 20_000 });
  const kept = page.locator('.msg.not-sent', { hasText: said });
  await kept.waitFor();
  assert.equal(await input.inputValue(), '', 'the box is free');
  await failed.getByRole('button', { name: 'Dismiss' }).click();
  await page.unroute('**/api/sessions/*/send', offline);
  page.on('request', (r) => { if (r.method() === 'POST' && /\/send$/.test(r.url())) ids.push(r.postDataJSON().id); });
  const tried = ids.length;
  await kept.getByRole('button', { name: how }).click();
  if (how === 'Change it') {
    await until(async () => (await input.inputValue()) === said, 5_000, 'in the box');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
  }
  await until(async () => (await hostHas(said)) > 0, 20_000, 'sent the second time');
  assert.equal(ids.length, tried + 1, 'asked once more');
  assert.equal(await kept.count(), 0, 'and no longer said to be unsent');
  assert.match(ids[0] ?? '', /^[\w-]{1,40}$/);
  assert.deepEqual(new Set(ids).size, 1, 'the same id throughout: had any reached the host, the host would not type it twice');
  await until(async () => (await hostHas(said)) === 1, 20_000, 'the host has it once');
  assert.ok((await received(said)) <= 1, 'never typed twice');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the same words said a moment ago are no proof a lost send arrived: it goes in again', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, composer, input, errors } = await open({ viewport: { width: 1280, height: 900 } });
  const said = `Yes, go ahead ${Date.now()}`;
  await input.fill(said);
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await until(async () => (await hostHas(said)) === 1, 20_000, 'said once');
  await page.locator('.gui .msg.user', { hasText: said }).first().waitFor({ timeout: 15_000 });
  // Said again; this time the request never reaches the host, and the next ask does.
  await sendWithFirst(page, composer, input, said, neverArrived);
  await until(async () => (await hostHas(said)) === 2, 20_000, 'said twice, as asked');
  assert.equal(await page.locator('.toast.error', { hasText: "Couldn't send" }).count(), 0);
  assert.equal(await input.inputValue(), '');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop, an older host (no sendId): a lost answer is read off its conversation, a turn after the send', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, composer, input, errors } = await open({ viewport: { width: 1280, height: 900 } }, uid, 'light', (p) => asOlderHost(p, 'sendId'));
  const said = `Older host, answer lost ${Date.now()}`;
  const bodies = await sendWithFirst(page, composer, input, said, lostAnswer);
  await until(async () => (await hostHas(said)) > 0, 20_000, 'the host has it');
  await page.waitForTimeout(5000);
  assert.equal(await page.locator('.toast.error', { hasText: "Couldn't send" }).count(), 0, 'no failure');
  assert.equal(await input.inputValue(), '', 'not back in the box');
  assert.equal(bodies.length, 1, 'not asked again: an older host would type it twice');
  assert.equal(bodies[0].id, undefined, 'no id for a host that takes none');
  await until(async () => (await hostHas(said)) === 1, 20_000, 'the host has it once');
  assert.ok((await received(said)) <= 1, 'never typed twice');
  assert.deepEqual(errors, []);
  await page.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});

test('desktop, an older host: the same words said a moment ago are no proof; the send stands as not sent', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, composer, input, errors } = await open({ viewport: { width: 1280, height: 900 } }, uid, 'light', (p) => asOlderHost(p, 'sendId'));
  const said = `Older host, yes ${Date.now()}`;
  await input.fill(said);
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await until(async () => (await hostHas(said)) === 1, 20_000, 'said once');
  await page.locator('.gui .msg.user', { hasText: said }).first().waitFor({ timeout: 15_000 });
  await sendWithFirst(page, composer, input, said, neverArrived);
  await page.locator('.toast.error', { hasText: "Couldn't send" }).waitFor({ timeout: 20_000 });
  await page.locator('.msg.not-sent', { hasText: said }).waitFor();
  assert.equal(await page.locator('.gui .msg.user:not(.not-sent)', { hasText: said }).count(), 1, 'shown as sent once, as it was');
  assert.equal(await input.inputValue(), '', 'the box is free');
  await until(async () => (await hostHas(said)) === 1, 20_000, 'the host has it once');
  assert.ok((await received(said)) <= 1, 'never typed twice');
  assert.deepEqual(errors, []);
  await page.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});

/**
 * How much of the text in `clip` differs between two looks of the page (styles applied in
 * turn), as they are and with one moved a device pixel. A run of text can antialias a letter
 * its own way, so "the same" is: much closer than a pixel off would be.
 */
async function differing(page: import('playwright-core').Page, area: import('playwright-core').Locator, a: string, b: string, save?: string) {
  let clip = (await area.boundingBox())!;
  let n = 0;
  const shot = async (css: string) => {
    const style = await page.addStyleTag({ content: css });
    const png = await page.screenshot({ clip, animations: 'disabled', caret: 'hide', ...(save ? { path: `${save}-${++n}.png` } : {}) });
    await style.evaluate((el) => el.remove());
    return `data:image/png;base64,${png.toString('base64')}`;
  };
  let [one, two] = [await shot(a), await shot(b)];
  // Both of the same box: a turn ending between them makes Queue into Send, which is narrower,
  // and the text wraps elsewhere.
  for (let i = 0; i < 5; i++) {
    const now = (await area.boundingBox())!;
    if (now.x === clip.x && now.y === clip.y && now.width === clip.width && now.height === clip.height) break;
    clip = now;
    [one, two] = [await shot(a), await shot(b)];
  }
  return page.evaluate(async ([one, two]) => {
    const read = async (src: string) => {
      const img = new Image(); img.src = src; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d')!; ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, img.width, img.height).data;
    };
    const [x, y] = [await read(one), await read(two)];
    const img = new Image(); img.src = one; await img.decode();
    const w = img.width, h = img.height;
    const far = (i: number, j: number) => Math.abs(x[i] - y[j]) + Math.abs(x[i + 1] - y[j + 1]) + Math.abs(x[i + 2] - y[j + 2]) > 48;
    const inked = (i: number) => Math.abs(x[i] - x[0]) + Math.abs(x[i + 1] - x[1]) + Math.abs(x[i + 2] - x[2]) > 48;
    // Of the pixels the text inks, how many differ with the second look moved by (dx, dy).
    const off = (dx: number, dy: number) => {
      let ink = 0, n = 0;
      for (let py = 1; py < h - 1; py++) for (let px = 1; px < w - 1; px++) {
        const i = (py * w + px) * 4;
        if (!inked(i)) continue;
        ink++;
        if (far(i, ((py + dy) * w + px + dx) * 4)) n++;
      }
      return n / Math.max(1, ink);
    };
    return { aligned: off(0, 0), shifted: Math.min(off(1, 0), off(-1, 0), off(0, 1), off(0, -1)) };
  }, [one, two]);
}

for (const [name, options] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 15 Pro']]] as const) {
  test(`${name}: an @file is a chip in the box that opens the file, and its × takes it out`, { skip, timeout: 60_000 }, async () => {
    mkdirSync(join(ah.dir, 'files', 'src'), { recursive: true });
    writeFileSync(join(ah.dir, 'files', 'notes.md'), '# Notes\nhello from the notes\n');
    writeFileSync(join(ah.dir, 'files', 'src', 'app.ts'), 'export const app = 1;\n');
    const { ctx, page, composer, input, errors } = await open(options);
    // Long enough to wrap, so the layer has to break its lines where the box does.
    const draft = 'Read @notes.md and compare it with @src/app.ts, then tell @nobody what changed and why it matters for the next release';
    await input.fill(draft);
    const chips = composer.locator('.mention-chip');
    await until(async () => (await chips.count()) === 2, 8000, 'two chips');
    assert.deepEqual(await chips.allTextContents(), ['@notes.md', '@src/app.ts'], 'a name that is no file stays text');
    await input.blur();
    // The layer's letters lie on the box's own: drawn either way, the line looks the same.
    const off = await differing(page, composer.locator('.composer-input'),
      '.mention-layer { visibility: hidden } .composer textarea.has-mentions { color: var(--text) !important; -webkit-text-fill-color: var(--text) !important }',
      '.mention-chip { color: inherit !important; background: none !important; box-shadow: none !important; outline: none !important } .mention-x { color: inherit !important } .mention-x svg { display: none !important }', shots && join(shots, `${name}-align`));
    assert.ok(off.aligned < off.shifted / 3, `layer and box text line up (${(off.aligned * 100).toFixed(1)}% of the text differs; ${(off.shifted * 100).toFixed(1)}% a pixel off)`);
    if (shots) await composer.screenshot({ path: join(shots, `${name}-mentions.png`) });

    // On its name: the × is where its @ was.
    const first = (await chips.first().boundingBox())!;
    await chips.first().click({ position: { x: first.width - 8, y: first.height / 2 } });
    const sheet = page.getByRole('dialog', { name: 'notes.md' });
    await sheet.waitFor();
    await until(async () => (await sheet.locator('.file-preview-doc').innerText().catch(() => '')).includes('hello from the notes'), 8000, 'the file in the preview, read rendered');
    if (shots) await page.screenshot({ path: join(shots, `${name}-mention-preview.png`) });
    await sheet.getByRole('button', { name: /^Close/ }).first().click();
    await sheet.waitFor({ state: 'detached' });
    assert.equal(await input.inputValue(), draft, 'opening it leaves the text alone');

    await composer.getByRole('button', { name: 'Remove src/app.ts' }).click();
    assert.equal(await input.inputValue(), 'Read @notes.md and compare it with, then tell @nobody what changed and why it matters for the next release');
    assert.deepEqual(await chips.allTextContents(), ['@notes.md']);
    const where = (await input.inputValue()).indexOf(', then');
    assert.deepEqual(await input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]), [where, where], 'the caret where the chip was');
    // It comes with the change: a caret you put elsewhere right after stays there.
    const moved = await input.evaluate(async (el: HTMLTextAreaElement) => {
      document.querySelector<HTMLElement>('.composer [aria-label="Remove notes.md"]')!.click();
      el.setSelectionRange(2, 2);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return [el.selectionStart, el.selectionEnd, document.querySelectorAll('.composer .mention-chip').length];
    });
    assert.deepEqual(moved, [2, 2, 0]);
    // Still typing a mention: not a chip until the completion lets go of it.
    await input.fill('Look at @notes.md');
    await input.press('End');
    await page.waitForTimeout(300);
    assert.equal(await chips.count(), 0, `the mention under the caret is still being written (the box: ${JSON.stringify(await input.inputValue())})`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

// The chips' layer copies how the box lays its text out. A change to that which resizes neither box
// (its content or its border) went unseen: the layer kept the old lines over the box's new ones (Stack
// 6's CI caught the layer a padding behind the box). Inline on the box, and from a rule its composer's
// class turns on.
test('desktop: the chips follow the box when its text moves without the box resizing', { skip, timeout: 60_000 }, async () => {
  mkdirSync(join(ah.dir, 'files', 'src'), { recursive: true });
  writeFileSync(join(ah.dir, 'files', 'notes.md'), '# Notes\nhello from the notes\n');
  writeFileSync(join(ah.dir, 'files', 'src', 'app.ts'), 'export const app = 1;\n');
  const { ctx, page, composer, input, errors } = await open({ viewport: { width: 1440, height: 900 } });
  await input.fill('Read @notes.md and compare it with @src/app.ts, then tell @nobody what changed and why it matters for the next release');
  const chips = composer.locator('.mention-chip');
  await until(async () => (await chips.count()) === 2, 8000, 'two chips');
  await input.blur();
  const lineUp = async (how: string) => {
    const size = await input.evaluate((el) => `${el.offsetWidth}x${el.offsetHeight} ${el.clientWidth}`);
    const off = await differing(page, composer.locator('.composer-input'),
      '.mention-layer { visibility: hidden } .composer textarea.has-mentions { color: var(--text) !important; -webkit-text-fill-color: var(--text) !important }',
      '.mention-chip { color: inherit !important; background: none !important; box-shadow: none !important; outline: none !important } .mention-x { color: inherit !important } .mention-x svg { display: none !important }');
    assert.ok(off.aligned < off.shifted / 3, `${how}: layer and box text line up (${(off.aligned * 100).toFixed(1)}% of the text differs; ${(off.shifted * 100).toFixed(1)}% a pixel off)`);
    return size;
  };
  const before = await lineUp('as drawn');
  await input.evaluate((el) => (el.style.textIndent = '48px'));
  assert.equal(await lineUp('indented on the box'), before, 'the box itself kept its size');
  await input.evaluate((el) => (el.style.textIndent = ''));
  await page.addStyleTag({ content: '.composer.zz-moved textarea { text-indent: 48px }' });
  await composer.evaluate((el) => el.classList.add('zz-moved'));
  assert.equal(await lineUp("indented by its composer's class"), before, 'the box itself kept its size');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: an @file in a sent message is a chip in the feed that opens the file; in code it stays code', { skip, timeout: 60_000 }, async () => {
  writeFileSync(join(ah.dir, 'files', 'feed-notes.md'), 'notes for the feed\n');
  const sent = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Check @feed-notes.md and `@feed-notes.md` please' } });
  assert.equal(sent.status, 200, sent.body);
  const { ctx, page, errors } = await open(devices['iPhone 15 Pro']);
  const bubble = page.locator('.msg.user').filter({ hasText: 'Check @feed-notes.md' }).last();
  await bubble.waitFor();
  const chip = bubble.locator('a.mention-chip');
  await until(async () => (await chip.count()) === 1, 8000, 'the mention as a chip');
  assert.equal(await chip.textContent(), '@feed-notes.md');
  assert.equal(await bubble.locator('code').textContent(), '@feed-notes.md', 'in code it stays code');
  if (shots) await bubble.screenshot({ path: join(shots, 'phone-feed-mention.png') });
  await chip.click();
  const sheet = page.getByRole('dialog', { name: 'feed-notes.md' });
  await sheet.waitFor();
  await until(async () => (await sheet.locator('.file-preview-doc').innerText().catch(() => '')).includes('notes for the feed'), 8000, 'the file in the preview, read rendered');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: an attached picture is a tile and a chip where the caret was; it goes in that place and shows there in the feed', { skip, timeout: 60_000 }, async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
  const { ctx, page, composer, input, errors } = await open({ viewport: { width: 1440, height: 900 } });
  await input.fill('Look at  and tell me');
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(8, 8));
  await composer.locator('input[type=file]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: png });
  await composer.locator('.composer-file.image:not(.uploading)').waitFor();
  assert.equal(await input.inputValue(), 'Look at @shot.png and tell me', 'in at the caret, a space each side');
  const chip = composer.locator('.mention-chip.attached');
  await chip.waitFor();
  assert.equal(await chip.textContent(), '@shot.png');
  if (shots) await composer.screenshot({ path: join(shots, 'desktop-attached-chip.png') });
  // Its tile's × takes the chip out too.
  await composer.locator('input[type=file]').setInputFiles({ name: 'other.png', mimeType: 'image/png', buffer: png });
  await until(async () => (await input.inputValue()).includes('@other.png'), 8000, 'the second chip');
  await composer.getByRole('button', { name: 'Remove other.png' }).first().click();
  assert.equal(await input.inputValue(), 'Look at @shot.png and tell me');
  assert.equal(await composer.locator('.composer-file').count(), 1);

  const response = page.waitForResponse((r) => /\/send$/.test(r.url()) && r.request().method() === 'POST');
  await input.press('Enter');
  const sent = (await response).request().postDataJSON().text as string;
  assert.match(sent, /^Look at \/\S+\/ah\/uploads\/\S+-shot\.png and tell me$/, 'the path where the chip was');
  // The conversation's copy, not the bubble it takes the place of a moment after the send.
  const bubble = page.locator('.msg.user[data-seq]').filter({ hasText: 'and tell me' }).last();
  await bubble.locator('.user-images img').waitFor();
  const inFeed = bubble.locator('a.mention-chip');
  await inFeed.waitFor();
  assert.equal(await inFeed.textContent(), '@shot.png');
  assert.equal((await bubble.locator('.md').innerText()).trim(), 'Look at @shot.png and tell me', 'in its place in the words');
  if (shots) await bubble.screenshot({ path: join(shots, 'desktop-attached-feed.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
});

// Claude Code writes "[Image #1]" where the picture's path was and keeps the picture: the page didn't
// know its own message in that, and drew it a second time, dimmed, for half a minute.
test('desktop: a message with a picture is there once, as soon as the conversation has it', { skip, timeout: 60_000 }, async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
  const { ctx, page, composer, input, errors } = await open({ viewport: { width: 1440, height: 900 } });
  await input.fill('PICTURED ');
  await input.press('End');
  await composer.locator('input[type=file]').setInputFiles({ name: 'box.png', mimeType: 'image/png', buffer: png });
  await composer.locator('.composer-file.image:not(.uploading)').waitFor();
  await input.press('End');
  await input.pressSequentially(' its words are outside');
  await input.press('Enter');
  const mine = page.locator('.msg.user').filter({ hasText: 'its words are outside' });
  await mine.filter({ hasText: '@Picture' }).waitFor({ timeout: 15_000 });
  await page.locator('.gui-feed').getByText('Seen 1.').waitFor({ timeout: 15_000 });
  await page.waitForTimeout(500);
  assert.deepEqual((await mine.allInnerTexts()).map((t) => t.match(/@\S+/)?.[0]), ['@Picture'], 'once, as the conversation has it');
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const [name, options] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 15 Pro']]] as const) {
  test(`${name}: a chip drags to another place in the text, and a drag doesn't open it`, { skip, timeout: 60_000 }, async () => {
    writeFileSync(join(ah.dir, 'files', 'notes.md'), '# Notes\n');
    const { ctx, page, composer, input, errors } = await open(options);
    const chip = composer.locator('.mention-chip');
    // The last test's draft can still arrive from the host: this one's text, and only its chip.
    await until(async () => {
      if ((await input.inputValue()) !== 'Read @notes.md and then compare with src') await input.fill('Read @notes.md and then compare with src');
      return (await chip.count()) === 1 && (await input.inputValue()) === 'Read @notes.md and then compare with src';
    }, 8000, 'the draft with one chip');
    await input.blur();
    const from = (await chip.boundingBox())!;
    // The end of the text, in the layer that draws it.
    const to = await composer.locator('.mention-layer').evaluate((layer) => {
      const range = document.createRange();
      range.selectNodeContents(layer);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0);
      const last = rects[rects.length - 1];
      return { x: last.right - 1, y: last.top + last.height / 2 };
    });
    const start = { x: from.x + from.width - 6, y: from.y + from.height / 2 };
    // A finger through Chromium's touch input; WebKit has none to drive, so a pointer there.
    if (name === 'desktop' || webkitPath) {
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) await page.mouse.move(start.x + ((to.x - start.x) * i) / 8, start.y + ((to.y - start.y) * i) / 8);
      if (shots) await page.screenshot({ path: join(shots, 'desktop-drag.png') });
      await page.mouse.up();
    } else {
      // A finger: touch events, which the page sees as a touch pointer.
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start.x, y: start.y }] });
      for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + ((to.x - start.x) * i) / 8, y: start.y + ((to.y - start.y) * i) / 8 }] });
      if (shots) await page.screenshot({ path: join(shots, 'phone-drag.png') });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    await until(async () => (await input.inputValue()) !== 'Read @notes.md and then compare with src', 4000, 'the chip moved');
    assert.equal(await input.inputValue(), 'Read and then compare with src @notes.md ');
    await page.waitForTimeout(300);
    assert.equal(await page.getByRole('dialog', { name: 'notes.md' }).count(), 0, 'a drag is not a tap');
    assert.equal(await chip.count(), 1);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test('desktop: + pressed before its menu’s code is here opens it once it is, by key and by pointer; fetched with the page up, it opens offline', { skip, timeout: 60_000 }, async () => {
  let come!: () => void;
  let asked = 0;
  const here = new Promise<void>((r) => (come = r));
  const held = await open({ viewport: { width: 1440, height: 900 } }, uid, 'light', (page) =>
    page.route('**/assets/AddMenu-*.js', async (route) => (asked++, await here, route.continue())));
  const plus = (composer: import('playwright-core').Locator) => composer.getByRole('button', { name: 'Add to message', exact: true });
  const add = plus(held.composer);
  const menu = held.page.getByRole('menu', { name: 'Add to message' });
  const on = (what: string) => held.page.waitForFunction((what) => document.activeElement?.textContent?.startsWith(what), what, { timeout: 5000 });
  await add.focus();
  await held.page.keyboard.press('Enter');
  await menu.getByText('Loading…').waitFor({ timeout: 5000 });
  assert.equal(await menu.getByRole('menuitem').count(), 0, 'its lines aren’t here yet');
  come();
  await menu.getByRole('menuitem').first().waitFor({ timeout: 5000 });
  assert.ok(asked > 0, 'they were asked for');
  await on('Attach');
  await held.page.keyboard.press('ArrowUp');
  await on('Previous message');
  await held.page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  // The button itself: its aria-label is only there while its tooltip shows, which it doesn't for a focus given back.
  await held.page.waitForFunction(() => document.activeElement?.matches('.composer-add'), null, { timeout: 5000 });
  assert.deepEqual(held.errors, []);
  await held.ctx.close();

  // By pointer, its code on the way: the line pressed then does what it says.
  let release!: () => void;
  const later = new Promise<void>((r) => (release = r));
  const second = await open({ viewport: { width: 1440, height: 900 } }, uid, 'light', (page) =>
    page.route('**/assets/AddMenu-*.js', async (route) => (await later, route.continue())));
  await plus(second.composer).click();
  await second.page.getByText('Loading…').waitFor({ timeout: 5000 });
  release();
  await second.page.getByRole('menuitem', { name: /Name a file/ }).click();
  await until(async () => (await second.composer.getByRole('textbox', { name: 'Message', exact: true }).inputValue()) === '@', 5000, 'the @ in the box');
  await second.ctx.close();

  // Nobody pressed it yet: the page fetched it, and the network goes.
  let got = false;
  const third = await open({ viewport: { width: 1440, height: 900 } }, uid, 'light', async (page) => void page.on('requestfinished', (r) => (got ||= /AddMenu-/.test(r.url()))));
  await until(() => got, 15_000, 'its code, fetched ahead');
  await third.ctx.setOffline(true);
  await plus(third.composer).click();
  await third.page.getByRole('menuitem', { name: /Name a file/ }).waitFor({ timeout: 3000 });
  await third.ctx.close();
});

test('desktop: chips and Enter-to-send remain, and recall returns to the unsent draft', { skip, timeout: 60_000 }, async () => {
  await atRest();
  // Give recall a real host-side prompt, also when this test runs on its own.
  const earlier = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Earlier prompt' } });
  assert.equal(earlier.status, 200, earlier.body);
  // Recall has what was sent before once the page has it: it asks the host as it opens, and a
  // Previous pressed before the answer is in has nothing to recall.
  let history!: Promise<import('playwright-core').Response>;
  const { ctx, page, composer, input, errors } = await open({ viewport: { width: 1440, height: 900 } }, uid, 'light', async (p) => {
    history = p.waitForResponse((r) => new URL(r.url()).pathname === '/api/prompts');
  });
  await (await history).finished();
  // The settings are in the options button's menu; ↑ in an empty box recalls.
  assert.equal(await composer.locator('.tool-chip:visible').count(), 0);
  await composer.getByRole('button', { name: /^Session settings(:|$)/ }).click();
  const settings = page.getByRole('dialog', { name: 'Session settings', exact: true });
  await until(async () => (await settings.locator('.composer-option-row').count()) === 3, 3000, 'the three settings');
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'detached' });
  await input.click();
  await input.press('ArrowUp');
  await until(async () => (await input.inputValue()) !== '', 3000, 'what was sent last');
  await input.press('ArrowDown');
  assert.equal(await input.inputValue(), '', 'and down again, the box as it was');
  // What was sent before is a page of the box's +, the last two on its first; with words in the box it goes in beside them.
  await composer.getByRole('button', { name: 'Add to message', exact: true }).click();
  await composer.getByRole('menuitem', { name: 'You sent lately', exact: true }).click();
  await composer.getByRole('menuitem', { name: 'Earlier prompt', exact: true }).first().click();
  assert.equal(await input.inputValue(), 'Earlier prompt');
  await input.fill('Draft before history');
  await composer.getByRole('button', { name: 'Add to message', exact: true }).click();
  await composer.getByRole('menuitem', { name: 'You sent lately', exact: true }).click();
  await composer.getByRole('menuitem', { name: 'Earlier prompt', exact: true }).first().click();
  assert.equal(await input.inputValue(), 'Draft before history', 'your words stay');
  const beside = composer.getByRole('button', { name: /Earlier prompt/ });
  await beside.waitFor();
  await composer.locator('.snippet-remove').click();
  await beside.waitFor({ state: 'detached' });
  // And the agent's commands open as they do from "/".
  await input.fill('');
  await composer.getByRole('button', { name: 'Add to message', exact: true }).click();
  await composer.getByRole('menuitem', { name: /Run a command/ }).click();
  assert.equal(await input.inputValue(), '/');
  assert.equal(await input.evaluate((el) => el === document.activeElement), true);
  await input.fill('Desktop keyboard send');
  const response = page.waitForResponse((r) => /\/send$/.test(r.url()) && r.request().method() === 'POST');
  await input.press('Enter');
  assert.equal((await response).ok(), true);
  assert.equal(await input.inputValue(), '');
  if (shots) await page.screenshot({ path: join(shots, 'desktop.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
});

// A session's box: your words over a bottom line of +, what they go to, the microphone and Send. With a pointer it always
// stands so; a finger's empty one is one line, + and the microphone in its corners. Send comes up only once there's something
// to send, and that line stays where it is; the settings in one menu over the box, which stays too.
for (const [name, options] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 15 Pro']], ['ipad', devices['iPad Pro 11']]] as const) {
  test(`${name}: the box is your words over a bottom line that stays put, one line at rest under a finger, Send only with something to send, the settings in one menu`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, composer, input, errors } = await open(options);
    const touch = name !== 'desktop';
    const press = (l: import('playwright-core').Locator) => (touch ? l.tap() : l.click());
    const at = async (l: import('playwright-core').Locator) => (await l.boundingBox())!;
    const middle = (b: { y: number; height: number }) => b.y + b.height / 2;
    const add = composer.getByRole('button', { name: 'Add to message', exact: true });
    const corner = composer.locator('.composer-actions');
    const send = composer.getByRole('button', { name: 'Send', exact: true });
    const settings = composer.getByRole('button', { name: /^Session settings(:|$)/ });

    // Who it goes to, and nothing else (once an earlier test's turn has ended: until then it's "Say what's next").
    await composer.getByPlaceholder(/^Message [\w ]+$/).waitFor();
    const rest = await at(composer);
    const field = await at(input);
    if (touch) {
      assert.equal(rest.height, 56, `at rest it's one line: ${rest.height}`);
      const sliders = await at(settings);
      assert.ok(sliders.width >= 44 && sliders.height >= 44, `the settings are one press away, under a finger: ${JSON.stringify(sliders)}`);
      for (const [what, b] of [['+', await at(add)], ['the settings', sliders], ['the trailing corner', await at(corner)]] as const) {
        assert.ok(Math.abs(middle(b) - middle(rest)) <= 2, `${what} is centred in a one-line box: ${middle(b)} vs ${middle(rest)}`);
      }
      assert.ok((await at(add)).x + (await at(add)).width <= field.x + 1 && (await at(corner)).x >= field.x + field.width - 1, 'the text sits between the corners');
    } else {
      assert.ok(rest.height <= 88, `two lines and no more: ${rest.height}`);
      assert.equal(await settings.count(), 1);
      assert.ok(field.y + field.height <= (await at(add)).y + 1, 'the words are over the line');
    }
    assert.equal(await send.count(), 0, 'nothing to send: no Send');
    assert.equal(await composer.locator('.tool-chip:visible, .composer-model:visible').count(), 0, 'the settings are not in the box');
    const flat = await composer.evaluate((el) => (({ backgroundImage, borderTopWidth, borderTopLeftRadius }) => ({ backgroundImage, borderTopWidth, radius: parseFloat(borderTopLeftRadius) }))(getComputedStyle(el)));
    assert.deepEqual({ ...flat, radius: touch ? flat.radius >= rest.height / 2 : flat.radius === 24 }, { backgroundImage: 'none', borderTopWidth: '0px', radius: true }, 'one flat fill, a capsule while it is one line');

    await input.fill('Hi');
    await send.waitFor();
    // Measured at rest, not as it comes up.
    await send.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {}))));
    const line = await at(composer);
    if (!touch) assert.equal(line.height, rest.height, 'the first words move nothing');
    assert.ok(Math.abs(line.y + line.height - rest.y - rest.height) <= 1, 'its foot stays where it was');
    const [plus, disc0] = [await at(add), await at(send)];
    assert.ok(Math.abs(middle(disc0) - middle(plus)) <= 2, 'Send comes up in the corner, on the bottom line');
    assert.ok(disc0.x + disc0.width >= line.x + line.width - 10, 'in the corner');
    const disc = await send.evaluate((el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { w: r.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), clip: cs.backgroundClip }; });
    assert.ok(Math.abs(disc.w - 32) <= 1 && disc.clip === 'content-box', `Send is a 32px disc, in a full touch target for a finger: ${JSON.stringify(disc)}`);

    await input.fill('One\nTwo\nThree\nFour');
    const tall = await at(composer);
    assert.ok(tall.height > 90, `it grows with its lines: ${tall.height}`);
    assert.deepEqual([await at(add), await at(send)], [plus, disc0], 'and its bottom line stays where it was');
    const last = await input.evaluate((el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.bottom - parseFloat(cs.paddingBottom) - parseFloat(cs.lineHeight) / 2; });
    for (const [what, b] of [['+', plus], ['Send', disc0]] as const) assert.ok(b.y > last, `${what} is under the last line: ${b.y} vs ${last}`);

    // The settings: out of the way until asked for, then over the conversation, the box unmoved.
    await press(composer.getByRole('button', { name: /^Session settings(:|$)/ }));
    const menu = page.getByRole('dialog', { name: 'Session settings', exact: true });
    await menu.waitFor();
    await menu.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {}))));
    const menuBox = await at(menu);
    if (name !== 'phone') assert.ok(menuBox.y + menuBox.height <= (await at(settings)).y + 1, 'the menu is over its button, not on it');
    assert.equal((await at(composer)).y, tall.y, 'and the box stays where it is');
    for (const setting of ['Model', 'Effort', 'Permissions']) assert.match((await menu.locator('.composer-option-row', { hasText: setting }).innerText()).replace(/\s+/g, ' '), new RegExp(`^${setting} \\S`), `with what the session runs with: ${setting}`);
    if (shots) await page.screenshot({ path: join(shots, `${name}-one-field-settings.png`) });
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert.equal(await input.inputValue(), 'One\nTwo\nThree\nFour');
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

/**
 * iOS Safari's keyboard, in Chromium: a visualViewport that says what Safari's would (`window.keyboard(h)`:
 * the keyboard is up, `h` high; 0: it's gone), and a log of the page's scrolls.
 */
async function asIOSKeyboard(page: import('playwright-core').Page) {
  await page.addInitScript(() => {
    let k = 0;
    const vv = new EventTarget();
    Object.defineProperties(vv, {
      height: { get: () => innerHeight - k },
      width: { get: () => innerWidth },
      offsetTop: { get: () => 0 },
      offsetLeft: { get: () => 0 },
      pageTop: { get: () => scrollY },
      scale: { get: () => 1 },
    });
    Object.defineProperty(window, 'visualViewport', { value: vv });
    (window as unknown as { keyboard: (h: number) => void }).keyboard = (h) => {
      k = h;
      vv.dispatchEvent(new Event('resize'));
    };
  });
}

test('phone: a conversation opens on its end, and a table finding out whether it fits leaves it there', { skip, timeout: 60_000 }, async () => {
  // More than a screen, whatever ran before. The last reply's table names a file: once the page knows it's
  // there the name becomes a link, and the table is measured again with the conversation already on its end.
  writeFileSync(join(ah.dir, 'files', 'table-notes.md'), 'notes for the table\n');
  for (const text of ['Table one', 'Table two', 'Read @table-notes.md and `@table-notes.md` please']) {
    ah.tmux('send-keys', '-t', 'it:', '-l', text);
    ah.tmux('send-keys', '-t', 'it:', 'Enter');
  }
  await until(async () => (await http(ah, 'GET', `/api/sessions/${uid}/feed?limit=500`)).body.includes('Echoed **Read @table-notes.md'), 20_000, 'the replies');
  const { ctx, page, errors } = await open(devices['iPhone 15 Pro'], uid, 'light', (page) =>
    page.addInitScript(() => {
      // Where the conversation stands as a table begins to find out, and once it is laid out to be
      // measured: the same call. What else changes in that draw (the working line goes as the
      // agent finishes) has moved the page before the first of the two, and isn't the table's doing.
      const w = window as unknown as { measured: number; moved: string[] };
      w.measured = 0;
      w.moved = [];
      let before = 0;
      const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!;
      // The first thing it does, before it touches a rule: find its table.
      const find = Element.prototype.querySelector;
      Element.prototype.querySelector = function (this: Element, what: string) {
        if (what === 'table' && this.classList.contains('md-table')) before = this.closest('.gui-scroll')?.scrollTop ?? 0;
        return find.call(this, what);
      } as typeof find;
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
        ...width,
        get(this: HTMLElement) {
          const r = width.get!.call(this);
          const feed = this.tagName === 'TABLE' && this.closest('.gui-scroll');
          if (feed) {
            w.measured++;
            if (feed.scrollTop !== before) w.moved.push(`${before} to ${feed.scrollTop}`);
          }
          return r;
        },
      });
    }),
  );
  await page.waitForFunction(() => (window as unknown as { measured: number }).measured > 0 && document.querySelector('.gui-scroll')!.scrollTop > 0, null, { timeout: 15_000 });
  await page.waitForTimeout(700);
  const seen = await page.evaluate(() => {
    const el = document.querySelector('.gui-scroll')!;
    const { measured, moved } = window as unknown as { measured: number; moved: string[] };
    return { measured, moved, height: el.scrollHeight, short: el.scrollHeight - el.clientHeight - el.scrollTop };
  });
  assert.deepEqual(seen.moved, [], `measuring moves nothing (${JSON.stringify(seen)})`);
  assert.ok(seen.short <= 1, `on its end (${JSON.stringify(seen)})`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('iPhone Safari: the box rides the keyboard up and down, the header stays, and the shell takes its height after', { skip, timeout: 60_000 }, async () => {
  await atRest();
  const { ctx, page, input, errors } = await open(devices['iPhone 15 Pro'], uid, 'light', asIOSKeyboard);
  await page.locator('html[data-keyboard-ride-on]').waitFor({ state: 'attached', timeout: 10_000 });
  // The whole conversation drawn, its newest message and its oldest, before anything is measured.
  const seqs = ((await http(ah, 'GET', `/api/sessions/${uid}/feed?limit=500`)).json().entries as { seq: number; role?: string }[]).filter((e) => e.role === 'user' || e.role === 'assistant').map((e) => e.seq);
  for (const seq of [seqs.at(-1), seqs[0]]) await page.locator(`.gui-feed [data-seq="${seq}"]`).first().waitFor({ state: 'attached' });
  await page.evaluate(() => localStorage.removeItem('ah.keyboardRide'));
  const keyboard = (h: number) => page.evaluate((h) => (window as unknown as { keyboard: (h: number) => void }).keyboard(h), h);
  // The slides: animations on .session-main's own parts (the box's, the conversation's).
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    w.slides = () => {
      const main = document.querySelector('.session-main')!;
      return main.getAnimations({ subtree: true }).filter((a) => (a.effect as KeyframeEffect).target?.parentElement === main);
    };
    w.look = () => {
      const last = document.querySelector('.gui-feed')!.lastElementChild!;
      return {
        rides: document.documentElement.dataset.keyboardRide ?? null,
        keyboard: document.documentElement.dataset.keyboard ?? null,
        shell: document.querySelector('.app')!.clientHeight,
        slides: (w.slides as () => Animation[])().map((a) => ({ delay: Number(a.effect!.getTiming().delay ?? 0) })),
        box: Math.round(document.querySelector('form.composer')!.getBoundingClientRect().bottom),
        header: Math.round(document.querySelector('.mobile-session-chrome')!.getBoundingClientRect().top),
        last: Math.round(last.getBoundingClientRect().bottom),
        focused: document.activeElement?.matches('.composer textarea') ?? false,
      };
    };
  });
  type Look = { rides: string | null; keyboard: string | null; shell: number; slides: { delay: number }[]; box: number; header: number; last: number; focused: boolean };
  const look = () => page.evaluate(() => (window as unknown as { look: () => unknown }).look()) as Promise<Look>;
  // A slide sent to its end and looked at before the page hears it ended (a promise, later): the real
  // layout that takes over then must look the same.
  // Two frames in first, as a 200 ms slide is by then: what the keyboard's styles change (the header's
  // height, its room in the conversation) is told the next frame.
  const atEnd = () =>
    page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const w = window as unknown as { slides: () => Animation[]; look: () => unknown };
      for (const a of w.slides()) a.finish();
      return w.look();
    }) as Promise<Look>;
  // The first frame of the real layout: looked at as the ride hands over (its attribute goes then).
  const handover = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          const html = document.documentElement;
          new MutationObserver((_, mo) => {
            if (html.dataset.keyboardRide) return;
            mo.disconnect();
            resolve((window as unknown as { look: () => unknown }).look());
          }).observe(html, { attributes: true, attributeFilter: ['data-keyboard-ride'] });
        }),
    ) as Promise<Look>;
  const settled = () => page.waitForFunction(() => !document.documentElement.dataset.keyboardRide && (window as unknown as { slides: () => Animation[] }).slides().length === 0);
  const H = await page.evaluate(() => innerHeight);
  const K = 330;
  const before = await look();
  assert.equal(before.slides.length, 0);

  // The first tap: focused, the shell held at its height; nothing slides until the keyboard's news.
  await input.tap();
  let now = await look();
  assert.equal(now.focused, true, 'the tap focuses the box');
  assert.equal(now.rides, 'up');
  assert.deepEqual(now.slides, [], 'no slide before the keyboard is known');
  assert.equal(now.shell, before.shell);
  await keyboard(K);
  now = await look();
  assert.ok(now.slides.length >= 2, 'the box and the conversation slide up with the keyboard');
  assert.equal(now.shell, before.shell, 'the shell keeps its height while they slide');
  assert.equal(now.keyboard, '1', "the keyboard's own styles (the tab row aside) from the start");
  const taken = handover();
  const slid = await atEnd();
  assert.ok(slid.box <= H - K && slid.box > H - K - 40, `the box slid to just above the keyboard (${slid.box} of ${H - K})`);
  // Done: the shell over the keyboard, and nothing moved as the slide gave way to it.
  now = await taken;
  assert.equal(now.keyboard, '1');
  assert.equal(now.shell, H - K);
  assert.ok(Math.abs(now.box - slid.box) <= 1, `the box stays put as the shell takes over (${slid.box} → ${now.box})`);
  assert.ok(Math.abs(now.last - slid.last) <= 1, `and the conversation (${slid.last} → ${now.last})`);
  await settled();
  now = await look();
  assert.ok(now.box <= H - K && now.box > H - K - 40);
  assert.equal(now.header, before.header, 'the header stays');
  const learned = await page.evaluate(() => JSON.parse(localStorage.getItem('ah.keyboardRide') ?? '{}'));
  assert.deepEqual(Object.values(learned), [{ k: K }], "the keyboard's height learned, to lift the box by as it's focused next time");

  // Left: the shell back to its height at once, the box and the conversation held where they were, and
  // sliding down with the keyboard from that moment.
  const up = now;
  now = (await page.evaluate(() => {
    (document.querySelector('.composer textarea') as HTMLTextAreaElement).blur();
    return (window as unknown as { look: () => unknown }).look();
  })) as Look;
  assert.equal(now.keyboard, null);
  assert.equal(now.shell, before.shell);
  assert.ok(now.slides.length >= 2, 'down with the keyboard, from the moment it goes');
  assert.ok(Math.abs(now.box - up.box) <= 1, `the box held where it was to start (${up.box} → ${now.box})`);
  assert.ok(Math.abs(now.last - up.last) <= 1, `and the conversation (${up.last} → ${now.last})`);
  await keyboard(0);
  await settled();
  now = await look();
  assert.equal(now.box, before.box, 'back at the foot');
  assert.ok(Math.abs(now.last - before.last) <= 1, 'the conversation back where it was');

  // Again: never a slide before the keyboard's news (Safari would look at the box again, and scroll).
  await input.tap();
  now = await look();
  assert.deepEqual(now.slides, []);
  await keyboard(K);
  await settled();
  now = await look();
  assert.equal(now.shell, H - K);
  assert.ok(now.box <= H - K && now.box > H - K - 40);
  assert.equal(await page.evaluate(() => scrollY), 0, 'the page itself never scrolled');
  await input.evaluate((el) => el.blur());
  await keyboard(0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('mobile: real conversation scrolls behind glass; growing drafts and a keyboard keep messages reachable', { skip, timeout: 60_000 }, async () => {
  const text = 'Mobile glass scroll check. ' + 'Keep the conversation readable while the controls float above it. '.repeat(100);
  ah.tmux('send-keys', '-t', 'it:', '-l', text);
  ah.tmux('send-keys', '-t', 'it:', 'Enter');
  for (const [name, options] of [['phone', devices['iPhone 15 Pro']], ['ipad', devices['iPad Pro 11']]] as const) {
    const { ctx, page, composer, input, errors } = await open(options);
    const scroll = page.locator('.gui-scroll');
    const feed = page.locator('.gui-feed');
    const header = page.locator('.mobile-session-chrome');
    const dock = page.locator('.mobile-composer-dock');
    await page.waitForFunction(() => {
      const el = document.querySelector('.gui-scroll');
      return !!el && el.scrollHeight > el.clientHeight * 2;
    });
    const top = (await header.boundingBox())!;
    const viewport = (await scroll.boundingBox())!;
    assert.ok(viewport.y < top.y + top.height, 'the actual feed extends behind the header');
    const field = (await composer.boundingBox())!;
    assert.ok(viewport.y + viewport.height > field.y + field.height - 1, 'the actual feed extends behind the composer');
    assert.match(await composer.evaluate((el) => getComputedStyle(el).backgroundColor), /^(rgb\(|color\(srgb [\d. ]+\)$)/, 'and nothing of it shows through');
    // A reader's scroll (a wheel's turn with it): a script's alone keeps the feed on its end.
    await scroll.evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 })); el.scrollTop = (el.scrollHeight - el.clientHeight) * .4; });
    await page.locator('.gui-latest').waitFor();
    const reading = await scroll.evaluate((el) => el.scrollTop);
    await input.fill('A draft with room to think.\n'.repeat(15));
    await page.waitForFunction(() => {
      const dock = document.querySelector('.mobile-composer-dock')!;
      const feed = document.querySelector('.gui-feed')!;
      return parseFloat(getComputedStyle(feed).paddingBottom) >= dock.getBoundingClientRect().height;
    });
    assert.ok(Math.abs(await scroll.evaluate((el) => el.scrollTop) - reading) < 2, 'growing the draft keeps the reading position');
    const latest = (await page.locator('.gui-latest').boundingBox())!;
    assert.ok(latest.y + latest.height < (await dock.boundingBox())!.y, 'Latest stays above the writing surface');
    if (shots) await page.screenshot({ path: join(shots, `${name}-floating-glass.png`) });
    await page.locator('.gui-latest').tap();
    await until(async () => scroll.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 2), 5000, 'latest message reached').catch(async (e) => {
      console.error('Latest geometry:', name, await scroll.evaluate((el) => ({ top: el.scrollTop, height: el.scrollHeight, viewport: el.clientHeight })), await page.evaluate(() => document.activeElement?.tagName));
      if (shots) await page.screenshot({ path: join(shots, `${name}-latest-failure.png`) });
      throw e;
    });
    const last = (await feed.locator('.msg').last().boundingBox())!;
    assert.ok(last.y + last.height <= (await dock.boundingBox())!.y, 'last message clears the composer');
    await input.fill('');

    // A controlled paint probe in the REAL app tree catches ancestor captures
    // or masks blocking blur. The header's own words are sharp and no part of its glass.
    // Preserve the transcript's layout, then restore it.
    const probe = await page.addStyleTag({ content: '.gui-feed > *, .mobile-session-chrome > * { visibility: hidden !important; } .gui-scroll { background: repeating-linear-gradient(90deg, #000 0 4px, #fff 4px 8px); }' });
    const h = (await header.boundingBox())!;
    const c = (await composer.boundingBox())!;
    // Across the header and the box, over several of the stripes each.
    const across = (y: number, x: number) => Array.from({ length: 24 }, (_, i) => ({ x: x + i, y }));
    const spread = (px: number[][]) => Math.max(...[0, 1, 2].map((channel) => Math.max(...px.map((rgb) => rgb[channel])) - Math.min(...px.map((rgb) => rgb[channel]))));
    // Half-way down the header: at the glass's own edge Chromium's blur lets more through.
    const under = across(h.y + h.height / 2, h.x + h.width / 2);
    const filtered = spread(await readPixels(page, under));
    const box = await readPixels(page, across(c.y + 6, c.x + c.width / 2));
    await header.evaluate((el) => el.style.setProperty('--glass-blur', 'none'));
    const sharp = spread(await readPixels(page, under));
    // However thick the glass: without its blur the stripes show through, with it they're gone.
    assert.ok(sharp >= 12, `${name}: the feed is behind the header (its stripes differ by ${sharp})`);
    assert.ok(filtered <= sharp / 4, `${name}: the header blurs the real feed (${filtered} left of ${sharp})`);
    // The box is one flat colour: none of them comes through.
    assert.ok(spread(box) <= 1, `${name}: nothing of the feed in the box (${box.join(' | ')})`);
    await header.evaluate((el) => el.style.removeProperty('--glass-blur'));
    await probe.evaluate((el) => el.remove());

    if (name === 'phone') {
      // Exercise the real viewport tracker with a controlled visual viewport;
      // this checks geometry, not an actual iOS keyboard or PWA compositor.
      await input.focus();
      await page.evaluate(() => {
        Object.defineProperty(visualViewport, 'height', { configurable: true, value: 360 });
        visualViewport!.dispatchEvent(new Event('resize'));
      });
      await page.waitForFunction(() => document.documentElement.hasAttribute('data-keyboard'));
      await page.waitForFunction(() => {
        const h = document.querySelector('.mobile-session-chrome')!.getBoundingClientRect();
        const d = document.querySelector('.mobile-composer-dock')!.getBoundingClientRect();
        return d.bottom <= 361 && d.top >= h.bottom;
      });
      if (shots) await page.screenshot({ path: join(shots, 'phone-keyboard-geometry.png') });
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test("phone: the box keeps its width when the agent starts working: Stop comes in beside the microphone, which stays, and the options are in the +; a press meant for the words' end stops nothing", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, composer, input, errors } = await open(devices['iPhone 15 Pro'], uid, 'dark');
  const at = (el: Locator) => el.evaluate((node) => { const r = node.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right) }; });
  const mic = composer.locator('.composer-actions .mic-btn');
  const place = async () => ({ box: await at(input), mic: await at(mic) });
  const idle = await place();
  // A finger on its way to the end of the words as the agent starts: it lands on Stop the moment that is there.
  let stopped = 0;
  await page.route('**/interrupt', (route) => (stopped++, route.fulfill({ json: { ok: true } })));
  await page.evaluate(() => {
    const seen = new MutationObserver(() => {
      const stop = document.querySelector<HTMLElement>('.send-btn.stop');
      if (!stop) return;
      seen.disconnect();
      stop.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      document.documentElement.dataset.pressed = '1';
    });
    seen.observe(document.body, { childList: true, subtree: true });
  });
  if (shots) await composer.screenshot({ path: join(shots, 'phone-composer-idle.png') });
  ah.tmux('send-keys', '-t', 'it:', '-l', 'BEGIN_COMPOSER_WORK');
  ah.tmux('send-keys', '-t', 'it:', 'Enter');
  const stop = composer.getByRole('button', { name: 'Stop', exact: true });
  await stop.waitFor({ timeout: 15_000 });
  const [there, now] = [await place(), await at(stop)];
  assert.deepEqual({ mic: there.mic, left: there.box.left }, { mic: idle.mic, left: idle.box.left }, 'the words and the microphone are where they were');
  assert.ok(now.left >= there.box.right - 9 && now.right <= there.mic.left - 7, `Stop is between them, 8 px off from the microphone: ${JSON.stringify({ now, there })}`);
  assert.ok((await at(mic)).left - now.right >= 8, `room between Stop and the microphone: ${JSON.stringify({ now, mic: await at(mic) })}`);
  if (shots) await composer.screenshot({ path: join(shots, 'phone-composer-working.png') });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.pressed), '1', 'it was pressed as it came in');
  await page.waitForTimeout(400);
  assert.equal(stopped, 0, 'and that press stopped nothing');
  await stop.tap();
  await until(async () => stopped === 1, 3000, 'a press on it once it has been there stops the turn');
  await composer.getByRole('button', { name: 'Add to message', exact: true }).tap();
  await composer.getByRole('menuitem', { name: 'Session settings', exact: true }).tap();
  await page.getByRole('dialog', { name: 'Session settings', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a working agent takes a follow-up for after its turn, and it really enters its queue', { skip, timeout: 60_000 }, async () => {
  // Actual output in the fixture, started by the test before; the follow-up itself must go through the UI/API.
  if (!ah.tmux('capture-pane', '-p', '-t', 'it:').includes('Working')) {
    ah.tmux('send-keys', '-t', 'it:', '-l', 'BEGIN_COMPOSER_WORK');
    ah.tmux('send-keys', '-t', 'it:', 'Enter');
  }
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.some((w: any) => w.uid === uid && w.status === 'busy') && ah.tmux('capture-pane', '-p', '-t', 'it:').includes('Working'), 8000, 'working transcript fixture');
  assert.equal((await http(ah, 'DELETE', `/api/sessions/${uid}/queue`)).status, 200);
  const { ctx, page, composer, input, errors } = await open(devices['iPhone 15 Pro'], uid, 'dark');
  const followUp = 'A follow-up for after this response';
  await input.fill(followUp);
  const queue = composer.getByRole('button', { name: 'Send after this turn', exact: true });
  await queue.waitFor();
  if (shots) await page.screenshot({ path: join(shots, 'phone-queue-dark.png') });
  await queue.tap();
  const queued = await until(async () => {
    const items = (await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json();
    return items.some((item: any) => item.text === followUp) ? items : null;
  }, 8000, 'this follow-up appears in the real queue');
  assert.equal(queued.length, 1);
  assert.equal(await input.inputValue(), '');
  await composer.getByRole('button', { name: 'Stop', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a queued message edited and queued again goes back to its place', { skip, timeout: 60_000 }, async () => {
  const busy = async () => (await http(ah, 'GET', '/api/state')).json().windows.some((w: any) => w.uid === uid && w.status === 'busy');
  if (!(await busy())) {
    ah.tmux('send-keys', '-t', 'it:', '-l', 'BEGIN_COMPOSER_WORK');
    ah.tmux('send-keys', '-t', 'it:', 'Enter');
    await until(busy, 8000, 'working transcript fixture');
  }
  assert.equal((await http(ah, 'DELETE', `/api/sessions/${uid}/queue`)).status, 200);
  for (const text of ['first', 'second', 'third']) {
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).json().outcome, 'queued');
  }
  const { ctx, page, composer, input, errors } = await open(devices['iPhone 15 Pro'], uid, 'dark');
  const line = composer.locator('.queue-fold');
  await line.getByText('+2').waitFor();
  await line.tap();
  const tray = page.getByRole('list', { name: 'Queued messages' });
  await tray.getByRole('listitem').filter({ hasText: 'third' }).waitFor();
  await tray.getByRole('button', { name: 'Change: second', exact: true }).tap();
  await until(async () => (await input.inputValue()) === 'second', 5000, 'the middle one back in the box');
  await input.fill('second, reworded');
  if (shots) await page.screenshot({ path: join(shots, 'phone-queue-edit.png') });
  await composer.getByRole('button', { name: 'Send after this turn', exact: true }).tap();
  const placed = JSON.stringify(['first', 'second, reworded', 'third']);
  let order = '';
  await until(async () => (order = JSON.stringify((await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json().map((q: any) => q.text))) === placed, 8000, 'back in its place')
    .catch(() => assert.fail(`the queue reads ${order}`));
  await line.getByText('+2').waitFor();
  await line.tap();
  await until(async () => JSON.stringify(await tray.locator('.queue-text').allInnerTexts()) === placed, 8000, 'the list shows it in its place');
  assert.deepEqual(await tray.locator('.queue-number').allInnerTexts(), ['1', '2', '3'], 'numbered as they go');
  if (shots) await page.screenshot({ path: join(shots, 'phone-queue-edit-placed.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: New session closed to look elsewhere opens again as it was left, words and files', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1280, height: 900 } });
  await page.keyboard.press('Control+Shift+Enter');
  const dialog = page.locator('.new-session');
  await dialog.locator('#ns-prompt').waitFor();
  await dialog.locator('.ns-prompt input[type=file]').setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('The plan.') });
  await dialog.locator('.composer-file:not(.uploading)').waitFor();
  const path = await dialog.locator('.composer-file').getAttribute('title');
  await dialog.locator('#ns-prompt').fill('Follow @plan.txt and the notes in the other session');
  // Closed, to go and read the session behind it.
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await page.getByRole('form', { name: 'Message composer' }).waitFor();
  await page.keyboard.press('Control+Shift+Enter');
  await dialog.locator('#ns-prompt').waitFor();
  assert.equal(await dialog.locator('#ns-prompt').inputValue(), 'Follow @plan.txt and the notes in the other session');
  assert.equal(await dialog.locator('.composer-file').getAttribute('title'), path, 'its file, uploaded already');
  await dialog.locator('.mention-chip').filter({ hasText: '@plan.txt' }).waitFor();
  if (shots) await page.screenshot({ path: join(shots, 'new-session-kept.png') });
  // Emptied, it opens empty.
  await dialog.locator('.composer-file').hover();
  await dialog.locator('.composer-file-remove').click();
  // The file's chip goes with it, and on the next frame the caret goes back into the box where
  // the chip was: let that land, or it collapses the selection fill() is about to delete.
  await dialog.locator('.composer-file').waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.id === 'ns-prompt');
  await dialog.locator('#ns-prompt').fill('');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Shift+Enter');
  await dialog.locator('#ns-prompt').waitFor();
  assert.equal(await dialog.locator('#ns-prompt').inputValue(), '');
  assert.equal(await dialog.locator('.composer-file').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: New session offers a worktree in a repository, and one chosen there is not asked for in a folder that has none', { skip, timeout: 60_000 }, async () => {
  const [repo, plain] = ['zz-repo', 'zz-plain'].map((name) => join(ah.dir, 'files', name));
  execFileSync('mkdir', ['-p', repo, plain]);
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'first']);
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } });
  await page.keyboard.press('Control+Shift+Enter');
  const goTo = async (path: string) => {
    await page.locator('.ns-place').click();
    await page.getByLabel('Folder', { exact: true }).fill(path);
    await page.getByLabel('Folder', { exact: true }).press('Enter');
  };
  // What Start asks for, each time stopped on its way.
  const asked: Array<Record<string, unknown>> = [];
  await page.route('**/api/windows', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    asked.push(route.request().postDataJSON());
    await route.abort();
  });
  const start = async () => {
    const before = asked.length;
    await page.locator('.ns-dock button[type="submit"]').click();
    await page.waitForFunction(() => !document.querySelector('.ns-stage'));
    assert.equal(asked.length, before + 1);
    return asked[before];
  };
  await goTo(repo);
  const tree = page.locator('.ns-set', { hasText: 'Worktree' });
  await tree.filter({ hasText: 'Own' }).waitFor();
  await tree.click();
  await tree.filter({ hasText: 'Shared' }).waitFor();
  await page.getByText('In the main checkout, shared with anything else working in it.').waitFor();
  assert.equal((await start()).worktree, false);
  await tree.click();
  assert.equal((await start()).worktree, true);
  await goTo(plain);
  await tree.waitFor({ state: 'detached' });
  assert.equal('worktree' in (await start()), false, 'the host decides, as it does for one never touched');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// Last: it opens a window in the test's tmux session, which the tests above type into as "it:".
test('desktop: New session takes files for its first message, uploaded before the session exists', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1280, height: 900 } });
  await page.keyboard.press('Control+Shift+Enter');
  const dialog = page.locator('.new-session');
  await dialog.locator('#ns-prompt').waitFor();
  await dialog.getByRole('button', { name: 'Attach files', exact: true }).waitFor();
  await dialog.locator('.ns-prompt input[type=file]').setInputFiles({ name: 'brief.txt', mimeType: 'text/plain', buffer: Buffer.from('Notes for the new session.') });
  // On the host already, with no session yet: the tile's title is where it landed.
  await dialog.locator('.composer-file:not(.uploading)').waitFor();
  const path = await dialog.locator('.composer-file').getAttribute('title');
  assert.match(path ?? '', /\/ah\/uploads\/\S*brief\.txt$/);
  // A chip in the prompt where it was put, as in a session's box.
  assert.equal(await dialog.locator('#ns-prompt').inputValue(), '@brief.txt ');
  await dialog.locator('.mention-chip').filter({ hasText: '@brief.txt' }).waitFor();
  await dialog.locator('#ns-prompt').fill('Read @brief.txt first');
  if (shots) await page.screenshot({ path: join(shots, 'new-session-attached.png') });
  const sent = page.waitForRequest((r) => /\/api\/sessions\/[^/]+\/send$/.test(r.url()) && r.method() === 'POST');
  await dialog.getByRole('button', { name: /^Start/ }).click();
  const body = JSON.parse((await sent).postData() ?? '{}');
  assert.equal(body.text, `Read ${path} first`, 'the first message carries the file where its chip was');
  assert.deepEqual(errors, []);
  await ctx.close();
});

/** New session, up to Start: a file attached (its upload held until `releaseUpload`), and the first message. */
async function startWithFile(page: import('playwright-core').Page, words: string) {
  let releaseUpload = () => {};
  const uploadHeld = new Promise<void>((r) => (releaseUpload = r));
  await page.route('**/api/upload?*', async (route) => {
    await uploadHeld;
    await route.continue();
  });
  await page.keyboard.press('Control+Shift+Enter');
  await page.locator('.ns-tile', { hasText: 'Starter' }).click();
  const dialog = page.locator('.new-session');
  await dialog.locator('#ns-prompt').waitFor();
  await dialog.getByRole('button', { name: 'Attach files', exact: true }).waitFor();
  await dialog.locator('.ns-prompt input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Notes.') });
  await dialog.locator('.composer-file.uploading').waitFor();
  await dialog.locator('#ns-prompt').fill(words);
  const from = await page.evaluate(() => location.hash);
  await dialog.getByRole('button', { name: /^Start/ }).click();
  return { dialog, from, releaseUpload };
}

test('desktop: a file attached mid-sentence in New session is its chip at the caret, the caret after it in the same paint', { skip, timeout: 60_000 }, async () => {
  // A frame later, the caret landed on whatever came since: words selected to be typed over were
  // collapsed to after the chip, and the typing went after it (the chip twice, once as its path).
  const { ctx, page, errors } = await open({ viewport: { width: 1280, height: 900 } });
  await page.keyboard.press('Control+Shift+Enter');
  const dialog = page.locator('.new-session');
  await dialog.locator('#ns-prompt').fill('Read please');
  await dialog.locator('#ns-prompt').evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 5));
  // The box as it is when the tile first shows: before any frame.
  await page.evaluate(() => {
    (window as any).atTile = new Promise((resolve) => {
      const seen = new MutationObserver(() => {
        if (!document.querySelector('.new-session .composer-file')) return;
        seen.disconnect();
        const box = document.querySelector<HTMLTextAreaElement>('#ns-prompt')!;
        resolve({ text: box.value, caret: box.selectionStart });
      });
      seen.observe(document.body, { childList: true, subtree: true });
    });
  });
  await dialog.locator('.ns-prompt input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Notes.') });
  const atTile = await page.evaluate(() => (window as any).atTile);
  assert.deepEqual(atTile, { text: 'Read @notes.txt please', caret: 'Read @notes.txt '.length });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: New session goes to the session at once; its first message and its file follow it there', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1280, height: 900 } });
  let releaseSend = () => {};
  const sendHeld = new Promise<void>((r) => (releaseSend = r));
  const sends: string[] = [];
  await page.route('**/api/sessions/*/send', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    sends.push(route.request().postDataJSON().text);
    await sendHeld;
    await route.continue();
  });
  const { dialog, from, releaseUpload } = await startWithFile(page, 'Begin with @notes.txt please');
  // There at once: the file still uploading, nothing sent yet.
  await dialog.waitFor({ state: 'detached', timeout: 10_000 });
  await until(async () => (await page.evaluate(() => location.hash)) !== from, 5000, 'the new session open');
  const bubble = page.locator('.msg.user.pending').filter({ hasText: 'Begin with' });
  await bubble.waitFor({ timeout: 5000 });
  if (shots) await page.screenshot({ path: join(shots, 'new-session-at-once.png') });
  assert.deepEqual(sends, [], 'nothing sent while its file uploads');
  // The file lands: the message goes, its path where its chip was.
  releaseUpload();
  await until(() => sends.length === 1, 10_000, 'the first message sent');
  assert.match(sends[0], /^Begin with \/\S*\/ah\/uploads\/\S*notes\.txt please$/);
  releaseSend();
  // Typed into the new session (Starter, which shows what it's given).
  const fresh = (await page.evaluate(() => location.hash)).slice(1);
  const win = (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === fresh);
  await until(() => ah.tmux('capture-pane', '-p', '-J', '-t', win.id).includes('Begin with /'), 15_000, 'the message in the new session');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: New session's first message that couldn't go waits in the new session's box, with its file", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1280, height: 900 } });
  await page.route('**/api/sessions/*/send', (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Host trouble' }) }) : route.continue()));
  const { dialog, from, releaseUpload } = await startWithFile(page, 'Plan from @notes.txt');
  await dialog.waitFor({ state: 'detached', timeout: 10_000 });
  await until(async () => (await page.evaluate(() => location.hash)) !== from, 5000, 'the new session open');
  releaseUpload();
  const box = page.getByRole('form', { name: 'Message composer' });
  const input = box.getByRole('textbox', { name: 'Message', exact: true });
  await until(async () => (await input.inputValue()) === 'Plan from @notes.txt', 10_000, 'the message back in the box');
  assert.equal(await box.locator('.composer-file').count(), 1, 'with its file');
  assert.equal(await page.locator('.msg.user.pending').count(), 0, 'no bubble left behind');
  assert.ok(errors.length === 0, errors.join('\n'));
  await ctx.close();
});

test('desktop, an older host: a queued send whose answer was lost is found in its queue, and queued once', { skip, timeout: 60_000 }, async () => {
  // After the queue test above, the fixture works for good: what's sent now is queued.
  const queue = async () => (await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json() as Array<{ text: string }>;
  const { ctx, page, composer, input, errors } = await open({ viewport: { width: 1280, height: 900 } }, uid, 'light', (p) => asOlderHost(p, 'sendId'));
  const said = `Older host, queued ${Date.now()}`;
  const bodies = await sendWithFirst(page, composer, input, said, lostAnswer);
  await until(async () => (await queue()).some((q) => q.text === said), 20_000, 'queued on the host');
  await page.waitForTimeout(5000);
  assert.equal(await page.locator('.toast.error', { hasText: "Couldn't send" }).count(), 0, 'no failure');
  assert.equal(await input.inputValue(), '', 'not back in the box to queue again');
  assert.equal(bodies.length, 1);
  assert.equal((await queue()).filter((q) => q.text === said).length, 1, 'queued once');
  assert.deepEqual(errors, []);
  await page.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});

test('Switch model before its page is here: the menu has the keys at once, so what you type and Enter stay out of the box; the models as they come', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, input, errors } = await open({ viewport: { width: 1440, height: 900 } }, uid, 'light', (page) =>
    page.addInitScript(() => localStorage.setItem('ah.shortcuts.v1', JSON.stringify({ 'pick-model': [{ key: 'u', ctrl: true, alt: true }] }))));
  let come!: () => void;
  const here = new Promise<void>((r) => (come = r));
  let asked = 0;
  const sends: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && /\/send$/.test(r.url())) sends.push(r.postDataJSON().text); });
  const menu = page.getByRole('dialog', { name: 'Session settings', exact: true });
  const model = menu.locator('.picker[aria-label="Model"]');
  const has = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent);
  const changes: string[] = [];
  page.on('request', (r) => r.method() === 'POST' && /\/(switch|relaunch)$/.test(r.url()) && changes.push(r.url()));
  // As it is with its page there: the keys go to the model it has.
  await input.fill('Half a thought');
  await page.keyboard.press('Control+Alt+u');
  await model.waitFor();
  await until(async () => /✓$/.test((await has()) ?? ''), 3000, 'on what is chosen');
  const keys = await has();
  await ctx.route('**/assets/pickerPages-*.js', async (route) => (asked++, await here, route.continue()));
  await page.reload();
  await input.waitFor();
  await input.fill('Half a thought');
  await page.keyboard.press('Control+Alt+u');
  await page.keyboard.type('yes');
  await menu.getByText('Loading…').waitFor({ timeout: 5000 });
  assert.ok(asked > 0, 'its page was asked for');
  assert.equal(await model.count(), 0, 'and is still to come');
  assert.equal(await has(), 'Session settings', 'the menu itself has the keys till then');
  come();
  await model.getByRole('button', { name: 'Sonnet' }).waitFor();
  assert.equal(await has(), keys, 'then what is chosen');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  assert.deepEqual([sends, changes], [[], []], 'nothing was sent, nor changed: it’s the one it has');
  assert.equal(await input.inputValue(), 'Half a thought');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Switch model when its page can\'t be had: the menu says so with Try again, the rest of the page stays; then the models, and the menu has the keys', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, input, errors } = await open({ viewport: { width: 1440, height: 900 } }, uid, 'light', (page) =>
    page.addInitScript(() => {
      localStorage.setItem('ah.shortcuts.v1', JSON.stringify({ 'pick-model': [{ key: 'u', ctrl: true, alt: true }] }));
      // The page has just loaded again for a missing part: it doesn't once more.
      sessionStorage.setItem('ah.chunkReload', String(Date.now()));
    }));
  let gone = true;
  await ctx.route('**/assets/pickerPages-*.js', (route) => (gone ? route.fulfill({ status: 404, body: 'Not found' }) : route.continue()));
  await page.reload();
  await input.waitFor();
  await input.fill('Half a thought');
  await page.keyboard.press('Control+Alt+u');
  const menu = page.getByRole('dialog', { name: 'Session settings', exact: true });
  const said = menu.getByRole('alert');
  await said.waitFor();
  assert.match(await said.innerText(), /couldn’t load/i);
  assert.equal(await page.getByText('Something broke').count(), 0);
  if (shots) await page.screenshot({ path: join(shots, 'model-page-missing.png') });
  // Still not there: said again.
  await said.getByRole('button', { name: 'Try again' }).click();
  await said.getByRole('button', { name: 'Try again' }).waitFor();
  gone = false;
  await said.getByRole('button', { name: 'Try again' }).press('Enter');
  await menu.locator('.picker[aria-label="Model"]').getByRole('button', { name: 'Sonnet' }).waitFor();
  assert.equal(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), true, 'the menu has the keys');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  assert.equal(await input.inputValue(), 'Half a thought');
  assert.deepEqual(errors, []);
  await ctx.close();
});
