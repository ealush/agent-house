// A request's card lies over the terminal's lower part and never changes the size the host is told. The host reads the
// request off that window: a card that took rows from it lost its own Yes, gave the rows back, had its Yes again, every
// second and a half without end. Real page → disposable host → a stand-in agent that draws the rows that fit, again
// whenever its window takes another size, as a full-screen agent does. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, firefox, webkit, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { ASKS, olderHost } from './asks.ts';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { chrome } from './reviewHost.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const PHONE: BrowserContextOptions = { ...devices['iPhone 13'] };
const ENGINES = [['Chromium', chromium, chrome], ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()], ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()]] as const;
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
/** Scrolled to its answers in a low window when the next request comes: the reviewer's sizes. */
const ANOTHER: [string, number, number, BrowserContextOptions][] = [['another on its side', 844, 390, PHONE], ['another on a phone', 390, 370, PHONE], ['another on a desktop', 1280, 340, {}]];
/** Another session needs you, or three do, while a low phone shows a request. */
const NOTICED: [string, number, number, number][] = [['noticed on its side', 844, 390, 1], ['noticed on a phone', 390, 440, 1], ['noticed on a low phone', 390, 370, 1], ['noticed by three', 844, 390, 3], ['noticed by three on a phone', 390, 440, 3]];
/** Longer than the terminal: its beginning is out of the host's sight. */
const CUT: [string, number, number, BrowserContextOptions][] = [['cut on a desktop', 1280, 720, {}], ['cut in a low window', 1280, 420, {}], ['cut on a phone', 390, 676, PHONE], ['cut on its side', 844, 390, PHONE]];
/** Where the card leaves few rows of the terminal it says to read: it can be put aside there. */
const FOLDS: [string, number, number, BrowserContextOptions][] = [['cut and folded on a phone', 375, 480, PHONE], ['cut and folded on its side', 844, 390, PHONE], ['cut and folded on a desktop', 1280, 420, {}], ['cut and folded in Firefox', 1280, 420, {}], ['cut and folded in WebKit', 1280, 420, {}]];
/** The window changes as the request is drawn: until it's drawn anew the host sees no beginning, and says that part may be missing. */
const NOTES: [string, number, number, BrowserContextOptions][] = [['noted on its side', 844, 460, PHONE], ['noted low on its side', 844, 390, PHONE], ['noted on a phone', 390, 676, PHONE], ['noted on a desktop', 1280, 720, {}], ['noted in a low window', 1280, 420, {}]];
const others = (name: string, n: number) => Array.from({ length: n }, (_, i) => `${name}, from ${i + 1}`);
/** The same, for what comes after: every height, the next request, the card put aside. */
const NOTED_ON: [string, number, BrowserContextOptions][] = [['noted at any height on its side', 844, PHONE], ['noted at any height on a phone', 390, PHONE], ['noted at any height on a desktop', 1280, {}]];
const MORE = [...NOTES.flatMap(([name]) => [name, `${name}, late`]), 'low, letters larger', ...NOTED_ON.map(([name]) => name), 'noted, then the next', 'noted, then folded', 'noted and back', ...CUT.map(([name]) => name), ...FOLDS.map(([name]) => name), 'folded anywhere', 'folded without room', 'folded by key, a plain Approve', ...ENGINES.map(([name]) => `cut, by key in ${name}`), ...ENGINES.flatMap(([name]) => ['bar', 'Answer'].map((on) => `over, on ${on} in ${name}`)), 'folded on a tablet', ...ENGINES.map(([name]) => `words in ${name}`), ...[900, 1280, 1600].flatMap((wide) => ['', ' and 1', ' and 2', ' and 3'].map((n) => `beside ${wide}${n}`)), 'tapped in Chromium', 'tapped in WebKit', 'scrolled', 'touched', 'resized', 'shared', 'low', 'large', 'next', 'typed', 'opened', 'moved', 'moved by a finger', 'moved on a narrow phone', 'chord', ...ANOTHER.map(([name]) => name), ...ENGINES.map(([name]) => `covered in ${name}`), ...NOTICED.flatMap(([name, , , n]) => [name, ...others(name, n)])];
const YES = ' ❯ 1. Yes';
const ANSWERS: Record<number, string[]> = {
  2: [YES, '   2. No'],
  3: [YES, "   2. Yes, and don't ask again for ./keys/rotate.sh", '   3. No, and tell Claude what to do differently (esc)'],
  4: [YES, '   2. Yes, allow all edits during this session', "   3. Yes, and don't ask again for ./keys/rotate.sh", '   4. No, and tell Claude what to do differently (esc)'],
};
/** Every height, for a request of each kind with two, three and four answers. */
const SWEEPS: [string, number, BrowserContextOptions][] = [['desktop', 1280, {}], ['phone', 390, PHONE], ['phone on its side', 844, PHONE]];
const KINDS = [2, 3, 4].flatMap((answers) => (['Bash', 'edit'] as const).map((kind) => ({ kind, answers })));
const command = (lines: number, answers = 2) => [' Bash command', ...Array.from({ length: lines }, (_, n) => `   ./keys/rotate.sh --step ${n + 1}`), '   Rotate the keys', ' Do you want to proceed?', ...ANSWERS[answers]].join('\n');
const edit = (lines: number, answers: number) => [' Edit file', ' src/app.tsx', '╌'.repeat(118), ...Array.from({ length: lines }, (_, n) => ` ${n + 1} +  const a${n} = ${n};`), '╌'.repeat(118), ' Do you want to make this edit to app.tsx?', ...ANSWERS[answers]].join('\n');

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
file=$1; draw; while [ ! -e "$file.go" ]; do nap 0.1; done; draw
while true; do IFS= read -rsn1 -t 0.2 key; heard=$?; [ $heard -eq 0 ] && { printf %s "$key" > "$file.got"; break; }; [ $heard -le 128 ] && exit; [ -e "$file.next" ] && { mv "$file.next" "$file"; draw; }; nap 0.01; [ -n "$resized" ] && [ ! -e "$file.hold" ] && { resized=; [ "$(stty size)" = "$size" ] || draw; }; done
while true; do nap 1; done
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
  const all: [string, string][] = [
    ...CASES.map(([name, , , needs]): [string, string] => [name, command(needs - 6)]),
    ...MORE.map((name): [string, string] => [name, command(name.startsWith('cut') ? 70 : 8, /moved|another|noted/.test(name) ? 4 : name.startsWith('cut') ? 3 : 2)]),
    ...SWEEPS.flatMap(([size]) => KINDS.map(({ kind, answers }): [string, string] => [`${size} ${kind} ${answers}`, kind === 'edit' ? edit(8, answers) : command(8, answers)])),
  ];
  for (const [i, [name, words]] of all.entries()) {
    const file = join(scratch, `ask-${i}`);
    files.set(name, [file, `asks-${i}`]);
    writeFileSync(file, words);
  }
  // Without the terminal's font on this computer, as most devices are: the page's own comes a moment after the terminal has opened, and
  // its rows are higher than the stand-in's.
  const fonts = join(scratch, 'fonts.conf');
  writeFileSync(fonts, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig><include ignore_missing="yes">/etc/fonts/fonts.conf</include><selectfont><rejectfont><glob>*JetBrains*</glob></rejectfont></selectfont>
<match target="pattern"><test name="family"><string>monospace</string></test><edit name="family" mode="assign" binding="strong"><string>Liberation Mono</string></edit></match></fontconfig>`);
  browser = await chromium.launch({ executablePath: chrome, env: { ...process.env, FONTCONFIG_FILE: fonts } });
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

/**
 * The host sees all of it from here on, whatever size the page takes. The window gets another width by that, and its terminal hears of
 * it a moment later: a request drawn in between has its rule at the old width, and the host rightly says that part may be missing,
 * until it's drawn anew. That note coming and going isn't what these rows test, so they ask once the terminal has its real size.
 */
async function steady(name: string) {
  const id = (await windows()).find((w) => w.name === files.get(name)![1])!.id;
  ah.tmux('set-option', '-w', '-t', id, 'window-size', 'manual');
  const [tty, size] = ah.tmux('display-message', '-p', '-t', id, '#{pane_tty} #{pane_height} #{pane_width}').trim().split(/ (.*)/) as [string, string];
  await until(() => execFileSync('stty', ['-F', tty, 'size'], { encoding: 'utf8' }).trim() === size, 5000, 'the terminal has its window’s size');
}

/** The agents of a row, and the others it speaks of (`others`), each in a window of its own: opened as the row begins, not for every row at once. */
async function stand(name: string) {
  const there = new Set((await windows()).map((w) => w.name));
  const mine = [...files].filter(([of]) => of === name || of.startsWith(`${name}, from `) || of.startsWith(`${name} and `)).map(([, at]) => at);
  for (const [file, window] of mine.filter(([, window]) => !there.has(window))) {
    const id = ah.tmux('new-window', '-d', '-P', '-F', '#{window_id}', '-t', 'it', '-n', window, `claude ${file}`).trim();
    // Of one size whoever looks at the session by then.
    ah.tmux('resize-window', '-t', id, '-x', '120', '-y', '60', ';', 'set-option', '-w', '-u', '-t', id, 'window-size');
  }
  await until(async () => { const now = (await windows()).map((w) => w.name); return mine.every(([, window]) => now.includes(window)); }, 30_000, 'its agents are there');
}

/** Its terminal, attached and at rest; `told`: every size sent to the host, `sent`: everything else. */
async function open(name: string, width: number, height: number, font: number, options: BrowserContextOptions, on = browser, first?: (page: Page) => Promise<unknown>) {
  await stand(name);
  const uid = (await windows()).find((w) => w.name === files.get(name)![1])!.uid;
  const ctx = await on.newContext({ ...options, viewport: { width, height } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  await first?.(page);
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

/** The words of the terminal in sight: under its room's top edge and over the card (what of it has scrolled out of its own frame covers nothing), whole rows only. */
const inSight = (page: Page) => page.evaluate(() => {
  const at = (s: string) => document.querySelector(s)!.getBoundingClientRect().top;
  const [top, foot] = [at('.term'), Math.max(at('.term-foot'), at('.ask-folded, .ask-banner'))];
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
  // The size it told as it came has arrived: come late, that one takes rows away too, before the page has said its new one.
  await until(async () => (await rowsOf('resized')) === (await page.locator('.xterm-rows > div').count()), 15_000, 'the window has the page’s own size');
  const rows = await rowsOf('resized');
  told.length = 0;
  await page.setViewportSize({ width: 1280, height: 700 });
  await until(() => told.length > 0, 5000, 'the page tells its new size');
  await until(async () => (await rowsOf('resized')) < rows, 5000, 'fewer rows');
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

test("a phone's smaller window doesn't raise a desktop's terminal by the dots tmux fills it up with", { skip, timeout: 60_000 }, async () => {
  const desk = await open('large', 1280, 900, 14, {});
  const phone = await open('large', 390, 676, 12, PHONE);
  asks('large');
  await Promise.all([desk, phone].map(({ page }) => page.locator('.ask-banner').waitFor()));
  await phone.page.setViewportSize({ width: 390, height: 370 });
  await until(async () => (await rowsOf('large')) < 20, 5000, "the phone's size");
  await desk.page.waitForTimeout(500);
  assert.ok((await inSight(desk.page)).some((l) => l.includes('2. No')), `its words, not ${JSON.stringify((await inSight(desk.page)).slice(0, 3))}`);
  await desk.ctx.close();
  await phone.ctx.close();
});

/** Scrolled up to its beginning, with the last words out of sight under the card. */
async function scrolledUp(name: string) {
  const at = await open(name, 1280, 600, 14, {});
  asks(name);
  await at.page.locator('.ask-banner').waitFor();
  await at.page.waitForTimeout(600);
  const box = (await at.page.locator('.term').boundingBox())!;
  await at.page.mouse.move(box.x + 200, box.y + 60);
  // Only as far as the page has it hidden: past that the wheel is tmux's, back through its history.
  for (let i = 0; i < 40 && (await inSight(at.page)).some((l) => l.includes('2. No')); i++) await at.page.mouse.wheel(0, -20);
  await at.page.waitForTimeout(200);
  assert.ok(!(await inSight(at.page)).some((l) => l.includes('2. No')), 'scrolled up, or this shows nothing');
  return at;
}

test("the next request's last words stand over its card, wherever you had scrolled to", { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await scrolledUp('next');
  writeFileSync(`${files.get('next')![0]}.next`, command(8).replaceAll('rotate', 'publish'));
  await page.locator('.ask-banner', { hasText: 'publish' }).waitFor();
  await page.waitForTimeout(500);
  assert.ok((await inSight(page)).some((l) => l.includes('2. No')), (await inSight(page)).join(' | '));
  await ctx.close();
});

test('typing brings the last words back over the card', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await scrolledUp('typed');
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(150);
  assert.ok((await inSight(page)).some((l) => l.includes('2. No')), (await inSight(page)).join(' | '));
  await ctx.close();
});

/** What of the card is in sight: under its own edge, over the keys, and not behind what it asks. */
const card = (page: Page) => page.evaluate(() => {
  const foot = document.querySelector<HTMLElement>('.term-foot')!;
  const said = document.querySelector<HTMLElement>('.ask-command')!;
  const line = parseFloat(getComputedStyle(said).lineHeight);
  const answers = [...document.querySelectorAll<HTMLElement>('.ask-banner .ask-option')];
  const seen = (e: Element) => {
    let { top, bottom } = e.getBoundingClientRect();
    bottom = Math.min(bottom, document.querySelector('.keybar')?.getBoundingClientRect().top ?? innerHeight);
    for (let p = e.parentElement; p; p = p.parentElement) if (getComputedStyle(p).overflowY !== 'visible') { const b = p.getBoundingClientRect(); [top, bottom] = [Math.max(top, b.top), Math.min(bottom, b.bottom)]; }
    return { top, bottom, high: bottom - top };
  };
  const start = foot.scrollTop;
  const max = foot.scrollHeight - foot.clientHeight;
  const reached = new Set<number>();
  const wrong: string[] = [];
  let yes = 0;
  // As it opens, then wherever it can be scrolled to.
  for (const at of [start, ...Array.from({ length: Math.ceil(max / 6) + 1 }, (_, i) => Math.min(max, i * 6))]) {
    foot.scrollTop = at;
    const under = document.querySelector('.ask-summary')!.getBoundingClientRect().bottom;
    const high = (o: Element) => { const { top, bottom } = seen(o); return bottom - Math.max(top, under); };
    answers.forEach((o, i) => high(o) >= o.offsetHeight - 1 && reached.add(i));
    if (foot.classList.contains('no-room') || !answers.some((o) => /Yes/.test(o.innerText) && high(o) > 3)) continue;
    yes++;
    const [all, words] = [document.querySelector('.ask-banner .ask-all'), said.getBoundingClientRect()];
    if (seen(said).top > words.top + 1 || seen(said).bottom < words.top + line - 1) wrong.push(`at ${at} its beginning is out of sight`);
    if (said.scrollHeight > said.clientHeight + 1 && !said.classList.contains('open') && (!all || seen(all).high < 20)) wrong.push(`at ${at} it's cut without a word`);
  }
  foot.scrollTop = start;
  return { none: foot.classList.contains('no-room'), says: seen(document.querySelector('.no-room-words')!).high > 10, yes, wrong: wrong.slice(0, 2), reached: reached.size, answers: answers.length, lines: said.clientHeight / line, free: foot.getBoundingClientRect().top - document.querySelector('.term')!.getBoundingClientRect().top };
});

