// What you've written is never lost (CON-4): real page → disposable host, the page taken away in the middle of
// writing or sending, the host out of reach or not. A page "gone" is one the system throws away without a
// word (a phone's memory, a crash): its process is ended. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContext, type Page, type Route } from 'playwright-core';
import { startAh, cleanup, http, until, type Ah } from '../helpers.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
/** AH_KEPT_SHOTS=<dir> keeps pictures. */
const shots = process.env.AH_KEPT_SHOTS;
let ah: Ah;
let browser: Browser;
let scratch: string;
let uid: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-words-'));
  if (shots) mkdirSync(shots, { recursive: true });
  const agent = join(root, 'test/fixtures/transcript-agent.js');
  const idle = join(scratch, 'idle.mjs');
  writeFileSync(idle, 'setInterval(() => {}, 1 << 30);\n');
  // AH_UI_DIST: a page already built (another commit's, to compare), not built again here.
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [
      { id: 'claude', name: 'Claude Code', command: `exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude' },
      { id: 'starter', name: 'Starter', command: `${process.execPath} ${idle}`, match: '^never-detected$' },
    ] });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label: 'Fix the login' } });
  assert.equal(made.status, 201, made.body);
  uid = made.json().uid;
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.some((w: any) => w.uid === uid && w.harnessId && ['idle', 'attention'].includes(w.status)), 20_000, 'the session ready');
  await new Promise<void>((done) => line.listen(0, '127.0.0.1', done));
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
});

after(async () => {
  await browser?.close();
  line.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const PHONE = { ...devices['iPhone 15 Pro'], viewport: { width: 393, height: 852 } };
const DESKTOP = { viewport: { width: 1280, height: 900 } };

const draft = async () => (await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft?.text ?? '';
const leave = async (text: string) => assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text, device: 'iPhone', client: 'another-device' } })).status, 200);

/**
 * The line between the browser and the host, cut here for what a box saves and sends: a page's own way of refusing a request
 * (`route`) ends with the page, and one it held goes out to the host then (a message is sent so that it outlives its page).
 */
let cut = false;
const line = createServer((req, res) => {
  if (cut && /\/api\/sessions\/[^/]+\/(draft|send|queue)/.test(req.url!)) return void req.socket.destroy();
  const on = request(req.url!, { method: req.method, headers: req.headers }, (r) => r.pipe(res.writeHead(r.statusCode!, r.headers)));
  on.on('error', () => res.destroy());
  res.on('close', () => on.destroy());
  req.pipe(on);
}).on('connect', (req, socket, head) => {
  const [host, port] = req.url!.split(':');
  const on = connect(Number(port), host, () => {
    socket.write('HTTP/1.1 200 OK\r\n\r\n');
    on.write(head);
    on.pipe(socket).pipe(on);
  });
  on.on('error', () => socket.destroy());
  socket.on('error', () => on.destroy());
});

/** A browser with nothing in it yet, the host's draft empty. */
async function fresh(options = DESKTOP): Promise<BrowserContext> {
  for (const c of browser.contexts()) await c.close();
  await leave('');
  cut = false;
  const ctx = await browser.newContext({ ...options, proxy: { server: `http://127.0.0.1:${(line.address() as AddressInfo).port}` } });
  await ctx.addInitScript(() => { localStorage.setItem('ah.view', 'gui'); localStorage.setItem('ah.theme', 'light'); });
  return ctx;
}
const box = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
/** Crashed tabs the browser may still hold for open: it lets go of one only once its core dump is written, seconds on a crowded machine. */
const crashed = new WeakMap<BrowserContext, Array<{ name: string; clientId: string }>>();
/** Waits until it has let go of them, however long that takes: a page's own time to bring their words back starts there. */
async function letGoOf(page: Page) {
  const tabs = crashed.get(page.context());
  if (!tabs) return;
  await until(() => page.evaluate(async (t) => !(await navigator.locks.query()).held!.some((l) => t.some((c) => c.name === l.name && c.clientId === l.clientId)), tabs), 40_000, 'the browser lets go of the crashed tab');
  crashed.delete(page.context());
}
async function visit(ctx: BrowserContext, hash = uid) {
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#${hash}`, { waitUntil: 'domcontentloaded' });
  await box(page).waitFor({ timeout: 20_000 });
  await page.waitForTimeout(600);
  await letGoOf(page);
  return page;
}
/** The page's process ended: nothing in it runs again, no pagehide. */
async function gone(page: Page) {
  // The lock by which other pages know it's open (web/words.ts).
  const own = await page.evaluate(() => navigator.locks.request('whose', async () => {
    const held = (await navigator.locks.query()).held!;
    const me = held.find((l) => l.name === 'whose')!.clientId;
    return held.filter((l) => l.clientId === me && l.mode === 'exclusive' && l.name!.startsWith('ah-page-')).map((l) => ({ name: l.name!, clientId: l.clientId! }));
  }));
  assert.equal(own.length, 1, 'an open page holds its lock');
  crashed.set(page.context(), [...(crashed.get(page.context()) ?? []), ...own]);
  const cdp = await page.context().newCDPSession(page);
  await Promise.race([cdp.send('Page.crash').catch(() => {}), page.waitForTimeout(400).catch(() => {})]);
  await Promise.race([page.close().catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
}
/** The host out of reach for what a box saves and sends, until the returned call. */
async function away(_: BrowserContext) {
  cut = true;
  return async () => void (cut = false);
}
const inBox = (page: Page, words: string, why: string) => until(async () => (await box(page).inputValue()) === words, 8000, why);
const received = async (said: string) => {
  const id = ((await http(ah, 'GET', '/api/state')).json().windows as Array<{ uid: string; id: string }>).find((w) => w.uid === uid)!.id;
  return ah.tmux('capture-pane', '-p', '-S', '-400', '-t', id).split(`RECEIVED:${said}`).length - 1;
};
const hostHas = async (said: string) => (await received(said)) + ((await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json() as Array<{ text: string }>).filter((q) => q.text === said).length;
const failed = (page: Page) => page.locator('.msg.not-sent, .failed-draft:not(.other-words)');
const other = (page: Page) => page.locator('.other-words');

for (const [name, options] of [['desktop', DESKTOP], ['phone', PHONE]] as const) {
  test(`${name}: words typed a moment before the page is gone are in the box again`, { skip, timeout: 60_000 }, async () => {
    const ctx = await fresh(options);
    let page = await visit(ctx);
    await box(page).click();
    await page.keyboard.type('fix the login redirect');
    await gone(page);
    page = await visit(ctx);
    await inBox(page, 'fix the login redirect', 'the words after the page was gone');
    await until(async () => (await draft()) === 'fix the login redirect', 8000, 'and on the host');
    await page.keyboard.press('End');
    await box(page).pressSequentially(' again');
    await page.reload();
    await inBox(page, 'fix the login redirect again', 'the words after a reload');
  });
}

for (const [name, options] of [['desktop', DESKTOP], ['phone', PHONE]] as const) {
  test(`${name}: typed while the host is out of reach, the page gone or reloaded: back in the box, and on the host once it can be, without opening the session`, { skip, timeout: 60_000 }, async () => {
    const ctx = await fresh(options);
    const back = await away(ctx);
    let page = await visit(ctx);
    await box(page).fill('words the host never had');
    await page.waitForTimeout(1500);
    await gone(page);
    page = await visit(ctx);
    await inBox(page, 'words the host never had', 'back in the box, the host still away');
    await box(page).fill('words the host never had, reloaded at once');
    await page.reload();
    await inBox(page, 'words the host never had, reloaded at once', 'back after a reload, the host still away');
    await gone(page);
    await back();
    page = await ctx.newPage();
    await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
    await until(async () => (await draft()) === 'words the host never had, reloaded at once', 10_000, 'saved from the Inbox');
    await until(async () => page.evaluate(() => !Object.keys(localStorage).some((k) => k.startsWith('ah.words.'))), 5000, 'the device lets go of what the host has');
  });

  test(`${name}: sent while the host is out of reach, the page gone: it stands in the conversation as not sent, and Send again there sends that same message once`, { skip, timeout: 90_000 }, async () => {
    const ctx = await fresh(options);
    const back = await away(ctx);
    let page = await visit(ctx);
    const ids: string[] = [];
    ctx.on('request', (r) => { if (r.method() === 'POST' && /\/send$/.test(r.url())) ids.push(r.postDataJSON().id); });
    const said = `Sent into nothing, ${name}`;
    await box(page).fill(said);
    await box(page).press(name === 'phone' ? 'Control+Enter' : 'Enter');
    await until(async () => ids.length > 0, 5000, 'the send tried');
    await gone(page);
    await back();
    page = await visit(ctx);
    await failed(page).waitFor({ timeout: 20_000 });
    assert.equal(await box(page).inputValue(), '', 'and only there');
    assert.equal(await hostHas(said), 0, 'never sent by itself');
    if (shots) await page.screenshot({ path: join(shots, `not-sent-${name}.png`) });
    await failed(page).getByText('Not sent').waitFor();
    assert.equal(await failed(page).locator('.bubble').innerText(), said);
    // The cross, and its Undo: the same message, which the page keeps through a reload as before.
    await failed(page).getByRole('button', { name: 'Delete unsent message' }).click();
    await failed(page).waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Undo' }).click();
    await failed(page).getByText('Not sent').waitFor();
    // It's sent by itself: what's in the box stays there.
    if (name === 'desktop') await box(page).fill('something else by now');
    await failed(page).getByRole('button', { name: 'Send again' }).click();
    await until(async () => (await hostHas(said)) === 1, 20_000, 'sent');
    if (name === 'desktop') {
      assert.equal(await box(page).inputValue(), 'something else by now');
      // Saved first: emptied while that's on its way, with a reload right then, the words are back once (known, web/useDraftSync.ts `keep`).
      await until(async () => (await draft()) === 'something else by now', 10_000, 'saved');
      await box(page).fill('');
    }
    assert.equal(new Set(ids).size, 1, 'the same message to the host every time');
    await failed(page).waitFor({ state: 'detached' });
    await page.reload();
    await box(page).waitFor();
    await page.waitForTimeout(2500);
    assert.equal(await box(page).inputValue(), '', 'nothing comes back');
    assert.equal(await failed(page).count(), 0);
  });
}

test('sent, and the page gone before the answer: the host has it, so it neither comes back nor goes twice', { skip, timeout: 90_000 }, async () => {
  const ctx = await fresh();
  let page = await visit(ctx);
  const said = `Arrived all the same ${Date.now()}`;
  let arrived = false;
  await ctx.route('**/api/sessions/*/send', async (r) => { await r.fetch(); arrived = true; /* never answered */ }, { times: 1 });
  await box(page).fill(said);
  await box(page).press('Enter');
  await until(async () => arrived, 15_000, 'the host took it');
  await gone(page);
  page = await visit(ctx);
  await until(async () => page.evaluate(() => !Object.keys(localStorage).some((k) => k.startsWith('ah.words.'))), 20_000, 'found where it landed, and let go');
  assert.equal(await box(page).inputValue(), '');
  assert.equal(await failed(page).count(), 0);
  // (Between the queue and the agent's screen it's in neither for a moment.)
  await until(async () => (await hostHas(said)) === 1, 10_000, 'there once');
  await page.waitForTimeout(3000);
  assert.equal(await hostHas(said), 1, 'and never a second time');
});

test('words on both sides: the newer is in the box, the other over it, and Swap trades them', { skip, timeout: 60_000 }, async () => {
  const ctx = await fresh(PHONE);
  const back = await away(ctx);
  let page = await visit(ctx);
  await box(page).fill('written here with no signal');
  await gone(page);
  await leave('written on the iPhone after that');
  await back();
  page = await visit(ctx);
  await inBox(page, 'written on the iPhone after that', 'the newer');
  await other(page).getByText('written here with no signal').waitFor();
  // On a phone its words are readable, and the box's corners don't cut into them.
  assert.ok(await other(page).locator('bdi').evaluate((e) => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight + 1), 'all of them are there to read');
  assert.equal(await page.locator('form.composer').evaluate((e) => getComputedStyle(e).borderTopLeftRadius), '24px');
  // (A picture has no clock in it.)
  if (shots) await other(page).locator('.hint').evaluate((e) => (e.firstChild!.textContent = 'From this device, 9:41 AM'));
  if (shots) await page.locator('form.composer').screenshot({ path: join(shots, 'both-sides.png') });
  await other(page).getByRole('button', { name: 'Swap' }).click();
  await inBox(page, 'written here with no signal', 'swapped');
  await other(page).getByText('written on the iPhone after that').waitFor();
  await until(async () => (await draft()) === 'written here with no signal', 8000, 'the box is the draft');
  await gone(page);
  page = await visit(ctx);
  await other(page).getByText('written on the iPhone after that').waitFor();
  await other(page).getByRole('button', { name: /^Dismiss/ }).click();
  assert.equal(await other(page).count(), 0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await other(page).getByText('written on the iPhone after that').waitFor();
  await other(page).getByRole('button', { name: /^Dismiss/ }).click();
  assert.equal(await other(page).count(), 0);
});

test('gone to another session with the host away: the newer draft is in the box on coming back, and yours over it', { skip, timeout: 60_000 }, async () => {
  const second = await http(ah, 'POST', '/api/windows', { body: { preset: 'starter', cwd: `${ah.dir}/files`, label: 'Tide table' } });
  assert.equal(second.status, 201, second.body);
  const ctx = await fresh();
  const page = await visit(ctx);
  const back = await away(ctx);
  await box(page).click();
  await page.keyboard.type('typed with no signal');
  await page.waitForTimeout(1200);
  await page.evaluate((u) => void (location.hash = '#' + u), second.json().uid);
  await page.waitForTimeout(500);
  await leave('from the iPhone meanwhile');
  await back();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForTimeout(1500);
  await page.evaluate((u) => void (location.hash = '#' + u), uid);
  await inBox(page, 'from the iPhone meanwhile', 'the newer');
  await other(page).getByText('typed with no signal').waitFor({ timeout: 8000 });
  await other(page).getByText(/^From this device, /).waitFor();
  assert.equal(await draft(), 'from the iPhone meanwhile', 'and never saved over');
});

// The box fills itself as it opens, while the host is still being asked: that wrote over what was kept.
for (const [who, first] of [["the other device's is newer", 'mine'], ['this device’s is newer', 'theirs'], ['you type on before the host answers', 'typed']] as const) {
  test(`a slow host, words left here and another device's draft: ${who}`, { skip, timeout: 60_000 }, async () => {
    const ctx = await fresh();
    const back = await away(ctx);
    let page = await visit(ctx);
    if (first === 'theirs') await leave('from the other device');
    await box(page).fill('left on this device');
    await gone(page);
    if (first !== 'theirs') await leave('from the other device');
    await back();
    let answered = 0;
    const saved: string[] = [];
    await ctx.route('**/api/sessions/*/draft', async (r) => {
      if (r.request().method() === 'GET') { await new Promise((ok) => setTimeout(ok, 4000)); answered++; }
      else saved.push(`${answered ? 'after' : 'before'}: ${r.request().postDataJSON().text}`);
      await r.continue();
    });
    page = await ctx.newPage();
    await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
    await box(page).waitFor({ timeout: 20_000 });
    await inBox(page, 'left on this device', 'here at once, the host not heard yet');
    assert.equal(answered, 0, 'the host is still to answer');
    if (first === 'typed') { await box(page).press('End'); await page.keyboard.type(', and on'); }
    const [won, lost] = first === 'mine' ? ['from the other device', 'left on this device'] : [first === 'typed' ? 'left on this device, and on' : 'left on this device', 'from the other device'];
    await other(page).getByText(lost, { exact: true }).waitFor({ timeout: 12_000 });
    await inBox(page, won, 'the one that wins');
    await until(async () => (await draft()) === won, 12_000, 'the host has what is in the box');
    assert.deepEqual(saved.filter((x) => x.startsWith('before')), [], 'nothing saved over a draft not read yet');
    await page.waitForTimeout(1500);
    assert.equal(await box(page).inputValue(), won, 'and it stays');
    assert.equal(await other(page).count(), 1);
  });
}

test("another device's draft that arrives while you type isn't written over unseen", { skip, timeout: 60_000 }, async () => {
  const ctx = await fresh();
  await leave('left on the iPhone');
  // Its first read is slow, and you're quicker.
  await ctx.route('**/api/sessions/*/draft', async (r) => { if (r.request().method() === 'GET') await new Promise((ok) => setTimeout(ok, 1500)); await r.continue(); });
  const page = await visit(ctx);
  await box(page).click();
  await page.keyboard.type('typed at once');
  await other(page).getByText('left on the iPhone').waitFor({ timeout: 8000 });
  assert.equal(await box(page).inputValue(), 'typed at once');
  await until(async () => (await draft()) === 'typed at once', 8000, 'yours saved');
});

// The host's draft is newer than what this page last knew, and you type before it's read.
for (const visit2 of [false, true])
  for (const how of ['slower than a save', 'failed'] as const)
    test(`another device's draft, its read ${how}, ${visit2 ? 'on coming back to a session' : 'on a first visit'}: typed over, it stands over the box`, { skip, timeout: 60_000 }, async () => {
      const ctx = await fresh();
      const second = await http(ah, 'POST', '/api/windows', { body: { preset: 'starter', cwd: `${ah.dir}/files`, label: 'Tide table' } });
      assert.equal(second.status, 201, second.body);
      const page = await visit(ctx, visit2 ? uid : second.json().uid);
      if (visit2) {
        await page.evaluate((u) => void (location.hash = '#' + u), second.json().uid);
        await page.waitForTimeout(600);
      }
      await leave('Check the tides');
      let reads = 0;
      let read = false;
      const unread: string[] = [];
      await ctx.route(`**/api/sessions/${uid}/draft`, async (r) => {
        if (r.request().method() !== 'GET') {
          if (!read) unread.push(r.request().postDataJSON().text);
          return r.continue();
        }
        if (how === 'failed' && ++reads === 1) return r.abort('internetdisconnected');
        if (how !== 'failed') await new Promise((ok) => setTimeout(ok, 2500));
        await r.continue();
        read = true;
      });
      await page.evaluate((u) => void (location.hash = '#' + u), uid);
      await page.waitForTimeout(300);
      await box(page).click();
      await page.keyboard.type('typed at once');
      await until(async () => (await draft()) === 'typed at once', 12_000, 'yours saved');
      assert.deepEqual(unread, [], 'nothing saved over a draft not read yet');
      await other(page).getByText('Check the tides', { exact: true }).waitFor({ timeout: 5000 });
      assert.equal(await box(page).inputValue(), 'typed at once');
    });

// The other device writes again while a read is on its way: the state says so before the old answer lands.
for (const whose of ['the opening', 'the save'] as const)
  test(`a draft written while ${whose}'s read is on its way isn't taken for read`, { skip, timeout: 60_000 }, async () => {
    const ctx = await fresh();
    const second = await http(ah, 'POST', '/api/windows', { body: { preset: 'starter', cwd: `${ah.dir}/files`, label: 'Tide table' } });
    assert.equal(second.status, 201, second.body);
    const page = await visit(ctx, second.json().uid);
    await leave('Check the tides');
    let reads = 0;
    let letIn = () => {};
    const held = new Promise<void>((ok) => (letIn = ok));
    let asked = false;
    await ctx.route(`**/api/sessions/${uid}/draft`, async (r) => {
      if (r.request().method() !== 'GET') return r.continue();
      const n = ++reads;
      if (whose === 'the save' && n === 1) return r.abort('internetdisconnected');
      if (n !== (whose === 'the save' ? 2 : 1)) return r.continue();
      const response = await r.fetch();
      asked = true;
      await held;
      await r.fulfill({ response });
    });
    await page.evaluate((u) => void (location.hash = '#' + u), uid);
    if (whose === 'the save') {
      await page.waitForTimeout(300);
      await box(page).click();
      await page.keyboard.type('typed at once');
    }
    await until(async () => asked, 8000, 'the read under way');
    await leave('Pack the lamps');
    await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid)?.draft?.text === 'Pack the lamps', 10_000, 'the state has the newer one');
    await page.waitForTimeout(1500);
    letIn();
    if (whose === 'the opening') {
      await inBox(page, 'Check the tides', 'the answer that was on its way');
      await box(page).press('End');
      await page.keyboard.type(' at noon');
    }
    const mine = whose === 'the opening' ? 'Check the tides at noon' : 'typed at once';
    await until(async () => (await draft()) === mine, 12_000, 'yours saved');
    await other(page).getByText('Pack the lamps', { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await box(page).inputValue(), mine);
  });

test("words added while another device's draft is being read, with the caret elsewhere, meet it too", { skip, timeout: 60_000 }, async () => {
  const ctx = await fresh();
  const second = await http(ah, 'POST', '/api/windows', { body: { preset: 'starter', cwd: `${ah.dir}/files`, label: 'Tide table' } });
  const page = await visit(ctx, second.json().uid);
  await leave('Check the tides');
  let reads = 0;
  await ctx.route(`**/api/sessions/${uid}/draft`, async (r) => {
    if (r.request().method() !== 'GET') return r.continue();
    if (++reads === 1) return r.abort('internetdisconnected');
    if (reads === 2) await new Promise((ok) => setTimeout(ok, 2500));
    await r.continue();
  });
  await page.evaluate((u) => void (location.hash = '#' + u), uid);
  await page.waitForTimeout(300);
  await box(page).fill('typed');
  await until(async () => reads === 2, 8000, 'the save reads first');
  // Newer than what the last save had: the other device's would win. Then, as a dictated word comes, one more in
  // the box, focus on the button.
  await leave('Pack the lamps');
  await page.waitForTimeout(2100); // its own save is 0.7 s off: the answer comes first
  await box(page).evaluate((el: HTMLTextAreaElement) => {
    el.blur();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, 'typed and dictated');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(2500);
  const all = [await box(page).inputValue(), ...(await other(page).locator('bdi').allInnerTexts())].sort();
  assert.deepEqual(all, ['Pack the lamps', 'typed and dictated'], 'both, one in the box and one over it');
});

test("a box left open while another device writes a draft: typed in later, theirs stands over it", { skip, timeout: 60_000 }, async () => {
  const ctx = await fresh();
  const page = await visit(ctx);
  await leave('Check the tides');
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid)?.draft?.text === 'Check the tides', 10_000, 'the state has it');
  await page.waitForTimeout(1500);
  await box(page).click();
  await page.keyboard.type('typed later');
  await until(async () => (await draft()) === 'typed later', 8000, 'yours saved');
  await other(page).getByText('Check the tides', { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await box(page).inputValue(), 'typed later');
});

test("a page whose stream says nothing, as after a sleep: another device's draft it never heard of isn't written over", { skip, timeout: 60_000 }, async () => {
  const ctx = await fresh();
  await overHttp(ctx);
  // Connected, and deaf from then on: the state it has is the one before the other device wrote.
  await ctx.addInitScript(() => {
    const on = EventSource.prototype.addEventListener;
    EventSource.prototype.addEventListener = function (this: EventSource, type: string, fn: any, o?: any) {
      return on.call(this, type, (e: Event) => void ((window as any).deaf || fn.call(this, e)), o);
    } as typeof on;
  });
  const page = await visit(ctx);
  await box(page).click();
  await page.keyboard.type('mine, saved');
  await until(async () => (await draft()) === 'mine, saved', 8000, 'saved');
  await page.evaluate(() => void ((window as any).deaf = true));
  await leave('Check the tides');
  const told: number[] = [];
  page.on('response', (r) => void (r.request().method() === 'PUT' && r.url().endsWith('/draft') && told.push(r.status())));
  await page.keyboard.type(' and more');
  await until(async () => (await draft()) === 'mine, saved and more', 8000, 'yours saved, once theirs is kept');
  assert.deepEqual([await box(page).inputValue(), await other(page).locator('bdi').allInnerTexts(), told[0]], ['mine, saved and more', ['Check the tides'], 409]);
  // Emptied here: that was about the words it showed. Theirs, never seen, is in it instead, and still on the host.
  await leave('Pack the lamps');
  await box(page).fill('');
  await inBox(page, 'Pack the lamps', 'in sight');
  await page.waitForTimeout(1000);
  assert.deepEqual([await box(page).inputValue(), await draft()], ['Pack the lamps', 'Pack the lamps']);
  // Seen now, emptying it clears it.
  await box(page).fill('');
  await until(async () => (await draft()) === '', 8000, 'cleared');
  await page.waitForTimeout(1000);
  assert.equal(await box(page).inputValue(), '');
});

test('a box emptied on one device clears only what it showed: what the other wrote since is in both', { skip, timeout: 60_000 }, async () => {
  const ctx = await fresh();
  await leave('start');
  const page = await visit(ctx);
  await inBox(page, 'start', 'the draft');
  await box(page).click();
  await leave('start, and more from the other device');
  // Heard of or not, the caret keeps it out of the box.
  await page.waitForTimeout(1500);
  assert.equal(await box(page).inputValue(), 'start');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await inBox(page, 'start, and more from the other device', 'the newer words');
  await page.waitForTimeout(1000);
  assert.equal(await draft(), 'start, and more from the other device');
});

test('emptied on another device, a box keeps what you wrote since', { skip, timeout: 60_000 }, async () => {
  const ctx = await fresh();
  await leave('start');
  const page = await visit(ctx);
  await inBox(page, 'start', 'the draft');
  const back = await away(ctx);
  await box(page).click();
  await page.keyboard.press('End');
  await page.keyboard.type(', and more here');
  await page.waitForTimeout(1000);
  await leave('');
  await page.waitForTimeout(500);
  await back();
  await page.evaluate(() => { window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('focus')); });
  await until(async () => (await draft()) === 'start, and more here', 10_000, 'on the host again');
  assert.equal(await box(page).inputValue(), 'start, and more here');
});

test('two tabs: one never takes what the other is writing, nor brings back what it sent; a closed one leaves its words', { skip, timeout: 90_000 }, async () => {
  const ctx = await fresh();
  const back = await away(ctx);
  const one = await visit(ctx);
  await box(one).fill('only in the first tab');
  const two = await visit(ctx);
  await two.waitForTimeout(800);
  assert.equal(await box(two).inputValue(), '', 'the first tab has it');
  await one.close();
  // Looked for each time the tab is in front again.
  await until(async () => {
    await two.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    return (await box(two).inputValue()) === 'only in the first tab';
  }, 8000, 'left by the closed tab');
  await back();
  await two.evaluate(() => window.dispatchEvent(new Event('online')));
  await until(async () => (await draft()) === 'only in the first tab', 10_000, 'saved');
  const three = await visit(ctx);
  await inBox(three, 'only in the first tab', 'a new tab has the draft');
  await box(three).press('Enter');
  await until(async () => (await hostHas('only in the first tab')) === 1, 15_000, 'sent from there');
  await until(async () => (await draft()) === '', 5000, 'the draft cleared');
  await two.evaluate(() => window.dispatchEvent(new Event('focus')));
  await inBox(two, '', 'the other follows');
  await two.reload();
  await box(two).waitFor();
  await two.waitForTimeout(1500);
  assert.equal(await box(two).inputValue(), '');
  assert.equal(await draft(), '');
});

/** Two tabs on one session, the host out of reach, other words in each; the later ones in the second. */
async function twoTabs(ctx: BrowserContext, back: () => Promise<void>) {
  const one = await visit(ctx);
  await box(one).fill('written in the first tab');
  const two = await visit(ctx);
  await box(two).fill('written in the second');
  await two.waitForTimeout(400);
  return { one, two, back: async () => { await back(); for (const p of ctx.pages()) await p.evaluate(() => window.dispatchEvent(new Event('online'))).catch(() => {}); } };
}
const both = (page: Page) => until(async () => (await box(page).inputValue()) === 'written in the second' && (await other(page).allInnerTexts()).some((t) => t.includes('written in the first tab')), 15_000, 'the newer in the box, the other over it');
/** Behind other windows, or in front again: it looks for what closed ones left only there. */
const look = (page: Page, at: 'hidden' | 'visible') => page.evaluate((v) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  document.dispatchEvent(new Event('visibilitychange'));
}, at);
/** The first tab gone while the second is behind; the host back, and the second's words on it. */
async function savedBehind(ctx: BrowserContext) {
  const { one, two, back } = await twoTabs(ctx, await away(ctx));
  await look(two, 'hidden');
  await gone(one);
  await two.waitForTimeout(500);
  await back();
  await until(async () => (await draft()) === 'written in the second', 15_000, 'saved');
  await two.waitForTimeout(500);
  return two;
}

for (const caret of [true, false])
  test(`a tab that's gone leaves older words: yours, saved by now, stay in the box ${caret ? 'you write in' : 'you left'}, on the host too, and the others are over it`, { skip, timeout: 60_000 }, async () => {
    const ctx = await fresh();
    const two = await savedBehind(ctx);
    if (!caret) await box(two).blur();
    await two.evaluate(() => {
      const el = document.querySelector<HTMLTextAreaElement>('.composer textarea')!;
      const seen: string[] = ((window as any).seen = [el.value]);
      setInterval(() => el.value !== seen.at(-1) && seen.push(el.value), 5);
    });
    await look(two, 'visible');
    await until(async () => (await other(two).count()) > 0 || (await box(two).inputValue()) !== 'written in the second', 10_000, 'the first tab’s words found');
    await two.waitForTimeout(2000);
    assert.deepEqual(await two.evaluate(() => (window as any).seen), ['written in the second'], 'never swapped');
    assert.equal(await draft(), 'written in the second');
    await both(two);
    await two.reload();
    await box(two).waitFor();
    await both(two);
  });

test('two tabs with other words in each, both gone at once: both are there again', { skip, timeout: 60_000 }, async () => {
  for (const how of ['crashed', 'closed']) {
    const ctx = await fresh();
    const { one, two, back } = await twoTabs(ctx, await away(ctx));
    for (const p of [one, two]) await (how === 'closed' ? p.close() : gone(p));
    await back();
    const page = await visit(ctx);
    await both(page).catch(async (e) => assert.fail(`${how}: ${e.message}; box "${await box(page).inputValue()}", over it ${JSON.stringify(await other(page).allInnerTexts())}`));
    await until(async () => (await draft()) === 'written in the second', 10_000, `${how}: on the host`);
    await box(page).fill('');
  }
});

test("a tab crashes beside an open one: its words stand over that one's box, and are still there once that has crashed too", { skip, timeout: 60_000 }, async () => {
  const ctx = await fresh();
  const { one, two, back } = await twoTabs(ctx, await away(ctx));
  await gone(one);
  await both(two);
  await gone(two);
  const page = await visit(ctx);
  await both(page);
  await back();
  await until(async () => (await draft()) === 'written in the second', 10_000, 'the newer on the host');
  await both(page);
});

// The host hasn't the first ones yet as the second tab's come free: they're in the box, and still only on this device.
for (const yours of ['nothing', 'the caret', 'a word'])
  test(`two tabs crash, the newer words free only once the older are in the box and not on the host, ${yours} of yours in it: ${yours === 'nothing' ? 'the newer in it' : 'it stays as it is'}`, { skip, timeout: 60_000 }, async () => {
    const ctx = await fresh();
    const { one, two, back } = await twoTabs(ctx, await away(ctx));
    const holder = await ctx.newPage();
    await holder.route('**/holder', (r) => r.fulfill({ contentType: 'text/html', body: '' }));
    await holder.goto(`http://localhost:${ah.port}/holder`);
    await holder.evaluate(async () => {
      const all = Object.keys(localStorage).filter((k) => k.startsWith('ah.words.')).map((k) => JSON.parse(localStorage.getItem(k)!));
      const { page } = all.find((w) => w.text === 'written in the second');
      void navigator.locks.request(`ah-page-${page}`, () => new Promise(() => {}));
      while (!(await navigator.locks.query()).pending?.some((l) => l.name === `ah-page-${page}`)) await new Promise((r) => setTimeout(r, 20));
    });
    // The held one first: while it lives it would take the other's words over, as it should.
    await gone(two);
    await gone(one);
    const page = await visit(ctx);
    await inBox(page, 'written in the first tab', 'the words that are free');
    if (yours !== 'nothing') await box(page).click();
    if (yours === 'a word') {
      await page.keyboard.press('End');
      await page.keyboard.type(' and on');
    }
    assert.equal(await draft(), '', 'the host has none of it');
    await holder.close();
    const [kept, over] = yours === 'nothing' ? ['written in the second', 'written in the first tab'] : [`written in the first tab${yours === 'a word' ? ' and on' : ''}`, 'written in the second'];
    await until(async () => (await other(page).count()) === 1, 10_000, 'the other over it');
    await inBox(page, kept, 'in the box');
    assert.ok((await other(page).innerText()).includes(over));
    await back();
    await until(async () => (await draft()) === kept, 15_000, 'on the host');
    await page.waitForTimeout(800);
    assert.equal(await box(page).inputValue(), kept);
    assert.ok((await other(page).innerText()).includes(over));
  });

// The browser lets go of one crashed tab a second or two after another (while it writes a core dump, say).
// Meanwhile its session is open, or opened between the two, or only after both: the newer is in the box all the same.
for (const [last, when] of [['first', 'open'], ['second', 'open'], ['second', 'opened in between'], ['second', 'opened after'], ['first', 'opened after']] as const)
  test(`two tabs crash, and the ${last} one's words are free only seconds later, their session ${when}: both are there, the newer in the box`, { skip, timeout: 60_000 }, async () => {
    const elsewhere = when === 'open' ? uid : await starter('Harbour master');
    const ctx = await fresh();
    const { one, two, back } = await twoTabs(ctx, await away(ctx));
    // Another page is next in line for that tab's lock: it stays taken after the crash, as while the browser hasn't let go.
    const holder = await ctx.newPage();
    await holder.route('**/holder', (r) => r.fulfill({ contentType: 'text/html', body: '' }));
    await holder.goto(`http://localhost:${ah.port}/holder`);
    await holder.evaluate(async (text) => {
      const all = Object.keys(localStorage).filter((k) => k.startsWith('ah.words.')).map((k) => JSON.parse(localStorage.getItem(k)!));
      const { page } = all.find((w) => w.text === text);
      void navigator.locks.request(`ah-page-${page}`, () => new Promise(() => {}));
      while (!(await navigator.locks.query()).pending?.some((l) => l.name === `ah-page-${page}`)) await new Promise((r) => setTimeout(r, 20));
    }, last === 'first' ? 'written in the first tab' : 'written in the second');
    // The held one first: while it lives it would take the other's words over, as it should.
    for (const p of last === 'first' ? [one, two] : [two, one]) await gone(p);
    await back();
    const page = await visit(ctx, elsewhere);
    const free = last === 'first' ? 'written in the second' : 'written in the first tab';
    if (when === 'open') await inBox(page, free, 'the words that are free');
    await until(async () => (await draft()) === free, 10_000, 'and on the host');
    if (when === 'opened in between') {
      await goTo(page, uid);
      await inBox(page, free, 'in the box');
    }
    await page.waitForTimeout(1600);
    assert.equal(await other(page).count(), 0, 'the other tab’s are held still');
    await holder.close();
    if (when === 'opened after') {
      await page.waitForTimeout(1500);
      await goTo(page, uid);
    }
    await both(page).catch(async (e) => assert.fail(`${e.message}; box "${await box(page).inputValue()}", over it ${JSON.stringify(await other(page).allInnerTexts())}`));
    await until(async () => (await draft()) === 'written in the second', 10_000, 'the newer on the host');
    await page.reload();
    await box(page).waitFor();
    await both(page);
  });

test('words a closed tab left for a session you went on from: yours there are newer, and stay', { skip, timeout: 60_000 }, async () => {
  const elsewhere = (await http(ah, 'POST', '/api/windows', { body: { preset: 'starter', cwd: `${ah.dir}/files`, label: 'Elsewhere' } })).json().uid;
  const ctx = await fresh();
  const two = await savedBehind(ctx);
  await two.evaluate((u) => void (location.hash = u), elsewhere);
  await two.waitForTimeout(800);
  await look(two, 'visible');
  await two.waitForTimeout(2500);
  assert.equal(await draft(), 'written in the second');
  await two.evaluate((u) => void (location.hash = u), uid);
  await box(two).waitFor();
  await both(two);
});

test("a file still uploading can't be kept: the words come back, and it says which file to attach again", { skip, timeout: 60_000 }, async () => {
  const ctx = await fresh();
  await ctx.route('**/api/upload*', () => {/* never done */});
  let page = await visit(ctx);
  await box(page).fill('look at this ');
  await page.locator('.composer input[type=file]').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('png') });
  await page.locator('.composer-file').waitFor();
  await gone(page);
  page = await visit(ctx);
  await page.locator('.toast-text', { hasText: "photo.png wasn't uploaded. Attach it again." }).waitFor({ timeout: 8000 });
  await until(async () => (await box(page).inputValue()).trim() === 'look at this', 5000, 'the words, without its chip');
});

