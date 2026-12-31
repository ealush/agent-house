// What you asked for comes late: a session resumed, one started from the palette, the scratchpad, a shell
// in a split's chooser or from Worktrees, a Space's Chief of Staff. Gone elsewhere by then, you stay there, and it's in the
// list; still where you asked, it opens as it always did. A fork or "Continue in" that couldn't start says so
// where you are by then. A real host, its answer held on the way.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page, type Locator, type Route } from 'playwright-core';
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
  await within.getByRole('button', { name: /^Session settings(:|$)/ }).click();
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
    what: 'a shell in a folder, from Worktrees',
    asks: START,
    ask: async (page) => {
      await launch(ah, 'claude', ah.project, 'In a checkout');
      await page.locator('.side-foot').getByRole('button', { name: 'Worktrees' }).click();
      const dialog = page.locator('.worktrees-dialog[open]');
      const row = dialog.locator('.list-row').first();
      await row.hover();
      await row.getByRole('button', { name: 'Shell', exact: true }).click();
      await dialog.waitFor({ state: 'detached' });
    },
    opened: isOpen,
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

// From a row's menu. The host has made the fork and its dialog has closed: what's still to come is the list with it.
for (const gone of [true, false])
  test(`desktop: a fork that's made, its list late, ${gone ? 'takes nobody to it who has gone elsewhere since' : 'opens for whoever waited'}`, { skip, timeout: 90_000 }, async () => {
    const { ctx, page, errors, came, answer } = await asked({ asks: /\/api\/sessions\/[^/]+\/fork$/ });
    let listed!: () => void;
    const list = new Promise<void>((ok) => (listed = ok));
    let waits = false;
    const w = await launch(ah, 'claude', ah.project, `To copy from its row ${gone}`);
    await say(ah, w.uid, 'Count the boats');
    await page.locator('.side-session', { hasText: `To copy from its row ${gone}` }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Fork/ }).click();
    await page.locator('dialog.new-session[open]').getByRole('button', { name: 'Fork session' }).click();
    const uid = await came();
    await page.route('**/api/state', async (r) => ((waits = true), await list, r.fallback()));
    answer();
    await until(async () => waits, 10_000, 'the page asks for the list');
    await page.locator('dialog.new-session[open]').waitFor({ state: 'detached' });
    if (gone) {
      await goTo(page, 'orbit-site');
      await page.waitForTimeout(600);
      const was = await view(page);
      listed();
      await page.waitForTimeout(1500);
      assert.deepEqual(await view(page), was);
    } else {
      listed();
      await isOpen(page, uid);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });

/**
 * "Continue in" for a host that can't carry a conversation over itself: the page puts its words together, for New
 * session. Asked for in a session of its own, with what the host says of the conversation held until `answer`.
 */
async function continuedHere(label: string) {
  const w = await launch(ah, 'claude', ah.project, label);
  await say(ah, w.uid, 'Count the boats');
  const { ctx, page, errors } = await asked({ asks: START });
  await page.evaluate((uid) => (location.hash = `#${uid}`), w.uid);
  await page.waitForTimeout(600);
  await page.route('**/api/portable/conversations/*/preview', (r) => r.fulfill({ status: 404, json: { error: 'Not found' } }));
  let answer!: (how: 'said' | 'lost') => void;
  const answered = new Promise<'said' | 'lost'>((ok) => (answer = ok));
  let held = 0;
  await page.route((u) => u.pathname === `/api/sessions/${w.uid}/feed`, async (r) => (held++, (await answered) === 'said' ? r.fallback() : r.abort()));
  await palette(page, 'Continue in Codex');
  await until(async () => held > 0, 10_000, 'the page reads the conversation');
  return { ctx, page, errors, answer: (how: 'said' | 'lost' = 'said') => answer(how) };
}
const ready = (page: Page) => page.locator('.toast', { hasText: 'Ready to continue in Codex' });
const words = (page: Page) => page.locator('#ns-prompt');
const carried = (page: Page) => until(async () => /Count the boats/.test(await words(page).inputValue().catch(() => '')), 10_000, 'New session, with the conversation');

