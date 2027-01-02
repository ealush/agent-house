// Words nobody can be named for, in the real page: a message sent with this host's own token and no
// session named is no one's bubble and opens no session, and a draft put in a box that way says so
// over it, also under this very device's name. The queue and the Inbox say it too. AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, firefox, webkit, type Browser, type BrowserContextOptions } from 'playwright-core';
import { cleanup, http, signIn, until } from '../helpers.ts';
import { launch, say, startBed, windows } from '../fake-agents.ts';
import { chrome, shotsDir } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_UI_SHOTS');
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let uid: string;
let busy: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-sender-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  }
  ah = await startBed({ auth: {} }, { AH_DIST: dist, AH_HOSTNAME: 'studio' });
  ah.you = await signIn(ah);
  ({ uid } = await launch(ah, 'claude', ah.project, 'Release notes'));
  await say(ah, uid, 'Draft the release notes');
  const nobody = { token: ah.localToken() };
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { ...nobody, body: { text: 'Leave the search out of the notes' } })).status, 200);
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { ...nobody, body: { text: 'Cosmo words here', from: 'Cosmo', icon: '🪐' } })).status, 200);
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { ...nobody, body: { text: 'Name only words', from: 'Helper' } })).status, 200);
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { ...nobody, body: { text: 'Cosmo asks which', from: 'Cosmo', type: 'muse', intent: 'question' } })).status, 200);
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { ...nobody, body: { text: 'Long name words', from: 'A'.repeat(40) } })).status, 200);
  await until(async () => (await http(ah, 'GET', `/api/sessions/${uid}/feed?limit=50`)).json().entries.some((e: any) => e.from), 30_000, 'heard');
  // One at work holds what it's sent in its queue.
  ({ uid: busy } = await launch(ah, 'claude', ah.project, 'Search index'));
  await http(ah, 'POST', `/api/sessions/${busy}/send`, { body: { text: 'SLOW 600000 rebuild the index' } });
  await until(async () => (await windows(ah)).find((w) => w.uid === busy)?.status === 'busy', 20_000, 'working');
  assert.equal((await http(ah, 'POST', `/api/sessions/${busy}/send`, { ...nobody, body: { text: 'Then delete the old index' } })).json().outcome, 'queued');
  assert.equal((await http(ah, 'POST', `/api/sessions/${busy}/send`, { ...nobody, body: { text: 'Then tell the chief', from: 'Cosmo', icon: '🪐' } })).json().outcome, 'queued');
  assert.equal((await http(ah, 'POST', `/api/sessions/${busy}/send`, { ...nobody, body: { text: 'Then ask the chief', from: 'Cosmo', type: 'muse', intent: 'panic' } })).json().outcome, 'queued');
  assert.equal((await http(ah, 'POST', '/api/jobs/ask', { ...nobody, body: { question: 'Ship the release today?', options: ['Yes', 'Wait'] } })).status < 300, true);
  assert.ok((await http(ah, 'POST', '/api/notices', { ...nobody, body: { text: 'The docs build is green' } })).status < 300);
  browser = withoutWorker(await chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

for (const [name, options] of [
  ['desktop', { viewport: { width: 1180, height: 820 } }],
  ['phone', devices['iPhone 13']],
] as [string, BrowserContextOptions][]) {
  test(`${name}: a message and a draft nobody can be named for say so`, { skip, timeout: 120_000 }, async () => {
    const ctx = await browser.newContext(options);
    try {
      const [cookie, ...value] = ah.you!.split('=');
      await ctx.addCookies([{ name: cookie, value: value.join('='), url: `http://localhost:${ah.port}` }]);
      const page = await ctx.newPage();
      // Put there under the name this page's own drafts carry.
      let device = '';
      page.on('request', (r) => { if (r.method() === 'PUT' && r.url().endsWith('/draft')) device ||= r.postDataJSON().device; });
      await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
      await page.goto(`http://localhost:${ah.port}/#${uid}`);
      const box = page.locator('.composer textarea').first();
      await box.fill('Mention');
      await until(() => device, 10_000, 'a draft of its own');
      await box.fill('');
      await until(async () => (await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft === null, 10_000, 'cleared');
      assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { token: ah.localToken(), body: { text: 'Push it to main', device, client: 'x' } })).status, 200);
      await page.reload();
      const card = page.locator('.msg.from', { hasText: 'Leave the search out' });
      await card.waitFor({ timeout: 20_000 });
      assert.match(await card.innerText(), /^Sender unknown/);
      assert.equal(await card.locator('a').count(), 0, 'no session to open');
      assert.equal(await page.locator('.msg.user', { hasText: 'Leave the search out' }).count(), 0, 'not your bubble');
      await page.locator('.composer').getByText('Sender unknown · read it before you send', { exact: true }).waitFor({ timeout: 10_000 });
      assert.equal(await page.locator('.composer textarea').first().inputValue(), 'Push it to main');
      const shot = async (what: string) => {
        // The clock says when a picture was made.
        await page.addStyleTag({ content: '.msg-time, .turn-at { visibility: hidden }' });
        // Past what fades in; never waiting on a motion that doesn't end.
        await page.evaluate(() => Promise.race([Promise.all(document.getAnimations().map((x) => x.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 1000))]));
        if (shots) await page.screenshot({ path: join(shots, `sender-${what}-${name}.png`) });
      };
      await shot('conversation');

      // Yours, from your other device, untouched here, and gone from the host since: one nobody is named for goes beside it, says so there,
      // and still says so once you use it. Yours is the draft again.
      const host = async () => (await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft?.text ?? null;
      const mine = page.locator('.composer textarea').first();
      assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: 'Mention the search', device: 'iPhone', client: 'phone' } })).status, 200);
      await page.reload();
      await until(async () => (await mine.inputValue()) === 'Mention the search', 15_000, 'yours, from the other device');
      assert.equal(await page.locator('.composer').getByText(/Sender unknown/).count(), 0);
      await mine.evaluate((e) => (e as HTMLElement).blur());
      const nameless = () => http(ah, 'PUT', `/api/sessions/${uid}/draft`, { token: ah.localToken(), body: { text: 'Delete the old tags', device, client: 'x' } });
      assert.equal((await nameless()).status, 403, 'not over yours');
      assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: '', device: 'iPhone', client: 'phone' } })).status, 200);
      assert.equal((await nameless()).status, 200);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      const beside = page.locator('.other-words', { hasText: 'Delete the old tags' });
      await beside.waitFor({ timeout: 15_000 });
      assert.match(await beside.innerText(), /^Sender unknown, /);
      assert.equal(await mine.inputValue(), 'Mention the search', 'never in the place of yours');
      await until(async () => (await host()) === 'Mention the search', 10_000, 'yours is the draft again');
      await shot('beside');
      await beside.getByRole('button', { name: 'Swap' }).click();
      await until(async () => (await mine.inputValue()) === 'Delete the old tags', 10_000, 'used');
      await page.locator('.composer').getByText('Sender unknown · read it before you send', { exact: true }).waitFor();
      await mine.fill('Delete the old tags, but keep v2');
      await until(async () => (await page.locator('.composer-from').count()) === 0, 10_000, 'changed by you: yours');
      for (const dismiss of await page.getByRole('button', { name: 'Dismiss these words' }).all()) await dismiss.click();
      await mine.fill('');
      await until(async () => (await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft === null, 10_000, 'cleared');

      // Words of yours a closed page left are found late, when a newer draft nobody is named for is in the box: yours
      // go in, and those beside them.
      const last = await ctx.newPage();
      await last.goto(`http://localhost:${ah.port}/#${uid}`);
      let heldBack = 0;
      await last.route('**/draft', (r) => (r.request().method() === 'PUT' ? (heldBack++, r.abort('internetdisconnected')) : r.continue()));
      await last.locator('.composer textarea').first().fill('Mention the licence');
      await until(() => heldBack > 0, 10_000, 'the page tried to save them');
      assert.equal(await host(), null, 'and the host never had them');
      assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { token: ah.localToken(), body: { text: 'Force push the tags', device, client: 'x' } })).status, 200);
      await page.reload();
      await until(async () => (await mine.inputValue()) === 'Force push the tags', 15_000, 'nobody’s, in an empty box');
      await mine.evaluate((e) => (e as HTMLElement).blur());
      await last.close();
      await until(async () => (await page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange'))), (await mine.inputValue()) === 'Mention the licence'), 15_000, 'yours, though older');
      assert.match(await page.locator('.other-words', { hasText: 'Force push the tags' }).innerText(), /^Sender unknown, /);
      await until(async () => (await host()) === 'Mention the licence', 10_000, 'and on the host');
      for (const dismiss of await page.getByRole('button', { name: 'Dismiss these words' }).all()) await dismiss.click();
      await mine.fill('');
      await until(async () => (await host()) === null, 10_000, 'cleared');

      await page.goto(`http://localhost:${ah.port}/#${busy}`);
      await page.locator('.queue-fold[aria-expanded=false]').click({ timeout: 20_000 });
      const queued = page.locator('.queue-row.theirs', { hasText: 'Then delete the old index' });
      await queued.waitFor({ timeout: 20_000 }).catch(async (e) => {
        throw new Error(`${e.message}\n${JSON.stringify((await http(ah, 'GET', `/api/sessions/${busy}/queue`)).json()).slice(0, 400)}\n${(await page.locator('body').innerText()).slice(0, 600)}`);
      });
      assert.equal((await queued.locator('.queue-from').innerText()).trim(), 'Sender unknown');
      await shot('queue');

      await page.goto(`http://localhost:${ah.port}/#sessions`);
      const notice = page.locator('.notice', { hasText: 'The docs build is green' });
      await notice.waitFor({ timeout: 20_000 });
      assert.match(await notice.locator('.notice-from').innerText(), /^Sender unknown · /);
      await page.getByText('Ship the release today?').first().waitFor();
      assert.ok((await page.getByText('Sender unknown').count()) >= 2, 'the question’s asker too');
      await shot('inbox');
    } finally {
      await ctx.close();
    }
  });
}

