// Tickets: the values the app's tests read too (packages/protocol/push.json), the standard's own
// vector, and everything that must not open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPrivateKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import { hpkeOpen, openTicket, Refused, type SealingKey } from '../src/ticket.ts';
import { hpkeSeal, sealTicket, senderOf } from '../../../packages/protocol/push.mjs';

const v = JSON.parse(readFileSync(new URL('../../../packages/protocol/push.json', import.meta.url), 'utf8')).ticket;
const key = (kid: string, publicKey: string, d: string): SealingKey => {
  const p = Buffer.from(publicKey, 'base64url');
  return { kid, kty: 'EC', crv: 'P-256', x: p.subarray(1, 33).toString('base64url'), y: p.subarray(33).toString('base64url'), d };
};
const ours = key(v.relay.kid, v.relay.publicKey, v.relay.privateKey);
const at = v.inside.iat * 1000;
const hex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'));

test("RFC 9180's own vector opens, and the reference code seals it byte for byte", async () => {
  // cfrg/draft-irtf-cfrg-hpke, test-vectors.json: mode 0, KEM 0x0010, KDF 0x0001, AEAD 0x0002, first message.
  const info = hex('4f6465206f6e2061204772656369616e2055726e');
  const aad = hex('436f756e742d30');
  const enc = '04c06b4f6bebc7bb495cb797ab753f911aff80aefb86fd8b6fcc35525f3ab5f03e0b21bd31a86c6048af3cb2d98e0d3bf01da5cc4c39ff5370d331a4f1f7d5a4e0';
  const sealed = hex(`${enc}58c61a45059d0c5704560e9d88b564a8b63f1364b8d1fcb3c4c6ddc1d291742465e902cd216f8908da49f8f96f`);
  const words = await hpkeOpen(ours, info, aad, sealed);
  assert.equal(Buffer.from(words).toString(), 'Beauty is truth, truth beauty');
  const p = Buffer.from(enc, 'hex');
  const ephemeral = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: p.subarray(1, 33).toString('base64url'), y: p.subarray(33).toString('base64url'), d: Buffer.from('90345e3a1d116c1dd39ae76d95ab858c142223a63e44f8f85318cfa91a84858e', 'hex').toString('base64url') } });
  assert.deepEqual(new Uint8Array(hpkeSeal(v.relay.publicKey, info, aad, words, ephemeral)), sealed);
});

test('the shared ticket opens to its phone, for its host', async () => {
  assert.deepEqual(await openTicket(v.ticket, v.senderKey, [ours], at), { token: v.inside.token, environment: 'sandbox' });
  // One the app would make, never the same twice.
  const [a, b] = [sealTicket(v.relay, { ...v.inside, env: 'production' }), sealTicket(v.relay, v.inside)];
  assert.notEqual(a, b);
  assert.equal((await openTicket(a, v.senderKey, [ours], at)).environment, 'production');
});

test('the bad ones both sides know are refused', async () => {
  assert.ok(v.bad.length >= 3);
  for (const { why, ticket } of v.bad) await assert.rejects(openTicket(ticket, v.senderKey, [ours, { ...ours, kid: 'test2' }], at), Refused, why);
});

test("a ticket is no use to anyone but the host it's for", async () => {
  for (const other of [randomBytes(32).toString('base64url'), '', 'x', v.inside.sender, `${v.senderKey}AAAA`]) await assert.rejects(openTicket(v.ticket, other, [ours], at), Refused, other);
  const mine = randomBytes(32).toString('base64url');
  assert.ok(await openTicket(sealTicket(v.relay, { ...v.inside, sender: senderOf(mine) }), mine, [ours], at));
});

test('it ends after 90 days, and one from the future is refused', async () => {
  const day = 86_400_000;
  assert.ok(await openTicket(v.ticket, v.senderKey, [ours], at + 89 * day));
  assert.ok(await openTicket(v.ticket, v.senderKey, [ours], at - day / 2));
  await assert.rejects(openTicket(v.ticket, v.senderKey, [ours], at + 91 * day), /too old/);
  await assert.rejects(openTicket(v.ticket, v.senderKey, [ours], at - 2 * day), /too old/);
});

test('each key opens its own tickets, and a retired one no longer does', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const j = privateKey.export({ format: 'jwk' }) as { x: string; y: string; d: string };
  const next = { kid: 'test2', kty: 'EC', crv: 'P-256', x: j.x, y: j.y, d: j.d };
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url'), Buffer.from(publicKey.export({ format: 'jwk' }).y!, 'base64url')]).toString('base64url');
  const later = sealTicket({ kid: 'test2', publicKey: point }, v.inside);
  assert.ok(await openTicket(later, v.senderKey, [next, ours], at));
  assert.ok(await openTicket(v.ticket, v.senderKey, [next, ours], at));
  await assert.rejects(openTicket(v.ticket, v.senderKey, [next], at), Refused);
});

test('what is sealed well but says something else is refused, as is what is no ticket', async () => {
  const odd = (inside: object) => sealTicket(v.relay, { ...v.inside, ...inside } as never);
  for (const inside of [{ v: 2 }, { token: '../x' }, { token: 'AB'.repeat(32) }, { token: 7 }, { env: 'elsewhere' }, { iat: '1' }, { iat: null }, { sender: 1 }, { sender: '' }, { sender: '!' }]) await assert.rejects(openTicket(odd(inside), v.senderKey, [ours], at), Refused, JSON.stringify(inside));
  const wrap = (sealed: Uint8Array) => `t1.test1.${Buffer.from(sealed).toString('base64url')}`;
  const seal = (words: string, info = v.info, aad = 'test1') => wrap(hpkeSeal(v.relay.publicKey, Buffer.from(info), Buffer.from(aad), Buffer.from(words)));
  const offCurve = Buffer.from(v.ticket.split('.')[2], 'base64url');
  offCurve[40]! ^= 1;
  for (const t of [seal('null'), seal('no json'), seal(JSON.stringify(v.inside), 'another use'), seal(JSON.stringify(v.inside), v.info, 'test2'), wrap(offCurve), wrap(new Uint8Array(65)), wrap(new Uint8Array(0)),
    '', 't1', 't1..', `t2${v.ticket.slice(2)}`, `${v.ticket}.x`, ` ${v.ticket}`, `t1.test1.${'A'.repeat(2000)}`, 't1.test1.A']) await assert.rejects(openTicket(t, v.senderKey, [ours], at), Refused, t.slice(0, 40));
});