/** Every draft the page saves for a session, as it asks. */
const savedFor = (ctx: BrowserContext, of: () => string) => {
  const texts: string[] = [];
  ctx.on('request', (r) => r.method() === 'PUT' && r.url().endsWith(`/api/sessions/${of()}/draft`) && void texts.push(r.postDataJSON().text));
  return texts;
};
const draftOf = async (u: string) => (await http(ah, 'GET', `/api/sessions/${u}/draft`)).json().draft?.text ?? '';
const starter = async (label: string) => (await http(ah, 'POST', '/api/windows', { body: { preset: 'starter', cwd: `${ah.dir}/files`, label } })).json().uid as string;
const goTo = async (page: Page, u: string) => {
  await page.evaluate((u) => void (location.hash = u), u);
  await until(async () => (await page.evaluate(() => location.hash)).includes(u), 5000, 'there');
  await page.waitForTimeout(400);
};

test('words a closed tab left in two sessions: the one you open later has its own still, here and on the host', { skip, timeout: 60_000 }, async () => {
  const elsewhere = await starter('Tide table');
  const ctx = await fresh();
  const saved = savedFor(ctx, () => uid);
  const back = await away(ctx);
  const one = await visit(ctx);
  await box(one).fill('for the first session');
  await goTo(one, elsewhere);
  await box(one).fill('for the second');
  await one.waitForTimeout(300);
  await one.close();
  await back();
  const two = await visit(ctx, elsewhere);
  await inBox(two, 'for the second', 'the open one’s');
  await until(async () => (await draft()) === 'for the first session', 10_000, 'the other’s on the host');
  await two.waitForTimeout(500);
  saved.length = 0;
  await goTo(two, uid);
  await inBox(two, 'for the first session', 'in its box as it opens').catch((e) => assert.fail(`${e.message}; saved since: ${JSON.stringify(saved)}`));
  await two.waitForTimeout(1500);
  assert.deepEqual([saved.filter((t) => t !== 'for the first session'), await draft()], [[], 'for the first session']);
  // And emptied by you, it's empty.
  await box(two).fill('');
  await until(async () => (await draft()) === '', 5000, 'cleared by you');
});

