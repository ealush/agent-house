// A page being resized (a window's edge, a keyboard coming), typed into and scrolled while its
// terminal ends: the host goes on. It exited, and every page lost it at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { cleanup, http, startAh, until, type Ah } from './helpers.ts';
import { startHouse, windowOf } from './hosts-bed.ts';

const ends = ['its viewer is closed', 'its session is closed', 'its program exits'] as const;

/** Opens a window's terminal at `at` and talks to it without a pause while it ends on `on`, going on `late` ms before it hears. */
async function talkThroughItsEnd(at: Ah, id: string, on: Ah, there: string, how: (typeof ends)[number], late: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${at.port}/ws/${encodeURIComponent(id)}?cols=80&rows=24`, { origin: `http://127.0.0.1:${at.port}`, headers: { host: `127.0.0.1:${at.port}` } });
  const closed = once(ws, 'close');
  ws.on('error', () => {});
  await once(ws, 'message');
  let n = 0;
  const tell = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ t: 'r', c: 80, r: 24 + (n++ % 5) }));
    if (n % 4 === 0) ws.send(JSON.stringify({ t: 'i', d: 'x' }));
    if (n % 9 === 0) ws.send(JSON.stringify({ t: 's', n: n % 2 ? 3 : -3, c: 5, r: 5 }));
  }, 3);
  try {
    await until(() => n > 20, 5000, 'the page is talking');
    const viewer = on.tmux('list-clients', '-F', '#{session_name} #{window_id}').split('\n').find((l) => l.endsWith(` ${there}`))!.split(' ')[0];
    const socket = (ws as unknown as { _socket: { pause: () => void; resume: () => void } })._socket;
    if (late) socket.pause();
    if (how === 'its viewer is closed') on.tmux('kill-session', '-t', `=${viewer}`);
    if (how === 'its session is closed') on.tmux('kill-window', '-t', there);
    if (how === 'its program exits') on.tmux('respawn-window', '-k', '-t', there, 'true');
    if (late) setTimeout(() => socket.resume(), late);
    const [code, reason] = await closed;
    // Only this terminal ended, or its window did: a page asks again for the one, not for the other.
    assert.equal(`${code} ${reason}`, how === 'its viewer is closed' ? '1000 detached' : '4404 window not found', how);
  } finally {
    clearInterval(tell);
    ws.terminate();
  }
  for (const ah of new Set([at, on])) {
    assert.equal(ah.proc.exitCode, null, `${how}: the host runs on`);
    assert.equal((await http(ah, 'GET', '/api/state')).status, 200, `${how}: it answers`);
  }
}

for (const late of [0, 60]) test(`a terminal ends and the page, ${late ? `${late} ms late` : 'told at once'}, still says sizes, words and scrolls`, { timeout: 60_000 }, async () => {
  const ah = await startAh({ auth: { mode: 'off' } });
  try {
    ah.tmux('new-session', '-d', '-s', 'keep', '-n', 'keep');
    for (const [i, how] of ends.entries()) {
      ah.tmux('new-session', '-d', '-s', `s${i}`, '-n', `orbit${i}`, 'cat');
      const id = await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { name: string }) => w.name === `orbit${i}`)?.id as string | undefined, 15_000, 'the window is listed');
      await talkThroughItsEnd(ah, id, ah, id, how, late);
    }
  } finally {
    await cleanup(ah);
  }
});

test('the same for a terminal on another machine of the House: neither host exits', { timeout: 90_000 }, async () => {
  const house = await startHouse();
  try {
    const { hub, far } = house;
    const made = await http(hub, 'POST', '/api/windows', { body: { preset: 'shell', cwd: house.farProject, placement: { hostId: house.farId } } });
    assert.equal(made.status, 201, made.body);
    const { uid } = made.json();
    const id = (await until(() => windowOf(hub, uid), 20_000, 'listed on the hub')).id as string;
    const there = far.tmux('list-windows', '-a', '-F', '#{@ah-uid} #{window_id}').split('\n').find((l) => l.startsWith(`${uid} `))!.split(' ')[1];
    await talkThroughItsEnd(hub, id, far, there, 'its viewer is closed', 0);
  } finally {
    await house.close();
  }
});
