// Words nobody can be named for, in the real page: a message sent with this host's own token and no
// session named is no one's bubble and opens no session, and a draft put in a box that way says so
// over it, also under this very device's name. The queue and the Inbox say it too. AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions } from 'playwright-core';
import { cleanup, http, signIn, until } from '../helpers.ts';
import { launch, say, startBed, windows } from '../fake-agents.ts';
import { chrome, shotsDir } from './reviewHost.ts';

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
  await until(async () => (await http(ah, 'GET', `/api/sessions/${uid}/feed?limit=50`)).json().entries.some((e: any) => e.from), 30_000, 'heard');
  // One at work holds what it's sent in its queue.
  ({ uid: busy } = await launch(ah, 'claude', ah.project, 'Search index'));
  await http(ah, 'POST', `/api/sessions/${busy}/send`, { body: { text: 'SLOW 600000 rebuild the index' } });
  await until(async () => (await windows(ah)).find((w) => w.uid === busy)?.status === 'busy', 20_000, 'working');
  assert.equal((await http(ah, 'POST', `/api/sessions/${busy}/send`, { ...nobody, body: { text: 'Then delete the old index' } })).json().outcome, 'queued');
  assert.equal((await http(ah, 'POST', '/api/jobs/ask', { ...nobody, body: { question: 'Ship the release today?', options: ['Yes', 'Wait'] } })).status < 300, true);
  assert.ok((await http(ah, 'POST', '/api/notices', { ...nobody, body: { text: 'The docs build is green' } })).status < 300);
  browser = await chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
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
      await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: '', device: '', client: 'x' } });

      await page.goto(`http://localhost:${ah.port}/#${busy}`);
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
