// A request's card lies over the terminal's lower part and never changes the size the host is told. The host reads the
// request off that window: a card that took rows from it lost its own Yes, gave the rows back, had its Yes again, every
// second and a half without end. Real page → disposable host → a stand-in agent that draws the rows that fit, again
// whenever its window takes another size, as a full-screen agent does. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { ASKS } from './asks.ts';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { chrome } from './reviewHost.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const PHONE: BrowserContextOptions = { ...devices['iPhone 13'] };
/** [what it is, its width and height, how many rows the request needs, the terminal's font, the page]: heights where the card with a Yes and the one without leave a row more and a row less than that. */
const CASES: [string, number, number, number, number, BrowserContextOptions][] = [
  ['desktop', 1280, 716, 14, 14, {}],
  ['desktop, a little taller', 1280, 724, 14, 14, {}],
  ['desktop, a longer request', 1280, 724, 15, 14, {}],
  ['desktop, larger text', 1280, 800, 14, 18, {}],
  ['phone', 390, 676, 13, 12, PHONE],
  ['phone, a longer request', 390, 676, 14, 12, PHONE],
  ['phone, a small one', 390, 660, 11, 12, PHONE],
];
const MORE = ['scrolled', 'touched', 'resized', 'shared', 'low', 'on its side', 'lower', 'over the keys'];

