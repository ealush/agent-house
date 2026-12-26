// What you asked for comes late: a session resumed, one started from the palette, the scratchpad, a shell
// in a split's chooser, a Space's Chief of Staff. Gone elsewhere by then, you stay there, and it's in the
// list; still where you asked, it opens as it always did. A fork or "Continue in" that couldn't start says so
// where you are by then. A real host, its answer held on the way.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page, type Locator } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, say, startBed, windows } from '../fake-agents.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
const at = (name: string) => join(ah.dir, 'files', name);

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  ah = await startBed({}, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
  for (const name of ['orbit-web', 'orbit-site', 'orbit-api']) mkdirSync(at(name), { recursive: true });
  for (const name of ['orbit-web', 'orbit-site', 'orbit-api']) await launch(ah, 'claude', at(name), `In ${name}`);
  for (const name of ['Harbour', 'Launch']) assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name, projects: [] } })).status, 201);
});
after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

const sessionIn = async (project: string) => (await windows(ah)).find((w) => w.title === `In ${project}`)!.uid as string;
/** Where you are, as far as something that comes late could change it. */
const view = (page: Page) =>
  page.evaluate(() => ({
    at: location.hash,
    panes: [...document.querySelectorAll('.ws-root > .pane[data-tile]')].map((el) => el.getAttribute('data-tile')),
    over: !!document.querySelector('.scratchpad, dialog[open], .ns-screen'),
  }));
const goTo = (page: Page, project: string) => page.locator('.side-session', { hasText: `In ${project}` }).click();
async function palette(page: Page, ...queries: string[]) {
  await page.keyboard.press('Control+Shift+P');
  const input = page.locator('dialog.palette-tree[open] input');
  await input.waitFor();
  for (const query of queries) {
    if (query === 'Meta+Enter') {
      await page.keyboard.press(query);
      break;
    }
    await input.fill(query);
    await page.locator('.palette-tree .cmd-row.on', { hasText: query }).waitFor();
    if (queries.at(-1) !== 'Meta+Enter') await page.keyboard.press('Enter');
  }
  await page.locator('.palette-tree').waitFor({ state: 'detached' });
}

