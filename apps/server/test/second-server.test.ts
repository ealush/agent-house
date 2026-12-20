// One server per state folder: a second one changes nothing, wherever it would listen, and one that
// follows a crash starts at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, startAh, type Ah } from './helpers.ts';

const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));

const freePort = () =>
  new Promise<number>((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });

/** `ah serve` on that state, until it ends (its code) or listens (null, then it's stopped). */
async function serve(ah: Ah, ...flags: string[]): Promise<{ code: number | null; out: string }> {
  const p = spawn(process.execPath, [CLI, 'serve', ...flags], { env: { ...ah.env, AH_DIST: ah.dir }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  return new Promise((done) => {
    const read = (d: Buffer) => {
      out += d;
      if (!/ah listening on/.test(out)) return;
      p.removeAllListeners('exit');
      p.once('exit', () => done({ code: null, out }));
      p.kill('SIGKILL');
    };
    p.stdout.on('data', read);
    p.stderr.on('data', read);
    p.once('exit', (code) => done({ code, out }));
  });
}

test('a second ah on the same state is refused wherever it would listen, and one after a crash starts at once', async () => {
  const ah = await startAh();
  try {
    const token = ah.localToken();
    const elsewhere = [['--host', '127.0.0.1', '--port', String(await freePort())], ['--host', '::1', '--port', String(ah.port)]];
    for (const second of await Promise.all(elsewhere.map((flags) => serve(ah, ...flags)))) {
      assert.equal(second.code, 1, second.out);
      assert.match(second.out, /Another ah is running on .*Nothing was started or changed/);
      assert.equal(readFileSync(join(ah.dir, 'state', 'ah', 'local-token'), 'utf8').trim(), token, 'the key of the one running is as it was');
      assert.equal((await http(ah, 'GET', '/api/state', { token })).status, 200);
    }
    await ah.stop('SIGKILL');
    const next = await serve(ah, '--port', String(await freePort()));
    assert.equal(next.code, null, next.out);
    assert.doesNotMatch(next.out, /waiting for it to stop/);
  } finally {
    await cleanup(ah);
  }
});

test('two started at the same moment: one runs', async () => {
  const bed = await startAh();
  try {
    await bed.stop();
    const first = spawn(process.execPath, [CLI, 'serve', '--port', String(await freePort())], { env: bed.env, stdio: 'ignore' });
    const second = spawn(process.execPath, [CLI, 'serve', '--port', String(await freePort())], { env: bed.env, stdio: 'ignore' });
    try {
      const refused = await Promise.race([...[first, second].map((p) => new Promise((r) => p.once('exit', r))), new Promise((r) => setTimeout(r, 30_000, 'both run'))]);
      assert.equal(refused, 1);
      assert.equal([first, second].filter((p) => p.exitCode === null).length, 1, 'the other goes on');
    } finally {
      for (const p of [first, second]) {
        const gone = p.exitCode !== null || p.signalCode !== null ? null : new Promise((r) => p.once('exit', r));
        p.kill('SIGTERM');
        await gone;
      }
    }
  } finally {
    await cleanup(bed);
  }
});
