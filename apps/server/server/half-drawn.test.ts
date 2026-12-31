import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileGates, mayBeAsking, pickerAtBottom, pickerLast, readGate } from './agentgate.ts';
import { asksHowToResume, asksModelSwitch, beginsOn, parseAgyQuestion, parsePicker, parseQuestionDialog, screenLines } from './choices.ts';
import { DEFAULT_PRESETS } from './config.ts';

// Breakdown 2, step 3, the part that needs no real agent: half-drawn screens
// made by truncating the Claude recordings already here at every row
// boundary, as a redraw caught before its foot and its last rows land. A
// truncation may read as the same ask, only less of it, or as no ask; it must
// never invent an option the whole screen does not have, and it must not
// stand as a picker at the bottom (what a pass answers from) until every
// option of the whole screen is in sight. Menu and limit screens still wait
// for a real Claude session; nothing here captures one.

const FIXTURES = join(import.meta.dirname, 'fixtures');
const manifest = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures-manifest.json'), 'utf8')) as {
  screens: { file: string; agent: string; kind: string }[];
};
const screens = manifest.screens.filter(
  (s) => s.agent === 'claude' && ['question', 'permission', 'plan'].includes(s.kind) && s.file.endsWith('.txt'),
);

/** The options a screen reads as, picker and question dialog together. */
const optionsOf = (lines: string[]) =>
  [...(parsePicker(lines)?.options ?? []), ...(parseQuestionDialog(lines)?.options ?? [])].map((o) =>
    o.label.replace(/[─━ ]+$/, ''),
  );

test('a half-drawn Claude screen invents no option, and answers only once whole', () => {
  // The rows below are only worth anything over screens that do ask.
  assert.ok(screens.length >= 60, `${screens.length} Claude ask screens in the manifest`);
  let asking = 0;
  let truncations = 0;
  for (const screen of screens) {
    const lines = readFileSync(join(FIXTURES, screen.file), 'utf8').split('\n');
    const whole = optionsOf(lines);
    if (whole.length) asking++;
    const wholeUntold = asksHowToResume(lines) || asksModelSwitch(lines);
    for (let n = 0; n < lines.length; n++) {
      const part = lines.slice(0, n);
      truncations++;
      const where = `${screen.file} cut after row ${n}`;
      const got = optionsOf(part);
      assert.ok(got.length <= whole.length, `${where}: ${got.length} options, the whole screen has ${whole.length}`);
      // Each option read off the part is the start of one the whole screen
      // has: a wrapped label cut short, never a different answer.
      const left = [...whole];
      for (const label of got) {
        const at = left.findIndex((w) => w.startsWith(label));
        assert.notEqual(at, -1, `${where}: invented option ${JSON.stringify(label)}`);
        left.splice(at, 1);
      }
      if (asksHowToResume(part) || asksModelSwitch(part))
        assert.ok(wholeUntold, `${where}: reads as resume/model-switch, the whole screen does not`);
      // Standing as the picker at the bottom is what lets a pass answer it:
      // that takes every option of the whole screen, in sight and whole.
      if (pickerAtBottom(part)) assert.deepEqual(got, whole, `${where}: answerable before it is whole`);
    }
  }
  assert.ok(asking >= 40, `${asking} of the screens read as an ask whole`);
  assert.ok(truncations >= 1000, `${truncations} truncations read`);
});

