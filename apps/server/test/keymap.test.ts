// One keymap for both clients (KEY-01). packages/protocol/keymap.json holds every command's
// default chords; the web reads it (web/shortcuts.ts), and the app's CommandCatalog
// (apps/ios/Sources/Keyboard/Commands.swift) must carry the same chords in the same order (the
// app builds with Apple's tools alone, so it keeps its Swift and this holds it to the source,
// as palettes.test.ts does for the palettes). A chord a browser keeps for itself (⌘N opens a
// window, ⌘⌥I the inspector) is listed under `browserTakes`: the web leaves it out. Where the Mac
// app's chords differ (⌘[ is Back there), `macChords` holds them, written in Swift as
// `chords: onMac ? [the Mac's] : [the others']`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COMMANDS, type Chord } from '../web/shortcuts.ts';

/** A chord as the keymap writes it: modifiers in Apple's order (⌃ ⌥ ⇧ ⌘), then the key ("Space" for " "); a two-key chord's steps spaced. */
const chordText = (c: Chord): string =>
  [c.ctrl && 'ctrl', c.alt && 'alt', c.shift && 'shift', c.meta && 'meta', c.key === ' ' ? 'Space' : c.key].filter(Boolean).join('+') + (c.then ? ` ${chordText(c.then)}` : '');
function chordFromText(text: string): Chord {
  const [step, next] = text.split(' ');
  const [, mods, key] = /^((?:(?:ctrl|alt|shift|meta)\+)*)(.+)$/.exec(step)!;
  const chord: Chord = { key: key === 'Space' ? ' ' : key };
  for (const mod of mods.split('+').filter(Boolean)) chord[mod as 'ctrl' | 'alt' | 'shift' | 'meta'] = true;
  if (next) chord.then = chordFromText(next);
  return chord;
}

const repo = new URL('../../../', import.meta.url);
type Entry = {
  chords: string[];
  browserTakes?: string[];
  only?: 'app' | 'web';
  /** The Mac app's own (Catalyst builds only). */
  mac?: boolean;
  /** The Mac app's chords, where they aren't `chords`. */
  macChords?: string[];
};
const keymap = JSON.parse(readFileSync(new URL('packages/protocol/keymap.json', repo), 'utf8')) as { commands: Record<string, Entry> };
const entries = Object.entries(keymap.commands);

/** The app's catalog, read from its Swift: Command("id", .group, "Label", "Detail", chords: [c("p", meta: true, shift: true), …]…),
 * or `chords: onMac ? [the Mac's] : [the others']`. */
function appCommands(): Map<string, { chords: string[]; mac: string[] }> {
  const swift = readFileSync(new URL('apps/ios/Sources/Keyboard/Commands.swift', repo), 'utf8');
  const body = swift.slice(swift.indexOf('enum CommandCatalog'), swift.indexOf('static let all:'));
  const read = (list: string) =>
    [...list.matchAll(/c\("((?:[^"\\]|\\.)*)"((?:, (?:meta|ctrl|alt|shift): true)*)\)/g)].map(([, key, mods]) => {
      const set = new Set([...mods.matchAll(/(\w+): true/g)].map((x) => x[1]));
      return chordText({ key: key.replace(/\\\\/g, '\\'), meta: set.has('meta'), ctrl: set.has('ctrl'), alt: set.has('alt'), shift: set.has('shift') });
    });
  const out = new Map<string, { chords: string[]; mac: string[] }>();
  for (const m of body.matchAll(/Command\("([\w-]+)", \.\w+, "(?:[^"\\]|\\.)*", "(?:[^"\\]|\\.)*"(.*)\),?\n/g)) {
    const [, mac, list = ''] = /chords: (?:onMac \? \[(.*?)\] : )?\[(.*?)\](?=, scopes|, field|, terms|$)/.exec(m[2]) ?? [];
    out.set(m[1], { chords: read(list), mac: read(mac ?? list) });
  }
  return out;
}

test('the keymap is well formed: usable chords, written one way, read back the same', () => {
  assert.ok(entries.length > 100, `${entries.length} commands`);
  for (const [id, e] of entries) {
    assert.ok(/^[a-z0-9-]+$/.test(id), id);
    assert.ok(e.only === undefined || e.only === 'app' || e.only === 'web', `${id}: only is app or web`);
    for (const text of e.chords) {
      const chord = chordFromText(text);
      assert.ok(chord.ctrl || chord.alt || chord.meta, `${id}: ${text} needs Ctrl, Alt or ⌘ (a bare key is text)`);
      assert.equal(chordText(chord), text, `${id}: ${text} is written in the keymap's order (ctrl, alt, shift, meta, key)`);
    }
    for (const text of e.browserTakes ?? []) assert.ok(e.chords.includes(text), `${id}: browserTakes ${text} is one of its chords`);
    if (e.macChords) assert.ok(e.only !== 'web' && !e.mac, `${id}: macChords is for an app command both builds have`);
    for (const text of e.macChords ?? []) assert.equal(chordText(chordFromText(text)), text, `${id}: macChords ${text} is written in the keymap's order`);
  }
});

test("the web's default chords are the keymap's, less what a browser keeps", () => {
  const drift: string[] = [];
  for (const cmd of COMMANDS) {
    const e = keymap.commands[cmd.id];
    if (!e || e.only === 'app') {
      drift.push(`${cmd.id}: not in the keymap for the web`);
      continue;
    }
    const want = e.chords.filter((t) => !e.browserTakes?.includes(t));
    const have = cmd.chords.map(chordText);
    if (have.join(' ') !== want.join(' ')) drift.push(`${cmd.id}: web [${have.join(', ')}], keymap [${want.join(', ')}]`);
  }
  const web = new Set(COMMANDS.map((c) => c.id as string));
  for (const [id, e] of entries) if (e.only !== 'app' && !web.has(id)) drift.push(`${id}: in the keymap for the web, which has no such command`);
  assert.deepEqual(drift, []);
});

test("the app's default chords are the keymap's, in the same order", () => {
  const app = appCommands();
  assert.ok(app.size > 100, `read ${app.size} commands from Commands.swift`);
  const drift: string[] = [];
  for (const [id, { chords, mac }] of app) {
    const e = keymap.commands[id];
    if (!e || e.only === 'web') {
      drift.push(`${id}: not in the keymap for the app`);
      continue;
    }
    const macWant = e.macChords ?? e.chords;
    if (chords.join(' ') !== e.chords.join(' ')) drift.push(`${id}: app [${chords.join(', ')}], keymap [${e.chords.join(', ')}]`);
    if (mac.join(' ') !== macWant.join(' ')) drift.push(`${id}: Mac app [${mac.join(', ')}], keymap [${macWant.join(', ')}]`);
  }
  for (const [id, e] of entries) if (e.only !== 'web' && !app.has(id)) drift.push(`${id}: in the keymap for the app, which has no such command`);
  assert.deepEqual(drift, []);
});

test('no chord runs two commands in the same client', () => {
  for (const client of ['app', 'mac', 'web'] as const) {
    const seen = new Map<string, string>();
    for (const [id, e] of entries) {
      if (e.only && e.only !== (client === 'mac' ? 'app' : client)) continue;
      if (e.mac && client !== 'mac') continue;
      for (const text of client === 'mac' ? (e.macChords ?? e.chords) : e.chords) {
        if (client === 'web' && e.browserTakes?.includes(text)) continue;
        assert.ok(!seen.has(text), `${client}: ${text} is both ${seen.get(text)} and ${id}`);
        seen.set(text, id);
      }
    }
  }
});
