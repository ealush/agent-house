// The socket Apple is reached over refuses a server that can't prove its name: Cloudflare's runtime
// against servers on this machine, with certificates from an authority made here.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:tls';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NoAnswer, refusesBadCertificates } from '../src/certificates.ts';
import { worker } from './runtime.ts';

const dir = mkdtempSync(join(tmpdir(), 'ah-relay-tls-'));
const file = (name: string) => join(dir, name);
const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
const servers: Server[] = [];
let runtime: Awaited<ReturnType<typeof worker>>;

/** An authority; `signed` makes a server's certificate from it, for `name`. */
function authority(ca: string) {
  openssl('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', `${ca}.key`, '-out', `${ca}.pem`, '-subj', `/CN=${ca}`, '-days', '30', '-addext', 'basicConstraints=critical,CA:TRUE');
}
function signed(ca: string, as: string, name: string, dates: string[] = ['-days', '30']) {
  openssl('req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', `${as}.key`, '-out', `${as}.csr`, '-subj', `/CN=${name}`);
  writeFileSync(file(`${as}.ext`), `subjectAltName=DNS:${name}\nbasicConstraints=CA:FALSE\n`);
  openssl('x509', '-req', '-in', `${as}.csr`, '-CA', `${ca}.pem`, '-CAkey', `${ca}.key`, '-CAcreateserial', '-out', `${as}.pem`, '-extfile', `${as}.ext`, ...dates);
}
async function serving(as: string): Promise<number> {
  const s = createServer({ key: readFileSync(file(`${as}.key`)), cert: readFileSync(file(`${as}.pem`)) }, (c) => {
    c.on('error', () => {});
    c.once('data', () => c.end('HTTP/1.1 200 OK\r\n\r\n'));
  });
  s.on('tlsClientError', () => {});
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, 'localhost', r));
  return (s.address() as AddressInfo).port;
}

before(async () => {
  authority('trusted');
  authority('stranger');
  signed('trusted', 'good', 'localhost');
  signed('trusted', 'other', 'other.example');
  signed('trusted', 'old', 'localhost', ['-not_before', '20200101000000Z', '-not_after', '20210101000000Z']);
  signed('stranger', 'unknown', 'localhost');
  openssl('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', 'self.key', '-out', 'self.pem', '-subj', '/CN=localhost', '-days', '30', '-addext', 'subjectAltName=DNS:localhost');
  runtime = await worker(fileURLToPath(new URL('tlsDriver.ts', import.meta.url)), {}, { trust: readFileSync(file('trusted.pem'), 'utf8') });
});
after(async () => {
  await runtime?.stop();
  for (const s of servers) s.close();
  rmSync(dir, { recursive: true, force: true });
});
const talk = async (as: string) => (await fetch(`${runtime.origin}/?port=${await serving(as)}`)).json() as Promise<{ said?: string; refused?: string }>;

test('a certificate for its name, in date, from an authority it trusts: spoken to', async () => {
  assert.deepEqual(await talk('good'), { said: 'HTTP/1.1 200' });
});

for (const [as, why] of [['other', 'for another name'], ['old', 'out of date'], ['unknown', 'from an authority it doesn’t know'], ['self', 'signed by itself']] as const) {
  test(`a certificate ${why}: refused, with nothing said`, async () => {
    const { said, refused } = await talk(as);
    assert.equal(said, undefined);
    assert.match(refused!, /certificate/);
  });
}

test('a server that isn’t there is not one that was refused', async () => {
  const port = await serving('good');
  await new Promise<void>((r) => servers.pop()!.close(() => r()));
  assert.deepEqual(await (await fetch(`${runtime.origin}/?port=${port}`)).json(), { refused: 'not reached' });
});

test('the check says yes only when every bad one is refused', async () => {
  const bad = ['expired.badssl.com', 'wrong.host.badssl.com', 'self-signed.badssl.com'];
  const check = async (o: { takes?: string; silent?: string }) => (await refusesBadCertificates(async (host) => {
    if (host === o.silent) throw new NoAnswer('no answer in time');
    if (host !== o.takes) throw new Error('refused');
  })).refuses;
  assert.equal(await check({}), true);
  for (const host of bad) {
    assert.equal(await check({ takes: host }), false, host);
    assert.equal(await check({ silent: host }), false, `${host}: silence is no refusal`);
  }
});
