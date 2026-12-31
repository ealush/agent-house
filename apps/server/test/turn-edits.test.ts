// What a turn edited, as the line under it says (web/gui/turnEdits.ts): only what is known.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineCount, turnEdits, type EditKind } from '../web/gui/turnEdits.ts';
import { diffLines, type DiffLine } from '../web/gui/diff.ts';

const KINDS: Record<string, EditKind> = { Edit: 'edit', Write: 'write', apply_patch: 'patch' };
type Did = [name: string, args: Record<string, unknown>, data?: Record<string, unknown> | null, more?: Record<string, unknown>];
const edited = (did: Did[], known = true) => {
  const calls = did.map(([name, args], i) => ({ id: `c${i}`, name, args }));
  const results = Object.fromEntries(did.flatMap(([, , data, more], i) => (data === null ? [] : [[`c${i}`, { callId: `c${i}`, text: '', isError: false, data, ...more }]])));
  return turnEdits([{ kind: 'tools', key: '1', calls }], results, (n) => KINDS[n] ?? null, (p) => p.replace('/w/', ''), known);
};
const of = (...did: Did[]) => {
  const files = edited(did);
  return [files.map((f) => f.path).join(', '), lineCount(files)];
};
const at = (oldStart: number, ...lines: string[]) => ({ structuredPatch: [{ oldStart, newStart: oldStart, lines }] });
const patch = (...lines: string[]) => at(1, ...lines);

test('the files a turn edited, each once, with the lines put in and taken out', () => {
  assert.deepEqual(of(
    ['Edit', { file_path: '/w/a.ts' }, patch(' one', '-two', '+three', '+four')],
    ['Bash', { command: 'sed -i s/a/b/ c.ts' }, {}],
    ['Write', { file_path: '/w/b.ts', content: 'x\ny' }, { type: 'create', structuredPatch: [] }],
    ['Edit', { file_path: 'a.ts' }, patch('+five')],
  ), ['a.ts, b.ts', '+5 −1']);
  assert.deepEqual(of(['apply_patch', { input: '*** Begin Patch\n*** Update File: a.ts\n@@\n one\n-two\n+three\n*** Add File: b.ts\n+x\n*** End Patch' }, {}]), ['a.ts, b.ts', '+2 −1']);
});

test('what ends the last line is no line', () => {
  const made = (content: string) => of(['Write', { file_path: '/w/a.ts', content }, { type: 'create', structuredPatch: [] }]);
  assert.deepEqual([made('one\ntwo\n'), made('one\ntwo'), made('\n'), made('')], [['a.ts', '+2'], ['a.ts', '+2'], ['a.ts', '+1'], ['a.ts', '']]);
  assert.deepEqual(of(['Edit', { file_path: '/w/a.ts' }, patch(' one', '-two', '\\ No newline at end of file', '+two', '+three')]), ['a.ts', '+1']);
});

