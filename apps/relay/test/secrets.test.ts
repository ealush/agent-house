// The owner's one command, with a stand-in for wrangler: what Cloudflare gets, what stays here, and
// that Apple's key is seen nowhere on the way.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openTicket } from '../src/ticket.ts';
import { sealTicket, senderOf } from '../../../packages/protocol/push.mjs';

const script = fileURLToPath(new URL('../scripts/secrets.mjs', import.meta.url));
const pem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const words = pem.split('\n')[1]!;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ah-secrets-'));
  writeFileSync(join(dir, 'AuthKey_ABCDE12345.p8'), pem);
  // Keeps what it was told, and by which way.
  writeFileSync(join(dir, 'wrangler'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${dir}/args'\ncat > '${dir}/stdin'\nexit \${WRANGLER_EXIT:-0}\n`, { mode: 0o755 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const keep = () => join(dir, 'keep', 'sealing.json');
function run(args: string[] = [], { key = 'AuthKey_ABCDE12345.p8', to = keep(), exit = '0' } = {}) {
  const r = spawnSync(process.execPath, [script, join(dir, key), '--team', 'TEAM000001', '--keep', to, ...args], { encoding: 'utf8', env: { ...process.env, RELAY_WRANGLER: join(dir, 'wrangler'), WRANGLER_EXIT: exit } });
  const put = existsSync(join(dir, 'stdin')) ? JSON.parse(readFileSync(join(dir, 'stdin'), 'utf8')) : null;
  return { status: r.status, said: r.stdout + r.stderr, put, args: put && readFileSync(join(dir, 'args'), 'utf8'), kept: existsSync(to) ? JSON.parse(readFileSync(to, 'utf8')) : null };
}

test('both secrets go in by standard input, and the next sealing key stays here', async () => {
  const r = run();
  assert.equal(r.status, 0, r.said);
  assert.deepEqual(JSON.parse(r.put.APPLE_KEY), { teamId: 'TEAM000001', keyId: 'ABCDE12345', key: pem });
  assert.match(r.args!, /^secret\nbulk\n-c\n.*wrangler\.jsonc\n$/);
  for (const seen of [r.said, r.args!, readFileSync(keep(), 'utf8')]) assert.ok(!seen.includes(words));
  assert.deepEqual(JSON.parse(r.put.SEALING_KEYS), [r.kept.inUse]);
  assert.ok(!r.put.SEALING_KEYS.includes(r.kept.next.d));
  for (const k of [r.kept.inUse, r.kept.next]) assert.ok(!r.said.includes(k.d));
  assert.equal(statSync(keep()).mode & 0o777, 0o600);

  // The public halves it prints are what the app seals to, and the relay opens that.
  const [, kid, publicKey] = /^  (k1)  ([\w-]{87})$/m.exec(r.said)!;
  const sender = Buffer.alloc(32, 7).toString('base64url');
  const ticket = sealTicket({ kid: kid!, publicKey: publicKey! }, { v: 1, token: 'ab'.repeat(32), env: 'production', sender: senderOf(sender), iat: Math.floor(Date.now() / 1000) });
  assert.equal((await openTicket(ticket, sender, JSON.parse(r.put.SEALING_KEYS))).environment, 'production');
});

test('run again it changes no sealing key; --rotate moves to the next and keeps the last', () => {
  const first = run().kept;
  assert.deepEqual(run().kept, first);
  const r = run(['--rotate']);
  assert.deepEqual([r.kept.last, r.kept.inUse, r.kept.next.kid], [first.inUse, first.next, 'k3']);
  assert.deepEqual(JSON.parse(r.put.SEALING_KEYS).map((k: { kid: string }) => k.kid), ['k2', 'k1']);
  assert.deepEqual(JSON.parse(run(['--rotate']).put.SEALING_KEYS).map((k: { kid: string }) => k.kid), ['k3', 'k2']);
});

test('--drop-last retires the last key, at once when a key leaked', () => {
  run();
  run(['--rotate']);
  const kids = (r: ReturnType<typeof run>) => JSON.parse(r.put.SEALING_KEYS).map((k: { kid: string }) => k.kid);
  const dropped = run(['--drop-last']);
  assert.deepEqual([kids(dropped), dropped.kept.last, dropped.kept.next.kid], [['k2'], null, 'k3']);
  assert.deepEqual(kids(run()), ['k2']);
  assert.deepEqual(kids(run(['--rotate', '--drop-last'])), ['k3']);
});

test('when wrangler fails the sealing keys are kept, and it says how to go on', () => {
  const r = run([], { exit: '1' });
  assert.equal(r.status, 1);
  assert.match(r.said, /run this again\./);
  assert.ok(r.kept.next.d);
  assert.deepEqual(run().kept, r.kept);
});

test('nothing is made or sent for what isn’t right', () => {
  writeFileSync(join(dir, 'AuthKey_BADBADBAD1.p8'), 'not a key');
  writeFileSync(join(dir, 'AuthKey_P384P384P3.p8'), generateKeyPairSync('ec', { namedCurve: 'P-384' }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
  writeFileSync(join(dir, 'renamed.p8'), pem);
  writeFileSync(join(dir, 'mine.json'), '{"mine":true}');
  mkdirSync(join(dir, 'repo', '.git'), { recursive: true });
  for (const [why, r] of [
    [/isn't an Apple push key/, run([], { key: 'AuthKey_BADBADBAD1.p8' })],
    [/isn't an Apple push key/, run([], { key: 'AuthKey_P384P384P3.p8' })],
    [/isn't an Apple push key/, run([], { key: 'AuthKey_NOTTHERE00.p8' })],
    [/add --key-id/, run([], { key: 'renamed.p8' })],
    [/must stay out of it/, run([], { to: join(dir, 'repo', 'deep', 'sealing.json') })],
    [/nothing was changed/, run([], { to: join(dir, 'mine.json') })],
    [/no next key/, run(['--rotate'])],
    [/usage/, run(['more'])],
  ] as const) {
    assert.equal(r.status, 1);
    assert.match(r.said, why);
    assert.equal(r.put, null, String(why));
    assert.ok(!r.said.includes(words));
  }
  assert.equal(readFileSync(join(dir, 'mine.json'), 'utf8'), '{"mine":true}');
  assert.equal(existsSync(keep()), false);
  assert.equal(run(['--key-id', 'ABCDE12345'], { key: 'renamed.p8' }).status, 0);
});
