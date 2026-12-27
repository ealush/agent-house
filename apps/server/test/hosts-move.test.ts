// Moving a session to another machine of its House (docs/spec/20-one-house.md, HSE-8): the same
// session, with its conversation, Space and Chief, run on by its agent on the other machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { get } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { http, sleep, until, type Ah } from './helpers.ts';
import { say, transcriptFile } from './fake-agents.ts';
import { identityOf, startHouse, state, windowOf, type House } from './hosts-bed.ts';

const hubId = async (house: House) => (await state(house.hub)).executionHosts.find((h: any) => h.kind === 'local').id as string;
const move = (house: House, uid: string, body: Record<string, unknown>, headers: Record<string, string> = {}) => http(house.hub, 'POST', `/api/sessions/${uid}/move`, { headers, body, timeout: 60_000 } as any);
const record = async (house: House, uid: string) => { const s = await state(house.hub); return s.windows.find((w: any) => w.uid === uid) ?? s.history.find((h: any) => h.ref === uid || h.uid === uid); };
const feedOf = async (house: House, uid: string) => (await http(house.hub, 'GET', `/api/sessions/${uid}/feed`)).body;

/** Its conversation as a page follows it: what has come so far, and whether the stream has ended. */
function follow(house: House, uid: string) {
  const at = { text: '', ended: false };
  get({ host: '127.0.0.1', port: house.hub.port, path: `/api/sessions/${uid}/feed/stream`, headers: { host: `localhost:${house.hub.port}` } }, (res) => {
    res.setEncoding('utf8').on('data', (t) => (at.text += t)).on('error', () => {}).on('close', () => (at.ended = true));
  }).on('error', () => (at.ended = true));
  return at;
}

/** Every way a page has seen this session since: up, ended, or on its way and where to, by the state it's sent. */
function seen(house: House, uid: string) {
  const all: string[] = [];
  let [text, windows, history] = ['', [] as any[], [] as any[]];
  const req = get({ host: '127.0.0.1', port: house.hub.port, path: '/api/events', headers: { host: `localhost:${house.hub.port}` } }, (res) => {
    res.setEncoding('utf8').on('error', () => {}).on('data', (chunk) => {
      const parts = (text += chunk).split('\n\n');
      text = parts.pop()!;
      for (const part of parts) {
        const data = part.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('');
        if (!data) continue;
        const s = JSON.parse(data);
        if (s.windows) windows = s.windows;
        if (s.history) history = s.history;
        const row = history.find((h) => h.ref === uid);
        const now = windows.some((w) => w.uid === uid) ? 'up' : row ? (row.moving ? `to ${row.moving.to}` : row.kind) : 'nowhere';
        if (all.at(-1) !== now) all.push(now);
      }
    });
  }).on('error', () => {});
  return { all, close: () => req.destroy() };
}

async function begin(house: House, body: Record<string, unknown> = {}) {
  const r = await http(house.hub, 'POST', '/api/windows', { body: { preset: 'claude', worktree: false, cwd: house.project, ...body } });
  assert.equal(r.status, 201, r.body);
  return until(async () => { const w = await windowOf(house.hub, r.json().uid); return w?.harnessId && w; }, 20_000, 'up');
}

/** Every way a machine's own page lists it, and its conversation: `running`, `ended`, or `saved` (its file, as a conversation of its own). */
const listed = async (ah: Ah, s: { uid: string; harnessId: string }) => {
  const st = await state(ah);
  return [...st.windows.filter((w: any) => w.uid === s.uid || w.harnessId === s.harnessId).map(() => 'running'), ...st.history.filter((h: any) => h.ref === s.uid || h.harnessId === s.harnessId).map((h: any) => h.kind)] as string[];
};

