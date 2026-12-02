// The architecture of a layer read from its diff (web/review/architecture.ts): only what the
// lines show, each claim with its lines. The same cases as the app's ArchitectureTests.swift.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePatch } from '../web/patch.ts';
import { baseName, claimsOf, definition, entryPoint, graph, importSpec, layout, read } from '../web/review/architecture.ts';

/** The demo's orbit-api #102: users.ts gains forgetUsers, a new teams route uses it. */
const patch = `diff --git a/src/routes/users.ts b/src/routes/users.ts
index 1111111..2222222 100644
--- a/src/routes/users.ts
+++ b/src/routes/users.ts
@@ -1,6 +1,10 @@
 import { db } from '../db';
-import { cache } from '../cache';
+import { ttlCache } from '../ttl';

 export async function listUsers() {
   return db.query('select * from users');
 }
+
+export function forgetUsers(ids: string[]) {
+  for (const id of ids) ttlCache.delete(id);
+}
-export function oldHelper() {}
diff --git a/src/routes/teams.ts b/src/routes/teams.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/routes/teams.ts
@@ -0,0 +1,7 @@
+import { forgetUsers } from './users';
+import express from 'express';
+
+export const teams = express.Router();
+teams.post('/teams/:id/leave', async (req, res) => {
+  forgetUsers([req.params.id]);
+  await fetch('https://audit.example.com/leave');
+});
diff --git a/test/users.test.ts b/test/users.test.ts
index 4444444..5555555 100644
--- a/test/users.test.ts
+++ b/test/users.test.ts
@@ -3,3 +3,6 @@ import { listUsers } from '../src/routes/users';
 test('lists', async () => {
   expect(await listUsers()).toHaveLength(2);
 });
+test('forgets', () => {
+  forgetUsers(['a']);
+});
diff --git a/src/legacy.ts b/src/legacy.ts
index 6666666..7777777 100644
--- a/src/legacy.ts
+++ b/src/legacy.ts
@@ -1,2 +1,2 @@
-const x = 1;
+const x = oldHelper();
 export default x;
`;

const overview = read(parsePatch(patch), 'abc1234def');

test('architecture: it says which parts of the system the layer touches', () => {
  assert.equal(overview.head, 'abc1234def', 'it describes that revision and no other');
  assert.deepEqual(new Set(overview.components.map((c) => c.id)), new Set(['src/routes', 'test', 'src']));
  assert.equal(overview.components.find((c) => c.id === 'test')?.role, 'tests');
  assert.equal(overview.components.find((c) => c.id === 'src/routes')?.files.length, 2);
  assert.deepEqual(overview.newFiles, new Set(['src/routes/teams.ts']));
});

test('architecture: dependencies added and dropped come from import lines', () => {
  const edge = (from: string, to: string) => overview.edges.find((e) => e.from === from && e.to === to);
  const uses = edge('src/routes/teams.ts', 'src/routes/users.ts');
  assert.ok(uses, 'a relative import resolves to the changed file');
  assert.equal(uses.change, 'added');
  assert.equal(uses.evidence[0].number, 1);
  assert.equal(uses.evidence[0].side, 'added');
  assert.equal(edge('src/routes/users.ts', 'module:src/ttl')?.change, 'added');
  assert.equal(edge('src/routes/users.ts', 'module:src/cache')?.change, 'removed');
  assert.equal(edge('src/routes/users.ts', 'module:src/db')?.change, 'kept', 'context lines show what stays');
  assert.equal(edge('src/routes/teams.ts', 'module:express')?.change, 'added');
  const before = graph(overview, false);
  const after = graph(overview, true);
  assert.ok(before.edges.some((e) => e.to === 'module:src/cache') && !after.edges.some((e) => e.to === 'module:src/cache'));
  assert.ok(!before.nodes.some((n) => n.id === 'src/routes/teams.ts'), "a new file isn't in the before picture");
  assert.ok(after.nodes.some((n) => n.id === 'src/routes/teams.ts'));
});

