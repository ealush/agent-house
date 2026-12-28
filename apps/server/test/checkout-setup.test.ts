// A project's setup on a real host (docs/spec/18-checkouts.md, CHK-7): every start that makes a checkout
// gets the files agreed to, one that doesn't gets none, and they never come up as the session's work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { ensureMigrated } from '../server/db.ts';
import { cleanup, http, sleep, startAh, until, type Ah } from './helpers.ts';
import { bedDir, fakePresets, launch, say, windows } from './fake-agents.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const KEY = 'KEY=words-of-the-secret\n';

/** A host whose owner trusts `project`, which ignores its `.env.local`. */
async function bed(): Promise<{ ah: Ah; project: string; kept: <T>(sql: string, ...a: string[]) => T[] }> {
  const { dir, bin, project } = bedDir();
  writeFileSync(join(project, '.gitignore'), '.env*\n');
  git(project, 'add', '.');
  git(project, 'commit', '-qm', 'ignores');
  writeFileSync(join(project, '.env.local'), KEY);
  const file = join(dir, 'state', 'ah', 'ah.db');
  mkdirSync(join(dir, 'state', 'ah'), { recursive: true });
  await ensureMigrated(file);
  const db = new DatabaseSync(file);
  db.prepare('INSERT INTO "TrustedProject" (project, how, at) VALUES (?, ?, 1)').run(join(project, '.git'), 'yes');
  db.close();
  const ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: fakePresets(bin) }, dir);
  const kept = <T>(sql: string, ...a: string[]) => {
    const d = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
    try {
      return d.prepare(sql).all(...a) as T[];
    } finally {
      d.close();
    }
  };
  return { ah, project, kept };
}

test('a new session, a fork and a checkout made again get the project’s files; the main checkout is left as it is', async () => {
  const { ah, project, kept } = await bed();
  const setup = (uid: string) => until(() => kept<{ metaJson: string }>('SELECT metaJson FROM "Session" WHERE uid = ?', uid)[0], 5000, 'kept').then((r) => JSON.parse(r.metaJson)['ah.setup']);
  const given = async (what: string, uid: string, root: string) => {
    assert.equal(readFileSync(join(root, '.env.local'), 'utf8'), KEY, what);
    assert.deepEqual(await setup(uid), { copied: ['.env.local'], left: [] }, what);
    assert.deepEqual((await http(ah, 'GET', `/api/sessions/${uid}/changes`)).json().files, [], what);
  };
  try {
    const put = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: null, files: ['.env.local'], secrets: ['.env.local'], proposal: null } });
    assert.equal(put.status, 200, put.body);

    const one = await launch(ah, 'claude', project, 'One');
    await given('a new session', one.uid, one.cwd);
    // Its branch stops ignoring it: still no work of the session's.
    writeFileSync(join(one.cwd, '.gitignore'), '');
    git(one.cwd, 'commit', '-qam', 'ignores nothing');
    await given('its branch ignores nothing', one.uid, one.cwd);
    await say(ah, one.uid, 'hello');

    const forked = await http(ah, 'POST', `/api/sessions/${one.uid}/fork`, { body: { name: 'proj two' } });
    assert.equal(forked.status, 201, forked.body);
    const two = forked.json();
    assert.ok(!existsSync(join(two.worktree, '.env.local')), 'a fork of a branch that doesn’t ignore it');
    assert.deepEqual(await setup(two.uid), { copied: [], left: [{ path: '.env.local', why: 'isn’t ignored by git on this branch' }] });

    writeFileSync(join(one.cwd, '.gitignore'), '.env*\n');
    git(one.cwd, 'commit', '-qam', 'ignores it again');
    const again = await http(ah, 'POST', `/api/sessions/${one.uid}/fork`, { body: { name: 'proj three' } });
    assert.equal(again.status, 201, again.body);
    await given('a fork', again.json().uid, again.json().worktree);

    const here = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, worktree: false } });
    assert.equal(here.status, 201, here.body);
    assert.equal(await setup(here.json().uid), undefined, 'in the main checkout');

    // Cleaned up once they've ended: a copied file keeps neither, whether its branch ignores it or not.
    writeFileSync(join(one.cwd, '.gitignore'), '');
    git(one.cwd, 'commit', '-qam', 'ignores nothing');
    const three = { uid: again.json().uid as string, cwd: again.json().worktree as string };
    for (const s of [one, three]) {
      const [{ id }] = kept<{ id: string }>('SELECT id FROM "Checkout" WHERE path = ?', s.cwd);
      assert.equal((await http(ah, 'POST', `/api/sessions/${s.uid}/terminate`)).status, 200);
      await until(async () => !(await windows(ah)).some((w) => w.uid === s.uid), 10_000, 'ended');
      const removed = await http(ah, 'DELETE', `/api/checkouts/${id}`);
      assert.equal(removed.status, 200, removed.body);
      assert.ok(!existsSync(s.cwd));
    }
    const back = await http(ah, 'POST', `/api/sessions/${three.uid}/resume`);
    assert.equal(back.status, 201, back.body);
    await given('a checkout made again', back.json().uid, three.cwd);
  } finally {
    await cleanup(ah);
  }
});

