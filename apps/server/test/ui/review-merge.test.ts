// Merging from the Review list: real page → disposable host → a stand-in GitHub (`gh` on
// PATH, pull requests in a JSON file, a real git remote). A stack's card merges just the
// next layer, or the whole stack, without opening the stack first. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions } from 'playwright-core';
import { startAh, cleanup, http, until, type Ah } from '../helpers.ts';
import { pr, world } from '../reviewWorld.ts';
import { markReviewed } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_REVIEW_MERGE_SHOTS;
let ah: Ah;
let browser: Browser;
let scratch: string;
let w: Awaited<ReturnType<typeof world>>;
let stackId: string;

const prs = () => JSON.parse(readFileSync(w.stateFile, 'utf8')).prs as { number: number; state: string }[];
const stateOf = (n: number) => prs().find((p) => p.number === n)?.state;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-review-merge-'));
  // main ← #1 base ← #2 feat ← #3 docs, with checks passing on each.
  w = await world(scratch);
  w.g('checkout', '-q', '-b', 'base');
  await w.commit('b.ts', 'export const b = 1;\n', 'base');
  const h1 = w.publish('base', 1);
  w.g('checkout', '-q', '-b', 'feat');
  await w.commit('c.ts', 'export const c = () => 1;\n', 'feat');
  const h2 = w.publish('feat', 2);
  w.g('checkout', '-q', '-b', 'docs');
  await w.commit('README.md', '# c\n', 'docs');
  const h3 = w.publish('docs', 3);
  writeFileSync(w.stateFile, JSON.stringify({ prs: [pr(1, 'base', 'main', h1, { title: 'Add b' }), pr(2, 'feat', 'base', h2, { title: 'Add c' }), pr(3, 'docs', 'feat', h3, { title: 'Document c' })], threads: [], remote: w.remote, viewer: 'someone-else' }));

  const dist = join(scratch, 'dist');
  execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = { AH_DIST: process.env.AH_DIST, PATH: process.env.PATH, AH_GH_STATE: process.env.AH_GH_STATE };
  process.env.AH_DIST = dist;
  process.env.PATH = `${w.bin}:${saved.PATH}`;
  process.env.AH_GH_STATE = w.stateFile;
  try {
    ah = await startAh({ auth: { mode: 'off' }, projectRoots: [w.local] });
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  const made = await http(ah, 'POST', '/api/review/stacks', { body: { root: w.local, pr: 1 } });
  assert.equal(made.status, 200, made.body);
  stackId = made.json().id;
  assert.deepEqual(made.json().layers.map((l: { pr: number }) => l.pr), [1, 2, 3]);
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
  if (shots) mkdirSync(shots, { recursive: true });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function open(options: BrowserContextOptions, theme = 'light') {
  for (const previous of browser.contexts()) await previous.close();
  const ctx = await browser.newContext(options);
  const errors: string[] = [];
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((t) => {
    localStorage.setItem('ah.view', 'gui');
    localStorage.setItem('ah.theme', t);
  }, theme);
  await page.goto(`http://localhost:${ah.port}/#review`, { waitUntil: 'domcontentloaded' });
  const card = page.locator('.stack-row').filter({ hasText: 'proj' });
  await card.waitFor({ timeout: 20_000 });
  return { ctx, page, card, errors };
}

for (const [name, options] of [['phone', devices['iPhone 15 Pro']], ['desktop', { viewport: { width: 1440, height: 900 } }]] as const)
  test(`${name}: a merge GitHub can't be read about says that, with why, and never that it failed`, { skip, timeout: 120_000 }, async () => {
    const { ctx, page, errors } = await open(options);
    // The host's own words for it (server/review.test.ts holds when it says them), on the last layer, while nothing here has merged yet.
    let unread = true;
    const why = 'GitHub had trouble answering (HTTP 502)';
    await page.route(`**/api/review/stacks/${stackId}`, async (route) => {
      const res = await route.fetch();
      const stack = (await res.json()) as { layers: { pr: number; needs: string; mergeUnread?: string; gates: { key: string; ok: boolean; detail?: string }[] }[] };
      const l = stack.layers.find((x) => x.pr === 3)!;
      l.needs = 'merging';
      if (unread) l.mergeUnread = why;
      const gate = l.gates.find((g) => g.key === 'mergeable');
      if (gate) Object.assign(gate, { ok: false, detail: unread ? "Can't read how its merge is going" : 'GitHub is merging it' });
      await route.fulfill({ response: res, json: stack });
    });
    await page.goto(`http://localhost:${ah.port}/#review/${stackId}/3`);
    const band = page.locator('.layer-band', { hasText: 'asked to merge it' });
    await band.waitFor({ timeout: 20_000 });
    assert.equal((await band.innerText()).trim(), `GitHub was asked to merge it. How it's going can't be read right now, and ah keeps asking: ${why}.`);
    assert.equal(await page.getByText(/didn't merge|failed to merge|Couldn't merge/).count(), 0);
    if (shots) await page.waitForTimeout(500).then(() => page.screenshot({ path: join(shots, `${name}-merge-unread.png`) }));
    // Read again: it's merging, as before.
    unread = false;
    await page.reload();
    await page.locator('.layer-band', { hasText: 'GitHub is merging it. ah sees it land.' }).waitFor({ timeout: 20_000 });
    assert.deepEqual(errors, []);
    await page.unrouteAll({ behavior: 'wait' });
    await ctx.close();
  });

test('desktop: a stack card merges just the next layer, and the rest stays in review', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, card, errors } = await open({ viewport: { width: 1280, height: 860 } });
  if (shots) await page.screenshot({ path: join(shots, 'desktop-list.png') });
  // Its actions come with the pointer on the row.
  await card.hover();
  await card.getByRole('button', { name: /^Merge / }).click();
  const dialog = page.locator('dialog.review-merge-stack');
  await dialog.waitFor();
  // Nothing marked reviewed yet: the merge stops at the first layer you haven't reviewed, as the app's does.
  await dialog.locator('.land-row.unreviewed').first().waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Merge', exact: true }).isDisabled(), true);
  assert.match((await dialog.locator('.land-row.unreviewed .land-note').first().innerText()) ?? '', /Not marked reviewed\s+[0-9a-f]{7}/);
  if (shots) await dialog.screenshot({ path: join(shots, 'desktop-dialog-held.png') });
  // Marking them reviewed as it merges is yours to ask for, and names each head it marks.
  const optIn = dialog.getByRole('checkbox', { name: /^Mark .* reviewed at the versions? shown/ });
  const heads = await dialog.locator('.land-row:has(.land-head)').allInnerTexts();
  assert.equal(heads.length, 3);
  for (const h of heads) assert.match(h, /#\d[\s\S]*[0-9a-f]{7}/, `a head: ${h}`);
  // The rail as beside a layer: main at the foot, the next to land just above it.
  assert.match(heads.at(-1)!, /#1\b/);
  assert.match((await dialog.locator('.stack-land > li').last().textContent()) ?? '', /main/);
  await optIn.check();
  const scope = dialog.getByRole('radiogroup', { name: 'What lands' });
  await scope.getByRole('radio', { name: 'All 3' }).waitFor();
  assert.equal(await scope.getByRole('radio', { name: 'All 3' }).getAttribute('aria-checked'), 'true', 'the whole stack, until you say otherwise');
  if (shots) await dialog.screenshot({ path: join(shots, 'desktop-dialog-all.png') });
  await scope.getByRole('radio', { name: /^Just / }).click();
  assert.equal(await dialog.locator('.land-row.stays').count(), 2, 'the two above it stay');
  assert.match((await dialog.locator('.land-row.stays .land-note').first().textContent()) ?? '', /Stays in review/);
  if (shots) await dialog.screenshot({ path: join(shots, 'desktop-dialog-next.png') });
  await dialog.getByRole('button', { name: /^Mark reviewed & merge/ }).click();
  await dialog.waitFor({ state: 'detached', timeout: 60_000 });
  assert.equal(stateOf(1), 'MERGED');
  assert.equal(stateOf(2), 'OPEN', 'only the next layer landed');
  assert.equal(stateOf(3), 'OPEN');
  await until(async () => /1 of 3 merged/.test((await card.textContent()) ?? ''), 20_000, 'the card says one landed');
  if (shots) await page.screenshot({ path: join(shots, 'desktop-list-after.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a merge that stops partway stays on screen until it is put away: what is merged, where it stopped, what is not', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, card, errors } = await open({ viewport: { width: 1280, height: 860 } });
  await card.hover();
  await card.getByRole('button', { name: /^Merge / }).click();
  const dialog = page.locator('dialog.review-merge-stack');
  await dialog.getByRole('checkbox', { name: /^Mark .* reviewed at the versions? shown/ }).check();
  // GitHub takes the first of the two left and refuses the next. Nothing lands here: the answer is all the dialog has.
  await page.route(`**/api/review/stacks/${stackId}/merge`, (r) => r.fulfill({ json: { merged: [2], restack: [], waiting: null, stopped: { pr: 3, why: 'GitHub says a check is required.' }, next: 3 } }));
  await dialog.getByRole('button', { name: /^Mark reviewed & merge/ }).click();
  const said = dialog.getByRole('alert');
  await said.waitFor();
  assert.equal(await said.innerText(), "Merged #2 into main, then stopped at #3: GitHub says a check is required. #3 isn't merged.");
  // Longer than a toast stays.
  await page.waitForTimeout(5000);
  assert.equal(await said.isVisible(), true);
  if (shots) await dialog.screenshot({ path: join(shots, 'desktop-dialog-partway.png') });
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const [name, options] of [['phone', devices['iPhone 15 Pro']], ['desktop', { viewport: { width: 1280, height: 860 } }]] as const)
  test(`${name}: while it merges, the dialog shows what you confirmed, not the stack as the merge changes it`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors } = await open(options);
    const api = `/api/review/stacks/${stackId}`;
    // The stack's own page, which reads the stack again at each change of it.
    await page.goto(`http://localhost:${ah.port}/#review/${stackId}`);
    await page.getByRole('button', { name: 'Merge the stack…' }).click();
    const dialog = page.locator('dialog.review-merge-stack');
    const optIn = dialog.getByRole('checkbox', { name: /^Mark .* reviewed at the versions? shown/ });
    await optIn.check();
    await dialog.getByRole('radio', { name: 'Just #2' }).click();
    // A merge begins by marking its layers reviewed, then waits for GitHub: here until it's let go. Nothing lands.
    let letGo!: () => void;
    let letRead = () => {};
    const held = new Promise<void>((done) => (letGo = done));
    await page.route(`**${api}/merge`, async (r) => {
      await held;
      await r.fulfill({ json: { merged: [], restack: [], waiting: null, stopped: { pr: 2, why: 'GitHub says a check is required.' }, next: 2 } });
    });
    const shown = () => dialog.evaluate((el) => [el.querySelector('.stack-land')!.textContent, el.querySelector('.mark-opt')?.textContent, el.querySelector('.merge-note')?.textContent ?? null, (el as HTMLElement).offsetHeight]);
    await page.waitForTimeout(500);
    const confirmed = await shown();
    await dialog.getByRole('button', { name: /^Mark reviewed & merge #2/ }).click();
    await dialog.getByRole('button', { name: 'Merging…' }).waitFor();
    // The page has the marked stack once it asked for it and got it.
    const reread = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith(api) && r.ok());
    assert.equal(await markReviewed(ah, stackId, 2), 200);
    await (await reread).finished();
    await page.waitForTimeout(500);
    try {
      assert.deepEqual(await shown(), confirmed);
      assert.equal(await optIn.isChecked(), true);
      if (shots) await page.screenshot({ path: join(shots, `${name}-dialog-merging.png`) });
      // Refused: now it's the stack as it is, which can be asked for again. That stack is slow to come: until
      // it's here the merge isn't answered, and then what stopped it and its list are there at once.
      let asked!: () => void;
      const reading = new Promise<void>((done) => (asked = done));
      const slow = new Promise<void>((done) => (letRead = done));
      await page.route(`**${api}`, async (r) => {
        asked();
        await slow;
        await r.continue();
      });
      await dialog.evaluate((el) => {
        const seen: { button: string; row: string }[] = ((window as unknown as { seen: unknown }).seen = []);
        new MutationObserver(() => {
          if (!el.querySelector('[role=alert]')) return;
          seen.push({ button: el.querySelector('[type=submit]')!.textContent!, row: [...el.querySelectorAll('.land-row')].find((r) => r.textContent!.includes('#2'))!.textContent! });
        }).observe(el, { subtree: true, childList: true, characterData: true });
      });
      letGo();
      await reading;
      await page.waitForTimeout(300);
      assert.deepEqual([await dialog.getByRole('alert').count(), await dialog.getByRole('button', { name: 'Merging…' }).count()], [0, 1], 'not said before its list is here');
      letRead();
      await dialog.getByRole('alert').filter({ hasText: 'Nothing merged: it stopped at #2' }).waitFor();
      const seen = await page.evaluate(() => (window as unknown as { seen: { button: string; row: string }[] }).seen);
      assert.ok(seen.length > 0);
      for (const at of seen) {
        assert.match(at.button, /^Merge #2/);
        assert.match(at.row, /Ready/);
      }
    } finally {
      letGo();
      letRead();
      await http(ah, 'POST', `${api}/layers/2/approve`, { body: { approved: false } });
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('a push while the merge dialog is open: nothing is marked or merged, and the tick is for the heads it named', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, card, errors } = await open({ viewport: { width: 1280, height: 860 } });
  await card.hover();
  await card.getByRole('button', { name: /^Merge / }).click();
  const dialog = page.locator('dialog.review-merge-stack');
  const optIn = dialog.getByRole('checkbox', { name: /^Mark .* reviewed at the versions? shown/ });
  await optIn.check();
  w.g('checkout', '-q', 'docs');
  await w.commit('README.md', '# c, and more\n', 'one more thing');
  const pushed = w.publish('docs', 3);
  const now = JSON.parse(readFileSync(w.stateFile, 'utf8'));
  now.prs.find((p: { number: number }) => p.number === 3).headRefOid = pushed;
  writeFileSync(w.stateFile, JSON.stringify(now));
  await dialog.getByRole('button', { name: /^Mark reviewed & merge all 2/ }).click();
  await dialog.getByRole('alert').filter({ hasText: `a new commit landed on #3 (${pushed.slice(0, 7)})` }).waitFor({ timeout: 30_000 });
  assert.deepEqual([stateOf(2), stateOf(3)], ['OPEN', 'OPEN']);
  const layers = (await http(ah, 'GET', `/api/review/stacks/${stackId}`)).json().layers as { pr: number; approved: boolean }[];
  assert.deepEqual(layers.filter((l) => l.pr !== 1).map((l) => l.approved), [false, false], 'nothing is marked');
  // The new head shows in the dialog, and saying yes to it is yours to do again.
  await dialog.locator('.land-head').filter({ hasText: pushed.slice(0, 7) }).waitFor({ timeout: 30_000 });
  assert.equal(await optIn.isChecked(), false);
  if (shots) await dialog.screenshot({ path: join(shots, 'desktop-dialog-moved.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('another client puts a pull request into the stack while the merge dialog is open: nothing merges, the new list shows, and it asks again', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, card, errors } = await open({ viewport: { width: 1280, height: 860 } });
  await card.hover();
  await card.getByRole('button', { name: /^Merge / }).click();
  const dialog = page.locator('dialog.review-merge-stack');
  const optIn = dialog.getByRole('checkbox', { name: /^Mark .* reviewed at the versions? shown/ });
  await optIn.check();
  // #5 comes between #2 and #3, and is reviewed: no gate would hold it back.
  w.g('checkout', '-q', '-b', 'slipped', 'feat');
  await w.commit('e.ts', 'export const e = 1;\n', 'slipped in');
  const now = JSON.parse(readFileSync(w.stateFile, 'utf8'));
  now.prs.push(pr(5, 'slipped', 'feat', w.publish('slipped', 5), { title: 'Slipped in' }));
  writeFileSync(w.stateFile, JSON.stringify(now));
  const api = `/api/review/stacks/${stackId}`;
  assert.equal((await http(ah, 'POST', `${api}/sync`, { body: {} })).status, 200);
  assert.equal((await http(ah, 'PATCH', api, { body: { order: [1, 2, 5, 3] } })).status, 200);
  assert.equal(await markReviewed(ah, stackId, 5), 200);
  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`${api}/merge`));
  await dialog.getByRole('button', { name: /^Mark reviewed & merge all 2/ }).click();
  assert.deepEqual((await sent).postDataJSON().plan.map((x: { pr: number; head: string }) => [x.pr, x.head.length]), [[2, 40], [3, 40]], 'it sends what it listed');
  const alert = dialog.getByRole('alert').filter({ hasText: 'the stack changed since you confirmed: #5 would land too' });
  await alert.waitFor({ timeout: 30_000 });
  assert.match(await alert.innerText(), /^Nothing merged: .* Check it, then merge again\.$/);
  assert.deepEqual([2, 3, 5].map(stateOf), ['OPEN', 'OPEN', 'OPEN']);
  assert.equal(await dialog.locator('.land-row').count(), 3, 'the list is the stack as it is now');
  // Saying yes to it is yours to do again, and what's new in it is said.
  assert.equal(await optIn.isChecked(), false);
  await optIn.check();
  await dialog.getByRole('button', { name: /^Mark reviewed & merge all 3/ }).waitFor();
  assert.match(await dialog.locator('.land-row').filter({ hasText: '#5' }).innerText(), /Wasn't in the list you confirmed/);
  assert.equal(await dialog.getByText("Wasn't in the list you confirmed").count(), 1);
  const ink = (row: string) => dialog.locator('.land-row').filter({ hasText: row }).locator('.land-why').evaluate((el) => getComputedStyle(el).color);
  assert.notEqual(await ink('#5'), await ink('#2'), 'and it does not read as one of the ready');
  if (shots) await dialog.screenshot({ path: join(shots, 'desktop-dialog-changed.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
  assert.equal((await http(ah, 'DELETE', `${api}/layers/5`)).status, 200);
  const after = JSON.parse(readFileSync(w.stateFile, 'utf8'));
  after.prs = after.prs.filter((p: { number: number }) => p.number !== 5);
  writeFileSync(w.stateFile, JSON.stringify(after));
});

test('the tick names what it marks, also once the next layer is reviewed and the one above it is not', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, card, errors } = await open({ viewport: { width: 1280, height: 860 } });
  const api = `/api/review/stacks/${stackId}`;
  await card.hover();
  await card.getByRole('button', { name: /^Merge / }).click();
  const dialog = page.locator('dialog.review-merge-stack');
  const words = () => dialog.locator('.mark-opt').innerText();
  const press = (name: RegExp) => dialog.getByRole('button', { name }).click();
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('radio', { name: 'Just #2' }).click();
  assert.equal(await words(), 'Mark #2 reviewed at the version shown, and merge it');
  // The merge marks #2, then GitHub refuses it: #2 is reviewed, #3 isn't, and "Just #2" was the choice.
  await page.route(`**${api}/merge`, async (r) => {
    assert.equal(await markReviewed(ah, stackId, 2), 200);
    await r.fulfill({ json: { merged: [], restack: [], waiting: null, stopped: { pr: 2, why: 'GitHub says a check is required.' }, next: 2 } });
  });
  await press(/^Mark reviewed & merge #2/);
  await dialog.getByRole('alert').waitFor();
  try {
    await dialog.getByRole('button', { name: 'Merge #2', exact: true }).waitFor();
    assert.equal(await words(), 'Mark #3 reviewed at the version shown, and merge it');
    // Ticked, #3 is in it.
    await dialog.getByRole('checkbox').check();
    assert.equal(await dialog.getByRole('radio', { name: 'All 2' }).getAttribute('aria-checked'), 'true');
    assert.equal(await words(), 'Mark #3 reviewed at the version shown, and merge it');
    await dialog.getByRole('button', { name: 'Mark reviewed & merge all 2' }).waitFor();
    // Just #2 again: there's nothing to mark, so nothing to tick.
    await dialog.getByRole('radio', { name: 'Just #2' }).click();
    await dialog.getByRole('button', { name: 'Merge #2', exact: true }).waitFor();
    assert.equal(await dialog.getByRole('checkbox').count(), 0);
  } finally {
    await http(ah, 'POST', `${api}/layers/2/approve`, { body: { approved: false } });
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a push while you write a verdict for GitHub: refused if the page has not heard of it, off with the reason once it has, never given to the new commit', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1280, height: 860 } });
  await page.evaluate((h) => void (location.hash = h), `review/${stackId}/3`);
  await page.getByRole('button', { name: 'Review on GitHub', exact: true }).click();
  const dialog = page.locator('dialog').filter({ hasText: 'Straight to its author' });
  await dialog.getByRole('radio', { name: /^Approve/ }).check();
  const opened = /at ([0-9a-f]{7})/.exec((await dialog.innerText()))![1];
  w.g('checkout', '-q', 'docs');
  await w.commit('README.md', '# c, and more still\n', 'while you write');
  const pushed = w.publish('docs', 3);
  const now = JSON.parse(readFileSync(w.stateFile, 'utf8'));
  now.prs.find((p: { number: number }) => p.number === 3).headRefOid = pushed;
  writeFileSync(w.stateFile, JSON.stringify(now));
  // The page hasn't heard of the push: until the verdict is sent it goes on being told of the old commit.
  const old = (await http(ah, 'GET', `/api/review/stacks/${stackId}`)).json();
  let deaf = true;
  await page.route(`**/api/review/stacks/${stackId}`, (route) => (deaf && route.request().method() === 'GET' ? route.fulfill({ json: old }) : route.fallback()));
  await page.route(`**/api/review/stacks/${stackId}/layers/3/github-review`, (route) => ((deaf = false), route.fallback()));
  assert.equal((await http(ah, 'POST', `/api/review/stacks/${stackId}/sync`, { body: {} })).status, 200);
  await dialog.locator('textarea').fill('What I read is right.');
  assert.match(await dialog.innerText(), new RegExp(`at ${opened}`), 'still about the commit it was opened on');
  await dialog.getByRole('button', { name: /^Approve/ }).click();
  await dialog.getByRole('alert').filter({ hasText: `#3 moved on (${pushed.slice(0, 7)})` }).waitFor({ timeout: 20_000 });
  // From then on it's off and says why, on the same commit, with your words kept.
  const why = 'A new push came after the code you see. Show it first.';
  await dialog.locator('.verdict.off', { hasText: why }).first().waitFor({ timeout: 20_000 });
  assert.equal(await dialog.getByRole('button', { name: /^Approve/ }).isDisabled(), true);
  assert.equal(await dialog.getByRole('button', { name: /^Approve/ }).getAttribute('title'), why);
  assert.match(await dialog.innerText(), new RegExp(`at ${opened}`), 'still about the commit it was opened on');
  assert.equal(await dialog.locator('textarea').inputValue(), 'What I read is right.');
  assert.equal((JSON.parse(readFileSync(w.stateFile, 'utf8')).reviews ?? []).length, 0, 'GitHub is told nothing');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a press slid off a verdict gives none: the words you go on typing are the message’s', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1280, height: 860 } });
  await page.evaluate((h) => void (location.hash = h), `review/${stackId}/3`);
  await page.getByRole('button', { name: 'Review on GitHub', exact: true }).click();
  const dialog = page.locator('dialog').filter({ hasText: 'Straight to its author' });
  await dialog.getByRole('radio', { name: /^Approve/ }).check();
  const words = dialog.getByRole('textbox', { name: 'What to say on GitHub' });
  await words.click();
  await page.keyboard.type('Good');
  const r = (await dialog.getByRole('button', { name: /^Approve/ }).boundingBox())!;
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width / 2, r.y - 120, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(700);
  await page.keyboard.type(' to go');
  await page.waitForTimeout(700);
  assert.equal((JSON.parse(readFileSync(w.stateFile, 'utf8')).reviews ?? []).length, 0, 'GitHub is told nothing');
  assert.equal(await words.inputValue(), 'Good to go');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: the same card merges what is left of the stack, in a sheet', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, card, errors } = await open(devices['iPhone 15 Pro'], 'dark');
  await card.getByRole('button', { name: /: more$/ }).tap();
  await page.getByRole('menuitem', { name: 'Merge…' }).tap();
  const dialog = page.locator('dialog.review-merge-stack');
  await dialog.waitFor();
  await dialog.getByRole('checkbox', { name: /^Mark .* reviewed at the versions? shown/ }).tap();
  await dialog.getByRole('radio', { name: 'All 2' }).waitFor();
  // Its buttons are one above the other, each as wide as the sheet.
  const widths = await dialog.locator('.actions').evaluate((el) => ({ row: el.clientWidth, buttons: [...el.querySelectorAll<HTMLElement>('.btn')].filter((b) => b.offsetWidth).map((b) => b.offsetWidth) }));
  assert.ok(widths.buttons.length > 0 && widths.buttons.every((w) => Math.abs(w - widths.row) <= 1), JSON.stringify(widths));
  if (shots) await page.waitForTimeout(500).then(() => page.screenshot({ path: join(shots, 'phone-dialog.png') }));
  await dialog.getByRole('button', { name: /^Mark reviewed & merge all 2/ }).tap();
  await dialog.waitFor({ state: 'detached', timeout: 60_000 });
  assert.deepEqual(prs().map((p) => p.state), ['MERGED', 'MERGED', 'MERGED']);
  // A stack with nothing left to merge moves to Done, and its card offers no merge.
  await until(async () => (await http(ah, 'GET', `/api/review/stacks/${stackId}`)).json().layers.every((l: { state: string }) => l.state === 'merged'), 20_000, 'every layer merged');
  assert.deepEqual(errors, []);
  await ctx.close();
});
