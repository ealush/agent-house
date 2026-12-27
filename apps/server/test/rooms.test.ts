// A session's page has a little of its project's color (web/rooms.ts): seen, and nothing on it reads worse than it has to,
// in ah's own two themes and every built-in palette, for each of the seven colors a project can have.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { roomTones, whole } from '../web/rooms.ts';
import { readingTones } from '../web/readingTones.ts';
import { contrast } from '../web/statusColors.ts';
import { omarchyVars, type OmarchyPalette } from '../web/theme.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = read('../web/tokens.css');
const block = (from: number) => Object.fromEntries([...css.slice(from, css.indexOf('\n}', from)).matchAll(/^\s*(--[\w-]+): (#[0-9a-f]{6}|\d+%);/gm)].map((m) => [m[1], m[2]]));
const dark = block(css.indexOf('/* ground and surfaces */'));
const palettes = JSON.parse(read('../../../packages/design/palettes.json')).palettes as Array<OmarchyPalette & { id: string }>;
const themes = [
  { id: 'ah dark', vars: dark },
  { id: 'ah light', vars: { ...dark, ...block(css.indexOf("\n:root[data-theme='light'] {\n  --bg")) } },
  ...palettes.map((p) => ({ id: p.id, vars: omarchyVars(p) })),
];
const HUES = [0, 1, 2, 3, 4, 5, 6];
const rooms = themes.flatMap(({ id, vars }) => HUES.map((hue) => ({ id: `${id}, color ${hue}`, vars, room: roomTones(vars, hue) })));

test('a room is seen: no theme’s ground is its page’s own in any color, and hardly two are the same', () => {
  assert.equal(themes.length, 17);
  for (const { id, vars } of themes) {
    const grounds = HUES.map((hue) => roomTones(vars, hue)['--room']);
    assert.ok(!grounds.includes(vars['--surface']), `${id}: ${grounds}`);
    assert.ok(new Set(grounds).size >= 5, `${id}: ${grounds}`);
  }
});

test('words read at 4.5:1 on the ground and in your bubble, and grey ones, links and a phone’s too', () => {
  for (const { id, vars, room } of rooms)
    for (const [prefix, ground] of [['--read-', '--room'], ['--phone-', '--reading']] as const)
      for (const [words, on] of [
        [vars['--text'], room[ground]], [room['--muted'], room[ground]], [room['--faint'], room[ground]], [room[`${prefix}link`], room[ground]], [room['--done'], room[ground]], [room['--danger'], room[ground]],
        [vars['--text'], room[`${prefix}bubble`]], [room[`${prefix}bubble-muted`], room[`${prefix}bubble`]], [room[`${prefix}bubble-link`], room[`${prefix}bubble`]],
        [room[`${prefix}box-hint`], room[`${prefix}box`]],
      ]) assert.ok(contrast(words, on) >= 4.5, `${id}: ${words} on ${on} is ${contrast(words, on).toFixed(2)}`);
});

test('your own words read at 7:1 on your bubble wherever they do without a room', () => {
  for (const { id, vars, room } of rooms) {
    const plain = readingTones(vars);
    for (const bubble of ['--read-bubble', '--phone-bubble']) {
      const [here, was] = [contrast(vars['--text'], room[bubble]), contrast(vars['--text'], plain[bubble])];
      if (was >= 7) assert.ok(here >= 7, `${id}: ${bubble} ${here.toFixed(2)}, was ${was.toFixed(2)}`);
    }
  }
});

/** A color in CIELAB, where as far apart is as different to the eye. */
const lab = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  const [x, y, z] = [(0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505, 0.2126 * r + 0.7152 * g + 0.0722 * b, (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089].map((t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)) as [number, number, number];
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};

test('your bubble tells the project: in no theme do two of the seven look the same', () => {
  for (const { id, vars } of themes)
    for (const bubble of ['--read-bubble', '--phone-bubble']) {
      const own = HUES.map((hue) => lab(roomTones(vars, hue)[bubble]!));
      const apart = Math.min(...own.flatMap((a, i) => own.slice(0, i).map((b) => Math.hypot(...a.map((v, k) => v - b[k]!)))));
      const least = contrast(vars['--bg']!, '#000000') < contrast(vars['--bg']!, '#ffffff') ? 5 : 3;
      assert.ok(apart >= least, `${id}: ${bubble} ${apart.toFixed(1)}`);
    }
});

test('what works, or waits for its plan’s limit, keeps its color there: at 4.5:1, or hardly fainter than it was', () => {
  for (const { id, vars, room } of rooms)
    for (const sign of ['--run', '--limited']) {
      const [here, was] = [contrast(vars[sign], room['--room']), contrast(vars[sign], vars['--surface'])];
      assert.ok(here >= Math.min(4.5, was * 0.95), `${id}: ${sign} is ${here.toFixed(2)}, was ${was.toFixed(2)}`);
    }
});

test('your bubble stands off the ground at least as far as without a room', () => {
  for (const { id, vars, room } of rooms) {
    const plain = readingTones(vars);
    const [here, was] = [contrast(room['--read-bubble'], room['--room']), contrast(plain['--read-bubble'], vars['--surface'])];
    assert.ok(here >= was - 0.01, `${id}: ${here.toFixed(2)}, was ${was.toFixed(2)}`);
  }
});

test('a color the build shortened is read whole', () => {
  assert.deepEqual(['#fff', ' #1C1D27', '#2a2c3e '].map(whole), ['#ffffff', '#1c1d27', '#2a2c3e']);
});
