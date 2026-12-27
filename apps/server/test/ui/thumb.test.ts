// What a thumb can hit. On a phone and an iPad every pressable thing answers across 44 px, though it
// may be drawn smaller (.hit and its neighbours, web/styles.css), and what grows doesn't lie over
// what's drawn beside it. Measured as a finger lands: a pixel at a time, by what's under the point.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { devices, type Locator, type Page } from 'playwright-core';
import { openLevel } from './menus.ts';
import { chrome, reviewHost, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
let host: ReviewHost;

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true, says: 'The fix is up. Run it:\n\n```sh\npnpm test\n```' });
});

after(async () => {
  if (host) await host.stop();
});

/** Smaller, each for a reason: what stands beside it has the rest of the room. */
const SMALLER: { is: string; at: number; why: string }[] = [
  { is: '.dl', at: 18, why: "a diff's lines touch each other" },
  { is: '.view-tabs button, .glance-pill', at: 34, why: "a phone's tabs and the checks right under them share the room" },
  { is: '.code-copy, .code-run', at: 36, why: 'two side by side in a corner of the code' },
  { is: '.ctx-line', at: 28, why: 'the checks stand right over it' },
  { is: '.session-line .name, .session-pills button', at: 32, why: "an iPad's title and the line under it fill the header" },
  { is: '.layer-sub a', at: 39, why: 'the title over it, the checks under it' },
  { is: 'select', at: 34, why: "a list's box can't answer outside itself" },
];

async function small(page: Page) {
  return page.evaluate(async (smaller) => {
    const moving = () => document.getAnimations().filter((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime));
    // While one page takes another's place the browser answers no press inside it: a point is the document's own.
    const changing = () => document.elementFromPoint(innerWidth / 2, innerHeight / 2) === document.documentElement;
    while (moving().length || changing()) {
      await Promise.allSettled(moving().map((a) => a.finished));
      await new Promise(requestAnimationFrame);
    }
    const pressable = 'button, a[href], [role=button], [role=tab], [role=option], [role=switch], [role=radio], [role=checkbox], input:not([type=hidden]), select, textarea, summary, label:has(input)';
    const wrong: string[] = [];
    let seen = 0;
    for (const e of document.querySelectorAll<HTMLElement>(pressable)) {
      if (!e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || (e as HTMLButtonElement).disabled || e.closest('[inert], .xterm')) continue;
      // A link in a sentence is as high as its line.
      if (e.matches('a') && getComputedStyle(e).display === 'inline') continue;
      e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = e.getBoundingClientRect();
      const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
      const at = (px: number, py: number) => document.elementFromPoint(px, py);
      const mine = (px: number, py: number) => {
        const on = at(px, py);
        return !!on && (e.contains(on) || !!on.closest('label')?.contains(e));
      };
      if (r.width < 2 || r.height < 2) continue;
      if (!mine(x, y)) {
        // Something drawn over it (a header, a sheet) is there to be seen. A neighbour's reach isn't: it takes every tap.
        const over = at(x, y)?.closest<HTMLElement>(pressable);
        const layer = over?.closest('[data-screen], dialog');
        const o = over && (!layer || layer.contains(e)) && !over.contains(e) && !over.closest('.list-row-acts, .job-acts') && over.getBoundingClientRect();
        if (o && (x < o.left || x > o.right || y < o.top || y > o.bottom)) wrong.push(`${e.tagName.toLowerCase()}.${e.className} "${(e.ariaLabel || e.innerText || '').slice(0, 40)}" can't be pressed: it lies under the reach of ${over.tagName.toLowerCase()}.${over.className}`);
        continue;
      }
      seen++;
      const reach = (dx: number, dy: number) => {
        let i = 0;
        while (i < 56 && mine(x + dx * (i + 8), y + dy * (i + 8))) i += 8;
        while (i < 60 && mine(x + dx * (i + 1), y + dy * (i + 1))) i++;
        return i;
      };
      const w = reach(-1, 0) + reach(1, 0) + 1;
      const h = reach(0, -1) + reach(0, 1) + 1;
      const name = `${e.tagName.toLowerCase()}.${e.className} "${(e.ariaLabel || e.innerText || '').slice(0, 40)}"`;
      const least = smaller.find((s) => e.matches(s.is))?.at ?? 42;
      if (Math.min(w, h) < least) wrong.push(`${w}x${h}, not ${least}: ${name}`);
      // Only the room between them is shared: a neighbour's growth stays off what's drawn here.
      for (const [px, py] of [[x, r.top + 3], [x, r.bottom - 3], [r.left + 3, y], [r.right - 3, y]]) {
        const over = !mine(px, py) && at(px, py)?.closest<HTMLElement>(pressable);
        // A row's own actions lie on the row, which opens it everywhere else.
        if (!over || over.contains(e) || e.contains(over) || over.closest('.list-row-acts, .job-acts')) continue;
        const o = over.getBoundingClientRect();
        if (px < o.left || px > o.right || py < o.top || py > o.bottom) wrong.push(`${name} lies under the reach of ${over.tagName.toLowerCase()}.${over.className}`);
      }
    }
    return { seen, wrong };
  }, SMALLER);
}