test('a first message that couldn’t go, its session left by then: in its box as you open it, and still on the host', { skip, timeout: 60_000 }, async () => {
  const ctx = await fresh();
  const page = await visit(ctx);
  let fail = () => {};
  const held = new Promise<void>((r) => (fail = r));
  await page.route('**/api/sessions/*/send', async (r) => {
    await held;
    await r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Host trouble' }) });
  });
  await page.keyboard.press('Control+Shift+Enter');
  await page.locator('.ns-tile', { hasText: 'Starter' }).click();
  await page.locator('#ns-prompt').fill('begin with the harbour');
  const was = await page.evaluate(() => location.hash);
  await page.locator('.new-session').getByRole('button', { name: /^Start/ }).click();
  await until(async () => (await page.evaluate(() => location.hash)) !== was, 10_000, 'the new session open');
  const made = (await page.evaluate(() => location.hash)).slice(1);
  const saved = savedFor(ctx, () => made);
  await goTo(page, uid);
  fail();
  await until(async () => (await draftOf(made)) === 'begin with the harbour', 10_000, 'kept on the host');
  await page.waitForTimeout(500);
  saved.length = 0;
  await goTo(page, made);
  await inBox(page, 'begin with the harbour', 'in its box').catch((e) => assert.fail(`${e.message}; saved since: ${JSON.stringify(saved)}`));
  await page.waitForTimeout(1500);
  assert.deepEqual([saved.filter((t) => t !== 'begin with the harbour'), await draftOf(made)], [[], 'begin with the harbour']);
});

test('a session that ended opens with an empty box: the words this page saved for it aren’t cleared, and come into it', { skip, timeout: 60_000 }, async () => {
  const mine = await starter('Night watch');
  const ctx = await fresh();
  const saved = savedFor(ctx, () => mine);
  const page = await visit(ctx, mine);
  await box(page).fill('half a thought');
  await until(async () => (await draftOf(mine)) === 'half a thought', 10_000, 'on the host');
  await page.waitForTimeout(500);
  saved.length = 0;
  ah.tmux('kill-window', '-t', (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === mine).id);
  await until(async () => !(await http(ah, 'GET', '/api/state')).json().windows.some((w: any) => w.uid === mine), 15_000, 'ended');
  await page.evaluate((u) => void (location.hash = u), mine);
  await page.waitForTimeout(3500);
  assert.deepEqual([saved.filter((t) => !t), await draftOf(mine)], [[], 'half a thought']);
  assert.equal(await page.locator('.ended-bar textarea').inputValue(), 'half a thought');
});