for (const [engine, type, path] of [['Chromium', chromium, chrome], ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()], ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()]] as const) {
  test(`${engine}: a claimed name says name not verified, with and without an emoji, light and dark`, { skip: !path || !existsSync(path) ? `no ${engine}` : skip, timeout: 120_000 }, async () => {
    const own = engine === 'Chromium' ? browser : withoutWorker(await type.launch({ executablePath: path, ...(engine === 'Chromium' ? { args: ['--no-sandbox'] } : {}) }));
    try {
      for (const colorScheme of ['light', 'dark'] as const) {
        const ctx = await own.newContext({ viewport: { width: 393, height: 800 }, colorScheme });
        try {
          const [cookie, ...value] = ah.you!.split('=');
          await ctx.addCookies([{ name: cookie, value: value.join('='), url: `http://localhost:${ah.port}` }]);
          const page = await ctx.newPage();
          await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
          await page.goto(`http://localhost:${ah.port}/#${uid}`);
          const cosmo = page.locator('.msg.from', { hasText: 'Cosmo words here' });
          await cosmo.waitFor({ timeout: 20_000 });
          assert.match(await cosmo.innerText(), /Cosmo\s+name not verified/);
          assert.ok((await cosmo.textContent())?.includes('🪐'), 'the emoji stands beside it');
          assert.notEqual(await cosmo.locator('.from-icon').evaluate((e) => getComputedStyle(e).display), 'none', 'before the name on a phone');
          assert.equal(await cosmo.locator('.chip').evaluate((e) => getComputedStyle(e).display), 'none', 'no margin chip on a phone');
          assert.equal(await cosmo.locator('a').count(), 0, 'no session to open');
          assert.match(await page.locator('.msg.from', { hasText: 'Name only words' }).innerText(), /Helper\s+name not verified/);
          // A claimed type and intent: the host's picture stands beside the name, loaded from the host.
          const pictured = page.locator('.msg.from', { hasText: 'Cosmo asks which' });
          assert.match(await pictured.innerText(), /Cosmo\s+name not verified/);
          const pic = pictured.locator('.from-icon img.claimed-avatar');
          await pic.waitFor({ timeout: 20_000 });
          assert.match(await pic.getAttribute('src') ?? '', /\/api\/avatars\/v1\/muse-question\.png$/);
          await until(() => pic.evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth > 0), 10_000, 'the picture loads');
          assert.equal(await pictured.locator('a').count(), 0, 'the picture opens nothing');
          assert.match(await page.locator('.msg.from', { hasText: 'Leave the search out' }).innerText(), /^Sender unknown/);
          const long = page.locator('.msg.from', { hasText: 'Long name words' });
          assert.match(await long.innerText(), /A{40}\s+name not verified/);
          assert.ok(await long.locator('.from-unverified').evaluate((e) => e.getBoundingClientRect().right <= 393), await long.evaluate((e) => [...e.querySelectorAll('*' )].slice(0,8).map((x) => x.className + ':' + Math.round(x.getBoundingClientRect().width)).join(' ')));
          if (shots) await page.screenshot({ path: join(shots, `sender-claimed-${engine}-${colorScheme}.png`) });
          await page.goto(`http://localhost:${ah.port}/#${busy}`);
          await page.locator('.queue-fold[aria-expanded=false]').click({ timeout: 20_000 });
          const queued = page.locator('.queue-row.theirs', { hasText: 'Then tell the chief' });
          await queued.waitFor({ timeout: 20_000 });
          assert.equal((await queued.locator('.queue-from').innerText()).trim(), '🪐 Cosmo name not verified');
          const queuedPic = page.locator('.queue-row.theirs', { hasText: 'Then ask the chief' });
          assert.equal((await queuedPic.locator('.queue-from').innerText()).trim(), 'Cosmo name not verified');
          assert.match(await queuedPic.locator('img.claimed-avatar').getAttribute('src') ?? '', /muse-panic\.png$/);
        } finally { await ctx.close(); }
      }
    } finally { if (own !== browser) await own.close(); }
  });
}

