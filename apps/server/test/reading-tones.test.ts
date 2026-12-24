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

test("nothing on a conversation is fainter than it was, on a phone's background or a desktop's surface, in any theme", () => {
  assert.equal(themes.length, 17);
  for (const { id, mode, vars } of themes) {
    const t = readingTones(vars);
    const [bg, surface, raised, sunken, ink] = ['--bg', '--surface', '--raised', '--sunken', '--text'].map((k) => vars[k]);
    // What it is, what it is on, and the least it may be; then what each was, over a phone's background and a desktop's surface.
    const now: Array<[string, string, string, number, (under: string) => [string, string]]> = [
      ['your bubble', t['--read-bubble'], surface, mode === 'light' ? 1.13 : 1.22, (u) => [mix(u, ink, 0.08), u]],
      ['inline code', t['--read-raised'], surface, 1.06, (u) => [raised, u]],
      ['a code block', t['--read-sunken'], surface, 1.06, (u) => [sunken, u]],
      ["another session's card", t['--read-card'], surface, 1.06, (u) => [mix(u, raised, 0.45), u]],
      ['inline code in your bubble', t['--read-bubble-raised'], t['--read-bubble'], 1.06, (u) => [raised, mix(u, ink, 0.08)]],
      ['a code block in your bubble', t['--read-bubble-sunken'], t['--read-bubble'], 1.06, (u) => [sunken, mix(u, ink, 0.08)]],
      ['inline code in a card', t['--read-card-raised'], t['--read-card'], 1.06, (u) => [raised, mix(u, raised, 0.45)]],
      ['a code block in a card', t['--read-card-sunken'], t['--read-card'], 1.06, (u) => [sunken, mix(u, raised, 0.45)]],
      ['the box', t['--read-box'], surface, 1.06, (u) => [mix(u, ink, 0.07), u]],
      ['the box, typed in', t['--read-box-focus'], surface, 1.06, (u) => [mix(u, ink, 0.09), u]],
    ];
    for (const [what, tone, on, least, was] of now) {
      const before = Math.max(contrast(...was(bg)), contrast(...was(surface))), after = contrast(tone, on);
      assert.ok(after >= before && after >= least, `${id}: ${what} is ${after.toFixed(3)}:1 on ${on}, was ${before.toFixed(3)}:1, at least ${least}`);
      assert.ok(contrast(ink, tone) >= 4.5, `${id}: words on ${what} read (${contrast(ink, tone).toFixed(2)}:1)`);
    }
  }
});

test("tokens.css carries ah's own two as worked out", () => {
  for (const [name, vars] of Object.entries(own)) {
    const tones = readingTones(vars);
    assert.deepEqual(Object.fromEntries(Object.keys(tones).map((k) => [k, vars[k]])), tones, name);
  }
});