/** The card at each of ten frames, when it isn't the same at all of them. */
const restless = (page: Page) => page.evaluate(() => new Promise<string[]>((done) => {
  const seen: string[] = [];
  const look = () => {
    const foot = document.querySelector<HTMLElement>('.term-foot')!;
    seen.push(JSON.stringify([foot.getBoundingClientRect().top, foot.scrollTop, document.querySelector('.ask-option')!.getBoundingClientRect().top, foot.parentElement!.style.cssText]));
    if (seen.length < 10) requestAnimationFrame(look);
    else done([...new Set(seen)].slice(0, 3));
  };
  requestAnimationFrame(look);
}).then((seen) => (seen.length > 1 ? seen : [])));

for (const [size, width, options] of SWEEPS)
  test(`${size}: at any height, wherever its card is scrolled to, a Yes has the beginning of what it's for over it`, { skip, timeout: 90_000 }, async () => {
    const wrong: string[] = [];
    let yes = 0;
    await Promise.all(KINDS.map(async ({ kind, answers }) => {
      const name = `${size} ${kind} ${answers}`;
      const { ctx, page } = await open(name, width, 760, 14, options);
      // The host sees all of it throughout: only the card can take its Yes away.
      await steady(name);
      asks(name);
      await page.locator('.ask-banner .ask-option').first().waitFor();
      const heights = [760, 520, 460, 430, 400, 390, 370, 340, 320, 300, 280, 260, 220];
      for (const height of [...heights, ...heights.toReversed()]) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(150);
        const moves = await restless(page);
        if (moves.length) wrong.push(`${name}, ${height} px: it doesn't stand still: ${moves.join(' ')}`);
        const at = await card(page);
        if (at.yes) yes++;
        // Nothing lies over it: its answers are there to press, also at the end of the card.
        for (const end of at.none ? [] : height === 390 || height === 340 ? [false, true] : [false]) {
          const began = await page.locator('.term-foot').evaluate((e, end) => { const was = e.scrollTop; if (end) e.scrollTop = e.scrollHeight; return was; }, end);
          if (end) await page.waitForTimeout(200);
          await page.waitForFunction(() => !document.querySelector('.term-foot.unseen'), undefined, { timeout: 2000 }).catch(() => wrong.push(`${name}, ${height} px: its answers take no press${end ? ' at its end' : ''}`));
          await page.locator('.term-foot').evaluate((e, was) => { e.scrollTop = was; }, began);
        }
        if (at.wrong.length || (at.none ? !at.says || height > 380 : at.reached < at.answers)) wrong.push(`${name}, ${height} px: ${JSON.stringify(at)}`);
      }
      await ctx.close();
    }));
    assert.deepEqual(wrong, []);
    assert.ok(yes > 80, `a Yes at ${yes} heights`);
  });

