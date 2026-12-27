// A session's page has a little of its project's color (web/rooms.ts): seen, and nothing on it reads worse than it has to,
// in ah's own two themes and every built-in palette, for each of the seven colors a project can have.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { roomTones } from '../web/rooms.ts';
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