test('phone: a key of the terminal pressed is a step off its own face, light and dark', { skip, timeout: 60_000 }, async () => {
  for (const theme of ['light', 'dark'] as const) {
    const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], host.agentUid, theme);
    await page.getByRole('button', { name: 'Show terminal' }).tap();
    const key = page.locator('.key').filter({ hasText: /^↑$/ });
    await key.waitFor();
    // How bright it's seen, over the bar's own ground.
    const seen = () => key.evaluate((e) => {
      const ink = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')!;
      for (const el of [e.closest('.keybar-ground')!, e]) {
        ink.fillStyle = getComputedStyle(el).backgroundColor;
        ink.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = ink.getImageData(0, 0, 1, 1).data;
      return Math.round((r + g + b) / 3);
    });
    await page.waitForTimeout(400);
    const face = await seen();
    const box = (await key.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(400);
    const pressed = await seen();
    await page.mouse.up();
    const step = Math.abs(pressed - face);
    assert.ok(step >= 10 && step <= 40, `${theme}: ${face} at rest, ${pressed} pressed`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

for (const [name, options] of [
  ['phone', devices['iPhone 15 Pro']],
  ['iPad', { ...devices['iPad Pro 11'], viewport: { width: 820, height: 1180 } }],
] as const) {
  test(`${name}: every pressable thing answers a thumb`, { skip, timeout: 240_000 }, async () => {
    const { ctx, page, errors } = await host.open(options, host.agentUid!, 'light');
    const stack = `#review/${host.stackId}`;
    const places: [string, string][] = [
      [`#${host.agentUid}`, '.code-copy'],
      ['#inbox', '.mission-inbox'],
      ['#review', '.list-row'],
      [stack, '.stack-page, .rail-row, .cockpit'],
      [`${stack}/2`, '.dl'],
      ['#notes', '.main'],
      ['#jobs', '.jobs-page'],
      ['#usage', '.usage-page'],
      ['#settings/appearance', '.set-row'],
      ['#new', '.main'],
    ];
    const wrong: string[] = [];
    for (const [hash, ready] of places) {
      await page.evaluate((h) => (location.hash = h), hash);
      await page.locator(ready).first().waitFor({ timeout: 20_000 });
      await page.waitForTimeout(500);
      const found = await small(page);
      assert.ok(found.seen >= 2, `${hash}: ${found.seen} things to press`);
      wrong.push(...found.wrong.map((w) => `${hash} ${w}`));
    }
    assert.deepEqual(wrong, []);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

/** How far across and down a tap still lands on it, from its middle. */
const reach = (at: Locator) => at.evaluate((e) => {
  e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = e.getBoundingClientRect();
  const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
  const mine = (px: number, py: number) => {
    const on = document.elementFromPoint(px, py);
    return !!on && (e.contains(on) || (on.closest('label')?.contains(e) ?? false));
  };
  const go = (dx: number, dy: number) => {
    let i = 0;
    while (i < 60 && mine(x + dx * (i + 1), y + dy * (i + 1))) i++;
    return i;
  };
  return { across: go(-1, 0) + go(1, 0) + 1, down: go(0, -1) + go(0, 1) + 1 };
});

test('phone: a switch, a path, a file’s × and the terminal’s keys answer across 44, and the gap by ^C stays nobody’s', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], 'settings/agents', 'light');
  const wrong: string[] = [];
  const least = async (what: string, at: Locator, want: { across?: number; down?: number }) => {
    await at.waitFor();
    await page.waitForTimeout(400);
    const got = await reach(at);
    for (const way of ['across', 'down'] as const) if (got[way] < (want[way] ?? 0)) wrong.push(`${what}: ${got[way]} ${way}, not ${want[way]}`);
  };
  await least('an agent’s switch', page.locator('.agent-rows input[switch]').first(), { across: 44, down: 44 });
  await page.evaluate((h) => (location.hash = h), `#${host.agentUid}`);
  await page.locator('.composer textarea').waitFor();
  await page.locator('.composer input[type=file]').setInputFiles({ name: 'plan.md', mimeType: 'text/markdown', buffer: Buffer.from('# Plan') });
  await least('the × of a file', page.locator('.composer-file-remove'), { across: 44, down: 44 });
  await page.getByRole('button', { name: 'More', exact: true }).tap();
  await openLevel(page, 'Open panel');
  await page.getByRole('menuitem', { name: 'Files' }).tap();
  await least('a folder in the path', page.locator('.crumbs .linkish').last(), { down: 44 });
  await least('the path’s /', page.locator('.crumbs > .linkish'), { across: 14, down: 44 });
  await page.getByRole('dialog', { name: 'Files' }).getByRole('button', { name: 'Close', exact: true }).tap();
  await page.getByRole('button', { name: 'Show terminal' }).tap();
  const key = (name: string) => page.locator('.key').filter({ hasText: new RegExp(`^${name}$`) });
  await least('↑', key('↑'), { across: 44, down: 44 });
  const between = await key('\\^C').evaluate((e) => {
    const r = e.getBoundingClientRect();
    return [r.left - 2, r.right + 2].map((x) => !document.elementFromPoint(x, r.y + r.height / 2)?.closest('button'));
  });
  assert.deepEqual(between, [true, true], 'beside ^C a tap is nobody’s');
  // On both widths of phone: esc and ^C stand off from the keys beside them, ^C is whole before the
  // bar's fade without sliding, and every key answers.
  for (const [width, least] of [[393, 42], [375, 40]]) {
    await page.setViewportSize({ width, height: 812 });
    await page.locator('.keybar').evaluate((e) => (e.scrollLeft = 0));
    await page.waitForTimeout(300);
    const bar = await page.locator('.keybar').evaluate((e) => {
      const keys = [...e.querySelectorAll<HTMLElement>('.key')];
      const at = keys.map((k) => k.getBoundingClientRect());
      const mine = (i: number) => {
        let n = 0;
        for (let x = at[i].left - 6; x < at[i].right + 6; x += 0.5) if (document.elementFromPoint(x, at[i].top + 20)?.closest('.key') === keys[i]) n++;
        return Math.round(n / 2);
      };
      const c = keys.findIndex((k) => k.textContent === '^C');
      return { off: [at[1].left - at[0].right, at[c].left - at[c - 1].right, at[c + 1].left - at[c].right].map(Math.round), end: at[c].right, fade: e.getBoundingClientRect().right - parseFloat(getComputedStyle(e).getPropertyValue('--tabs-fade')), across: keys.slice(0, c + 1).map((_, i) => mine(i)) };
    });
    assert.deepEqual(bar.off, [6, 6, 6], `${width}: esc and ^C stand off`);
    assert.ok(bar.end <= bar.fade, `${width}: ^C is clear of the fade: ${JSON.stringify(bar)}`);
    assert.ok(bar.across.every((w, i) => w >= (i === 0 || i === bar.across.length - 1 ? 40 : least)), `${width}: ${JSON.stringify(bar.across)}`);
  }
  await page.setViewportSize({ width: 393, height: 659 });
  assert.deepEqual(wrong, []);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: New session’s folders to start in are as tall as a finger', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], 'new', 'light');
  await page.locator('.ns-place').tap();
  const folders = page.locator('.ns-place-menu .picker-name');
  await folders.first().waitFor();
  const high = await folders.evaluateAll((els) => els.map((e) => (e as HTMLElement).offsetHeight));
  assert.ok(high.length >= 2, `${high.length} rows`);
  assert.deepEqual(high.filter((h) => h < 44), []);
  assert.deepEqual(errors, []);
  await ctx.close();
});