test("the terminal's last two rows stand over the card in a low window, also with large text", { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open('low', 1280, 440, 14, {});
  asks('low');
  await page.locator('.ask-banner').waitFor();
  for (const font of [14, 22]) {
    await page.evaluate((size) => localStorage.setItem('ah.termFont', String(size)), font);
    if (font > 14) await page.reload();
    await page.locator('.ask-banner').waitFor();
    await page.waitForTimeout(1000);
    const rows = await inSight(page);
    assert.ok(rows.length >= 2 && rows.at(-1)!.includes('2. No'), `at ${font} px: ${JSON.stringify(rows)}`);
  }
  await ctx.close();
});

test("the terminal's last two rows stand over the card, also once two fingers made them larger", { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open('low, letters larger', 390, 600, 12, PHONE);
  asks('low, letters larger');
  await page.locator('.ask-banner').waitFor();
  await page.waitForTimeout(700);
  const height = () => page.locator('.xterm-rows > div').first().evaluate((e) => e.getBoundingClientRect().height);
  const before = await height();
  const first = await inSight(page);
  assert.ok(first.length >= 2 && first.at(-1)!.includes('2. No'), `to begin with: ${JSON.stringify(first)}`);
  const at = (await page.locator('.term').boundingBox())!;
  const cdp = await ctx.newCDPSession(page);
  const fingers = (apart: number) => [-1, 1].map((side, id) => ({ x: at.x + at.width / 2 + side * apart, y: at.y + 20, id }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(60) });
  for (let apart = 65; apart <= 110; apart += 5) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(apart) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await until(async () => (await height()) > before * 1.4, 10_000, 'its rows are higher');
  await page.waitForTimeout(1000);
  const { wrong, reached, answers } = await card(page);
  assert.deepEqual([wrong, reached], [[], answers], 'every answer is on the card, within reach');
  const rows = await inSight(page);
  assert.ok(rows.length >= 2 && rows.at(-1)!.includes('2. No'), `rows of ${before} px, then ${await height()}: ${JSON.stringify(rows)}`);
  await ctx.close();
});

test('"Show all" in a low window shows more, and the answers are still a scroll away', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open('opened', 1280, 420, 14, {});
  asks('opened');
  const all = page.locator('.ask-banner .ask-all');
  await all.waitFor();
  await page.waitForTimeout(700);
  const before = await card(page);
  await all.click();
  await page.waitForTimeout(400);
  const after = await card(page);
  assert.ok(after.lines >= before.lines + 4, `${before.lines} lines, then ${after.lines}`);
  assert.deepEqual([after.wrong, after.reached], [[], after.answers]);
  await ctx.close();
});

for (const [name, width, height, options] of [['moved', 1280, 340, {}], ['moved by a finger', 844, 390, PHONE], ['moved on a narrow phone', 390, 370, PHONE]] as [string, number, number, BrowserContextOptions][])
  test(`${name === 'moved' ? 'a wheel' : 'a finger'} on an answer at ${width}x${height} moves the card, which says there's more, and answers nothing`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open(name, width, 760, 14, options);
    await steady(name);
    asks(name);
    await page.locator('.ask-banner .ask-option').first().waitFor();
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(800);
    const last = page.locator('.ask-banner .ask-option').last();
    const more = () => page.locator('.term-foot').evaluate((e) => e.matches('.more-below') && getComputedStyle(e, '::after').opacity === '1');
    assert.ok(await more(), 'a sign of the answers below');
    const at = (await page.locator('.ask-banner .ask-option').first().boundingBox())!;
    const [x, y] = [at.x + 60, at.y + 20];
    if (name === 'moved') {
      await page.mouse.move(x, y);
      for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 40);
    } else {
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let i = 1; i <= 18; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 10 }] });
        await page.waitForTimeout(16);
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    await page.waitForTimeout(400);
    const edge = await page.locator('.term-foot').evaluate((e) => e.getBoundingClientRect().bottom);
    const box = (await last.boundingBox())!;
    assert.ok(box.y + box.height <= edge + 1, `the last answer ends at ${box.y + box.height}, the card's room at ${edge}`);
    assert.ok(!(await more()), 'at its end no sign of more');
    assert.ok(!existsSync(`${files.get(name)![0]}.got`), 'the agent heard nothing');
    await ctx.close();
  });

