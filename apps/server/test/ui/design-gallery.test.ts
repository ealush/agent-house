// A test-only Vite entry exercises the production components without a host.
import assert from 'node:assert/strict';
import { build } from 'vite';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { contrast, statusTones } from '../../web/statusColors.ts';
import { CARET } from './caretKeys.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable']
  .find((p): p is string => !!p && existsSync(p));

test('state vocabulary, rendered contrast, keyboard feedback and mixed-script input', { skip: !executablePath && 'no Chromium' }, async (t) => {
  const dist = mkdtempSync(join(tmpdir(), 'ah-gallery-'));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  await build({ configFile: false, root: join(root, 'test/fixtures/design'), logLevel: 'error', build: { outDir: dist } });
  const browser = withoutWorker(await chromium.launch({ executablePath }));
  t.after(() => browser.close());
  for (const width of [1440, 393, 320]) {
    const p = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });
    await p.route('**/*', (r) => {
      const url = new URL(r.request().url());
      const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
      return url.host === 'design.test' && existsSync(path) ? r.fulfill({ path }) : r.abort();
    });
    await p.goto('https://design.test/');
    await p.locator('h1').waitFor();
    await p.evaluate(async () => { await document.fonts.ready; });
    const light = p.getByRole('button', { name: 'Light' });
    for (const theme of ['dark', 'light']) {
      if (theme === 'light') {
        await light.focus();
        await p.keyboard.down('Space');
        assert.equal(await light.getAttribute('data-pressed'), '');
        assert.equal(await light.evaluate((el) => getComputedStyle(el).scale), 'none');
        await p.keyboard.up('Space');
        await p.waitForFunction(() => document.documentElement.dataset.theme === 'light');
      }
      const badges = await p.locator('.samples .state-label').evaluateAll((els) => {
        const ctx = document.createElement('canvas').getContext('2d')!;
        const color = (s: string) => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = s;
          ctx.fillRect(0, 0, 1, 1);
          return '#' + Array.from(ctx.getImageData(0, 0, 1, 1).data, (v) => v.toString(16).padStart(2, '0')).join('');
        };
        return els.map((el) => {
          const style = getComputedStyle(el);
          return { label: el.textContent, tone: el.getAttribute('data-tone'), ink: color(style.color), base: color(style.backgroundColor) };
        });
      });
      assert.deepEqual(Object.fromEntries(badges.map((b) => [b.label, b.tone])), statusTones);
      for (const b of badges) {
        assert.ok(b.base.endsWith('ff') && b.ink.endsWith('ff') && contrast(b.ink, b.base) >= 4.5, theme + ' ' + JSON.stringify(b));
      }
      assert.equal(await p.locator('.queue-count').innerText(), '1 queued');
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width);
    }
    await p.getByRole('button', { name: 'Hebrew' }).click();
    const input = p.getByRole('textbox');
    await input.focus();
    assert.equal(await input.getAttribute('dir'), 'rtl');
    await input.fill('בדוק את payments.ts\npnpm test');
    assert.equal(await input.getAttribute('dir'), 'ltr');
    await input.press(CARET.top);
    assert.equal(await input.getAttribute('dir'), 'rtl');
    await p.close();
  }
});
