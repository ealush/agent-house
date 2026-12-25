#!/usr/bin/env node
// The two sealed formats of alerts sent through the relay (apps/relay), as reference code: the side
// each of our programs doesn't have. The app seals tickets and opens boxes (Swift, CryptoKit); the
// relay opens tickets (apps/relay/src/ticket.ts) and the host seals boxes (apps/server/server/pushBox.ts).
// Their tests use this, and push.json, which it writes:
//
//   node packages/protocol/push.mjs --write    # push.json again, from the fixed keys below
//   node packages/protocol/push.mjs            # does push.json still say what this says?
//
// The keys here are public test values (the pair is RFC 9180's own, appendix A). Never use them.
import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const b64 = (/** @type {Uint8Array} */ b) => Buffer.from(b).toString('base64url');
const hex = (/** @type {string} */ s) => Buffer.from(s, 'hex');
const cat = (/** @type {(string | Uint8Array)[]} */ ...parts) => Buffer.concat(parts.map((p) => Buffer.from(/** @type {any} */ (p))));

// ---------- HPKE (RFC 9180), base mode: DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, AES-256-GCM.
// CryptoKit's `HPKE.Ciphersuite.P256_SHA256_AES_GCM_256`.

const KEM = cat('KEM', hex('0010'));
const SUITE = cat('HPKE', hex('001000010002'));
const hmac = (/** @type {Uint8Array} */ key, /** @type {Uint8Array} */ data) => createHmac('sha256', key).update(data).digest();
const extract = (/** @type {Buffer} */ suite, /** @type {Uint8Array} */ salt, /** @type {string} */ label, /** @type {Uint8Array} */ ikm) => hmac(salt, cat('HPKE-v1', suite, label, ikm));
const expand = (/** @type {Buffer} */ suite, /** @type {Buffer} */ prk, /** @type {string} */ label, /** @type {Uint8Array} */ info, /** @type {number} */ n) =>
  hmac(prk, cat(Buffer.from([0, n]), 'HPKE-v1', suite, label, info, Buffer.from([1]))).subarray(0, n);

/** @param {string} point the 65 bytes of a public key, base64url */
const publicKey = (point) => {
  const p = Buffer.from(point, 'base64url');
  return createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64(p.subarray(1, 33)), y: b64(p.subarray(33)) } });
};
/** @param {import('node:crypto').KeyObject} key */
const pointOf = (key) => {
  const { x, y } = createPublicKey(key.type === 'private' ? /** @type {any} */ (key) : { format: 'jwk', key: key.export({ format: 'jwk' }) }).export({ format: 'jwk' });
  return cat(Buffer.from([4]), Buffer.from(/** @type {string} */ (x), 'base64url'), Buffer.from(/** @type {string} */ (y), 'base64url'));
};

/**
 * What CryptoKit's `HPKE.Sender` does, for one message: its encapsulated key, then the ciphertext.
 * @param {string} to the relay's public key
 * @param {Uint8Array} info
 * @param {Uint8Array} aad
 * @param {Uint8Array} message
 * @param {import('node:crypto').KeyObject} [ephemeral] a fresh one, but for the vectors
 */
export function hpkeSeal(to, info, aad, message, ephemeral = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey) {
  const enc = pointOf(ephemeral);
  const none = Buffer.alloc(0);
  const dh = diffieHellman({ privateKey: ephemeral, publicKey: publicKey(to) });
  const shared = expand(KEM, extract(KEM, none, 'eae_prk', dh), 'shared_secret', cat(enc, Buffer.from(to, 'base64url')), 32);
  const context = cat(Buffer.from([0]), extract(SUITE, none, 'psk_id_hash', none), extract(SUITE, none, 'info_hash', info));
  const secret = extract(SUITE, shared, 'secret', none);
  const c = createCipheriv('aes-256-gcm', expand(SUITE, secret, 'key', context, 32), expand(SUITE, secret, 'base_nonce', context, 12));
  c.setAAD(aad);
  return cat(enc, c.update(message), c.final(), c.getAuthTag());
}

// ---------- the ticket: the app's, for the relay alone

export const TICKET_INFO = 'agent-house push ticket v1';

/**
 * @param {{ kid: string, publicKey: string }} relay
 * @param {{ v: 1, token: string, env: 'sandbox' | 'production', sender: string, iat: number }} inside
 * @param {import('node:crypto').KeyObject} [ephemeral]
 */
export const sealTicket = (relay, inside, ephemeral) => `t1.${relay.kid}.${b64(hpkeSeal(relay.publicKey, Buffer.from(TICKET_INFO), Buffer.from(relay.kid), Buffer.from(JSON.stringify(inside)), ephemeral))}`;

/** What a ticket says of the host it's for: the hash of the key that host proves it has. */
export const senderOf = (/** @type {string} */ senderKey) => createHash('sha256').update(Buffer.from(senderKey, 'base64url')).digest('base64url');

// ---------- the box: the host's, for the app alone

export const BOX_INFO = 'agent-house push box v1';

/**
 * What the app's extension does. Throws for a box that isn't this secret's, this kind's, or whole.
 * @param {string} secret
 * @param {'alert' | 'quiet'} kind
 * @param {string} box
 */
