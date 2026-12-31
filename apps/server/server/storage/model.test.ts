import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectUsage } from './model.ts';

test('worktrees and portable generations belong to one project, with shared pages counted once', () => {
  const source = (uid: string, cwd: string, bytes: number) => ({ uid, ref: uid, cwd, bytes, title: uid, at: 1000 });
  const sessions = [{ uid: 'a', ref: 'claude:a', title: 'First session', cwd: '/work/one', at: 2000 }, { uid: 'b', ref: 'claude:b', title: 'Second session', cwd: '/work/two', at: 3000 }];
  const projects = projectUsage({ searchBytes: 600, freeBytes: 0, sources: [source('a', '/work/one', 100), source('b', '/work/two', 200), source('unknown', '', 300)] }, sessions, [{ path: '/work/one', repoRoot: '/projects/Lantern' }, { path: '/work/two', repoRoot: '/projects/Lantern' }], [{ cwd: '/work/one', ref: 'claude:a', title: 'First', kind: 'copies', bytes: 80 }]);
  assert.equal(projects.length, 1);
  const project = projects[0];
  assert.equal(project.name, 'Lantern');
  assert.equal(project.worktrees, 2);
  assert.equal(project.bytes, 380, '300 index bytes and 80 owned bytes; the unknown share stays shared');
  assert.equal(project.lastUsedAt, 3000);
  assert.equal(project.sessions.length, 2);
  assert.equal(project.sessions.reduce((n, s) => n + s.bytes, 0), 380);
  assert.ok(!JSON.stringify(project).includes('/work/'), 'no filesystem path goes to the page');
});

test('the list survives disabled search; a neighboring path is a different project', () => {
  const sessions = [{ uid: 'a', ref: 'a', title: 'A', cwd: '/projects/one', at: 1000 }, { uid: 'b', ref: 'b', title: 'B', cwd: '/projects/one-more', at: 0 }];
  const projects = projectUsage({ searchBytes: 0, freeBytes: 0, sources: [] }, sessions, [{ path: '/projects/one', repoRoot: '/projects/one' }]);
  assert.deepEqual(projects.map((p) => p.name).sort(), ['one', 'one-more']);
  assert.equal(projects.reduce((sum, p) => sum + p.bytes, 0), 0);
});

test('an indexed conversation and its portable copy stay one session even when its registry row is gone', () => {
  const projects = projectUsage({ searchBytes: 100, freeBytes: 0, sources: [{ uid: 'old-uid', ref: 'claude:history', cwd: '/projects/Lantern', title: 'An old conversation', bytes: 50, at: 1000 }] }, [], [], [{ ref: 'claude:history', cwd: '/projects/Lantern', title: 'An old conversation', kind: 'copies', bytes: 200 }]);
  assert.equal(projects[0].sessions.length, 1);
  assert.equal(projects[0].sessions[0].bytes, 300);
});
