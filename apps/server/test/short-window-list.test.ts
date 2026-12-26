// tmux's window list sometimes comes back short: the end of a line, or of everything, is
// missing (seen on a Mac, tmux 3.8a, 2026-12-23; why isn't known). ah took a window whose uid
// was cut off for a new one: it wrote a new uid over the real one and ended the session, whose
// conversation and queue were then gone from the page. Here the stand-in tmux cuts the list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAh, cleanup, http, sleep, until } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/agent.js', import.meta.url));

/** A tmux whose window list leaves out the bytes from `from` to `to` while the file `cut` says so (with `half`, every other time). */
function shortTmux() {
  const bin = mkdtempSync(join(tmpdir(), 'ah-short-'));
  const real = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
  writeFileSync(
    join(bin, 'tmux'),
    `#!/bin/sh
case " $* " in *" list-windows "*) ;; *) exec '${real}' "$@" ;; esac
all='${bin}'/all.$$
printf '%s' "$*" > '${bin}/asked'
'${real}' "$@" > "$all" || { rc=$?; rm -f "$all"; exit $rc; }
if [ -e '${bin}/half' ] && rm '${bin}/skip' 2>/dev/null; then
  cat "$all"
elif read -r from to 2>/dev/null < '${bin}/cut'; then
  [ ! -e '${bin}/half' ] || : > '${bin}/skip'
  echo cut >> '${bin}/log'
  head -c "$from" "$all"
  [ -z "$to" ] || tail -c "+$((to + 1))" "$all"
else
  cat "$all"
fi
mv "$all" '${bin}/whole'
`,
  );
  chmodSync(join(bin, 'tmux'), 0o755);
  const cuts = () => { try { return readFileSync(join(bin, 'log'), 'utf8').split('\n').length - 1; } catch { return 0; } };
  return {
    bin,
    /** The last list, whole. */
    whole: () => readFileSync(join(bin, 'whole')),
    /** What parts the fields, from the list ah asked for. */
    sep: () => /#\{session_name\}(.+?)#\{session_id\}/.exec(readFileSync(join(bin, 'asked'), 'utf8'))![1],
    cuts,
    cut(from: number, to?: number) {
      writeFileSync(join(bin, 'cut.new'), `${from} ${to ?? ''}\n`);
      renameSync(join(bin, 'cut.new'), join(bin, 'cut'));
    },
    mend: () => rmSync(join(bin, 'cut'), { force: true }),
  };
}

