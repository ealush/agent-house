// A project's color is the same in both clients: packages/protocol/room-cases.json, which the app's ProjectRoomTests.swift
// reads too. (Its `rooms` are the app's alone: on the web a conversation looks the same in every project.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { projectHue } from '../web/projectColor.ts';
import { projectTones } from '../web/projectTones.ts';
import { omarchyVars, type OmarchyPalette } from '../web/theme.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const palettes = JSON.parse(read('../../../packages/design/palettes.json')).palettes as Array<OmarchyPalette & { id: string }>;
const cases = JSON.parse(read('../../../packages/protocol/room-cases.json')) as { projects: Record<string, number | null>; themes: Record<string, { colors: string[] }> };
const css = read('../web/tokens.css');
const block = (from: number) => Object.fromEntries([...css.slice(from, css.indexOf('\n}', from)).matchAll(/^\s*(--[\w-]+): (#[0-9a-f]{6}|\d+%);/gm)].map((m) => [m[1]!, m[2]!]));
const dark = block(css.indexOf('/* ground and surfaces */'));
const light = { ...dark, ...block(css.indexOf("\n:root[data-theme='light'] {\n  --bg")) };
const themes: Array<[string, Record<string, string>]> = [['ah-dark', dark], ['ah-light', light], ...palettes.map((p): [string, Record<string, string>] => [p.id, omarchyVars(p)])];

test('a project has the color it has in the app', () => {
  for (const [name, hue] of Object.entries(cases.projects)) assert.equal(projectHue(name), hue, name);
});

test("every project's color is the app's, in every theme", () => {
  assert.deepEqual(Object.keys(cases.themes).toSorted(), themes.map(([id]) => id).toSorted());
  for (const [id, vars] of themes) assert.deepEqual(Object.values(projectTones(vars)), cases.themes[id]!.colors, id);
});