test("the key that approves does nothing where the card has no room for what it asks", { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open('chord', 1280, 760, 14, {});
  await steady('chord');
  asks('chord');
  await page.locator('.ask-banner .ask-option').first().waitFor();
  await page.setViewportSize({ width: 1280, height: 170 });
  await page.locator('.no-room-words').waitFor();
  await page.waitForTimeout(1500); // past every pause a fresh request asks for
  await page.keyboard.press('Control+Alt+Enter');
  await page.waitForTimeout(1200);
  assert.ok(!existsSync(`${files.get('chord')![0]}.got`), 'the agent heard nothing');
  await page.setViewportSize({ width: 1280, height: 760 });
  await page.waitForTimeout(800);
  await page.keyboard.press('Control+Alt+Enter');
  await until(async () => existsSync(`${files.get('chord')![0]}.got`), 5000, 'with room for it, it approves');
  await ctx.close();
});

for (const [name, width, height, options] of ANOTHER)
  test(`${name}: with the card scrolled to its answers the next request still starts at its beginning, its Yes under its command`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open(name, width, 760, 14, options);
    await steady(name);
    asks(name);
    await page.locator('.ask-banner .ask-option').first().waitFor();
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(800);
    const foot = page.locator('.term-foot');
    for (const [i, program] of ['publish', 'revoke', 'expire'].entries()) {
      const began = await foot.evaluate((e) => e.scrollTop);
      if (i === 1) await page.locator('.ask-banner .ask-all').click();
      await foot.evaluate((e) => { e.scrollTop = e.scrollHeight; });
      await page.waitForTimeout(200);
      assert.ok((await foot.evaluate((e) => e.scrollTop)) > began + 5, 'scrolled, or this shows nothing');
      writeFileSync(`${files.get(name)![0]}.next`, command(8, 4).replaceAll('rotate', program));
      await page.locator('.ask-command', { hasText: program }).waitFor();
      await page.waitForTimeout(400);
      const at = await page.evaluate(() => {
        const [foot, said, yes] = ['.term-foot', '.ask-command', '.ask-banner .ask-option'].map((q) => document.querySelector<HTMLElement>(q)!.getBoundingClientRect());
        return { scrolled: document.querySelector('.term-foot')!.scrollTop, said: said.top - foot.top, yes: yes.top - said.bottom, below: foot.bottom - yes.bottom, open: !!document.querySelector('.ask-command.open') };
      });
      assert.ok(at.said >= 0 && at.yes >= 0 && at.below >= 0 && !at.open && Math.abs(at.scrolled - began) <= 1, `${program}: ${JSON.stringify(at)}, the first began at ${began}`);
      const seen = await card(page);
      assert.deepEqual([seen.none, seen.wrong, seen.reached], [false, [], 4]);
    }
    await ctx.close();
  });

for (const [name, width, height, n] of NOTICED)
  test(`${name}: at ${width}x${height} what the card asks is in sight, and so is a Yes under it`, { skip, timeout: 60_000 }, async () => {
    // The host sees all of it, however low the page.
    const { ctx, page } = await open(name, width, 760, 12, PHONE);
    await steady(name);
    asks(name);
    await page.locator('.ask-banner .ask-option').first().waitFor();
    await page.setViewportSize({ width, height });
    await page.locator('.ask-banner .ask-command').waitFor();
    for (const other of others(name, n)) asks(other);
    await page.waitForFunction((n) => document.querySelectorAll('.nudge').length === n, n);
    await page.waitForTimeout(700);
    const lies = (stack: string) => page.evaluate((stack) => {
      const at = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      const [notice, card, said, yes] = [at(stack), at('.term-foot'), at('.ask-banner .ask-command'), at('.ask-banner .ask-option')];
      const over = (r: DOMRect) => Array.from({ length: Math.ceil(r.height) }, (_, i) => document.elementFromPoint(r.left + r.width / 2, r.top + i)).filter((e) => !e?.closest('.ask-banner')).length;
      return { over: over(said), yes: over(yes), whole: notice.top >= 0, places: `${stack} ${notice.top}-${notice.bottom}, card ${card.top}-${card.bottom}, command ${said.top}-${said.bottom}` };
    }, stack);
    const seen = [await lies('.nudge-stack')];
    // A word of ah's own as well, one line and two.
    for (const word of ['Copied the link', "Couldn't copy the link: this browser keeps the clipboard to itself"]) {
      await page.evaluate((word) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: word })), word);
      await page.locator('.toast', { hasText: word }).waitFor();
      await page.waitForTimeout(700);
      seen.push(await lies('.toast-stack'));
      await page.waitForFunction(() => !document.querySelector('.toast'), undefined, { timeout: 12_000 });
    }
    assert.deepEqual(seen.filter((s) => s.over || s.yes || !s.whole), [], seen.map((s) => s.places).join('; '));
    await ctx.close();
  });

// Whatever that is: no list of names, but what's on top where the command is read.
for (const [engine, type, path] of ENGINES)
  test(`${engine}: with anything over what the card asks, no press and no key answers it, nor the press that takes it away`, { skip: skip || (path && existsSync(path) ? false : `no ${engine}`), timeout: 90_000 }, async (t) => {
    const own = engine === 'Chromium' ? null : await type.launch({ executablePath: path });
    t.after(() => own?.close());
    const name = `covered in ${engine}`;
    const { ctx, page } = await open(name, 1280, 700, 14, {}, own ?? browser);
    asks(name);
    const yes = page.locator('.ask-banner .ask-option').first();
    await yes.waitFor();
    await page.waitForTimeout(1200);
    const heard = async (what: string) => {
      await page.waitForTimeout(700);
      assert.equal(existsSync(`${files.get(name)![0]}.got`), false, what);
    };
    const at = (await yes.boundingBox())!;
    const press = () => page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    const faded = () => yes.evaluate((e) => getComputedStyle(e).opacity !== '1');
    assert.equal(await faded(), false);
    /** Over the command's second line alone, or over all of it; `goes` with the next press, as a menu does. */
    const cover = (all: boolean, goes = false) => page.evaluate(([all, goes]) => {
      const said = document.querySelector('.ask-command')!.getBoundingClientRect();
      const line = parseFloat(getComputedStyle(document.querySelector('.ask-command')!).lineHeight);
      const over = document.body.appendChild(document.createElement('aside'));
      over.id = 'over';
      over.style.cssText = `position:fixed;z-index:9999;background:#888;left:${said.left}px;width:${all ? said.width : 60}px;top:${said.top + (all ? 0 : line)}px;height:${all ? said.height : line}px`;
      if (goes) window.addEventListener('pointerdown', () => over.remove(), { capture: true, once: true });
    }, [all, goes] as const);
    const uncover = () => page.evaluate(() => document.getElementById('over')?.remove());
    for (const all of [true, false]) {
      await cover(all);
      await press();
      await heard('a press at once');
      assert.equal(await faded(), true, 'and it looks so');
      await press();
      await heard('a press');
      await page.locator('.ask-panel').evaluate((e: HTMLElement) => e.focus());
      await page.keyboard.press('1');
      await heard('its digit');
      await yes.evaluate((e: HTMLElement) => e.focus());
      await page.keyboard.press('Enter');
      await page.keyboard.press('Space');
      await heard('Enter and Space on it');
      await page.keyboard.press('Control+Alt+Enter');
      await heard('the key that approves');
      await uncover();
      await press();
      await heard('a press as it goes');
      assert.equal(await faded(), false, 'and it looks itself again');
    }
    await cover(true, true);
    await page.waitForTimeout(400);
    await press();
    await heard('the press that takes it away');
    await until(async () => !(await faded()), 5000, 'it looks itself again');
    await press();
    await until(() => existsSync(`${files.get(name)![0]}.got`), 5000, 'with nothing over it one press answers');
    await ctx.close();
  });