test('several edits of a file are one: what it is now against what it was', () => {
  const make: Did = ['Write', { file_path: '/w/a.ts', content: 'one\ntwo\nthree\n' }, { type: 'create', structuredPatch: [] }];
  assert.deepEqual(of(make, ['Edit', { file_path: '/w/a.ts' }, patch(' one', '-two', '+2', ' three')]), ['a.ts', '+3'], 'a new file, then a line of it');
  const edit = (...lines: string[]): Did => ['Edit', { file_path: '/w/a.ts' }, at(10, ...lines)];
  assert.deepEqual(of(edit(' a', '-b', '+c'), edit(' a', '-c', '+d')), ['a.ts', '+1 −1'], 'a line written twice');
  assert.deepEqual(of(edit(' a', '-b', '+c'), edit(' a', '-c', '+b')), ['', ''], 'and back as it was: nothing changed');
  assert.deepEqual(of(edit(' a', '-b', '+c'), edit(' a', '-x', '+d')), ['a.ts', ''], 'something else wrote there in between');
  assert.deepEqual(of(make, ['Edit', { file_path: '/w/a.ts' }, at(3, ' three', '-four')]), ['a.ts', ''], 'past the end of what it had made');
  const codex = (...hunk: string[]): Did => ['apply_patch', { input: ['*** Begin Patch', '*** Update File: a.ts', '@@', ...hunk, '*** End Patch'].join('\n') }, {}];
  assert.deepEqual(of(codex(' a', '-b', '+c'), codex(' x', '+y')), ['a.ts', '+2 −1'], 'no places said, and they share no line');
  assert.deepEqual(of(codex(' a', '-b', '+c'), codex(' a', '-c', '+d')), ['a.ts', ''], 'the second takes out what the first put in');
  assert.deepEqual(of(codex('-a', '-b', '+a', '+c')), ['a.ts', '+1 −1'], 'a line it takes out and puts in again');
  const did = (from: string, to: string, ...hunk: string[]): Did => ['apply_patch', { input: ['*** Begin Patch', `*** Update File: ${from}`, ...(to ? [`*** Move to: ${to}`] : []), '@@', ...hunk, '*** End Patch'].join('\n') }, {}];
  assert.deepEqual(of(did('a.ts', 'b.ts', ' a', '-b', '+c')), ['b.ts', '+1 −1'], 'moved with a change: one file, under its new name');
  assert.deepEqual(of(did('a.ts', 'b.ts', ' a', '-b', '+c'), did('b.ts', '', ' a', '-c', '+d')), ['b.ts', ''], 'and the same line again: not +2 −2 in two files');
  assert.deepEqual(of(did('a.ts', '', '-x', '+y'), did('a.ts', 'b.ts', '-b', '+c'), did('b.ts', '', '+z')), ['b.ts', '+3 −2']);
  assert.deepEqual(of(did('b.ts', '', '+z'), did('a.ts', 'b.ts', '-b', '+c')), ['b.ts', ''], 'onto one that was there');
});

test('any edits, one after the other, count as the first file against the last', () => {
  let seed = 7;
  const upTo = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const hunks = (a: string[], b: string[]) => {
    const [all, out] = [diffLines(a, b), [] as { oldStart: number; lines: string[] }[]];
    const near = all.map((_, i) => all.slice(Math.max(0, i - 3), i + 4).some((l) => l.kind !== 'ctx'));
    let old = 1;
    all.forEach((l, i) => {
      if (near[i]) (near[i - 1] ? out.at(-1)! : (out.push({ oldStart: old, lines: [] }), out.at(-1)!)).lines.push({ ctx: ' ', del: '-', add: '+', hunk: '', file: '' }[l.kind] + l.text);
      if (l.kind !== 'add') old++;
    });
    return out;
  };
  const count = (lines: DiffLine[]) => lineCount([{ path: '', lines, added: lines.filter((l) => l.kind === 'add').length, removed: lines.filter((l) => l.kind === 'del').length, whole: true }]);
  for (let round = 0; round < 400; round++) {
    const first = Array.from({ length: 5 + upTo(60) }, (_, i) => `line ${i}`);
    let file = first;
    const did: Did[] = [];
    for (let n = 1 + upTo(5); n > 0; n--) {
      const next = [...file];
      for (let k = 1 + upTo(3); k > 0; k--) next.splice(upTo(next.length + 1), upTo(4), ...Array.from({ length: upTo(4) }, () => `new ${upTo(1000)}`));
      if (hunks(file, next).length) did.push(['Edit', { file_path: '/w/a.ts' }, { structuredPatch: hunks(file, next) }]);
      file = next;
    }
    const [f] = edited(did);
    assert.equal(f ? `${f.whole} ${lineCount([f])}` : 'true ', `true ${count(diffLines(first, file))}`, `round ${round}`);
    for (const l of f?.lines ?? []) if (l.kind !== 'hunk') assert.equal(l.text, (l.kind === 'del' ? first : file)[l.n! - 1], `round ${round}: line ${l.n}`);
  }
});