type Late = {
  what: string;
  /** The answer that is held. */
  asks: RegExp;
  /** Offered to a finger only. */
  phone?: boolean;
  /** How long whoever waits does, when the page changes under them meanwhile. */
  lasts?: number;
  /** Asks for it, from the session in orbit-web. */
  ask: (page: Page, gone: boolean) => Promise<void>;
  /** It has opened, for whoever waited: `uid` is the session that came. */
  opened: (page: Page, uid: string) => Promise<unknown>;
};
const START = /\/api\/windows$/;
const isOpen = (page: Page, uid: string) => page.waitForFunction((uid) => location.hash.includes(uid), uid);
const run = (page: Page) => palette(page, 'Run in Space', 'orbit-web', 'New Claude Code');
async function splitShell(page: Page) {
  await palette(page, 'Split right');
  await page.locator('.pane-picker').getByText('New shell').click();
}
const RESUME = /\/api\/sessions\/[^/]+\/(resume|restore)$/;
/** A session in orbit-web that has ended, with something said in it. */
async function ended(label: string) {
  const w = await launch(ah, 'claude', at('orbit-web'), label);
  await say(ah, w.uid, 'Count the boats');
  ah.tmux('kill-window', '-t', w.id);
  await until(async () => !(await windows(ah)).some((x) => x.uid === w.uid), 15_000, 'it ended');
  return w;
}
/** A Codex, which takes another effort only by a relaunch, with something said in it. */
async function codex(label: string) {
  const w = await launch(ah, 'codex', ah.project, label);
  await say(ah, w.uid, 'Count the boats');
  return w.uid;
}
async function relaunch(page: Page, within: Page | Locator = page) {
  await within.getByRole('button', { name: 'Session settings', exact: true }).click();
  await page.getByRole('dialog', { name: 'Session settings', exact: true }).getByRole('button', { name: /^Effort/ }).click();
  await page.getByRole('button', { name: /^High/ }).click();
  await page.getByRole('dialog').filter({ hasText: /Relaunch with .*high/i }).getByRole('button', { name: 'Relaunch' }).click();
}
const LATE: Late[] = [
  {
    what: 'a session resumed',
    asks: RESUME,
    ask: async (page) => {
      const w = await launch(ah, 'claude', at('orbit-web'), 'Has ended');
      ah.tmux('kill-window', '-t', w.id);
      await until(async () => !(await windows(ah)).some((x) => x.uid === w.uid), 15_000, 'it ended');
      await page.evaluate((uid) => (location.hash = `#${uid}`), w.uid);
      await page.getByRole('button', { name: /^(Resume|Restore)$/ }).first().click();
    },
    opened: async (page, uid) => {
      await isOpen(page, uid);
      await page.getByRole('button', { name: /^(Resume|Restore)$/ }).first().waitFor({ state: 'detached' });
    },
  },
  { what: 'a session started from the palette', asks: START, ask: run, opened: isOpen },
  {
    what: 'a search hit',
    asks: RESUME,
    ask: async (page) => {
      const w = await ended('Was found');
      const { hostname } = (await http(ah, 'GET', '/api/state')).json() as { hostname: string };
      const excerpts = [{ seq: 1, msgId: null, role: 'user', at: 1, snippet: 'Count the boats' }];
      const hit = { kind: 'transcript', host: hostname, ref: w.uid, uid: w.uid, harness: 'claude', harnessId: w.harnessId, title: 'Was found', cwd: at('orbit-web'), at: 1, matches: 1, excerpts };
      await page.route((u) => ['/api/search', '/api/search/all'].includes(u.pathname), (route) => route.fulfill({ json: { enabled: true, building: false, results: [hit], total: 1, tookMs: 1, notes: [] } }));
      await page.evaluate(() => (location.hash = '#search'));
      await page.getByLabel('Search sessions and conversations').fill('boats');
      await page.locator('.search-excerpt', { hasText: 'Count the boats' }).click();
    },
    opened: isOpen,
  },
  {
    what: 'a past conversation picked in a blank session',
    asks: RESUME,
    phone: true,
    ask: async (page, gone) => {
      const w = await ended(gone ? 'Said before' : 'Said earlier');
      const blank = await launch(ah, 'claude', at('orbit-web'), `Blank ${gone}`);
      await page.evaluate((uid) => (location.hash = `#${uid}`), blank.uid);
      await page.locator('.empty-recent-row', { hasText: w.title }).tap();
    },
    opened: isOpen,
  },
  {
    what: 'a fork',
    asks: /\/api\/sessions\/[^/]+\/fork$/,
    ask: async (page, gone) => {
      const w = await launch(ah, 'claude', ah.project, `To copy ${gone}`);
      await say(ah, w.uid, 'Count the boats');
      await page.evaluate((uid) => (location.hash = `#${uid}`), w.uid);
      await page.waitForTimeout(600);
      await palette(page, 'Fork session');
      await page.locator('dialog.new-session[open]').getByRole('button', { name: 'Fork session' }).click();
    },
    opened: isOpen,
  },
  {
    what: 'a conversation carried on in another agent',
    asks: /\/api\/portable\/conversations\/[^/]+\/continue$/,
    ask: async (page, gone) => {
      const w = await launch(ah, 'claude', ah.project, `To carry on ${gone}`);
      await say(ah, w.uid, 'Count the boats');
      await page.evaluate((uid) => (location.hash = `#${uid}`), w.uid);
      await page.waitForTimeout(600);
      await palette(page, 'Continue in Codex');
      await page.locator('dialog.new-session[open]').getByRole('button', { name: 'Continue in Codex' }).click();
    },
    opened: isOpen,
  },
  {
    what: 'a session relaunched with another effort',
    asks: /\/api\/sessions\/[^/]+\/relaunch$/,
    // The old one has left the list by then, and the page has gone to the Inbox by itself.
    lasts: 2500,
    ask: async (page, gone) => {
      const uid = await codex(`To relaunch ${gone}`);
      await page.evaluate((uid) => (location.hash = `#${uid}`), uid);
      await relaunch(page);
    },
    opened: isOpen,
  },
  {
    what: "New session in a split's chooser",
    asks: START,
    ask: async (page) => {
      await palette(page, 'Split right');
      await page.locator('.pane-picker').getByText('New session…').click();
      await page.locator('.ns-screen').getByRole('button', { name: /^Start / }).click();
    },
    opened: (page, uid) => page.waitForFunction((uid) => [...document.querySelectorAll('.ws-root > .pane[data-tile]')].some((el) => el.getAttribute('data-tile')!.includes(uid)), uid),
  },
  { what: 'the scratchpad', asks: START, ask: (page) => palette(page, 'Scratchpad'), opened: (page) => page.locator('.scratchpad').waitFor() },
  {
    what: "a shell in a split's chooser",
    asks: START,
    ask: splitShell,
    opened: (page, uid) => page.waitForFunction((uid) => [...document.querySelectorAll('.ws-root > .pane[data-tile]')].some((el) => el.getAttribute('data-tile')!.includes(uid)), uid),
  },
  {
    what: "a Space's Chief of Staff",
    asks: START,
    ask: async (page, gone) => {
      const space = gone ? 'Harbour' : 'Launch';
      await page.getByRole('button', { name: space, exact: true }).click();
      await page.getByRole('button', { name: `${space} Space` }).click();
      await page.getByRole('menuitem', { name: 'Start Chief of Staff…' }).click();
      await page.locator('dialog.space-dialog[open]').getByRole('button', { name: 'Start Chief of Staff' }).click();
    },
    opened: isOpen,
  },
];