test('a session that moves is never listed twice, however slow a machine is to look', async () => {
  // The far one takes a second to read its tmux, once it's told to, as a busy one can.
  const slow = join(mkdtempSync(join(tmpdir(), 'ah-slow-')), 'on');
  const bin = dirname(slow);
  const tmux = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'tmux'), `#!/bin/sh\ncase "$*" in *list-windows*) [ -e '${slow}' ] && sleep 1;; esac\nexec '${tmux}' "$@"\n`, { mode: 0o755 });
  const house = await startHouse({ env: { far: { PATH: `${bin}:${process.env.PATH}` } } });
  let over = false;
  try {
    const { hub, far, farId } = house;
    const s = await begin(house);
    await say(hub, s.uid, 'The number is forty one');
    const twice = new Set<string>();
    const watching = (async () => {
      for (; !over; await sleep(20)) {
        const at = await listed(hub, s);
        if (at.length > 1) twice.add(at.join(' + '));
      }
    })();
    const out = await move(house, s.uid, { hostId: farId, cwd: house.farProject, acceptWarnings: true });
    assert.equal(out.status, 200, out.body);
    await until(async () => { const w = await windowOf(hub, s.uid); return w?.host?.id === farId && w.harnessId === s.harnessId && w.status !== 'busy'; }, 20_000, 'up there');
    writeFileSync(slow, '');
    const home = await hubId(house);
    const back = await until(async () => { const r = await move(house, s.uid, { hostId: home, acceptWarnings: true }); return r.json().code !== 'session_busy' && r; }, 30_000, 'back');
    assert.equal(back.status, 200, back.body);
    assert.deepEqual(await listed(far, s), [], 'home again, the far one lists nothing of it');
    await until(async () => { const w = await windowOf(hub, s.uid); return w && !w.host && w.harnessId === s.harnessId; }, 20_000, 'up here');
    over = true;
    await watching;
    assert.deepEqual([...twice], [], 'the hub never lists it twice');
  } finally {
    over = true;
    await house.close();
    rmSync(bin, { recursive: true, force: true });
  }
});

for (const preset of ['claude', 'codex']) {
  test(`a running ${preset} session moves to the other machine and back, itself throughout`, async () => {
    const house = await startHouse();
    try {
      const { hub, far, farId } = house;
      await http(hub, 'POST', '/api/spaces', { body: { name: 'Alpha' } });
      const chief = await begin(house, { label: 'chief', space: 'Alpha', supervision: { role: 'chief', space: 'Alpha' } });
      const s = await begin(house, { preset, label: 'traveller', space: 'Alpha', supervision: { managedBy: chief.uid, role: 'worker' } });
      await say(hub, s.uid, 'The number is forty one');
      const home = transcriptFile(hub, s.harnessId)!;
      // A folder reached by a link, which its agent there calls by its real name.
      const folder = join(far.dir, 'files', 'linked');
      symlinkSync(house.farProject, folder);

      const pre = await move(house, s.uid, { hostId: farId, cwd: folder, preview: true });
      assert.equal(pre.status, 200, pre.body);
      assert.deepEqual([pre.json().ok, pre.json().host, pre.json().cwd], [true, 'far', folder], pre.body);
      assert.ok((await windowOf(hub, s.uid)).id === s.id && transcriptFile(far, s.harnessId) === null, 'looking changes nothing');

      const open = follow(house, s.uid);
      await until(() => open.text.includes('forty one'), 10_000, 'a page reads it');

      const out = await move(house, s.uid, { hostId: farId, cwd: folder, acceptWarnings: true });
      assert.equal(out.status, 200, out.body);
      assert.deepEqual([out.json().uid, out.json().hostId, out.json().resumed], [s.uid, farId, true], out.body);
      const there = await until(async () => { const w = await windowOf(hub, s.uid); return w?.host?.id === farId && w.harnessId === s.harnessId && w; }, 20_000, 'up there');
      assert.equal((await state(hub)).windows.filter((w: any) => w.harnessId === s.harnessId).length, 1, 'one session, not two');
      assert.deepEqual([there.space, there.supervision.managedBy, there.label], [s.space, chief.uid, s.label]);
      assert.equal(existsSync(home), false, 'nothing here starts it a second time');
      const kept = join(hub.dir, 'state', 'ah', 'moved');
      assert.ok(readdirSync(kept).some((f) => f.includes(s.harnessId)), 'and it’s kept');
      assert.ok((await feedOf(house, s.uid)).includes('forty one'), 'its conversation is read there');
      // What a page had open ends, never says it's gone, and opened again follows it where it is.
      await until(() => open.ended, 5000, 'the stream of where it was ends');
      assert.ok(!open.text.includes('not-found'), open.text.slice(-300));
      const onFar = follow(house, s.uid);
      await http(hub, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'Said on the far one' } });
      await until(() => onFar.text.includes('Got: Said on the far one'), 20_000, 'followed there');
      await until(() => readFileSync(transcriptFile(far, s.harnessId)!, 'utf8').includes('Got: Said on the far one'), 20_000, 'a turn there');
      assert.ok(readFileSync(transcriptFile(far, s.harnessId)!, 'utf8').includes('forty one'), 'it goes on in the same conversation');
      // Asked again: done already.
      assert.equal((await move(house, s.uid, { hostId: farId })).json().resumed, true);

      // Home again, with no folder named: where the project is here.
      const home2 = await hubId(house);
      const goHome = () => move(house, s.uid, { hostId: home2, acceptWarnings: true });
      // Just given something to do, it isn't stopped for a move, whatever was last known of it here.
      assert.equal((await http(hub, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'SLOW 2500 and then' } })).status, 200);
      const busy = await goHome();
      assert.deepEqual([busy.status, busy.json().code], [409, 'session_busy'], busy.body);
      await until(() => readFileSync(transcriptFile(far, s.harnessId)!, 'utf8').includes('Got: SLOW 2500'), 20_000, 'it finished that there');
      const back = await until(async () => { const r = await goHome(); return r.json().code !== 'session_busy' && r; }, 20_000, 'done with its turn');
      assert.equal(back.status, 200, back.body);
      assert.equal(realpathSync(back.json().cwd.replace(/^~/, join(hub.dir, 'home'))), realpathSync(house.project));
      await until(() => onFar.ended, 5000, 'and ends again as it comes home');
      assert.ok(!onFar.text.includes('not-found'), onFar.text.slice(-300));
      const w = await until(async () => { const x = await windowOf(hub, s.uid); return x && !x.host && x.harnessId === s.harnessId && x; }, 20_000, 'up here');
      assert.equal(w.supervision.managedBy, chief.uid);
      assert.equal((await state(far)).windows.some((x: any) => x.uid === s.uid) || (await state(far)).history.some((h: any) => h.ref === s.uid), false, 'the far one has let go of it');
      await say(hub, s.uid, 'And said at home');
      const all = readFileSync(transcriptFile(hub, s.harnessId)!, 'utf8');
      for (const text of ['forty one', 'Said on the far one', 'And said at home']) assert.ok(all.includes(text), text);
    } finally {
      await house.close();
    }
  });
}