const placesOf = (page: Page) => page.evaluate(() => JSON.stringify([...document.querySelectorAll('.ask-banner .ask-option')].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; })));

/**
 * Its request with the note that part may be missing, and `drawnAnew`: the agent draws it at the window's new width, and the host sees
 * all of it. `late`: the request stands whole first, and `narrowed` brings the note.
 */
async function noted(name: string, width: number, height: number, options: BrowserContextOptions, late = false) {
  const { ctx, page } = await open(name, width, height, 14, options);
  await steady(name);
  const file = files.get(name)![0];
  const id = (await windows()).find((w) => w.name === files.get(name)![1])!.id;
  const note = page.locator('.ask-banner .ask-cut');
  const narrowed = async () => {
    // It draws nothing anew while this is there: the moment between the window's new width and the agent's next drawing.
    writeFileSync(`${file}.hold`, '');
    ah.tmux('resize-window', '-t', id, '-x', '118', '-y', '60');
    await note.waitFor();
  };
  const drawnAnew = async () => {
    rmSync(`${file}.hold`);
    await note.waitFor({ state: 'hidden' });
  };
  if (!late) writeFileSync(`${file}.hold`, '');
  asks(name);
  await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('Do you want to proceed?'), 5000, 'it is drawn');
  if (!late) await narrowed();
  await page.locator('.ask-banner .ask-option').first().waitFor();
  await page.waitForTimeout(1000);
  assert.equal(await note.count(), late ? 0 : 1);
  return { ctx, page, file, note, narrowed, drawnAnew };
}

for (const [name, width, height, options] of NOTES)
  for (const late of [false, true])
    test(`${name}: the note that part may be missing ${late ? 'comes late' : 'goes'}, no answer moves, and a press on one is that one`, { skip, timeout: 60_000 }, async () => {
      const { ctx, page, file, narrowed, drawnAnew } = await noted(late ? `${name}, late` : name, width, height, options, late);
      const before = await placesOf(page);
      const rows = JSON.parse(before) as [number, number][];
      const x = (await page.locator('.ask-banner .ask-option').first().boundingBox())!.x + 40;
      // Every place they're painted at from here on: an IntersectionObserver reads each frame as the page has corrected it, a frame's
      // own callback before that.
      await page.evaluate(() => {
        const w = window as unknown as { places: string[] };
        w.places = [];
        const look = () => {
          const painted = new IntersectionObserver((seen) => {
            painted.disconnect();
            const at = JSON.stringify(seen.map((e) => [Math.round(e.boundingClientRect.top), Math.round(e.boundingClientRect.bottom)]).sort((a, b) => a[0] - b[0]));
            if (w.places.at(-1) !== at) w.places.push(at);
          });
          for (const one of document.querySelectorAll('.ask-banner .ask-option')) painted.observe(one);
          requestAnimationFrame(look);
        };
        look();
      });
      await (late ? narrowed() : drawnAnew());
      // Longer than a press that was under way is held back.
      await page.waitForTimeout(600);
      const places = await page.evaluate(() => (window as unknown as { places: string[] }).places);
      // What a finger finds where each one was: the same one, or none (the note, or what it asks, may lie over it).
      const found = await page.evaluate(({ rows, x }) => rows.map(([top, bottom]) => { const on = document.elementFromPoint(x, (top + bottom) / 2)?.closest('.ask-option'); return on ? [...document.querySelectorAll('.ask-banner .ask-option')].indexOf(on) + 1 : 0; }), { rows, x });
      assert.deepEqual(found.filter((n, i) => n && n !== i + 1), [], `each in its place: ${found}`);
      const seen = await card(page);
      assert.deepEqual(seen.wrong, [], 'what it asks stands over a Yes');
      const pressed = late ? found.findLastIndex(Boolean) : found.findIndex(Boolean);
      const [top, bottom] = rows[pressed];
      await (options.hasTouch ? page.touchscreen.tap(x, (top + bottom) / 2) : page.mouse.click(x, (top + bottom) / 2));
      await until(() => existsSync(`${file}.got`), 5000, 'the press on its old place answers');
      await page.waitForTimeout(100);
      assert.deepEqual([readFileSync(`${file}.got`, 'utf8'), places], [String(pressed + 1), [before]], 'that answer, and they stood still');
      await ctx.close();
    });

test('a note that comes late and goes again leaves the card as it was, its Yes where it was', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, file, narrowed, drawnAnew } = await noted('noted and back', 844, 460, PHONE, true);
  const yes = page.locator('.ask-banner .ask-option').first();
  const before = await placesOf(page);
  const { x, y, height } = (await yes.boundingBox())!;
  const there = () => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.ask-option') === document.querySelector('.ask-banner .ask-option'), { x: x + 40, y: y + height / 2 });
  assert.equal(await there(), true);
  await narrowed();
  await page.waitForTimeout(600);
  assert.equal(await placesOf(page), before, 'with the note');
  await drawnAnew();
  await page.waitForTimeout(600);
  assert.equal(await placesOf(page), before, 'without it');
  assert.equal(await there(), true, 'no empty place lies over it');
  await page.touchscreen.tap(x + 40, y + height / 2);
  await until(() => existsSync(`${file}.got`), 5000, 'it answers');
  assert.equal(readFileSync(`${file}.got`, 'utf8'), '1');
  await ctx.close();
});

for (const [name, width, options] of NOTED_ON)
  test(`${name}: with the note's place left empty, a Yes still has the beginning of what it's for over it`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, note, drawnAnew } = await noted(name, width, 760, options);
    await drawnAnew();
    // Nothing to read, to press or to reach by key.
    assert.doesNotMatch(await page.locator('.ask-banner').innerText(), /may be missing/);
    assert.equal(await page.locator('.ask-banner').getByText(/may be missing/).and(page.locator(':visible')).count(), 0);
    assert.equal(await page.locator('.ask-banner').getByRole('button', { name: /Read it in the terminal/ }).count(), 0);
    assert.equal(await note.evaluate((e) => { (e as HTMLElement).focus(); return document.activeElement === e; }), false);
    const wrong: string[] = [];
    let yes = 0;
    for (const at of [760, 520, 460, 430, 400, 390, 370, 340, 320, 300, 280, 260, 220, 260, 300, 340, 390, 430, 520, 760]) {
      await page.setViewportSize({ width, height: at });
      await page.waitForTimeout(150);
      const moves = await restless(page);
      const seen = await card(page);
      if (seen.yes) yes++;
      if (moves.length || seen.wrong.length || (seen.none ? !seen.says : seen.reached < seen.answers)) wrong.push(`${at} px: ${JSON.stringify(seen)} ${moves.join(' ')}`);
    }
    assert.deepEqual(wrong, []);
    assert.ok(yes >= 8, `a Yes at ${yes} heights`);
    assert.equal(await note.count(), 1, 'its place was there all along');
    await ctx.close();
  });