// The same check for the other agents' recordings, each read by its own
// readers: the picker with its preset's beginning (Codex permissions, Grok
// plans and questions), the question dialog (agy), and the gate reader on
// the rows it is really given (non-blank, last 40: first-run, trust and
// sign-in screens). A menu recording is an ordinary answer ending in a
// numbered list over its box: no truncation of it may read as asking.
test("a half-drawn screen of another agent invents no option, and answers only once whole", () => {
  const presetOf = (s: { agent: string; file: string }) =>
    DEFAULT_PRESETS.find((p) => p.id === (s.file.includes('pi-8-') ? 'pi' : s.agent === 'agy' ? 'gemini' : s.agent));
  const clean = (o: { label: string }) => o.label.replace(/[─━ ]+$/, '');
  const readers = (s: { agent: string; file: string }, lines: string[]) => {
    const preset = presetOf(s);
    const begins = beginsOn(preset, screenLines(lines.join('\n')));
    const shaped = lines.map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-40);
    const gate = preset ? readGate(shaped, compileGates(preset)) : null;
    return {
      picker: parsePicker(lines, 8, begins ?? undefined)?.options.map(clean) ?? [],
      dialog: [...(parseQuestionDialog(lines)?.options ?? []), ...(parseAgyQuestion(lines)?.options ?? [])].map(clean),
      gateKind: gate?.gate.kind ?? null,
      gateOptions: gate?.options?.map(clean) ?? [],
      shaped,
    };
  };
  const noInvented = (where: string, got: string[], whole: string[]) => {
    assert.ok(got.length <= whole.length, `${where}: ${got.length} options, the whole screen has ${whole.length}`);
    const left = [...whole];
    for (const label of got) {
      const at = left.findIndex((w) => w.startsWith(label));
      assert.notEqual(at, -1, `${where}: invented option ${JSON.stringify(label)}`);
      left.splice(at, 1);
    }
  };

  const others = manifest.screens.filter((s) => s.agent !== 'claude' && s.file.endsWith('.txt'));
  const asks = others.filter((s) => ['question', 'permission', 'plan'].includes(s.kind));
  const gates = others.filter((s) => s.kind === 'gate');
  const menus = others.filter((s) => s.kind === 'menu');
  assert.ok(asks.length >= 30 && gates.length >= 20 && menus.length >= 20, `${asks.length} ask, ${gates.length} gate, ${menus.length} menu screens`);

  let asking = 0;
  let truncations = 0;
  const kindFlips = new Set<string>();
  for (const screen of [...asks, ...gates]) {
    const lines = readFileSync(join(FIXTURES, screen.file), 'utf8').split('\n');
    const whole = readers(screen, lines);
    if (whole.picker.length || whole.dialog.length || whole.gateKind) asking++;
    for (let n = 0; n < lines.length; n++) {
      const part = lines.slice(0, n);
      truncations++;
      const where = `${screen.file} cut after row ${n}`;
      const got = readers(screen, part);
      noInvented(`${where} picker`, got.picker, whole.picker);
      noInvented(`${where} dialog`, got.dialog, whole.dialog);
      noInvented(`${where} gate`, got.gateOptions, whole.gateOptions);
      if (asksHowToResume(part) || asksModelSwitch(part))
        assert.ok(asksHowToResume(lines) || asksModelSwitch(lines), `${where}: reads as resume/model-switch, the whole screen does not`);
      if (pickerAtBottom(part))
        assert.deepEqual([...got.picker, ...got.dialog], [...whole.picker, ...whole.dialog], `${where}: answerable before it is whole`);
      // Two recordings hold screens in a row: Hermes asks to set up a
      // provider, and under it the sign-in it then starts (and, in the
      // second, the prompt after cancelling). Cut between them it
      // rightly reads as the setup or sign-in it was; those flips are
      // pinned here by name, and no other gate screen may flip kind.
      if (got.gateKind && got.gateKind !== whole.gateKind) kindFlips.add(screen.file);
    }
  }
  assert.deepEqual([...kindFlips].sort(), ['gates/hermes-3-nous-device-code.txt', 'gates/hermes-4-prompt-after-cancel.txt']);
  assert.ok(asking >= 45, `${asking} of the screens read as an ask whole`);
  assert.ok(truncations >= 1300, `${truncations} truncations read`);

  let menuTruncations = 0;
  for (const screen of menus) {
    const lines = readFileSync(join(FIXTURES, screen.file), 'utf8').split('\n');
    for (let n = 0; n < lines.length; n++) {
      const part = lines.slice(0, n);
      menuTruncations++;
      const shown = part.map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-40);
      assert.equal(mayBeAsking(part) || pickerLast(shown) || pickerAtBottom(shown), false, `${screen.file} cut after row ${n}: an answer's list reads as asking`);
    }
  }
  assert.ok(menuTruncations >= 900, `${menuTruncations} menu truncations read`);
});
