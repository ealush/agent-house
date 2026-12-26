// Real page → disposable host → an agent that never takes the message: the queue tray
// says so (Not sent), and Send again / Let it go act on it. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions } from 'playwright-core';
import { startAh, cleanup, http, until, sleep, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_UNSENT_SHOTS;
const said = 'Write the spec and then build it';
let ah: Ah;
let browser: Browser;
let scratch: string;
let uid: string;
let win: string;

const queue = async (of = uid) => (await http(ah, 'GET', `/api/sessions/${of}/queue?unsent=1`)).json() as { id: string; text: string; unsent?: boolean }[];

/** A session of the agent below, its transcript adopted and past its first moments. */
async function session(label: string): Promise<{ uid: string; id: string }> {
  const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label } });
  assert.equal(created.status, 201, created.body);
  const s = created.json();
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string; harnessId?: string }) => w.uid === s.uid && w.harnessId), 20_000, 'its transcript adopted');
  await sleep(5500);
  return s;
}

/** Sends `said` into an agent whose box ah can't read and which takes no Enter for it, and waits for ah to give up on it. */
async function notSent(of = uid) {
  assert.equal((await http(ah, 'POST', `/api/sessions/${of}/send`, { body: { text: said } })).json().outcome, 'delivered');
  await until(async () => (await queue(of)).some((q) => q.unsent), 60_000, 'shown as not sent');
}