/** The page at the session in orbit-web, with that answer held until `answer`. */
async function asked(late: Pick<Late, 'asks' | 'phone'>) {
  const ctx = await browser.newContext(late.phone ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true } : { viewport: { width: 1600, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${ah.port}/#${await sessionIn('orbit-web')}`, { waitUntil: 'networkidle' });
  let answer = () => {};
  const answered = new Promise<void>((ok) => (answer = ok));
  let uid = '';
  await page.route((url) => late.asks.test(url.pathname), async (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    const res = await r.fetch();
    const said = await res.json();
    uid = said.uid ?? said.operation?.childUid;
    await answered;
    await r.fulfill({ response: res });
  });
  const came = () => until(async () => uid, 15_000, 'the host has started it');
  /** The answer, and time enough for what it would do. */
  const settled = async () => {
    answer();
    await until(async () => (await windows(ah)).some((w) => w.uid === uid), 15_000, 'it is in the list');
    await page.waitForTimeout(1500);
  };
  return { ctx, page, errors, came, answer: () => answer(), settled };
}

for (const late of LATE)
  for (const gone of [true, false])
    test(`${late.phone ? 'phone' : 'desktop'}: ${late.what} that comes late ${gone ? 'takes nobody to it who has gone elsewhere since' : 'opens for whoever waited'}`, { skip, timeout: 90_000 }, async () => {
      const { ctx, page, errors, came, answer, settled } = await asked(late);
      await late.ask(page, gone);
      const uid = await came();
      if (gone) {
        await page.keyboard.press('Escape');
        if (late.phone) await page.evaluate((uid) => (location.hash = `#${uid}`), await sessionIn('orbit-site'));
        else await goTo(page, 'orbit-site');
        await page.waitForTimeout(600);
        const was = await view(page);
        await settled();
        assert.deepEqual(await view(page), was);
        if (late.phone) assert.ok((await windows(ah)).some((w) => w.title === 'Blank true'), 'the blank one is left as it was');
      } else {
        if (late.lasts) await page.waitForTimeout(late.lasts);
        answer();
        await late.opened(page, uid);
      }
      assert.deepEqual(errors, []);
      await ctx.close();
    });

const FORK = { palette: 'Fork session', press: 'Fork session', asks: /\/api\/sessions\/[^/]+\/fork$/ };
const CONTINUE = { palette: 'Continue in Codex', press: 'Continue in Codex', asks: /\/api\/portable\/conversations\/[^/]+\/continue$/ };
const REFUSED = { status: 500, json: { error: 'No room for another session' } };
const FAILS = [
  { ...FORK, what: 'a fork', answer: REFUSED, why: 'No room for another session' },
  { ...FORK, what: 'a fork with a first message', words: 'Count the buoys', answer: REFUSED, why: 'No room for another session' },
  { ...FORK, what: 'a fork whose answer was lost', answer: null, why: /It may have started: look for it in the list first\.$/ },
  { ...CONTINUE, what: 'Continue in', answer: { json: { operation: { state: 'failed', error: 'No room for another session', childUid: null } } }, why: 'No room for another session' },
  { ...CONTINUE, what: 'Continue in that the host refused', answer: REFUSED, why: 'No room for another session' },
  { ...CONTINUE, what: 'Continue in whose answer was lost', answer: null, why: /It may have started: look for it in the list first\.$/ },
];
/** One session for them all: what fails leaves it as it was. */
let failing: Promise<string> | null = null;
const toFail = () =>
  (failing ??= (async () => {
    const w = await launch(ah, 'claude', ah.project, 'To fail');
    await say(ah, w.uid, 'Count the boats');
    return w.uid;
  })());
for (const fails of FAILS)
  for (const gone of [true, false])
    test(`desktop: ${fails.what} that couldn't start ${gone ? 'after its window was closed says so where you are, with the reason' : 'says so in its window, for whoever waited'}`, { skip, timeout: 60_000 }, async () => {
      const uid = await toFail();
      const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
      const page = await ctx.newPage();
      page.setDefaultTimeout(10_000);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      let answer = () => {};
      const answered = new Promise<void>((ok) => (answer = ok));
      let asked = 0;
      await page.route((url) => fails.asks.test(url.pathname), async (r) => {
        if (r.request().method() !== 'POST') return r.fallback();
        asked++;
        await answered;
        await (fails.answer ? r.fulfill(fails.answer) : r.abort());
      });
      await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'networkidle' });
      await palette(page, fails.palette);
      const form = page.locator('dialog.new-session[open]');
      if (fails.words) await form.getByRole('textbox', { name: 'First message for the fork' }).fill(fails.words);
      await form.getByRole('button', { name: fails.press }).click();
      await until(async () => asked === 1, 5000, 'it was asked');
      // Not the hidden line that says them to a screen reader.
      const notice = page.locator('.toast-stack .toast', { hasText: "Couldn't start the session" });
      if (gone) {
        await page.keyboard.press('Escape');
        await form.waitFor({ state: 'detached' });
        await goTo(page, 'orbit-site');
        await page.waitForTimeout(600);
        const was = await view(page);
        answer();
        await notice.getByText(fails.why).waitFor();
        assert.deepEqual(await view(page), was);
        const copy = notice.getByRole('button', { name: 'Copy its message' });
        assert.equal(await copy.count(), fails.words ? 1 : 0);
        if (fails.words) {
          await copy.click();
          await page.locator('.toast-stack').getByText('Copied its message').waitFor();
          assert.equal(await page.evaluate(() => navigator.clipboard.readText()), fails.words);
        }
      } else {
        answer();
        await form.getByRole('alert').waitFor();
        await page.waitForTimeout(300);
        assert.equal(await notice.count(), 0, 'once, where you are looking');
        assert.ok(await form.getByRole('button', { name: fails.press }).isEnabled(), 'and it can be tried again');
      }
      assert.deepEqual(errors, []);
      await ctx.close();
    });