test('architecture: entry points, interfaces and uses across files name their lines', () => {
  const route = claimsOf(overview, 'entryPoint')[0];
  assert.equal(route.text, 'Route POST /teams/:id/leave');
  assert.equal(route.certainty, 'inDiff');
  assert.equal(route.evidence[0].path, 'src/routes/teams.ts');
  assert.equal(route.evidence[0].number, 5);
  assert.ok(claimsOf(overview, 'interfaceAdded').map((c) => c.text).includes('forgetUsers is new in users.ts'));
  assert.deepEqual(claimsOf(overview, 'interfaceRemoved').map((c) => c.text), ['oldHelper is gone from users.ts']);
  assert.ok(claimsOf(overview, 'uses').some((c) => c.text === 'teams.ts uses forgetUsers from users.ts' && c.certainty === 'inDiff' && c.evidence.length >= 2));
  const stale = claimsOf(overview, 'staleUse')[0];
  assert.equal(stale.text, 'legacy.ts still mentions oldHelper, which users.ts no longer has');
  assert.equal(stale.certainty, 'likely', 'a name, not a proven break');
  assert.ok(claimsOf(overview, 'boundary').map((c) => c.text).includes('Reaches the network (1 new line)'));
});

test('architecture: tests that move with it, and source that has none', () => {
  assert.deepEqual(claimsOf(overview, 'testsChanged').map((c) => c.text), ['users.test.ts: 3 added, 0 removed']);
  const untested = claimsOf(overview, 'untested').map((c) => c.text);
  assert.ok(untested.includes('No test named for teams.ts changes in this layer'));
  assert.ok(!untested.some((t) => t.includes('users.ts')), 'users.test.ts moves with it');
  assert.ok(claimsOf(overview, 'untested').every((c) => c.certainty === 'likely'));
});

test('architecture: other languages read their own imports and definitions', () => {
  assert.equal(importSpec('@testable import AgentHubKit', 'Tests/A.swift'), 'AgentHubKit');
  assert.equal(importSpec('from app.models import User', 'app/views.py'), 'app.models');
  assert.equal(importSpec('use crate::store::Db;', 'src/main.rs'), 'crate::store::Db');
  assert.equal(importSpec("const fs = require('node:fs');", 'bin/cli.js'), 'node:fs');
  assert.equal(definition('public struct ReviewModel {', 'Sources/Review/ReviewModel.swift'), 'ReviewModel');
  assert.equal(definition('    func inner() {}', 'Sources/A.swift'), null, "a member isn't the module's interface");
  assert.equal(definition('def handler(event):', 'fn.py'), 'handler');
  assert.equal(definition('func Serve(addr string) error {', 'main.go'), 'Serve');
  assert.equal(entryPoint("if ((m = route('POST', /^\\/api\\/sessions\\/x\\/answer$/))) {"), 'Route POST /api/sessions/x/answer');
  assert.equal(entryPoint('@main'), 'Program entry');
  assert.equal(entryPoint("const v = cache.get('users')"), null, "a map lookup isn't a route");
  assert.equal(baseName('Tests/Core/ReviewModelTests.swift'), 'reviewmodel');
  assert.equal(baseName('server/review.test.ts'), 'review');
});

test('architecture: the graph lays out from the entry side to what everything uses', () => {
  const spots = layout(['a', 'b', 'c', 'd'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'a', to: 'c' }, { from: 'c', to: 'a' }]);
  assert.equal(spots.get('a')?.column, 0);
  assert.equal(spots.get('b')?.column, 1);
  assert.equal(spots.get('c')?.column, 2, 'the longest path decides; a cycle back to a is cut');
  assert.deepEqual(spots.get('d'), { column: 0, row: 1 }, 'on its own, at the start');
});

test('architecture: an empty or unreadable diff says so', () => {
  const empty = read([], null);
  assert.equal(empty.components.length, 0);
  assert.equal(empty.claims.length, 0);
  const binary = read(parsePatch('diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ'), 'x');
  assert.equal(binary.unread, 1);
});