test('an ended session moves and stays ended; one that’s working, and one its sibling would move, don’t', async () => {
  const house = await startHouse();
  try {
    const { hub, farId } = house;
    const s = await begin(house);
    await say(hub, s.uid, 'Remember the blue one');
    const to = { hostId: farId, cwd: house.farProject, acceptWarnings: true };
    const other = await begin(house, { supervision: { role: 'worker', managedBy: s.uid } });
    const asked = await move(house, s.uid, to, await identityOf(hub, other.uid));
    assert.equal(asked.status, 403, asked.body);
    assert.equal((await move(house, s.uid, { hostId: 'nope' })).status, 404);
    assert.equal((await move(house, s.uid, { ...to, cwd: '/etc' })).json().code, 'outside_roots');
    assert.ok((await windowOf(hub, s.uid)).id === s.id, 'a refused move doesn’t stop it');

    await http(hub, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'slow work' } });
    const busy = await move(house, s.uid, to);
    assert.deepEqual([busy.status, busy.json().code], [409, 'session_busy'], busy.body);
    await until(async () => ['idle', 'attention'].includes((await windowOf(hub, s.uid))?.status), 20_000, 'idle');

    await http(hub, 'POST', `/api/sessions/${s.uid}/terminate`);
    await until(async () => !(await windowOf(hub, s.uid)), 10_000, 'ended');
    const out = await move(house, s.uid, to);
    assert.equal(out.status, 200, out.body);
    assert.equal(out.json().resumed, false);
    const row = await record(house, s.uid);
    assert.equal(row.host.id, farId, JSON.stringify(row));
    const resumed = await http(hub, 'POST', `/api/sessions/${s.uid}/resume`);
    assert.equal(resumed.status, 201, resumed.body);
    await until(async () => (await feedOf(house, s.uid)).includes('blue one') && (await windowOf(hub, s.uid))?.host?.id === farId, 20_000, 'runs there');
  } finally {
    await house.close();
  }
});

