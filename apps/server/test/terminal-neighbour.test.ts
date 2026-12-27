// A session's window closes while a page has its terminal open. Every session's window is in one
// tmux session, so tmux moved the page on to the next one: what was typed for the closed session
// ran in another's shell, or answered another agent's Yes or No, and that one got the page's size.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { cleanup, http, until, type Ah } from './helpers.ts';
import { fakePresets, bedDir, startBed } from './fake-agents.ts';
import { startHouse, windowOf } from './hosts-bed.ts';
import { keepsLast } from '../server/terminal.ts';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A page on a window: what it was told at the end, and what it says. */
async function open(ah: Ah, id: string, cols = 61, rows = 19) {
  const ws = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${encodeURIComponent(id)}?cols=${cols}&rows=${rows}`, { origin: `http://127.0.0.1:${ah.port}`, headers: { host: `127.0.0.1:${ah.port}` } });
  let end: string | null = null;
  ws.on('error', () => {});
  ws.on('close', (code, reason) => (end = `${code} ${reason}`));
  await Promise.race([once(ws, 'message'), once(ws, 'close')]);
  const say = (m: unknown) => void (ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m)));
  return { type: (d: string) => say({ t: 'i', d }), size: (c: number, r: number) => say({ t: 'r', c, r }), scroll: (n: number) => say({ t: 's', n, c: 5, r: 5 }), end: () => end, close: () => ws.terminate() };
}

/** A session started on `ah` (or on `placement`'s machine), and its window's number where it runs. */
async function session(ah: Ah, on: Ah, body: Record<string, unknown>): Promise<{ uid: string; id: string; there: string }> {
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'shell', ...body } });
  assert.equal(made.status, 201, made.body);
  const { uid } = made.json();
  const w = await until(() => windowOf(ah, uid), 20_000, 'it is listed');
  return { uid, id: w.id, there: on.tmux('list-windows', '-a', '-F', '#{@ah-uid} #{window_id}').split('\n').find((l) => l.startsWith(`${uid} `))!.split(' ')[1] };
}
/** Every other window's size: once each, however many sessions show it. */
const sizes = (ah: Ah, but: string) => [...new Set(ah.tmux('list-windows', '-a', '-F', '#{window_id} #{window_width}x#{window_height}').split('\n').filter((l) => l && !l.startsWith(`${but} `)))].sort();

/** Types a mark, sizes and scrolls every millisecond while the window closes; gives how often it typed. */
async function closeUnderIt(page: Awaited<ReturnType<typeof open>>, on: Ah, there: string): Promise<number> {
  let typed = 0;
  const say = () => {
    if (page.end()) return;
    page.type('Z');
    if (typed++ % 3 === 0) page.size(40 + (typed % 30), 12 + (typed % 9));
    if (typed % 10 === 0) page.scroll(4);
  };
  const tell = setInterval(say, 1);
  try {
    await pause(30);
    on.tmux('kill-window', '-t', there);
    await until(() => page.end(), 5000, 'the page hears of it').catch(() => {});
    await pause(100);
  } finally {
    clearInterval(tell);
  }
  return typed;
}

test('nothing said to a closed session reaches the one beside it, typed every millisecond as it closes', { timeout: 90_000 }, async () => {
  const ah = await startBed();
  try {
    const near = await session(ah, ah, { cwd: ah.project });
    for (let round = 0; round < 6; round++) {
      const gone = await session(ah, ah, { cwd: ah.project });
      const page = await open(ah, gone.id);
      const before = sizes(ah, gone.there);
      const typed = await closeUnderIt(page, ah, gone.there);
      assert.ok(typed > 10, 'it was typing');
      page.type('touch ran-elsewhere\r');
      await pause(150);
      assert.doesNotMatch(ah.tmux('capture-pane', '-p', '-S', '-200', '-t', near.there), /Z|ran-elsewhere/, 'the other session got none of it');
      assert.equal(existsSync(join(ah.project, 'ran-elsewhere')), false);
      assert.deepEqual(sizes(ah, gone.there), before, 'nor another size');
      assert.equal(page.end(), '4404 window not found', 'and the page knows the window is gone');
      page.close();
    }
  } finally {
    await cleanup(ah);
  }
});