const newSession = (page: Page) => page.getByRole('button', { name: 'New session', exact: true }).first().click();
/** Closes New session and opens it again, with nothing of its own to say. */
async function openAgain(page: Page) {
  await page.keyboard.press('Escape');
  await words(page).waitFor({ state: 'detached' });
  await newSession(page);
  await words(page).waitFor();
}
/** What opens New session with words of its own, from a session where something was said. */
const sendTo = async (page: Page) => {
  await palette(page, 'Send to…');
  const send = page.locator('dialog.send-to[open]');
  await send.getByLabel('Message').fill('Look at the pier');
  await send.getByLabel('Session to send to').selectOption({ label: 'New session…' });
  await send.getByRole('button', { name: 'New session…' }).click();
  await until(async () => (await words(page).inputValue().catch(() => '')) === 'Look at the pier', 5000, 'New session, with what was sent to it');
};
/** What one closed with changes says, over a message left there. */
const closed = (page: Page) => page.locator('.toast', { hasText: 'Message closed' });
const GIVES = [
  { what: 'Send to…', open: sendTo },
  {
    what: 'a note',
    open: async (page: Page) => {
      const id = randomUUID();
      assert.ok((await http(ah, 'PUT', `/api/notes/${id}`, { body: { baseRevision: 0, writeId: randomUUID(), title: 'Pier', markdown: 'Look at the pier', project: null } })).status < 300);
      await page.evaluate((id) => (location.hash = `#notes/${id}`), id);
      await page.locator('.note-bar').getByRole('button', { name: 'More' }).click();
      await page.getByRole('menuitem', { name: /Start a session from this/ }).click();
      await until(async () => (await words(page).inputValue().catch(() => '')) === 'Look at the pier', 5000, 'New session, with the note');
    },
  },
  {
    what: 'Continue in with an older host',
    open: async (page: Page) => {
      await page.route('**/api/portable/conversations/*/preview', (r) => r.fulfill({ status: 404, json: { error: 'Not found' } }));
      await palette(page, 'Continue in Codex');
      await carried(page);
    },
  },
];
/** At a session where something was said; with `left` written in New session, and New session closed. */
async function withLeft(left: string) {
  const late = await asked({ asks: START });
  const uid = await toFail();
  await late.page.evaluate((uid) => (location.hash = `#${uid}`), uid);
  await late.page.waitForTimeout(600);
  if (left) {
    await newSession(late.page);
    await words(late.page).fill(left);
    await late.page.keyboard.press('Escape');
    await words(late.page).waitFor({ state: 'detached' });
  }
  return late;
}
for (const gives of GIVES)
  test(`desktop: a message left in New session is there again after ${gives.what} opened it with words of its own`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors } = await withLeft('Paint the buoys');
    await gives.open(page);
    await openAgain(page);
    assert.equal(await words(page).inputValue(), 'Paint the buoys');
    assert.equal(await closed(page).count(), 0, 'nothing of yours was in the other');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('desktop: Escape as soon as New session is drawn, opened by an answer, closes it', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, answer } = await continuedHere('At once');
  // Pressed as it comes into the page, before the page does anything else.
  await page.evaluate(() => {
    const seen = new MutationObserver(() => {
      if (!document.querySelector('#ns-prompt')) return;
      seen.disconnect();
      (window as unknown as { pressed: boolean }).pressed = true;
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    seen.observe(document.body, { subtree: true, childList: true });
  });
  answer();
  await page.waitForFunction(() => (window as unknown as { pressed?: boolean }).pressed, null, { timeout: 10_000 });
  await words(page).waitFor({ state: 'detached', timeout: 5_000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: one opened with words of its own over a message left in New session, changed and closed, comes back from its notice as it was', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await withLeft('Paint the buoys');
  await sendTo(page);
  const start = (agent: string) => page.locator('.ns-screen').getByRole('button', { name: `Start ${agent}` });
  await page.locator('.ns-screen').getByRole('radio', { name: 'Codex' }).click();
  await start('Codex').waitFor();
  await words(page).fill('Look at the pier today');
  await page.keyboard.press('Escape');
  await words(page).waitFor({ state: 'detached' });
  // Yours is open by then: it's set aside again.
  await newSession(page);
  await until(async () => (await words(page).inputValue().catch(() => '')) === 'Paint the buoys', 5000, 'yours');
  await closed(page).getByRole('button', { name: 'Open' }).click();
  await until(async () => (await words(page).inputValue().catch(() => '')) === 'Look at the pier today', 5000, 'the other, with its changes');
  await start('Codex').waitFor();
  await openAgain(page);
  assert.equal(await words(page).inputValue(), 'Paint the buoys');
  await closed(page).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a message left in New session is there again after one opened with words of its own has started', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, came, answer } = await withLeft('Paint the buoys');
  await sendTo(page);
  await page.locator('.ns-screen').getByRole('button', { name: /^Start / }).click();
  const uid = await came();
  answer();
  await isOpen(page, uid);
  await newSession(page);
  await words(page).waitFor();
  assert.equal(await words(page).inputValue(), 'Paint the buoys');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: one opened with words of its own over a message left in New session, closed and refused, gives its words back in its notice, and yours stay", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await withLeft('Paint the buoys');
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  let answer = () => {};
  const answered = new Promise<void>((ok) => (answer = ok));
  let held = 0;
  await page.route((u) => START.test(u.pathname), async (r) => (r.request().method() === 'POST' ? (held++, await answered, r.fulfill(REFUSED)) : r.fallback()));
  await sendTo(page);
  await page.locator('.ns-screen').getByRole('button', { name: /^Start / }).click();
  await until(async () => held > 0, 10_000, 'it was asked for');
  await goTo(page, 'orbit-site');
  await words(page).waitFor({ state: 'detached' });
  answer();
  await page.locator('.toast', { hasText: "Couldn't start the session" }).getByRole('button', { name: 'Copy its message' }).click();
  await page.locator('.toast-stack').getByText('Copied its message').waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Look at the pier');
  await newSession(page);
  await words(page).waitFor();
  assert.equal(await words(page).inputValue(), 'Paint the buoys');
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const given of [true, false])
  test(`desktop: a start whose folder turns out to be new after New session was closed says so where you are${given ? ', with its words, and the message left in New session stays' : ', and its message is there again'}`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors } = await withLeft(given ? 'Paint the buoys' : '');
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
    let answer = () => {};
    const answered = new Promise<void>((ok) => (answer = ok));
    let starts = 0;
    page.on('request', (r) => void (r.method() === 'POST' && START.test(new URL(r.url()).pathname) && starts++));
    await page.route('**/api/dir?*', async (r) => (await answered, r.fulfill({ json: { state: 'new', root: at('') } })));
    if (given) await sendTo(page);
    else {
      await newSession(page);
      await words(page).fill('Look at the pier');
    }
    await page.locator('.ns-screen').getByRole('button', { name: /^Start / }).click();
    await goTo(page, 'orbit-site');
    await words(page).waitFor({ state: 'detached' });
    answer();
    const notice = page.locator('.toast', { hasText: "Couldn't start the session" });
    await notice.getByText(/no folder .* yet/).waitFor();
    const copy = notice.getByRole('button', { name: 'Copy its message' });
    assert.equal(await copy.count(), given ? 1 : 0);
    if (given) {
      await copy.click();
      await page.locator('.toast-stack').getByText('Copied its message').waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Look at the pier');
    }
    await newSession(page);
    await words(page).waitFor();
    assert.equal(await words(page).inputValue(), given ? 'Paint the buoys' : 'Look at the pier');
    assert.equal(starts, 0, 'and nothing was started');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('desktop: with nothing left in New session, one opened with words of its own and closed is there again', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await withLeft('');
  await sendTo(page);
  await openAgain(page);
  assert.equal(await words(page).inputValue(), 'Look at the pier');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a conversation for an older host to carry on opens New session for whoever waited', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, answer } = await continuedHere('To hand on');
  answer();
  await carried(page);
  assert.equal(await ready(page).count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a conversation for an older host to carry on opens nothing over who has gone elsewhere: a notice says it is ready, and opens it', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, answer } = await continuedHere('To hand on later');
  await goTo(page, 'orbit-site');
  await page.waitForTimeout(600);
  const was = await view(page);
  answer();
  await page.waitForTimeout(1500);
  assert.deepEqual(await view(page), was);
  await ready(page).filter({ hasText: 'To hand on later' }).getByRole('button', { name: 'Open' }).click();
  await carried(page);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a conversation for an older host to carry on leaves the New session you opened meanwhile, and what you wrote in it', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, answer } = await continuedHere('To hand on after');
  await goTo(page, 'orbit-site');
  await newSession(page);
  await words(page).fill('Paint the buoys');
  answer();
  await page.waitForTimeout(1500);
  assert.equal(await words(page).inputValue(), 'Paint the buoys');
  await ready(page).getByRole('button', { name: 'Open' }).click();
  await carried(page);
  await openAgain(page);
  assert.equal(await words(page).inputValue(), 'Paint the buoys');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a conversation for an older host to carry on that could not be read says so where you are', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, answer } = await continuedHere('Not to be read');
  await goTo(page, 'orbit-site');
  await page.waitForTimeout(600);
  const was = await view(page);
  answer('lost');
  await page.locator('.toast', { hasText: "Couldn't read the conversation" }).waitFor();
  assert.deepEqual(await view(page), was);
  assert.equal(await ready(page).count(), 0);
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

/** A Space of its own, and Start Chief of Staff pressed in it; `answers` say what becomes of each request held. */
async function startChief(space: string, asks: RegExp, answers: ((r: Route) => Promise<unknown>)[]) {
  assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name: space, projects: [] } })).status, 201);
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let answer = () => {};
  const answered = new Promise<void>((ok) => (answer = ok));
  const asked: { id?: string; text?: string }[] = [];
  let creates = 0;
  page.on('request', (r) => void (r.method() === 'POST' && START.test(new URL(r.url()).pathname) && creates++));
  await page.route((url) => asks.test(url.pathname), async (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    const say = answers[Math.min(asked.length, answers.length - 1)];
    asked.push(r.request().postDataJSON());
    await answered;
    await say(r);
  });
  await page.goto(`http://localhost:${ah.port}/#${await sessionIn('orbit-web')}`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: space, exact: true }).click();
  await page.getByRole('button', { name: `${space} Space` }).click();
  await page.getByRole('menuitem', { name: 'Start Chief of Staff…' }).click();
  const form = page.locator('dialog.space-dialog[open]');
  await form.getByRole('textbox', { name: 'What it should do' }).fill('Keep the boats counted');
  await form.getByRole('button', { name: 'Start Chief of Staff' }).click();
  await until(async () => asked.length === 1, 15_000, 'it was asked');
  const notices = page.locator('.toast-stack .toast-text');
  return {
    ctx, page, errors, form, asked, answer: () => answer(), creates: () => creates, notices,
    /** Closes its window and goes elsewhere: where you are then. */
    leave: async () => {
      await page.keyboard.press('Escape');
      await form.waitFor({ state: 'detached' });
      await goTo(page, 'orbit-site');
      await page.waitForTimeout(600);
      return view(page);
    },
    says: async (words: string) => {
      await notices.filter({ hasText: words }).waitFor().catch(async () => assert.fail(`not said: ${words}; said: ${JSON.stringify(await notices.allTextContents())}`));
    },
    copied: async () => {
      await page.locator('.toast-stack').getByRole('button', { name: 'Copy its message' }).click();
      await page.locator('.toast-stack').getByText('Copied its message').waitFor();
      return page.evaluate(() => navigator.clipboard.readText());
    },
    chiefs: async () => (await windows(ah)).filter((w) => w.title === `Chief of Staff · ${space}`),
  };
}
const BRIEF = /\/api\/sessions\/[^/]+\/send$/;
const refuse = (error: string) => (r: Route) => r.fulfill({ status: 500, json: { error } });
const chiefBox = (page: Page) => page.locator('.composer textarea').first();

