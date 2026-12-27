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

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A page on a window: what it was told at the end, and what it says. */
async function open(ah: Ah, id: string, cols = 61, rows = 19) {
  const ws = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${encodeURIComponent(id)}?cols=${cols}&rows=${rows}`, { origin: `http://127.0.0.1:${ah.port}`, headers: { host: `127.0.0.1:${ah.port}` } });
  let end: string | null = null;
  ws.on('error', () => {});
  ws.on('close', (code, reason) => (end = `${code} ${reason}`));
  await once(ws, 'message');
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

test('a window you went to with tmux’s own keys is yours to type in, until that one closes', { timeout: 60_000 }, async () => {
  const ah = await startBed();
  try {
    const first = await session(ah, ah, { cwd: ah.project });
    const next = await session(ah, ah, { cwd: ah.project });
    const third = await session(ah, ah, { cwd: ah.project });
    const page = await open(ah, first.id);
    const on = () => ah.tmux('list-clients', '-F', '#{session_name} #{window_id}').split('\n').find((l) => l.startsWith('ah-v-'))?.split(' ')[1];
    page.type('\x02n');
    await until(() => on() === next.there, 5000, 'prefix n goes on to the next window');
    page.type('echo typed-$((40+2))\r');
    await until(() => /typed-42/.test(ah.tmux('capture-pane', '-p', '-t', next.there)), 5000, 'which takes what is typed');
    // The one it was opened on closes: it isn't on that any more.
    ah.tmux('kill-window', '-t', first.there);
    await pause(300);
    assert.deepEqual([page.end(), on()], [null, next.there]);
    ah.tmux('kill-window', '-t', next.there);
    await until(() => page.end(), 5000, 'the page hears of it');
    page.type('Z');
    await pause(150);
    assert.doesNotMatch(ah.tmux('capture-pane', '-p', '-t', third.there), /Z/);
    page.close();
  } finally {
    await cleanup(ah);
  }
});

test('a tmux that doesn’t know the hook still opens the terminal, on its own window', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-old-tmux-'));
  const real = execFileSync('sh', ['-c', 'command -v tmux']).toString().trim();
  writeFileSync(join(dir, 'tmux'), `#!/bin/sh\nfor a; do shift; [ "$a" = session-window-changed ] && a=no-such-hook && echo asked >> '${dir}/asked'; set -- "$@" "$a"; done\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const ah = await startBed({}, { PATH: `${dir}:${process.env.PATH}` });
  try {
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
  } finally {
    await cleanup(ah);
    rmSync(dir, { recursive: true, force: true });
  }
});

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
