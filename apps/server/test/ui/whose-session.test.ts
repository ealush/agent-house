// New session says whose the session will be (docs/spec/17-spaces.md SPC-6): in a Space with a Chief
// its host gives it to that Chief, so the form names them, however it was opened and as its Space
// changes, and offers Independent only where nobody will have it. A real host; what it then made
// of each session is what the form is held to.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, startBed, windows } from '../fake-agents.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_UI_SHOTS;
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
/** Two Spaces with a project each and a Chief, and a project in neither. */
const at = (name: string) => join(ah.dir, 'files', name);
const chiefs: Record<string, string> = {};

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  if (shots) mkdirSync(shots, { recursive: true });
  ah = await startBed({}, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
  for (const name of ['orbit-web', 'orbit-api', 'orbit-site']) mkdirSync(at(name), { recursive: true });
  for (const name of ['orbit-web', 'orbit-api', 'orbit-site']) await launch(ah, 'claude', at(name), `In ${name}`);
  for (const [space, project] of [['Launch', 'orbit-web'], ['Harbour', 'orbit-api']]) {
    assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name: space, projects: [at(project)] } })).status, 201);
    chiefs[space] = await chief(space, `${space} chief`);
  }
});
after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

async function chief(space: string, label: string): Promise<string> {
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `~/spaces/${space}`, label, space, autoSubscribe: false, supervision: { role: 'chief', space } } });
  assert.equal(made.status, 201, made.body);
  const { uid } = made.json();
  await until(async () => (await windows(ah)).some((w) => w.uid === uid && w.supervision?.role === 'chief' && w.space === space), 15_000, `${label} up`);
  return uid;
}

const form = (page: Page) => page.locator('.ns-screen');
const setting = (page: Page, name: string) => form(page).locator('.ns-set', { hasText: name });
const whose = async (page: Page) => (await setting(page, 'Supervision').locator('.ns-set-value').innerText()).trim();
/** What the choice offers, the chosen one first said; closed again. */
async function offered(page: Page) {
  await setting(page, 'Supervision').click();
  const box = page.locator('.picker[aria-label="Supervision"]');
  await box.waitFor();
  const all = (await box.locator('.picker-name > span:first-child').allInnerTexts()).map((x) => x.trim());
  const on = (await box.locator('.picker-row.on .picker-name > span:first-child').allInnerTexts()).map((x) => x.trim());
  await page.keyboard.press('Escape');
  await box.waitFor({ state: 'detached' });
  return { all, on };
}
async function pick(page: Page, name: string, choice: string) {
  await setting(page, name).click();
  await page.locator(`.picker[aria-label="${name}"]`).getByRole('button', { name: choice }).click();
}
/** Starts it, and says whose the host made it. */
async function start(page: Page) {
  const before = new Set((await windows(ah)).map((w) => w.uid));
  await form(page).getByRole('button', { name: /^Start / }).click();
  const made = await until(async () => (await windows(ah)).find((w) => !before.has(w.uid)), 15_000, 'started');
  return made.supervision?.managedBy ?? null;
}