let ah: Ah;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-card-over-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/bash
${ASKS}draw() { size=$(stty size); { for i in $(seq 60); do echo "earlier words $i"; done; [ -e "$file.go" ] && { edge; cat "$file"; }; } > "$file.all"; printf '\\033[H\\033[2J%s' "$(tail -n "\${size% *}" "$file.all")"; }
file=$1; draw; while [ ! -e "$file.go" ]; do sleep 0.1; done; draw
while true; do IFS= read -rsn1 -t 0.2 key; [ $? -le 128 ] && break; [ "$(stty size)" = "$size" ] || draw; done
sleep 600
`,
  );
  chmodSync(join(bin, 'claude'), 0o755);
  const saved = { dist: process.env.AH_DIST, path: process.env.PATH };
  process.env.AH_DIST = dist;
  process.env.PATH = `${bin}:${process.env.PATH}`;
  try {
    ah = await startAh({ auth: { mode: 'off' } });
  } finally {
    process.env.PATH = saved.path;
    if (saved.dist === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved.dist;
  }
  ah.tmux('new-session', '-d', '-s', 'it', '-n', 'zz-idle', '-x', '120', '-y', '60');
  const all: [string, number][] = [...CASES.map(([name, , , needs]): [string, number] => [name, needs]), ...MORE.map((name): [string, number] => [name, 14])];
  for (const [i, [name, needs]] of all.entries()) {
    const file = join(scratch, `ask-${i}`);
    files.set(name, [file, `asks-${i}`]);
    writeFileSync(file, [' Bash command', ...Array.from({ length: needs - 6 }, (_, n) => `   ./keys/rotate.sh --step ${n + 1}`), '   Rotate the keys', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'].join('\n'));
    ah.tmux('new-window', '-d', '-t', 'it', '-n', `asks-${i}`, `claude ${file}`);
  }
  await until(async () => (await windows()).filter((w) => w.name.startsWith('asks-')).length === all.length, 30_000, 'every agent is there');
  browser = await chromium.launch({ executablePath: chrome });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const files = new Map<string, [file: string, window: string]>();
const windows = async (): Promise<{ uid: string; id: string; name: string }[]> => (await http(ah, 'GET', '/api/state')).json().windows;
const asks = (name: string) => writeFileSync(`${files.get(name)![0]}.go`, '');
const rowsOf = async (name: string) => Number(ah.tmux('display-message', '-p', '-t', (await windows()).find((w) => w.name === files.get(name)![1])!.id, '#{window_height}'));

/** Its terminal, attached and at rest; `told`: every size sent to the host, `sent`: everything else. */
async function open(name: string, width: number, height: number, font: number, options: BrowserContextOptions) {
  const uid = (await windows()).find((w) => w.name === files.get(name)![1])!.uid;
  const ctx = await browser.newContext({ ...options, viewport: { width, height } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  const told: number[] = [];
  const sent: { t: string; d?: string; n?: number }[] = [];
  page.on('websocket', (ws) => ws.on('framesent', ({ payload }) => {
    if (typeof payload !== 'string' || !/^\{"t":"[irs]"/.test(payload)) return;
    const said = JSON.parse(payload);
    if (said.t === 'r') told.push(said.r);
    else sent.push(said);
  }));
  await page.addInitScript((size) => {
    localStorage.setItem('ah.view', 'terminal');
    localStorage.setItem('ah.termFont', String(size));
  }, font);
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.xterm-rows', { hasText: 'earlier words 60' }).waitFor();
  await page.waitForTimeout(500);
  return { ctx, page, told, sent };
}

/** What the card offers and how tall it is, on every frame for so long: each other one once, in order. */
const cards = (page: Page, ms: number) => page.evaluate((ms) => new Promise<string[]>((done) => {
  const seen: string[] = [];
  const end = performance.now() + ms;
  const look = () => {
    const card = document.querySelector<HTMLElement>('.ask-banner');
    const now = card ? `${[...card.querySelectorAll('button')].some((b) => /^\s*(1\s*)?Yes\s*$/.test(b.innerText)) ? 'Yes' : 'no Yes'}, ${card.offsetHeight} px` : 'no card';
    if (seen.at(-1) !== now) seen.push(now);
    if (performance.now() < end) requestAnimationFrame(look);
    else done(seen);
  };
  look();
}), ms);

/** The words of the terminal in sight: under its room's top edge and over the card, whole rows only. */
const inSight = (page: Page) => page.evaluate(() => {
  const [top, foot] = [document.querySelector('.term')!.getBoundingClientRect().top, document.querySelector('.ask-banner')!.getBoundingClientRect().top];
  return [...document.querySelectorAll<HTMLElement>('.xterm-rows > div')].filter((r) => { const at = r.getBoundingClientRect(); return at.top >= top - 1 && at.bottom <= foot; }).map((r) => r.innerText.trimEnd()).filter(Boolean);
});

test('a card over the terminal keeps its Yes, and the host is told no other size for it', { skip, timeout: 90_000 }, async () => {
  const wrong: string[] = [];
  await Promise.all(CASES.map(async ([name, width, height, , font, options]) => {
    const { ctx, page, told } = await open(name, width, height, font, options);
    const rows = await rowsOf(name);
    told.length = 0;
    asks(name);
    await page.locator('.ask-banner').waitFor();
    // Three of the host's readings and more: the loop turned at each.
    const seen = await cards(page, 7000);
    const now = await rowsOf(name);
    if (seen.length !== 1 || !seen[0].startsWith('Yes') || told.length || now !== rows) wrong.push(`${name}: the card said ${seen.join(' → ')}; the host was told ${told.join(', ') || 'nothing'}; its window had ${rows} rows and has ${now}`);
    else if (!(await inSight(page)).some((l) => l.includes('2. No'))) wrong.push(`${name}: the agent's last words aren't over the card, but ${(await inSight(page)).join(' | ')}`);
    await ctx.close();
  }));
  assert.deepEqual(wrong, []);
});

test("a wheel shows the request's first rows, then the host's history, and comes back", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open('scrolled', 1280, 600, 14, {});
  asks('scrolled');
  await page.locator('.ask-banner').waitFor();
  await page.waitForTimeout(600);
  assert.ok(!(await inSight(page)).some((l) => l.includes('Bash command')), 'its beginning is out of sight, or this shows nothing');
  const at = (await page.locator('.term').boundingBox())!;
  await page.mouse.move(at.x + 200, at.y + 60);
  sent.length = 0;
  const wheel = async (by: number, until: string) => {
    for (let i = 0; i < 60 && !(await inSight(page)).some((l) => l.includes(until)); i++) await page.mouse.wheel(0, by);
    assert.ok((await inSight(page)).some((l) => l.includes(until)), `${until} in sight: ${(await inSight(page)).join(' | ')}`);
  };
  await wheel(-20, 'Bash command');
  assert.deepEqual(sent, [], 'none of it was a scroll for the host');
  await wheel(20, '2. No');
  assert.deepEqual(sent, []);
  // All the way up, and on.
  for (let i = 0; i < 60; i++) await page.mouse.wheel(0, -20);
  await until(() => Promise.resolve(sent.length > 0), 5000, 'the rest is for the host');
  await ctx.close();
});

test('so does a finger', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open('touched', 390, 676, 12, PHONE);
  asks('touched');
  await page.locator('.ask-banner').waitFor();
  await page.waitForTimeout(600);
  const cdp = await ctx.newCDPSession(page);
  const at = (await page.locator('.term').boundingBox())!;
  const drag = async (by: number) => {
    const [x, y] = [at.x + 150, at.y + (by > 0 ? 8 : 100)];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (by * i) / 8 }] });
    await page.waitForTimeout(120); // held at its end: no flick
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  sent.length = 0;
  for (let i = 0; i < 6 && !(await inSight(page)).some((l) => l.includes('Bash command')); i++) await drag(48);
  assert.ok((await inSight(page)).some((l) => l.includes('Bash command')), `its beginning: ${(await inSight(page)).join(' | ')}`);
  assert.deepEqual(sent, [], 'none of it was a scroll for the host');
  for (let i = 0; i < 12 && !sent.length; i++) await drag(90);
  assert.ok(sent.length && sent.every((s) => s.t === 's' && s.n! > 0), `the rest is for the host, to scroll back: ${JSON.stringify(sent)}`);
  await ctx.close();
});

test('a real change of its room does reach the host, with the card there', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, told } = await open('resized', 1280, 800, 14, {});
  asks('resized');
  await page.locator('.ask-banner').waitFor();
  const rows = await rowsOf('resized');
  told.length = 0;
  await page.setViewportSize({ width: 1280, height: 700 });
  await until(async () => (await rowsOf('resized')) < rows, 5000, 'fewer rows');
  assert.ok(told.length > 0);
  assert.deepEqual((await cards(page, 2000)).map((c) => c.split(',')[0]), ['Yes']);
  assert.ok((await inSight(page)).some((l) => l.includes('2. No')), 'its last words over the card');
  await ctx.close();
});

test('a phone and a desktop on one session: neither card changes the window under the other', { skip, timeout: 60_000 }, async () => {
  const desk = await open('shared', 1280, 724, 14, {});
  const phone = await open('shared', 390, 676, 12, PHONE);
  const rows = await rowsOf('shared');
  desk.told.length = phone.told.length = 0;
  asks('shared');
  await Promise.all([desk, phone].map(({ page }) => page.locator('.ask-banner').waitFor()));
  const [a, b] = await Promise.all([desk, phone].map(({ page }) => cards(page, 6000)));
  assert.deepEqual({ desk: a.map((c) => c.split(',')[0]), phone: b.map((c) => c.split(',')[0]), told: [...desk.told, ...phone.told], rows: await rowsOf('shared') }, { desk: ['Yes'], phone: ['Yes'], told: [], rows });
  await desk.ctx.close();
  await phone.ctx.close();
});

for (const [name, width, height, font, options] of [['low', 1280, 400, 14, {}], ['on its side', 844, 390, 12, PHONE]] as [string, number, number, number, BrowserContextOptions][])
  test(`${name}: every answer, the command's first line and the terminal's last rows are in sight together`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open(name, width, height, font, options);
    asks(name);
    await page.locator('.ask-banner').waitFor();
    await page.waitForTimeout(800);
    const at = await page.evaluate(() => {
      const box = (e: Element) => { const { top, bottom } = e.getBoundingClientRect(); return { top: Math.round(top), bottom: Math.round(bottom) }; };
      const command = document.querySelector('.ask-command')!;
      return { room: box(document.querySelector('.term-wrap')!), foot: box(document.querySelector('.term-foot')!), command: { ...box(command), line: parseFloat(getComputedStyle(command).lineHeight) }, answers: [...document.querySelectorAll('.ask-banner :is(.ask-option, .actions .btn)')].map(box) };
    });
    assert.ok(at.foot.top - at.room.top >= 35, `the terminal's: ${JSON.stringify(at)}`);
    assert.ok(at.command.top >= at.foot.top - 1 && at.command.top + at.command.line <= at.foot.bottom, `the command's first line: ${JSON.stringify(at)}`);
    assert.ok(at.answers.length && at.answers.every((a) => a.top >= at.foot.top && a.bottom <= at.foot.bottom), `the answers: ${JSON.stringify(at)}`);
    await ctx.close();
  });

