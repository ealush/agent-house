// What a turn edited, on the line under it (web/gui/TurnChanges.tsx): the files and their lines, from the agent's own
// calls; pressed, the lines themselves. Real page → disposable host → a stand-in for Claude. AH_UI_SHOTS=<dir> saves pictures.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright-core';
import { cleanup } from '../helpers.ts';
import { launch, say, startBed, transcriptFile } from '../fake-agents.ts';
import { chrome, shotsDir } from './reviewHost.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const shots = shotsDir('AH_UI_SHOTS');
const ENGINES = [['Chromium', chromium, chrome], ['Firefox', firefox, process.env.AH_FIREFOX], ['WebKit', webkit, process.env.AH_WEBKIT]] as const;
let ah: Awaited<ReturnType<typeof startBed>>;
let scratch: string;
const browsers = new Map<string, Browser>();

before(async () => {
  if (!chrome) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  ah = await startBed({}, { AH_DIST: dist });
  for (const [name, engine, path] of ENGINES) if (path && existsSync(path)) browsers.set(name, await engine.launch({ executablePath: path }));
});
after(async () => {
  for (const b of browsers.values()) await b.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const lines = (n: number, sign: string) => Array.from({ length: n }, (_, i) => `${sign}${sign === '-' ? 'old' : 'new'} ${i}`);
type Did = { file?: string; patch?: string[]; command?: string; compacted?: true; stopped?: true };

/** A session whose turns did this, each ending in words. */
async function session(title: string, turns: Did[][]) {
  const w = await launch(ah, 'claude', ah.project, title);
  await say(ah, w.uid, 'Begin');
  const path = transcriptFile(ah, w.harnessId)!;
  let n = 0;
  const line = (type: 'assistant' | 'user', content: unknown, extra: object = {}) =>
    appendFileSync(path, `${JSON.stringify({ type, uuid: `${title}-${n}`, timestamp: new Date(Date.now() - 600_000 + ++n * 1000).toISOString(), sessionId: w.harnessId, message: { role: type, content }, ...extra })}\n`);
  turns.forEach((did, t) => {
    line('user', `Turn ${t}`);
    did.forEach((d, i) => {
      if (d.stopped) return;
      if (d.compacted) return appendFileSync(path, `${JSON.stringify({ type: 'system', subtype: 'compact_boundary', uuid: `${title}-${t}-${i}`, timestamp: new Date(Date.now() - 600_000 + ++n * 1000).toISOString(), sessionId: w.harnessId, content: 'Conversation compacted' })}\n`);
      const id = `${title}-${t}-${i}`;
      const input = d.command ? { command: d.command } : { file_path: `${ah.project}/${d.file}`, old_string: 'a', new_string: 'b' };
      line('assistant', [{ type: 'tool_use', id, name: d.command ? 'Bash' : 'Edit', input }]);
      line('user', [{ type: 'tool_result', tool_use_id: id, content: 'ok' }], d.command ? {} : { toolUseResult: { filePath: `${ah.project}/${d.file}`, structuredPatch: [{ oldStart: 3, newStart: 3, lines: d.patch }] } });
    });
    line('assistant', [{ type: 'text', text: `Turn ${t} is done.` }]);
    if (did.some((d) => d.stopped)) line('user', [{ type: 'text', text: '[Request interrupted by user]' }]);
  });
  return { ...w, more: (text: string) => (line('user', 'And then?'), line('assistant', [{ type: 'text', text }])) };
}

for (const [name] of ENGINES) for (const phone of [false, true]) {
  const what = `${name}, ${phone ? 'phone' : 'computer'}`;
  const skip = !chrome && 'no Chromium';
  const open = async (t: { skip: (why: string) => void }, w: { uid: string }) => {
    const browser = browsers.get(name);
    if (!browser) return t.skip(`no ${name}`), null;
    const ctx = await browser.newContext({ viewport: phone ? { width: 393, height: 780 } : { width: 1180, height: 760 }, hasTouch: phone, ...(name === 'Firefox' ? {} : { isMobile: phone }) });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
    await page.goto(`http://localhost:${ah.port}/#${w.uid}`);
    return { page, press: (l: ReturnType<Page['locator']>) => (phone ? l.tap() : l.click()), end: async () => (assert.deepEqual(errors, []), ctx.close()) };
  };
  const turn = (page: Page, n: number) => page.locator('.gui .msg.agent', { hasText: `Turn ${n} is done.` });

  test(`${what}: under a turn stands what it edited, as high as a turn that edited nothing; pressed, its files, and in each its lines`, { skip, timeout: 60_000 }, async (t) => {
    const w = await session(`Edits ${name} ${phone}`, [[{ command: 'pnpm test' }], [{ file: 'src/router.ts', patch: [' a', ...lines(4, '-'), ...lines(20, '+')] }, { file: 'src/pages/Welcome.ts', patch: lines(3, '+') }, { file: 'src/router.ts', patch: [' a', '-new 0', '-new 1', '+newer'] }], [{ command: 'ls' }]]);
    const at = await open(t, w);
    if (!at) return;
    const { page, press, end } = at;
    await turn(page, 2).locator('.turn-at').waitFor();
    assert.equal(await turn(page, 0).locator('.turn-changes-button').count(), 0, 'it ran a command, and edited nothing');
    const button = turn(page, 1).locator('.turn-changes-button');
    assert.match((await button.innerText()).replace(/\s+/g, ' '), /^2 files \+22 −4/);
    assert.equal(await button.getAttribute('aria-label'), 'Edited 2 files: added 22 removed 4');
    const high = (n: number) => turn(page, n).locator('.turn-footer').evaluate((e) => e.getBoundingClientRect().height);
    assert.equal(await high(1), await high(0));
    if (phone) assert.ok(await button.evaluate((e) => { const r = e.getBoundingClientRect(); return [-11, 11].every((y) => document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2 + y)?.closest('.turn-changes-button') === e); }) || name === 'Firefox', 'a finger reaches it 44 high');
    const top = async () => Math.round((await button.boundingBox())!.y);
    const before = await top();
    await press(button);
    const files = turn(page, 1).locator('.turn-changes .tool');
    await files.nth(1).waitFor();
    assert.deepEqual((await files.locator('.tool-head').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim()), ['src/router.ts +19 −4 ›', 'src/pages/Welcome.ts +3 ›'], 'each once, as it is now against what it was');
    assert.equal(await top(), before, 'the line pressed stays');
    assert.equal(await page.locator('.turn-changes .gui-diff').count(), 0);
    await press(files.nth(1).locator('.tool-head'));
    assert.equal(await files.nth(1).locator('.dl.add').count(), 3);
    if (shots) await page.waitForTimeout(400), await page.screenshot({ path: join(shots, `turn-changes-${name}-${phone ? 'phone' : 'computer'}.png`) });
    await press(button);
    await files.first().waitFor({ state: 'detached' });
    assert.equal(await top(), before);
    await end();
  });

  test(`${what}: a turn that edited one file names it, and opens its lines at once; under the last words of all these come into view, and the line pressed stays in it`, { skip, timeout: 60_000 }, async (t) => {
    const w = await session(`One ${name} ${phone}`, [[{ command: 'ls' }], ...Array.from({ length: 6 }, () => [{ command: 'ls' }]), [{ file: 'src/a-rather-long-name-for-a-file-that-holds-the-router.ts', patch: [...lines(30, '+')] }]]);
    const opened = await open(t, w);
    if (!opened) return;
    const { page, press, end } = opened;
    const button = turn(page, 7).locator('.turn-changes-button');
    await button.waitFor();
    await page.waitForTimeout(500);
    assert.match(await button.innerText(), /holds-the-router\.ts/);
    assert.ok(await button.evaluate((e) => e.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth));
    const top = async () => Math.round((await button.boundingBox())!.y);
    const before = await top();
    const box = async () => (await page.locator('.composer').first().boundingBox())!.y;
    await press(button);
    const line = (n: number) => turn(page, 7).locator('.gui-diff .dl.add').nth(n);
    await line(29).waitFor();
    await page.waitForTimeout(900);
    const head = (await page.locator('.gui').first().boundingBox())!.y;
    assert.ok(await top() < before && await top() > head, `the line pressed is at ${await top()}, the view begins at ${head}`);
    const [ninth, over] = [(await line(8).boundingBox())!.y, await box()];
    assert.ok(ninth < over - 40, `its lines are to be read: the ninth is at ${ninth}, the box at ${over}, the line pressed at ${await top()}, it was at ${before}`);
    // More comes: what you opened stays.
    const at = await top();
    w.more('And more is said.');
    await page.getByText('And more is said.').waitFor({ state: 'attached' });
    await page.waitForTimeout(400);
    assert.equal(await top(), at);
    if (shots) await page.screenshot({ path: join(shots, `turn-changes-one-${name}-${phone ? 'phone' : 'computer'}.png`) });
    await end();
  });

  if (name === 'Chromium') test(`${what}: a turn you stopped says what it had edited, before your next words and after`, { skip, timeout: 60_000 }, async (t) => {
    const stopped: Did[] = [{ file: 'src/a.ts', patch: ['+x'] }, { stopped: true }];
    const at = await open(t, await session(`Stopped ${name} ${phone}`, [stopped, stopped]));
    if (!at) return;
    for (const n of [0, 1]) assert.match((await turn(at.page, n).locator('.turn-changes-button').innerText()).replace(/\s+/g, ' '), /^a\.ts \+1/);
    assert.equal(await at.page.locator('.gui').getByText('Interrupted', { exact: true }).count(), 2);
    if (shots) await at.page.screenshot({ path: join(shots, `turn-changes-stopped-${phone ? 'phone' : 'computer'}.png`) });
    await at.end();
  });

  if (name === 'Chromium') test(`${what}: a turn compacted midway counts from its beginning; one that began before what's loaded says there may be more, until it's here`, { skip, timeout: 90_000 }, async (t) => {
    const edits = (n: number): Did[] => Array.from({ length: n }, (_, i) => ({ file: `src/f${i}.ts`, patch: [' a', '+b'] }));
    const w = await session(`Long ${name} ${phone}`, [[...edits(2), { compacted: true }, { file: 'src/f0.ts', patch: [' a', '-b', '+c'] }, { file: 'src/other.ts', patch: ['+x'] }], edits(230)]);
    const at = await open(t, w);
    if (!at) return;
    const said = (n: number) => turn(at.page, n).locator('.turn-changes-button').innerText().then((s) => s.replace(/\s+/g, ' ').trim());
    await turn(at.page, 1).locator('.turn-changes-button').waitFor();
    const first = await said(1);
    assert.match(first, /^\d+\+ files ›$/);
    assert.ok(parseInt(first, 10) < 230, first);
    assert.match(await turn(at.page, 1).locator('.turn-changes-button').getAttribute('aria-label') ?? '', /^Edited at least \d+ files$/);
    if (shots) await at.page.screenshot({ path: join(shots, `turn-changes-long-${phone ? 'phone' : 'computer'}.png`) });
    const earlier = at.page.locator('.gui-older');
    for (let i = 0; i < 40 && !(await turn(at.page, 0).locator('.turn-changes-button').count()); i++) {
      if (await earlier.isVisible()) await at.press(earlier).catch(() => {});
      await at.page.waitForTimeout(250);
    }
    assert.equal(await said(1), '230 files +230 ›');
    assert.equal(await said(0), '3 files +3 ›', 'before and after it was compacted');
    await at.end();
  });
}
