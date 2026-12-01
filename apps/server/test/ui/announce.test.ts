// What a screen reader is told, and how often: a working turn once (not its clock every
// second), and a toast through a live region that was there before it, so it's heard at all.
// Real page → disposable host → an agent that works for good. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startAh, cleanup, http, until, type Ah } from '../helpers.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
let ah: Ah;
let browser: Browser;
let scratch: string;
let uid: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-announce-'));
  const agent = join(scratch, 'agent.mjs');
  // A conversation, then a turn that never ends: its screen keeps changing.
  writeFileSync(
    agent,
    `import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const id = randomUUID();
const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(dir, { recursive: true });
const write = (type, content, n) => appendFileSync(join(dir, id + '.jsonl'), JSON.stringify({ type, uuid: type + '-' + n, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: type, content } }) + '\\n');
write('user', [{ type: 'text', text: 'Build it' }], 1);
write('assistant', [{ type: 'text', text: 'On it.' }], 2);
let i = 0;
setInterval(() => console.log('working', ++i), 150);
`,
  );
  const dist = join(scratch, 'dist');
  execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'claude', name: 'Announce test', command: `exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude' }] });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label: 'Announce test' } });
  assert.equal(created.status, 201, created.body);
  uid = created.json().uid;
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid && w.harnessId && w.status === 'busy'), 20_000, 'a working session');
  browser = await chromium.launch({ executablePath: chrome });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function open(hash: string) {
  for (const previous of browser.contexts()) await previous.close();
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/${hash}`, { waitUntil: 'domcontentloaded' });
  return { page, errors };
}

/**
 * From now on, every time a live region (aria-live, role=status, role=alert) on the page says
 * something: a region's text changing, or a region already there getting text. A region added
 * with its text already in it is listed apart: screen readers mostly don't hear those.
 */
async function listen(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { said: string[]; mountedSaying: string[] };
    w.said = [];
    w.mountedSaying = [];
    const live = (el: Element | null) => el?.closest('[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"]') ?? null;
    const text = (el: Element) => (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim();
    new MutationObserver((records) => {
      const changed = new Set<Element>();
      for (const r of records) {
        for (const n of r.addedNodes) {
          if (n instanceof Element && n.matches('[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"]')) {
            if (text(n)) w.mountedSaying.push(text(n));
            continue;
          }
        }
        const region = live(r.target instanceof Element ? r.target : r.target.parentElement);
        if (region && !(r.type === 'childList' && [...r.addedNodes].includes(region))) changed.add(region);
      }
      for (const region of changed) if (text(region)) w.said.push(text(region));
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  return {
    said: () => page.evaluate(() => (window as unknown as { said: string[] }).said),
    mountedSaying: () => page.evaluate(() => (window as unknown as { mountedSaying: string[] }).mountedSaying),
  };
}

test('a working turn is announced once, not its clock every second', { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await open(`#${uid}`);
  await page.locator('.gui .working').waitFor({ timeout: 20_000 });
  const heard = await listen(page);
  // The row's clock ticks on screen (a few seconds' worth)…
  const ticked = new Set<string>();
  const until = Date.now() + 15_000;
  while (ticked.size < 4 && Date.now() < until) {
    ticked.add(await page.locator('.gui .working-label').innerText());
    await page.waitForTimeout(250);
  }
  assert.ok(ticked.size >= 4, `the clock runs: ${[...ticked].join(', ')}`);
  // …and nobody hears it.
  assert.deepEqual((await heard.said()).filter((t) => /\d+s|\d:\d\d/.test(t)), [], 'the elapsed time is read out as it ticks');
  // What the session is doing is said, in a region that was there to say it.
  assert.match(await page.locator('.gui [role="status"]').filter({ hasText: /Working/ }).first().innerText(), /^Working$/);
  assert.deepEqual(errors, []);
});

test('a toast is said through a live region that was already there', { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await open('');
  await page.locator('h1.page-title', { hasText: 'Inbox' }).waitFor();
  const heard = await listen(page);
  for (const message of ['Copied the link', 'Copied the link']) {
    await page.evaluate((m) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: m })), message);
    await page.locator('.toast', { hasText: message }).waitFor();
    await page.waitForTimeout(300);
    await page.locator('.toast').waitFor({ state: 'detached', timeout: 10_000 });
  }
  // Heard both times (the same words twice too), and never as a region born with its words.
  assert.deepEqual(await heard.said(), ['Copied the link', 'Copied the link']);
  assert.deepEqual(await heard.mountedSaying(), []);
  assert.deepEqual(errors, []);
});

/** Whether a screen reader can be told `text` now: a live region holds it, not hidden or inert (Chromium's tree). */
async function sayable(page: Page, text: string) {
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = (await cdp.send('Accessibility.getFullAXTree')) as { nodes: Array<{ nodeId: string; parentId?: string; ignored: boolean; role?: { value: string }; name?: { value: string } }> };
  await cdp.detach();
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  return nodes.some((n) => {
    if (n.ignored || n.role?.value !== 'StaticText' || n.name?.value !== text) return false;
    for (let p = n.parentId && byId.get(n.parentId); p; p = p.parentId ? byId.get(p.parentId) : undefined) if (!p.ignored && ['status', 'alert'].includes(p.role?.value ?? '')) return true;
    return false;
  });
}

test('a toast over a modal dialog is still said: its live region is not behind the dialog', { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await open('');
  await page.locator('h1.page-title', { hasText: 'Inbox' }).waitFor();
  // Before any dialog: said.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('ah:toast', { detail: 'Copied the link' })));
  await page.locator('.toast', { hasText: 'Copied the link' }).waitFor();
  await page.waitForTimeout(200);
  assert.ok(await sayable(page, 'Copied the link'), 'said with no dialog open');
  await page.locator('.toast').waitFor({ state: 'detached', timeout: 10_000 });
  // A modal dialog open (Terminate's confirm): the page behind it is inert.
  await page.locator('.side-session', { hasText: 'Announce test' }).first().hover();
  await page.getByRole('button', { name: 'Terminate Announce test' }).click();
  const dialog = page.getByRole('dialog').filter({ hasText: 'Terminate' });
  await dialog.waitFor();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('ah:toast', { detail: 'Switched to Sonnet' })));
  await page.locator('.toast', { hasText: 'Switched to Sonnet' }).waitFor();
  await page.waitForTimeout(200);
  assert.ok(await sayable(page, 'Switched to Sonnet'), 'said with a modal dialog open');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  assert.deepEqual(errors, []);
});
