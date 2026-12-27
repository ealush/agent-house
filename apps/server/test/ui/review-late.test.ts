// What Review does once the host has answered: on to the next layer after a merge, to the stack it made or added
// to, out of what's gone. The host asks GitHub, so that's seconds, and somebody who has gone on by then stays where
// they are, with the address they're at (docs/spec/07-continuity.md, CON-1). Still there, it goes on as ever. Real
// page → disposable host → a stand-in GitHub and agent; each answer is held on the way, and made from the real stack.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { devices, type Page } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { chrome, reviewHost, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
let host: ReviewHost;
let id: string;
/** A session on a branch of its own, with no pull request and in no review. */
let apart: string;
let stack: { layers: Array<{ pr: number }> } & Record<string, unknown>;

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true, says: 'The rest is in https://github.com/me/proj/pull/4 for now.' });
  id = host.stackId;
  host.gh((st) => st.prs.push({ ...st.prs[2], number: 4, title: 'More of c', url: 'https://github.com/me/proj/pull/4', headRefName: 'more', baseRefName: 'main' }));
  const { windows } = (await http(host.ah, 'GET', '/api/state')).json() as { windows: Array<{ uid: string; cwd: string }> };
  const made = await http(host.ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: windows.find((w) => w.uid === host.agentUid)!.cwd, label: 'Apart', worktree: true } });
  assert.equal(made.status, 201, made.body);
  apart = made.json().uid;
  stack = (await http(host.ah, 'GET', `/api/review/stacks/${id}`)).json();
});
after(async () => {
  if (host) await host.stop();
});

const without = (pr: number, next: number | null) => ({ ...stack, layers: stack.layers.filter((l) => l.pr !== pr), next });
const layerMenu = (page: Page, item: string) => page.getByRole('button', { name: /^(Layer|More)$/ }).first().click().then(() => page.getByRole('menuitem', { name: item }).click());
const yes = (page: Page, name: string | RegExp) => page.locator('dialog[open]').last().getByRole('button', { name }).click();
async function reject(page: Page, what: string, button: RegExp) {
  await layerMenu(page, 'Reject #3…');
  await page.locator('dialog.review-reject').getByText(what).click();
  await page.locator('dialog.review-reject').getByRole('button', { name: button }).click();
}
/** The session's stack panel, as it is before there's a review: what the host says of its branches is made up. */
async function panel(page: Page, says: object) {
  const none = { repo: 'me/proj', root: '/p', trunk: 'main', source: 'chain', branch: 'more', ghStack: null, branches: [], review: null, start: null };
  await page.route(`**/api/review/sessions/${apart}/stack`, (r) => r.fulfill({ json: { ...none, ...says } }));
  await page.locator('.session-body').first().waitFor();
  await page.evaluate((uid) => window.dispatchEvent(new CustomEvent('ah:open-panel', { detail: { uid, panel: 'stack' } })), apart);
}