test('a window list cut short changes nothing: same uid, conversation and queue', { timeout: 90_000 }, async () => {
  const short = shortTmux();
  const path = process.env.PATH;
  process.env.PATH = `${short.bin}:${path}`;
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'test-agent', name: 'Test agent', command: `exec ${process.execPath} ${fixture}`, match: '^node$' }],
  }).finally(() => (process.env.PATH = path));
  try {
    const state = async () => (await http(ah, 'GET', '/api/state')).json();
    const open = async () => {
      const r = await http(ah, 'POST', '/api/windows', { body: { preset: 'test-agent', cwd: `${ah.dir}/files` } });
      assert.equal(r.status, 201, r.body);
      return r.json() as { id: string; uid: string };
    };
    const a = await open();
    const b = await open();
    await until(async () => (await state()).windows.filter((w: any) => w.agent === 'test-agent' && ['idle', 'attention'].includes(w.status)).length === 2, 20_000, 'both agents at rest');
    // What an agent's hooks leave on its window: its conversation, and a turn that runs on.
    for (const [i, w] of [a, b].entries()) {
      ah.tmux(
        'set-option', '-w', '-t', w.id, '@ah-harness', 'test-agent',
        ';', 'set-option', '-w', '-t', w.id, '@ah-harness-id', `conversation-${i}`,
        ';', 'set-option', '-w', '-t', w.id, '@ah-state', 'working',
        ';', 'set-option', '-w', '-t', w.id, '@ah-state-at', String(Math.floor(Date.now() / 1000)),
        ';', 'rename-window', '-t', w.id, `Séance ${i}`,
      );
    }
    await until(async () => (await state()).windows.filter((w: any) => w.status === 'busy' && /^conversation-/.test(w.harnessId ?? '')).length === 2, 10_000, 'both at work in their conversations');
    assert.equal((await http(ah, 'POST', `/api/sessions/${a.uid}/send`, { body: { text: 'later', queue: true } })).json().outcome, 'queued');

    // The host's own first window, then the two agents'.
    const first = (await state()).windows[0];
    const same = async (when: string) => {
      const s = await state();
      assert.deepEqual(s.windows.map((w: any) => [w.id, w.uid, w.harnessId]), [[first.id, first.uid, null], [a.id, a.uid, 'conversation-0'], [b.id, b.uid, 'conversation-1']], when);
      assert.deepEqual(s.history, [], `${when}: nothing ended`);
      assert.deepEqual((await http(ah, 'GET', `/api/sessions/${a.uid}/queue`)).json().map((q: any) => q.text), ['later'], when);
      for (const w of [a, b]) assert.equal(ah.tmux('show-options', '-wv', '-t', w.id, '@ah-uid').trim(), w.uid, `${when}: its window says so too`);
    };
    await same('before');

    const list = short.whole();
    // The first agent's row, where each of its fields starts, and the middle of the é in its name.
    const row = list.indexOf(10) + 1;
    const end = list.indexOf(10, row);
    const sep = short.sep();
    const starts = [row];
    for (let i; (i = list.indexOf(sep, starts.at(-1))) >= 0 && i < end; ) starts.push(i + sep.length);
    assert.ok(starts.length >= 25, `the row has its fields (${starts.length})`);
    const letter = list.indexOf(Buffer.from('é')) + 1;
    assert.ok(letter > row && letter < end, 'its name has a letter of two bytes');
    const at: [string, number, number?][] = [
      // The rest of its row is missing, the next one is whole. (server/tmux.test.ts tries every byte.)
      ['its row ends inside a letter', letter, end],
      ['its row ends before its uid', starts[16] - sep.length, end],
      ['its row ends before its conversation', starts[20] - sep.length, end],
      // Everything from there on is missing.
      ['all ends with its row', end],
      // Only whole rows: the next agent's is missing.
      ['all ends between two rows', end + 1],
    ];
    for (const [what, from, to] of at) {
      const before = short.cuts();
      // Its turn goes on, so what's queued stays queued.
      ah.tmux('set-option', '-w', '-t', a.id, '@ah-state-at', String(Math.floor(Date.now() / 1000)));
      short.cut(from, to);
      // One pass at least that read it short, and read it again.
      await until(() => short.cuts() >= before + 3, 20_000, `${what}: read`);
      short.mend();
      // …and one that read it whole since.
      await sleep(50);
      rmSync(join(short.bin, 'whole'), { force: true });
      await until(() => { try { return short.whole().length > 0; } catch { return false; } }, 20_000, `${what}: read whole again`);
      await same(what);
    }
    // Short every other time: the second look is whole, so what's new still shows.
    writeFileSync(join(short.bin, 'half'), '');
    short.cut(starts[16] - sep.length, end);
    ah.tmux('rename-window', '-t', b.id, 'Séance 2');
    await until(async () => (await state()).windows[2]?.title === 'Séance 2' || (await state()).windows[2]?.name === 'Séance 2', 10_000, 'the new name, from the second look');
    short.mend();
    await same('short every other time');
  } finally {
    short.mend();
    await cleanup(ah);
  }
});

test("a window whose folder has a name like a list's own marks is read like any other, and so are the rest", { timeout: 60_000 }, async () => {
  const ah = await startAh({ auth: { mode: 'off' } });
  try {
    const state = async () => (await http(ah, 'GET', '/api/state')).json();
    const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'shell', cwd: `${ah.dir}/files` } });
    assert.equal(made.status, 201, made.body);
    const before = (await state()).windows.map((w: any) => w.uid);
    const names = ['a\x1fb', 'a\x1e\nb', 'a\\037b\\036'];
    for (const [i, name] of names.entries()) {
      const dir = join(ah.dir, 'files', name);
      mkdirSync(dir);
      ah.tmux('new-session', '-d', '-s', `odd-${i}`, '-c', dir);
    }
    await until(async () => (await state()).windows.length === before.length + names.length, 15_000, 'the odd windows beside the others');
    const windows = (await state()).windows;
    assert.ok(before.every((uid: string) => windows.some((w: any) => w.uid === uid)));
    // Read again and again, each keeps the uid it got.
    const uids = windows.map((w: any) => w.uid).sort();
    for (let i = 0; i < names.length; i++) await until(() => ah.tmux('show-options', '-wqv', '-t', `odd-${i}`, '@ah-uid').trim(), 10_000, 'its uid on the window');
    await sleep(3000);
    const s = await state();
    assert.deepEqual(s.windows.map((w: any) => w.uid).sort(), uids);
    assert.deepEqual(s.history, [], 'nothing ended');
  } finally {
    await cleanup(ah);
  }
});

