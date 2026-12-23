// What someone setting ah up for the first time is told, where it used to lead nowhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Gate } from '../server/gate.ts';
import { passkeysAvailable } from '../web/auth.ts';

const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));

/** `ah setup tailscale` where the only command on PATH is the given stand-in for tailscale, if any. */
function setupTailscale(tailscale?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-setup-'));
  try {
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    symlinkSync('/bin/sh', join(bin, 'sh'));
    if (tailscale) {
      writeFileSync(join(bin, 'tailscale'), `#!/bin/sh\n${tailscale}\n`);
      chmodSync(join(bin, 'tailscale'), 0o755);
    }
    const r = spawnSync(process.execPath, [CLI, 'setup', 'tailscale'], { encoding: 'utf8', env: { HOME: dir, PATH: bin, XDG_STATE_HOME: dir, XDG_CONFIG_HOME: dir } });
    return { status: r.status, said: r.stdout + r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('without a tailscale command, setup says to install it, not to look for a link', () => {
  const { status, said } = setupTailscale();
  assert.equal(status, 1);
  assert.match(said, /no `tailscale` command here/);
  assert.match(said, /tailscale\.com\/download/);
});

test('refused by tailscale, setup keeps its words and names the permission Linux needs', { skip: process.platform !== 'linux' }, () => {
  const { status, said } = setupTailscale('echo "Access denied: serve config denied" >&2; exit 1');
  assert.equal(status, 1);
  assert.match(said, /serve config denied/);
  assert.match(said, /sudo tailscale set --operator=\$USER/);
});

test('set up, it says nothing more', () => {
  const { status, said } = setupTailscale('echo "https://box.tail1234.ts.net"');
  assert.equal(status, 0);
  assert.doesNotMatch(said, /operator|Access denied/);
});

test('a page opened by number says which address works', () => {
  const at = (href: string, isSecureContext = true) => {
    const { hostname, port } = new URL(href);
    Object.assign(globalThis, { window: { PublicKeyCredential: function () {}, isSecureContext }, location: { hostname, port } });
    return passkeysAvailable();
  };
  try {
    assert.deepEqual(at('http://127.0.0.1:7681/'), { ok: false, why: 'Passkeys need a name, not an IP. Open http://localhost:7681 instead.' });
    assert.match(at('https://100.64.0.1/').why ?? '', /ts\.net address instead/);
    assert.equal(at('http://localhost:7681/').ok, true);
    assert.match(at('http://box.lan:7681/', false).why ?? '', /ah setup tailscale/);
  } finally {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'location');
  }
});

test('another Tailscale user is told whose account to use', () => {
  const gate = new Gate();
  const ask = (login?: string) => gate.check({ headers: { host: 'box.tail1234.ts.net', ...(login && { 'tailscale-user-login': login }) } } as never);
  gate.tailnet = { dnsName: 'box.tail1234.ts.net', owner: 'me@example.com' };
  const refused = ask('you@example.com');
  assert.ok(!refused.ok && refused.status === 403 && /sign in to Tailscale on this device/.test(refused.reason));
  assert.ok(!refused.ok && !refused.reason.includes('me@example.com'), 'never who that is');
  assert.equal(ask('me@example.com').ok, true);
});
