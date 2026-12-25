#!/usr/bin/env node
// Puts the relay's two secrets in, for the owner of the Cloudflare and Apple accounts:
//
//   pnpm secrets <AuthKey_XXXXXXXXXX.p8> --team <team id> --keep <file outside any repository>
//   pnpm secrets … --rotate      # the next sealing key becomes the one in use, and a new next is made;
//                                # the last still opens its tickets
//   pnpm secrets … --drop-last   # until this: its tickets are refused (with --rotate: at once)
//
// The .p8 goes from its file to Cloudflare through wrangler's standard input: never an argument, a
// copy on disk or the screen. The sealing keys are made here the first time and kept in the file
// `--keep` names, the next one included, which the relay doesn't get: put that file somewhere offline.
import { spawnSync } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const stop = (why) => {
  console.error(why);
  process.exit(1);
};

let args;
try {
  args = parseArgs({ allowPositionals: true, options: { team: { type: 'string' }, keep: { type: 'string' }, 'key-id': { type: 'string' }, rotate: { type: 'boolean' }, 'drop-last': { type: 'boolean' } } });
} catch (err) {
  stop(err.message);
}
const { values, positionals } = args;
if (positionals.length !== 1 || !values.team || !values.keep) stop('usage: pnpm secrets <AuthKey_XXXXXXXXXX.p8> --team <team id> --keep <file outside any repository> [--key-id <id>] [--rotate] [--drop-last]');

// ---------- Apple's key
const keyId = values['key-id'] ?? /^AuthKey_([A-Z0-9]{10})\.p8$/.exec(basename(positionals[0]))?.[1];
if (!/^[A-Z0-9]{10}$/.test(keyId ?? '')) stop("The key's id isn't in the file's name (AuthKey_<id>.p8): add --key-id <id>.");
if (!/^[A-Z0-9]{10}$/.test(values.team)) stop('A team id is ten capital letters and digits.');
let pem;
try {
  const key = createPrivateKey(readFileSync(positionals[0], 'utf8'));
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error();
  pem = key.export({ type: 'pkcs8', format: 'pem' });
} catch {
  stop(`${positionals[0]} isn't an Apple push key that can be read.`);
}

// ---------- the sealing keys
const keep = resolve(values.keep);
for (let dir = dirname(keep); ; dir = dirname(dir)) {
  if (existsSync(join(dir, '.git'))) stop(`${dir} is a repository: the sealing keys must stay out of it.`);
  if (dir === dirname(dir)) break;
}
const make = (n) => {
  const { kty, crv, x, y, d } = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
  return { kid: `k${n}`, kty, crv, x, y, d };
};
let sealing;
const first = !existsSync(keep);
if (first) {
  if (values.rotate) stop(`${keep} isn't there: without it there's no next key to move to.`);
  sealing = { last: null, inUse: make(1), next: make(2) };
} else {
  try {
    sealing = JSON.parse(readFileSync(keep, 'utf8'));
    if (![sealing.inUse, sealing.next].every((k) => k.kid && k.d && k.x && k.y)) throw new Error();
  } catch {
    stop(`${keep} is there and isn't a file of this script's: nothing was changed.`);
  }
  if (values.rotate) sealing = { last: sealing.inUse, inUse: sealing.next, next: make(Number(sealing.next.kid.slice(1)) + 1) };
  if (values['drop-last']) sealing.last = null;
}
if (first || values.rotate || values['drop-last']) {
  // On disk before Cloudflare has them: a key only the relay knows couldn't be put back.
  mkdirSync(dirname(keep), { recursive: true, mode: 0o700 });
  writeFileSync(`${keep}.part`, `${JSON.stringify(sealing, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${keep}.part`, keep);
}

// ---------- to Cloudflare
const secrets = {
  APPLE_KEY: JSON.stringify({ teamId: values.team, keyId, key: pem }),
  // The last one still opens its tickets until it's dropped; the next stays here.
  SEALING_KEYS: JSON.stringify([sealing.inUse, sealing.last].filter(Boolean)),
};
const wrangler = process.env.RELAY_WRANGLER ?? join(here, '..', 'node_modules', '.bin', 'wrangler');
const put = spawnSync(wrangler, ['secret', 'bulk', '-c', join(here, '..', 'wrangler.jsonc')], { input: JSON.stringify(secrets), stdio: ['pipe', 'inherit', 'inherit'] });
if (put.status !== 0) stop(`wrangler didn't put them in. ${keep} has the sealing keys; run this again${values.rotate ? ' without --rotate' : ''}.`);

const point = (k) => Buffer.concat([Buffer.from([4]), Buffer.from(k.x, 'base64url'), Buffer.from(k.y, 'base64url')]).toString('base64url');
console.log(`
The relay has Apple's key and sealing key ${sealing.inUse.kid}${sealing.last ? ` (and ${sealing.last.kid}, for the tickets already made)` : ''}.
${keep} has the sealing keys, ${sealing.next.kid} too, which only that file has: keep it offline.

The public halves, for the app:
  ${sealing.inUse.kid}  ${point(sealing.inUse)}
  ${sealing.next.kid}  ${point(sealing.next)}`);