type Late = { what: string; phone?: boolean; at: () => string; ask: (page: Page) => Promise<unknown>; held: [method: string, path: RegExp]; answer: () => object; goes: () => string };
const layer = (n: number) => () => `review/${id}/${n}`;
const LATE: Late[] = [
  { what: 'a layer merged', at: layer(1), ask: (p) => layerMenu(p, 'Approve & merge to main…').then(() => yes(p, /^Approve & merge/)), held: ['POST', /\/layers\/1\/merge$/], answer: () => ({ next: 2, retargeted: [], restack: [], merged: [1], waiting: null }), goes: layer(2) },
  { what: 'a layer taken out, from its menu', at: layer(3), ask: (p) => layerMenu(p, 'Take out of the stack').then(() => yes(p, 'Take out')), held: ['DELETE', /\/layers\/3$/], answer: () => without(3, 2), goes: () => `review/${id}` },
  { what: 'a layer rejected out of the stack', at: layer(3), ask: (p) => reject(p, 'Take it out of the stack', /^Take it out$/), held: ['DELETE', /\/layers\/3$/], answer: () => without(3, 2), goes: layer(2) },
  { what: 'a pull request closed', at: layer(3), ask: (p) => reject(p, 'Close #3 on GitHub', /^Close/), held: ['POST', /\/layers\/3\/close$/], answer: () => ({ stack: without(3, 2), removed: false }), goes: layer(2) },
  { what: 'the last pull request closed, and its review with it', at: layer(3), ask: (p) => reject(p, 'Close #3 on GitHub', /^Close/), held: ['POST', /\/layers\/3\/close$/], answer: () => ({ stack: null, removed: true }), goes: () => 'review' },
  { what: 'a stack removed from Review', at: () => `review/${id}`, ask: (p) => p.locator('button[title="More for the stack"]').click().then(() => p.getByRole('menuitem', { name: 'Remove from Review' }).click()).then(() => yes(p, 'Remove')), held: ['DELETE', /\/stacks\/[\w-]+$/], answer: () => ({}), goes: () => 'review' },
  { what: 'a pull request added to a stack', at: () => `review/${id}/add`, ask: (p) => p.locator('.pick-row', { hasText: 'More of c' }).click().then(() => p.locator('.pick-go button').click()), held: ['POST', /\/stacks\/[\w-]+\/layers$/], answer: () => stack, goes: () => `review/${id}` },
  { what: 'a review started', at: () => 'review/new', ask: (p) => p.locator('.pick-row', { hasText: 'More of c' }).click().then(() => p.locator('.pick-go button').click()), held: ['POST', /\/review\/stacks$/], answer: () => stack, goes: () => `review/${id}` },
  { what: 'a pull request opened from its link in New stack', at: () => 'review/new', ask: (p) => p.getByLabel('Open a PR link or repository path').fill('https://github.com/me/proj/pull/4').then(() => p.locator('.quick-open-bar').getByRole('button', { name: 'Open' }).click()), held: ['POST', /\/pulls\/open$/], answer: () => ({ stack, pr: 2, created: false }), goes: () => `review/${id}` },
  { what: "a session's review opened from its menu", phone: true, at: () => apart, ask: (p) => p.getByRole('button', { name: 'More', exact: true }).first().tap().then(() => p.getByRole('menuitem', { name: /^(Start a review|Open in Review)/ }).tap()), held: ['POST', /\/sessions\/[\w-]+\/open$/], answer: () => ({ stack, pr: 2, created: false }), goes: layer(2) },
  { what: "a session's review started from its stack", at: () => apart, ask: (p) => panel(p, { start: { pr: 4 }, branches: [{ branch: 'more', current: true, pr: null, layer: null }] }).then(() => p.getByRole('button', { name: 'Review this stack' }).click()), held: ['POST', /\/review\/stacks$/], answer: () => stack, goes: () => `review/${id}` },
  { what: "a session's pull requests created", at: () => apart, ask: (p) => panel(p, { branches: [{ branch: 'more', current: true, pr: null, layer: null }] }).then(() => p.getByRole('button', { name: 'Create pull requests' }).click()), held: ['POST', /\/sessions\/[\w-]+\/pulls$/], answer: () => ({ stack, pr: 2, created: true }), goes: layer(2) },
  {
    what: 'a pull request opened from its link in an answer',
    at: () => host.agentUid!,
    ask: async (p) => {
      // Past 600 ms a dialog says it's being made, and there's no leaving that unseen: here it never takes so long.
      await p.evaluate(() => {
        const later = window.setTimeout;
        window.setTimeout = ((f: () => void, ms?: number) => later(f, ms === 600 ? 30_000 : ms)) as typeof window.setTimeout;
      });
      await p.locator('.msg').filter({ hasText: 'The rest is in' }).last().locator('a[href$="/pull/4"]').click();
      await p.getByRole('dialog').getByRole('button', { name: /Review/ }).click();
    },
    held: ['POST', /\/pulls\/open$/],
    answer: () => ({ stack, pr: 2, created: false }),
    goes: layer(2),
  },
];

const hash = (page: Page) => page.evaluate(() => location.hash.slice(1));
/** The page's name, which the page itself says: the address alone may be right over another page. */
const place = async (page: Page) => ({ hash: await hash(page), title: (await page.title()).replace(/^\(\d+\) /, ''), entries: await page.evaluate(() => history.length) });

/** Follows a link there, and says where that is once the page shows it too. */
async function goneTo(page: Page, to: string, shows: string | RegExp) {
  await page.evaluate((to) => void (location.hash = `#${to}`), to);
  if (typeof shows === 'string') await page.locator('header.layer-head h2', { hasText: shows }).waitFor();
  else await until(async () => shows.test((await place(page)).title), 10_000, to);
  return place(page);
}

async function asked(late: Late) {
  const { ctx, page, errors } = await host.open(late.phone ? devices['iPhone 15 Pro'] : { viewport: { width: 1440, height: 900 } }, late.at());
  page.setDefaultTimeout(10_000);
  let answer!: () => void;
  const answered = new Promise<void>((ok) => (answer = ok));
  let held = false;
  await page.route((u) => u.pathname.startsWith('/api/review/') && late.held[1].test(u.pathname), async (r) => {
    if (r.request().method() !== late.held[0]) return r.fallback();
    held = true;
    await answered;
    await r.fulfill({ json: late.answer() });
  });
  await late.ask(page);
  await until(async () => held, 10_000, 'the host is asked');
  return { ctx, page, errors, answer };
}

