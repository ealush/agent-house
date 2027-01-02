// The palettes and the theme mapping are the same in both clients (NAV-08). One source,
// packages/design/palettes.json: the web reads it, and the app's BuiltinPalettes.swift must carry
// the same values (the app builds with Apple's tools alone, so it keeps its Swift and this holds
// it to the source, as packages/protocol does for the API). And a palette comes out the same:
// the web's omarchyVars picks each colour from the same colors.toml keys as the app's
// ThemePalette.omarchy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { omarchyVars, type OmarchyPalette } from '../web/theme.ts';
import { contrast, statusTones, statusVars } from '../web/statusColors.ts';

const repo = new URL('../../../', import.meta.url);
const source = JSON.parse(readFileSync(new URL('packages/design/palettes.json', repo), 'utf8')) as { palettes: Array<OmarchyPalette & { id: string }> };

/** The app's palettes, read from its Swift: dark("id", "Name", bg: "#…", …). */
function appPalettes() {
  const swift = readFileSync(new URL('apps/ios/Sources/Domain/BuiltinPalettes.swift', repo), 'utf8');
  const body = swift.slice(swift.indexOf('static let all'), swift.indexOf('static func named'));
  return [...body.matchAll(/(dark|light)\("([\w-]+)", "([^"]+)",([\s\S]*?)\)(?:,|\n)/g)].map(([, mode, id, name, args]) => {
    const v = Object.fromEntries([...args.matchAll(/(\w+): "(#[0-9a-fA-F]{6})"/g)].map((m) => [m[1], m[2]]));
    // The app's make(): its arguments onto colors.toml's keys.
    const colors = {
      background: v.bg, dark_background: v.dark, darker_background: v.darker, lighter_background: v.lighter, selection: v.selection,
      foreground: v.fg, bright_foreground: v.bright, dark_foreground: v.dim, muted: v.dim, accent: v.accent,
      red: v.red, green: v.green, yellow: v.yellow, blue: v.blue, magenta: v.magenta, cyan: v.cyan,
    };
    return { id, name, mode, colors };
  });
}

test('the app pairs the same palettes with a dark side as the shared source does', () => {
  const swift = readFileSync(new URL('apps/ios/Sources/Domain/BuiltinPalettes.swift', repo), 'utf8');
  const app = [...swift.matchAll(/(?:dark|light)\("([\w-]+)"[^\n]*\n[^\n]*\n[^\n]*\.paired\(with: "([\w-]+)"\)/g)].map((m) => [m[1], m[2]]);
  const shared = (source.palettes as Array<{ id: string; dark?: string }>).filter((p) => p.dark).map((p) => [p.id, p.dark]);
  assert.deepEqual(app, shared);
  assert.deepEqual(shared, [['graphite', 'graphite-dark']]);
});

test('the app carries the palettes the shared source has, in the same order, with the same colours', () => {
  const app = appPalettes();
  assert.equal(app.length, 17);
  assert.deepEqual(app, source.palettes.map(({ id, name, mode, colors }) => ({ id, name, mode, colors })));
});

/** Which colors.toml keys the app's ThemePalette.omarchy picks for each colour (Theme.swift). */
function appMapping(): Record<string, string[]> {
  const swift = readFileSync(new URL('apps/ios/Sources/Domain/Theme.swift', repo), 'utf8');
  const fn = swift.slice(swift.indexOf('static func omarchy(_ theme: OmarchyTheme) -> ThemePalette?'));
  const head = fn.slice(0, fn.indexOf('return ThemePalette('));
  const call = fn.slice(fn.indexOf('return ThemePalette('), fn.indexOf('terminal:'));
  const keys = (args: string) => [...args.matchAll(/"(\w+)"/g)].map((k) => k[1]);
  // Picked in place, or before it and passed on by its name. A grey is its key's colour, made to read (`grey`).
  const named = Object.fromEntries([...head.matchAll(/(\w+) = pick\(([^)]*)\)/g)].map((m) => [m[1], keys(m[2])]));
  const out: Record<string, string[]> = { background: ['background'], text2: ['foreground'], accentInk: ['background'] };
  for (const m of call.matchAll(/(\w+): (?:grey\()?pick\(([^)]*)\)/g)) out[m[1]] = keys(m[2]);
  for (const m of call.matchAll(/(\w+): (\w+),/g)) if (named[m[2]]) out[m[1]] = named[m[2]];
  for (const m of call.matchAll(/(\w+): accent\b/g)) out[m[1]] = ['accent'];
  return out;
}

