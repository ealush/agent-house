// Apple's push service, as far as the relay can tell: HTTP/2 only, and it checks the signature, the
// headers and the size the way Apple's documentation says it does.
import { createServer } from 'node:http2';
import { verify, type KeyObject } from 'node:crypto';
import type { AddressInfo } from 'node:net';

export type Got = { path: string; headers: Record<string, unknown>; body: string; connection: number };

export async function standIn(o: { publicKey: KeyObject; teamId: string; keyId: string; topic: string }) {
  const got: Got[] = [];
  /** What it says to the next ones instead, by device token. */
  const says = new Map<string, [number, string]>();
  let connections = 0;
  const server = createServer({ settings: { maxConcurrentStreams: 1 } });
  server.on('session', (s) => {
    const connection = ++connections;
    s.on('stream', (stream, headers) => {
      let body = '';
      stream.setEncoding('utf8').on('data', (d) => (body += d)).on('end', () => {
        const path = String(headers[':path']);
        got.push({ path, headers: { ...headers }, body, connection });
        const [status, reason] = says.get(path.split('/').at(-1)!) ?? judge(headers, body);
        stream.respond({ ':status': status, 'apns-id': '00000000-0000-0000-0000-000000000000' }, { endStream: !reason });
        if (reason) stream.end(JSON.stringify({ reason }));
      });
    });
  });
  function judge(headers: Record<string, unknown>, body: string): [number, string] {
    const jwt = String(headers.authorization ?? '').match(/^bearer (([\w-]+)\.([\w-]+))\.([\w-]+)$/);
    if (!jwt) return [403, 'MissingProviderToken'];
    const read = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString());
    const [head, claims] = [read(jwt[2]!), read(jwt[3]!)];
    if (head.alg !== 'ES256' || head.kid !== o.keyId || claims.iss !== o.teamId || !verify('sha256', Buffer.from(jwt[1]!), { key: o.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(jwt[4]!, 'base64url'))) return [403, 'InvalidProviderToken'];
    if (Math.abs(Date.now() / 1000 - claims.iat) > 3600) return [403, 'ExpiredProviderToken'];
    if (headers['apns-topic'] !== o.topic) return [400, 'TopicDisallowed'];
    if (body.length > 4096) return [413, 'PayloadTooLarge'];
    return [200, ''];
  }
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { address: `127.0.0.1:${(server.address() as AddressInfo).port}`, got, says, stop: () => new Promise<void>((r) => server.close(() => r())) };
}