test('a session on its way says where to on every page, and never that it ended; there, or after a move that failed, it says neither', async () => {
  const house = await startHouse();
  try {
    const { hub, far, farId } = house;
    const s = await begin(house);
    await say(hub, s.uid, 'On the road');
    const page = seen(house, s.uid);
    await until(() => page.all.at(-1) === 'up', 10_000, 'a page shows it');
    const to = { hostId: farId, cwd: house.farProject, acceptWarnings: true };

    // Half way it can't be written there, and it's started again here.
    const store = join(far.dir, 'claude', 'projects');
    mkdirSync(store, { recursive: true });
    chmodSync(store, 0o500);
    const lost = await move(house, s.uid, to);
    chmodSync(store, 0o700);
    assert.ok(lost.status >= 400, lost.body);
    await until(() => page.all.length >= 3 && page.all.at(-1) === 'up', 20_000, 'back here');
    assert.deepEqual(page.all, ['up', 'to far', 'up'], 'a move that failed');

    page.all.splice(0, 2);
    // Just started again, it may still be settling.
    const settled = (hostId: string) => until(async () => { const r = await move(house, s.uid, { ...to, hostId, cwd: hostId === farId ? to.cwd : null }); return r.json().code !== 'session_busy' && r; }, 20_000, 'at rest');
    const went = await settled(farId);
    assert.equal(went.status, 200, went.body);
    await until(() => page.all.length >= 3 && page.all.at(-1) === 'up', 20_000, 'up there');
    assert.deepEqual(page.all, ['up', 'to far', 'up'], 'a move that went');

    // One that had ended says it too, and has ended again once it's there.
    await http(hub, 'POST', `/api/sessions/${s.uid}/terminate`);
    await until(() => page.all.at(-1) === 'ended', 20_000, 'ended there');
    page.all.splice(0);
    const home = await settled(await hubId(house));
    assert.equal(home.status, 200, home.body);
    await until(() => page.all.at(-1) === 'ended', 20_000, 'ended here');
    assert.match(page.all.join(', '), /^to [^,]+, ended$/);
    page.close();
  } finally {
    await house.close();
  }
});