export function openBox(secret, kind, box) {
  const b = Buffer.from(box, 'base64url');
  const key = Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'base64url'), '', BOX_INFO, 32));
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12), { authTagLength: 16 });
  d.setAAD(Buffer.from(`ah-push/1/${kind}`));
  d.setAuthTag(b.subarray(-16));
  const padded = cat(d.update(b.subarray(12, -16)), d.final());
  return JSON.parse(padded.subarray(2, 2 + padded.readUInt16BE(0)).toString());
}

/** @param {string} secret @param {'alert' | 'quiet'} kind @param {object} inside @param {Uint8Array} nonce */
function sealBox(secret, kind, inside, nonce = randomBytes(12)) {
  const json = Buffer.from(JSON.stringify(inside));
  const padded = Buffer.alloc(2048);
  padded.writeUInt16BE(json.length, 0);
  json.copy(padded, 2);
  const c = createCipheriv('aes-256-gcm', Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'base64url'), '', BOX_INFO, 32)), nonce);
  c.setAAD(Buffer.from(`ah-push/1/${kind}`));
  return b64(cat(nonce, c.update(padded), c.final(), c.getAuthTag()));
}

// ---------- the vectors

/** One character of it changed, in the middle. @param {string} s */
const spoilt = (s) => {
  const at = s.length >> 1;
  return s.slice(0, at) + (s[at] === 'A' ? 'B' : 'A') + s.slice(at + 1);
};

function vectors() {
  /** RFC 9180's pairs for this suite. @param {string} point @param {string} d */
  const pair = (point, d) => {
    const p = hex(point);
    return createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64(p.subarray(1, 33)), y: b64(p.subarray(33)), d: b64(hex(d)) } });
  };
  const recipient = pair('04abc7e49a4c6b3566d77d0304addc6ed0e98512ffccf505e6a8e3eb25c685136f853148544876de76c0f2ef99cdc3a05ccf5ded7860c7c021238f9e2073d2356c', '317f915db7bc629c48fe765587897e01e282d3e8445f79f27f65d031a88082b2');
  const ephemeral = pair('04c06b4f6bebc7bb495cb797ab753f911aff80aefb86fd8b6fcc35525f3ab5f03e0b21bd31a86c6048af3cb2d98e0d3bf01da5cc4c39ff5370d331a4f1f7d5a4e0', '90345e3a1d116c1dd39ae76d95ab858c142223a63e44f8f85318cfa91a84858e');
  const relay = { kid: 'test1', publicKey: b64(pointOf(recipient)), privateKey: /** @type {string} */ (recipient.export({ format: 'jwk' }).d) };
  const senderKey = b64(Buffer.alloc(32, 7));
  const inside = { v: /** @type {const} */ (1), token: 'ab'.repeat(32), env: /** @type {const} */ ('sandbox'), sender: senderOf(senderKey), iat: 1766620800 };
  const ticket = sealTicket(relay, inside, ephemeral);
  const secret = b64(Buffer.alloc(32, 9));
  // What a host with an Apple key of its own would send Apple (apnsPayload, resolvedPayload), and when.
  const alert = {
    v: 1,
    at: 1766620800,
    aps: { alert: { title: 'Fix the build', body: 'Run “pnpm test”? · demo' }, badge: 2, sound: 'default', 'thread-id': 'u1', 'interruption-level': 'time-sensitive', category: 'AH_APPROVAL' },
    ah: { v: 1, host: 'demo', route: 'u1', event: 'waiting', waiting: 2, prompt: 'p1' },
  };
  const quiet = { v: 1, at: 1766620800, aps: { 'content-available': 1 }, ah: { v: 1, host: 'demo', route: 'u1', event: 'resolved', waiting: 1 } };
  const boxes = [sealBox(secret, 'alert', alert, Buffer.alloc(12, 1)), sealBox(secret, 'quiet', quiet, Buffer.alloc(12, 2))];
  return {
    about: 'Sealed alerts through the relay: test values both sides read. Every key here is public. Written by push.mjs; the format is in README.md.',
    ticket: {
      relay,
      info: TICKET_INFO,
      senderKey,
      inside,
      ticket,
      bad: [
        { why: 'one character changed', ticket: spoilt(ticket) },
        { why: 'another key named', ticket: ticket.replace('.test1.', '.test2.') },
        { why: 'cut short', ticket: ticket.slice(0, 100) },
      ],
    },
    box: {
      secret,
      info: BOX_INFO,
      good: [
        { kind: 'alert', nonce: b64(Buffer.alloc(12, 1)), inside: alert, box: boxes[0] },
        { kind: 'quiet', nonce: b64(Buffer.alloc(12, 2)), inside: quiet, box: boxes[1] },
      ],
      bad: [
        { why: 'one character changed', kind: 'alert', box: spoilt(boxes[0]) },
        { why: 'a quiet one sent as an alert', kind: 'alert', box: boxes[1] },
        { why: "another host's secret", kind: 'alert', box: sealBox(b64(Buffer.alloc(32, 8)), 'alert', alert, Buffer.alloc(12, 1)) },
        { why: 'cut short', kind: 'alert', box: boxes[0].slice(0, 400) },
      ],
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = fileURLToPath(new URL('push.json', import.meta.url));
  const text = `${JSON.stringify(vectors(), null, 2)}\n`;
  if (process.argv.includes('--write')) writeFileSync(file, text);
  else if (readFileSync(file, 'utf8') !== text) {
    console.error('packages/protocol/push.json is not what push.mjs says: the format changed, or the file did');
    process.exit(1);
  }
  console.log('push.json: ok');
}