async function open(hash: string, size: 'desktop' | 'phone' = 'desktop') {
  const ctx = await browser.newContext(size === 'phone' ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${ah.port}/${hash}`, { waitUntil: 'networkidle' });
  return { ctx, page, errors };
}
const sessionIn = async (project: string) => (await windows(ah)).find((w) => w.title === `In ${project}`)!.uid as string;

test("desktop: opened by its keys, it names the Space's Chief, who has the session once started, and follows the Space and the folder", { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await open(`#${await sessionIn('orbit-web')}`);
  await page.keyboard.press('Control+Shift+Enter');
  await setting(page, 'Supervision').waitFor();
  assert.equal(await whose(page), 'Launch chief');
  assert.deepEqual(await offered(page), { all: ['Supervised by Launch chief', 'Chief of Staff for Launch'], on: ['Supervised by Launch chief'] }, 'Independent would not be true');
  assert.deepEqual(await form(page).locator('.ns-set.own', { hasText: 'Supervision' }).count(), 0, 'as it comes: nothing you changed');
  // Another Space, then none, then back by the folder.
  await pick(page, 'Space', 'Harbour');
  assert.equal(await whose(page), 'Harbour chief');
  await pick(page, 'Space', 'No Space');
  assert.equal(await whose(page), 'Independent');
  assert.deepEqual(await offered(page), { all: ['Independent (no supervisor)', 'Chief of Staff'], on: ['Independent (no supervisor)'] });
  assert.equal(await start(page), null, 'in no Space, it is nobody’s');
  // The same way in again, as it comes.
  await page.goto(`http://localhost:${ah.port}/#${await sessionIn('orbit-web')}`);
  await page.keyboard.press('Control+Shift+Enter');
  await setting(page, 'Supervision').waitFor();
  assert.equal(await whose(page), 'Launch chief');
  assert.equal(await start(page), chiefs.Launch, 'the one it named');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: from a Space's page, what was asked for there doesn't follow it to another Space; a second Chief is a choice, the first has the rest", { skip, timeout: 120_000 }, async () => {
  const second = await chief('Launch', 'Night chief');
  const { ctx, page, errors } = await open('');
  const fromPage = async () => {
    await page.locator('button.title-pick').click();
    await page.getByRole('menuitemradio', { name: /^Launch/ }).click();
    await page.locator('main').getByRole('button', { name: 'New session' }).first().click();
    await setting(page, 'Supervision').waitFor();
  };
  await fromPage();
  assert.equal(await whose(page), 'Launch chief', 'the first of the two');
  assert.deepEqual((await offered(page)).all, ['Supervised by Launch chief', 'Supervised by Night chief', 'Chief of Staff for Launch']);
  await pick(page, 'Supervision', 'Supervised by Night chief');
  assert.equal(await whose(page), 'Night chief');
  await pick(page, 'Space', 'Harbour');
  assert.equal(await whose(page), 'Harbour chief', 'the Night chief is not there');
  assert.equal(await start(page), chiefs.Harbour);
  await page.goto(`http://localhost:${ah.port}/`);
  await fromPage();
  await pick(page, 'Supervision', 'Supervised by Night chief');
  assert.equal(await start(page), second);
  await http(ah, 'POST', `/api/sessions/${second}/terminate`);
  await until(async () => !(await windows(ah)).some((w) => w.uid === second), 15_000, 'the second ended');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("a Space's page with one Chief: an agent is that Chief's and says so, a shell is nobody's and says nothing", { skip, timeout: 120_000 }, async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const { ctx, page, errors } = await open('', size);
    await page.locator('button.title-pick').click();
    await page.getByRole('menuitemradio', { name: /^Harbour/ }).click();
    await page.locator('main').getByRole('button', { name: 'New session' }).first().click();
    await setting(page, 'Supervision').waitFor();
    assert.equal(await whose(page), 'Harbour chief');
    assert.deepEqual((await offered(page)).all, ['Supervised by Harbour chief', 'Chief of Staff for Harbour']);
    if (shots) {
      await setting(page, 'Supervision').click();
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(shots, `whose-${size}.png`) });
      await page.keyboard.press('Escape');
    }
    await form(page).locator('.ns-tile', { hasText: 'Shell' }).click();
    assert.equal(await setting(page, 'Supervision').count(), 0);
    assert.equal(await start(page), null, 'a shell is never a Chief’s');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('a project in no Space: nobody has it, and nothing about a Chief is said', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open(`#${await sessionIn('orbit-site')}`);
  await page.keyboard.press('Control+Shift+Enter');
  await setting(page, 'Space').waitFor();
  assert.equal(await setting(page, 'Supervision').count(), 0);
  assert.equal(await start(page), null);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a session that is slow to start takes nobody to it who has gone elsewhere since, and closes no New session opened there', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await open(`#${await sessionIn('orbit-web')}`);
  // The host has made it; the page hears of it when we say.
  let answer = () => {};
  const said = new Promise<void>((ok) => (answer = ok));
  await page.route('**/api/windows', async (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    const made = await r.fetch();
    await said;
    await r.fulfill({ response: made });
  });
  await page.keyboard.press('Control+Shift+Enter');
  await setting(page, 'Space').waitFor();
  await pick(page, 'Space', 'Harbour');
  await start(page);
  const elsewhere = await sessionIn('orbit-web');
  await page.evaluate((uid) => (location.hash = `#${uid}`), await sessionIn('orbit-site'));
  await form(page).waitFor({ state: 'detached' });
  await page.evaluate((uid) => (location.hash = `#${uid}`), elsewhere);
  await page.locator('.session-head', { hasText: 'In orbit-web' }).waitFor();
  await page.keyboard.press('Control+Shift+Enter');
  await setting(page, 'Supervision').waitFor();
  const heard = page.waitForResponse((r) => r.url().endsWith('/api/windows') && r.request().method() === 'POST');
  answer();
  await heard;
  await page.waitForTimeout(2000);
  assert.ok(new URL(page.url()).hash.includes(elsewhere), `still where you went: ${page.url()}`);
  assert.equal(await form(page).count(), 1, 'and the New session opened there is still open');
  assert.equal(await whose(page), 'Launch chief', 'for the folder it was opened from');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: a session that couldn't start, left meanwhile, says so where you are; opened again it is as you left it", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open(`#${await sessionIn('orbit-web')}`);
  let answer = () => {};
  const said = new Promise<void>((ok) => (answer = ok));
  let asked = 0;
  await page.route('**/api/windows', async (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    asked++;
    await said;
    await r.fulfill({ status: 500, json: { error: 'No room for another session' } });
  });
  const message = form(page).locator('.ns-prompt textarea');
  await page.keyboard.press('Control+Shift+Enter');
  await message.fill('Tidy the harbour notes');
  await form(page).getByRole('button', { name: /^Start / }).click();
  await until(async () => asked === 1, 5000, 'Start');
  const elsewhere = await sessionIn('orbit-site');
  await page.evaluate((uid) => (location.hash = `#${uid}`), elsewhere);
  await form(page).waitFor({ state: 'detached' });
  answer();
  await page.getByText("Couldn't start the session").waitFor();
  assert.ok(new URL(page.url()).hash.includes(elsewhere), 'where you went');
  await page.keyboard.press('Control+Shift+Enter');
  await message.waitFor();
  assert.equal(await message.inputValue(), 'Tidy the harbour notes');
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const other of ['', 'Paint the pier'])
  test(`desktop: a session that couldn't start, with ${other ? 'other words' : 'an empty New session'} open by then: its message is there to copy until that's closed`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors } = await open(`#${await sessionIn('orbit-web')}`);
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
    let answer = () => {};
    const said = new Promise<void>((ok) => (answer = ok));
    let asked = 0;
    await page.route('**/api/windows', async (r) => {
      if (r.request().method() !== 'POST') return r.fallback();
      asked++;
      await said;
      await r.fulfill({ status: 500, json: { error: 'No room for another session' } });
    });
    const message = form(page).locator('.ns-prompt textarea');
    await page.keyboard.press('Control+Shift+Enter');
    await message.fill('Tidy the harbour notes');
    await form(page).getByRole('button', { name: /^Start / }).click();
    await until(async () => asked === 1, 5000, 'Start');
    const elsewhere = await sessionIn('orbit-site');
    await page.evaluate((uid) => (location.hash = `#${uid}`), elsewhere);
    await form(page).waitFor({ state: 'detached' });
    await page.keyboard.press('Control+Shift+Enter');
    await message.waitFor();
    if (other) await message.fill(other);
    await page.clock.install();
    answer();
    // Not the hidden line that says them to a screen reader.
    const toasts = page.locator('.toast-stack');
    const copy = toasts.getByRole('button', { name: 'Copy its message' });
    await copy.waitFor();
    if (!other) {
      // A new build waits, and the page is put down: it loads itself again over nothing it alone has.
      await page.route(`http://localhost:${ah.port}/`, async (r) => {
        const res = await r.fetch();
        await r.fulfill({ response: res, body: (await res.text()).replace(/<meta name="ah-build" content="[^"]*"/, '<meta name="ah-build" content="next-build"') });
      });
      const put = (state: string) =>
        page.evaluate((state) => {
          Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
          Object.defineProperty(document, 'hidden', { value: state === 'hidden', configurable: true });
          document.dispatchEvent(new Event('visibilitychange'));
        }, state);
      let loads = 0;
      page.on('framenavigated', () => loads++);
      await page.clock.fastForward(60_000);
      await put('visible');
      await page.getByText('ah was updated').first().waitFor();
      await put('hidden');
      await new Promise((ok) => setTimeout(ok, 1500));
      assert.equal(loads, 0, 'no reload over the message');
      await put('visible');
    }
    // Longer than any other stays, and more of them than are shown at once.
    for (let n = 0; n < 5; n++) await page.evaluate((n) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: `Something else ${n}` })), n);
    await toasts.getByText('Something else 4').waitFor();
    await page.clock.fastForward(60_000);
    await toasts.getByText('Something else 4').waitFor({ state: 'detached' });
    await page.clock.fastForward(60_000);
    assert.equal(await message.inputValue(), other, 'what stands in the form stays');
    await copy.click();
    await toasts.getByText('Copied its message').waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Tidy the harbour notes');
    assert.equal(await toasts.getByText("Couldn't start the session").count(), 0);
    assert.deepEqual(errors, []);
    await page.unrouteAll({ behavior: 'wait' });
    await ctx.close();
  });

