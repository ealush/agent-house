// The words of a project's setup in New session (web/setupWords.ts; docs/spec/18-checkouts.md, CHK-7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SetupView } from '../web/api.ts';
import { changedVariables, holds, savedMeanwhile, setupAsks, setupOpens, setupUnread, setupValue, sinceShown } from '../web/setupWords.ts';

const line = (l: string) => ({ line: l, drawn: [{ text: l }], secret: false });
const vars = (...lines: string[]) => ({ id: lines.join(), names: lines.map((l) => l.split('=')[0]), lines: lines.map(line) });
const view = (is: Partial<SetupView> = {}): SetupView => ({ project: { name: 'harbor', path: '/code/harbor' }, trusted: true, another: false, state: 'ask', command: null, files: [], at: null, by: null, proposal: null, was: null, newLine: false, env: null, wasEnv: null, suggestion: null, offered: [], ...is }) as SetupView;
const says = (o: { first: string; rest: string }) => `${o.first} ${o.rest}`.trim();

test('what couldn’t be read is said: the setup, or the folder before it', () => {
  assert.equal(setupUnread(false, false), 'The setup of this project couldn’t be read.');
  assert.equal(setupUnread(false, true), 'The setup of this project couldn’t be read just now: this is what it was.');
  assert.equal(setupUnread(true, false), 'This folder couldn’t be looked at just now, so its project’s setup isn’t known.');
  assert.equal(setupUnread(true, true), 'This folder couldn’t be looked at just now, so its project’s setup isn’t known. This is what it was.');
});

test('the first words of a setup’s page name what there is to see', () => {
  const proposal = { ...line('make'), id: 'p' };
  assert.equal(says(setupOpens(view({ proposal, env: vars('A=1', 'B=2', 'C=3') }), { line: 'make' })), 'Nothing runs until you save. From then on this runs in every new checkout of harbor, with the 3 variables below, before its agent starts.');
  assert.equal(says(setupOpens(view({ state: 'set', command: line('make'), env: vars('A=1') }), { line: 'make', on: 'tower' })), 'Runs in every new checkout of harbor on tower, with the 1 variable below, before its agent starts.');
  assert.equal(says(setupOpens(view({ proposal }), { line: 'make all' })), 'Nothing runs until you save. From then on your own line runs in every new checkout of harbor, before its agent starts.', 'not the one it proposes, right under it');
  assert.match(says(setupOpens(view({ proposal }), { line: '' })), /From then on this runs/);
  assert.equal(says(setupOpens(view(), { line: '' })), 'Nothing runs until you save. From then on this runs in every new checkout of harbor, before its agent starts.');
  const others = view({ state: 'changed', command: line('make'), env: vars('A=2', 'B=1', 'N=1'), wasEnv: { names: ['A', 'B', 'C', 'D'], lines: ['A=1', 'B=1', 'C=1', 'D=1'].map(line), shown: true } });
  assert.equal(says(setupOpens(others, { line: 'make' })), 'The variables harbor sets have changed. N is new. A has another value. C and D are gone. Nothing runs until you save.');
  assert.equal(says(setupOpens({ ...others, wasEnv: { names: [], lines: null, shown: false } }, { line: 'make' })), 'You haven’t been shown the 3 variables harbor sets. Nothing runs until you save.');
  assert.equal(changedVariables({ env: vars(...'ABCDEFG'.split('').map((n) => `${n}=1`)), wasEnv: { names: [], lines: [], shown: true } }), 'A, B, C and 4 more are new.');
  assert.match(setupAsks(others)!, /^The variables harbor sets for its setup have changed\./);
  // It proposes its first line as well: that comes first. An older machine says it by the one before alone.
  const both = { ...others, proposal, newLine: true };
  assert.match(says(setupOpens(both, { line: 'make' })), /^Nothing runs until you save\. From then on this runs .*, with the 3 variables below,/);
  assert.equal(setupAsks(both), 'harbor proposes a setup for its new checkouts now. Until you’ve looked at it, new sessions start without one.');
  assert.match(setupAsks({ ...both, was: line('old'), newLine: undefined } as unknown as SetupView)!, /^The setup harbor proposes has changed\./);
  assert.match(says(setupOpens(others, { line: 'make', newer: true })), /^Yours isn’t saved\. Until you save it, the one saved meanwhile runs in/);
});

test('what was saved meanwhile is said by name', () => {
  const at = (n: number, command: string | null, ...files: string[]) => ({ at: n, command: command === null ? null : line(command), files: files.map((path) => ({ path, secret: false })) });
  assert.equal(savedMeanwhile(at(1, 'a'), at(1, 'a')), null);
  for (const [now, words] of [
    [at(2, 'b'), 'Another command.'],
    [at(2, 'a', '.env', 'x.log'), '.env and x.log are copied now.'],
    [at(2, null, 'y'), 'The command was removed. y is copied now.'],
    [at(2, null), 'The setup was removed.'],
    [at(2, 'a'), 'The same as before.'],
  ] as const) assert.equal(savedMeanwhile(at(1, 'a'), now), words);
  assert.equal(savedMeanwhile(at(1, 'a', 'x', 'y'), at(2, 'a', 'y')), 'x isn’t copied any more.');
  assert.equal(savedMeanwhile(at(1, null), at(2, 'a')), 'A command.');
  assert.equal(savedMeanwhile(at(1, null), at(2, null)), 'It was saved without a setup.');
  // Mine is there: it was saved, whoever's word of it was lost.
  const set = view({ state: 'set', command: line('a'), files: [{ path: 'x', secret: false }] });
  assert.deepEqual([holds(set, 'a', ['x']), holds(set, 'a', []), holds(set, 'b', ['x']), holds({ ...set, state: 'changed' }, 'a', ['x']), holds(view({ state: 'none' }), null, [])], [true, false, false, false, true]);
});

test('a state this page doesn’t know shows what’s known of it', () => {
  assert.equal(setupValue(view({ state: 'later' as never, command: line('make dev') })).says, 'make dev');
  assert.equal(setupValue(view({ state: 'later' as never })).says, 'Look at it');
});

test('what a page had shown stands beside what’s new since, whether or not it was answered', () => {
  const p = (l: string) => ({ ...line(l), id: l });
  const shown = view({ proposal: p('make'), env: vars('A=1') });
  const both = sinceShown(shown, view({ proposal: p('make all'), env: vars('A=2') }));
  assert.deepEqual([both.was?.line, both.wasEnv?.lines?.map((l) => l.line)], ['make', ['A=1']]);
  const same = sinceShown(shown, shown);
  assert.deepEqual([same.was, same.wasEnv], [null, null]);
});
