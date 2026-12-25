// Boxes: this host seals exactly what the app's tests open (packages/protocol/push.json), always the
// same size, and never fails for a long question.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { sealBox } from '../server/pushBox.ts';
import { apnsPayload, resolvedPayload } from '../server/apns.ts';
import { openBox } from '../../../packages/protocol/push.mjs';

const protocol = (f: string) => fileURLToPath(new URL(`../../../packages/protocol/${f}`, import.meta.url));
const v = JSON.parse(readFileSync(protocol('push.json'), 'utf8')).box;
const secret = Buffer.from(v.secret, 'base64url');
const alert = { title: 'Fix the build', body: 'Run “pnpm test”? · demo', tag: 'u1', route: 'u1', host: 'demo', badge: 2, answerable: true, prompt: 'p1' };
const at = 1766620800_000;

test('push.json is what push.mjs writes', () => {
  assert.match(execFileSync(process.execPath, [protocol('push.mjs')], { encoding: 'utf8' }), /ok/);
});

test('this host’s own payloads seal to the shared boxes, byte for byte', () => {
  const [a, q] = v.good;
  const payloads = [apnsPayload(alert, 'waiting', 'full'), resolvedPayload({ route: 'u1', host: 'demo', tag: 'u1', waiting: 1 })];
  assert.deepEqual([a.kind, q.kind], ['alert', 'quiet']);
  for (const [i, { kind, nonce, inside, box }] of [a, q].entries()) {
    assert.equal(sealBox(secret, kind, payloads[i]!, at, Buffer.from(nonce, 'base64url')), box, kind);
    assert.deepEqual(openBox(v.secret, kind, box), inside);
  }
});

test('the bad ones don’t open', () => {
  assert.ok(v.bad.length >= 3);
  for (const { why, kind, box } of v.bad) assert.throws(() => openBox(v.secret, kind, box), why);
});

test('one size for every alert, and never the same box twice', () => {
  const boxes = [
    sealBox(secret, 'alert', apnsPayload(alert, 'waiting', 'full')),
    sealBox(secret, 'alert', apnsPayload(alert, 'waiting', 'full')),
    sealBox(secret, 'alert', apnsPayload({ ...alert, body: 'x'.repeat(5000) }, 'done', 'full')),
    sealBox(secret, 'alert', apnsPayload(alert, 'done', 'private')),
    sealBox(secret, 'quiet', { aps: { badge: 0 } }),
  ];
  assert.deepEqual([...new Set(boxes.map((b) => b.length))], [2768]);
  assert.equal(new Set(boxes).size, boxes.length);
});

test('long words are cut whole, the body before the title, and all else is kept', () => {
  const open = (a: Partial<typeof alert>) => openBox(v.secret, 'alert', sealBox(secret, 'alert', apnsPayload({ ...alert, ...a }, 'waiting', 'full'), at));
  for (const [name, unit] of [['plain', 'word '], ['four bytes', '🏠'], ['escaped', '"\\\n'], ['control', '\u0001']] as const) {
    const said = open({ body: unit.repeat(2000) });
    assert.equal(said.aps.alert.title, alert.title, name);
    assert.ok(said.aps.alert.body.endsWith('…') && unit.repeat(2000).startsWith(said.aps.alert.body.slice(0, -1)), name);
    assert.doesNotMatch(said.aps.alert.body, /\uFFFD/);
    assert.ok(Buffer.byteLength(JSON.stringify(said)) > 2030, `${name}: the room there is gets used`);
    assert.deepEqual(said.ah, { v: 1, host: 'demo', route: 'u1', event: 'waiting', waiting: 2, prompt: 'p1' });
  }
  const title = open({ title: 'T'.repeat(5000), body: 'b'.repeat(5000) }).aps.alert;
  assert.ok(title.title.length > 1500 && title.title.endsWith('…'));
  assert.throws(() => sealBox(secret, 'alert', apnsPayload({ ...alert, route: 'r'.repeat(3000) }, 'waiting', 'full')), /too long/);
  assert.throws(() => sealBox(randomBytes(16), 'alert', apnsPayload(alert, 'waiting', 'full')), /32 bytes/);
});
