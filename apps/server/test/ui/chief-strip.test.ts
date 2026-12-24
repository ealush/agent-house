// A Chief with many workers: the bar under its header is one line, not rows over the conversation.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { build } from 'vite';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (file: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', file + '.json'), 'utf8'));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable']
  .find((p): p is string => !!p && existsSync(p));

test("a Chief's sixteen workers take one line, those that need you first; All shows every one", { skip: !executablePath && 'no Chromium' }, async (t) => {
  const dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : mkdtempSync(join(tmpdir(), 'ah-chief-strip-'));
  if (!process.env.AH_UI_DIST) {
    t.after(() => rmSync(dist, { recursive: true, force: true }));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  const browser = withoutWorker(await chromium.launch({ executablePath }));
  t.after(() => browser.close());
  const now = Math.floor(Date.now() / 1000);
  const state = fixture('state');
  const chief = { ...state.windows[0], uid: 'bbe90020', id: '@20', name: 'Chief', title: 'Agent house chief of staff', agent: 'claude', launch: 'claude',
    feed: 'claude', harnessId: 'bbe90020', status: 'idle', queued: 0, supervision: { role: 'chief' } };
  const statuses = ['idle', 'busy', 'idle', 'attention', 'waiting', 'idle', 'busy', 'idle', 'idle', 'idle', 'idle', 'idle', 'idle', 'idle', 'idle', 'idle'];
  state.windows = [
    chief,
    ...statuses.map((status, i) => ({ ...chief, uid: `bbe901${10 + i}`, id: `@${30 + i}`, name: `w${i}`, title: `Worker number ${i + 1} on a longer task`,
      harnessId: `bbe901${10 + i}`, status, limit: i === 2 ? 'Session limit · resets at 14:00' : null, supervision: { role: 'worker', managedBy: chief.uid } })),
  ];
  const feed = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, entries: [] };
  for (const width of [1440, 980]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(({ state, feed }) => {
      localStorage.setItem('ah.view', 'gui');
      class Events extends EventTarget {
        static CLOSED = 2;
        readyState = 1;
        constructor(url: string) {
          super();
          const transcript = url.includes('/feed/');
          setTimeout(() => {
            this.dispatchEvent(new Event('open'));
            this.dispatchEvent(new MessageEvent(transcript ? 'snapshot' : 'state', { data: JSON.stringify(transcript ? feed : state) }));
          }, 30);
        }
        close() { this.readyState = 2; }
      }
      window.EventSource = Events as unknown as typeof EventSource;
    }, { state, feed });
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.host !== 'ah.test') return route.abort();
      const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
      if (existsSync(path)) return route.fulfill({ path });
      const api = url.pathname;
      const json = api.endsWith('/queue') ? [] : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/state') ? state :
        api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities') :
        api === '/api/prompts' ? [] : api.endsWith('/prompts') ? { prompts: [] } :
        api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {};
      return route.fulfill({ json });
    });
    await page.goto(`https://ah.test/#${chief.uid}`);
    const bar = page.locator('.chief-subsessions-bar');
    await bar.waitFor();
    const chips = bar.locator('.subsession-chip-wrap');
    assert.equal(await chips.count(), 16);

    const one = await bar.boundingBox();
    assert.ok(one && one.height < 56, `${width}px: one line, not rows over the conversation (${one?.height}px)`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}px: nothing sticks out of the page`);
    const order = await chips.locator('.worker-chip .dot').evaluateAll((dots) => dots.map((d) => d.className.replace(/\bdot\b|\bpop\b/g, '').trim()));
    assert.deepEqual(order.slice(0, 4), ['waiting', 'busy', 'busy', 'attention'], 'who needs you, then who is working, first');

    // Every worker shows its state, or for one that's idle, no empty gap where a dot would be.
    const dots = await chips.locator('.worker-chip .dot').evaluateAll((dots) => dots.map((d) => {
      const style = getComputedStyle(d);
      // A fill (needs you, done, at its limit) or a ring (working).
      const painted = style.backgroundColor !== 'rgba(0, 0, 0, 0)' || style.boxShadow !== 'none';
      return { state: d.className, painted, width: d.getBoundingClientRect().width };
    }));
    for (const dot of dots) assert.ok(dot.painted || dot.width === 0, `${dot.state}: a dot that shows, or none (${dot.width}px)`);

    // The # is part of its worker's pill and puts the reference in the box.
    const firstPill = await chips.first().boundingBox();
    const firstHash = await chips.first().locator('.subsession-mention-btn').boundingBox();
    assert.ok(firstPill && firstHash && firstHash.x + firstHash.width <= firstPill.x + firstPill.width + 1, 'the # is inside its pill');
    await chips.first().locator('.subsession-mention-btn').click();
    await page.waitForFunction(() => /#bbe90114/.test(document.querySelector('.composer [contenteditable], .composer textarea')?.textContent || (document.querySelector('.composer textarea') as HTMLTextAreaElement | null)?.value || ''));

    // All shows every worker, wrapped; Less folds it back to its line.
    await bar.getByRole('button', { name: 'All' }).click();
    const all = await bar.boundingBox();
    assert.ok(all && one && all.height > one.height * 2, `All wraps the workers into rows (${all?.height}px)`);
    const last = await chips.last().boundingBox();
    assert.ok(last && all && last.y + last.height <= all.y + all.height + 1, 'every worker is in view');
    await bar.getByRole('button', { name: 'Less' }).click();
    assert.ok(((await bar.boundingBox())?.height ?? 99) < 56, 'and folds back to one line');

    // A worker: its menu names and opens its Chief, so no "Managed by" row says it.
    await page.goto(`https://ah.test/#bbe90111`);
    await page.locator('.session-head').getByRole('button', { name: 'More' }).click();
    const back = page.getByRole('menuitem', { name: /Open its Chief/ });
    await back.waitFor();
    assert.match(await back.innerText(), new RegExp(chief.title));
    assert.equal(await page.locator('.chief-subsessions-bar').isVisible(), false, `${width}px: no row repeating the Chief`);
    await back.click();
    await page.locator('.session-head .name', { hasText: chief.title }).waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  }
});