test('the next request has no empty place for a note it never had', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, file, note, drawnAnew } = await noted('noted, then the next', 844, 460, PHONE);
  await drawnAnew();
  assert.equal(await note.count(), 1, 'its place is left');
  writeFileSync(`${file}.next`, command(9, 4));
  await page.locator('.ask-banner .ask-command', { hasText: '--step 9' }).waitFor();
  assert.equal(await note.count(), 0);
  await ctx.close();
});

test("a card put aside after its note went comes back without the empty place", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, file, note, drawnAnew } = await noted('noted, then folded', 844, 460, PHONE);
  await drawnAnew();
  assert.equal(await note.count(), 1, 'its place is left');
  await page.getByRole('button', { name: 'Fold this card' }).click();
  await page.locator('.ask-folded').waitFor();
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: 'Answer', exact: true }).tap();
  const yes = page.locator('.ask-banner .ask-option').first();
  await yes.waitFor();
  await page.waitForTimeout(800);
  assert.equal(await note.count(), 0, 'no place is kept');
  await yes.tap();
  await until(() => existsSync(`${file}.got`), 5000, 'its Yes answers');
  assert.equal(readFileSync(`${file}.got`, 'utf8'), '1');
  await ctx.close();
});

for (const [name, width, height, options] of CUT)
  test(`${name}: a request the host sees only the end of says so, and offers every answer its terminal shows, Yes and No`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open(name, width, height, 12, options);
    asks(name);
    await page.locator('.ask-banner .ask-cut').waitFor();
    await page.waitForTimeout(1200);
    assert.deepEqual(await page.locator('.ask-banner .ask-label').allInnerTexts(), ['Yes', "Yes, and don't ask again for ./keys/rotate.sh", 'No, and tell Claude what to do differently']);
    const seen = await card(page);
    assert.deepEqual([seen.none, seen.wrong, seen.reached], [false, [], 3], JSON.stringify(seen));
    const [note, foot] = await Promise.all(['.ask-cut', '.term-foot'].map(async (q) => (await page.locator(q).boundingBox())!));
    assert.ok(note.y >= foot.y - 1 && note.y + note.height <= foot.y + foot.height + 1, 'the note is in sight');
    const yes = page.locator('.ask-banner .ask-option').first();
    // A mouse on a phone makes everything mouse-sized as it comes: the card moves, and that press rightly gives nothing.
    await (options.hasTouch ? yes.tap() : yes.click());
    await until(async () => existsSync(`${files.get(name)![0]}.got`), 5000, 'its Yes answers');
    await ctx.close();
  });

/** What's in sight of the card, and of the terminal over it. */
const over = (page: Page) => page.evaluate(() => {
  const at = (q: string) => [...document.querySelectorAll<HTMLElement>(q)].filter((e) => e.offsetHeight).map((e) => e.getBoundingClientRect());
  const [foot, room, row] = [at('.term-foot')[0], at('.term-room')[0], at('.xterm-rows > div')[0]];
  return { answers: at('.term-foot .ask-option').length, bar: foot.height, rows: Math.floor((foot.top - room.top) / row.height), keyboard: document.activeElement?.className ?? '' };
});