test("desktop: a pane closed while a split's shell is on its way stays closed, and the shell goes into its chooser", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, came, settled } = await asked({ asks: START });
  await palette(page, 'In orbit-site', 'Meta+Enter');
  await page.locator('.ws-root > .pane[data-tile]').nth(1).waitFor();
  await splitShell(page);
  const uid = await came();
  await page.keyboard.press('Control+Shift+ArrowLeft');
  await palette(page, 'Close pane');
  await page.waitForTimeout(600);
  const { panes } = await view(page);
  assert.equal(panes.length, 2, 'one closed');
  await settled();
  const now = (await view(page)).panes;
  assert.equal(now.length, 2, `the closed one stays closed: ${now}`);
  assert.ok(now.some((p) => p!.includes(uid)), 'the shell has its pane');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: in a split, a session that comes late takes no pane from who has gone to another pane since', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, came, settled } = await asked({ asks: START });
  await palette(page, 'In orbit-site', 'Meta+Enter');
  await page.locator('.ws-root > .pane[data-tile]').nth(1).waitFor();
  await run(page);
  await came();
  await page.keyboard.press('Control+Shift+ArrowLeft');
  await page.waitForTimeout(600);
  const was = await view(page);
  await settled();
  assert.deepEqual(await view(page), was);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a session relaunched in a split comes back in its own pane, whichever has the focus by then', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors, came, settled } = await asked({ asks: /\/relaunch$/ });
  const old = await codex('To relaunch in a split');
  await page.evaluate((uid) => (location.hash = `#${uid}`), old);
  await page.waitForTimeout(600);
  await palette(page, 'In orbit-site', 'Meta+Enter');
  await page.locator('.ws-root > .pane[data-tile]').nth(1).waitFor();
  await page.waitForTimeout(600);
  const was = (await view(page)).panes;
  await relaunch(page, page.locator(`.ws-root > .pane[data-tile*="${old}"]`));
  const uid = await came();
  await page.locator('.ws-root > .pane[data-tile]').nth(1).click();
  await settled();
  const now = (await view(page)).panes;
  assert.equal(now.length, was.length, `as many panes: ${was} → ${now}`);
  assert.equal(now.filter((p) => p!.includes(uid)).length, 1, `it has one of them: ${now}`);
  assert.equal(now.filter((p) => !was.includes(p)).length, 1, `the other is as it was: ${was} → ${now}`);
  assert.deepEqual(errors, []);
  await ctx.close();
});