test('desktop: what a fork was to be told, changed while it was being made, is what its failure gives back; not copied, the notice still says why', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  // No clipboard, as over plain http: what's copied is caught, or refused.
  await page.addInitScript(() => {
    const w = window as unknown as { refuse: boolean; copied: string };
    w.refuse = true;
    const old = document.execCommand.bind(document);
    document.execCommand = (...a: Parameters<typeof old>) => !w.refuse && old(...a);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => (w.refuse ? Promise.reject(new Error('Not allowed')) : void (w.copied = t)) } });
  });
  let answer = () => {};
  const answered = new Promise<void>((ok) => (answer = ok));
  let asked = 0;
  await page.route((url) => FORK.asks.test(url.pathname), async (r) => (asked++, await answered, r.abort()));
  await page.goto(`http://localhost:${ah.port}/#${await toFail()}`, { waitUntil: 'networkidle' });
  await palette(page, 'Fork session');
  const form = page.locator('dialog.new-session[open]');
  const words = form.getByRole('textbox', { name: 'First message for the fork' });
  await words.fill('Count the buoys');
  await form.getByRole('button', { name: 'Fork session' }).click();
  await until(async () => asked === 1, 5000, 'it was asked');
  await words.fill('Count the buoys, then the boats');
  await page.keyboard.press('Escape');
  await form.waitFor({ state: 'detached' });
  answer();
  const notice = page.locator('.toast-stack .toast', { hasText: "Couldn't start the session" });
  const copy = notice.getByRole('button', { name: 'Copy its message' });
  await copy.waitFor();
  const why = (await notice.locator('.toast-detail').textContent())!;
  assert.match(why, /It may have started: look for it in the list first\.$/);
  // Refused twice: said, over the same reason, and said once.
  for (let n = 0; n < 2; n++) {
    await copy.click();
    await notice.getByText("Couldn't copy it.").waitFor();
    assert.equal(await notice.locator('.toast-detail').textContent(), `Couldn't copy it. ${why}`);
  }
  await page.evaluate(() => void ((window as unknown as { refuse: boolean }).refuse = false));
  await copy.click();
  await page.locator('.toast-stack').getByText('Copied its message').waitFor();
  assert.equal(await page.evaluate(() => (window as unknown as { copied: string }).copied), 'Count the buoys, then the boats');
  await ctx.close();
});

