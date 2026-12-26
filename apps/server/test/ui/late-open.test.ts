// What you asked for comes late: a session resumed, one started from the palette, the scratchpad, a shell
// in a split's chooser, a Space's Chief of Staff. Gone elsewhere by then, you stay there, and it's in the
// list; still where you asked, it opens as it always did. A real host, its answer held on the way.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, startBed, windows } from '../fake-agents.ts';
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
const LATE: Late[] = [
  {
    what: 'a session resumed',
    asks: /\/api\/sessions\/[^/]+\/(resume|restore)$/,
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
async function asked(late: Pick<Late, 'asks'>) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${ah.port}/#${await sessionIn('orbit-web')}`, { waitUntil: 'networkidle' });
  let answer = () => {};
  const said = new Promise<void>((ok) => (answer = ok));
  let uid = '';
  await page.route((url) => late.asks.test(url.pathname), async (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    const res = await r.fetch();
    uid = (await res.json()).uid;
    await said;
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
    test(`desktop: ${late.what} that comes late ${gone ? 'takes nobody to it who has gone elsewhere since' : 'opens for whoever waited'}`, { skip, timeout: 60_000 }, async () => {
      const { ctx, page, errors, came, answer, settled } = await asked(late);
      await late.ask(page, gone);
      const uid = await came();
      if (gone) {
        await page.keyboard.press('Escape');
        await goTo(page, 'orbit-site');
        await page.waitForTimeout(600);
        const was = await view(page);
        await settled();
        assert.deepEqual(await view(page), was);
      } else {
        answer();
        await late.opened(page, uid);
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
