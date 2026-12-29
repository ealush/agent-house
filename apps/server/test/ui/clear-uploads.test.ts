// Settings → System → Uploads folder → Clear… : what the page asks before, and what it says was done.
// A host with uploads 3 keeps what's still needed, and the question says so; an older one deletes it all and is
// asked as it always was. When a job's words keep the whole folder, the page says which job.
// The built page over a host that isn't there. In Chromium, WebKit and Firefox.
// AH_CLEAR_SHOTS=<dir> also writes the PR's pictures (393 and 1440 wide).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { overHttp } from './overHttp.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (file: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', file + '.json'), 'utf8'));
const ENGINES = [['Chromium', chromium, chrome], ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()], ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()]] as const;
const browsers = new Map<string, Promise<Browser>>();
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
let made = '';
const shots = process.env.AH_CLEAR_SHOTS;

before(async () => {
  if (shots) mkdirSync(shots, { recursive: true });
  if (dist) return;
  dist = made = mkdtempSync(join(tmpdir(), 'ah-clear-uploads-'));
  await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
});
after(async () => {
  for (const b of browsers.values()) await (await b).close();
  if (made) rmSync(made, { recursive: true, force: true });
});

const base = fixture('state');
const KEEPS = 'Pasted and dropped files are deleted, also ones your conversations still show. Files a waiting message, draft, job, note or your recent prompts still need stay, and so does everything from the last day.';
const ALL = 'Everything in ~/.cache/ah/uploads is deleted.';
type Answer = { status?: number; json: Record<string, unknown> };

/** Settings → System over a host that announces `uploads`, whose Clear answers `answer`. `asked`: how often it was. */
async function at([name, type, path]: (typeof ENGINES)[number], { uploads = 3, answer = { json: { ok: true, removed: 12, kept: 5 } } as Answer, width = 1280 } = {}) {
  if (!browsers.has(name)) browsers.set(name, type.launch({ executablePath: path }).then(withoutWorker));
  const ctx = await (await browsers.get(name)!).newContext({ hasTouch: width < 500, viewport: { width, height: 860 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const state = { ...base, windows: [], jobs: null, features: { ...base.features, uploads } };
  const asked: string[] = [];
  await overHttp(page);
  await page.addInitScript((first) => {
    localStorage.setItem('ah.view', 'gui');
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor() {
        super();
        setTimeout(() => {
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(new MessageEvent('state', { data: JSON.stringify(first) }));
        }, 20);
      }
      close() { this.readyState = 2; }
    }
    window.EventSource = Events as unknown as typeof EventSource;
  }, state);
  // Before the page opens: a press must never reach a route that isn't stood in for yet.
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const file = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(file)) return route.fulfill({ path: file });
    const api = url.pathname;
    if (api === '/api/system/uploads/clear') {
      asked.push(route.request().method());
      return route.fulfill({ status: answer.status ?? 200, json: answer.json });
    }
    // The other cards of this page (version, hooks, launcher, logging) are a host's this one doesn't have.
    if (api.startsWith('/api/system/')) return route.fulfill({ status: 404, json: { error: 'not found' } });
    const json = api.endsWith('/queue') ? [] : api.endsWith('/state') ? state : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities') :
      api === '/api/prompts' ? [] : api.endsWith('/spaces') ? fixture('spaces') : api.endsWith('/jobs') ? { jobs: [] } : { commits: [], prompts: [], snapshots: [], tasks: [], notes: [] };
    return route.fulfill({ json }).catch(() => {});
  });
  await page.goto('https://ah.test/#settings/system');
  const row = page.locator('.set-row').filter({ has: page.locator('.name', { hasText: 'Uploads folder' }) });
  const button = page.getByRole('button', { name: 'Clear uploads folder' });
  await button.waitFor();
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ hasText: 'Clear the uploads folder?' });
  const shot = async (what: string) => {
    if (!shots) return;
    // Once what opens has opened: a dialog caught halfway shows the page through it.
    await page.evaluate(() => Promise.race([Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {}))), new Promise((done) => setTimeout(done, 1500))]));
    await page.screenshot({ path: join(shots, `${name.toLowerCase()}-${width}-${what}.png`) });
  };
  return { page, ctx, errors, asked, row, button, dialog, shot, note: () => row.locator('.sub').textContent() };
}

