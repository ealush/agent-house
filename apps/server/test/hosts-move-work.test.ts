// A session's unfinished work goes with it to another machine of its House (#1128): between two real
// hosts, the same there as it was here, and what's here untouched, whether it moves or not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { http, signIn, sleep, until } from './helpers.ts';
import { say } from './fake-agents.ts';
import { startHouse, type House } from './hosts-bed.ts';
import { openWork } from '../server/migrate/unpack.ts';
import { sha256 } from '../server/migrate/workGit.ts';
import type { KeptWork } from '../server/migrate/kept.ts';

const REMOTE = 'https://github.example/owner/demo.git';
/** Without git's own cleanup, which goes on in the background after a commit and holds a lock in `.git`: `print` would see it. */
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'maintenance.auto=false', ...a], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim();
const move = (h: House, uid: string, body: Record<string, unknown>) => http(h.hub, 'POST', `/api/sessions/${uid}/move`, { body: { hostId: h.farId, prepare: true, bring: {}, ...body }, timeout: 120_000 } as any);

const windowOf = async (h: House, uid: string) => ((await http(h.hub, 'GET', '/api/state', { token: h.hub.localToken() })).json().windows as any[]).find((w) => w.uid === uid);

/** Every file under `dirs`, `.git` too: names, modes, times and bytes. */
function print(...dirs: string[]): string {
  const h = createHash('sha256');
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const s = lstatSync(p, { bigint: true });
      h.update(`${p} ${s.mode} ${s.mtimeNs} `);
      if (s.isDirectory()) walk(p);
      else h.update(s.isSymbolicLink() ? readlinkSync(p) : readFileSync(p));
    }
  };
  dirs.forEach(walk);
  return h.digest('hex');
}