for (const [name, width, height, options] of FOLDS) {
  const [engine, type, path] = ENGINES.find(([e]) => name.endsWith(e)) ?? ENGINES[0];
  test(`${name}: at ${width}x${height} "Read it in the terminal" puts the card aside for it, and Answer brings it back`, { skip: skip || (path && existsSync(path) ? false : `no ${engine}`), timeout: 90_000 }, async (t) => {
    const own = engine === 'Chromium' ? null : await type.launch({ executablePath: path });
    t.after(() => own?.close());
    const { ctx, page, told } = await open(name, width, height, 12, options, own ?? browser);
    asks(name);
    const phone = !!options.hasTouch;
    const press = (at: { x: number; y: number }) => (phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
    const middle = async (l: ReturnType<Page['locator']>) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
    const got = () => existsSync(`${files.get(name)![0]}.got`);
    const read = page.locator('button.ask-cut', { hasText: 'Read it in the terminal' });
    await read.waitFor();
    await page.waitForTimeout(900);
    const before = await over(page);
    assert.ok(before.rows < 6 && before.answers === 3, JSON.stringify(before));
    if (phone) assert.ok((await read.boundingBox())!.height >= 44, 'a finger finds it');
    const sizes = told.length;
    if (process.env.AH_SHOTS) await page.screenshot({ path: join(process.env.AH_SHOTS, `${name}-1.png`) });
    await press(await middle(read));
    const bar = page.locator('.ask-folded');
    await bar.waitFor();
    await page.waitForTimeout(700);
    const aside = await over(page);
    if (process.env.AH_SHOTS) await page.screenshot({ path: join(process.env.AH_SHOTS, `${name}-2.png`) });
    assert.ok(aside.answers === 0 && aside.bar <= 56 && aside.rows >= before.rows + 6, JSON.stringify([before, aside]));
    assert.doesNotMatch(aside.keyboard, /xterm-helper/, 'the terminal has the keyboard once you go there');
    assert.ok((await inSight(page)).some((l) => l.includes('No, and tell Claude')), (await inSight(page)).slice(-3).join(' | '));
    // Pressed twice, the second press lands where the card has just come back.
    const answer = await middle(bar.getByRole('button', { name: 'Answer' }));
    await press(answer);
    await press(answer);
    await page.waitForTimeout(100);
    await press(answer);
    await page.waitForTimeout(900);
    const back = await over(page);
    if (process.env.AH_SHOTS) await page.screenshot({ path: join(process.env.AH_SHOTS, `${name}-3.png`) });
    assert.deepEqual([back.answers, back.bar, got()], [3, before.bar, false], 'as it was, and nothing answered');
    assert.equal(told.length, sizes, 'the host is told no size for it');
    const yes = page.locator('.ask-banner .ask-option').first();
    await (phone ? yes.tap() : yes.click());
    await until(got, 5000, 'its Yes answers');
    await bar.waitFor({ state: 'detached' });
    await ctx.close();
  });
}

test('a card with room can be folded too, at no cost of a row; the next request comes with its card', { skip, timeout: 60_000 }, async () => {
  const name = 'folded anywhere';
  const { ctx, page } = await open(name, 1280, 720, 12, {});
  asks(name);
  const small = page.getByRole('button', { name: 'Fold this card' });
  await small.waitFor();
  await page.waitForTimeout(600);
  assert.equal(await page.locator('button.ask-cut', { hasText: 'Read it in the terminal' }).count(), 0, 'all of it is there');
  const high = () => page.evaluate(() => document.querySelector<HTMLElement>('.ask-banner')!.offsetHeight);
  const was = await high();
  await page.addStyleTag({ content: '.ask-fold { display: none !important; }' }).then(async (tag) => { assert.equal(await high(), was, 'no row of its own'); await tag.evaluate((el) => el.remove()); });
  await small.focus();
  await page.keyboard.press('Enter');
  await page.locator('.ask-folded').waitFor();
  assert.doesNotMatch((await over(page)).keyboard, /xterm-helper/);
  // The key that approves gives no answer that isn't in sight.
  await page.waitForTimeout(600);
  await page.keyboard.press('Control+Alt+Enter');
  await page.waitForTimeout(600);
  const got = () => existsSync(`${files.get(name)![0]}.got`);
  assert.ok(!got(), 'the agent heard nothing');
  // By key it comes back with the keyboard on the question; held down, that key answers nothing.
  await page.getByRole('button', { name: 'Answer', exact: true }).focus();
  for (let i = 0; i < 20; i++) { await page.keyboard.down('Enter'); await page.waitForTimeout(50); }
  await page.keyboard.up('Enter');
  await page.waitForFunction(() => document.activeElement?.closest('.ask-panel'));
  await page.waitForTimeout(300);
  assert.ok(!got(), 'a key held down answers nothing');
  await small.click();
  await page.locator('.ask-folded').waitFor();
  writeFileSync(`${files.get(name)![0]}.next`, command(8).replaceAll('rotate', 'publish'));
  await page.locator('.ask-banner', { hasText: 'publish' }).waitFor();
  assert.equal(await page.locator('.ask-folded').count(), 0);
  assert.ok(!got(), 'and nothing was answered');
  await ctx.close();
});

/** A key held down as a keyboard repeats it, or pressed twice in a row. */
const held = async (page: Page, key: string) => { for (let i = 0; i < 12; i++) { await page.keyboard.down(key); await page.waitForTimeout(i ? 33 : 500); } await page.keyboard.up(key); };
const twice = async (page: Page, key: string) => { await page.keyboard.press(key); await page.waitForTimeout(120); await page.keyboard.press(key); };

for (const [engine, type, path] of ENGINES) {
  const name = `cut, by key in ${engine}`;
  test(`${name}: the key that folds the card never reaches the agent, held or pressed twice; Shift+Tab goes to the terminal`, { skip: skip || (path && existsSync(path) ? false : `no ${engine}`), timeout: 90_000 }, async (t) => {
    const own = engine === 'Chromium' ? null : await type.launch({ executablePath: path });
    t.after(() => own?.close());
    const { ctx, page } = await open(name, 1280, 420, 12, {}, own ?? browser);
    asks(name);
    const got = () => existsSync(`${files.get(name)![0]}.got`);
    const bar = page.locator('.ask-folded');
    const folds = [page.locator('button.ask-cut', { hasText: 'Read it in the terminal' }), page.getByRole('button', { name: 'Fold this card' })];
    for (const by of folds)
      for (const [how, press, key] of [['held', held, 'Enter'], ['twice', twice, 'Enter'], ['twice', twice, 'Space']] as const) {
        await by.waitFor();
        await page.waitForTimeout(600);
        await by.focus();
        await press(page, key);
        await page.waitForTimeout(500);
        if (process.env.AH_SHOTS && how === 'held') await page.screenshot({ path: join(process.env.AH_SHOTS, `${name}.png`) });
        assert.deepEqual([got(), await bar.count()], [false, 1], `${key} ${how}: the agent heard nothing, and the card stays aside`);
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Answer');
        await held(page, 'Enter');
        await bar.waitFor({ state: 'detached' });
        await page.waitForTimeout(500);
        assert.ok(!got(), 'nor of the way back');
      }
    await folds[0].focus();
    await page.keyboard.press('Enter');
    await bar.waitFor();
    await page.keyboard.press('Shift+Tab');
    assert.match((await over(page)).keyboard, /xterm-helper/);
    await page.keyboard.press('x');
    await until(got, 5000, 'the terminal takes keys again');
    await ctx.close();
  });
}

/** What the stand-in shows once its request is over: its empty box. */
const OVER = [' All done.', '─'.repeat(100), ' ❯ ', '─'.repeat(100)].join('\n');
for (const [engine, type, path] of ENGINES)
  for (const on of ['bar', 'Answer'] as const) {
    const name = `over, on ${on} in ${engine}`;
    test(`${name}: the terminal has the keyboard again as the request ends, but for a key still down`, { skip: skip || (path && existsSync(path) ? false : `no ${engine}`), timeout: 90_000 }, async (t) => {
      const own = engine === 'Chromium' ? null : await type.launch({ executablePath: path });
      t.after(() => own?.close());
      const { ctx, page } = await open(name, 1280, 720, 12, {}, own ?? browser);
      asks(name);
      const got = () => existsSync(`${files.get(name)![0]}.got`);
      const small = page.getByRole('button', { name: 'Fold this card' });
      await small.waitFor();
      await page.waitForTimeout(600);
      await small.focus();
      await page.keyboard.press('Enter');
      await page.locator('.ask-folded').waitFor();
      if (on === 'Answer') await page.keyboard.press('Tab');
      const key = on === 'bar' ? 'Enter' : 'Shift';
      const foot = page.locator('.term-foot');
      writeFileSync(`${files.get(name)![0]}.next`, OVER);
      for (let i = 0; i < 300 && (await foot.count()); i++) { await page.keyboard.down(key); await page.waitForTimeout(33); }
      assert.equal(await foot.count(), 0);
      for (let i = 0; i < 12; i++) { await page.keyboard.down(key); await page.waitForTimeout(33); }
      await page.waitForTimeout(400);
      assert.ok(!got(), 'a key still down says nothing');
      await page.keyboard.up(key);
      assert.match((await page.evaluate(() => document.activeElement!.className)), /xterm-helper/);
      await page.keyboard.press('x');
      await until(got, 5000, 'the next one is the terminal’s');
      await ctx.close();
    });
  }

for (const wide of [900, 1280, 1600])
  test(`${wide} px wide: another session's notice stands clear of the folded card, come before it or after, and so do three; the second press on Answer isn't theirs`, { skip, timeout: 90_000 }, async () => {
    const name = `beside ${wide}`;
    const { ctx, page } = await open(name, wide, 720, 12, {});
    asks(name);
    const small = page.getByRole('button', { name: 'Fold this card' });
    const answer = page.getByRole('button', { name: 'Answer', exact: true });
    const notices = page.locator('.nudge-stack');
    const fold = async () => {
      await small.waitFor();
      await page.waitForTimeout(700);
      await small.click();
      await answer.waitFor();
    };
    /** Every frame for so long: what lies on Answer that isn't it. */
    const over = (ms: number) => page.evaluate((ms) => new Promise<string[]>((done) => {
      const seen = new Set<string>();
      const end = performance.now() + ms;
      const look = () => {
        const b = document.querySelector('.ask-folded > .btn');
        const r = b?.getBoundingClientRect();
        if (r) for (const x of [r.left + 2, (r.left + r.right) / 2, r.right - 2]) {
          const at = document.elementFromPoint(x, (r.top + r.bottom) / 2);
          if (at && !b!.contains(at)) seen.add(at.closest('.nudge-stack') ? 'a notice' : at.className);
        }
        if (performance.now() < end) requestAnimationFrame(look);
        else done([...seen]);
      };
      look();
    }), ms);
    const clear = async (what: string, many: number) => {
      const [bar, box] = [(await page.locator('.term-foot').boundingBox())!, (await notices.boundingBox())!];
      assert.ok(box.y + box.height <= bar.y && box.y + box.height >= bar.y - 24, `${what}: right above the bar (${box.y + box.height}, the bar at ${bar.y})`);
      assert.equal(await page.locator('.nudge').count(), many, what);
    };
    await fold();
    // One that comes once it's folded: from its first frame.
    const first = over(3500);
    asks(`${name} and 1`);
    await notices.waitFor();
    assert.deepEqual(await first, [], 'come after');
    await clear('come after', 1);
    // Pressed twice, as an impatient hand does: the notice isn't under the second one.
    const home = page.url();
    for (const gap of [90, 170, 250, 330, 500]) {
      const b = (await answer.boundingBox())!;
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      await page.mouse.up();
      await page.waitForTimeout(gap);
      const under = await page.evaluate(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('.nudge-stack'), [b.x + b.width / 2, b.y + b.height / 2]);
      assert.equal(under, false, `${gap} ms after Answer a notice is under the pointer`);
      // There before it folds again.
      await fold();
      await page.waitForTimeout(450); // Placed again every 200 ms: twice.
      assert.deepEqual(await over(300), [], 'come before');
      await clear('come before', 1);
    }
    for (const n of [2, 3]) asks(`${name} and ${n}`);
    await page.locator('.nudge').nth(2).waitFor();
    await page.waitForTimeout(500);
    assert.deepEqual(await over(300), [], 'three');
    await clear('three', 3);
    await answer.click();
    await page.locator('.ask-folded').waitFor({ state: 'detached' });
    assert.equal(page.url(), home, 'still here');
    // The card open again, they're in the corner as ever.
    await page.waitForTimeout(1400);
    const box = (await notices.boundingBox())!;
    assert.equal(Math.round(720 - box.y - box.height), 16);
    await ctx.close();
  });

for (const [engine, type, path] of ENGINES)
  test(`${engine}: a press on the folded bar's words leaves the keyboard where it was, in the terminal or on the bar`, { skip: skip || (path && existsSync(path) ? false : `no ${engine}`), timeout: 90_000 }, async (t) => {
    const name = `words in ${engine}`;
    const own = engine === 'Chromium' ? null : await type.launch({ executablePath: path });
    t.after(() => own?.close());
    const { ctx, page } = await open(name, 1280, 720, 12, {}, own ?? browser);
    asks(name);
    const small = page.getByRole('button', { name: 'Fold this card' });
    await small.waitFor();
    await page.waitForTimeout(700);
    await small.click();
    const words = page.locator('.ask-folded > span');
    await words.waitFor();
    const at = () => page.evaluate(() => document.activeElement!.className);
    await words.click();
    await page.waitForTimeout(200);
    assert.match(await at(), /^term-foot/);
    await page.locator('.term').click({ position: { x: 300, y: 60 } });
    assert.match(await at(), /xterm-helper/);
    for (const button of ['left', 'middle'] as const) {
      await words.click({ button });
      await page.waitForTimeout(200);
      assert.match(await at(), /xterm-helper/, `${button}: still in the terminal`);
    }
    assert.ok(!existsSync(`${files.get(name)![0]}.got`), 'and none of it said anything');
    await page.keyboard.press('x');
    await until(() => existsSync(`${files.get(name)![0]}.got`), 5000, 'the next key is the terminal’s');
    await ctx.close();
  });

for (const [engine, type, path] of [ENGINES[0]!, ENGINES[2]!])
  test(`${engine}, phone: folded and brought back by a finger, nothing has a focus ring and no field has the keyboard`, { skip: skip || (path && existsSync(path) ? false : `no ${engine}`), timeout: 60_000 }, async (t) => {
    const own = engine === 'Chromium' ? null : await type.launch({ executablePath: path });
    t.after(() => own?.close());
    const { ctx, page } = await open(`tapped in ${engine}`, 390, 664, 12, PHONE, own ?? browser);
    asks(`tapped in ${engine}`);
    const small = page.getByRole('button', { name: 'Fold this card' });
    await small.waitFor();
    await page.waitForTimeout(700);
    const clean = async (what: string) => {
      await page.waitForTimeout(300);
      assert.deepEqual(await page.evaluate(() => [
        ...[...document.querySelectorAll('.term-foot, .term-foot *')].filter((e) => { const s = getComputedStyle(e); return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0; }).map((e) => `ring: ${e.className}`),
        ...(document.activeElement!.matches('input, textarea, [contenteditable]') ? ['a field has the keyboard'] : []),
      ]), [], what);
    };
    // As you were typing in the terminal, whose field is lit.
    await page.locator('.xterm-helper-textarea').focus();
    await small.tap();
    await page.locator('.ask-folded').waitFor();
    await clean('folded');
    await page.getByRole('button', { name: 'Answer', exact: true }).tap();
    await page.locator('.ask-folded').waitFor({ state: 'detached' });
    await clean('back');
    await ctx.close();
  });

test('on a tablet with a keyboard whose first key is Enter, the bar has the keyboard too', { skip, timeout: 60_000 }, async () => {
  const name = 'folded on a tablet';
  const { defaultBrowserType: _, ...tablet } = devices['iPad Pro 11 landscape'];
  const { ctx, page } = await open(name, 1194, 834, 12, tablet);
  asks(name);
  const small = page.getByRole('button', { name: 'Fold this card' });
  await small.waitFor();
  await page.waitForTimeout(600);
  await small.focus();
  await page.keyboard.press('Enter');
  await page.locator('.ask-folded').waitFor();
  assert.match(await page.evaluate(() => document.activeElement!.className), /term-foot/);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Answer');
  await ctx.close();
});

test('a card with a plain Approve comes back by key without a key for the terminal', { skip, timeout: 60_000 }, async () => {
  const name = 'folded by key, a plain Approve';
  const { ctx, page } = await open(name, 1280, 720, 12, {}, browser, olderHost);
  asks(name);
  await page.locator('.ask-banner .actions .btn', { hasText: 'Approve' }).waitFor();
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: 'Fold this card' }).focus();
  await page.keyboard.press('Enter');
  await page.locator('.ask-folded').waitFor();
  await page.getByRole('button', { name: 'Answer', exact: true }).focus();
  await held(page, 'Enter');
  await page.locator('.ask-folded').waitFor({ state: 'detached' });
  await page.waitForTimeout(500);
  assert.ok(!existsSync(`${files.get(name)![0]}.got`), 'the agent heard nothing');
  assert.doesNotMatch((await over(page)).keyboard, /xterm-helper/);
  await ctx.close();
});