test("desktop: the page doesn't load itself again over a fork's message in its notice, New session never opened nor loaded", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  await page.route(/\/assets\/NewDialog-[^/]*\.js$/, (r) => r.abort());
  await page.route((url) => FORK.asks.test(url.pathname), (r) => r.fulfill(REFUSED));
  await page.goto(`http://localhost:${ah.port}/#${await toFail()}`, { waitUntil: 'networkidle' });
  // Failed only once its window has gone.
  let answer = () => {};
  const answered = new Promise<void>((ok) => (answer = ok));
  await page.route((url) => FORK.asks.test(url.pathname), async (r) => (await answered, r.fallback()));
  await palette(page, 'Fork session');
  const form = page.locator('dialog.new-session[open]');
  await form.getByRole('textbox', { name: 'First message for the fork' }).fill('Count the buoys');
  await form.getByRole('button', { name: 'Fork session' }).click();
  await page.keyboard.press('Escape');
  await form.waitFor({ state: 'detached' });
  await page.clock.install();
  answer();
  const copy = page.locator('.toast-stack').getByRole('button', { name: 'Copy its message' });
  await copy.waitFor();
  // A new build waits, and the page is put down.
  await page.route(`http://localhost:${ah.port}/`, async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, body: (await res.text()).replace(/<meta name="ah-build" content="[^"]*"/, '<meta name="ah-build" content="next-build"') });
  });
  const put = (state: string) =>
    page.evaluate((state) => {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      Object.defineProperty(document, 'hidden', { value: state === 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  let loads = 0;
  page.on('framenavigated', () => loads++);
  await page.clock.fastForward(60_000);
  await put('visible');
  await page.getByText('ah was updated').first().waitFor();
  await put('hidden');
  await new Promise((ok) => setTimeout(ok, 1500));
  assert.equal(loads, 0, 'no reload over the message');
  assert.ok(await copy.isVisible());
  await page.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});

for (const lost of [false, true])
  test(`desktop: a Chief of Staff ${lost ? 'whose answer was lost' : 'the host refused'} after its window was closed says so where you are, with what it should do to copy`, { skip, timeout: 60_000 }, async () => {
    const c = await startChief(lost ? 'Quay' : 'Pier', START, [lost ? (r) => r.abort() : refuse('No room for another session')]);
    // Changed while it was being started: it's these words that are nowhere else.
    await c.form.getByRole('textbox', { name: 'What it should do' }).fill('Keep the boats counted, then the buoys');
    const was = await c.leave();
    c.answer();
    await c.says("Couldn't start the Chief of Staff");
    await c.says(lost ? 'It may have started: look for it in the list first.' : 'No room for another session.');
    if (!lost) assert.equal(await c.notices.filter({ hasText: 'may have started' }).count(), 0);
    assert.deepEqual(await view(c.page), was);
    assert.equal(await c.copied(), 'Keep the boats counted, then the buoys');
    assert.deepEqual(c.errors, []);
    await c.ctx.close();
  });

for (const gone of [true, false])
  test(`desktop: a Chief of Staff that couldn't get its brief ${gone ? 'says so where you are' : 'opens for whoever waited'}, with the brief in its box`, { skip, timeout: 60_000 }, async () => {
    const c = await startChief(gone ? 'Mole' : 'Slip', BRIEF, [refuse('Its terminal is busy')]);
    const was = gone ? await c.leave() : null;
    c.answer();
    await c.says('The Chief of Staff started without its brief');
    await c.says('Its terminal is busy. The brief is in its message box, to send from there.');
    const [chief, ...more] = await c.chiefs();
    assert.ok(chief && !more.length, 'one Chief, in the list');
    if (was) {
      assert.deepEqual(await view(c.page), was);
      await c.page.evaluate((uid) => (location.hash = `#${uid}`), chief.uid);
    }
    await isOpen(c.page, chief.uid);
    const brief = c.asked[0].text!;
    assert.match(brief, /Keep the boats counted/);
    await until(async () => (await chiefBox(c.page).inputValue()).trim() === brief.trim(), 10_000, 'the brief is in its box');
    assert.equal(await c.copied(), brief);
    assert.equal(c.creates(), 1);
    assert.deepEqual(c.errors, []);
    await c.ctx.close();
  });

test("desktop: a Chief of Staff's brief that nobody can say arrived: look there first, then send it from its box", { skip, timeout: 60_000 }, async () => {
  const c = await startChief('Jetty', BRIEF, [(r) => r.abort()]);
  const was = await c.leave();
  c.answer();
  await c.says('The Chief of Staff may have started without its brief');
  await c.says("If it isn't there already, send it from its message box.");
  assert.equal(await c.notices.filter({ hasText: 'to send from there' }).count(), 0);
  assert.equal(new Set(c.asked.map((a) => a.id)).size, 1, 'asked under one id each time');
  assert.ok(c.asked.length > 1 && c.asked[0].id);
  assert.deepEqual(await view(c.page), was);
  assert.equal(await c.copied(), c.asked[0].text);
  const [chief] = await c.chiefs();
  await c.page.evaluate((uid) => (location.hash = `#${uid}`), chief.uid);
  await until(async () => (await chiefBox(c.page).inputValue()).trim() === c.asked[0].text!.trim(), 10_000, 'the brief is in its box');
  assert.deepEqual(c.errors, []);
  await c.ctx.close();
});

test("desktop: a Chief of Staff's brief whose answer was lost is asked again as the same one, and nothing is said", { skip, timeout: 60_000 }, async () => {
  const c = await startChief('Weir', BRIEF, [async (r) => (await r.fetch(), await r.abort()), (r) => r.fallback()]);
  c.answer();
  const [chief] = await until(async () => {
    const all = await c.chiefs();
    return all.length === 1 && c.asked.length === 2 && all;
  }, 15_000, 'asked again');
  await isOpen(c.page, chief.uid);
  assert.ok(c.asked[0].id && c.asked[0].id === c.asked[1].id, 'under one id');
  assert.equal(await c.notices.count(), 0);
  assert.equal(await chiefBox(c.page).inputValue(), '');
  assert.deepEqual(c.errors, []);
  await c.ctx.close();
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