test('desktop: the page gone before Start was answered, with another New session begun: both have their words there again', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open(`#${await sessionIn('orbit-web')}`);
  let asked = 0;
  // Never answered.
  await page.route('**/api/windows', (r) => (r.request().method() === 'POST' ? void asked++ : r.fallback()));
  await page.keyboard.press('Control+Shift+Enter');
  await form(page).locator('.ns-prompt textarea').fill('Tidy the harbour notes');
  await form(page).getByRole('button', { name: /^Start / }).click();
  await until(async () => asked === 1, 5000, 'Start');
  const elsewhere = await sessionIn('orbit-site');
  await page.evaluate((uid) => (location.hash = `#${uid}`), elsewhere);
  await form(page).waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Shift+Enter');
  await form(page).locator('.ns-prompt textarea').waitFor();
  assert.equal(await form(page).locator('.ns-prompt textarea').inputValue(), '', 'another one, empty');
  assert.equal(await form(page).locator('.other-words').count(), 0, 'one on its way is nowhere else');
  await form(page).locator('.ns-prompt textarea').fill('Paint the pier');
  await page.close();
  const next = await ctx.newPage();
  await next.goto(`http://localhost:${ah.port}/#${elsewhere}`, { waitUntil: 'networkidle' });
  await next.keyboard.press('Control+Shift+Enter');
  await form(next).locator('.other-words').waitFor({ timeout: 10_000 });
  const both = [await form(next).locator('.ns-prompt textarea').inputValue(), (await form(next).locator('.other-words bdi').innerText()).trim()];
  assert.deepEqual(both.sort(), ['Paint the pier', 'Tidy the harbour notes']);
  await ctx.close();
});