for (const late of LATE) {
  test(`${late.what}: gone to a session by then, you stay there`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors, answer } = await asked(late);
    const was = await goneTo(page, late.at() === host.agentUid ? apart : host.agentUid!, late.at() === host.agentUid ? /^Apart/ : /^Fixer/);
    answer();
    await page.waitForTimeout(700);
    assert.deepEqual(await place(page), was);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
  test(`${late.what}: still there, it goes on as ever`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors, answer } = await asked(late);
    answer();
    await until(async () => (await hash(page)) === late.goes(), 10_000, late.goes());
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

const named = (what: string) => LATE.find((l) => l.what === what)!;

test('a layer merged: gone on to another layer by then, or to a session, you stay there', { skip, timeout: 60_000 }, async () => {
  for (const [to, title] of [[layer(3)(), 'Document c'], [host.agentUid!, /^Fixer/]] as const) {
    const { ctx, page, errors, answer } = await asked(named('a layer merged'));
    const was = await goneTo(page, to, title);
    answer();
    await page.waitForTimeout(700);
    assert.deepEqual(await place(page), was);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

const BACK = ['a layer merged', 'a layer rejected out of the stack', 'a pull request closed'];
for (const what of BACK)
  test(`${what}: gone to a session and back to it by then, the page goes on with the address`, { skip, timeout: 60_000 }, async () => {
    const late = named(what);
    const { ctx, page, errors, answer } = await asked(late);
    const from = await page.locator('header.layer-head h2').innerText();
    await goneTo(page, host.agentUid!, /^Fixer/);
    await page.goBack();
    await page.locator('header.layer-head h2', { hasText: from }).waitFor();
    answer();
    await until(async () => (await hash(page)) === late.goes(), 10_000, late.goes());
    await page.locator('header.layer-head h2', { hasText: 'Add c' }).waitFor({ timeout: 5000 });
    assert.equal(await hash(page), late.goes());
    assert.deepEqual(errors, []);
    await ctx.close();
  });

/** The palette's "open in a split" for a session, by its title. */
async function beside(page: Page, title: string) {
  // Its keys are there once the session is.
  await page.locator('.composer textarea').first().waitFor();
  await page.keyboard.press('Control+Shift+P');
  await page.locator('dialog.palette-tree[open] input').fill(title);
  await page.locator('.palette-tree .cmd-row.on', { hasText: title }).waitFor();
  await page.keyboard.press('Meta+Enter');
  await page.locator('.ws-root > .pane[data-tile]').nth(1).waitFor();
}
for (const gone of [true, false])
  test(`in a split: a review asked for in one pane ${gone ? 'takes nobody along who is typing in the other by then' : 'opens for who is still in it'}`, { skip, timeout: 60_000 }, async () => {
    const late = named("a session's review started from its stack");
    const { ctx, page, errors, answer } = await asked({
      ...late,
      ask: async (p) => {
        await beside(p, 'Fixer');
        await p.locator(`.ws-root > .pane[data-tile*="${apart}"]`).click({ position: { x: 200, y: 200 } });
        await late.ask(p);
      },
    });
    const panes = () => page.evaluate(() => [...document.querySelectorAll('.ws-root > .pane[data-tile]')].map((el) => el.getAttribute('data-tile')));
    const were = await panes();
    const box = page.locator(`.ws-root > .pane[data-tile*="${host.agentUid}"] .composer textarea`);
    if (gone) {
      await box.click();
      await page.keyboard.type('half a sen');
    }
    answer();
    if (!gone) await until(async () => (await hash(page)) === late.goes(), 10_000, late.goes());
    else {
      await page.waitForTimeout(700);
      await page.keyboard.type('tence');
      assert.deepEqual(await panes(), were);
      assert.equal(await box.inputValue(), 'half a sentence');
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('what\u2019s gone is left also by somebody who opened it meanwhile: a layer taken out, a stack removed', { skip, timeout: 60_000 }, async () => {
  const out = await asked({ ...named('a layer taken out, from its menu'), at: layer(2), ask: (p) => layerMenu(p, 'Take out of the stack').then(() => yes(p, 'Take out')), held: ['DELETE', /\/layers\/2$/], answer: () => without(2, 3) });
  await goneTo(out.page, layer(3)(), 'Document c');
  await goneTo(out.page, layer(2)(), 'Add c');
  out.answer();
  await until(async () => (await hash(out.page)) === `review/${id}`, 10_000, 'the stack');
  await out.ctx.close();

  const removed = await asked(named('a stack removed from Review'));
  await goneTo(removed.page, layer(3)(), 'Document c');
  removed.answer();
  await until(async () => (await hash(removed.page)) === 'review', 10_000, 'the list');
  await removed.ctx.close();
});