test('an answer typed for a closed session never answers the agent beside it', { timeout: 60_000 }, async () => {
  const keys = mkdtempSync(join(tmpdir(), 'ah-keys-'));
  const picker = fileURLToPath(new URL('./fixtures/picker.js', import.meta.url));
  const { bin } = bedDir();
  const ah = await startBed({ presets: [...fakePresets(bin), { id: 'asker', name: 'Asker', command: `exec ${process.execPath} ${picker} permission ${keys}/keys.log`, match: '^node$', questions: 'claude', waitingPatterns: ['Do you want to proceed'], approveKeys: ['Enter'], denyKeys: ['Escape'] }] });
  try {
    const asks = await session(ah, ah, { preset: 'asker', cwd: ah.project });
    const waiting = async () => (await windowOf(ah, asks.uid))?.status === 'waiting';
    await until(waiting, 15_000, 'its request is up');
    const gone = await session(ah, ah, { cwd: ah.project });
    const page = await open(ah, gone.id);
    ah.tmux('kill-window', '-t', gone.there);
    for (let i = 0; i < 40; i++) {
      page.type(i % 2 ? '\r' : 'y');
      await pause(5);
    }
    await pause(300);
    assert.equal(existsSync(`${keys}/keys.log`) ? readFileSync(`${keys}/keys.log`, 'utf8') : '', '', 'no key reached it');
    assert.equal(await waiting(), true, 'it still waits for you');
    assert.equal(page.end(), '4404 window not found');
    page.close();
  } finally {
    await cleanup(ah);
    rmSync(keys, { recursive: true, force: true });
  }
});

/** The window each page is on, by tmux: none when its viewer ended. */
const viewed = (ah: Ah) => ah.tmux('list-clients', '-F', '#{session_name} #{window_id}').split('\n').find((l) => l.startsWith('ah-v-'))?.split(' ')[1];

/** Four sessions, a page on the first, gone on with prefix n as often as `times`. */
async function wentOn(times: number, act: (o: { ah: Ah; page: Awaited<ReturnType<typeof open>>; at: string[] }) => Promise<void>) {
  const ah = await startBed();
  try {
    const all = [];
    for (let i = 0; i < 4; i++) all.push(await session(ah, ah, { cwd: ah.project }));
    const at = all.map((s) => s.there);
    const page = await open(ah, all[0].id);
    for (let i = 1; i <= times; i++) {
      page.type('\x02n');
      await until(() => viewed(ah) === at[i], 5000, 'prefix n goes on to the next window');
    }
    page.type('echo typed-$((40+2))\r');
    await until(() => /typed-42/.test(ah.tmux('capture-pane', '-p', '-t', at[times])), 5000, 'which takes what is typed');
    await act({ ah, page, at });
    page.close();
  } finally {
    await cleanup(ah);
  }
}
/** The session a window is in, a page's own aside. */
const ownSession = (ah: Ah, id: string) => ah.tmux('list-windows', '-a', '-F', '#{session_name} #{window_id}').split('\n').find((l) => l.endsWith(` ${id}`) && !l.startsWith('ah-v-'))!.split(' ')[0];
/** Closes the window the page is on: nobody else gets what's typed on. */
async function closesHere(ah: Ah, page: Awaited<ReturnType<typeof open>>, here: string) {
  ah.tmux('kill-window', '-t', here);
  for (let i = 0; i < 30; i++) {
    page.type('Z');
    await pause(5);
  }
  await until(() => page.end(), 5000, 'the page hears of it');
  for (const id of new Set(ah.tmux('list-windows', '-a', '-F', '#{window_id}').split('\n').filter(Boolean))) assert.doesNotMatch(ah.tmux('capture-pane', '-p', '-t', id), /Z/, id);
}

test('gone on with tmux’s own keys, the window you’re on closes: nobody gets what you type', { timeout: 60_000 }, () =>
  wentOn(1, async ({ ah, page, at }) => closesHere(ah, page, at[1])));

test('gone on with tmux’s own keys, the window you came from closes: you stay, and go on', { timeout: 60_000 }, () =>
  wentOn(1, async ({ ah, page, at }) => {
    ah.tmux('kill-window', '-t', at[0]);
    await pause(300);
    page.type('\x02n');
    await until(() => viewed(ah) === at[2], 5000, 'on to the third');
    assert.equal(page.end(), null);
    await closesHere(ah, page, at[2]);
  }));

