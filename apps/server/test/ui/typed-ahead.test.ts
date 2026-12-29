// A key opens something whose code is still on its way (web/Coming.tsx). What you type next is meant for that, never for the
// message box or the terminal you were in, and Enter sends nothing: it was said to an agent before. The words are in its
// field once it's here; Escape calls it off and gives the keys back, and so does a press
// anywhere. Real page → disposable host, a stand-in agent; the parts' files held on their way. In Chromium, WebKit and Firefox.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright-core';
import { cleanup, until } from '../helpers.ts';
import { launch, say, startBed } from '../fake-agents.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const ENGINES = [['Chromium', chromium, chrome], ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()], ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()]] as const;
let ah: Awaited<ReturnType<typeof startBed>>;
let scratch: string;
let uid: string;
let own = 0;
/** One of each, however many rows ask at once. */
const browsers = new Map<string, Promise<Browser>>();

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'ah-typed-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    const root = join(import.meta.dirname, '../..');
    execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', (dist = join(scratch, 'dist')), '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  }
  ah = await startBed({}, { AH_DIST: dist });
  // A checkout with another branch to go to.
  execFileSync('bash', ['-c', 'git init -q -b main . 2>/dev/null; git -c user.name=a -c user.email=a@example.com commit -q --allow-empty -m one; git branch other'], { cwd: ah.project });
  const w = await launch(ah, 'claude', ah.project, 'Boats');
  await say(ah, w.uid, 'Count the boats');
  uid = w.uid;
  await launch(ah, 'claude', ah.project, 'Harbour');
});
after(async () => {
  for (const b of browsers.values()) await (await b).close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const BOX = { chat: '.composer textarea', terminal: '.xterm-helper-textarea' } as const;
/** The session `where`, the keyboard in it, and `part`'s file as `file.is` says; `command` on Ctrl+Alt+Y. `writes`: in a session of its own, for its draft is kept. */
async function at(engine: (typeof ENGINES)[number], command: string, part: string, { where = 'chat' as keyof typeof BOX, is = 'held' as 'held' | 'here', writes = false } = {}) {
  const session = writes ? (await launch(ah, 'claude', ah.project, `Own ${++own}`)).uid : uid;
  const [name, type, path] = engine;
  if (!browsers.has(name)) browsers.set(name, type.launch({ executablePath: path }).then(withoutWorker));
  const ctx = await (await browsers.get(name)!).newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  /** `once`: cut off this time, here the next. */
  const file = { is: is as 'held' | 'here' | 'lost' | 'once', asked: 0 };
  let open = () => {};
  const waits = new Promise<void>((r) => (open = r));
  await ctx.route(`**/assets/${part}-*.js`, async (route) => {
    file.asked++;
    if (file.is === 'held') await waits;
    const cut = file.is === 'lost' || file.is === 'once';
    if (file.is === 'once') file.is = 'here';
    await (cut ? route.abort('connectionreset') : route.continue()).catch(() => {});
  });
  /** What went to the agent: messages, and keys to its terminal. */
  const sent: string[] = [];
  /** What the host was asked to make or change: a project, a branch, a session. */
  const asked: string[] = [];
  page.on('request', (r) => {
    const { pathname } = new URL(r.url());
    if (r.method() !== 'GET' && !/\/(log|seen|presence|drafts?|focus|push|usage)\b/.test(pathname)) asked.push(`${r.method()} ${pathname} ${r.postData() ?? ''}`);
  });
  await ctx.route((u) => /\/api\/sessions\/[^/]+\/(send|queue)$/.test(u.pathname), (route) => {
    if (route.request().method() === 'GET') return route.continue();
    sent.push(route.request().postData() ?? '');
    return route.fulfill({ json: { ok: true } });
  });
  page.on('websocket', (ws) => ws.on('framesent', ({ payload }) => {
    const said = (() => { try { return JSON.parse(payload.toString()) as { t?: string; d?: string }; } catch { return null; } })();
    // Not what the terminal answers by itself: its colours, its kind.
    if (said?.t === 'i' && !said.d?.startsWith('\x1b')) sent.push(said.d ?? '');
  }));
  await page.addInitScript(([view, command]) => {
    localStorage.setItem('ah.view', view);
    localStorage.setItem('ah.shortcuts.v1', JSON.stringify({ [command]: [{ key: 'y', ctrl: true, alt: true }] }));
  }, [where === 'chat' ? 'gui' : 'terminal', command]);
  await page.goto(`http://localhost:${ah.port}/#${session}`, { timeout: 30_000 });
  const box = page.locator(BOX[where]).first();
  await box.waitFor({ state: 'attached', timeout: 30_000 });
  if (is === 'here') await page.waitForLoadState('networkidle');
  await box.focus();
  // The terminal says how large it is, and answers what it's asked, as it opens.
  await page.waitForTimeout(where === 'terminal' ? 600 : 100);
  sent.length = asked.length = 0;
  return { ctx, page, box, sent, asked, file, come: (as: typeof file.is = 'here') => ((file.is = as), open()) };
}
const press = (page: Page) => page.keyboard.press('Control+Alt+y');
/**
 * Its key, then `text` and Enter at a hand's pace. Whether that went in one go: on a crowded machine a letter can come so
 * late that it's a pause to the page too, and a pause is when it may load anew.
 */
async function inOneGo(page: Page, text: string) {
  const from = performance.now();
  await press(page);
  await page.keyboard.type(text, { delay: 50 });
  await page.keyboard.press('Enter');
  return performance.now() - from < 1000;
}
/** `row` until it went in one go, three times at most. */
async function again(row: () => Promise<boolean>) {
  for (let i = 0; i < 3; i++) if (await row()) return;
  assert.fail('three times a letter came too late to count');
}
const words = (page: Page) => page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.value ?? null);
const inBox = (page: Page) => page.evaluate((box) => document.activeElement?.matches(box) ?? false, `${BOX.chat}, ${BOX.terminal}`);

type Part = { command: string; part: string; /** What opens. */ opens: string; /** What stands in the field it opens with, typed ahead. */ has?: string };
const PARTS: Part[] = [
  { command: 'command-palette', part: 'CommandPalette', opens: 'dialog.palette-tree', has: 'zq' },
  { command: 'show-shortcuts', part: 'CommandPalette', opens: 'dialog.keymap-dialog', has: 'zq' },
  { command: 'switcher', part: 'Switcher', opens: 'dialog.switcher', has: 'zq' },
  { command: 'replace-pane', part: 'Switcher', opens: 'dialog.switcher', has: 'zq' },
  { command: 'open-in-pane', part: 'Switcher', opens: 'dialog.switcher', has: 'zq' },
  { command: 'new-session', part: 'NewDialog', opens: '.ns-screen' },
  { command: 'new-project', part: 'SpaceDialogs', opens: 'dialog.space-dialog', has: 'zq' },
  { command: 'worktrees', part: 'Git', opens: 'dialog.worktrees-dialog' },
  { command: 'switch-branch', part: 'Git', opens: '.branch-picker', has: 'zq' },
  { command: 'fork', part: 'ForkDialog', opens: 'dialog.new-session' },
  { command: 'send-to', part: 'SendToDialog', opens: 'dialog.send-to' },
  { command: 'session-menu', part: 'AhMenuView', opens: '[role="menu"]' },
  { command: 'scrollback', part: 'CaptureDialog', opens: 'dialog.capture' },
];

for (const engine of ENGINES) {
  const [name, , path] = engine;
  const skip = path && existsSync(path) ? false : 'not installed';
  describe(name, { skip, concurrency: 4 }, () => {
    const T = { timeout: 60_000 };
    for (const p of PARTS) for (const where of ['chat', 'terminal'] as const) {
      if (where === 'terminal' && p.command !== 'command-palette' && p.command !== 'switcher') continue;
      test(`${p.command} from the ${where}, its code late: the letters are its, and Enter sends nothing`, T, async () => {
        const { ctx, page, box, sent, file, come } = await at(engine, p.command, p.part, { where, writes: true });
        const mine = async () => where === 'chat' && assert.equal(await box.inputValue({ timeout: 500 }).catch(() => 'mine '), 'mine ', 'the message box has your own words, no more');
        try {
          if (where === 'chat') await page.keyboard.type('mine ');
          await press(page);
          await page.keyboard.type('zqx');
          await page.keyboard.press('Backspace');
          await page.keyboard.press('Enter');
          await page.keyboard.type('more');
          await page.waitForTimeout(200);
          assert.ok(file.asked > 0, 'its code is on its way');
          assert.deepEqual(sent, [], 'nothing went to the agent');
          await mine();
          come();
          await page.locator(p.opens).first().waitFor();
          if (p.has) await page.waitForFunction((has) => (document.activeElement as HTMLInputElement | null)?.value?.startsWith(has), p.has);
          await page.waitForTimeout(300);
          if (p.has) assert.ok(!(await words(page))!.includes('more'), 'not what came after Enter');
          // The keys are its own from here on.
          if (p.has) {
            await page.keyboard.type('u');
            assert.ok((await words(page))!.startsWith('zqu'), `goes on in its field: ${await words(page)}`);
          }
          await mine();
          assert.deepEqual(sent, []);
        } finally {
          await ctx.close();
        }
      });
    }
    for (const p of PARTS) test(`${p.command}: Enter or Space held down as its code comes does nothing in it, till it's pressed anew`, T, async () => {
      for (const key of ['Enter', ' ']) {
        const { ctx, page, sent, asked, come } = await at(engine, p.command, p.part, { writes: true });
        try {
          await press(page);
          await page.keyboard.type('demo');
          // Down again without having been let go: a repeat, as a held key makes them.
          const hold = async (times: number) => { for (let i = 0; i < times; i++) await page.keyboard.down(key), await page.waitForTimeout(30); };
          await hold(4);
          come();
          await page.locator(p.opens).first().waitFor();
          await hold(12);
          await page.keyboard.up(key);
          await page.waitForTimeout(300);
          assert.ok(await page.locator(p.opens).first().isVisible(), `${JSON.stringify(key)}: it's open`);
          assert.deepEqual([...asked, ...sent], [], `${JSON.stringify(key)}: nothing was asked for`);
          if (p.command === 'new-project' && key === 'Enter') {
            await page.keyboard.press('Enter');
            await until(() => asked.some((what) => what.includes('demo')), 5000, 'pressed anew, it counts');
          }
        } finally {
          await ctx.close();
        }
      }
    });
    test('the palette, its code here: as ever', T, async () => {
      const { ctx, page, sent } = await at(engine, 'command-palette', 'CommandPalette', { is: 'here' });
      try {
        await press(page);
        await page.keyboard.type('split');
        assert.equal(await words(page), 'split');
        assert.equal(await page.locator('.coming').count(), 0);
        assert.deepEqual(sent, []);
      } finally {
        await ctx.close();
      }
    });
    test('the palette comes while you type: every letter is in it, in order', T, async () => {
      const { ctx, page, sent, come } = await at(engine, 'command-palette', 'CommandPalette', { writes: true });
      try {
        await press(page);
        const all = 'split right and then on and on it goes till it is here';
        for (const [i, c] of [...all].entries()) {
          if (i === 9) come();
          await page.keyboard.type(c);
          await page.waitForTimeout(12);
        }
        await page.locator('dialog.palette-tree').waitFor();
        assert.equal(await words(page), all);
        assert.deepEqual(sent, []);
        // Closed, the keys are the box's again.
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.locator('dialog.palette-tree').waitFor({ state: 'detached' });
        assert.ok(await inBox(page), 'back in the box');
        await page.keyboard.type('ok');
        assert.equal(await words(page), 'ok');
      } finally {
        await ctx.close();
      }
    });
    test('the palette fails once as you press: it is asked for again, and what you typed is in it', T, async () => {
      const { ctx, page, sent, file, come } = await at(engine, 'command-palette', 'CommandPalette');
      try {
        await until(() => file.asked > 0, 5000, 'fetched ahead');
        await press(page);
        await page.keyboard.type('spl');
        come('once');
        await page.keyboard.type('it');
        await page.waitForFunction(() => (document.activeElement as HTMLInputElement | null)?.closest('.palette-tree') && (document.activeElement as HTMLInputElement).value === 'split');
        assert.deepEqual(sent, []);
      } finally {
        await ctx.close();
      }
    });
    test('the palette fetched ahead in vain: the press asks again, and what you typed is in it', T, async () => {
      const { ctx, page, sent, file, come } = await at(engine, 'command-palette', 'CommandPalette');
      try {
        await until(() => file.asked > 0, 5000, 'fetched ahead');
        come('lost');
        await page.waitForTimeout(300);
        file.is = 'here';
        await press(page);
        await page.keyboard.type('split');
        await page.waitForFunction(() => (document.activeElement as HTMLInputElement | null)?.closest('.palette-tree') && (document.activeElement as HTMLInputElement).value === 'split');
        assert.deepEqual(sent, []);
      } finally {
        await ctx.close();
      }
    });
    for (const where of ['chat', 'terminal'] as const) test(`the palette never comes: it says so, and Escape gives the keys back to the ${where}`, T, async () => {
      const { ctx, page, sent, come } = await at(engine, 'command-palette', 'CommandPalette', { where, writes: true });
      try {
        await press(page);
        await page.keyboard.type('split');
        await page.keyboard.press('Enter');
        await page.locator('.coming', { hasText: 'split' }).waitFor();
        await until(() => page.locator('.coming').evaluate((el) => Number(getComputedStyle(el).opacity) > 0.9), 3000, 'it can be seen');
        assert.deepEqual(sent, []);
        await page.keyboard.press('Escape');
        await page.locator('.coming').waitFor({ state: 'detached' });
        assert.ok(await inBox(page));
        await page.keyboard.type('ok');
        if (where === 'chat') assert.equal(await words(page), 'ok');
        else await until(() => sent.join('') === 'ok', 5000, 'the terminal has them');
        // Called off, it stays away when it does come.
        come();
        await page.waitForTimeout(700);
        assert.equal(await page.locator('dialog.palette-tree').count(), 0);
      } finally {
        await ctx.close();
      }
    });
    test('the palette can’t be had: it says so, and the keys are the box’s again', T, () => again(async () => {
      const { ctx, page, box, sent, come } = await at(engine, 'command-palette', 'CommandPalette', { writes: true });
      try {
        come('lost');
        const says = page.locator('.toast', { hasText: 'Couldn’t open the commands' }).first();
        // The page is loaded anew for it first, once, as for any part (newBuild.ts): asked for again there.
        for (let anew = true; anew; ) {
          const loaded = page.waitForEvent('load', { timeout: 20_000 }).then(() => true, () => false);
          // Neither the new page nor the word that it can't be had comes in the middle of it.
          if (!(await inOneGo(page, 'split right'))) return false;
          anew = await Promise.race([loaded, says.waitFor({ timeout: 20_000 }).then(() => false, () => true)]);
          if (anew) await box.focus();
        }
        assert.equal(await page.locator('.coming').count(), 0);
        assert.deepEqual(sent, []);
        // Yours again once you've stopped.
        await page.waitForTimeout(1300);
        await page.keyboard.type('ok');
        assert.equal(await box.inputValue(), 'ok');
        return true;
      } finally {
        await ctx.close();
      }
    }));
    test('the switcher is gone, a new build is there: the page is loaded for it once you stop typing, and nothing is sent', T, () => again(async () => {
      const { ctx, page, box, sent, come } = await at(engine, 'switcher', 'Switcher', { writes: true });
      try {
        come('lost');
        await page.waitForTimeout(300);
        const loaded = page.waitForEvent('load', { timeout: 20_000 }).then(() => true, () => false);
        if (!(await inOneGo(page, 'harbour'))) return false;
        assert.ok(await loaded, 'the page is loaded anew');
        await box.waitFor();
        await page.waitForTimeout(500);
        assert.deepEqual(sent, []);
        assert.equal(await box.inputValue(), '');
        return true;
      } finally {
        await ctx.close();
      }
    }));
    test('the switcher is gone, and words of yours hold the page: the keys are yours once you stop typing, each time you ask', T, async () => {
      const { ctx, page, box, sent, come } = await at(engine, 'switcher', 'Switcher', { writes: true });
      try {
        come('lost');
        await page.evaluate(() => document.body.append(document.createElement('textarea')));
        await page.locator('body > textarea').focus();
        await page.keyboard.type('words only here');
        await box.focus();
        // Typing as the page says what it waits for, two seconds on; then again, when it has been said.
        for (const [time, ms] of [['the first time', 2600], ['the second', 300]] as const) {
          await press(page);
          for (const from = performance.now(); performance.now() - from < ms; ) await page.keyboard.type('a', { delay: 60 });
          await page.locator('.coming').waitFor({ state: 'detached', timeout: 4000 }).catch(() => assert.fail(`${time}: held for good`));
          assert.ok(await inBox(page), time);
        }
        await page.keyboard.type('ok');
        assert.equal(await box.inputValue(), 'ok');
        assert.deepEqual(sent, []);
      } finally {
        await ctx.close();
      }
    });
    test('undo while the palette is on its way does nothing to your message, and is as ever after Escape', T, async () => {
      const { ctx, page, box } = await at(engine, 'command-palette', 'CommandPalette', { writes: true });
      try {
        await page.keyboard.type('one two three');
        await press(page);
        await page.keyboard.type('zq');
        for (const chord of ['ControlOrMeta+z', 'ControlOrMeta+Shift+Z', 'ControlOrMeta+y', 'ControlOrMeta+z']) await page.keyboard.press(chord);
        assert.equal(await box.inputValue(), 'one two three');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(150);
        await page.keyboard.press('ControlOrMeta+z');
        const undone = await box.inputValue();
        assert.ok(undone !== 'one two three' && 'one two three'.startsWith(undone), `undone: ${undone}`);
        await page.keyboard.press('ControlOrMeta+Shift+Z');
        assert.equal(await box.inputValue(), 'one two three', 'and done again');
      } finally {
        await ctx.close();
      }
    });
    test('the palette on its way, and you press in the box: it is called off, and what you type is written there', T, async () => {
      const { ctx, page, box, come } = await at(engine, 'command-palette', 'CommandPalette', { writes: true });
      try {
        await press(page);
        await page.keyboard.type('zq');
        await box.click();
        await page.locator('.coming').waitFor({ state: 'detached' });
        await page.keyboard.type('ok');
        come();
        await page.waitForTimeout(500);
        await page.keyboard.type('ay');
        assert.equal(await box.inputValue(), 'okay');
        assert.equal(await page.locator('dialog.palette-tree').count(), 0);
      } finally {
        await ctx.close();
      }
    });
    test('its key again calls the palette off, and the keys are the box’s', T, async () => {
      const { ctx, page, box } = await at(engine, 'command-palette', 'CommandPalette', { writes: true });
      try {
        await press(page);
        await page.keyboard.type('zq');
        await press(page);
        await page.locator('.coming').waitFor({ state: 'detached' });
        await page.waitForTimeout(150);
        await page.keyboard.type('ok');
        assert.equal(await box.inputValue(), 'ok');
        // Off and on again at once: the box can still be written in after that.
        for (let i = 0; i < 3; i++) await press(page);
        await page.keyboard.type('zq');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(150);
        await page.keyboard.type('ay');
        assert.equal(await box.inputValue(), 'okay');
      } finally {
        await ctx.close();
      }
    });
  });
}
