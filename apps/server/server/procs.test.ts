import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathInUse, worksIn } from './checkouts/git.ts';
import { afresh, descendants, dial, listeners, listenersOf, listeningSockets, lsof, lsofSockets, onTerminal, programWhole, terminalsIn } from './procs.ts';

test('exec-replaced pane roots are included for agent detection', () => {
  const root = { pid: 10, ppid: 1, argv: ['python', '/p/hermes'] };
  const child = { pid: 11, ppid: 10, argv: ['bash', '-c', 'sleep 60'] };
  const procs = new Map([[1, [root]], [10, [child]]]);
  assert.deepEqual(descendants(procs, 10), [child]);
  assert.deepEqual(descendants(procs, 10, true), [root, child]);
  assert.deepEqual(descendants(procs, 99, true), []);
});

test('listening sockets: only LISTEN on any or loopback addresses count', () => {
  const table = [
    '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
    '   0: 0100007F:1776 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1',
    '   1: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 222 1',
    '   2: 0100007F:1776 0100007F:9C40 01 00000000:00000000 00:00000000 00000000  1000        0 333 1',
    '   3: 6440A8C0:0050 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 444 1',
  ].join('\n');
  assert.deepEqual(listeningSockets(table), [{ owner: '111', host: '127.0.0.1', port: 6006 }, { owner: '222', host: '0.0.0.0', port: 8080 }]);
});

test('a process’s own listening port is found through its fds', async () => {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  try {
    const { port } = server.address() as AddressInfo;
    assert.deepEqual((await listeners([process.pid])).find((l) => l.port === port)?.at, ['127.0.0.1']);
    assert.deepEqual(await listeners([999_999_999]), []);
  } finally {
    server.close();
  }
});

test('lsof’s listening sockets: only any or loopback addresses count, each with its process and its family', () => {
  assert.deepEqual(lsofSockets('p721\nf9\ntIPv4\nn*:7000\nf10\ntIPv6\nn*:7000\np9\nf3\ntIPv4\nn127.0.0.1:5173\nf4\ntIPv6\nn[::1]:5174\nf5\ntIPv4\nn192.168.1.4:22\nf6\ntIPv6\nn[::ffff:127.0.0.1]:8443\n'), [
    { owner: '721', host: '0.0.0.0', port: 7000 },
    { owner: '721', host: '::', port: 7000 },
    { owner: '9', host: '127.0.0.1', port: 5173 },
    { owner: '9', host: '::1', port: 5174 },
    { owner: '9', host: '127.0.0.1', port: 8443 },
  ]);
  assert.deepEqual(lsofSockets(''), []);
});

test('a port is reached where its own process listens, never where another’s does', () => {
  const at = (...all: [owner: string, host: string][]) => listenersOf(all.map(([owner, host]) => ({ owner, host, port: 5173 })), (o) => o === 'mine')[0]?.at ?? null;
  assert.deepEqual(at(['mine', '::1'], ['other', '127.0.0.1']), ['::1']);
  assert.deepEqual(at(['mine', '127.0.0.1'], ['other', '::1']), ['127.0.0.1']);
  assert.deepEqual(at(['mine', '0.0.0.0']), ['127.0.0.1']);
  assert.deepEqual(at(['mine', '::']), ['::1', '127.0.0.1']);
  // On every address, but another process took loopback's for itself.
  assert.deepEqual(at(['mine', '::'], ['other', '127.0.0.1']), ['::1']);
  assert.deepEqual(at(['mine', '::'], ['other', '0.0.0.0']), ['::1']);
  assert.deepEqual(at(['mine', '::'], ['other', '::1']), ['127.0.0.1']);
  assert.equal(at(['mine', '0.0.0.0'], ['other', '127.0.0.1']), null);
  assert.equal(at(['other', '127.0.0.1']), null);
});

test('a connection is made at the first address that takes one', async () => {
  const server = createServer((s) => s.on('error', () => {}).resume());
  await new Promise<void>((r) => server.listen(0, '::1', () => r()));
  try {
    const { port } = server.address() as AddressInfo;
    const s = await dial(port, ['127.0.0.1', '::1']);
    assert.equal(s.remoteAddress, '::1');
    s.destroy();
    await assert.rejects(dial(port, ['127.0.0.1']), { code: 'ECONNREFUSED' });
    await assert.rejects(dial(port, []));
  } finally {
    server.close();
  }
});