for (const other of ['', 'Paint the pier'])
  test(`desktop: the page gone before a slow start was answered${other ? ', another New session begun' : ''}: opened again it was being started, and Start is that same session, its message in it once`, { skip, timeout: 90_000 }, async () => {
    const { ctx, page } = await open(`#${await sessionIn('orbit-web')}`);
    const before = new Set((await windows(ah)).map((w) => w.uid));
    const made = async () => (await windows(ah)).filter((w) => !before.has(w.uid)).map((w) => w.uid as string);
    const words = `Sweep the long pier${other && ' twice'}`;
    // The host gets it, and is slow: it makes the session only once the page is back.
    let asked: Record<string, unknown> | null = null;
    await page.route('**/api/windows', (r) => (r.request().method() === 'POST' ? void (asked = r.request().postDataJSON()) : r.fallback()));
    await page.keyboard.press('Control+Shift+Enter');
    await form(page).locator('.ns-prompt textarea').fill(words);
    await pick(page, 'Space', 'No Space');
    await form(page).getByRole('button', { name: /^Start / }).click();
    await until(async () => asked, 5000, 'Start');
    const elsewhere = await sessionIn('orbit-site');
    if (other) {
      await page.evaluate((uid) => (location.hash = `#${uid}`), elsewhere);
      await form(page).waitFor({ state: 'detached' });
      await page.keyboard.press('Control+Shift+Enter');
      await form(page).locator('.ns-prompt textarea').fill(other);
    }
    await page.close();
    const next = await ctx.newPage();
    // Opened from another folder's session: it's asked for again where it was.
    await next.goto(`http://localhost:${ah.port}/#${elsewhere}`, { waitUntil: 'networkidle' });
    await next.keyboard.press('Control+Shift+Enter');
    const message = form(next).locator('.ns-prompt textarea');
    if (other) {
      const line = form(next).locator('.other-words', { hasText: words });
      await line.getByText(/^Was being started, /).waitFor({ timeout: 10_000 });
      assert.equal(await message.inputValue(), other);
      await line.getByRole('button', { name: 'Use' }).click();
      await form(next).locator('.other-words', { hasText: other }).waitFor({ timeout: 10_000 });
    }
    await until(async () => (await message.inputValue()) === words, 10_000, 'its words');
    await form(next).getByText('It may have started').waitFor();
    assert.equal((await http(ah, 'POST', '/api/windows', { body: asked })).status, 201, 'made late');
    await form(next).getByRole('button', { name: /^Start / }).click();
    await form(next).waitFor({ state: 'detached', timeout: 20_000 });
    const [one, ...more] = await made();
    assert.deepEqual(more, [], 'one session');
    await next.waitForURL((url) => url.hash.includes(one));
    const said = async () => ((await http(ah, 'GET', `/api/sessions/${one}/feed?limit=50`)).json().entries ?? []).filter((e: any) => e.role === 'user' && JSON.stringify(e.parts).includes(words)).length;
    await until(async () => (await said()) === 1, 20_000, 'its message is in it');
    await next.waitForTimeout(1500);
    assert.equal(await said(), 1, 'once');
    await ctx.close();
  });