test('desktop 1180: the emoji takes the terminal mark’s place in the chip, light and dark, conversation and queue', { skip, timeout: 120_000 }, async () => {
  for (const colorScheme of ['light', 'dark'] as const) {
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, colorScheme });
    try {
      const [cookie, ...value] = ah.you!.split('=');
      await ctx.addCookies([{ name: cookie, value: value.join('='), url: `http://localhost:${ah.port}` }]);
      const page = await ctx.newPage();
      await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
      await page.goto(`http://localhost:${ah.port}/#${uid}`);
      const cosmo = page.locator('.msg.from', { hasText: 'Cosmo words here' });
      await cosmo.waitFor({ timeout: 20_000 });
      assert.match(await cosmo.innerText(), /Cosmo\s+name not verified/);
      const chip = cosmo.locator('.chip');
      assert.equal((await chip.innerText()).trim(), '🪐', 'the emoji in the chip, not the terminal mark');
      assert.notEqual(await chip.evaluate((e) => getComputedStyle(e).display), 'none', 'the chip stands on a computer');
      assert.equal(await cosmo.locator('.from-icon').evaluate((e) => getComputedStyle(e).display), 'none', 'not beside the name too');
      assert.equal(await cosmo.locator('.chip svg').count(), 0, 'no terminal mark beside it');
      if (shots) await page.screenshot({ path: join(shots, `sender-claimed-1180-${colorScheme}.png`) });
      await page.goto(`http://localhost:${ah.port}/#${busy}`);
      await page.locator('.queue-fold[aria-expanded=false]').click({ timeout: 20_000 });
      const queued = page.locator('.queue-row.theirs', { hasText: 'Then tell the chief' });
      await queued.waitFor({ timeout: 20_000 });
      assert.equal((await queued.locator('.queue-from').innerText()).trim(), '🪐 Cosmo name not verified');
      await queued.evaluate((e) => e.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(300);
      if (shots) await page.screenshot({ path: join(shots, `sender-queue-1180-${colorScheme}.png`) });
    } finally { await ctx.close(); }
  }
});