test('gone on twice: only the window you’re on counts', { timeout: 60_000 }, () =>
  wentOn(2, async ({ ah, page, at }) => {
    ah.tmux('kill-window', '-t', at[1]);
    await pause(300);
    assert.deepEqual([page.end(), viewed(ah)], [null, at[2]]);
    await closesHere(ah, page, at[2]);
  }));

test('a window moved to another place takes no other’s keys, and is asked for again', { timeout: 60_000 }, () =>
  wentOn(1, async ({ ah, page, at }) => {
    const own = ownSession(ah, at[1]);
    ah.tmux('move-window', '-d', '-s', `=${own}:${at[1]}`, '-t', `=${own}:50`);
    await until(() => page.end(), 5000, 'the page hears of it');
    assert.equal(page.end(), '1000 detached', 'the window is still there');
    page.type('Z');
    await pause(150);
    for (const id of at) assert.doesNotMatch(ah.tmux('capture-pane', '-p', '-t', id), /Z/, id);
  }));

test('the session that holds the windows is ended by hand: the page’s end never ends them too', { timeout: 60_000 }, () =>
  wentOn(0, async ({ ah, page, at }) => {
    ah.tmux('kill-session', '-t', `=${ownSession(ah, at[0])}`);
    await closesHere(ah, page, at[0]);
    const left = () => at.slice(1).every((id) => ah.tmux('list-windows', '-a', '-F', '#{window_id}').split('\n').includes(id));
    assert.ok(left(), 'the others are there');
    // Nor does the host, which ends what a crash left behind when it starts.
    await ah.restart({ tmux: false });
    assert.ok(left(), 'and after a restart');
  }));

test('the same when the page just leaves', { timeout: 60_000 }, async (t) => {
  const [, major, minor] = /(\d+)\.(\d+)/.exec(execFileSync('tmux', ['-V']).toString()) ?? [];
  if (Number(major) * 100 + Number(minor) < 304) return t.skip('tmux can’t keep them before 3.4');
  await wentOn(0, async ({ ah, page, at }) => {
    ah.tmux('kill-session', '-t', `=${ownSession(ah, at[0])}`);
    page.close();
    await until(() => !viewed(ah), 5000, 'nobody is on them');
    await pause(500);
    assert.deepEqual(ah.tmux('list-windows', '-a', '-F', '#{window_id}').split('\n').filter((id) => at.includes(id)), at);
  });
});

