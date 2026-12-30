import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

// One type ramp, corners by what a thing is, four weights: the stylesheets may not drift
// back to 12.5px text or a corner of their own. Fluid sizes (em, rem, clamp) are exempt.
const FILES = ['web/styles.css', 'web/site-theme.css', 'web/gui/gui.css', 'web/review/review.css', 'web/storage.css'];
const TYPE = new Set([11, 12, 13, 14, 15, 16, 17, 20, 22, 24, 28]);
// 14 a row under a finger and a menu, 20 a card under one, 24 the message box when it grows.
const RADIUS = new Set([0, 2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 999]);
const WEIGHT = new Set([400, 500, 600, 700]);

for (const file of FILES) {
  const css = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const lines = css.split('\n');
  const where = (re: RegExp, ok: (n: number) => boolean) =>
    lines.flatMap((l, i) => [...l.matchAll(re)].filter((m) => !ok(Number(m[1]))).map((m) => `${file}:${i + 1} ${m[0].trim()}`));

  test(`${file} stays on the type ramp`, () => {
    assert.deepEqual([...where(/font-size:\s*([0-9.]+)px/g, (n) => TYPE.has(n)), ...where(/font:\s*(?:\d{3}\s+)?([0-9.]+)px/g, (n) => TYPE.has(n))], []);
  });
  test(`${file} takes every corner from tokens.css`, () => {
    // 0, a circle, the parent's own, a token, or a token less the gap to it: never a number of its own.
    const part = String.raw`(?:0|50%|inherit|var\(--(?:corner-[a-z]+|radius-full)\)|calc\(var\(--corner-[a-z]+\) - (?:\d+px|var\(--space-\d+\))\))`;
    const ok = new RegExp(`^${part}(?:\\s+${part}){0,3}$`);
    const loose = [...css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).matchAll(/border(?:-[a-z]+)*-radius:\s*([^;}]+)/g)].filter((m) => !ok.test(m[1].trim()));
    assert.deepEqual(loose.map((m) => `${file}:${css.slice(0, m.index).split('\n').length} ${m[0]}`), []);
  });
  test(`${file} uses four weights`, () => {
    assert.deepEqual([...where(/font-weight:\s*(\d{3})/g, (n) => WEIGHT.has(n)), ...where(/font:\s*(\d{3})\s/g, (n) => WEIGHT.has(n))], []);
  });
}

test('the corners are the ones the design names, a finger’s rounder, and each one is used', () => {
  const css = readFileSync(new URL('../web/tokens.css', import.meta.url), 'utf8');
  const values = (from: number) => Object.fromEntries([...css.slice(from, css.indexOf('}', from)).matchAll(/--(corner-[a-z]+|radius[a-z-]*):\s*([^;]+);/g)].map((m) => [m[1].replace('corner-', ''), m[2]]));
  assert.deepEqual(values(css.indexOf(':root {')), { 'radius-full': '999px', card: '16px', button: '10px', icon: '10px', row: '10px', answer: '14px', field: '12px', menu: '14px', code: '12px', block: 'var(--corner-code)', composer: '24px', group: '24px', sheet: '20px', mark: '4px', tile: '25%' });
  assert.deepEqual(values(css.indexOf('@media (pointer: coarse) {')), { card: '20px', button: '999px', icon: '999px', row: '14px' });
  const used = FILES.map((f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')).join('\n');
  for (const name of ['card', 'button', 'icon', 'row', 'answer', 'field', 'menu', 'code', 'block', 'composer', 'group', 'sheet', 'mark', 'tile']) assert.ok(used.includes(`var(--corner-${name})`), `--corner-${name} is used`);
});

// Secondary text (times, details, column heads, model names) is small, so it
// keeps WCAG AA's 4.5:1 on the grounds it sits on, in both themes.
test('muted and faint text read at 4.5:1 on the page and the sidebar', () => {
  const css = readFileSync(new URL('../web/tokens.css', import.meta.url), 'utf8');
  const block = (sel: string) => css.slice(css.indexOf(`${sel} {`), css.indexOf('}', css.indexOf(`${sel} {`)));
  const token = (b: string, name: string) => /#[0-9a-f]{6}/i.exec(new RegExp(`--${name}:\\s*([^;]+);`).exec(b)?.[1] ?? '')?.[0];
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  for (const sel of [':root', ":root[data-theme='light']"]) {
    const b = block(sel);
    for (const fg of ['muted', 'faint'])
      for (const bg of ['bg', 'surface']) {
        const r = ratio(token(b, fg)!, token(b, bg)!);
        assert.ok(r >= 4.5, `${sel} --${fg} on --${bg} is ${r.toFixed(2)}:1`);
      }
  }
});

// Motion goes through the tokens (tokens.css, motion.ts): a curve written out anywhere else is
// how the iPhone sheet's ended up copied into 15 places.
test('no easing curve is written out outside tokens.css and motion.ts', () => {
  const root = new URL('../web/', import.meta.url);
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(css|tsx?)$/.test(f) && !['tokens.css', 'motion.ts'].includes(f));
  const found = files.flatMap((f) =>
    readFileSync(new URL(f, root), 'utf8')
      .split('\n')
      .flatMap((l, i) => (/cubic-bezier\(/.test(l) ? [`web/${f}:${i + 1}`] : [])),
  );
  assert.deepEqual(found, []);
});

/** Every stylesheet but the tokens', without its comments, line by line. */
const sheets = ['styles.css', 'site-theme.css', 'gui/gui.css', 'review/review.css', 'storage.css'].map((f) => ({
  file: `web/${f}`,
  lines: readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, '')).split('\n'),
}));
const where = (wrong: RegExp, but?: RegExp) => sheets.flatMap(({ file, lines }) => lines.flatMap((l, i) => (wrong.test(l) && !but?.test(l) ? [`${file}:${i + 1} ${l.trim()}`] : [])));

