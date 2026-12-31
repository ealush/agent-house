import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { operations, type ExecuteDeps } from './execute.ts';

const frame = (op: number, text: string) => Buffer.concat([Buffer.from([0x80 | op, text.length]), Buffer.from(text)]);

test('what a hub says in the same breath as it opens a stream is heard', async () => {
  const hub = createServer();
  let opened: { destroy: () => void } | undefined;
  hub.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    const head = `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`;
    // One packet: the opening, the file's only bytes, and its end.
    socket.write(Buffer.concat([Buffer.from(head), frame(2, 'the whole file'), frame(1, 'end')]));
    socket.on('error', () => {});
    opened = socket;
  });
  await new Promise<void>((r) => hub.listen(0, '127.0.0.1', r));
  try {
    const got = new Promise<string>((resolve, reject) => {
      const stage = async (_id: string, _f: unknown, body: AsyncIterable<Buffer>) => {
        let text = '';
        for await (const c of body) text += c;
        resolve(text);
      };
      const ops = operations({ roots: [], move: { stage } as unknown as ExecuteDeps['move'], open: () => new WebSocket(`ws://127.0.0.1:${(hub.address() as AddressInfo).port}`) } as unknown as ExecuteDeps);
      ops.open({ kind: 'move', stream: 's', dir: 'in', id: 'm', file: 'f', sha256: 'x' }).catch(reject);
      setTimeout(() => reject(new Error('it never ended')), 3000).unref();
    });
    assert.equal(await got, 'the whole file');
  } finally {
    opened?.destroy();
    hub.close();
  }
});

test('the latest of a long conversation is what fits in one answer', async () => {
  const entry = (i: number) => ({ role: 'assistant', at: i, text: `${i} `.padEnd(100_000, 'x') });
  const ops = operations({ roots: [], registry: { get: (id: string) => (id === 'a1' ? { id } : undefined), isLocal: () => true }, transcript: async () => ({ prompts: [{ at: 1, text: 'go' }], entries: Array.from({ length: 20 }, (_, i) => entry(i)) }) } as unknown as ExecuteDeps);
  const { body } = (await ops.transcript({ uid: 'a1' })) as { body: { prompts: unknown[]; entries: { at: number }[] } };
  assert.equal(body.prompts.length, 1);
  assert.deepEqual(body.entries.map((e) => e.at), [15, 16, 17, 18, 19]);
});

test('the Briefing operation validates cursors and returns finished display rows', async () => {
  const calls: unknown[] = [];
  const page = {
    source: 'runner-db', high: 10, next: 10, now: 1_800_000_000,
    rows: [{ uid: 'print', id: 10, turn: 3, createdAt: 1_799_999_900, project: 'Press', promptExcerpt: 'Check the type', changes: null }],
  };
  const ops = operations({ briefing: async (request: unknown) => { calls.push(request); return page; } } as ExecuteDeps);
  for (const bad of [{ cursor: '5', after: 0 }, { cursor: 5, after: -1 }, { cursor: 2 ** 31, after: 0 }, { cursor: 5 }, []]) {
    await assert.rejects(ops.briefing(bad as Record<string, unknown>), { status: 400 });
  }
  assert.deepEqual(await ops.briefing({ cursor: 5, after: 7, hostId: 'ignored' }), { status: 200, body: page });
  assert.deepEqual(calls, [{ cursor: 5, after: 7 }]);
});

test('a host updates itself to the commit its hub names, unless its own config says no', async () => {
  const asked: Array<string | undefined> = [];
  let allowed = true;
  let answer: unknown = { ok: true, updated: true, from: 'a'.repeat(40), to: 'b'.repeat(40), restarting: true };
  const last = { phase: 'rolled_back', from: 'a'.repeat(40), to: 'b'.repeat(40), at: 2, reason: "the new server: it didn't answer within 180s" };
  const ops = operations({ roots: [], update: { allowed: () => allowed, apply: async (_r: unknown, o: { to?: string }) => (asked.push(o.to), answer), now: async () => ({ commit: 'a'.repeat(40), lastUpdate: last }) } } as unknown as ExecuteDeps);
  const to = 'b'.repeat(40);
  assert.deepEqual(await ops.update({ to }), { status: 200, body: answer });
  assert.deepEqual(asked, [to]);
  // A build that failed says why; the update put the checkout back (update.ts).
  answer = { error: 'pnpm build: broke', code: 'build_failed' };
  assert.deepEqual(await ops.update({ to }), { status: 500, body: answer });
  // Only a whole commit id: never a branch, a range or a command.
  for (const bad of ['main', 'b'.repeat(12), `${to};rm -rf ~`, 7, undefined]) await assert.rejects(ops.update({ to: bad }), (e: { status: number }) => e.status === 400, String(bad));
  allowed = false;
  await assert.rejects(ops.update({ to }), (e: { status: number; code: string }) => e.status === 403 && e.code === 'updates_refused');
  assert.equal(asked.length, 2, 'refused before anything is asked of its update');
  // How it went, asked after it reconnected: its watchdog decides once its server kept answering.
  assert.deepEqual(await ops.lastUpdate({}), { status: 200, body: { commit: 'a'.repeat(40), lastUpdate: last } });
});
