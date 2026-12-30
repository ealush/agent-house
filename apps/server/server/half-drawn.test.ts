import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pickerAtBottom } from './agentgate.ts';
import { asksHowToResume, asksModelSwitch, parsePicker, parseQuestionDialog } from './choices.ts';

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