/** A host whose tmux is `script` (`"$@"` is what it's asked, `$real` the real one). */
async function withTmux(script: string, act: (ah: Awaited<ReturnType<typeof startBed>>, dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-tmux-'));
  const real = execFileSync('sh', ['-c', 'command -v tmux']).toString().trim();
  writeFileSync(join(dir, 'tmux'), `#!/bin/sh\nreal='${real}' dir='${dir}'\n${script}\nexec "$real" "$@"\n`, { mode: 0o755 });
  const ah = await startBed({}, { PATH: `${dir}:${process.env.PATH}` });
  try {
    await act(ah, dir);
  } finally {
    await cleanup(ah);
    rmSync(dir, { recursive: true, force: true });
  }
}
/** Ends what `$dir/ends` names just as a terminal is opened on it: after the host looked, before tmux makes the viewer. */
const ENDS_FIRST = 'case "$*" in *"new-session -t "*) [ -f "$dir/ends" ] && "$real" $(cat "$dir/ends") && mv "$dir/ends" "$dir/ended";; esac';
const sessions = (ah: Ah) => ah.tmux('list-sessions', '-F', '#{session_name}').split('\n').filter(Boolean).sort();

test('a session that ends as its terminal opens leaves no shell of ours behind', { timeout: 60_000 }, () =>
  withTmux(ENDS_FIRST, async (ah, dir) => {
    await session(ah, ah, { cwd: ah.project });
    const others = sessions(ah);
    ah.tmux('new-session', '-d', '-s', 'alone', 'cat');
    const id = ah.tmux('list-windows', '-t', '=alone', '-F', '#{window_id}').trim();
    writeFileSync(join(dir, 'ends'), 'kill-session -t =alone');
    const page = await open(ah, id);
    await until(() => existsSync(join(dir, 'ended')), 5000, 'it ended in between');
    await until(() => page.end(), 5000, 'the page hears of it');
    await pause(500);
    assert.deepEqual(sessions(ah), others);
    page.close();
  }));

for (const beside of [false, true])
  test(`a window that closes as its terminal opens, ${beside ? 'another page beside it' : 'nobody else there'}: no other session is touched`, { timeout: 60_000 }, () =>
    withTmux(ENDS_FIRST, async (ah, dir) => {
      const near = await session(ah, ah, { cwd: ah.project });
      const gone = await session(ah, ah, { cwd: ah.project });
      const own = ownSession(ah, gone.there);
      const pages = beside ? [await open(ah, near.id)] : [];
      await pause(300);
      const settings = () => sessions(ah).map((s) => [s, ah.tmux('show-options', '-t', `=${s}:`), ah.tmux('show-hooks', '-t', `=${s}:`)].join('\n'));
      const before = settings();
      writeFileSync(join(dir, 'ends'), `kill-window -t ${gone.there}`);
      const page = await open(ah, gone.id);
      await until(() => existsSync(join(dir, 'ended')), 5000, 'it closed in between');
      await until(() => page.end(), 5000, 'the page hears of it');
      page.close();
      await pause(500);
      const after = settings();
      // Pages come and go: ah's own session, with every window in it, stays.
      while (pages.length < 2) pages.push(await open(ah, near.id));
      await pause(300);
      pages[0].close();
      await pause(500);
      assert.ok(sessions(ah).includes(own), 'ah’s own session is there');
      assert.deepEqual(after, before);
      pages[1].close();
    }));

test('which tmux can keep the last windows is told by its numbers', async () => {
  const ah = await startBed();
  try {
    const knows = (v: string) => ah.tmux('display-message', '-p', keepsLast(v)).trim() === '1';
    const versions = ['2.9a', '3.0a', '3.3a', 'next-3.3', '3.4', '3.5a', '3.8', '3.10', '3.10b', 'next-3.9', 'next-3.10', '4.0', '10.1', 'openbsd-7.6'];
    assert.deepEqual(versions.filter(knows), ['3.4', '3.5a', '3.8', '3.10', '3.10b', 'next-3.9', 'next-3.10', '4.0', '10.1']);
  } finally {
    await cleanup(ah);
  }
});

test('a tmux that doesn’t know the hook still opens the terminal, on its own window', { timeout: 60_000 }, () =>
  withTmux('for a; do shift; [ "$a" = session-window-changed ] && a=no-such-hook && echo asked >> "$dir/asked"; set -- "$@" "$a"; done', async (ah, dir) => {
    const near = await session(ah, ah, { cwd: ah.project });
    const own = await session(ah, ah, { cwd: ah.project });
    const page = await open(ah, own.id);
    await until(() => existsSync(join(dir, 'asked')), 5000, 'the hook was asked for');
    await pause(300);
    page.type('echo typed-$((40+2))\r');
    await until(() => /typed-42/.test(ah.tmux('capture-pane', '-p', '-t', own.there)), 5000, 'it takes what is typed');
    assert.doesNotMatch(ah.tmux('capture-pane', '-p', '-t', near.there), /typed/);
    assert.equal(page.end(), null);
    page.close();
  }));

test('the same for a session on another machine of the House', { timeout: 90_000 }, async () => {
  const house = await startHouse();
  try {
    const { hub, far } = house;
    const there = { cwd: house.farProject, placement: { hostId: house.farId } };
    const near = await session(hub, far, there);
    const gone = await session(hub, far, there);
    const page = await open(hub, gone.id);
    const before = sizes(far, gone.there);
    assert.ok((await closeUnderIt(page, far, gone.there)) > 10);
    assert.doesNotMatch(far.tmux('capture-pane', '-p', '-S', '-200', '-t', near.there), /Z/);
    assert.deepEqual(sizes(far, gone.there), before);
    assert.equal(page.end(), '4404 window not found');
    page.close();
  } finally {
    await house.close();
  }
});