test("a running session's window that lost its uid gets the same one again", { timeout: 60_000 }, async () => {
  const ah = await startAh({ auth: { mode: 'off' } });
  try {
    const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'shell', cwd: `${ah.dir}/files` } });
    assert.equal(made.status, 201, made.body);
    const { id, uid } = made.json();
    const uids = async () => (await http(ah, 'GET', '/api/state')).json().windows.map((w: any) => w.uid);
    const before = await uids();
    const uidOf = () => ah.tmux('show-options', '-wqv', '-t', id, '@ah-uid').trim();
    // Also when its time went with it: this tmux server never gives a window's id to another.
    for (const lost of [['@ah-uid'], ['@ah-uid', '@ah-created']]) {
      for (const o of lost) ah.tmux('set-option', '-wu', '-t', id, o);
      assert.equal(await until(uidOf, 10_000, 'a uid on the window again'), uid);
    }
    assert.deepEqual(await uids(), before);
    assert.deepEqual((await http(ah, 'GET', '/api/state')).json().history, [], 'nothing ended');
    // One that never had any still gets its own.
    ah.tmux('new-session', '-d', '-s', 'by-hand');
    await until(async () => (await uids()).length === before.length + 1, 10_000, 'the window made by hand');
    assert.equal(new Set(await uids()).size, before.length + 1);
  } finally {
    await cleanup(ah);
  }
});

test('an answer given while tmux cuts the list short is told to try again, and nothing is typed', { timeout: 60_000 }, async () => {
  const short = shortTmux();
  const path = process.env.PATH;
  const file = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
  const log = join(short.bin, 'keys');
  const command = `exec ${process.execPath} ${file('./fixtures/drawn-dialog.js')} ${log} ${file('../server/fixtures/permission/claude-2.1.358-subagent-100x45.txt')}`;
  process.env.PATH = `${short.bin}:${path}`;
  const ah = await startAh({ auth: { mode: 'off' }, presets: [{ id: 'claude', name: 'Claude', command, match: '^node$', approveKeys: ['Enter'], denyKeys: ['Escape'] }] }).finally(() => (process.env.PATH = path));
  const typed = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('KEY:')) : []);
  try {
    const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } });
    assert.equal(made.status, 201, made.body);
    const { id, uid } = made.json();
    ah.tmux('resize-window', '-t', id, '-x', '100', '-y', '45');
    const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
    await until(async () => (await window())?.agent === 'claude', 15_000, 'its agent');
    const [socket, pid, pane] = ah.tmux('display-message', '-p', '-t', id, '#{socket_path} #{pid} #{pane_id}').trim().split(' ');
    const told = spawnSync(process.execPath, [file('../bin/ah-hook.js'), 'claude'], {
      input: JSON.stringify({ session_id: 'c1', cwd: '/home/me/code/billing', hook_event_name: 'Notification', message: 'Claude needs your permission', notification_type: 'permission_prompt' }),
      env: { ...process.env, TMUX: `${socket},${pid},0`, TMUX_PANE: pane },
      encoding: 'utf8',
    });
    assert.equal(told.status, 0, told.stderr);
    const asks = await until(async () => { const w = await window(); return w?.status === 'waiting' && w.askId ? w : null; }, 15_000, 'its request');

    // Every list is short, the second look at it too.
    short.cut(10);
    const before = short.cuts();
    const said = [];
    for (const [route, body] of [['answer', { answer: 'approve', prompt: asks.askId }], ['answer', { answer: 'deny' }], ['choose', { key: '1', prompt: asks.askId }]] as const) {
      const r = await http(ah, 'POST', `/api/sessions/${uid}/${route}`, { body });
      said.push([route, r.status, r.json()]);
    }
    assert.ok(short.cuts() >= before + 2, 'the lists were short');
    const again = { error: "its screen couldn't be read just now and nothing was typed: try again", code: 'look_again' };
    assert.deepEqual(said, [['answer', 503, again], ['answer', 503, again], ['choose', 503, again]]);
    assert.deepEqual(typed(), [], 'nothing typed');
    assert.match(ah.log(), /tmux could not be read: tmux's window list came back cut short, twice/, 'the log says why');

    short.mend();
    const yes = await http(ah, 'POST', `/api/sessions/${uid}/answer`, { body: { answer: 'approve', prompt: asks.askId } });
    assert.equal(yes.status, 200, yes.body);
    await until(() => typed().length === 1, 5000, 'the same answer, typed once');
  } finally {
    short.mend();
    await cleanup(ah);
  }
});
