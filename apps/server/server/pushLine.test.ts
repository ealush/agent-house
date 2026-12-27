// Whether an alert may have been shown is told by the connection it went by: tried here over real ones.
import { after, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createECDH, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';

const dir = mkdtempSync(join(tmpdir(), 'ah-line-'));
process.env.XDG_STATE_HOME = dir;
const [key, cert] = ['key.pem', 'cert.pem'].map((f) => join(dir, f));
execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
tls.setDefaultCACertificates([...tls.getCACertificates('default'), readFileSync(cert, 'utf8')]);
const { Push } = await import('./push.ts');

const ec = createECDH('prime256v1');
const keys = { p256dh: ec.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') };
const real = (ms: number) => new Promise((r) => setInterval(r, ms).unref());
async function until(so: () => boolean, what: () => string) {
  for (let n = 0; !so(); n++) {
    if (n > 1000) assert.fail(what());
    await real(10);
  }
}

const open = new Set<Socket>();
const kept = (socket: Socket) => (open.add(socket), socket.on('error', () => {}));
const servers: Server[] = [];
async function up(server: Server) {
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, 'localhost', ok));
  return (server.address() as AddressInfo).port;
}
after(() => {
  for (const socket of open) socket.destroy();
  for (const server of servers) server.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A push service that takes what it gets, and answers when `answers`. */
async function service() {
  const it = { heard: 0, answers: false, port: 0 };
  const server = createTlsServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => void req.resume().on('end', () => { it.heard++; if (it.answers) res.writeHead(201).end(); }));
  server.on('connection', kept);
  it.port = await up(server);
  return it;
}

/** A way to a push service that holds back its half of the handshake until `through`. */
async function slowTo(push: { port: number }) {
  const it = { held: [] as Array<() => void>, holds: true, port: 0, through: () => it.held.splice(0).forEach((go) => go()) };
  it.port = await up(createServer((socket) => {
    const on = kept(connect(push.port, 'localhost'));
    kept(socket).pipe(on);
    if (!it.holds) return void on.pipe(socket);
    on.once('readable', () => it.held.push(() => on.pipe(socket)));
  }));
  return it;
}

/** ah with one session, and a clock of its own. */
function host(t: TestContext, endpoints: string[]) {
  t.mock.method(console, 'error', () => {});
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 9e11 });
  for (const file of ['push.json', 'push-told.json']) rmSync(join(dir, 'ah', file), { force: true });
  const push = new Push();
  for (const endpoint of endpoints) push.subscribe({ endpoint, keys }, { waiting: true, done: false }, 'Pixel');
  const look = (status: string) => push.observe([{ uid: 'u', id: '@1', name: 'u', project: 'p', agent: 'claude', command: 'claude', status, waitingSince: 9e8, lastAskAt: 9e8 } as any]);
  look('busy');
  /** No answer in time, and then long enough for the next try. */
  const givesUp = async () => {
    t.mock.timers.tick(30_000);
    await real(10);
    t.mock.timers.tick(3_600_000);
  };
  return { push, look, givesUp };
}

test('a network that swallows everything has no alert: ah goes on trying, and goes on taking back one that stands; a push service that heard it and never answers has three', async (t) => {
  let swallowed = 0;
  const nowhere = await up(createServer((socket) => kept(socket).once('data', () => swallowed++)));
  const silent = await service();
  const lost = `https://localhost:${nowhere}/lost`;
  const { push, look, givesUp } = host(t, [lost, `https://localhost:${silent.port}/silent`]);
  const see = async (status: string, more: [number, number]) => {
    const want = [swallowed + more[0], silent.heard + more[1]];
    look(status);
    await until(() => swallowed >= want[0] && silent.heard >= want[1], () => `${[swallowed, silent.heard]}, not ${want}`);
    await real(20);
    assert.deepEqual([swallowed, silent.heard], want);
    await givesUp();
  };
  for (let n = 0; n < 3; n++) await see('waiting', [1, 1]);
  for (let n = 0; n < 3; n++) await see('waiting', [1, 0]);
  // It took one after all, and then its network goes: what takes that back goes on being tried too.
  (push as any).webAlerted.get('u').endpoints.add(lost);
  for (let n = 0; n < 3; n++) await see('busy', [1, 1]);
  for (let n = 0; n < 3; n++) await see('busy', [1, 0]);
});