for (const engine of ENGINES) {
  const [name, , path] = engine;
  const skip = path && existsSync(path) ? false : `no ${name}`;
  describe(`${name}: clearing the uploads folder`, { skip, timeout: 120_000 }, () => {
    for (const width of [393, 1440]) {
      test(`${width} wide: the question says what stays, and the answer how many went and how many stay`, async () => {
        const { page, ctx, errors, asked, button, dialog, shot, note } = await at(engine, { width });
        try {
          assert.equal(await note(), 'Pasted and dropped files, in ~/.cache/ah/uploads');
          await button.click();
          await dialog.waitFor();
          assert.equal(await dialog.getByText(KEEPS, { exact: true }).count(), 1, await dialog.textContent() ?? '');
          assert.deepEqual(asked, [], 'nothing is asked of the host before the yes');
          // The whole question is on the screen, and so is its yes.
          const yes = dialog.getByRole('button', { name: 'Clear uploads' });
          const box = (await yes.boundingBox())!;
          assert.ok(box.y >= 0 && box.y + box.height <= 860 && box.x >= 0 && box.x + box.width <= width, JSON.stringify(box));
          await shot('question');
          await yes.click();
          await page.waitForFunction(() => document.querySelector('.set-row .sub')?.textContent?.startsWith('Deleted'), null, { timeout: 10_000 }).catch(() => {});
          assert.equal(await note(), 'Deleted 12 files. 5 stay: still needed, or newer than a day.');
          assert.deepEqual(asked, ['POST']);
          await shot('done');
          assert.deepEqual(errors, []);
        } finally { await ctx.close(); }
      });

      test(`${width} wide: a job on the whole folder: nothing went, and the page says which job`, async () => {
        const { ctx, errors, button, dialog, row, shot, note } = await at(engine, { width, answer: { json: { ok: true, removed: 0, kept: 17, held: { kind: 'job', title: 'Sort pictures' } } } });
        try {
          await button.click();
          await dialog.getByRole('button', { name: 'Clear uploads' }).click();
          await row.locator('.sub', { hasText: 'Nothing deleted' }).waitFor();
          assert.equal(await note(), 'Nothing deleted: the job “Sort pictures” works on the whole folder.');
          // The sentence is all there beside its button, not cut off.
          assert.equal(await row.locator('.sub').evaluate((e) => e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1), true);
          await shot('held');
          assert.deepEqual(errors, []);
        } finally { await ctx.close(); }
      });
    }

    test('a host from before uploads 3 deletes everything, and is asked and answered as it always was', async () => {
      const { ctx, errors, asked, button, dialog, row, note } = await at(engine, { uploads: 2, answer: { json: { ok: true, removed: 4 } } });
      try {
        await button.click();
        await dialog.waitFor();
        assert.equal(await dialog.getByText(ALL, { exact: true }).count(), 1, await dialog.textContent() ?? '');
        assert.equal(await dialog.getByText('still need stay').count(), 0);
        await dialog.getByRole('button', { name: 'Clear uploads' }).click();
        await row.locator('.sub', { hasText: 'Cleared' }).waitFor();
        assert.equal(await note(), 'Cleared 4 files from the uploads folder.');
        assert.deepEqual(asked, ['POST']);
        assert.deepEqual(errors, []);
      } finally { await ctx.close(); }
    });

    test('a no asks nothing of the host, and a Clear the host refuses says why', async () => {
      const refused = 'Clear stopped: /home/me/Spaces/Orbit/memory/locked.md could not be read (EACCES). Nothing was deleted.';
      const { page, ctx, errors, asked, button, dialog, note } = await at(engine, { answer: { status: 500, json: { error: refused } } });
      try {
        await button.click();
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await dialog.waitFor({ state: 'hidden' });
        assert.deepEqual(asked, []);
        await button.click();
        await dialog.getByRole('button', { name: 'Clear uploads' }).click();
        await page.getByText(refused).first().waitFor();
        assert.equal(await note(), 'Pasted and dropped files, in ~/.cache/ah/uploads', 'nothing is said to be deleted');
        assert.deepEqual(asked, ['POST']);
        assert.deepEqual(errors, []);
      } finally { await ctx.close(); }
    });
  });
}
