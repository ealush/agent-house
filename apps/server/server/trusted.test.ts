// The list of what you've trusted, taking one back, and ah's line in the conversation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { ensureMigrated, getDb } from './db.ts';
import { withSaid } from './feed/stream.ts';
import type { Entry } from './feed/schema.ts';
import { KnownProjects } from './knownProjects.ts';
import { KnownSpaces, seenFolder } from './knownSpaces.ts';
import { given, givenLine, noted, Trusted } from './trusted.ts';

const entry = (seq: number, at: number): Entry => ({ seq, id: `e${seq}`, role: 'user', at, parts: [{ type: 'text', text: `m${seq}` }] }) as Entry;

test('ah’s line stands before the first thing after it, wherever that is asked for, and nowhere twice', () => {
  const all = [entry(1, 100), entry(4, 200), entry(6, 300)];
  const feed = { entries: all, floor: 0 };
  const shown = (entries: Entry[], at: number[], f = feed) => withSaid(entries, f, at.map((x) => ({ at: x, text: `s${x}` }))).map((e) => e.parts.map((p) => (p as { text: string }).text));
  assert.deepEqual(shown(all, [50]), [['s50', 'm1'], ['m4'], ['m6']]);
  assert.deepEqual(shown(all, [150, 160]), [['m1'], ['s150', 's160', 'm4'], ['m6']]);
  assert.deepEqual(shown(all, [400]), [['m1'], ['m4'], ['m6']], 'nothing after it yet');
  assert.deepEqual(shown([all[2]], [150]), [['m6']], 'a part of it: the line is in another');
  // The oldest entries were let go: one from before them has lost its place.
  assert.deepEqual(shown(all, [50, 150], { entries: all, floor: 1 }), [['m1'], ['s150', 'm4'], ['m6']]);
  assert.deepEqual(all.map((e) => e.parts.length), [1, 1, 1], 'the conversation itself is as it was');
  assert.equal(withSaid(all, feed, []), all);
});

test('a session keeps the newest fifty, and reads only what is one', () => {
  let meta: Record<string, unknown> = {};
  for (let at = 1; at <= 60; at++) meta = { 'ah.trusted': noted(meta, { at, kind: 'project', folder: '/a', known: '/a' }) };
  assert.deepEqual([given(meta).length, given(meta)[0].at, given(meta).at(-1)!.at], [50, 11, 60]);
  assert.deepEqual(given({ 'ah.trusted': 'x' }), []);
  assert.deepEqual(given({ 'ah.trusted': [null, { at: '1' }, { at: 1, kind: 'host', known: 'x' }] }), []);
  assert.equal(givenLine({ at: 1, kind: 'space', folder: '/s', known: 'Shop' }), 'Agent House trusted the folder of the Space Shop: you’ve trusted it before.');
});

test('taking back: by its folder, one inside it or a link; both kinds at one path, or the one named; kept when it can’t be written', async () => {
  const at = realpathSync(mkdtempSync(join(tmpdir(), 'ah-trusted-')));
  const db = getDb(join(at, 'ah.db'));
  await ensureMigrated(join(at, 'ah.db'));
  const app = join(at, 'app');
  const shop = join(at, 'Shop');
  for (const d of [join(app, 'web'), shop]) mkdirSync(d, { recursive: true });
  execFileSync('git', ['-C', app, 'init', '-q']);
  const projects = new KnownProjects(db);
  await projects.load(() => new Set([join(app, '.git')]));
  const spaces = new KnownSpaces(db);
  const trusted = new Trusted({ projects, spaces, spaceName: (id) => (id === 'sp-1' ? 'The shop' : null), shortPath: (p) => p.replace(at, '~') });
  assert.deepEqual(trusted.list().map((t) => [t.kind, t.name, t.shortPath, t.how, t.by]), [['project', 'app', '~/app', 'before', null]]);

  // Your own yes where agents had worked before: from now on it's yours, from that device.
  projects.add(join(app, 'web'), 'Phone');
  assert.deepEqual(trusted.list().map((t) => [t.how, t.by]), [['yes', 'Phone']]);
  projects.add(app, 'Another');
  assert.equal(trusted.list()[0].by, 'Phone', 'the first yes stays');

  spaces.add(seenFolder({ id: 'sp-1', dir: shop })!, 'Laptop');
  projects.add(shop, 'Laptop');
  assert.deepEqual(trusted.list().filter((t) => t.path === shop).map((t) => [t.kind, t.name]).sort(), [['project', 'Shop'], ['space', 'The shop']]);
  assert.deepEqual((await trusted.forget(shop, 'space')).map((t) => t.kind), ['space']);
  assert.equal(projects.has(shop), true);
  await assert.rejects(trusted.forget(shop, 'space'), { code: 'not_trusted' });
  spaces.add(seenFolder({ id: 'sp-1', dir: shop })!, 'Laptop');
  assert.equal((await trusted.forget(shop)).length, 2);
  await assert.rejects(trusted.forget(at), { code: 'not_trusted' }, 'never the ones under it');
  assert.equal(projects.has(app), true);

  const broken = new KnownProjects({ trustedProject: { upsert: async () => ({}), deleteMany: async () => { throw new Error('disk full'); } } } as never);
  broken.add(app, 'Phone');
  await assert.rejects(broken.forget(join(app, '.git')), /disk full/);
  assert.equal(broken.list().length, 1, 'still listed, to be tried again');

  assert.deepEqual((await trusted.forget(join(app, 'web'))).map((t) => t.path), [app]);
  assert.deepEqual(trusted.list(), []);
  const next = new KnownProjects(db);
  await next.load(() => new Set([join(app, '.git')]));
  assert.deepEqual(next.list(), [], 'and not found again at the next start');
});