test('a machine that’s away, or lost on the way, or without the agent: it runs on where it was', async () => {
  const house = await startHouse();
  try {
    const { hub, far, farId, wire } = house;
    const s = await begin(house);
    await say(hub, s.uid, 'Still here');
    const to = { hostId: farId, cwd: house.farProject, acceptWarnings: true };
    const here = async () => { const w = await until(async () => { const x = await windowOf(hub, s.uid); return x?.harnessId === s.harnessId && !x.host && x; }, 20_000, 'here'); assert.ok(existsSync(transcriptFile(hub, s.harnessId)!)); return w; };

    // Nowhere to write it there: refused half way, after it was stopped.
    const store = join(far.dir, 'claude', 'projects');
    mkdirSync(store, { recursive: true });
    chmodSync(store, 0o500);
    const lost = await move(house, s.uid, to);
    chmodSync(store, 0o700);
    assert.ok(lost.status >= 400, lost.body);
    assert.match(lost.json().error, /wasn't moved.*runs where it was/, lost.body);
    await here();
    assert.equal((await state(far)).history.some((h: any) => h.ref === s.uid), false);
    await say(hub, s.uid, 'Still here too');

    unlinkSync(join(house.farBin, 'claude'));
    await house.restartFar();
    await until(async () => (await state(hub)).executionHosts.find((h: any) => h.id === farId).online, 20_000, 'back');
    const none = await move(house, s.uid, to);
    assert.equal(none.status, 409, none.body);

    wire.cut();
    await until(async () => !(await state(hub)).executionHosts.find((h: any) => h.id === farId).online, 20_000, 'away');
    const away = await move(house, s.uid, to);
    assert.deepEqual([away.status, away.json().code], [503, 'host_unavailable'], away.body);
    await here();
  } finally {
    await house.close();
  }
});

test('what turns up there after you agreed stops the move: shown before it stops, or found once it has', async () => {
  const house = await startHouse();
  try {
    const { hub, farId, farProject } = house;
    const s = await begin(house);
    await say(hub, s.uid, 'Still here');
    const to = { hostId: farId, cwd: farProject };
    const plan = async () => (await move(house, s.uid, { ...to, preview: true })).json().requirements as any[];
    const states = (list: any[]) => list.map((r) => r.state);
    writeFileSync(join(farProject, 'one.txt'), '1');
    const shown = await plan();
    assert.ok(shown.some((r) => r.code === 'checkout_dirty') && states(shown).every((x) => typeof x === 'string'), JSON.stringify(shown));
    // As many files changed there, and not the ones shown.
    unlinkSync(join(farProject, 'one.txt'));
    writeFileSync(join(farProject, 'two.txt'), '2');
    const other = await move(house, s.uid, { ...to, acceptWarnings: true, accepted: states(shown) });
    assert.deepEqual([other.status, other.json().code], [409, 'needs_confirmation'], other.body);
    const now = other.json().requirements;
    assert.deepEqual(states(now), states(await plan()), 'what there is to know now comes with the refusal');
    assert.equal((await windowOf(hub, s.uid)).id, s.id, 'and it was never stopped');

    // One more file, written the first time git looks there once the agent has stopped.
    const pid = hub.tmux('display-message', '-p', '-t', s.id, '#{pane_pid}').trim();
    const hook = join(house.far.dir, 'look');
    writeFileSync(hook, `#!/bin/sh\nkill -0 ${pid} 2>/dev/null || echo 3 > '${join(farProject, 'three.txt')}'\nexit 1\n`);
    chmodSync(hook, 0o755);
    execFileSync('git', ['-C', farProject, 'config', 'core.fsmonitor', hook]);
    const late = await move(house, s.uid, { ...to, acceptWarnings: true, accepted: states(now) });
    assert.ok(existsSync(join(farProject, 'three.txt')), 'it was stopped first');
    assert.deepEqual([late.status, late.json().code], [409, 'needs_confirmation'], late.body);
    assert.match(late.json().error, /wasn't moved.*2 uncommitted changes.*runs where it was/);
    await until(async () => { const w = await windowOf(hub, s.uid); return w?.harnessId === s.harnessId && !w.host && w; }, 20_000, 'runs here');
    assert.equal((await state(house.far)).history.some((h: any) => h.ref === s.uid), false);
    await say(hub, s.uid, 'Still here too');
    // Shown that, and agreed to, it goes.
    const out = await move(house, s.uid, { ...to, acceptWarnings: true, accepted: states(late.json().requirements) });
    assert.equal(out.status, 200, out.body);
  } finally {
    await house.close();
  }
});

/** The hub can't write down that a session is on the far host, from here on; a way to let it again. */
function unkept(house: House): () => void {
  const db = new DatabaseSync(join(house.hub.dir, 'state', 'ah', 'ah.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(`CREATE TRIGGER unkept BEFORE UPDATE ON Session WHEN NEW.hostId = '${house.farId}' BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
  return () => (db.exec('DROP TRIGGER unkept'), db.close());
}

test('a move that can’t be written down isn’t one: it runs on where it was, the only one', async () => {
  const house = await startHouse();
  try {
    const { hub, far, farId } = house;
    const s = await begin(house);
    await say(hub, s.uid, 'Still the only one');
    const to = { hostId: farId, cwd: house.farProject, acceptWarnings: true };
    const again = unkept(house);
    const out = await move(house, s.uid, to);
    again();
    assert.ok(out.status >= 400, out.body);
    assert.match(out.json().error, /wasn't moved.*runs where it was/, out.body);
    const w = await until(async () => { const x = await windowOf(hub, s.uid); return x?.harnessId === s.harnessId && !x.host && x; }, 20_000, 'here');
    assert.equal(w.harnessId, s.harnessId);
    assert.ok(existsSync(transcriptFile(hub, s.harnessId)!), 'its conversation is where it runs');
    assert.equal(transcriptFile(far, s.harnessId), null, 'and nowhere else');
    // What's known after a restart is the same, and it still can be moved.
    await house.restartHub();
    await until(async () => (await state(house.hub)).executionHosts.find((h: any) => h.id === farId).online, 20_000, 'back');
    await until(async () => { const x = await windowOf(house.hub, s.uid); return x && !x.host && x.harnessId; }, 20_000, 'still here');
    const moved = await until(async () => { const r = await move(house, s.uid, to); return r.json().code !== 'session_busy' && r; }, 20_000, 'at rest');
    assert.equal(moved.status, 200, moved.body);
  } finally {
    await house.close();
  }
});

test('a hub stopped right after a move puts its own copy away when it’s back', async () => {
  const house = await startHouse();
  try {
    const { hub, farId } = house;
    const s = await begin(house);
    await say(hub, s.uid, 'On the far one now');
    const copy = transcriptFile(hub, s.harnessId)!;
    // As one stopped before it got to it: the copy can't be put away yet.
    const kept = join(hub.dir, 'state', 'ah', 'moved');
    writeFileSync(kept, '');
    const out = await move(house, s.uid, { hostId: farId, cwd: house.farProject, acceptWarnings: true });
    assert.equal(out.status, 200, out.body);
    assert.ok(existsSync(copy));
    unlinkSync(kept);
    await house.restartHub();
    await until(() => !existsSync(copy) && readdirSync(kept).some((f) => f.includes(s.harnessId)), 20_000, 'put away');
    assert.equal((await record(house, s.uid)).host.id, farId);
  } finally {
    await house.close();
  }
});

// Both reported in review (2026-12-20): the copy stayed, resumable, and every later move there was refused
// for it; and a message asked for again after the move was typed in a second time.
test('cut off while it’s put there, it’s gone again and can move later; a message it had isn’t typed twice', async () => {
  const house = await startHouse();
  try {
    const { hub, far, farId } = house;
    const s = await begin(house);
    const db = new DatabaseSync(join(far.dir, 'state', 'ah', 'ah.db'));
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec(`CREATE TRIGGER cut BEFORE UPDATE ON Migration WHEN NEW.state = 'committed' BEGIN SELECT RAISE(ABORT, 'cut off'); END`);
    const send = () => http(hub, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'Only once please', id: 'named-message-1' } });
    assert.equal((await send()).status, 200);
    await until(async () => (await feedOf(house, s.uid)).includes('Got: Only once please'), 15_000, 'answered');
    const to = { hostId: farId, cwd: house.farProject, acceptWarnings: true };
    const go = () => until(async () => { const r = await move(house, s.uid, to); return r.json().code !== 'session_busy' && r; }, 20_000, 'at rest');
    const cut = await go();
    assert.match(cut.json().error, /wasn't moved.*runs where it was/, cut.body);
    assert.equal(transcriptFile(far, s.harnessId), null, 'what was put there is gone');
    db.exec('DROP TRIGGER cut');
    db.close();
    await until(async () => (await windowOf(hub, s.uid))?.harnessId === s.harnessId, 20_000, 'up again');
    const moved = await go();
    assert.deepEqual([moved.status, moved.json().resumed], [200, true], moved.body);

    await until(async () => { const w = await windowOf(hub, s.uid); return w?.host?.id === farId && w.harnessId; }, 20_000, 'up there');
    const again = await send();
    assert.deepEqual([again.status, again.json().outcome], [200, 'delivered'], again.body);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal((await feedOf(house, s.uid)).split('Got: Only once please').length, 2);
  } finally {
    await house.close();
  }
});

/** The hub's own row of a session. */
function row(house: House, uid: string) {
  const db = new DatabaseSync(join(house.hub.dir, 'state', 'ah', 'ah.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  const r = db.prepare('SELECT lifecycle, metaJson FROM Session WHERE uid = ?').get(uid) as { lifecycle: string; metaJson: string };
  return { db, lifecycle: r.lifecycle, meta: JSON.parse(r.metaJson) };
}

/** Its move, up to where it has been stopped and hasn't gone anywhere yet: the other machine hears each thing two seconds late. */
async function stoppedFor(house: House, uid: string, to: Record<string, unknown>) {
  await until(async () => ['idle', 'attention'].includes((await windowOf(house.hub, uid))?.status), 25_000, 'at rest');
  house.wire.late(2000);
  // Just started again, it may still be winding up the last move, or not have reached the other machine yet: those say "not now".
  let refused = '';
  let halted = false;
  const go = async (): Promise<void> => {
    const r = await move(house, uid, { ...to, acceptWarnings: true });
    if (halted) return;
    if (!['session_moving', 'host_unavailable', 'session_busy'].includes(r.json().code)) return void (refused = `${r.status} ${r.body}`);
    await sleep(250);
    if (!halted) return go();
  };
  void go().catch(() => {}); // cut off on its way: what this is for
  await until(() => {
    const r = row(house, uid);
    r.db.close();
    halted = r.lifecycle === 'ended' && !!r.meta['ah.halted'];
    if (!halted) assert.equal(refused, '', 'it goes');
    return halted;
  }, 40_000, 'stopped for it');
}

test('ah stopped while a session is on its way: started again where it was, or its person is asked when that was long ago', async () => {
  const house = await startHouse();
  try {
    const { farId } = house;
    const s = await begin(house);
    await say(house.hub, s.uid, 'Still here');
    const to = { hostId: farId, cwd: house.farProject };
    const cut = async (age: number) => {
      await stoppedFor(house, s.uid, to);
      house.hub.proc.kill('SIGKILL');
      await until(() => house.hub.proc.exitCode !== null || house.hub.proc.signalCode !== null, 5000, 'gone');
      const r = row(house, s.uid);
      r.db.prepare('UPDATE Session SET metaJson = ? WHERE uid = ?').run(JSON.stringify({ ...r.meta, 'ah.halted': { at: r.meta['ah.halted'].at - age } }), s.uid);
      r.db.close();
      house.wire.late(0);
      await house.restartHub();
    };
    await cut(0);
    const back = await until(async () => { const w = await windowOf(house.hub, s.uid); return w?.harnessId === s.harnessId && !w.host && w; }, 25_000, 'runs again');
    assert.equal(back.cwd, s.cwd);
    assert.equal(row(house, s.uid).meta['ah.halted'], undefined);

    await cut(3 * 86_400);
    const list = async () => (await http(house.hub, 'GET', '/api/interruptions')).json().interruptions;
    const said = await until(async () => (await list())[0], 25_000, 'its person is told');
    assert.deepEqual([said.uid, said.midTurn, (await list()).length], [s.uid, false, 1]);
    await sleep(3000);
    assert.equal(await windowOf(house.hub, s.uid), undefined, 'and it isn’t started unasked');
    const r = await http(house.hub, 'POST', '/api/interruptions/restore', { body: { uids: [s.uid] } });
    assert.equal(r.status, 200, r.body);
    await until(async () => (await windowOf(house.hub, s.uid))?.harnessId === s.harnessId, 20_000, 'restored');
    assert.equal((await list()).length, 0);
  } finally {
    await house.close();
  }
});

test('its own machine goes away while it’s on its way here: started when that’s back, unless its person deleted it', async () => {
  const house = await startHouse();
  try {
    const { hub, farId } = house;
    const s = await begin(house);
    await say(hub, s.uid, 'Going there first');
    const there = await move(house, s.uid, { hostId: farId, cwd: house.farProject, acceptWarnings: true });
    assert.equal(there.status, 200, there.body);
    const up = () => until(async () => { const w = await windowOf(hub, s.uid); return w?.host?.id === farId && w.harnessId === s.harnessId && w; }, 25_000, 'runs there');
    await up();
    const runs = () => { try { return house.far.tmux('list-windows', '-a', '-F', '#{window_name}').trim().split('\n').filter(Boolean).length; } catch { return 0; } };
    const were = runs();
    const lose = async () => {
      const home = { hostId: await hubId(house), cwd: house.project };
      await stoppedFor(house, s.uid, home);
      house.far.proc.kill('SIGKILL');
      house.wire.late(0);
      await until(async () => !(await state(hub)).executionHosts.find((h: any) => h.id === farId).online, 25_000, 'away');
    };
    await lose();
    await house.restartFar();
    await up();
    assert.equal(runs(), were, 'once');

    await lose();
    await until(async () => (await http(hub, 'DELETE', `/api/sessions/${s.uid}`)).status === 200, 25_000, 'deleted');
    await house.restartFar();
    await until(async () => (await state(hub)).executionHosts.find((h: any) => h.id === farId).online, 25_000, 'back');
    await sleep(4000);
    assert.equal(await windowOf(hub, s.uid), undefined);
    assert.equal(runs(), were - 1, 'nothing starts what its person deleted');
  } finally {
    await house.close();
  }
});

test('what its person did with it meanwhile settles it: continued, forked or its Space removed, it isn’t started; left alone, it is', async () => {
  const house = await startHouse();
  try {
    const { hub } = house;
    await http(hub, 'POST', '/api/spaces', { body: { name: 'Alpha' } });
    const [continued, forked, removed, alone] = await Promise.all([{}, {}, { space: 'Alpha' }, {}].map((o, i) => begin(house, { label: `s${i}`, ...o })));
    const all = [continued, forked, removed, alone];
    for (const s of all) await say(hub, s.uid, `Said to ${s.label}`);
    const at = Math.floor(Date.now() / 1000);
    for (const s of all) assert.equal((await http(hub, 'DELETE', `/api/windows/${encodeURIComponent(s.id)}`)).status, 200);
    await until(async () => { const { windows } = await state(hub); return !windows.some((w: any) => all.some((s) => s.uid === w.uid)); }, 20_000, 'ended');
    const cont = await http(hub, 'POST', `/api/portable/conversations/${continued.uid}/continue`, { body: { to: 'codex' } });
    assert.ok(cont.status < 300, cont.body);
    const fork = await http(hub, 'POST', `/api/sessions/${forked.uid}/fork`, { body: {} });
    assert.equal(fork.status, 201, fork.body);
    const space = await http(hub, 'POST', '/api/spaces/remove', { body: { name: 'Alpha' } });
    assert.equal(space.status, 200, space.body);
    await until(async () => (await state(hub)).windows.some((w: any) => w.continued?.fromUid === continued.uid), 25_000, 'continued');
    await hub.stop();
    for (const s of all) {
      const r = row(house, s.uid);
      r.db.prepare('UPDATE Session SET metaJson = ? WHERE uid = ?').run(JSON.stringify({ ...r.meta, 'ah.halted': { at } }), s.uid);
      r.db.close();
    }
    await house.restartHub();
    await until(async () => (await windowOf(house.hub, alone.uid))?.harnessId === alone.harnessId, 25_000, 'left alone: runs again');
    await sleep(3000);
    for (const s of [continued, forked, removed]) {
      assert.equal(await windowOf(house.hub, s.uid), undefined, `${s.label} stays ended`);
      assert.equal(row(house, s.uid).meta['ah.halted'], undefined);
    }
    assert.equal((await http(house.hub, 'GET', '/api/interruptions')).json().interruptions.length, 0);
  } finally {
    await house.close();
  }
});

for (const from of ['the hub', 'a joined host'])
  test(`at its limit with "Keep going" on, a session that moves from ${from} goes on after the reset where it runs now, once, and not where it was`, async () => {
    const recovery = { auto: false, backoffSeconds: 1, jitterSeconds: 0, maxAttempts: 3 };
    const house = await startHouse({ config: { recovery } });
    try {
      const { hub, farId, farProject } = house;
      const [there, here] = [{ hostId: farId, cwd: farProject }, { hostId: await hubId(house), cwd: house.project }];
      const s = await begin(house, from === 'the hub' ? {} : { placement: { hostId: farId }, cwd: farProject });
      assert.equal((await windowOf(hub, s.uid)).host?.id ?? here.hostId, (from === 'the hub' ? here : there).hostId, 'where it starts');
      const to = from === 'the hub' ? there : here;
      assert.equal((await http(hub, 'POST', `/api/sessions/${s.uid}/recovery`, { body: { auto: true } })).status, 200);
      await http(hub, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'RATELIMIT 45' } });
      const rec = await until(async () => { const r = (await windowOf(hub, s.uid))?.recovery; return r?.state === 'scheduled' && r; }, 15_000, 'at its limit');
      const moved = await until(async () => { const r = await move(house, s.uid, { ...to, acceptWarnings: true }); return r.json().code !== 'session_busy' && r; }, 20_000, 'at rest');
      assert.equal(moved.status, 200, moved.body);
      const runs = async () => { const w = await windowOf(hub, s.uid); return w && (w.host?.id ?? here.hostId) === to.hostId && w; };
      const again = await until(async () => (await runs())?.recovery, 20_000, 'its limit, known there');
      assert.deepEqual([again.state, again.auto, again.resetsAt], ['scheduled', true, rec.resetsAt]);
      const times = async () => (await feedOf(house, s.uid)).split('Got: Continue where you left off.').length - 1;
      await until(async () => (await times()) > 0, Math.max(0, again.nextAttemptAt * 1000 - Date.now()) + 30_000, 'gone on there');
      await new Promise((r) => setTimeout(r, 5000));
      assert.equal(await times(), 1);
      assert.ok(await runs(), 'still there');
      const left = from === 'the hub' ? hub : house.far;
      assert.ok(!(await http(left, 'GET', '/api/recovery')).json().recoveries.some((r: any) => r.uid === s.uid), 'nothing planned where it was');
    } finally {
      await house.close();
    }
  });
