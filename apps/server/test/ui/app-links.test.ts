// A link the app copies (apps/ios AppLink.swift: `#<uid>?view=&panel=&m=`) opens that session
// here, in that view, with that panel, at that message: the real page against a disposable
// host with a long Claude-shaped transcript. No production state.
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
/** The seq of each "Message <n>" you sent. */
const seqOf = new Map<number, number>();
const TURNS = 60;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-links-'));
  const agent = join(scratch, 'agent.mjs');
  writeFileSync(
    agent,
    `import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const id = randomUUID();
const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(dir, { recursive: true });
let n = 0;
const write = (type, content) => appendFileSync(join(dir, id + '.jsonl'), JSON.stringify({ type, uuid: type + '-' + ++n, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: type, content } }) + '\\n');
for (let i = 1; i <= ${TURNS}; i++) {
  write('user', [{ type: 'text', text: 'Message ' + i }]);
  write('assistant', [{ type: 'text', text: 'Reply ' + i + ':\\n\\n' + 'A line of the answer that takes some room.\\n\\n'.repeat(3) }]);
}
console.log('READY');
setInterval(() => {}, 1 << 30);
`,
  );
  const dist = join(scratch, 'dist');
  execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'claude', name: 'Links test', command: `exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude' }] });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label: 'Links test' } });
  assert.equal(created.status, 201, created.body);
  uid = created.json().uid;
  await until(async () => {
    const res = await http(ah, 'GET', `/api/sessions/${uid}/feed?limit=500`);
    if (res.status !== 200) return false;
    for (const e of res.json().entries as Array<{ seq: number; role: string; parts: Array<{ type: string; text?: string }> }>) {
      const m = e.role === 'user' && e.parts.map((p) => p.text ?? '').join('').match(/^Message (\d+)$/);
      if (m) seqOf.set(Number(m[1]), e.seq);
    }
    return seqOf.size === TURNS;
  }, 20_000, 'the transcript');
  browser = await chromium.launch({ executablePath: chrome });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function open(hash: string, viewport = { width: 1280, height: 900 }) {
  for (const previous of browser.contexts()) await previous.close();
  const page = await (await browser.newContext({ viewport })).newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Left in the terminal, with no panel: the link has to say otherwise.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('ah.test.seeded')) return;
    sessionStorage.setItem('ah.test.seeded', '1');
    localStorage.setItem('ah.view', 'terminal');
    localStorage.setItem('ah.panel', '');
  });
  await page.goto(`http://localhost:${ah.port}/${hash}`, { waitUntil: 'domcontentloaded' });
  return { page, errors };
}

/** "Message <n>" is on screen in the conversation, flashed as a jump's target. */
async function shownAt(page: Page, n: number) {
  await page.waitForFunction(
    (text) => {
      const el = [...document.querySelectorAll<HTMLElement>('.gui .msg.user')].find((m) => m.querySelector<HTMLElement>('.bubble')?.innerText.trim() === text);
      const box = document.querySelector('.gui .gui-scroll');
      if (!el || !box) return false;
      const r = el.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      return r.top >= b.top && r.bottom <= b.bottom && !!el.closest('.jump-mark.deep');
    },
    `Message ${n}`,
    { timeout: 15_000 },
  );
}

test('the app\'s link to a message opens the session in its conversation, at that message', { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await open(`#${uid}?m=${seqOf.get(5)}`);
  await shownAt(page, 5);
  assert.equal(await page.locator('h1.page-title', { hasText: 'Inbox' }).count(), 0, 'not the Inbox');
  assert.deepEqual(errors, []);
});

test('view, panel and message together, as the app writes them', { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await open(`#${uid}?view=gui&panel=files&m=${seqOf.get(12)}`);
  await shownAt(page, 12);
  await page.locator('.side-panel [role="tab"][aria-selected="true"], .panel-tabs [aria-selected="true"]', { hasText: /Files/ }).first().waitFor({ timeout: 10_000 });
  assert.deepEqual(errors, []);
});

test('view=terminal opens its terminal', { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await open(`#${uid}?view=gui`);
  await page.locator('.gui .msg').first().waitFor({ timeout: 15_000 });
  await page.evaluate((uid) => (location.hash = `#${uid}?view=terminal`), uid);
  await page.locator('.term .xterm').first().waitFor({ timeout: 15_000 });
  assert.deepEqual(errors, []);
});

test('a link to another message of the session already open goes there', { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await open(`#${uid}?m=${seqOf.get(40)}`);
  await shownAt(page, 40);
  await page.evaluate(([uid, seq]) => (location.hash = `#${uid}?m=${seq}`), [uid, seqOf.get(3)!] as const);
  await shownAt(page, 3);
  assert.deepEqual(errors, []);
});

test("a link's place for a session that never opened then is not taken when it's opened later", { skip, timeout: 60_000 }, async () => {
  // As a link to this session left it, a minute ago, its session not there to take it.
  const { page, errors } = await open('');
  await page.evaluate((uid) => sessionStorage.setItem('ah.linkPlace', JSON.stringify({ key: uid, view: 'gui', panel: 'files', message: 7, at: Date.now() - 60_000 })), uid);
  await page.evaluate((uid) => (location.hash = `#${uid}`), uid);
  await page.locator('.term .xterm').first().waitFor({ timeout: 15_000 });
  await page.waitForTimeout(1000);
  assert.equal(await page.locator('.gui .msg').count(), 0, 'still in its terminal, as left');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('ah.linkPlace')), null, 'and gone');
  assert.deepEqual(errors, []);
});