test('a handshake that ends after ah gave up carries nothing: what is tried again was never shown', async (t) => {
  const push = await service();
  const slow = await slowTo(push);
  const { look, givesUp } = host(t, [`https://localhost:${slow.port}/slow`]);
  for (let n = 1; n <= 5; n++) {
    look('waiting');
    await until(() => slow.held.length === 1, () => `try ${n} never came`);
    await givesUp();
    slow.through();
    await real(100);
    assert.equal(push.heard, 0, `try ${n} was shown after all`);
  }
  slow.holds = false;
  push.answers = true;
  look('waiting');
  await until(() => push.heard === 1, () => 'the one that gets there');
});

/** ah on a host told to use a proxy (Node reads that as it starts), sending one alert; what came of it, and whether it still knows the browser. */
async function byProxy(endpoint: string, answer: (req: { url?: string }, socket: Socket) => void, silent?: () => boolean, { env = {}, given = () => {} }: { env?: object; given?: () => void } = {}) {
  let asked = 0;
  const proxy = createHttpServer();
  proxy.on('connection', kept);
  proxy.on('connect', (req, socket) => (asked++, answer(req, socket as Socket)));
  const url = `http://localhost:${await up(proxy)}`;
  const code = `
    import { mock } from 'node:test';
    import { readFileSync } from 'node:fs';
    import tls from 'node:tls';
    tls.setDefaultCACertificates([readFileSync(${JSON.stringify(cert)}, 'utf8')]);
    console.error = () => {};
    const { Push } = await import(${JSON.stringify(new URL('./push.ts', import.meta.url).href)});
    mock.timers.enable({ apis: ['setTimeout'] });
    process.stdin.once('data', () => mock.timers.tick(30_000));
    const push = new Push();
    const device = { subscription: ${JSON.stringify({ endpoint, keys })}, events: { waiting: true, done: false }, label: 'Pixel', at: 0 };
    push.subscribe(device.subscription, device.events, device.label);
    const went = await push.deliver(device.subscription.endpoint, device, '{}', 'high');
    console.log(went, !!push.settings(device.subscription.endpoint));
    // What was given up on has time to get there all the same.
    setInterval(() => process.exit(0), 300);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, XDG_STATE_HOME: mkdtempSync(join(dir, 'proxy-')), NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: url, https_proxy: url, NO_PROXY: '', no_proxy: '', ...env }, stdio: ['pipe', 'pipe', 'ignore'], timeout: 30_000 });
  let said = '';
  child.stdout.on('data', (d) => (said += d, given()));
  const done = new Promise((ok) => child.on('close', ok));
  if (silent) await until(silent, () => 'nothing got through'), await real(50), child.stdin.write('now\n');
  await done;
  return { asked, said: said.trim() };
}
const lets = (req: { url?: string }, socket: Socket) => {
  const on = kept(connect(Number(req.url!.split(':')[1]), 'localhost', () => (socket.write('HTTP/1.1 200 OK\r\n\r\n'), on.pipe(socket).pipe(on))));
};

test('alerts go by the proxy the host is told to use, and only one that got through it may have been shown', { timeout: 60_000 }, async () => {
  const takes = await service();
  takes.answers = true;
  const silent = await service();
  const unchecked = await service();
  const at = (s: { port: number }) => `https://localhost:${s.port}/by-proxy`;
  const behind = await service();
  const slow = await slowTo(behind);
  const [taken, heard, trusting, late, refused] = await Promise.all([
    byProxy(at(takes), lets),
    byProxy(at(silent), lets, () => silent.heard === 1),
    // A host that checks no certificates: it got there all the same.
    byProxy(at(unchecked), lets, () => unchecked.heard === 1, { env: { NODE_TLS_REJECT_UNAUTHORIZED: '0' } }),
    byProxy(at(slow), lets, () => slow.held.length === 1, { given: slow.through }),
    // The proxy's own refusal isn't the push service's word that the browser is gone.
    byProxy(at(takes), (_, socket) => socket.end('HTTP/1.1 410 Gone\r\n\r\n')),
  ]);
  assert.deepEqual({ taken, heard, trusting, late, refused }, {
    taken: { asked: 1, said: 'taken true' },
    heard: { asked: 1, said: 'unsure true' },
    trusting: { asked: 1, said: 'unsure true' },
    late: { asked: 1, said: 'away true' },
    refused: { asked: 1, said: 'away true' },
  });
  assert.deepEqual([takes.heard, behind.heard], [1, 0]);
});
