// The header's Chat | Terminal stays where it's drawn. The branch's pull request stands beside it, and came once the
// host had found it: half a second late on a cold one, pushing "Terminal" aside under the pointer at every switch.
// A pull request that's known (the state lists it, or the host has said so before) is there from the first frame; a
// session without one has no room kept for it.
//
// Real page → disposable host (stand-in agents), its state given a pull request on the way → Chromium. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { cleanup } from '../helpers.ts';
import { launch, startBed } from '../fake-agents.ts';
import { chrome } from './reviewHost.ts';
import { overHttp } from './overHttp.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
/** Two on a branch with a pull request, one without. */
const uids: string[] = [];
const PULL = { number: 214, url: 'https://github.com/example/orbit/pull/214' };

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-header-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  ah = await startBed({}, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
  for (const label of ['First', 'Second', 'Without']) uids.push((await launch(ah, 'claude', ah.project, label)).uid);
});
after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** A page whose host finds a pull request 300 ms after it's asked; `listed`: the state has it as well. */
async function open(listed: boolean, reducedMotion: 'reduce' | 'no-preference' = 'no-preference') {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  // The state is read, not streamed (over either connection): a stand-in can answer it.
  await overHttp(page);
  await page.route('**/api/events*', (r) => r.abort());
  await page.route('**/api/state*', async (r) => {
    const res = await r.fetch();
    const state = await res.json();
    for (const w of state.windows ?? []) w.scm = { dirty: 0, pull: listed && uids.indexOf(w.uid) < 2 ? { ...PULL, state: 'open', checks: null } : null };
    await r.fulfill({ response: res, json: state });
  });
  await page.route('**/api/sessions/*/pull', async (r) => {
    await new Promise((done) => setTimeout(done, 300));
    await r.fulfill({ json: uids.slice(0, 2).some((u) => r.request().url().includes(u)) ? PULL : { number: null, url: null } });
  });
  await page.goto(`http://localhost:${ah.port}/#${uids[0]}`);
  await page.locator('.view-toggle.labels').waitFor();
  await page.locator('.header-review').waitFor();
  return { ctx, page };
}

/** Goes to `uid`; where Chat | Terminal is, and the pull request beside it, over the second from the first frame that has the new header. */
const arriving = (page: Page, uid: string) =>
  page.evaluate(
    (to) =>
      new Promise<string[]>((done) => {
        const old = document.querySelector('.view-toggle.labels');
        const seen = new Set<string>();
        let since = 0;
        const look = () => {
          const views = document.querySelector<HTMLElement>('.view-toggle.labels');
          if (views && views !== old) {
            since ||= performance.now();
            seen.add(`${Math.round(views.getBoundingClientRect().left)} ${document.querySelector('.header-review')?.textContent ?? 'none'}`);
          }
          if (!since || performance.now() - since < 1000) requestAnimationFrame(look);
          else done([...seen]);
        };
        location.hash = to;
        look();
      }),
    uid,
  );

for (const motion of ['no-preference', 'reduce'] as const) {
  test(`a pull request the state lists is in the header from the first frame, at every switch (motion: ${motion})`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open(true, motion);
    for (const uid of [uids[1], uids[0], uids[1]]) {
      const seen = await arriving(page, uid);
      assert.equal(seen.length, 1, `Chat | Terminal moved: ${seen.join(', ')}`);
      assert.match(seen[0], /#214/);
    }
    await page.unrouteAll({ behavior: 'wait' });
    await ctx.close();
  });
}

test('one only the host finds is there from the first frame once it has been, and a session without one keeps no room for it', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open(false);
  const withOne = await arriving(page, uids[1]);
  assert.match(withOne.at(-1)!, /#214/, 'found');
  for (const uid of uids.slice(0, 2)) assert.deepEqual(await arriving(page, uid), [withOne.at(-1)], 'known from then on');
  const without = await arriving(page, uids[2]);
  assert.equal(without.length, 1, `nothing comes, and nothing moves: ${without}`);
  assert.match(without[0], /none$/);
  assert.ok(parseInt(without[0], 10) > parseInt(withOne.at(-1)!, 10) + 40, 'its room went to the header');
  await page.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});
