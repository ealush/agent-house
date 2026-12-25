// The box: an alert's words, sealed by this host for one sign-in of the app, so that whoever carries
// it (the relay, Apple) can't read it. The format is in packages/protocol/README.md; the app's
// notification extension opens it.
import { createCipheriv, hkdfSync, randomBytes } from 'node:crypto';

/** `alert`: words to show. `quiet`: what the app takes in without showing anything. */
export type BoxKind = 'alert' | 'quiet';

/** Every box is this long inside, whatever it says: its size tells nobody which alert it is. */
const INSIDE = 2048;
const INFO = 'agent-house push box v1';
const LONGEST = INSIDE - 2;

type Payload = { aps: { alert?: { title: string; body?: string } } & Record<string, unknown>; ah?: object };

/** The most of `text` that `fits`, cut between characters and marked as cut; '' when not even the mark does. */
function cut(text: string, fits: (t: string) => boolean): string {
  if (fits(text)) return text;
  const chars = [...text];
  let [least, most] = [0, chars.length];
  while (least < most) {
    const n = Math.ceil((least + most) / 2);
    if (fits(`${chars.slice(0, n).join('')}…`)) least = n;
    else most = n - 1;
  }
  return least ? `${chars.slice(0, least).join('')}…` : '';
}

/**
 * Seals `payload`, what a host with an Apple key of its own would send Apple (apnsPayload), with the
 * time it was: the app doesn't take an old one for new. Words that don't fit are cut, the body first.
 */
export function sealBox(secret: Buffer, kind: BoxKind, payload: Payload, now = Date.now(), nonce = randomBytes(12)): string {
  if (secret.length !== 32) throw new Error('a push secret is 32 bytes');
  const write = (aps: Payload['aps']) => Buffer.from(JSON.stringify({ v: 1, at: Math.floor(now / 1000), ...payload, aps }));
  let { aps } = payload;
  const fits = (a: Payload['aps']) => write(a).length <= LONGEST;
  if (aps.alert && !fits(aps)) {
    const { title, body = '' } = aps.alert;
    const said = (t: string, b: string) => ({ ...payload.aps, alert: { title: t, ...(b ? { body: b } : {}) } });
    const shortTitle = cut(title, (t) => fits(said(t, '')));
    aps = said(shortTitle, cut(body, (b) => fits(said(shortTitle, b))));
  }
  const inside = write(aps);
  if (inside.length > LONGEST) throw new Error('an alert too long to seal');
  const padded = Buffer.alloc(INSIDE);
  padded.writeUInt16BE(inside.length, 0);
  inside.copy(padded, 2);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(hkdfSync('sha256', secret, '', INFO, 32)), nonce);
  cipher.setAAD(Buffer.from(`ah-push/1/${kind}`));
  return Buffer.concat([nonce, cipher.update(padded), cipher.final(), cipher.getAuthTag()]).toString('base64url');
}
