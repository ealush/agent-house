// A project's color (web/projectTones.ts): readable as small text on a card and on the page, in ah's own two themes and every built-in palette, and told apart from the others and from what a color means here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { projectColor, projectHue } from '../web/projectColor.ts';
import { projectTones, rowGrounds } from '../web/projectTones.ts';
import { contrast } from '../web/statusColors.ts';
import { omarchyVars, type OmarchyPalette } from '../web/theme.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const palettes = JSON.parse(read('../../../packages/design/palettes.json')).palettes as Array<OmarchyPalette & { id: string }>;
const css = read('../web/tokens.css');
const block = (from: number) => Object.fromEntries([...css.slice(from, css.indexOf('\n}', from)).matchAll(/^\s*(--[\w-]+): (#[0-9a-f]{6}|\d+%);/gm)].map((m) => [m[1]!, m[2]!]));
const dark = block(css.indexOf('/* ground and surfaces */'));
const own = { dark, light: { ...dark, ...block(css.indexOf("\n:root[data-theme='light'] {\n  --bg")) } };
const themes = [{ id: 'ah dark', vars: own.dark }, { id: 'ah light', vars: own.light }, ...palettes.map((p) => ({ id: p.id, vars: omarchyVars(p) }))];

test('every project color reads as small text on every ground a row has, in every theme', () => {
  assert.equal(themes.length, 18);
  for (const { id, vars } of themes)
    for (const [name, color] of Object.entries(projectTones(vars))) {
      assert.notEqual(color, vars['--text'], `${id} ${name}: no color of its own`);
      for (const ground of rowGrounds(vars)) assert.ok(contrast(color, ground) >= 4.5, `${id} ${name}: ${color} on ${ground} is ${contrast(color, ground).toFixed(2)}`);
    }
});

test('no two of them are the same, in any theme', () => {
  for (const { id, vars } of themes) assert.equal(new Set(Object.values(projectTones(vars))).size, 7, id);
});

test("tokens.css carries ah's own two as worked out", () => {
  for (const vars of [own.dark, own.light]) for (const [name, color] of Object.entries(projectTones(vars))) assert.equal(vars[name], color, name);
});

test('a project has the same color wherever it is asked for, names alike are apart, and no project has none', () => {
  assert.deepEqual(['', null, undefined, 'Home'].map(projectHue), [null, null, null, null]);
  assert.deepEqual(['', null, undefined, 'Home'].map(projectColor), [undefined, undefined, undefined, undefined]);
  assert.deepEqual(projectColor('orbit-web'), { color: `var(--project-${projectHue('orbit-web')})` });
  assert.equal(new Set(['orbit-web', 'orbit-api', 'orbit-app'].map(projectHue)).size, 3);
  const many = Array.from({ length: 700 }, (_, i) => projectHue(`project-${i}`));
  for (let i = 0; i < 7; i++) assert.ok(many.filter((hue) => hue === i).length > 60, `color ${i} is used`);
});
