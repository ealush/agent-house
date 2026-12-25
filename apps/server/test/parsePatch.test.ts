import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePatch } from '../web/patch.ts';

const patch = `diff --git a/README.md b/README.md
index 1..2 100644
--- a/README.md
+++ b/README.md
@@ -1,2 +1,3 @@
 # Hello
+
+More.
@@ -40,3 +41,4 @@
 a
+b
@@ -90,2 +91,3 @@ function render() {
 c
+d
`;

test("hunks say where they are, and a file's first one at its top is left out", () => {
  const [f] = parsePatch(patch);
  const hunks = f.lines.filter((l) => l.kind === 'hunk').map((l) => l.text);
  assert.deepEqual(hunks, ['Line 41', '… function render() {']);
  assert.equal(f.lines[0].text, '# Hello');
  assert.equal(f.add, 4);
});

test('a removed line that starts with "-- " and an added one with "++ " are lines, not a header', () => {
  const [f, next] = parsePatch(['diff --git a/q.sql b/q.sql', 'index 1..2 100644', '--- a/q.sql', '+++ b/q.sql', '@@ -1,2 +1,2 @@', '--- all users', '+++ all teams', ' select 1;', 'diff --git a/b.txt b/b.txt', 'new file mode 100644', '--- /dev/null', '+++ b/b.txt', '@@ -0,0 +1 @@', '+b', ''].join('\n'));
  assert.deepEqual(f.lines.map((l) => [l.kind, l.text, l.n]), [['del', '-- all users', 1], ['add', '++ all teams', 1], ['ctx', 'select 1;', 2]]);
  assert.deepEqual([f.add, f.del, next.path, next.add, next.del], [1, 1, 'b.txt', 1, 0]);
});

test('a file name git puts in quotes is read back as it is', () => {
  const [f] = parsePatch('diff --git "a/say \\"hi\\".md" "b/say \\"hi\\".md"\n@@ -1 +1 @@\n+a\n');
  assert.equal(f.path, 'say "hi".md');
});
