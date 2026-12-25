// A move to a machine with no folder for it (#780): the other machine clones its project with its
// own access, makes its worktree on its branch at its commit, and takes that back if the move doesn't
// happen. Nothing is pushed for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { http, until } from './helpers.ts';
import { say, transcriptFile } from './fake-agents.ts';
import { startHouse, state, windowOf, type House } from './hosts-bed.ts';

const REMOTE = 'https://github.example/owner/demo.git';
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
const move = (house: House, uid: string, body: Record<string, unknown>) => http(house.hub, 'POST', `/api/sessions/${uid}/move`, { body, timeout: 120_000 } as any);
const record = async (house: House, uid: string) => { const s = await state(house.hub); return s.windows.find((w: any) => w.uid === uid) ?? s.history.find((h: any) => h.ref === uid || h.uid === uid); };

/** A stand-in for GitHub: a bare repository both machines reach at REMOTE, the hub only to push, the far one only to clone. */
function forge(dir: string) {
  const bare = join(dir, 'forge', 'demo.git');
  mkdirSync(bare, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  return { bare, far: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${bare}.insteadOf`, GIT_CONFIG_VALUE_0: REMOTE } };
}

async function house(far: Record<string, string> = {}) {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const f = forge(realpathSync(mkdtempSync(join(tmpdir(), 'ah-forge-'))));
  const h = await startHouse({ env: { far: { ...f.far, ...far } } });
  // The hub's project is a clone of it; it pushes there, and its origin reads as REMOTE.
  git(h.project, 'remote', 'add', 'origin', REMOTE);
  git(h.project, 'config', `url.${f.bare}.pushInsteadOf`, REMOTE);
  git(h.project, 'push', '-q', 'origin', 'main');
  return { h, bare: f.bare };
}

async function worktreeSession(h: House, pushed: boolean) {
  const r = await http(h.hub, 'POST', '/api/windows', { body: { preset: 'claude', worktree: true, cwd: h.project, label: 'fixer' } });
  assert.equal(r.status, 201, r.body);
  const s = await until(async () => { const w = await windowOf(h.hub, r.json().uid); return w?.harnessId && w; }, 20_000, 'up');
  const cwd = realpathSync(String((await record(h, s.uid)).cwd).replace(/^~/, join(h.hub.dir, 'home')));
  const branch = git(cwd, 'branch', '--show-current');
  assert.match(branch, /^ah\//, 'in a worktree of its own');
  writeFileSync(join(cwd, 'fix.txt'), 'fixed\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'the fix');
  if (pushed) git(cwd, 'push', '-q', 'origin', branch);
  return { s, cwd, branch, head: git(cwd, 'rev-parse', 'HEAD') };
}

test('moved to a machine without its project: cloned there, in its own worktree at its commit, itself; nothing pushed for it', async () => {
  const { h, bare } = await house();
  try {
    const { s, cwd, branch, head } = await worktreeSession(h, true);
    await say(h.hub, s.uid, 'The number is forty one');
    const files = realpathSync(join(h.far.dir, 'files'));
    const there = join(files, '.worktrees', 'demo', cwd.split('/').pop()!);

    // Without asking for it: refused, saying what it would do.
    const plain = await move(h, s.uid, { hostId: h.farId, preview: true });
    assert.equal(plain.json().ok, false, plain.body);
    assert.equal(plain.json().prepare?.kind, 'clone', plain.body);
    assert.match(plain.json().requirements.find((r: any) => r.code === 'missing_project').message, /clones https:\/\/github\.example\/owner\/demo\.git into .*\/demo and makes its worktree/);
    // Asking for it: where it will be, nothing made yet.
    const pre = await move(h, s.uid, { hostId: h.farId, preview: true, prepare: true });
    assert.deepEqual([pre.json().ok, pre.json().cwd], [true, there], pre.body);
    assert.ok(pre.json().requirements.some((r: any) => r.code === 'will_prepare'), pre.body);
    assert.equal(existsSync(join(files, 'demo')), false, 'a preview makes nothing');

    const refs = git(bare, 'for-each-ref');
    const out = await move(h, s.uid, { hostId: h.farId, prepare: true, acceptWarnings: true });
    assert.equal(out.status, 200, out.body);
    assert.equal(realpathSync(out.json().cwd.replace(/^~/, join(h.far.dir, 'home'))), there);
    assert.deepEqual([git(there, 'rev-parse', 'HEAD'), git(there, 'branch', '--show-current'), readFileSync(join(there, 'fix.txt'), 'utf8')], [head, branch, 'fixed\n']);
    assert.equal(git(join(files, 'demo'), 'remote', 'get-url', '--push', 'origin').endsWith('demo.git'), true);
    assert.equal(git(bare, 'for-each-ref'), refs, 'nothing was pushed for it');
    // Itself there: its conversation came with it.
    const w = await until(async () => { const x = await windowOf(h.hub, s.uid); return x?.host && x; }, 20_000, 'there');
    assert.equal(w.harnessId, s.harnessId);
    assert.match(readFileSync(transcriptFile(h.far, s.harnessId)!, 'utf8'), /forty one/);
  } finally {
    await h.close();
  }
});

test('a move that fails after the clone takes the clone back; one with commits only here says they go with it, first', async () => {
  const { h } = await house();
  try {
    const { s } = await worktreeSession(h, false);
    await say(h.hub, s.uid, 'Still here');
    const files = realpathSync(join(h.far.dir, 'files'));
    const pre = await move(h, s.uid, { hostId: h.farId, preview: true, prepare: true });
    assert.ok(pre.json().requirements, pre.body);
    const travel = pre.json().requirements.find((r: any) => r.code === 'commits_travel');
    assert.ok(travel && !travel.blocking, pre.body);
    assert.match(travel.message, /^The commits on .* that aren't on https:\/\/github\.example\/owner\/demo\.git go with it, and nothing is pushed$/);
    const ask = await move(h, s.uid, { hostId: h.farId, prepare: true });
    assert.equal(ask.json().code, 'needs_confirmation', ask.body);
    assert.equal(existsSync(join(files, 'demo')), false, 'nothing made before it was confirmed');

    // Nowhere to write its conversation there: it fails after the clone was made.
    const store = join(h.far.dir, 'claude', 'projects');
    mkdirSync(store, { recursive: true });
    chmodSync(store, 0o500);
    const lost = await move(h, s.uid, { hostId: h.farId, prepare: true, acceptWarnings: true });
    chmodSync(store, 0o700);
    assert.ok(lost.status >= 400, lost.body);
    assert.match(lost.json().error, /wasn't moved.*runs where it was/, lost.body);
    assert.deepEqual([existsSync(join(files, 'demo')), existsSync(join(files, '.worktrees'))], [false, false], 'what it made there is gone');
    assert.ok(existsSync(join(files, 'proj', 'README.md')), 'and nothing else');
    await until(async () => { const x = await windowOf(h.hub, s.uid); return x?.harnessId === s.harnessId && !x.host && x; }, 20_000, 'here');
  } finally {
    await h.close();
  }
});

test('commits only on the machine it leaves go with it: there at its commit, and nothing is pushed anywhere', async () => {
  const { h, bare } = await house();
  try {
    const { s, cwd, branch, head } = await worktreeSession(h, false);
    // Two of its own, the second after it started.
    writeFileSync(join(cwd, 'more.txt'), 'more\n');
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-qm', 'more');
    const tip = git(cwd, 'rev-parse', 'HEAD');
    assert.notEqual(tip, head);
    await say(h.hub, s.uid, 'The number is forty one');
    const refs = git(bare, 'for-each-ref');
    const hubRefs = git(h.project, 'for-each-ref');
    // What doesn't go with it is said by name, and agreed to like the rest.
    writeFileSync(join(h.project, '.git', 'info', 'exclude'), '.env\nbuilt/\n');
    writeFileSync(join(cwd, '.env'), 'KEY=1\n');
    mkdirSync(join(cwd, 'built'));
    writeFileSync(join(cwd, 'built', 'app.js'), '');
    const plan = (await move(h, s.uid, { hostId: h.farId, prepare: true, preview: true })).json();
    assert.deepEqual(plan.requirements.map((r: any) => r.code), ['will_prepare', 'commits_travel', 'settings_stay'], JSON.stringify(plan));
    assert.match(plan.requirements[2].message, /^\.env stays on /);
    assert.match(plan.notes.join(), /^Ignored by git, so it stays on .*: built\/\.$/);
    const states = plan.requirements.map((r: any) => r.state);
    const unsaid = await move(h, s.uid, { hostId: h.farId, prepare: true, acceptWarnings: true, accepted: states.slice(0, 2) });
    assert.deepEqual([unsaid.status, unsaid.json().code], [409, 'needs_confirmation'], unsaid.body);
    const out = await move(h, s.uid, { hostId: h.farId, prepare: true, acceptWarnings: true, accepted: states });
    assert.equal(out.status, 200, out.body);
    assert.equal(readFileSync(join(cwd, '.env'), 'utf8'), 'KEY=1\n', 'and it’s still where it was');
    const there = realpathSync(out.json().cwd.replace(/^~/, join(h.far.dir, 'home')));
    assert.deepEqual([git(there, 'rev-parse', 'HEAD'), git(there, 'branch', '--show-current'), readFileSync(join(there, 'more.txt'), 'utf8'), git(there, 'status', '--porcelain')], [tip, branch, 'more\n', '']);
    assert.equal(git(bare, 'for-each-ref'), refs, 'its origin has none of them');
    assert.equal(git(h.project, 'for-each-ref'), hubRefs, 'nor did anything change here');
    // The bundle it went in isn't left behind.
    const outgoing = join(h.hub.dir, 'state', 'ah', 'outgoing');
    await until(async () => !existsSync(outgoing) || readdirSync(outgoing).length === 0, 20_000, 'no bundle left');
  } finally {
    await h.close();
  }
});

test('its branch is in the checkout there already, at another commit: said before a worktree is made on it', async () => {
  const { h, bare } = await house();
  try {
    const { s, branch, head } = await worktreeSession(h, true);
    await say(h.hub, s.uid, 'Still the same work');
    // The other machine's clone has the session's commit, and the branch where it was before it.
    const demo = join(realpathSync(join(h.far.dir, 'files')), 'demo');
    execFileSync('git', ['clone', '-q', bare, demo]);
    // The same repository, spelled so the far machine's git doesn't rewrite it to the stand-in.
    git(demo, 'remote', 'set-url', 'origin', REMOTE.replace(/\.git$/, ''));
    git(demo, 'branch', '--no-track', branch, 'main');
    const plan = async () => (await move(h, s.uid, { hostId: h.farId, preview: true, prepare: true })).json();
    let pre = await plan();
    assert.equal(pre.prepare?.kind, 'worktree', JSON.stringify(pre));
    const differs = pre.requirements.find((r: any) => r.code === 'commit_differs');
    assert.ok(differs && !differs.blocking, JSON.stringify(pre));
    assert.match(differs.message, new RegExp(`1 commit behind ${head.slice(0, 7)}`));
    // At the session's commit, there's nothing of that to say.
    git(demo, 'branch', '-f', branch, head);
    pre = await plan();
    assert.deepEqual(pre.requirements.map((r: any) => r.code), ['will_prepare']);
  } finally {
    await h.close();
  }
});

test('its machine is killed while it makes the folder: the session runs on, and what was made goes once that’s back', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  // git there runs this once the worktree is made, before ah hears of it.
  const hooks = mkdtempSync(join(tmpdir(), 'ah-hooks-'));
  writeFileSync(join(hooks, 'post-checkout'), `#!/bin/sh\ncase "$PWD" in */.worktrees/*) [ -f '${hooks}/pid' ] && kill -9 $(cat '${hooks}/pid') && mv '${hooks}/pid' '${hooks}/killed';; esac\nexit 0\n`);
  chmodSync(join(hooks, 'post-checkout'), 0o755);
  const { h } = await house({ GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_1: 'core.hooksPath', GIT_CONFIG_VALUE_1: hooks });
  try {
    const { s, cwd } = await worktreeSession(h, true);
    await say(h.hub, s.uid, 'Still here');
    const files = realpathSync(join(h.far.dir, 'files'));
    const before = readdirSync(files).sort();
    writeFileSync(join(hooks, 'pid'), String(h.far.proc.pid));
    const lost = await move(h, s.uid, { hostId: h.farId, prepare: true, acceptWarnings: true });
    assert.ok(lost.status >= 500, lost.body);
    assert.ok(existsSync(join(hooks, 'killed')), 'it was in the middle of it');
    const there = join(files, '.worktrees', 'demo', cwd.split('/').pop()!);
    assert.ok(existsSync(join(files, 'demo')) && existsSync(there), 'and what it had made is there');
    assert.equal((await windowOf(h.hub, s.uid)).id, s.id, 'the session never stopped');
    await h.restartFar();
    // All of it, and nothing else: the folder is as it was.
    await until(() => readdirSync(files).sort().join() === before.join(), 20_000, 'taken back');
    // And it can go there now.
    const out = await until(async () => { const r = await move(h, s.uid, { hostId: h.farId, prepare: true, acceptWarnings: true }); return r.status === 200 && r; }, 30_000, 'moved');
    assert.ok(existsSync(join(there, 'fix.txt')), out.body);
  } finally {
    await h.close();
  }
});