/** Two hosts, a session in a worktree of its own on the first with every kind of work in it, and no project on the second. */
async function bed(auth = false, far = true) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ah-forge-')));
  const bare = join(dir, 'demo.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const h = await startHouse({ auth, env: { far: { ...(far ? {} : { AH_MOVE_WORK: '0' }), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${bare}.insteadOf`, GIT_CONFIG_VALUE_0: REMOTE } } });
  git(h.project, 'remote', 'add', 'origin', REMOTE);
  git(h.project, 'config', `url.${bare}.pushInsteadOf`, REMOTE);
  git(h.project, 'push', '-q', 'origin', 'main');
  git(h.project, 'config', 'gc.auto', '0');
  const r = await http(h.hub, 'POST', '/api/windows', { token: h.hub.localToken(), body: { preset: 'claude', worktree: true, cwd: h.project, label: 'fixer' } });
  assert.equal(r.status, 201, r.body);
  const s = await until(async () => { const w = await windowOf(h, r.json().uid); return w?.harnessId && w; }, 20_000, 'up');
  const cwd = realpathSync(git(h.project, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).at(-1)!.slice(9));
  writeFileSync(join(cwd, 'fix.txt'), 'fixed\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'not pushed');
  writeFileSync(join(cwd, 'fix.txt'), 'fixed\nstaged\n');
  git(cwd, 'add', '.');
  writeFileSync(join(cwd, 'fix.txt'), 'fixed\nstaged\nand not\n');
  mkdirSync(join(cwd, 'new'));
  writeFileSync(join(cwd, 'new', 'run.sh'), 'x\n');
  chmodSync(join(cwd, 'new', 'run.sh'), 0o755);
  symlinkSync('run.sh', join(cwd, 'new', 'link'));
  if (!auth) await say(h.hub, s.uid, 'The number is forty one');
  else {
    assert.equal((await http(h.hub, 'POST', `/api/sessions/${s.uid}/send`, { token: h.hub.localToken(), body: { text: 'The number is forty one' } })).status, 200);
    // Just sent, it reads as working for five seconds; the answer is there long before.
    await sleep(6000);
    await until(async () => ['idle', 'attention'].includes((await windowOf(h, s.uid))?.status), 20_000, 'answered');
  }
  const files = realpathSync(join(h.far.dir, 'files'));
  const clean = () => assert.deepEqual([existsSync(join(files, 'demo')), existsSync(join(files, '.worktrees'))], [false, false], 'nothing of it is left there');
  const kept = [h.hub, h.far].map((x) => join(x.dir, 'state', 'ah'));
  return { h, s, cwd, files, clean, kept, bare, there: join(files, '.worktrees', 'demo', cwd.split('/').pop()!), source: () => print(cwd, join(h.project, '.git')) };
}
const status = (d: string) => git(d, 'status', '--porcelain=v2', '--untracked-files=all');
const codes = (r: { body: string; json: () => any }) => (assert.ok(r.json().requirements, r.body), r.json().requirements.map((x: any) => x.code));

test('its unfinished work goes with it: said first, the same there, and still here as it was', { timeout: 150_000 }, async () => {
  const { h, s, cwd, there, source, kept } = await bed();
  try {
    writeFileSync(join(cwd, '.env.local'), 'A=1\n');
    const plan = await move(h, s.uid, { preview: true });
    assert.deepEqual(codes(plan), ['will_prepare', 'commits_travel', 'work_travels', 'secrets_stay'], plan.body);
    assert.deepEqual([plan.json().work.n, plan.json().work.secrets], [4, [{ path: '.env.local', in: 'file' }]]);
    const before = source();
    const was = status(cwd);
    const out = await move(h, s.uid, { acceptWarnings: true, accepted: plan.json().requirements.map((r: any) => r.state) });
    assert.equal(out.status, 200, out.body);
    assert.equal(source(), before, 'what it left isn’t written to');
    assert.equal(status(there), was.split('\n').filter((l) => !l.includes('.env.local')).join('\n'));
    assert.deepEqual([readFileSync(join(there, 'fix.txt'), 'utf8'), git(there, 'show', ':fix.txt'), readlinkSync(join(there, 'new', 'link'))], ['fixed\nstaged\nand not\n', 'fixed\nstaged', 'run.sh']);
    assert.equal(git(there, 'rev-parse', 'HEAD'), git(cwd, 'rev-parse', 'HEAD'));
    await until(async () => (await windowOf(h, s.uid))?.host, 20_000, 'there');
    // All of it is kept here for 30 days, as the folder can be changed or deleted now.
    const k = await keptOf(kept[0], cwd);
    assert.deepEqual([k.about.uid, k.about.cwd, k.about.without], [s.uid, cwd, []]);
    assert.deepEqual([k.show(`${k.about.packed.files}:fix.txt`), k.show(`${k.about.packed.staged}:fix.txt`)], ['fixed\nstaged\nand not\n', 'fixed\nstaged\n']);
    assert.ok(k.names(k.about.packed.files).includes('new/run.sh') && !k.names(k.about.packed.files).includes('.env.local'));
    const aged = async (days: number) => {
      writeFileSync(join(k.dir, 'about.json'), JSON.stringify({ ...k.about, at: Date.now() - days * 86_400_000 }));
      await h.restartHub();
    };
    // What was packed for a move nobody finished, long ago and just now.
    for (const [id, days] of [['mg-00000001', 2], ['mg-00000002', 0]] as const) {
      mkdirSync(join(kept[0], 'outgoing', `${id}.work`));
      utimesSync(join(kept[0], 'outgoing', `${id}.work`), new Date(Date.now() - days * 86_400_000), new Date(Date.now() - days * 86_400_000));
    }
    await aged(29);
    await until(() => !existsSync(join(kept[0], 'outgoing', 'mg-00000001.work')), 20_000, 'swept');
    assert.ok(existsSync(k.dir) && existsSync(join(kept[0], 'outgoing', 'mg-00000002.work')), 'neither is due');
    await aged(31);
    // The one before may have been ended while it deleted it.
    await until(() => !readdirSync(join(kept[0], 'kept')).length, 20_000, 'gone after 30 days');
    assert.equal(source(), before, 'and the folder it left is still nobody’s to touch');
  } finally {
    await h.close();
  }
});

/** What a move left in ah's state on the machine it came from: opened against that repository, as `ah` would. */
async function keptOf(state: string, root: string) {
  assert.deepEqual(readdirSync(join(state, 'outgoing')), [], 'what was sent is gone');
  const [id, ...more] = readdirSync(join(state, 'kept'));
  assert.deepEqual(more, []);
  const dir = join(state, 'kept', id);
  assert.deepEqual([join(state, 'kept'), dir, ...readdirSync(dir).sort().map((f) => join(dir, f))].map((f) => [f.slice(dir.length + 1), (lstatSync(f).mode & 0o777).toString(8)]), [['', '700'], ['', '700'], ['about.json', '600'], ['commits', '600'], ['work', '600']], 'only this user reads it');
  const about: KeptWork = JSON.parse(readFileSync(join(dir, 'about.json'), 'utf8'));
  const bundle = async (f: string) => ({ path: join(dir, f), size: lstatSync(join(dir, f)).size, sha256: await sha256(join(dir, f)) });
  const [commits, work] = [await bundle('commits'), await bundle('work')];
  const o = await openWork(root, join(mkdtempSync(join(tmpdir(), 'ah-kept-')), 'opened'), { ...about.packed, commits, work }, commits.path, work.path);
  const show = (rev: string) => execFileSync('git', ['show', rev], { cwd: o.git.cwd, env: { ...process.env, ...o.git.env }, encoding: 'utf8' });
  const names = (rev: string) => execFileSync('git', ['ls-tree', '-r', '--name-only', rev], { cwd: o.git.cwd, env: { ...process.env, ...o.git.env }, encoding: 'utf8' }).trim().split('\n');
  return { dir, about, show, names };
}

/** What must hold after a move that didn't happen, whatever stopped it. */
async function asBefore(b: Awaited<ReturnType<typeof bed>>, before: string, what: string) {
  await until(async () => { const w = await windowOf(b.h, b.s.uid); return w?.harnessId === b.s.harnessId && !w.host && ['idle', 'attention'].includes(w.status) && w; }, 25_000, `${what}: runs where it was`);
  assert.equal(b.source(), before, `${what}: what it would have left isn’t written to`);
  const left = () => b.kept.flatMap((d) => ['outgoing', 'migrations', 'made'].flatMap((x) => (existsSync(join(d, x)) ? readdirSync(join(d, x)).map((f) => `${x}/${f}`) : [])));
  await until(() => !left().length, 20_000, `${what}: no bundle, nothing staged`).catch((err) => assert.fail(`${err.message}: ${left().join()}`));
  b.clean();
}
const trigger = (ah: { dir: string }, sql: string) => {
  const db = new DatabaseSync(join(ah.dir, 'state', 'ah', 'ah.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(sql);
  return () => (db.exec('DROP TRIGGER cut'), db.close());
};

test('stopped at any step it’s as if nobody had asked: here untouched, there nothing', { timeout: 280_000 }, async () => {
  const b = await bed();
  const { h, s, cwd, files, kept } = b;
  try {
    const before = b.source();
    const migrations = join(kept[1], 'migrations');
    const outgoing = join(kept[0], 'outgoing');
    mkdirSync(migrations, { recursive: true });
    mkdirSync(outgoing, { recursive: true });
    const lock = (d: string) => (chmodSync(d, 0o500), () => chmodSync(d, 0o700));
    const steps: Array<[string, () => () => void]> = [
      ['it can’t be packed', () => lock(outgoing)],
      ['it can’t be written down there', () => lock(migrations)],
      ['it’s in place, and its conversation isn’t', () => trigger(h.far, "CREATE TRIGGER cut BEFORE UPDATE ON Migration WHEN NEW.state = 'committed' BEGIN SELECT RAISE(ABORT, 'cut off'); END")],
      ['all of it is there, and it can’t be written down here', () => trigger(h.hub, "CREATE TRIGGER cut BEFORE UPDATE ON Session WHEN NEW.hostId IS NOT OLD.hostId BEGIN SELECT RAISE(ABORT, 'cut off'); END")],
    ];
    for (const [what, breaks] of steps) {
      const heal = breaks();
      const out = await until(async () => { const r = await move(h, s.uid, { acceptWarnings: true }); return r.json().code !== 'session_busy' && r; }, 25_000, 'at rest');
      heal();
      assert.ok(out.status >= 400, `${what}: ${out.body}`);
      assert.match(out.json().error, /wasn't moved.*runs where it was/, `${what}: ${out.body}`);
      assert.ok(!/run\.sh|fix\.txt/.test(out.json().error), 'no file is named in what’s logged');
      await asBefore(b, before, what);
    }
    // And then it goes.
    const out = await until(async () => { const r = await move(h, s.uid, { acceptWarnings: true }); return r.json().code !== 'session_busy' && r; }, 25_000, 'at rest');
    assert.equal(out.status, 200, out.body);
    assert.equal(status(b.there), status(cwd));
    assert.ok(existsSync(join(files, 'demo')));
  } finally {
    await h.close();
  }
});

test('its machine is killed while the files are put in place: it runs on here, and all of it goes once that’s back', { timeout: 200_000 }, async () => {
  const b = await bed();
  const { h, s, cwd, there } = b;
  try {
    for (let i = 0; i < 1500; i++) writeFileSync(join(cwd, 'new', `f${i}`), `${i}\n`.repeat(5000));
    const before = b.source();
    const asked = move(h, s.uid, { acceptWarnings: true });
    // Looked at all the time: they're put there in a fraction of a second.
    const end = Date.now() + 60_000;
    while (!(existsSync(join(there, 'new')) && readdirSync(join(there, 'new')).length > 20) && Date.now() < end) await new Promise((r) => setTimeout(r, 1));
    h.far.proc.kill('SIGKILL');
    const out = await asked;
    assert.ok(out.status >= 500, out.body);
    const n = readdirSync(join(there, 'new')).length;
    assert.ok(n > 20 && n < 1502, `cut off in the middle (${n})`);
    await h.restartFar();
    await asBefore(b, before, 'killed');
  } finally {
    await h.close();
  }
});

/** What a session proves it's itself with. */
async function secretOf(h: House, uid: string): Promise<string> {
  const pid = h.hub.tmux('display-message', '-p', '-t', (await windowOf(h, uid)).id, '#{pane_pid}').trim();
  const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').find((e) => e.startsWith('AH_SESSION_TOKEN='))!;
  return env.slice(env.indexOf('=') + 1);
}

/** The audit's lines on moves, and all of it. */
function movesAudited(b: Awaited<ReturnType<typeof bed>>): { moves: any[]; all: string } {
  const all = readFileSync(join(b.kept[0], 'audit.log'), 'utf8');
  return { all, moves: all.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.event === 'session.move').map(({ actorUid, brought }) => ({ actorUid, brought })) };
}

test('only a signed-in person sends what looks like a secret: not a session, a token, or a list somebody else accepted', { timeout: 150_000 }, async () => {
  const b = await bed(true);
  const { h, s, cwd } = b;
  try {
    writeFileSync(join(cwd, '.env.local'), 'A=staged\n');
    git(cwd, 'add', '-f', '.env.local');
    writeFileSync(join(cwd, '.env.local'), 'A=1\n');
    const cookie = await signIn(h.hub);
    const body = { hostId: h.farId, prepare: true, bring: { secrets: ['.env.local'] } };
    const ask = (more: Record<string, unknown>, headers: Record<string, string>) => http(h.hub, 'POST', `/api/sessions/${s.uid}/move`, { body: { ...body, ...more }, headers, timeout: 120_000 } as any);
    const plan = await ask({ preview: true }, { cookie });
    assert.deepEqual(codes(plan), ['will_prepare', 'commits_travel', 'work_travels', 'secrets_travel'], plan.body);
    // Whoever asks is told whether they may tick one.
    const byToken = await ask({ preview: true }, { authorization: `Bearer ${h.hub.localToken()}` });
    assert.deepEqual([plan.json().work.tick, byToken.json().work.tick], [true, false]);
    const accepted = plan.json().requirements.map((r: any) => r.state);
    const token = h.hub.localToken();
    const as = async (uid: string) => ({ 'x-ah-session': uid, 'x-ah-session-token': await secretOf(h, uid) });
    // Its Chief, which may move it.
    const c = await http(h.hub, 'POST', '/api/windows', { token, body: { preset: 'claude', cwd: h.project, label: 'Chief' } });
    const chief = c.json().uid as string;
    await until(async () => (await windowOf(h, chief))?.harnessId, 20_000, 'the Chief up');
    for (const [uid, role] of [[chief, { role: 'chief' }], [s.uid, { role: 'worker', managedBy: chief }]] as const) assert.equal((await http(h.hub, 'PUT', `/api/sessions/${uid}/supervision`, { cookie, body: role })).status, 200);
    // Taken now: the Chief's own start made a worktree in the same repository.
    const before = b.source();
    const bearer = { authorization: `Bearer ${token}` };
    // The very list a person was shown, from whoever got hold of it.
    const made = await http(h.hub, 'POST', '/api/auth/tokens', { body: { name: 'script' }, headers: { cookie } });
    assert.ok(made.json().token, made.body);
    const others: Array<[string, Record<string, string>, string]> = [
      ['an API token', { authorization: `Bearer ${made.json().token}` }, 'owner_only'],
      ['this machine’s token', bearer, 'owner_only'],
      ['its Chief', { ...bearer, ...(await as(chief)) }, 'owner_only'],
      ['its Chief, with a person’s cookie', { cookie, ...(await as(chief)) }, 'owner_only'],
      ['the session itself', { ...bearer, ...(await as(s.uid)) }, 'self_control_denied'],
    ];
    for (const [who, headers, code] of others) {
      const no = await ask({ acceptWarnings: true, accepted }, headers);
      assert.deepEqual([no.status, no.json().code], [403, code], `${who}: ${no.body}`);
    }
    await asBefore(b, before, 'refused');
    const yes = await ask({ acceptWarnings: true, accepted }, { cookie });
    assert.equal(yes.status, 200, yes.body);
    assert.deepEqual([readFileSync(join(b.there, '.env.local'), 'utf8'), git(b.there, 'show', ':.env.local')], ['A=1\n', 'A=staged']);
    // Audited as brought, by count: no name of a file is in it, of the tries that were refused either.
    const { moves, all } = movesAudited(b);
    assert.deepEqual([moves, all.includes('.env.local')], [[{ actorUid: undefined, brought: { files: plan.json().work.n, secrets: 1 } }], false]);
    // The copy kept here has everything but that, in either version.
    await until(() => existsSync(join(b.kept[0], 'kept')) && !readdirSync(join(b.kept[0], 'outgoing')).length, 20_000, 'put away');
    const k = await keptOf(b.kept[0], cwd);
    assert.deepEqual(k.about.without, ['.env.local']);
    for (const rev of [k.about.packed.files, k.about.packed.staged]) assert.ok(k.names(rev).includes('fix.txt') && !k.names(rev).includes('.env.local'));
  } finally {
    await h.close();
  }
});

test('ah here is killed once its work is packed: when it’s back nothing packed is left, and it runs on here', { timeout: 200_000 }, async () => {
  const b = await bed();
  const { h, s } = b;
  try {
    const before = b.source();
    const out = join(b.kept[0], 'outgoing');
    const asked = move(h, s.uid, { acceptWarnings: true }).catch((err) => err);
    const end = Date.now() + 60_000;
    while (!(existsSync(out) && readdirSync(out).some((d) => existsSync(join(out, d, 'about.json')))) && Date.now() < end) await new Promise((r) => setTimeout(r, 1));
    h.hub.proc.kill('SIGKILL');
    await asked;
    assert.equal(readdirSync(out).length, 1, 'packed, and not sent off');
    await h.restartHub();
    await until(async () => (await http(h.hub, 'GET', '/api/state')).json().executionHosts.find((x: any) => x.id === h.farId)?.online, 25_000, 'the other one is back');
    await asBefore(b, before, 'killed here');
    assert.ok(!existsSync(join(b.kept[0], 'kept')), 'it hasn’t moved: nothing to keep');
  } finally {
    await h.close();
  }
});

test('the other machine can’t write any more, as it arrives or as it’s put in place: as if nobody had asked', { timeout: 200_000, skip: process.platform !== 'linux' }, async () => {
  const b = await bed();
  const { h, s, cwd } = b;
  try {
    // No file there gets larger than this from here on, for ah and the git it runs: as a disk that's full.
    // A core limit of 1 has Linux dump none for the git that's stopped there: it's meant to be, and isn't a crash to report.
    const most = (n: string) => execFileSync('prlimit', [`--pid=${h.far.proc.pid}`, `--fsize=${n}`, '--core=1']);
    // Random bytes are as large packed; zeros are next to nothing until they're a file again.
    for (const [what, bytes] of [['as it arrives', randomBytes(24_000_000)], ['as it’s put in place', Buffer.alloc(24_000_000)]] as const) {
      writeFileSync(join(cwd, 'new', 'large.bin'), bytes);
      const before = b.source();
      most('16000000:unlimited');
      const out = await until(async () => { const r = await move(h, s.uid, { acceptWarnings: true }); return r.json().code !== 'session_busy' && r; }, 60_000, 'at rest');
      most('unlimited:unlimited');
      assert.ok(out.status >= 400, `${what}: ${out.body}`);
      assert.match(out.json().error, /^It wasn't moved: .*(ran out of room|no room left).* It runs where it was\.$/, `${what}: ${out.body}`);
      assert.ok(!/large\.bin/.test(out.json().error), 'no file is named in what’s logged');
      await asBefore(b, before, what);
    }
  } finally {
    await h.close();
  }
});

test('the connection is lost while its work is on the way: it runs on here, and what had arrived goes once it’s back', { timeout: 200_000 }, async () => {
  const b = await bed();
  const { h, s, cwd } = b;
  try {
    writeFileSync(join(cwd, 'new', 'large.bin'), randomBytes(200_000_000));
    const before = b.source();
    const staged = join(b.kept[1], 'migrations');
    const asked = move(h, s.uid, { acceptWarnings: true });
    const some = () => existsSync(staged) && readdirSync(staged).some((d) => readdirSync(join(staged, d)).some((f) => /work-files/.test(f) && (lstatSync(join(staged, d, f), { throwIfNoEntry: false })?.size ?? 0) > 1_000_000));
    const end = Date.now() + 60_000;
    while (!some() && Date.now() < end) await new Promise((r) => setTimeout(r, 1));
    assert.ok(some(), 'part of it is there');
    h.wire.cut();
    const out = await asked;
    assert.ok(out.status >= 500, out.body);
    assert.match(out.json().error, /wasn't moved.*runs where it was/, out.body);
    h.wire.mend();
    await asBefore(b, before, 'cut off on the way');
  } finally {
    await h.close();
  }
});

test('a machine it’s switched off on answers as one from before it, asked or asking', { timeout: 150_000 }, async () => {
  const b = await bed(false, false);
  const { h, s, cwd, there } = b;
  try {
    // Said per machine, before anybody offers it.
    const [here, far] = await Promise.all([h.hub, h.far].map(async (ah) => (await http(ah, 'GET', '/api/hello')).json().features));
    assert.deepEqual([here.moveWork, 'moveWork' in far, far.movePrepare], [1, false, 1]);
    const why = async (plan: Awaited<ReturnType<typeof move>>) => plan.json().requirements.filter((r: any) => /^work_|^secrets_/.test(r.code)).map((r: any) => [r.code, r.message.replace(/.*: /, '')]);
    const plan = await move(h, s.uid, { preview: true });
    assert.deepEqual([await why(plan), plan.json().work], [[['work_stays', 'far puts it only in a new checkout of its repository, and can’t make one, as in a folder you name or with an older ah']], null], plan.body);
    // One that runs there, asked by a hub that has it on.
    const r = await http(h.hub, 'POST', '/api/windows', { body: { preset: 'claude', worktree: false, cwd: h.farProject, placement: { hostId: h.farId } } });
    assert.equal(r.status, 201, r.body);
    await until(async () => { const w = await windowOf(h, r.json().uid); return w?.harnessId && w.status !== 'busy'; }, 25_000, 'up there');
    await http(h.hub, 'POST', `/api/sessions/${r.json().uid}/send`, { body: { text: 'Something to move' } });
    writeFileSync(join(h.farProject, 'theirs.txt'), 'x');
    const hubId = (await http(h.hub, 'GET', '/api/state')).json().executionHosts.find((x: any) => x.kind === 'local').id;
    const back = await until(async () => { const p = await move(h, r.json().uid, { preview: true, hostId: hubId }); return p.status === 200 && p; }, 25_000, 'a plan');
    assert.deepEqual(await why(back), [['work_stays', 'ah there is an older one, or has that turned off']], back.body);
    // And the session goes without it.
    const out = await until(async () => { const x = await move(h, s.uid, { acceptWarnings: true }); return x.json().code !== 'session_busy' && x; }, 25_000, 'moved');
    assert.equal(out.status, 200, out.body);
    assert.deepEqual([existsSync(join(cwd, 'new')), existsSync(join(there, 'new')), existsSync(join(b.kept[0], 'outgoing')) ? readdirSync(join(b.kept[0], 'outgoing')) : []], [true, false, []]);
  } finally {
    await h.close();
  }
});

test('branches stacked on its unpushed commits come by name: never over one that’s there, and gone again if it doesn’t move', { timeout: 200_000 }, async () => {
  const b = await bed();
  const { h, s, cwd, files, kept, bare } = b;
  try {
    // The project is there, with a branch of its own by one of the names.
    const repo = join(files, 'demo');
    execFileSync('git', ['clone', '-q', bare, repo]);
    git(repo, 'remote', 'set-url', 'origin', REMOTE);
    // Read as what it says, though this machine is sent elsewhere for it.
    git(repo, 'config', `url.${REMOTE}.insteadOf`, `${REMOTE}`);
    git(repo, 'branch', 'below');
    git(cwd, 'branch', 'below');
    git(cwd, 'branch', 'layer/two', git(cwd, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'on top'));
    mkdirSync(join(cwd, 'new', 'x'));
    writeFileSync(join(cwd, 'new', 'x', 'deploy.pem'), 'not one really');
    const refs = () => git(repo, 'for-each-ref') + git(repo, 'worktree', 'list');
    const [before, there] = [b.source(), refs()];
    const plan = await move(h, s.uid, { preview: true });
    assert.deepEqual(codes(plan), ['will_prepare', 'commits_travel', 'branches_there', 'work_travels', 'secrets_stay', 'branches_travel'], plan.body);
    const accepted = plan.json().requirements.map((r: any) => r.state);
    const heal = trigger(h.far, "CREATE TRIGGER cut BEFORE UPDATE ON Migration WHEN NEW.state = 'committed' BEGIN SELECT RAISE(ABORT, 'cut off'); END");
    const cut = await until(async () => { const r = await move(h, s.uid, { acceptWarnings: true, accepted }); return r.json().code !== 'session_busy' && r; }, 25_000, 'at rest');
    heal();
    assert.match(cut.json().error, /wasn't moved.*runs where it was/, cut.body);
    await until(() => refs() === there, 20_000, 'no branch of it is left there');
    const out = await until(async () => { const r = await move(h, s.uid, { acceptWarnings: true, accepted }); return r.json().code !== 'session_busy' && r; }, 25_000, 'at rest again');
    assert.equal(out.status, 200, out.body);
    assert.equal(git(repo, 'rev-parse', 'layer/two'), git(cwd, 'rev-parse', 'layer/two'));
    assert.equal(git(repo, 'rev-parse', 'below'), git(repo, 'rev-parse', 'main'), 'theirs stays where it was');
    assert.equal(b.source(), before);
    assert.deepEqual((await keptOf(kept[0], cwd)).about.packed.branches?.map((x) => x.name), ['below', 'layer/two']);
  } finally {
    await h.close();
  }
});

test('a branch the clone turns out to have too is asked about once, and it moves with that agreed to', { timeout: 200_000 }, async () => {
  const b = await bed();
  const { h, s, cwd, files } = b;
  try {
    git(cwd, 'update-ref', 'refs/heads/main', 'HEAD');
    const before = b.source();
    const ask = async (more: object) => until(async () => { const r = await move(h, s.uid, more as Record<string, unknown>); return r.json().code !== 'session_busy' && r; }, 25_000, 'at rest');
    const agree = async () => (await ask({ preview: true })).json().requirements;
    const first = await agree();
    assert.ok(!first.some((r: any) => r.code === 'branches_there'), 'nobody can know yet');
    const asked = await ask({ acceptWarnings: true, accepted: first.map((r: any) => r.state) });
    assert.deepEqual([asked.status, asked.json().code], [409, 'needs_confirmation'], asked.body);
    assert.ok(codes(asked).includes('branches_there'), asked.body);
    await asBefore(b, before, 'asked');
    const second = await agree();
    assert.ok(second.some((r: any) => r.code === 'branches_there'), 'the next plan says it');
    const out = await ask({ acceptWarnings: true, accepted: second.map((r: any) => r.state) });
    assert.equal(out.status, 200, out.body);
    assert.equal(git(join(files, 'demo'), 'rev-parse', 'main'), git(join(files, 'demo'), 'rev-parse', 'origin/main'));
    assert.equal(b.source(), before);
  } finally {
    await h.close();
  }
});

test('it goes the other way too: from a joined machine to this one, with what was agreed to there and nothing else', { timeout: 200_000 }, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ah-forge-')));
  const bare = join(dir, 'demo.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const h = await startHouse({ env: { hub: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${bare}.insteadOf`, GIT_CONFIG_VALUE_0: REMOTE } } });
  try {
    git(h.farProject, 'remote', 'add', 'origin', REMOTE);
    git(h.farProject, 'config', `url.${bare}.pushInsteadOf`, REMOTE);
    git(h.farProject, 'push', '-q', 'origin', 'main');
    const r = await http(h.hub, 'POST', '/api/windows', { body: { placement: { hostId: h.farId }, preset: 'claude', worktree: true, cwd: h.farProject, label: 'fixer' } });
    assert.equal(r.status, 201, r.body);
    const uid = r.json().uid as string;
    await until(async () => (await windowOf(h, uid))?.harnessId, 20_000, 'up');
    const cwd = realpathSync(git(h.farProject, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).at(-1)!.slice(9));
    writeFileSync(join(cwd, 'fix.txt'), 'fixed\n');
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-qm', 'not pushed');
    git(cwd, 'branch', 'below');
    writeFileSync(join(cwd, 'fix.txt'), 'fixed\nand not\n');
    writeFileSync(join(cwd, '.env.local'), 'A=1\n');
    assert.equal((await http(h.hub, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'The number is forty one' } })).status, 200);
    await sleep(6000);
    await until(async () => ['idle', 'attention'].includes((await windowOf(h, uid))?.status), 20_000, 'answered');
    // After its turn: ah takes a snapshot to roll back to as one starts.
    const source = print(cwd, join(h.farProject, '.git'));
    const hubId = (await http(h.hub, 'GET', '/api/hosts')).json().hosts.find((x: any) => x.kind === 'local').id;
    const ask = (more: object) => until(async () => { const x = await http(h.hub, 'POST', `/api/sessions/${uid}/move`, { body: { hostId: hubId, prepare: true, bring: {}, ...more }, timeout: 120_000 } as any); return x.json().code !== 'session_busy' && x; }, 25_000, 'at rest');
    const plan = await ask({ preview: true });
    assert.deepEqual(codes(plan), ['will_prepare', 'commits_travel', 'work_travels', 'secrets_stay', 'branches_travel'], plan.body);
    const out = await ask({ acceptWarnings: true, accepted: plan.json().requirements.map((x: any) => x.state) });
    assert.equal(out.status, 200, out.body);
    const there = out.json().cwd;
    assert.deepEqual([status(there), readFileSync(join(there, 'fix.txt'), 'utf8'), existsSync(join(there, '.env.local'))], [status(cwd).split('\n').filter((l) => !l.includes('.env.local')).join('\n'), 'fixed\nand not\n', false]);
    assert.equal(git(there, 'rev-parse', 'below'), git(cwd, 'rev-parse', 'below'));
    assert.equal(print(cwd, join(h.farProject, '.git')), source);
    await until(() => existsSync(join(h.far.dir, 'state', 'ah', 'kept')), 20_000, 'kept there');
    assert.deepEqual((await keptOf(join(h.far.dir, 'state', 'ah'), cwd)).about.packed.branches?.map((x) => x.name), ['below']);
    // Asked of that machine through this one.
    const list = async () => (await http(h.hub, 'GET', '/api/kept')).json();
    const { kept: [k, ...more], unread } = await list();
    assert.deepEqual([more, unread, k.host, k.hostId, k.uid, k.cwd, k.n, k.commits], [[], [], 'far', h.farId, uid, cwd, 1, 1]);
    const one = await http(h.hub, 'GET', `/api/kept/${h.farId}/${k.id}`);
    assert.deepEqual(one.json().files, [{ path: 'fix.txt', bytes: 14 }], one.body);
    assert.equal((await http(h.hub, 'DELETE', `/api/kept/${hubId}/${k.id}`)).status, 404, 'not another machine’s');
    assert.equal((await http(h.hub, 'DELETE', `/api/kept/${h.farId}/${k.id}`)).status, 200);
    assert.deepEqual([(await list()).kept, readdirSync(join(h.far.dir, 'state', 'ah', 'kept'))], [[], []]);
    h.wire.cut();
    await until(async () => (await list()).unread.join() === 'far', 20_000, 'one that’s away is said to be unread, not empty');
  } finally {
    await h.close();
  }
});

/** Asks for a move once the session is at rest, with what its plan says agreed to. */
async function goes(h: House, uid: string, hostId: string) {
  const ask = (more: object) => until(async () => { const r = await http(h.hub, 'POST', `/api/sessions/${uid}/move`, { body: { hostId, prepare: true, bring: {}, ...more }, timeout: 120_000 } as any); return r.json().code !== 'session_busy' && r; }, 25_000, 'at rest');
  const plan = await ask({ preview: true });
  const out = await ask({ acceptWarnings: true, accepted: plan.json().requirements?.map((x: any) => x.state) });
  assert.equal(out.status, 200, `${out.body} after ${plan.body}`);
  await until(async () => { const w = await windowOf(h, uid); return !!w?.harnessId && (w.host?.id ?? null) === (hostId === h.farId ? hostId : null); }, 25_000, 'runs there');
  return { plan, cwd: realpathSync(out.json().cwd.replace(/^~/, join(h.hub.dir, 'home'))) };
}

test('a session in the project’s own folder, with the project there too: a new worktree beside it, and that one stays as it is', { timeout: 200_000 }, async () => {
  const b = await bed();
  const { h, files, bare } = b;
  try {
    // There it's on the same branch, two commits behind, with somebody's changes in it.
    const theirs = join(files, 'demo');
    execFileSync('git', ['clone', '-q', bare, theirs]);
    // Its own way to the same repository, which really is fetched from.
    writeFileSync(join(bare, '..', 'ssh'), `#!/bin/sh\nexec git-upload-pack '${bare}'\n`, { mode: 0o755 });
    git(theirs, 'config', 'core.sshCommand', join(bare, '..', 'ssh'));
    git(theirs, 'remote', 'set-url', 'origin', 'git@github.example:owner/demo.git');
    writeFileSync(join(theirs, 'mine.txt'), 'not yours\n');
    const p = h.project;
    writeFileSync(join(p, 'later.txt'), 'pushed since\n');
    git(p, 'add', 'later.txt');
    git(p, 'commit', '-qm', 'pushed since');
    git(p, 'push', '-q', 'origin', 'main');
    git(p, 'fetch', '-q', bare, '+main:refs/remotes/origin/main');
    writeFileSync(join(p, 'later.txt'), 'and one that isn’t\n');
    git(p, 'commit', '-qam', 'not pushed');
    writeFileSync(join(p, 'wip.txt'), 'wip\n');
    const r = await http(h.hub, 'POST', '/api/windows', { body: { preset: 'claude', worktree: false, cwd: p, label: 'plain' } });
    assert.equal(r.status, 201, r.body);
    await until(async () => (await windowOf(h, r.json().uid))?.harnessId, 20_000, 'up');
    await say(h.hub, r.json().uid, 'The number is forty one');
    const looks = () => [git(theirs, 'rev-parse', 'HEAD', 'main'), git(theirs, 'status', '--porcelain', '--untracked-files=all'), readFileSync(join(theirs, 'mine.txt'), 'utf8')];
    const [before, there, was] = [print(p), looks(), status(p)];
    const { plan, cwd } = await goes(h, r.json().uid, h.farId);
    assert.deepEqual(codes(plan), ['will_prepare', 'commits_travel', 'work_travels'], plan.body);
    assert.match(plan.json().requirements[0].message, /new worktree first: .*\/\.worktrees\/demo\/main-2, on main-2\. .*\/demo there stays as it is/);
    assert.equal(cwd, join(files, '.worktrees', 'demo', 'main-2'));
    assert.deepEqual([status(cwd), git(cwd, 'rev-parse', 'HEAD'), git(cwd, 'branch', '--show-current')], [was, git(p, 'rev-parse', 'HEAD'), 'main-2']);
    assert.deepEqual(looks(), there, 'what was there is as it was');
    assert.equal(print(p), before);
  } finally {
    await h.close();
  }
});

test('there and back: its work comes home in a new worktree, and the folder it left is still as it left it', { timeout: 200_000 }, async () => {
  const b = await bed();
  const { h, s, cwd, there } = b;
  try {
    await goes(h, s.uid, h.farId);
    // Read as what it says, though that machine is sent elsewhere for it.
    git(there, 'config', `url.${REMOTE}.insteadOf`, REMOTE);
    const left = print(cwd);
    writeFileSync(join(there, 'fix.txt'), 'done there\n');
    git(there, 'commit', '-qam', 'done there');
    writeFileSync(join(there, 'more.txt'), 'and more\n');
    const far = [status(there), git(there, 'rev-parse', 'HEAD')];
    const home = (await http(h.hub, 'GET', '/api/hosts')).json().hosts.find((x: any) => x.kind === 'local').id;
    const back = await goes(h, s.uid, home);
    assert.equal(back.cwd, `${cwd}-2`, back.plan.body);
    assert.deepEqual([status(back.cwd), git(back.cwd, 'rev-parse', 'HEAD')], far);
    assert.equal(git(back.cwd, 'branch', '--show-current'), `${git(cwd, 'branch', '--show-current')}-2`);
    assert.equal(print(cwd), left, 'the folder it left first');
    assert.deepEqual([status(there), git(there, 'rev-parse', 'HEAD')], far, 'and the one it left now');
  } finally {
    await h.close();
  }
});

const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));
const ah = (h: House, args: string[], env: Record<string, string> = {}) =>
  new Promise<{ ok: boolean; out: string }>((resolve) => execFile(process.execPath, [CLI, ...args], { env: { ...h.hub.env, AH_PORT: String(h.hub.port), ...env } }, (e, out, err) => resolve({ ok: !e, out: out + err })));

test('the work that’s kept is yours to look into, to get back and to remove, and no session’s', { timeout: 200_000 }, async () => {
  const b = await bed();
  const { h, s, cwd, kept } = b;
  try {
    assert.match((await ah(h, ['kept'])).out, /no work is kept/);
    writeFileSync(join(cwd, 'odd\u001b[31mname'), 'x');
    const [was, before] = [status(cwd), b.source()];
    await goes(h, s.uid, h.farId);
    await until(() => existsSync(join(kept[0], 'kept')) && readdirSync(join(kept[0], 'kept')).length === 1 && !readdirSync(join(kept[0], 'outgoing')).length, 20_000, 'kept');
    const [id] = readdirSync(join(kept[0], 'kept'));
    const hubId = (await http(h.hub, 'GET', '/api/kept')).json().kept[0].hostId;

    // Whoever says it's a session is refused, what's in it isn't told, and nothing goes.
    const asSession = { 'x-ah-session': s.uid };
    for (const [method, path] of [['GET', '/api/kept'], ['GET', `/api/kept/${hubId}/${id}`], ['DELETE', `/api/kept/${hubId}/${id}`]]) {
      const no = await http(h.hub, method, path, { headers: asSession });
      assert.ok(no.status === 403 && !/fix\.txt|run\.sh/.test(no.body), `${method} ${path}: ${no.status} ${no.body}`);
    }
    for (const path of ['mg-0000000', 'mg-00000000', '..%2F..%2Fah.db', 'mg-00000000%2F..']) assert.equal((await http(h.hub, 'DELETE', `/api/kept/${hubId}/${path}`)).status, 404, path);

    const list = await ah(h, ['kept']);
    assert.match(list.out, new RegExp(`${id} .*fixer.*4 files, 1 commit`), list.out);
    const show = await ah(h, ['kept', 'show', id]);
    for (const said of ['fix.txt', 'new/run.sh', 'new/link', 'not pushed', 'odd?[31mname']) assert.ok(show.out.includes(said), `${said}: ${show.out}`);
    assert.ok(!show.out.includes('\u001b'), 'a name isn’t a command to the terminal');
    // What it says to run does get it back, and only there.
    const back = join(cwd, '..', 'back');
    const lines = show.out.split('\n').filter((l) => l.startsWith('  git ')).map((l) => l.replace('<new folder>', `'${back}'`));
    assert.equal(b.source(), before);
    execFileSync('sh', ['-ec', lines.join('\n')], { stdio: 'ignore' });
    assert.deepEqual([readFileSync(join(back, 'fix.txt'), 'utf8'), readlinkSync(join(back, 'new', 'link')), lstatSync(join(back, 'new', 'run.sh')).mode & 0o100], ['fixed\nstaged\nand not\n', 'run.sh', 0o100]);
    assert.equal(status(cwd), was);

    const no = await ah(h, ['kept', 'rm', id]);
    assert.ok(!no.ok && /add --yes/.test(no.out) && existsSync(join(kept[0], 'kept', id)), no.out);
    assert.equal((await ah(h, ['kept', 'rm', id, '--yes'])).ok, true);
    assert.deepEqual([readdirSync(join(kept[0], 'kept')), status(cwd)], [[], was], 'the copy is gone, and the folder isn’t');
    assert.equal((await ah(h, ['kept', 'rm', id, '--yes'])).ok, false);
    const log = readdirSync(kept[0]).filter((f) => /audit|log/.test(f)).map((f) => readFileSync(join(kept[0], f), 'utf8')).join('\n');
    assert.ok(log.includes('kept.remove') && !/run\.sh|fix\.txt/.test(log), 'written down, without a name');
  } finally {
    await h.close();
  }
});

test('ah move --bring: said first and only then done, and never with what looks like a secret', { timeout: 200_000 }, async () => {
  const b = await bed();
  const { h, s, cwd, there } = b;
  try {
    writeFileSync(join(cwd, '.env.local'), 'A=1\n');
    const r = await http(h.hub, 'POST', '/api/windows', { body: { preset: 'shell', worktree: false, cwd, label: 'helper' } });
    assert.equal(r.status, 201, r.body);
    await until(async () => await windowOf(h, r.json().uid), 20_000, 'another in its folder');
    // The one who moves it is its Chief.
    const c = await http(h.hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: h.project, label: 'Chief' } });
    const chief = c.json().uid as string;
    await until(async () => (await windowOf(h, chief))?.harnessId, 20_000, 'the Chief up');
    for (const [uid, role] of [[chief, { role: 'chief' }], [s.uid, { role: 'worker', managedBy: chief }]] as const) assert.equal((await http(h.hub, 'PUT', `/api/sessions/${uid}/supervision`, { body: role })).status, 200);
    const env = { AH_SESSION_UID: chief, AH_SESSION_TOKEN: await secretOf(h, chief) };
    const before = b.source();
    const run = (...more: string[]) => ah(h, ['move', s.uid, '--to', 'far', '--bring', ...more], env);
    const named = await run('--cwd', '/x', '--yes');
    assert.ok(!named.ok && /leave out --cwd/.test(named.out), named.out);
    const asked = await run();
    assert.ok(!asked.ok && /confirm the warnings above with --yes/.test(asked.out), asked.out);
    for (const said of [/clones .* and makes its worktree/, /3 files of unfinished work go/, /stays as it is, and so does a copy for 30 days/, /\.env\.local looks like a secret, and stays/, /helper works in the same folder/, /in all\. Largest: /, /copy it yourself/]) assert.match(asked.out, said);
    assert.equal(b.source(), before);

    // One in a commit can't stay behind, and a command isn't a person who says it may go.
    writeFileSync(join(cwd, 'deploy.pem'), 'not one really');
    git(cwd, 'add', 'deploy.pem');
    git(cwd, 'commit', '-qm', 'oh', '--', 'deploy.pem');
    const no = await run('--yes');
    assert.ok(!no.ok && /Only you, signed in/.test(no.out), no.out);
    assert.ok(!existsSync(there) && !(await windowOf(h, s.uid)).host, 'it’s where it was');
    git(cwd, 'reset', '-q', '--mixed', 'HEAD~1');

    const yes = await until(async () => { const x = await run('--yes'); return !/session_busy|is working|on its way/.test(x.out) && x; }, 30_000, 'at rest');
    assert.ok(yes.ok && /moved: .*running/.test(yes.out) && /ah kept/.test(yes.out), yes.out);
    assert.deepEqual([readFileSync(join(there, 'new', 'run.sh'), 'utf8'), existsSync(join(there, '.env.local')), existsSync(join(there, 'deploy.pem'))], ['x\n', false, false]);
    assert.deepEqual(movesAudited(b).moves, [{ actorUid: chief, brought: { files: 3, secrets: 0 } }]);
  } finally {
    await h.close();
  }
});