test('what a session was told of its setup is so: brought back by an ah that’s killed while it copies, with the setup taken away, or first in a checkout that was made for it', { timeout: 120_000 }, async () => {
  const { ah, project, kept } = await bed();
  const said = async (uid: string) => {
    await until(() => kept('SELECT uid FROM "Session" WHERE uid = ?', uid)[0], 5000, 'kept');
    return JSON.parse(kept<{ metaJson: string }>('SELECT metaJson FROM "Session" WHERE uid = ?', uid)[0].metaJson)['ah.setup'];
  };
  const answer = async (files: string[]) => {
    const put = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: null, files, secrets: files, proposal: null } });
    assert.equal(put.status, 200, put.body);
  };
  /** Ends it and cleans its checkout up. */
  const cleaned = async (uid: string, cwd: string) => {
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/terminate`)).status, 200);
    await until(async () => !(await windows(ah)).some((w) => w.uid === uid), 10_000, 'ended');
    const [{ id }] = kept<{ id: string }>('SELECT id FROM "Checkout" WHERE path = ?', cwd);
    const removed = await http(ah, 'DELETE', `/api/checkouts/${id}`);
    assert.equal(removed.status, 200, removed.body);
    return id;
  };
  try {
    // Large enough to be killed at.
    const files = ['.env.1', '.env.2', '.env.3'];
    const words = files.map((f) => {
      const bytes = randomBytes(15 * 1024 * 1024);
      writeFileSync(join(project, f), bytes);
      return bytes;
    });
    await answer(files);
    const all = { copied: files, left: [] };
    const one = await launch(ah, 'claude', project, 'One');
    await say(ah, one.uid, 'hello');
    assert.deepEqual(await said(one.uid), all);

    for (const cut of ['.env.1', '.env.3']) {
      await cleaned(one.uid, one.cwd);
      const back = http(ah, 'POST', `/api/sessions/${one.uid}/resume`).catch(() => null);
      // As the first of them is through, and as the last is on its way.
      const parts = () => readdirSync(one.cwd).some((n) => n.startsWith('.ah-copying-'));
      for (const end = Date.now() + 20_000; !(cut === '.env.1' ? existsSync(join(one.cwd, cut)) : existsSync(join(one.cwd, '.env.2')) && parts()); await sleep(1)) assert.ok(Date.now() < end, 'it copies');
      const gone = once(ah.proc, 'exit');
      ah.proc.kill('SIGKILL');
      await Promise.all([gone, back]);
      const next = await ah.restart();
      Object.assign(ah, { port: next.port, proc: next.proc });
      if (!(await windows(ah)).some((w) => w.uid === one.uid)) {
        const again = await http(ah, 'POST', `/api/sessions/${one.uid}/resume`);
        assert.equal(again.status, 201, again.body);
      }
      assert.deepEqual(files.map((f, i) => readFileSync(join(one.cwd, f)).equals(words[i])), [true, true, true], cut);
      assert.deepEqual(await said(one.uid), all, cut);
      assert.deepEqual(readdirSync(one.cwd).filter((n) => n.startsWith('.ah-')), [], cut);
      assert.deepEqual((await http(ah, 'GET', `/api/sessions/${one.uid}/changes`)).json().files, []);
    }

    // Made again by hand, with nobody in it yet: the first session there has it, and the one before it says nothing of this one.
    const id = await cleaned(one.uid, one.cwd);
    const made = await http(ah, 'POST', `/api/checkouts/${id}/recreate`);
    assert.equal(made.status, 200, made.body);
    const there = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: one.cwd, worktree: false } });
    assert.equal(there.status, 201, there.body);
    assert.deepEqual([await said(there.json().uid), await said(one.uid)], [all, undefined]);

    // Taken away since: it gets none, and isn't told it has them.
    await answer([]);
    await cleaned(there.json().uid, one.cwd);
    const without = await http(ah, 'POST', `/api/sessions/${there.json().uid}/resume`);
    assert.equal(without.status, 201, without.body);
    assert.deepEqual([files.map((f) => existsSync(join(one.cwd, f))), await said(there.json().uid)], [[false, false, false], undefined]);

    // Gone on with in another agent, in a checkout of its own.
    await answer(['.env.1']);
    await say(ah, there.json().uid, 'hello');
    const on = await http(ah, 'POST', `/api/portable/conversations/${there.json().uid}/continue`, { body: { to: 'codex', worktree: true } });
    assert.ok(on.status < 300, on.body);
    const w = await until(async () => (await windows(ah)).find((x) => x.agent === 'codex'), 10_000, 'the other agent');
    const root = kept<{ path: string }>('SELECT path FROM "Checkout" WHERE ownerUid = ?', w.uid)[0].path;
    assert.notEqual(root, one.cwd);
    assert.deepEqual([existsSync(join(root, '.env.1')), await said(w.uid)], [true, { copied: ['.env.1'], left: [] }]);
  } finally {
    await cleanup(ah);
  }
});
