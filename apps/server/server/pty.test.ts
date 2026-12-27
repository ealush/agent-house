// What's said to a terminal after its program ended: nobody's, never an error, never another's.
// A descriptor given back is a number the next one opened gets, so these open some.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, rmSync } from 'node:fs';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReadStream } from 'node:tty';
import * as nodePty from 'node-pty';
import { startPty, type Pty } from './pty.ts';

const linux = process.platform === 'linux' ? false : 'reads /proc';
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const exit = (term: Pty) => new Promise<void>((r) => term.onExit(r));
const printed = (term: Pty) => new Promise<void>((r) => term.onData(() => r()));

/** This process's open terminals, by descriptor. */
const terminals = () => new Set(readdirSync('/proc/self/fd').filter((n) => {
  try {
    return readlinkSync(`/proc/self/fd/${n}`) === '/dev/ptmx' || /\/ptmx$/.test(readlinkSync(`/proc/self/fd/${n}`));
  } catch {
    return false; // the one that read the folder
  }
}).map(Number));

/** One started, and the descriptor it has. */
function start(script: string): { term: Pty; fd: number } {
  const before = terminals();
  const term = startPty('sh', ['-c', script], { cols: 80, rows: 24 });
  const fd = [...terminals()].find((n) => !before.has(n));
  assert.ok(fd, 'its descriptor is known');
  return { term, fd };
}

test('node-pty still keeps a terminal’s descriptor where server/pty.ts looks for it', async () => {
  const raw = nodePty.spawn('sh', ['-c', 'exit 0'], { encoding: null });
  const ended = new Promise((r) => raw.onExit(r));
  const { _socket, _writeStream } = raw as unknown as { _socket: { destroy: unknown }; _writeStream: { _writeQueue: unknown; dispose: unknown } };
  assert.equal(typeof _socket.destroy, 'function');
  assert.ok(Array.isArray(_writeStream._writeQueue));
  assert.equal(typeof _writeStream.dispose, 'function');
  await ended;
});

test('everything can be said to a terminal that ended', async () => {
  const term = startPty('sh', ['-c', 'exit 0'], { cols: 80, rows: 24 });
  // All the way through its end, not only after it.
  let over = false;
  void exit(term).then(() => (over = true));
  let said = 0;
  while (!over) {
    term.resize(80, 24 + (said++ % 5));
    term.write('x');
    await new Promise((r) => setImmediate(r));
  }
  assert.equal(term.ended, true);
  term.resize(100, 30);
  term.write('late');
  term.pause();
  term.resume();
  term.kill();
  await pause(50);
});

test('a late size never reaches another’s terminal that has the number now', { skip: linux }, async () => {
  const { term, fd } = start('exit 0');
  await exit(term);
  const others: ReturnType<typeof nodePty.spawn>[] = [];
  try {
    for (let i = 0; i < 8; i++) others.push(nodePty.spawn('sleep', ['60'], { cols: 80, rows: 24 }));
    const heir = others.find((o) => (o as unknown as { fd: number }).fd === fd) as unknown as { ptsName: string } | undefined;
    assert.ok(heir, 'one of them has the ended one’s number');
    term.resize(33, 7);
    assert.equal(execFileSync('stty', ['-F', heir.ptsName, 'size']).toString().trim(), '24 80');
  } finally {
    for (const o of others) o.kill();
  }
});

test('words nobody read before the end never reach a file that has the number now', { skip: linux }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-pty-'));
  const { term, fd } = start('stty raw -echo; echo up; exec sleep 60');
  const opened: number[] = [];
  // The host opens files all the time: here the moment the number is free, before anyone hears of the end.
  const open = () => {
    opened.push(openSync(join(dir, `f${opened.length}`), 'w'));
    if (!opened.includes(fd) && opened.length < 100) process.nextTick(open);
  };
  const destroy = Socket.prototype._destroy;
  const seen = mock.method(Socket.prototype, '_destroy', function (this: Socket, err: Error | null, done: (err?: Error | null) => void) {
    destroy.call(this, err, done);
    if (this instanceof ReadStream) process.nextTick(open);
  });
  try {
    await printed(term);
    // Far more than a terminal holds unread: the rest waits in this process.
    for (let i = 0; i < 40; i++) term.write('words '.repeat(2000));
    await pause(100);
    const ended = exit(term);
    term.kill();
    await ended;
    await pause(150);
    assert.ok(opened.includes(fd), 'one of them has the ended one’s number');
    assert.equal(opened.reduce((n, _, i) => n + readFileSync(join(dir, `f${i}`)).length, 0), 0, 'bytes in others’ files');
  } finally {
    seen.mock.restore();
    for (const f of opened) closeSync(f);
    rmSync(dir, { recursive: true, force: true });
  }
});