test('desktop: a file up only after Start was pressed, before the answer: the session has it, and New session opens empty', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open(`#${await sessionIn('orbit-web')}`);
  let up = () => {};
  const uploaded = new Promise<void>((ok) => (up = ok));
  await page.route('**/api/upload?*', async (r) => {
    await uploaded;
    await r.continue();
  });
  let answer = () => {};
  const said = new Promise<void>((ok) => (answer = ok));
  let asked = 0;
  await page.route('**/api/windows', async (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    asked++;
    const res = await r.fetch();
    await said;
    await r.fulfill({ response: res });
  });
  const message = form(page).locator('.ns-prompt textarea');
  await page.keyboard.press('Control+Shift+Enter');
  await form(page).locator('.ns-prompt input[type=file]').setInputFiles({ name: 'tides.txt', mimeType: 'text/plain', buffer: Buffer.from('High at noon.') });
  await form(page).locator('.composer-file.uploading').waitFor();
  await message.fill('Read the tides');
  const before = new URL(page.url()).hash;
  await form(page).getByRole('button', { name: /^Start / }).click();
  await until(async () => asked === 1, 5000, 'Start');
  up();
  await form(page).locator('.composer-file.uploading').waitFor({ state: 'detached' });
  answer();
  await form(page).waitFor({ state: 'detached' });
  await page.waitForFunction((was) => location.hash !== was, before);
  await page.keyboard.press('Control+Shift+Enter');
  await message.waitFor();
  assert.equal(await message.inputValue(), '', 'its words went with it');
  assert.equal(await form(page).locator('.composer-file').count(), 0, 'and its file');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a start whose answer was lost comes back with its words and why, and Start pressed again is the same session, not a second', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open(`#${await sessionIn('orbit-web')}`);
  let lose = true;
  await page.route('**/api/windows', async (r) => {
    if (r.request().method() !== 'POST' || !lose) return r.fallback();
    lose = false;
    await r.fetch();
    await r.abort();
  });
  const message = form(page).locator('.ns-prompt textarea');
  await page.keyboard.press('Control+Shift+Enter');
  await message.fill('Count the boats');
  // In no Space, by hand: it is asked for again as it was.
  await pick(page, 'Space', 'No Space');
  const before = new Set((await windows(ah)).map((w) => w.uid));
  const made = async () => (await windows(ah)).filter((w) => !before.has(w.uid)).map((w) => w.uid);
  await form(page).getByRole('button', { name: /^Start / }).click();
  await form(page).getByText('It may have started').waitFor();
  await until(async () => (await made()).length === 1, 15_000, 'the host made it');
  // Put away and opened again from elsewhere.
  await page.evaluate((uid) => (location.hash = `#${uid}`), await sessionIn('orbit-site'));
  await form(page).waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Shift+Enter');
  await message.waitFor();
  assert.equal(await message.inputValue(), 'Count the boats');
  // In sight beside Start wherever the form is scrolled, before it's pressed: anything chosen differently is another session.
  await page.setViewportSize({ width: 390, height: 600 });
  await page.evaluate(() => document.querySelectorAll('.ns-screen, .ns-screen *').forEach((e) => (e.scrollTop = 0)));
  const place = () =>
    form(page).getByText('It may have started').evaluate((e) => {
      const line = e.getBoundingClientRect();
      const start = [...document.querySelectorAll('.ns-screen button')].find((b) => /^Start /.test(b.getAttribute('aria-label') ?? ''))!.getBoundingClientRect();
      const shown = (r: DOMRect, el: Element) => el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      return { inSight: shown(line, e), above: Math.round(start.top - line.bottom) };
    });
  // Once the sheet it is there has come up: the same twice, a while apart.
  let was = '';
  await until(async () => {
    const now = await form(page).getByText('It may have started').evaluate((e) => JSON.stringify(e.getBoundingClientRect()));
    await new Promise((ok) => setTimeout(ok, 200));
    const still = now === was;
    was = now;
    return still;
  }, 10_000, 'the sheet stands still');
  if (process.env.AH_SHOTS) await page.screenshot({ path: `${process.env.AH_SHOTS}/beside-start.png` });
  const { inSight, above } = await place();
  assert.equal(inSight, true, 'without scrolling');
  // Next to Start, not up among what it asks: the box's own edge is all that is between them.
  assert.ok(above >= 0 && above <= 48, `${above} px above Start`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await form(page).getByRole('button', { name: /^Start / }).click();
  await form(page).waitFor({ state: 'detached' });
  const [one, ...more] = await made();
  await page.waitForURL((url) => url.hash.includes(one));
  assert.deepEqual(more, [], 'one session');
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const { ended, unread } of [{ ended: false }, { ended: true }, { ended: false, unread: true }] as { ended: boolean; unread?: boolean }[])
  test(`desktop: a start whose answer was lost, its message mended, then Start: ${ended ? 'the first has ended, so a new one has it' : `one session, and it has the message as mended${unread ? ", though the host's list can't be read just then" : ''}`}`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors } = await open(`#${await sessionIn('orbit-web')}`);
    let lose = true;
    await page.route('**/api/windows', async (r) => {
      if (r.request().method() !== 'POST' || !lose) return r.fallback();
      lose = false;
      await r.fetch();
      await r.abort();
    });
    const sent: { uid: string; text: string }[] = [];
    page.on('request', (r) => {
      const uid = /\/api\/sessions\/([^/]+)\/send$/.exec(r.url())?.[1];
      if (uid && r.method() === 'POST') sent.push({ uid, text: r.postDataJSON().text });
    });
    const before = new Set((await windows(ah)).map((w) => w.uid));
    const made = async () => (await windows(ah)).filter((w) => !before.has(w.uid));
    const message = form(page).locator('.ns-prompt textarea');
    await page.keyboard.press('Control+Shift+Enter');
    await message.fill('Count the baots');
    await form(page).getByRole('button', { name: /^Start / }).click();
    await form(page).getByText('It may have started').waitFor();
    const [first] = await until(async () => {
      const m = await made();
      return m.length === 1 && m;
    }, 15_000, 'the host made it');
    assert.deepEqual(sent, [], 'the host has no message of it yet');
    if (ended) {
      ah.tmux('kill-window', '-t', first.id);
      await until(async () => (await made()).length === 0, 15_000, 'it ended');
    }
    let refused = 0;
    if (unread)
      await page.route('**/api/state', async (r) => {
        if (refused) return r.fallback();
        refused++;
        await r.fulfill({ status: 502, body: 'Bad Gateway' });
      });
    await message.fill('Count the boats');
    await form(page).getByRole('button', { name: /^Start / }).click();
    await form(page).waitFor({ state: 'detached' });
    assert.equal(refused, unread ? 1 : 0);
    const [one, ...more] = await until(async () => {
      const m = await made();
      return m.length > 0 && m;
    }, 15_000, 'a session');
    assert.deepEqual(more, [], 'one session');
    assert.equal(one.uid === first.uid, !ended, ended ? 'a new one' : 'the one that had started');
    await page.waitForURL((url) => url.hash.includes(one.uid));
    await until(async () => sent.length > 0, 10_000, 'its message');
    assert.deepEqual(sent, [{ uid: one.uid, text: 'Count the boats' }]);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('desktop: a session that is slow to start opens once it has, for whoever waited', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open(`#${await sessionIn('orbit-web')}`);
  await page.route('**/api/windows', async (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    const made = await r.fetch();
    await new Promise((ok) => setTimeout(ok, 1200));
    await r.fulfill({ response: made });
  });
  await page.keyboard.press('Control+Shift+Enter');
  await setting(page, 'Supervision').waitFor();
  const before = new Set((await windows(ah)).map((w) => w.uid));
  await start(page);
  const made = (await windows(ah)).find((w) => !before.has(w.uid))!.uid;
  await page.waitForURL((url) => url.hash.includes(made));
  await form(page).waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});
