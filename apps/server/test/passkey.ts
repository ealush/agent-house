// A passkey in software: enough of WebAuthn (an ES256 key, attestation "none") to register with a
// host and sign in to it over HTTP as a browser does, so tests hold sign-ins made with a real one.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { http } from './helpers.ts';

type Host = { port: number; localToken: () => string };
export type Passkey = { id: string; key: KeyObject; counter: number };

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest();
/** CBOR: a byte string of 24 to 255 bytes, its length in the shortest form (the host's reader wants that), and a text string under 24. */
const bytes = (b: Buffer) => Buffer.concat([Buffer.from([0x58, b.length]), b]);
const text = (s: string) => Buffer.concat([Buffer.from([0x60 + s.length]), Buffer.from(s)]);

const PRESENT_AND_VERIFIED = 0x05;
const WITH_CREDENTIAL = 0x40;

function authenticatorData(rpID: string, flags: number, counter: number, credential = Buffer.alloc(0)): Buffer {
  const count = Buffer.alloc(4);
  count.writeUInt32BE(counter);
  return Buffer.concat([sha256(rpID), Buffer.from([flags]), count, credential]);
}

const clientData = (type: string, challenge: string, host: Host) => Buffer.from(JSON.stringify({ type, challenge, origin: `http://localhost:${host.port}`, crossOrigin: false }));

const cookieOf = (set: string | string[] | undefined) => String(Array.isArray(set) ? set[0] : (set ?? '')).split(';')[0];

/** A new passkey's answer to a registration challenge. */
export function newPasskey(host: Host, challenge: string): { passkey: Passkey; response: object } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const id = randomBytes(16);
  // COSE: kty EC2, alg ES256, crv P-256, x, y.
  const cose = Buffer.concat([Buffer.from([0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21]), bytes(Buffer.from(x!, 'base64url')), Buffer.from([0x22]), bytes(Buffer.from(y!, 'base64url'))]);
  const credential = Buffer.concat([Buffer.alloc(16), Buffer.from([0, id.length]), id, cose]);
  const attestation = Buffer.concat([Buffer.from([0xa3]), text('fmt'), text('none'), text('attStmt'), Buffer.from([0xa0]), text('authData'), bytes(authenticatorData('localhost', PRESENT_AND_VERIFIED | WITH_CREDENTIAL, 0, credential))]);
  const passkey = { id: id.toString('base64url'), key: privateKey, counter: 0 };
  const response = {
    id: passkey.id,
    rawId: passkey.id,
    type: 'public-key',
    clientExtensionResults: {},
    response: { clientDataJSON: clientData('webauthn.create', challenge, host).toString('base64url'), attestationObject: attestation.toString('base64url'), transports: ['internal'] },
  };
  return { passkey, response };
}

/** A device set up with a setup code: its passkey, and the cookie it's signed in with from then on. */
export async function enrollPasskey(host: Host, label: string): Promise<{ passkey: Passkey; cookie: string }> {
  const code = (await http(host, 'POST', '/api/auth/code', { token: host.localToken(), body: {} })).json().code;
  const asked = await http(host, 'POST', '/api/auth/register/options', { body: { code } });
  if (asked.status !== 200) throw new Error(`no registration: ${asked.status} ${asked.body}`);
  const { challengeId, options } = asked.json();
  const { passkey, response } = newPasskey(host, options.challenge);
  const done = await http(host, 'POST', '/api/auth/register/verify', { body: { challengeId, response, label } });
  if (done.status !== 200) throw new Error(`passkey not registered: ${done.status} ${done.body}`);
  return { passkey, cookie: cookieOf(done.headers['set-cookie']) };
}

/** The passkey's answer to a sign-in challenge, sent whenever `send` is called. */
export async function answerWith(host: Host, passkey: Passkey, label: string) {
  const { challengeId, options } = (await http(host, 'POST', '/api/auth/login/options', { body: {} })).json();
  const data = authenticatorData('localhost', PRESENT_AND_VERIFIED, ++passkey.counter);
  const client = clientData('webauthn.get', options.challenge, host);
  const signature = sign('sha256', Buffer.concat([data, sha256(client)]), passkey.key);
  const response = {
    id: passkey.id,
    rawId: passkey.id,
    type: 'public-key',
    clientExtensionResults: {},
    response: { clientDataJSON: client.toString('base64url'), authenticatorData: data.toString('base64url'), signature: signature.toString('base64url') },
  };
  return { send: () => http(host, 'POST', '/api/auth/login/verify', { body: { challengeId, response, label } }) };
}

/** Signs a browser in with the passkey; returns its cookie. */
export async function signInWith(host: Host, passkey: Passkey, label: string): Promise<string> {
  const res = await (await answerWith(host, passkey, label)).send();
  if (res.status !== 200) throw new Error(`sign-in failed: ${res.status} ${res.body}`);
  return cookieOf(res.headers['set-cookie']);
}
