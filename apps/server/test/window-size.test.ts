// A window is as wide as whoever last had its terminal open. A phone's leaves it at 49 columns, where an agent
// draws half of what it asks: with nobody's terminal on it any more, it gets the size it had back.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { cleanup, http, sleep, startAh, until, type Ah } from './helpers.ts';

let ah: Ah;
before(async () => { ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1 }); });
after(() => cleanup(ah));

const size = (id: string) => ah.tmux('display-message', '-p', '-t', id, '#{window_width}x#{window_height} #{window-size}').trim();
const is = (id: string, want: string) => until(async () => size(id) === want || null, 15_000, `${want}, not ${size(id)}`);
async function shell(): Promise<string> {
  const { id } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'shell' } })).json();
  ah.tmux('resize-window', '-t', id, '-x', '150', '-y', '42', ';', 'set-option', '-w', '-u', '-t', id, 'window-size');
  return id;
}
async function opens(id: string, cols: number, rows: number): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${id}?cols=${cols}&rows=${rows}`, { headers: { host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}` } });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  await is(id, `${cols}x${rows} latest`);
  return ws;
}

for (const [how, leaves] of [['its page closes', (ws: WebSocket) => ws.close()], ['its connection is cut', (ws: WebSocket) => ws.terminate()]] as const)
  test(`a phone's terminal leaves a window as wide as it was: ${how}`, { timeout: 60_000 }, async () => {
    const id = await shell();
    leaves(await opens(id, 49, 37));
    await is(id, '150x42 latest');
    // Not pinned: the next terminal decides again, and a full one's size stays.
    (await opens(id, 120, 40)).close();
    await sleep(4500);
    assert.equal(size(id), '120x40 latest');
  });

test('while a terminal is still open on it, or opens again at once, a window keeps its size', { timeout: 60_000 }, async () => {
  const id = await shell();
  const [one, two] = [await opens(id, 49, 37), await opens(id, 50, 30)];
  one.close();
  await sleep(4500);
  assert.equal(size(id), '50x30 latest', 'one of two left');
  two.close();
  await sleep(500);
  const back = await opens(id, 49, 37);
  await sleep(4500);
  assert.equal(size(id), '49x37 latest', 'loaded again');
  back.close();
  await is(id, '150x42 latest');
});

test('a phone away for two seconds comes back to the window as it left it: never wide in between', { timeout: 60_000 }, async () => {
  const id = await shell();
  const phone = await opens(id, 49, 37);
  const sizes = new Set<string>();
  let looking = true;
  const look = (async () => { while (looking) { sizes.add(size(id)); await sleep(40); } })();
  phone.terminate();
  await sleep(2000);
  const back = await opens(id, 49, 37);
  await sleep(4500);
  looking = false;
  await look;
  assert.deepEqual([...sizes], ['49x37 latest']);
  back.close();
  await is(id, '150x42 latest');
});

test('what a program draws again for its size is not news: the session stays read', { timeout: 60_000 }, async () => {
  const id = await shell();
  ah.tmux('send-keys', '-t', id, "trap 'echo drawn again' WINCH; while :; do sleep 0.1; done", 'Enter');
  (await opens(id, 49, 37)).close();
  await is(id, '150x42 latest');
  const status = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { id: string }) => w.id === id).status;
  const seen: string[] = [];
  for (let i = 0; i < 14; i++, await sleep(500)) seen.push(await status());
  assert.match(ah.tmux('capture-pane', '-p', '-t', id), /drawn again/);
  assert.ok(!seen.includes('attention'), seen.join(' '));
});

test('a window you pinned to a size keeps it', { timeout: 60_000 }, async () => {
  const id = await shell();
  const phone = await opens(id, 49, 37);
  ah.tmux('resize-window', '-t', id, '-x', '60', '-y', '20');
  phone.close();
  await sleep(4500);
  assert.equal(size(id), '60x20 manual');
  // Nor is a rule of yours for this window dropped.
  ah.tmux('set-option', '-w', '-t', id, 'window-size', 'largest');
  const again = await new Promise<WebSocket>((r, j) => {
    const ws = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${id}?cols=49&rows=37`, { headers: { host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}` } });
    ws.once('open', () => r(ws)); ws.once('error', j);
  });
  await sleep(500);
  again.close();
  await sleep(4500);
  assert.match(size(id), / largest$/);
});