test('many who ask at once share a look, and none gets one from before they asked', async () => {
  let looks = 0;
  const open: (() => void)[] = [];
  const ask = afresh(async () => {
    const n = ++looks;
    await new Promise<void>((r) => open.push(r));
    if (n === 1) throw new Error('it failed');
    return n;
  });
  const turn = () => new Promise((r) => setImmediate(r));
  const first = [ask('a'), ask('a')].map((p) => p.catch(() => 'failed'));
  await turn();
  const later = [ask('a'), ask('a'), ask('a')];
  await turn();
  assert.equal(looks, 1, 'one at a time');
  open[0]();
  await turn();
  open[1]();
  assert.deepEqual([await Promise.all(first), await Promise.all(later), looks], [['failed', 'failed'], [2, 2, 2], 2]);
});

test('a folder is in use while a process works in it, or below it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-inuse-'));
  const p = spawn('sleep', ['30'], { cwd: dir, stdio: 'ignore' });
  try {
    await new Promise((r) => p.once('spawn', r));
    assert.equal(await pathInUse(dir), true);
    assert.equal(await pathInUse(`${dir}-other`), false);
    symlinkSync(dir, `${dir}-link`);
    assert.equal(await pathInUse(`${dir}-link`), true, 'by any name');
    p.kill();
    await new Promise((r) => p.once('exit', r));
    assert.equal(await pathInUse(dir), false);
  } finally {
    p.kill();
    rmSync(dir, { recursive: true, force: true });
    rmSync(`${dir}-link`, { force: true });
  }
});

test('a folder is kept when lsof couldn’t look; not when it looked and found nothing in it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-lsof-'));
  const says = (script: string) => {
    const bin = join(dir, `lsof-${Math.random().toString(36).slice(2)}`);
    writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return lsof(['-Fn'], bin);
  };
  try {
    const here = `printf 'p1\\nfcwd\\nn/w/app/web\\np2\\nfcwd\\nn/w/caf\\\\xc3\\\\xa9\\\\\\\\x\\n'`;
    for (const [said, why] of [
      [await says(here), 'one works in it'],
      [await says(`${here}; exit 1`), 'and something else it was asked for wasn’t found'],
      [await says('echo "lsof: can’t get kernel info" >&2; exit 1'), 'it failed'],
      [await says('kill -9 $$'), 'it was stopped'],
      [await says('exit 1'), 'it saw nobody at all, not even ah'],
      [await lsof(['-Fn'], join(dir, 'none')), 'there is none'],
    ] as const) assert.equal(worksIn(said, '/w/app'), true, why);
    assert.equal(worksIn(await says(here), '/w/ap'), false);
    assert.equal(worksIn(await says(here), '/w/café\\x'), true, 'a name it spelled in hex');
    assert.equal(await says('exit 1'), '', 'nothing found is an answer');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a program whose path has spaces is one program where ps joins its words; another's argument isn't part of its path", () => {
  const files = new Set(['/Users/me/Library/Application Support/Claude/code/claude', '/Applications/My Great Tool/bin/codex', '/usr/bin/vim', '/bin/bash']);
  const whole = (line: string) => programWhole(line.split(' '), (f) => files.has(f));
  assert.deepEqual(whole('/Users/me/Library/Application Support/Claude/code/claude --resume 1'), ['/Users/me/Library/Application Support/Claude/code/claude', '--resume', '1']);
  assert.deepEqual(whole('/Applications/My Great Tool/bin/codex'), ['/Applications/My Great Tool/bin/codex']);
  for (const line of ['/usr/bin/vim docs/claude', '/bin/bash /Users/me/bin/claude', 'claude --add-dir /x/y', '/gone/tool docs/claude', '-zsh']) assert.deepEqual(whole(line), line.split(' '), line);
});

test('who reads and writes a terminal itself: an editor, not a server on pipes, nor one with only its input there', async () => {
  // As macOS says it: `lsof -a -p 71,72,73 -d 0,1 -Fpfn`.
  assert.deepEqual([...terminalsIn('p71\nf0\nn/dev/ttys004\nf1\nn/dev/ttys004\np72\nf0\nn->0x5c1\nf1\nn->0x5c2\np73\nf0\nn/dev/ttys004\nf1\nn/dev/null\n')], [71]);
  assert.deepEqual([...terminalsIn('')], []);
  assert.deepEqual([...await onTerminal([])], []);
  const piped = spawn('cat', { stdio: 'pipe' });
  try {
    assert.deepEqual([...await onTerminal([piped.pid!])], []);
  } finally {
    piped.kill();
  }
});