test('what stands over the page takes its layer from tokens.css; plain numbers stay under 10', () => {
  assert.deepEqual(where(/z-index:\s*\d{2,}/), []);
});

test('the layers are in order, each its own', () => {
  const css = readFileSync(new URL('../web/tokens.css', import.meta.url), 'utf8');
  const layers = [...css.matchAll(/--layer-[\w]+: (\d+);/g)].map((m) => Number(m[1]));
  assert.ok(layers.length >= 12);
  assert.deepEqual(layers, [...new Set(layers)].sort((a, b) => a - b));
});

test("raised glass's shadow has one name", () => {
  assert.deepEqual(where(/var\(--(glass|material)-depth\),\s*var\(--elev-/, /inset 0 0 0/), []);
});

test('a transition says what it changes, and a curve goes by its name', () => {
  assert.deepEqual(where(/transition:\s*all\b/), []);
  // A view leaving (View Transitions) is the one thing that speeds up as it goes.
  assert.deepEqual(where(/^\s*(?:(?:transition|animation):.*|[\w-]+ var\(--dur-.*)(?<![\w-])ease(?:-in|-out|-in-out)?(?![\w-])/, /both vt-/), []);
});

// What still has to move onto the tokens, file by file (web parity stack 3, layer 9): these
// counts may only fall. A raw duration in a transition or animation, a font size in px, an
// icon at a size off the scale. Lower a number when you take some out; never raise one.
const RATCHET: Record<string, { durations: number; fontPx: number }> = {
  'web/styles.css': { durations: 0, fontPx: 0 },
  'web/site-theme.css': { durations: 0, fontPx: 0 },
  'web/gui/gui.css': { durations: 0, fontPx: 0 },
  'web/review/review.css': { durations: 0, fontPx: 0 },
  'web/storage.css': { durations: 0, fontPx: 0 },
};
/** The icon sizes on the scale: the type scale's, as an icon sits beside text of its size (tokens.css --icon-*, --type-*). */
const ICON_SCALE = new Set([12, 13, 14, 15, 16, 18, 20, 22, 24, 28]);
const ICON_OFF_SCALE = 0;

const counts = (file: string) => {
  const lines = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').split('\n');
  return {
    durations: lines.filter((l) => /(?<![\w.#-])\d*\.?\d+m?s\b/.test(l) && !/^\s*\/?\*/.test(l)).length,
    // A px anywhere in a size: on its own, in a clamp() or a calc(), or a font shorthand's
    // size (before its /line-height). Not the 16px floor that keeps iOS from zooming into a field.
    fontPx: lines.filter((l) => {
      const size = l.match(/(?:^|[\s{;])font-size:\s*([^;]*)/)?.[1] ?? l.match(/(?:^|[\s{;])font:\s*([^;/]*)/)?.[1];
      return !!size && /\d(?:\.\d+)?px/.test(size.replace(/max\(16px, 1em\)/g, ''));
    }).length,
  };
};

for (const [file, budget] of Object.entries(RATCHET)) {
  test(`${file}: raw durations and px font sizes only ever fall`, () => {
    const now = counts(file);
    assert.ok(now.durations <= budget.durations, `${now.durations} raw durations, over ${budget.durations}: use --dur-* and --spring-* (tokens.css)`);
    assert.ok(now.fontPx <= budget.fontPx, `${now.fontPx} px font sizes, over ${budget.fontPx}: use the text styles (tokens.css)`);
  });
}

// Text is in rem: it grows with the size a reader chose in their browser. A line height in px doesn't,
// and at twice the size every line lies on the one before. A number, or calc(20rem / 14) for 20 px, grows too.
test('no line height is in px', () => {
  const px: string[] = [];
  for (const file of [...FILES, 'web/tokens.css', 'web/review/ReadFailed.css']) {
    const css = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
    for (const m of css.matchAll(/(?<![-\w])(?:line-height:[^;}]*?\d(?:px|pt)\b|font:[^;}]*?\/\s*[\d.]+(?:px|pt)\b)/g)) px.push(`${file}:${css.slice(0, m.index).split('\n').length} ${m[0]}`);
  }
  assert.deepEqual(px, []);
});

test('icons stay on the size scale (only fewer off it)', () => {
  const root = new URL('../web/', import.meta.url);
  const off = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.tsx'))
    .flatMap((f) => [...readFileSync(new URL(f, root), 'utf8').matchAll(/<Icon[^>]*size=\{(\d+)\}/g)].filter((m) => !ICON_SCALE.has(Number(m[1]))).map((m) => `web/${f} ${m[0]}`));
  assert.ok(off.length <= ICON_OFF_SCALE, `${off.length} icons off the scale, over ${ICON_OFF_SCALE}:\n${off.join('\n')}`);
});
