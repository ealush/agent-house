// What lies on a conversation stands out on the surface at least as well as it did on the background,
// in ah's own two themes and every built-in palette (web/readingTones.ts, DS-4): some palettes' raised
// or sunken tone is their surface's very colour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readingTones } from '../web/readingTones.ts';
import { contrast, mix } from '../web/statusColors.ts';
import { omarchyVars, type OmarchyPalette } from '../web/theme.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const palettes = JSON.parse(read('../../../packages/design/palettes.json')).palettes as Array<OmarchyPalette & { id: string }>;
const css = read('../web/tokens.css');
/** A theme's own block of tokens.css: its first after `from`. */
const block = (from: number) => Object.fromEntries([...css.slice(from, css.indexOf('\n}', from)).matchAll(/^\s*(--[\w-]+): (#[0-9a-f]{6});/gm)].map((m) => [m[1], m[2]]));
const own = { dark: block(css.indexOf('/* ground and surfaces */')), light: block(css.indexOf("\n:root[data-theme='light'] {\n  --bg")) };
const themes = [
  { id: 'ah dark', mode: 'dark', vars: own.dark },
  { id: 'ah light', mode: 'light', vars: own.light },
  ...palettes.map((p) => ({ id: p.id, mode: p.mode, vars: omarchyVars(p) })),
];

test('nothing on a conversation is fainter on the surface than it was on the background, in any theme', () => {
  assert.equal(themes.length, 17);
  for (const { id, mode, vars } of themes) {
    const t = readingTones(vars);
    const [bg, surface, raised, sunken, ink] = ['--bg', '--surface', '--raised', '--sunken', '--text'].map((k) => vars[k]);
    const bubble = mix(bg, ink, 0.08), card = mix(bg, raised, 0.45);
    // What it is, what it was on what, what it is on what now, and the least it may be.
    const rows: Array<[string, string, string, string, string, number]> = [
      ['your bubble', bubble, bg, t['--read-bubble'], surface, mode === 'light' ? 1.13 : 1.22],
      ['inline code', raised, bg, t['--read-raised'], surface, 1.06],
      ['a code block', sunken, bg, t['--read-sunken'], surface, 1.06],
      ["another session's card", card, bg, t['--read-card'], surface, 1.06],
      ['inline code in your bubble', raised, bubble, t['--read-bubble-raised'], t['--read-bubble'], 1.06],
      ['a code block in your bubble', sunken, bubble, t['--read-bubble-sunken'], t['--read-bubble'], 1.06],
      ['inline code in a card', raised, card, t['--read-card-raised'], t['--read-card'], 1.06],
      ['a code block in a card', sunken, card, t['--read-card-sunken'], t['--read-card'], 1.06],
      ['the box', mix(bg, ink, 0.07), bg, t['--read-box'], surface, 1.06],
      ['the box, typed in', mix(bg, ink, 0.09), bg, t['--read-box-focus'], surface, 1.06],
    ];
    for (const [what, was, under, now, on, least] of rows) {
      const before = contrast(was, under), after = contrast(now, on);
      assert.ok(after >= before && after >= least, `${id}: ${what} is ${after.toFixed(3)}:1 on ${on}, was ${before.toFixed(3)}:1, at least ${least}`);
      assert.ok(contrast(ink, now) >= 4.5, `${id}: words on ${what} read (${contrast(ink, now).toFixed(2)}:1)`);
    }
  }
});

test("tokens.css carries ah's own two as worked out", () => {
  for (const [name, vars] of Object.entries(own)) {
    const tones = readingTones(vars);
    assert.deepEqual(Object.fromEntries(Object.keys(tones).map((k) => [k, vars[k]])), tones, name);
  }
});
