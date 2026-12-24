// The HTTP/2 client against answers written byte by byte, as a server may and as it mustn't.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frame, headerBlock, post, statusOf, type Socket } from '../src/h2.ts';

const hex = (s: string) => Uint8Array.from(s.replace(/\s/g, '').match(/../g) ?? [], (x) => parseInt(x, 16));
const utf8 = new TextEncoder();
const REASON = utf8.encode('{"reason":"BadDeviceToken"}');
const ok = hex('88'); // :status 200, by its number in the static table
const no = hex('4803 343033'); // :status 403, spelled out as Apple does

/** A server that says `frames` once asked, `split` bytes at a time, and what it was sent. */
function server(frames: Uint8Array[], { split = Infinity, end = true } = {}) {
  const heard: Uint8Array[] = [];
  let closed = false;
  let asked!: () => void;
  const once = new Promise<void>((r) => (asked = r));
  const socket: Socket = {
    writable: new WritableStream({ write(b) { heard.push(b); asked(); } }),
    readable: new ReadableStream({
      async start(c) {
        await once;
        const all = Buffer.concat(frames);
        for (let i = 0; i < all.length; i += split) c.enqueue(new Uint8Array(all.subarray(i, i + split)));
        if (end) c.close();
      },
    }),
    close: async () => void (closed = true),
  };
  return { socket, heard: () => Buffer.concat(heard), closed: () => closed };
}
const ask = (s: Socket, ms?: number) => post(s, 'push.test', '/3/device/00', { Authorization: `bearer ${'x'.repeat(300)}` }, utf8.encode('{}'), ms);

test('an answer is read whole however it is cut up', async () => {
  const frames = [frame(4, 0, 0, hex('000300000001')), frame(4, 1, 0), frame(1, 4, 1, no), frame(0, 0, 1, REASON.subarray(0, 5)), frame(0, 1, 1, REASON.subarray(5))];
  for (const split of [1, 2, 7, 9, 10, 1000]) {
    const s = server(frames, { split });
    assert.deepEqual(await ask(s.socket), { status: 403, body: '{"reason":"BadDeviceToken"}' }, `${split} bytes at a time`);
    assert.ok(s.closed());
  }
});

test('what it sends: the preface, its settings, the headers spelled out and never kept, then the body', async () => {
  const s = server([frame(4, 0, 0), frame(6, 0, 0, hex('0102030405060708')), frame(1, 5, 1, ok)]);
  assert.deepEqual(await ask(s.socket), { status: 200, body: '' });
  const sent = s.heard().toString('latin1');
  assert.ok(sent.startsWith('PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n'));
  // 307 bytes of value: 127, then the 180 left in two steps of seven bits.
  assert.ok(sent.includes(`\x10\x0dauthorization\x7f\xb4\x01bearer ${'x'.repeat(300)}`));
  assert.ok(sent.includes('\x10\x05:path\x0c/3/device/00'));
  assert.ok(s.heard().includes(Buffer.from(frame(0, 1, 1, utf8.encode('{}')))));
  assert.ok(s.heard().includes(Buffer.from(frame(4, 1, 0))), 'its settings are acknowledged');
  assert.ok(s.heard().includes(Buffer.from(frame(6, 1, 0, hex('0102030405060708')))), 'and a ping answered');
  assert.deepEqual([...headerBlock({ A: 'b' })], [0x10, 1, 97, 1, 98]);
});

test('the status, in every form a server may write it', () => {
  for (const [form, status] of [['88', 200], ['8c', 400], ['8e', 500], ['4803343033', 403], ['0803343130', 410], ['1803343239', 429], ['00073a73746174757303353033', 503],
    // In Huffman's code: RFC 7541's own example ("302"), 410 and 429.
    ['48826402', 302], ['48826820', 410], ['4883684fff', 429],
    // After a change of the table's size.
    ['2088', 200], ['3fe11f88', 200]] as const) assert.equal(statusOf(hex(form)), status, form);
  // Empty, another header, cut short, not a number, a name that isn't ":status", Huffman that is no digits.
  for (const bad of ['', '84', '4803', '48036f6b21', '0103343033', '00016103343033', '4882ffff']) assert.throws(() => statusOf(hex(bad)), /without a status/, bad);
});

test('padding, priority, a block in pieces, an early "continue" and trailers are all part of one answer', async () => {
  const s = server([
    frame(1, 4, 1, hex('4803313030')), // 100
    frame(1, 0x8 | 0x20, 1, Buffer.concat([hex('02 0000000010'), no.subarray(0, 2), hex('0000')])),
    frame(9, 4, 1, no.subarray(2)),
    frame(0, 0x8, 1, Buffer.concat([hex('03'), REASON, hex('000000')])),
    frame(1, 5, 1, hex('00 01 78 01 79')),
  ]);
  assert.deepEqual(await ask(s.socket), { status: 403, body: '{"reason":"BadDeviceToken"}' });
});

test('a connection that ends says why, unless it still owes the answer', async () => {
  const bye = (last: string) => frame(7, 0, 0, Buffer.concat([hex(`${last} 00000000`), utf8.encode('{"reason":"Shutdown"}')]));
  assert.deepEqual(await ask(server([bye('00000000')]).socket), { status: 0, body: '{"reason":"Shutdown"}' });
  assert.deepEqual(await ask(server([bye('00000001'), frame(1, 5, 1, ok)]).socket), { status: 200, body: '' });
});

test('anything else ends the request and closes the socket', async () => {
  const cases: Array<[RegExp, Uint8Array[]]> = [
    [/closed before/, [frame(4, 0, 0)]],
    [/closed before/, [frame(1, 4, 1, ok), frame(0, 0, 1, REASON)]],
    [/reset/, [frame(3, 0, 1, hex('00000007'))]],
    [/a push/, [frame(5, 4, 1, hex('00000002'))]],
    [/over the limit/, [hex('ffffff 00 00 00000001')]],
    [/broken off/, [frame(1, 0, 1, no), frame(0, 1, 1, REASON)]],
    [/without a start/, [frame(9, 4, 1, no)]],
    [/before its status/, [frame(0, 1, 1, REASON)]],
    [/longer than itself/, [frame(1, 4 | 8, 1, hex('09 88'))]],
    [/answer over the limit/, [frame(1, 4, 1, ok), frame(0, 0, 1, new Uint8Array(8000)), frame(0, 0, 1, new Uint8Array(8000))]],
    [/headers over the limit/, [frame(1, 0, 1, new Uint8Array(16_000)), frame(9, 0, 1, new Uint8Array(16_000))]],
  ];
  for (const [why, frames] of cases) {
    const s = server(frames);
    await assert.rejects(ask(s.socket), why);
    assert.ok(s.closed(), String(why));
  }
  // A connection that never opens: neither writing to it nor closing it is ever done.
  const never = () => new Promise<void>(() => {});
  await assert.rejects(ask({ writable: new WritableStream({ write: never }), readable: new ReadableStream(), close: never }, 60), /in time/);
  const silent = server([frame(4, 0, 0)], { end: false });
  await assert.rejects(ask(silent.socket, 60), /in time/);
  assert.ok(silent.closed());
});
