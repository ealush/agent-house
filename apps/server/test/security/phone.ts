// An app's sign-in with its alerts on through a stand-in relay, for tests of what outlives it.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openBox } from '../../../../packages/protocol/push.mjs';
import { http, signIn, until, type Ah } from '../helpers.ts';

export type Phone = { token: string; sessionId: string; deviceId: string; secret: string; again: () => Promise<Phone> };

/** A relay that takes everything, and keeps it. */
export async function standInRelay() {
  const boxes: Array<{ kind: 'alert' | 'quiet'; box: string }> = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d)).on('end', () => (boxes.push(JSON.parse(raw)), res.end('{}')));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => server.close(),
    /** The words `phone` got: only its own secret opens them. */
    words: (phone: Phone): string[] =>
      boxes.flatMap(({ kind, box }) => {
        if (kind !== 'alert') return [];
        try {
          const { alert } = (openBox(phone.secret, kind, box) as any).aps;
          return alert ? [`${alert.title}: ${alert.body}`] : [];
        } catch {
          return [];
        }
      }),
  };
}

export async function enroll(ah: Ah, label: string): Promise<Phone> {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  const signed = (...said: string[]) => sign('sha256', Buffer.from(said.join('\n')), { key: privateKey, dsaEncoding: 'der' }).toString('base64url');
  const post = async (path: string, body: unknown) => {
    const res = await http(ah, 'POST', `/api/auth/native/${path}`, { origin: null, body });
    assert.equal(res.status, 200, res.body);
    return res.json();
  };
  const secret = randomBytes(32).toString('base64url');
  const code = (await http(ah, 'POST', '/api/auth/code', { token: ah.localToken(), body: {} })).json().code;
  const o = await post('enroll/options', { code });
  const made = await post('enroll/verify', { challengeId: o.challengeId, publicKey: point, label, signature: signed('ah-native-enroll-v1', o.challenge, o.host, point, label) });
  const again = async (): Promise<Phone> => {
    const l = await post('login/options', {});
    const got = await post('login/verify', { challengeId: l.challengeId, deviceId: made.deviceId, label, signature: signed('ah-native-login-v1', l.challenge, l.host, made.deviceId, label) });
    return { ...got, secret, again };
  };
  return { ...made, secret, again };
}

export async function alertsOn(ah: Ah, phone: Phone) {
  const res = await http(ah, 'PUT', '/api/push/relay', { token: phone.token, origin: null, body: { ticket: `t1.k1.${randomBytes(150).toString('base64url')}`, secret: phone.secret, events: { waiting: true, done: true }, preview: 'full' } });
  assert.equal(res.status, 200, res.body);
}

/** The list of sign-ins, as a browser signed in just now sees it. */
export async function signIns(ah: Ah): Promise<any[]> {
  return (await http(ah, 'GET', '/api/auth/overview', { cookie: await signIn(ah, 'looks') })).json().sessions;
}

export const leftAlone = (ah: Ah, phone: Phone) => until(async () => (await signIns(ah)).find((s) => s.id === phone.sessionId)?.alertsOnly, 15_000, 'only its alerts are left');
