// While you decide on a request, nothing lies over what it says. The hint of its answers ("Approve (Ctrl+Alt+Enter)"), shown at
// once by keyboard and half a second into a resting mouse, used to stand on the command just above them. It said the button's
// word again and its keys, so the answers have none: in the Inbox, in the chat and over the terminal. Their keys are in the list
// of all shortcuts, and a screen reader is told them where they're taken: on the session's own page.
// AH_UI_SHOTS=<dir> saves pictures.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Browser, type Locator, type Page } from 'playwright-core';
import { build } from 'vite';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (name: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', `${name}.json`), 'utf8'));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
const ENGINES = [['Chromium', chromium, chrome], ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()], ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()]] as const;
const SHOTS = process.env.AH_UI_SHOTS;
const now = Math.floor(Date.now() / 1000);

let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
before(async () => {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  if (dist) return;
  dist = mkdtempSync(join(tmpdir(), 'ah-hint-'));
  await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
});
after(() => {
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

const SHORT = './keys/rotate.sh';
const WRAPS = Array.from({ length: 5 }, (_, i) => `./keys/rotate.sh --region harbour-${i + 1} --keep 2`).join(' && ');
/** Longer than the eight lines a card shows of it: the rest is cut off. */
const LINES = Array.from({ length: 20 }, (_, i) => `./keys/rotate.sh --region harbour-${i + 1}`).join('\n');

/** What stands in place of Approve and Deny. */
const ONLY_DENY = { answerable: false, denies: true };
const ONLY_REPLY = { answerable: false };

function stateOf(commands: string[], other: object = {}) {
  const state = fixture('state');
  const one = state.windows[0];
  Object.assign(state, { review: null, interruptions: null, history: [], notices: null });
  state.windows = commands.map((command, i) => ({
    ...one, uid: `bbe9002${i}`, id: `@2${i}`, name: `Harbour ${i + 1}`, title: `Harbour ${i + 1}`, agent: 'claude', launch: 'claude', feed: 'claude', harnessId: `bbe9002${i}`, status: 'waiting', limit: null, queued: 0, unsent: 0, draft: null,
    supervision: null, pinned: false, lastActive: now - 60 * (i + 1), busySince: null, turnSince: now - 300, askId: `ask-${i}`, answerable: true, detail: `$ ${command}`,
    ask: { kind: 'command', text: `Bash command\n\n${command.split('\n').map((l) => `  ${l}`).join('\n')}\n  Rotate the API signing keys\n\nDo you want to proceed?` }, ...other,
  }));
  return state;
}
const FEED = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, entries: Array.from({ length: 12 }, (_, i) => ({ seq: i + 1, id: String(i + 1), role: i % 2 ? 'assistant' : 'user', step: 'message', at: now - 700 + i, parts: [{ type: 'text', text: 'Enough words here to take a line or two, on any screen.' }] })) };

async function open(browser: Browser, at: string, view: string, state: ReturnType<typeof stateOf>, viewport: { width: number; height: number }, keys: object = {}) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  await overHttp(page);
  const sent: string[] = [];
  await page.addInitScript((keys) => localStorage.setItem('ah.shortcuts.v1', JSON.stringify(keys)), keys);
  await page.addInitScript(({ feed, view, state }) => {
    localStorage.setItem('ah.view', view);
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        const talk = url.includes('/feed/');
        setTimeout(() => {
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(new MessageEvent(talk ? 'snapshot' : 'state', { data: JSON.stringify(talk ? feed : state) }));
        }, 10);
      }
      close() { this.readyState = 2; }
    }
    window.EventSource = Events as unknown as typeof EventSource;
  }, { feed: FEED, view, state });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    if (api.endsWith('/answer')) sent.push(route.request().postDataJSON().answer);
    return route.fulfill({ json: api.endsWith('/state') ? state : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
      : api.endsWith('/draft') ? { text: '', device: null, rev: 1, at: now } : /\/(projects|commands|files|chats|worktrees|complete|subscriptions|queue)$/.test(api) || api === '/api/prompts' ? [] : api.endsWith('/prompts') ? { prompts: [] } : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {} });
  });
  await page.goto(`https://ah.test/${at}`);
  return { ctx, page, sent };
}

/** The hint on the screen, and the words it lies on, anywhere on the page: those you'd see there without it (it lets the pointer through). */
const hint = (page: Page) => page.evaluate(() => {
  const tip = document.querySelector('.tooltip:popover-open');
  const shown = !!tip && getComputedStyle(tip).visibility !== 'hidden';
  const t = tip?.getBoundingClientRect();
  const on: string[] = [];
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = texts.nextNode(); shown && t && n; n = texts.nextNode()) {
    if (!n.nodeValue!.trim() || tip!.contains(n)) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const seen = [...range.getClientRects()].some((r) => {
      const [left, right, top, bottom] = [Math.max(r.left, t.left), Math.min(r.right, t.right), Math.max(r.top, t.top), Math.min(r.bottom, t.bottom)];
      if (right - left < 1 || bottom - top < 1) return false;
      return [0.1, 0.5, 0.9].some((x) => [0.1, 0.5, 0.9].some((y) => {
        const there = document.elementFromPoint(left + (right - left) * x, top + (bottom - top) * y);
        return !!there && (there === n!.parentElement || n!.parentElement!.contains(there));
      }));
    });
    if (seen) on.push(n.nodeValue!.trim().slice(0, 60));
  }
  for (const field of document.querySelectorAll('input, textarea')) {
    const r = field.getBoundingClientRect();
    if (shown && t && r.width && r.right > t.left && r.left < t.right && r.bottom > t.top && r.top < t.bottom) on.push('the field to write in');
  }
  return { says: tip?.textContent ?? null, shown, at: t && { left: t.left, top: t.top, width: t.width, height: t.height, right: t.right, bottom: t.bottom }, on };
});

