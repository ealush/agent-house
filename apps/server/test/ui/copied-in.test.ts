// A file ah copied into a session's checkout and its agent staged (docs/spec/18-checkouts.md, CHK-7): the changes
// name it, as about to be committed. What the host answers of one is server/copied.test.ts.
// AH_COPIED_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { contrast } from '../../web/statusColors.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_COPIED_SHOTS');
let host: ReviewHost;

before(async () => {
  // Not this machine's own name, in a picture anybody may see.
  process.env.AH_HOSTNAME = 'harbor';
  if (!skip) host = await reviewHost(undefined, { agent: true });
});
after(async () => {
  if (host) await host.stop();
});

const file = { code: 'A', path: '.env.local', copied: true };
const patch = 'diff --git a/tides.ts b/tides.ts\n--- a/tides.ts\n+++ b/tides.ts\n@@ -1 +1,2 @@\n export const first = 0;\n+export const neapTide = 1;\n';
const ANSWERS = [
  { what: 'alone', files: [file], patch: '', stat: '', foot: /· 1 file /, clean: 0 },
  { what: 'beside-work', files: [{ code: 'M', path: 'tides.ts' }, { code: '??', path: 'notes.md' }, file], patch, stat: ' tides.ts | 1 +\n 1 file changed, 1 insertion(+)', foot: /· 3 files \(1 new\) /, clean: 0 },
  { what: 'gone', files: [], patch: '', stat: '', foot: /· 0 files /, clean: 1 },
];
for (const [name, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]] as const) {
  test(`${name}: a copied file that’s staged is named in the changes, as about to be committed`, { skip, timeout: 90_000 }, async () => {
    const { ctx, page, errors } = await host.open({ viewport }, 'inbox');
    page.setDefaultTimeout(15_000);
    let now = ANSWERS[0];
    await page.route((u) => u.pathname === `/api/sessions/${host.agentUid}/changes`, async (route) => {
      const said = await (await route.fetch()).json();
      await route.fulfill({ json: { ...said, files: now.files, stat: now.stat, patch: now.patch } });
    });
    for (const a of ANSWERS) {
      now = a;
      await page.goto(`http://localhost:${host.ah.port}/#inbox`);
      // Gone, not only asked to go: back before the Inbox is drawn, the panel never closed and still shows the answer before.
      await page.locator('.panel-foot').waitFor({ state: 'detached' });
      await page.goto(`http://localhost:${host.ah.port}/#${host.agentUid}?panel=diff`);
      const foot = page.locator('.panel-foot').filter({ hasText: '⎇' });
      await foot.waitFor();
      assert.match((await foot.innerText()).replace(/\s+/g, ' '), a.foot, a.what);
      const said = page.locator('.diff section', { hasText: 'Copied files about to be committed' });
      assert.equal(await said.count(), a.clean ? 0 : 1, a.what);
      if (!a.clean) {
        assert.equal(await said.locator('.dl .code').innerText(), '.env.local');
        assert.equal(await said.locator('.diff-note').innerText(), 'ah copied these into the checkout. They may hold secrets, so their contents aren’t shown.');
        assert.notEqual(await said.locator('.diff-note').evaluate((el) => getComputedStyle(el).fontFamily), await said.locator('.diff-file').evaluate((el) => getComputedStyle(el).fontFamily), 'words, not a file');
      }
      assert.equal(await page.getByText('Working tree clean').count(), a.clean, a.what);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'nothing off the side');
      // A phone's sheet has come up all the way.
      await page.waitForFunction(() => [...document.querySelectorAll('.panel-foot')].some((el) => el.getBoundingClientRect().bottom <= innerHeight + 1));
      if (shots) await page.screenshot({ path: join(shots, `copied-${name}-${a.what}.png`) });
    }
    assert.deepEqual(errors, []);
    await page.unrouteAll({ behavior: 'wait' });
    await ctx.close();
  });
}

test('the warning reads as one and is legible on every ground', { skip, timeout: 90_000 }, async () => {
  for (const theme of ['light', 'dark', 'catppuccin-latte', 'solarized-light', 'everforest']) {
    const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 800 } }, 'inbox', theme);
    await page.route((u) => u.pathname === `/api/sessions/${host.agentUid}/changes`, async (route) => {
      const said = await (await route.fetch()).json();
      await route.fulfill({ json: { ...said, files: ANSWERS[1].files, stat: ANSWERS[1].stat, patch } });
    });
    await page.goto(`http://localhost:${host.ah.port}/#${host.agentUid}?panel=diff`);
    const warned = page.locator('.diff-warn');
    await warned.waitFor();
    const tones = await page.evaluate(() => {
      const hex = (c: string) => `#${c.match(/[\d.]+/g)!.slice(0, 3).map((n) => Math.round(Number(n)).toString(16).padStart(2, '0')).join('')}`;
      const of = (sel: string) => getComputedStyle(document.querySelector(sel)!);
      return { ground: hex(of('.diff-warn').backgroundColor), warn: hex(of('.diff-warn').color), file: hex(of('.diff-file:not(.diff-warn)').color), note: hex(of('.diff-note').color) };
    });
    assert.notEqual(tones.warn, tones.file, `${theme}: no file's name`);
    for (const [what, tone] of [['heading', tones.warn], ['words', tones.note]] as const) assert.ok(contrast(tone, tones.ground) >= 4.5, `${theme}: the ${what} are ${contrast(tone, tones.ground).toFixed(2)}:1, ${tone} on ${tones.ground}`);
    if (shots) await page.screenshot({ path: join(shots, `copied-theme-${theme}.png`) });
    assert.deepEqual(errors, []);
    await page.unrouteAll({ behavior: 'wait' });
    await ctx.close();
  }
});
