// Drive the built page with disposable state. Hold the POST until its optimistic row is visible.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { build } from 'vite';
import { CARET } from './caretKeys.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';
import { filterSays } from './filterMenu.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (file: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', file + '.json'), 'utf8'));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable']
  .find((p): p is string => !!p && existsSync(p));

test('a chief, a question and one queue from the Inbox through a mixed-script send', { skip: !executablePath && 'no Chromium' }, async (t) => {
  const dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : mkdtempSync(join(tmpdir(), 'ah-slice-'));
  if (!process.env.AH_UI_DIST) {
    t.after(() => rmSync(dist, { recursive: true, force: true }));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  const browser = withoutWorker(await chromium.launch({ executablePath }));
  t.after(() => browser.close());
  for (const width of [1440, 393]) {
    const page = await browser.newPage({ hasTouch: width < 500, viewport: { width, height: 852 } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const now = Math.floor(Date.now() / 1000);
    const state = fixture('state');
    const session = { ...state.windows[0], uid: 'bbe90020', name: 'Payments', title: 'Payments', agent: 'claude', launch: 'claude',
      feed: 'claude', harnessId: 'bbe90020', status: 'busy', busySince: now - 2, turnSince: now - 502, queued: 1, supervision: { role: 'chief' } };
    state.windows = [
      session,
      { ...session, uid: 'bbe90021', id: '@21', title: 'Retry tests', queued: 0, supervision: { role: 'worker', managedBy: session.uid } },
      { ...session, uid: 'bbe90022', id: '@22', title: 'Storage', queued: 0, supervision: null, status: 'waiting',
        ask: { kind: 'question', text: 'Where should sessions live?', options: [{ key: '1', label: 'Postgres' }] } },
    ];
    const feed = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false,
      entries: [{ role: 'assistant', id: 't1', seq: 1, at: now * 1000, step: 'message',
        parts: [{ type: 'tool_call', call: { id: 'c1', name: 'Bash', args: { command: 'pnpm test payments' } } }] }] };
    await overHttp(page);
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
    const queue = [{ id: 'earlier', text: 'Review refunds', enter: true, at: now - 120 }];
    const hold = Promise.withResolvers<void>();
    t.after(() => hold.resolve());
    const sent: string[] = [];
    const ids: string[] = [];
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.host !== 'ah.test') return route.abort();
      const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
      if (existsSync(path)) return route.fulfill({ path });
      const api = url.pathname;
      if (api.endsWith('/send')) {
        const { text, id } = route.request().postDataJSON();
        sent.push(text);
        ids.push(id);
        if (sent.length === 2) return route.fulfill({ status: 409, json: { error: 'Please retry.' } });
        await hold.promise;
        queue.push({ id, text, enter: true, at: now });
        return route.fulfill({ json: { outcome: 'queued', queueId: id, windowId: session.id, queued: 2, resumed: false } });
      }
      const json = api.endsWith('/queue') ? queue : api.endsWith('/state') ? state :
        api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities') :
        api === '/api/prompts' ? [] : api.endsWith('/prompts') ? { prompts: [] } :
        api.endsWith('/fs/list') ? { path: url.searchParams.get('path'), parent: null, entries: [] } :
        api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {};
      return route.fulfill({ json });
    });
    await page.goto('https://ah.test/');
    await page.locator('.card-needs', { hasText: 'Where should sessions live?' }).waitFor();
    const teams = page.locator('.team-disclosure');
    assert.match(await teams.innerText(), /1 worker · 1 working/);
    // A Chief's workers stand under it once you open them; that's kept.
    assert.equal(await page.locator('.team-rows').count(), 0);
    await teams.click();
    await page.locator('.team-rows .row', { hasText: 'Retry tests' }).waitFor();
    assert.equal((await teams.innerText()).trim(), '1 worker', 'open, its row says what it does');
    await page.reload();
    await page.locator('.team-rows .row', { hasText: 'Retry tests' }).waitFor();
    await teams.click();
    await page.locator('.team-rows').waitFor({ state: 'detached' });
    const row = page.locator('.session-entry-link').filter({ has: page.locator('.name', { hasText: 'Payments' }) });
    assert.equal(await row.locator('.queue-count').innerText(), '1 queued');
    assert.match(await row.locator('.working-time').innerText(), /^8m$/, 'no seconds in a list');
    // One question and the fixture's two job decisions need you; the filter counts who works, and its own line says who works under it; the two marks differ in colour.
    assert.match(await page.locator('.section-label', { hasText: 'Needs you' }).innerText(), /^Needs you\s*3$/);
    assert.deepEqual(await filterSays(page), ['All', 'Working 2', 'Finished 0', 'Held up 0']);
    const badge = page.locator(width > 500 ? '.nav-item .count' : '.tabbar .badge').first();
    assert.notEqual(await page.locator('main .working-time').first().evaluate((e) => getComputedStyle(e).color), await page.locator(width > 500 ? '.side-session .need-label' : '.tabbar .badge').first().evaluate((e) => getComputedStyle(e).backgroundColor), 'working and needs you are not the same colour');
    assert.equal(await badge.innerText(), '3', 'the badge is the same count');
    assert.equal(await page.locator('.need-open, .need-line').count(), 3, 'and each is on the page');
    await row.click();
    await page.locator('.tool-head', { hasText: 'Testing' }).click();
    await page.locator('.tool-body', { hasText: 'pnpm test payments' }).waitFor();
    await page.locator('.tool-head').click();
    await page.locator('.composer .queue-words', { hasText: 'Review refunds' }).waitFor();
    // Stop and the queue are at the box: the header doesn't say them again.
    await page.locator('.composer .send-btn.stop').waitFor();
    assert.equal(await page.locator('.session-head :is(.stop-btn, .queue-link)').count(), 0);
    if (width > 500) {
      // With a message waiting, Queue stands among the side panel's tabs, with its count.
      await page.getByRole('button', { name: 'Toggle panel' }).click();
      await page.locator('.side-panel').getByRole('tab', { name: /^Queue/ }).click();
      await page.locator('.queue-dock .queue-text').waitFor();
      assert.equal(await page.locator('.queue-text').count(), 1);
      await page.getByRole('button', { name: 'Close panel' }).click();
      await page.locator('.composer .queue-words').waitFor();
    }
    // A toast never covers what you type in: above the composer on a desktop, at the top on a phone.
    // A pointer that was already resting there doesn't keep it.
    if (width > 500) await page.mouse.move(width - 150, 852 - 200);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('ah:toast', { detail: 'Copied the link' })));
    await page.locator('.toast', { hasText: 'Copied the link' }).waitFor();
    const toast = (await page.locator('.toast-stack').boundingBox())!;
    const field = (await page.locator('form.composer').boundingBox())!;
    assert.ok(toast.y + toast.height <= field.y, `clear of the composer at ${width}px`);
    if (width < 500) assert.ok(toast.y < 852 / 3, 'at the top on a phone');
    else assert.ok(toast.y > 852 / 2, 'in the bottom corner on a desktop');
    await page.locator('.toast').waitFor({ state: 'detached' });
    const box = page.locator('.composer textarea');
    const message = 'בדוק את payments.ts\npnpm test';
    await box.fill(message);
    assert.equal(await box.getAttribute('dir'), 'ltr');
    await box.press(CARET.top);
    await box.press(CARET.takeRtlLine);
    assert.ok(await box.evaluate((e: HTMLTextAreaElement) => e.selectionStart !== e.selectionEnd));
    assert.equal(await box.getAttribute('dir'), 'rtl');
    if (width > 500) await box.press('Enter');
    else await page.locator('.composer .send-btn').click();
    // It's behind the one that waits at once, before the host has answered.
    await page.locator('.queue-behind', { hasText: '+1' }).waitFor();
    await page.locator('button.queue-fold').click();
    await page.locator('.queue-row.pending').waitFor();
    assert.equal(await page.locator('.queue-text').count(), 2);
    hold.resolve();
    await page.locator('.queue-row.pending').waitFor({ state: 'detached' });
    assert.deepEqual(sent, [message]);
    assert.deepEqual(await page.locator('.queue-text').allTextContents(), ['Review refunds', message]);
    const retry = 'Try the timeout case';
    await box.fill(retry);
    await page.locator('.composer .send-btn').click();
    const failed = page.locator('.msg.not-sent');
    await failed.waitFor();
    assert.equal(await box.inputValue(), '', 'it stands in the conversation, not in the box too');
    await failed.getByRole('button', { name: 'Send again' }).click();
    await page.locator('.queue-behind', { hasText: '+2' }).waitFor();
    await page.locator('.queue-fold[aria-expanded=false]').click();
    await page.locator('.queue-row:not(.pending) .queue-text', { hasText: retry }).waitFor();
    assert.equal(await failed.count(), 0);
    assert.deepEqual(sent, [message, retry, retry]);
    assert.ok(ids[1] && ids[1] === ids[2], 'retry keeps the id of the failed send');
    assert.deepEqual(await page.locator('.queue-text').allTextContents(), ['Review refunds', message, retry]);
    assert.deepEqual(errors, []);
    await page.close();
  }
});
