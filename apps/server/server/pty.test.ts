// What's said to a terminal after its program ended: nobody's, never an error, never another's.
// A descriptor given back is a number the next one opened gets, so these open some.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pbkdf2 } from 'node:crypto';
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
  const { fd, _socket } = raw as unknown as { fd: unknown; _socket: { destroy: unknown } };
  assert.equal(typeof fd, 'number');
  assert.equal(typeof _socket.destroy, 'function');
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

test('a key typed as the terminal ends never reaches a file opened next, however busy the host’s threads', { skip: linux, timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-pty-'));
  // A write that waits for a worker thread carries the descriptor's number, not the terminal.
  let busy = true;
  const work = () => void pbkdf2('a', 'b', 12_000, 32, 'sha256', () => busy && work());
  for (let i = 0; i < 6; i++) work();
  let closed: (() => void) | null = null;
  const destroy = Socket.prototype._destroy;
  const seen = mock.method(Socket.prototype, '_destroy', function (this: Socket, err: Error | null, done: (err?: Error | null) => void) {
    destroy.call(this, err, done);
    if (this instanceof ReadStream) process.nextTick(() => closed?.());
  });
  try {
    for (let round = 0; round < 25; round++) {
      const { term, fd } = start('stty raw -echo; echo up; exec cat > /dev/null');
      await printed(term);
      const opened: number[] = [];
      closed = () => {
        closed = null;
        while (!opened.includes(fd) && opened.length < 100) opened.push(openSync(join(dir, `${round}-${opened.length}`), 'w'));
      };
      const typing = setInterval(() => term.write('typed;'), 1);
      await pause(6);
      const ended = exit(term);
      term.kill();
      await ended;
      await pause(40);
      clearInterval(typing);
      assert.ok(opened.includes(fd), 'one of them has the ended one’s number');
      assert.equal(opened.map((_, i) => readFileSync(join(dir, `${round}-${i}`), 'utf8')).join(''), '', 'words in others’ files');
      for (const f of opened) closeSync(f);
    }
  } finally {
    busy = false;
    seen.mock.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a long paste arrives whole and in order, and a program slow to read it holds nothing up', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-pty-'));
  try {
    const said = Array.from({ length: 40_000 }, (_, i) => `${i};`).join('') + 'é✓'.repeat(20);
    const bytes = Buffer.byteLength(said);
    const term = startPty('sh', ['-c', `stty raw -echo; echo up; sleep 1; exec head -c ${bytes} > '${join(dir, 'read')}'`], { cols: 80, rows: 24 });
    const ended = exit(term);
    await printed(term);
    const cpu = process.cpuUsage();
    const from = performance.now();
    for (let i = 0; i < said.length; i += 5000) term.write(said.slice(i, i + 5000));
    assert.ok(performance.now() - from < 500, 'saying it waits for nobody');
    await pause(800);
    const { user, system } = process.cpuUsage(cpu);
    assert.ok(user + system < 400_000, `nor is it asked over and over: ${Math.round((user + system) / 1000)} ms of work in 800`);
    await ended;
    assert.equal(readFileSync(join(dir, 'read'), 'utf8') === said, true, 'all of it, in order');
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