/** At every height a Yes in sight has the command's first line in sight too, and what says there's more of it where it's cut. */
for (const [name, width, options] of [['lower', 1280, {}], ['over the keys', 390, PHONE]] as [string, number, BrowserContextOptions][])
  test(`${name}: with no room for all of a card, a Yes never stands beside a command that's out of sight or cut without a word`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open(name, width, 760, 14, options);
    // The host sees all of it throughout, so the Yes stays.
    ah.tmux('set-option', '-w', '-t', (await windows()).find((w) => w.name === files.get(name)![1])!.id, 'window-size', 'manual');
    asks(name);
    await page.locator('.ask-banner .ask-option').first().waitFor();
    const wrong: string[] = [];
    let beside = 0;
    const heights = Array.from({ length: 16 }, (_, i) => 520 - i * 20);
    for (const height of [...heights, ...heights.toReversed()]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(130);
      const at = await page.evaluate(() => {
        /** How much of it is in sight, from its top; none where its top isn't. */
        const seen = (e: Element | null) => {
          if (!e) return 0;
          const { top, bottom } = e.getBoundingClientRect();
          let [from, to] = [top, Math.min(bottom, document.querySelector('.keybar')?.getBoundingClientRect().top ?? innerHeight)];
          for (let p = e.parentElement; p; p = p.parentElement) if (getComputedStyle(p).overflowY !== 'visible') { const b = p.getBoundingClientRect(); [from, to] = [Math.max(from, b.top), Math.min(to, b.bottom)]; }
          return from > top + 1 ? Math.min(0, to - from) : to - from;
        };
        const command = document.querySelector<HTMLElement>('.ask-command')!;
        const yes = document.querySelector('.ask-banner .ask-option');
        return { yes: seen(yes) > 4, line: seen(command) >= parseFloat(getComputedStyle(command).lineHeight) - 1, cut: command.scrollHeight > command.clientHeight + 1, says: seen(document.querySelector('.ask-banner .ask-all')) >= 20 };
      });
      if (at.yes && at.cut) beside++;
      if (at.yes && (!at.line || (at.cut && !at.says))) wrong.push(`${height} px: ${JSON.stringify(at)}`);
    }
    assert.ok(beside > 4, `a Yes beside a cut command at ${beside} heights: enough to tell by`);
    assert.deepEqual(wrong, []);
    await ctx.close();
  });