const PLACES = [['the Inbox', '', 'gui', '.card-needs'], ['the chat', '#bbe90020', 'gui', '.gui .approval'], ['over the terminal', '#bbe90020', 'terminal', '.ask-banner']] as const;
const SIZES = [{ width: 1440, height: 900 }, { width: 1000, height: 700 }, { width: 800, height: 460 }];
const COMMANDS = [['short', [SHORT]], ['wrapped', [WRAPS]], ['20 lines', [LINES]], ['two requests', [SHORT, WRAPS]]] as const;

for (const [name, engine, executablePath] of ENGINES) {
  const skip = executablePath && existsSync(executablePath) ? false : `no ${name}`;
  for (const [what, at, view, card] of PLACES) {
    test(`${name}, ${what}: nothing lies over what a request says while an answer is reached or pointed at`, { skip, timeout: 200_000 }, async () => {
      const browser = withoutWorker(await engine.launch({ executablePath }));
      const wrong: string[] = [];
      let looked = 0;
      const look = async (page: Page, answer: Locator, says: string) => {
        for (const how of ['by keyboard', 'by a resting mouse']) {
          if (how === 'by keyboard') {
            await page.keyboard.press('Shift');
            await answer.focus();
          } else {
            await answer.evaluate((e) => (e as HTMLElement).blur());
            const r = (await answer.boundingBox())!;
            await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2, { steps: 3 });
            await page.waitForTimeout(700);
          }
          const h = await hint(page);
          looked++;
          if (h.on.length) wrong.push(`${says}, ${how}: "${h.says}" on ${JSON.stringify(h.on)}`);
          else if (h.shown) wrong.push(`${says}, ${how}: "${h.says}"`);
        }
        await page.mouse.move(2, 2);
      };
      try {
        for (const size of SIZES) for (const [which, commands] of COMMANDS) {
          const { ctx, page } = await open(browser, at, view, stateOf([...commands]), size);
          const on = page.locator(card).first();
          // By name: it's Approve and Deny, and nothing else.
          const answers = ['Approve', 'Deny'].map((n) => on.getByRole('button', { name: n, exact: true }));
          const room = await answers[0].waitFor({ timeout: 6000 }).then(() => true, () => false);
          // Too low for the card to show itself whole, it offers no answers there (its own rule).
          if (!room) { await ctx.close(); assert.ok(size.height < 600, `${what}: answers in a window ${size.height} high`); continue; }
          // The hints' own code comes once the page is idle.
          await page.waitForTimeout(1500);
          for (const [i, answer] of answers.entries()) await look(page, answer, `${size.width} x ${size.height}, ${which}, ${['Approve', 'Deny'][i]}`);
          if (SHOTS) {
            await answers[0].focus();
            await page.screenshot({ path: join(SHOTS, `${name}-${what}-${size.height}-${which}.png`.replaceAll(' ', '-')) });
          }
          await ctx.close();
        }
        // Reply, and a Deny that stands alone. (Submit, under a form of questions, keeps its hint: its keys stand nowhere else.)
        for (const [answer, other] of [['Reply', ONLY_REPLY], ['Deny', ONLY_DENY]] as const) {
          const { ctx, page } = await open(browser, at, view, stateOf([SHORT], other), SIZES[0]);
          const button = page.locator(card).first().getByRole('button', { name: answer, exact: true });
          await button.waitFor();
          await page.waitForTimeout(1500);
          await look(page, button, answer);
          await ctx.close();
        }
      } finally {
        await browser.close();
      }
      assert.deepEqual(wrong, []);
      assert.ok(looked >= 36, `both answers, both ways, in both larger windows at least (${looked})`);
    });

    test(`${name}, ${what}: a screen reader is told an answer's keys where they're taken, and only there`, { skip, timeout: 90_000 }, async (t) => {
      const browser = withoutWorker(await engine.launch({ executablePath }));
      try {
        // As they come, and as you changed them.
        for (const [keys, press, said] of [[{}, 'Control+Alt+Enter', 'Control+Alt+Enter'], [{ approve: [{ key: 'j', ctrl: true, alt: true }] }, 'Control+Alt+j', 'Control+Alt+j']] as const) {
          const { ctx, page, sent } = await open(browser, at, view, stateOf([SHORT]), SIZES[0], keys);
          const approve = page.locator(card).first().getByRole('button', { name: 'Approve', exact: true });
          await approve.waitFor();
          await page.waitForTimeout(1500);
          const told = await approve.getAttribute('aria-keyshortcuts');
          await page.locator('body').evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await page.keyboard.press(press);
          await page.waitForTimeout(1000);
          t.diagnostic(`${what}: ${press} sent ${JSON.stringify(sent)}, told ${told}`);
          assert.deepEqual([told, sent], at ? [said, ['approve']] : [null, []]);
          // And they stand in the list of all shortcuts.
          await page.keyboard.press('Control+Shift+Slash');
          const row = page.locator('.keymap-table tr', { has: page.locator('.keymap-name', { hasText: /^Approve$/ }) });
          await row.waitFor();
          assert.deepEqual((await row.locator('.keymap-keys kbd').allInnerTexts()).map((k) => k.toLowerCase()).slice(0, 2), ['ctrl', 'alt']);
          assert.match((await row.locator('.keymap-keys kbd').last().innerText()).toLowerCase(), press.endsWith('j') ? /^j$/ : /↵|enter/);
          await ctx.close();
        }
      } finally {
        await browser.close();
      }
    });
  }
}