test('where the card has no room for its answers, it can be put aside to give them in the terminal', { skip, timeout: 60_000 }, async () => {
  const name = 'folded without room';
  const { ctx, page } = await open(name, 390, 300, 12, PHONE);
  asks(name);
  await page.locator('.term-foot.no-room').waitFor();
  await page.waitForTimeout(500);
  const before = await over(page);
  if (process.env.AH_SHOTS) await page.screenshot({ path: join(process.env.AH_SHOTS, `${name}-1.png`) });
  assert.ok(!(await page.locator('.with-keyboard').isVisible()), 'no keyboard to close');
  await page.evaluate(() => (document.documentElement.dataset.keyboard = ''));
  assert.equal((await page.locator('.no-room-words > p').innerText()).trim(), 'No room here to show what it asks beside its answers. Close the keyboard for more.');
  await page.evaluate(() => delete document.documentElement.dataset.keyboard);
  await page.getByRole('button', { name: 'Answer it in the terminal' }).tap();
  await page.locator('.ask-folded').waitFor();
  await page.waitForTimeout(500);
  if (process.env.AH_SHOTS) await page.screenshot({ path: join(process.env.AH_SHOTS, `${name}-2.png`) });
  const aside = await over(page);
  assert.ok(aside.rows > before.rows, JSON.stringify([before, aside]));
  await ctx.close();
});