const WEB_VAR: Record<string, string> = {
  background: '--bg', surface: '--surface', raised: '--raised', sunken: '--sunken', text: '--text', text2: '--text-2', muted: '--muted', faint: '--faint',
  brand: '--brand', accent: '--accent', accentStrong: '--accent-strong', accentInk: '--accent-ink', run: '--run', done: '--done', limited: '--limited', danger: '--danger',
};

test("a palette's colours come out the same on the web as in the app: the same colors.toml key for each", () => {
  const mapping = appMapping();
  assert.deepEqual(Object.keys(mapping).sort(), Object.keys(WEB_VAR).sort(), 'the app maps these colours');
  // Every key its own colour, then each key missing in turn: the fallbacks must agree too.
  const keys = ['background', 'foreground', 'accent', 'dark_background', 'lighter_background', 'darker_background', 'selection', 'bright_foreground', 'dark_foreground', 'muted', 'cyan', 'blue', 'green', 'yellow', 'red'];
  const full = Object.fromEntries(keys.map((k, i) => [k, `#${(0x101010 * (i + 1)).toString(16).padStart(6, '0')}`]));
  for (const missing of [null, ...keys.filter((k) => !['background', 'foreground', 'accent'].includes(k))]) {
    const colors = { ...full };
    if (missing) delete colors[missing];
    const web = omarchyVars({ name: 't', mode: 'dark', colors });
    for (const [colour, picks] of Object.entries(mapping)) {
      const app = picks.map((k) => colors[k]).find(Boolean) ?? colors.foreground;
      assert.equal(web[WEB_VAR[colour]], app, `${colour} (${WEB_VAR[colour]})${missing ? ` without ${missing}` : ''}`);
    }
  }
});

test('default themes match the native token values and bundled typefaces', () => {
  const css = readFileSync(new URL('../web/tokens.css', import.meta.url), 'utf8');
  const swift = readFileSync(new URL('apps/ios/Sources/Domain/Theme.swift', repo), 'utf8');
  const style = readFileSync(new URL('apps/ios/Sources/Platform/Style.swift', repo), 'utf8');
  for (const font of ['Rubik', 'JetBrains Mono']) {
    assert.ok(css.includes(font) && style.includes('= "' + font + '"'), font);
  }
  const web: Record<string, string> = {};
  for (const mode of ['dark', 'light']) {
    const block = css.split(mode === 'dark' ? ':root {' : ":root[data-theme='light'] {")[1].split('}')[0];
    for (const m of block.matchAll(/(--[\w-]+): (#[\da-f]{6});/g)) web[m[1]] = m[2];
    const native = swift.split('static let ' + mode + ' = ThemePalette(')[1].split('terminal:')[0];
    for (const [role, token] of Object.entries(WEB_VAR)) {
      const hex = new RegExp(role + ': "(#[a-f0-9]{6})"').exec(native)?.[1];
      assert.ok(hex, role);
      assert.equal(web[token], hex, mode + ' ' + token);
    }
    verifyStatusContrast(mode, web);
  }
});


function verifyStatusContrast(name: string, tokens: Record<string, string>) {
  const vars = statusVars(tokens);
  for (const tone of new Set(Object.values(statusTones))) {
    const ratio = contrast(vars['--status-' + tone + '-ink'], vars['--status-' + tone + '-base']);
    assert.ok(ratio >= 4.5, name + ' ' + tone + ' contrast ' + ratio.toFixed(2));
  }
}

test('status labels stay legible on all built-in palettes without changing their source tokens', () => {
  for (const p of source.palettes) verifyStatusContrast(p.id, Object.freeze(omarchyVars(p)));
  assert.deepEqual(Object.keys(statusTones).filter((s) => statusTones[s as keyof typeof statusTones] === 'request'), ['needs you']);
});