/** The host of these tests; `again`: that one, dead, started again where it was. */
let start: (again?: Ah) => Promise<Ah>;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-unsent-'));
  const boxed = fileURLToPath(new URL('../fixtures/boxed-agent.js', import.meta.url));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  start = async (again) => {
    const saved = process.env.AH_DIST;
    process.env.AH_DIST = dist;
    try {
      // Every odd paste is deaf: the first never goes in, nor does a Send again's retry alone.
      return await startAh({
        auth: { mode: 'off' },
        idleAfter: 1,
        presets: [{ id: 'claude', name: 'Gemini', command: `exec ${process.execPath} ${boxed} --transcript --turn=1000 --prompt=› --deaf=1`, match: '^node$', feed: 'claude' }],
      }, again?.dir, again ? { port: again.port } : {});
    } finally {
      if (saved === undefined) delete process.env.AH_DIST;
      else process.env.AH_DIST = saved;
    }
  };
  ah = await start();
  ({ uid, id: win } = await session('Concurrent workspaces'));
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
  if (shots) mkdirSync(shots, { recursive: true });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function open(options: BrowserContextOptions, theme: 'light' | 'dark', target = uid) {
  for (const previous of browser.contexts()) await previous.close();
  const page = await (await browser.newContext({ ...options, colorScheme: theme })).newPage();
  await page.addInitScript((theme) => { localStorage.setItem('ah.view', 'gui'); localStorage.setItem('ah.theme', theme); }, theme);
  await page.goto(`http://localhost:${ah.port}/#${target}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('form', { name: 'Message composer' }).waitFor();
  return page;
}

test('a message the agent never took shows in the queue tray as not sent, on a phone and a desktop', { skip, timeout: 180_000 }, async () => {
  await notSent();
  const sizes: [string, BrowserContextOptions][] = [['phone', devices['iPhone 15 Pro']], ['desktop', { viewport: { width: 1280, height: 800 } }]];
  for (const [name, options] of sizes) {
    for (const theme of ['light', 'dark'] as const) {
      const page = await open(options, theme);
      // Read: the empty rows that hold its place meanwhile (QueueRoom) look the same to a selector.
      const row = page.locator('.queue-tray:not(.waiting) .queue-row.unsent');
      await row.waitFor();
      assert.equal(await row.locator('.queue-text').innerText(), said);
      assert.equal((await row.locator('.queue-unsent').innerText()).trim(), 'This may have arrived. Check the conversation before sending it again.');
      assert.equal(await page.locator('.msg.user.pending').count(), 0, 'not a bubble in the conversation too');
      assert.doesNotMatch(await page.locator('.queue-tray').innerText(), /Sent one by one|Up next/, 'nothing is queued: no word of a queue');
      assert.ok(await row.getByRole('button', { name: 'Send again' }).isVisible());
      assert.ok(await row.getByRole('button', { name: 'Let it go' }).isVisible());
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no sideways scroll');
      if (shots) await page.screenshot({ path: join(shots, `unsent-${name}-${theme}.png`) });
    }
  }
});

// Nobody loses sight of a message: watched every frame from the moment it's sent until ah gives up on it.
test('a message is in one place from sent to not confirmed, through a reload and another session and back', { skip, timeout: 180_000 }, async () => {
  const one = await session('Watched');
  const page = await open({ viewport: { width: 1280, height: 800 } }, 'light', one.uid);
  const watch = () => page.evaluate((text) => {
    const seen: string[] = [];
    (window as any).places = seen;
    const look = () => {
      const tray = [...document.querySelectorAll('.queue-row .queue-text')].filter((e) => e.textContent === text).length;
      const chat = [...document.querySelectorAll('.msg.user .bubble')].filter((e) => e.textContent?.trim() === text).length;
      const now = `tray ${tray}, chat ${chat}`;
      if (seen.at(-1) !== now) seen.push(now);
      requestAnimationFrame(look);
    };
    look();
  }, said);
  const places = () => page.evaluate(() => (window as any).places as string[]);
  await page.getByRole('form', { name: 'Message composer' }).getByRole('textbox').fill(said);
  await page.keyboard.press('Enter');
  const bubble = page.locator('.msg.user.pending');
  await bubble.waitFor();
  assert.match(await bubble.innerText(), /Sending…/);
  // Loaded again, the page knows of it only from the host.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await bubble.waitFor();
  assert.match(await bubble.innerText(), /Sending…/);
  await page.goto(`http://localhost:${ah.port}/#${uid}`);
  await page.locator('.msg.user.pending').waitFor({ state: 'detached' });
  await page.goto(`http://localhost:${ah.port}/#${one.uid}`);
  await bubble.waitFor();
  await watch();
  await page.locator('.queue-row.unsent').waitFor({ timeout: 60_000 });
  await sleep(500);
  assert.deepEqual((await places()).filter((p) => p !== 'tray 0, chat 1' && p !== 'tray 1, chat 0'), [], `one place at a time: ${JSON.stringify(await places())}`);
  // Folded or not, it's still there to see after a reload.
  await page.evaluate(() => localStorage.setItem('ah.queueFolded', '1'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.queue-row.unsent').waitFor();
  await page.evaluate(() => localStorage.removeItem('ah.queueFolded'));
});

// A request still on its way out is dropped with the page it came from, when the box is empty already.
test('a message sent in the moment the page reloads still reaches the host', { skip, timeout: 120_000 }, async () => {
  const one = await session('Reloaded');
  const page = await open({ viewport: { width: 1280, height: 800 } }, 'light', one.uid);
  await page.route('**/send', async (route) => {
    await sleep(300);
    await route.continue().catch(() => {});
  });
  for (const text of ['first of three', 'second of three', 'third of three']) {
    await page.getByRole('form', { name: 'Message composer' }).getByRole('textbox').fill(text);
    await page.evaluate(() => {
      document.querySelector<HTMLTextAreaElement>('form[aria-label="Message composer"] textarea')!.form!.requestSubmit();
      setTimeout(() => location.reload(), 0);
    });
    await page.waitForEvent('load');
    const there = async () => {
      const w = (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === one.uid);
      return w.delivering?.text === text || (await queue(one.uid)).some((q) => q.text === text) || ah.tmux('capture-pane', '-p', '-J', '-t', one.id).includes(text);
    };
    await until(there, 5000, `the host has "${text}"`);
    await page.getByRole('form', { name: 'Message composer' }).waitFor();
  }
});

test('Send again types it in again, and it reaches the agent', { skip, timeout: 180_000 }, async () => {
  if (!(await queue()).some((q) => q.unsent)) await notSent();
  const page = await open({ viewport: { width: 1280, height: 800 } }, 'light');
  await page.locator('.queue-row.unsent').getByRole('button', { name: 'Send again' }).click();
  await page.locator('.queue-row.unsent').waitFor({ state: 'detached', timeout: 15_000 });
  // The first is still in its box: taken out before it's typed again, never the two as one message.
  await until(() => ah.tmux('capture-pane', '-p', '-J', '-t', win).includes(`RECEIVED:${said}`), 60_000, 'it reaches the agent');
  assert.equal(ah.tmux('capture-pane', '-p', '-J', '-t', win).split(said).length - 1, 1, 'once');
  assert.deepEqual(await queue(), []);
});

test('Let it go takes it away', { skip, timeout: 180_000 }, async () => {
  const other = await session('Another');
  await notSent(other.uid);
  const page = await open({ viewport: { width: 1280, height: 800 } }, 'light', other.uid);
  await page.locator('.queue-row.unsent').getByRole('button', { name: 'Let it go' }).click();
  await page.locator('.queue-row.unsent').waitFor({ state: 'detached' });
  assert.deepEqual(await queue(other.uid), []);
});

// Last: the host it leaves is another one.
test('the host dies as it types a message in, its page gone too: the next page never calls it not sent while the host watches for it', { skip, timeout: 180_000 }, async () => {
  const one = await session('Restarted');
  const page = await open({ viewport: { width: 1280, height: 800 } }, 'light', one.uid);
  // Its answer never gets here.
  let gone = () => {};
  const dead = new Promise<void>((r) => (gone = r));
  await page.route('**/api/sessions/*/send', async (r) => {
    await r.fetch().catch(() => {});
    await dead;
    await r.abort('connectionreset').catch(() => {});
  });
  await page.getByRole('form', { name: 'Message composer' }).getByRole('textbox').fill(said);
  await page.keyboard.press('Enter');
  const inHand = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === one.uid)?.delivering?.text === said;
  await until(inHand, 15_000, 'the host has it in hand');
  const died = once(ah.proc, 'exit');
  ah.proc.kill('SIGKILL');
  await died;
  const kept = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ah.words.')).map((k) => JSON.parse(localStorage.getItem(k)!).kind));
  assert.deepEqual(kept, ['send'], 'it had no answer');
  const ctx = page.context();
  await page.close();
  gone();
  ah = await start(ah);
  const next = await ctx.newPage();
  await next.goto(`http://localhost:${ah.port}/#${one.uid}`, { waitUntil: 'domcontentloaded' });
  const seen: string[] = [];
  const look = async () => {
    const now = await next.evaluate((text) => [
      [...document.querySelectorAll('.queue-row.unsent .queue-text')].some((e) => e.textContent === text) && 'tray',
      [...document.querySelectorAll('.msg.user .bubble')].some((e) => e.textContent?.trim() === text) && 'chat',
      document.querySelector('.failed-draft') && 'said not sent',
    ].filter(Boolean).join(' and '), said);
    if (seen.at(-1) !== now) seen.push(now);
    return now;
  };
  // The agent never took it: watched for by the host that came back, which says so in the end.
  for (const end = Date.now() + 90_000; (await look()) !== 'tray' && Date.now() < end; ) await sleep(100);
  await sleep(3000);
  assert.equal(await look(), 'tray', JSON.stringify(seen));
  assert.deepEqual(seen.filter((s) => s.includes('said not sent')), [], JSON.stringify(seen));
});
