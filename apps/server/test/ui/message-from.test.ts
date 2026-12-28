// Real page → disposable host → two stand-in agents: what a worker says to its Chief, and the
// host's event about it, are drawn as the worker's (its mark, its name as a chip that opens it),
// on the left, never as your bubble; the event starts folded to one line (server/envelope.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions } from 'playwright-core';
import { cleanup, http, until, sleep } from '../helpers.ts';
import { launch, say, startBed, windows } from '../fake-agents.ts';
import { chrome, shotsDir } from './reviewHost.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
// Sessions' credentials are read from their processes' environment (/proc), as test/cli.test.ts does.
const skip = process.platform !== 'linux' ? 'reads /proc' : chrome ? false : 'no Chromium';
const shots = shotsDir('AH_MESSAGE_FROM_SHOTS');
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let chief: { uid: string; id: string };
let worker: { uid: string; id: string };

const idle = async (uid: string) => {
  await until(async () => ['idle', 'attention'].includes((await windows(ah)).find((w) => w.uid === uid)?.status), 20_000, 'idle');
  await sleep(5500);
};
const credentials = (id: string) => {
  const pid = ah.tmux('display-message', '-p', '-t', id, '#{pane_pid}').trim();
  const env = Object.fromEntries(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter((e) => e.includes('=')).map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
  return { 'x-ah-session': env.AH_SESSION_UID, 'x-ah-session-token': env.AH_SESSION_TOKEN };
};

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-from-'));
  const dist = join(scratch, 'dist');
  execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  ah = await startBed({}, { AH_DIST: dist });
  chief = await launch(ah, 'claude', ah.project, 'Review module stack');
  worker = await launch(ah, 'codex', ah.project, 'In-session chips padding');
  await say(ah, chief.uid, 'Merge #290 once it is green');
  await idle(chief.uid);
  const asWorker = credentials(worker.id);
  const asChief = credentials(chief.id);
  // The host's event about the worker, from the Chief's own subscription…
  const job = await http(ah, 'POST', '/api/jobs', {
    headers: asChief,
    body: { name: 'watch', action: { kind: 'send', target: chief.uid, text: 'Finished its turn.\nLatest reply: Committed as faa9f5ec on the new stack branch ah/chip-room, based on main. Before I submit the PR, I’m waiting for tests 03 and 26 to run on main.\n\nReview progress, update Space tasks/memory/artifacts if warranted, or assign the next step.', about: worker.uid, event: 'idle' }, trigger: { kind: 'manual' } },
  });
  assert.equal(job.status, 201, job.body);
  await http(ah, 'POST', `/api/jobs/${job.json().id}/run`, { headers: asChief });
  await until(async () => (await http(ah, 'GET', `/api/sessions/${chief.uid}/feed?limit=50`)).json().entries.some((e: { from?: unknown }) => e.from), 20_000, 'the event');
  await idle(chief.uid);
  // …and a message the worker sent it.
  const sent = await http(ah, 'POST', `/api/sessions/${chief.uid}/send`, { headers: asWorker, body: { text: 'Tests 03 and 26 pass on main too, so the failures were mine. Fixed; the PR is up.' } });
  assert.equal(sent.status, 200, sent.body);
  await until(async () => (await http(ah, 'GET', `/api/sessions/${chief.uid}/feed?limit=50`)).json().entries.filter((e: { from?: unknown }) => e.from).length === 2, 20_000, 'the message');
  await idle(chief.uid);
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
  for (const theme of ['light', 'dark']) {
    test(`${name} ${theme}: another session's words are its own, not your bubble`, { skip, timeout: 120_000 }, async () => {
      const ctx = await browser.newContext(options);
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript((t) => {
        localStorage.setItem('ah.view', 'gui');
        localStorage.setItem('ah.theme', t);
      }, theme);
      await page.goto(`http://localhost:${ah.port}/#${chief.uid}`, { waitUntil: 'domcontentloaded' });
      const cards = page.locator('.msg.from');
      await until(async () => (await cards.count()) === 2, 20_000, 'two cards');
      const [event, message] = [cards.nth(0), cards.nth(1)];
      // Neither is a bubble of yours: yours is the one you sent.
      const bubbles = await page.locator('.msg.user .bubble').allTextContents();
      assert.deepEqual(bubbles.map((b) => b.trim()), ['Merge #290 once it is green']);
      // The event: the worker's name, what happened, folded to its first line.
      assert.equal((await event.locator('.session-chip').textContent())?.trim(), '#In-session chips padding');
      assert.equal((await event.locator('.from-what').textContent())?.trim(), 'finished its turn');
      assert.match((await event.locator('.from-peek').textContent())?.trim() ?? '', /^Latest reply: Committed as faa9f5ec/);
      assert.equal(await event.locator('.from-body').count(), 0);
      // The message: open, all of it.
      assert.equal((await message.locator('.from-what').textContent())?.trim(), 'message');
      assert.match((await message.locator('.from-body').textContent()) ?? '', /Tests 03 and 26 pass on main too/);
      if (shots) await page.screenshot({ path: join(shots, `${name}-${theme}.png`) });
      // Unfolded, the event says all of it.
      await event.locator('.from-peek').click();
      await event.locator('.from-body').waitFor();
      assert.match((await event.locator('.from-body').textContent()) ?? '', /Committed as faa9f5ec/);
      if (shots) await event.screenshot({ path: join(shots, `${name}-${theme}-event-open.png`) });
      // Its name opens the worker.
      await event.locator('.session-chip').click();
      await until(async () => (await page.evaluate(() => location.hash)) === `#${worker.uid}`, 10_000, 'the worker');
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }
}

// Last: it leaves the Chief working with a queue. A worker's news that comes in then keeps its
// place among what you queue (server/queue.ts), drawn as the worker's, not as yours.
test('desktop: a worker’s event queued while the Chief works keeps its place among yours, as the worker’s', { skip, timeout: 180_000 }, async () => {
  const asChief = credentials(chief.id);
  assert.equal((await http(ah, 'POST', `/api/sessions/${chief.uid}/send`, { body: { text: 'SLOW 60000 a long one' } })).status, 200);
  await until(async () => (await windows(ah)).find((w) => w.uid === chief.uid)?.status === 'busy', 20_000, 'working');
  await sleep(1000);
  const job = await http(ah, 'POST', '/api/jobs', {
    headers: asChief,
    body: { name: 'watch again', action: { kind: 'send', target: chief.uid, text: 'Finished its turn.\nLatest reply: PR is up.', about: worker.uid, event: 'idle' }, trigger: { kind: 'manual' } },
  });
  await http(ah, 'POST', `/api/jobs/${job.json().id}/run`, { headers: asChief });
  await until(async () => ((await http(ah, 'GET', `/api/sessions/${chief.uid}/queue`)).json() as unknown[]).length === 1, 20_000, 'the event queued');
  assert.equal((await http(ah, 'POST', `/api/sessions/${chief.uid}/send`, { body: { text: 'Then merge it' } })).json().outcome, 'queued');
  assert.equal((await http(ah, 'POST', `/api/sessions/${chief.uid}/send`, { body: { text: 'And update the notes' } })).json().outcome, 'queued');
  const queue = (await http(ah, 'GET', `/api/sessions/${chief.uid}/queue`)).json() as Array<{ text: string; from?: { session: string } }>;
  // In the order they came (server/queue.ts): the event first, then what you queued after it.
  assert.deepEqual(queue.map((q) => [q.text.split('\n')[0], q.from?.session ?? null]), [['Finished its turn.', worker.uid], ['Then merge it', null], ['And update the notes', null]]);

  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem('ah.view', 'gui');
    localStorage.setItem('ah.theme', 'dark');
  });
  await page.goto(`http://localhost:${ah.port}/#${chief.uid}`, { waitUntil: 'domcontentloaded' });
  const theirs = page.locator('.queue-row.theirs');
  // In the box, one line: what goes next is the worker's, and says so.
  const line = page.locator('.queue-fold');
  await line.getByText('In-session chips padding finished its turn').waitFor({ timeout: 20_000 });
  assert.match((await line.innerText()).replace(/\s+/g, ' '), /^Next In-session chips padding finished its turn \+2/);
  await line.click();
  await until(async () => (await page.locator('.queue-rows > li.queue-row').count()) === 3, 10_000, 'three rows');
  const rows = await page.locator('.queue-rows > li.queue-row').evaluateAll((els) => els.map((el) => el.className.trim().replace(/\s+/g, ' ')));
  assert.deepEqual(rows, ['queue-row theirs', 'queue-row', 'queue-row'], 'in the order they came, the worker’s drawn as its');
  // Yours move past it; it has no grip of its own.
  assert.equal(await theirs.locator('.queue-grip').count(), 0);
  assert.equal(await page.locator('.queue-grip').count(), 2);
  assert.match((await theirs.locator('.queue-from').textContent()) ?? '', /^In-session chips padding finished its turn$/);
  assert.equal(await theirs.getByRole('button', { name: /^Change/ }).count(), 0, 'not yours to change');
  assert.equal(await theirs.getByRole('button', { name: 'Send this now' }).count(), 1, 'so it can be sent now from here');
  if (shots) await page.locator('.queue-rows').screenshot({ path: join(shots, 'desktop-queue.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
  await http(ah, 'POST', `/api/sessions/${chief.uid}/interrupt`).catch(() => {});
});