test('without a patch, a number only where whole lines are known', () => {
  const edit = (old_string: string, new_string: string, more = {}) => of(['Edit', { path: '/w/a.ts', old_string, new_string, ...more }, {}])[1];
  const long = Array.from({ length: 600 }, (_, i) => `line ${i}`);
  assert.equal(edit(long.join('\n'), long.with(300, 'other').join('\n')), '+1 −1', 'one line in the middle of a long text');
  assert.equal(edit('one\ntwo\n', 'one\nand\ntwo\n'), '+1');
  assert.equal(edit('a', 'b'), '+1 −1', 'within one line, or all of it');
  assert.equal(edit('a', ''), '', 'a word taken out leaves its line, a last line does not');
  assert.equal(edit('one\ntwo', 'one'), '', 'the rest of the line may stay');
  assert.equal(edit('b()', 'a()\n  b()'), '', 'the line may begin before it');
  assert.equal(edit('a', 'b', { replace_all: true }), '', 'in how many places isn’t said');
  assert.equal(edit(['x', ...long, 'y'].join('\n'), ['x', ...long.map((l) => `${l}!`), 'y'].join('\n')), '', 'too much to look through');
  assert.deepEqual(of(['Edit', { path: '/w/a.ts', command: 'view' }, {}]), ['', ''], 'reading is no edit');
  const words = (old_string: string, new_string: string): Did => ['Edit', { path: '/w/a.ts', old_string, new_string }, {}];
  assert.deepEqual(of(words('one\ntwo', 'one\nand\ntwo'), words('an', 'or an')), ['a.ts', ''], 'a line put in, then a word of it: +1, not +2 −1');
  assert.deepEqual(of(words('red', 'blue'), words('car', 'bike')), ['a.ts', ''], 'two words, on one line or on two');
  assert.deepEqual(of(words('red', 'blue'), ['Edit', { file_path: '/w/a.ts' }, patch('-x', '+y')]), ['a.ts', ''], 'and beside a patch');
  assert.deepEqual(of(words('red', 'blue'), ['Edit', { path: '/w/b.ts', old_string: 'red', new_string: 'blue' }, {}]), ['a.ts, b.ts', '+2 −2'], 'one each');
});

test('no number, and no fewer files, of a turn that began before what is here', () => {
  const [a] = edited([['Edit', { file_path: '/w/a.ts' }, patch('+x')]], false);
  assert.deepEqual([a.path, a.whole, lineCount([a])], ['a.ts', false, '']);
});

test('what failed, was refused, or has not ended is no edit', () => {
  const args = { file_path: '/w/a.ts', old_string: 'a', new_string: 'b' };
  assert.deepEqual(of(['Edit', args, {}, { isError: true }], ['Edit', args, {}, { refused: true }], ['Edit', args, {}, { running: true }], ['Edit', args, null]), ['', '']);
});

test('no number where not every line is known', () => {
  const cut = `a\n… 900 characters not shown …\nb`;
  assert.deepEqual(of(['Write', { file_path: '/w/a.ts', content: 'x\ny' }, {}]), ['a.ts', ''], 'written over a file that may have been there');
  assert.deepEqual(of(['Write', { file_path: '/w/a.ts', content: cut }, { type: 'create' }]), ['a.ts', '']);
  assert.deepEqual(of(['Edit', { file_path: '/w/a.ts', old_string: cut, new_string: 'x' }, {}], ['Edit', { file_path: '/w/b.ts' }, patch('+x')]), ['a.ts, b.ts', '']);
  assert.deepEqual(of(['apply_patch', { input: '*** Begin Patch\n*** Delete File: a.ts\n*** End Patch' }, {}]), ['a.ts', ''], 'taken away whole: how long it was isn’t said');
});
