// A file ah copied into a session's checkout and its agent staged (docs/spec/18-checkouts.md, CHK-7): the changes
// name it, as about to be committed. What the host answers of one is server/copied.test.ts.
// AH_COPIED_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_COPIED_SHOTS');
let host: ReviewHost;

before(async () => {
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
      await page.goto(`http://localhost:${host.ah.port}/#${host.agentUid}?panel=diff`);
      const foot = page.locator('.panel-foot').filter({ hasText: '⎇' });
      await foot.waitFor();
      assert.match((await foot.innerText()).replace(/\s+/g, ' '), a.foot, a.what);
      const said = page.locator('.diff section', { hasText: 'about to be committed' });
      assert.equal(await said.count(), a.clean ? 0 : 1, a.what);
      if (!a.clean) assert.equal(await said.locator('.dl .code').innerText(), '.env.local');
      assert.equal(await page.getByText('Working tree clean').count(), a.clean, a.what);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'nothing off the side');
      if (shots) await page.screenshot({ path: join(shots, `copied-${name}-${a.what}.png`) });
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}
