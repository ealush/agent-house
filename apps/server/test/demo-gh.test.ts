// The app's demo host answers `gh` itself (apps/ios/scripts/demo/gh.mjs): what the server reads through it is a whole pull request.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { prContext, reviewThreads } from '../server/review/gh.ts';

const STAND_IN = join(import.meta.dirname, '../../ios/scripts/demo/gh.mjs');

test("the demo host's gh gives a pull request's context whole, and its threads alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'demo-gh-'));
  const before = { PATH: process.env.PATH, AH_GH_STATE: process.env.AH_GH_STATE };
  try {
    const remote = join(dir, 'api');
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: remote }).toString().trim();
    mkdirSync(remote);
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'Start');
    const base = git('rev-parse', 'HEAD');
    git('commit', '-q', '--allow-empty', '-m', 'Cache the users query');
    const head = git('rev-parse', 'HEAD');
    const pr = (number: number, title: string, body: string) => ({ number, title, body, url: `https://github.com/orbit/api/pull/${number}`, state: 'OPEN', isDraft: false, author: { login: 'orbit-dev' }, baseRefOid: base, headRefOid: head, updatedAt: '2026-10-03T10:00:00Z', mergedAt: '' });
    const thread = { id: 'T1', isResolved: false, isOutdated: false, path: 'users.ts', line: 3, startLine: null, comments: { nodes: [{ author: { login: 'you' }, body: 'Why 30 s?', url: 'https://github.com/x', createdAt: '2026-10-03T10:05:00Z' }] } };
    const state = join(dir, 'gh.json');
    writeFileSync(state, JSON.stringify({ repo: 'orbit/api', remote: join(remote, '.git'), prs: [pr(101, 'Cache the users query', 'Keeps the list for 30 s; #102 drops it.'), pr(102, 'Drop the cache', 'Forgets it.')], threads: { 101: [thread] } }));
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${STAND_IN}" "$@"\n`);
    chmodSync(join(bin, 'gh'), 0o755);
    process.env.PATH = `${bin}:${process.env.PATH}`;
    process.env.AH_GH_STATE = state;

    const c = (await prContext(dir, 'orbit/api', 101))!;
    assert.equal(c.title, 'Cache the users query');
    assert.equal(c.body, 'Keeps the list for 30 s; #102 drops it.');
    assert.equal(c.author.login, 'orbit-dev');
    assert.deepEqual(c.refs.map((r) => [r.number, r.title, r.kind]), [[102, 'Drop the cache', 'pr']]);
    assert.deepEqual(c.events.map((e) => [e.kind, e.text]), [['commit', 'committed “Cache the users query”']]);
    assert.match(c.createdAt, /Z$/);
    assert.deepEqual([c.threads, c.discussions.map((t) => t.path)], [{ total: 1, open: 1 }, ['users.ts']]);
    assert.equal(await prContext(dir, 'orbit/api', 999), null);
    assert.equal((await reviewThreads(dir, 'orbit/api', 101)).length, 1);
  } finally {
    for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(dir, { recursive: true, force: true });
  }
});
