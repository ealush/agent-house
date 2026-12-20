import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathInUse, worksIn } from './checkouts/git.ts';
import { descendants, listeningPorts, listeningSockets, lsof, lsofPorts } from './procs.ts';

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
  assert.deepEqual([...listeningSockets(table)], [['111', 6006], ['222', 8080]]);
});

test('a process’s own listening port is found through its fds', async () => {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  try {
    const { port } = server.address() as AddressInfo;
    assert.ok((await listeningPorts([process.pid])).includes(port));
    assert.deepEqual(await listeningPorts([999_999_999]), []);
  } finally {
    server.close();
  }
});

test('lsof’s listening sockets: only any or loopback addresses count, each port once', () => {
  assert.deepEqual(lsofPorts('p721\nf9\nn*:7000\nf10\nn*:7000\np9\nf3\nn127.0.0.1:5173\nf4\nn[::1]:5174\nf5\nn192.168.1.4:22\nf6\nn100.1.2.3:8443\n'), [5173, 5174, 7000]);
  assert.deepEqual(lsofPorts(''), []);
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
