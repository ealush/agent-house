// `ah setup`, end to end: the real command in a home of its own, with stand-ins for everything it
// would change on the machine (systemctl, loginctl, sudo, tailscale) as the only programs on PATH.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pty from 'node-pty';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url)).replace(/\/$/, '');
const CLI = join(ROOT, 'bin/ah.js');
const linux = { skip: process.platform === 'linux' ? false : 'its stand-ins are for Linux; the Mac side is server/setup.test.ts' };

/** A new machine. Files under `is/` are its state: the stand-ins read and make them. */
async function machine(t: any, o: { tailscale?: 'absent' | 'running'; serve?: string } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ah-setup-'));
  const [bin, is] = [join(home, 'bin'), join(home, 'is')];
  for (const d of [bin, is, join(home, '.config/ah'), join(home, '.claude')]) mkdirSync(d, { recursive: true });
  const program = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${home}/ran"\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  // ah itself, once its service was started.
  const server = createServer((_, res) => {
    if (!existsSync(join(is, 'started'))) return void res.socket!.destroy();
    res.setHeader('content-type', 'application/json').end(JSON.stringify({ enabled: true, enrolled: false }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  writeFileSync(join(home, '.config/ah/config.json'), JSON.stringify({ port }));
  symlinkSync(process.execPath, join(bin, 'node'));
  program('git', 'echo git version 2.51.0');
  program('tmux', 'echo tmux 3.4');
  program('pnpm', 'echo 12.15.0');
  program('claude', '');
  program('loginctl', `case "$1" in show-user) [ -e ${is}/linger ] && echo Linger=yes || echo Linger=no;; enable-linger) : > ${is}/linger;; esac`);
  program('systemctl', `case "$*" in
    *show*) [ -e ${home}/.config/systemd/user/ah.service ] && echo LoadState=loaded || echo LoadState=not-found
      [ -e ${is}/started ] && echo ActiveState=active || echo ActiveState=inactive
      [ -e ${is}/enabled ] && echo UnitFileState=enabled || echo UnitFileState=disabled;;
    *enable*) : > ${is}/enabled;;
    *"start ah.service") while read -r l; do case "$l" in WorkingDirectory=/nowhere*) exit 0;; esac; done < ${home}/.config/systemd/user/ah.service; : > ${is}/started;;
  esac`);
  program('sudo', '"$@"');
  const web = (proxy: string) => `echo '{"Web":{"box.tail1234.ts.net:443":{"Handlers":{"/":{"Proxy":"${proxy}"}}}}}'`;
  const tailscale = `case "$*" in
    version) echo 1.90.0;;
    "status --json") [ -e ${is}/connected ] && echo '{"BackendState":"Running"}' || echo '{"BackendState":"NeedsLogin"}';;
    up*) : > ${is}/connected;;
    "debug prefs") [ -e ${is}/operator ] && echo '{"OperatorUser":"${userInfo().username}"}' || echo '{"OperatorUser":""}';;
    set*) : > ${is}/operator;;
    "serve status --json") if [ -e ${is}/served ]; then ${web(`http://127.0.0.1:${port}`)}; else ${o.serve ? web(o.serve) : "echo '{}'"}; fi;;
    "serve --bg"*) : > ${is}/served;;
  esac`;
  if (o.tailscale === 'running') {
    program('tailscale', tailscale);
    writeFileSync(join(is, 'connected'), '');
  } else {
    // Tailscale's installer, which setup runs through sh.
    writeFileSync(join(home, 'tailscale'), `#!/bin/sh\necho "tailscale $*" >> "${home}/ran"\n${tailscale}\n`);
    chmodSync(join(home, 'tailscale'), 0o755);
    program('sh', `/bin/ln -s ${home}/tailscale ${bin}/tailscale`);
  }
  const env = { HOME: home, PATH: bin, SHELL: '/nowhere/sh', XDG_STATE_HOME: join(home, '.local/state') };
  const run = (...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const p = spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('close', (code) => resolve({ code, out }));
    });
  const ran = () => (existsSync(join(home, 'ran')) ? readFileSync(join(home, 'ran'), 'utf8') : '');
  const unit = (name: string) => join(home, '.config/systemd/user', name);
  return { home, is, env, port, run, ran, unit };
}

test('a new machine is set up in one go, and a second run has nothing left to do', linux, async (t) => {
  const m = await machine(t);
  const first = await m.run('setup', '--yes');
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /ah setup will:\n/);
  assert.match(first.out, /public logs/, 'what is made public is said before it is done');
  assert.equal(readlinkSync(join(m.home, '.local/bin/ah')), CLI);
  assert.ok(existsSync(join(m.home, 'code')));
  const unit = readFileSync(m.unit('ah.service'), 'utf8');
  assert.match(unit, new RegExp(`^WorkingDirectory=${ROOT}$`, 'm'));
  assert.match(unit, new RegExp(`^Environment="PATH=${m.home}/bin:${m.home}/\\.local/bin:`, 'm'));
  assert.match(unit, /^KillMode=process$/m);
  assert.match(readFileSync(m.unit('ah-tmux.service'), 'utf8'), new RegExp(`^ExecStart="${m.home}/bin/tmux" start-server ";"`, 'm'));
  assert.match(readFileSync(join(m.home, '.claude/settings.json'), 'utf8'), /ah-hook\.js/);
  assert.match(m.ran(), /tailscale up --qr/);
  assert.match(m.ran(), new RegExp(`tailscale serve --bg --https=443 http://127\\.0\\.0\\.1:${m.port}`));
  assert.match(first.out, /Host address: https:\/\/box\.tail1234\.ts\.net/);
  assert.match(first.out, new RegExp(`open http://localhost:${m.port} and enter the code`));

  assert.match(first.out, /`ah` command: in ~\/\.local\/bin, which isn't on your PATH/);

  const before = m.ran();
  const again = await m.run('setup', '--yes');
  assert.equal(again.code, 0, again.out);
  assert.doesNotMatch(again.out, /Put the `ah` command/);
  assert.doesNotMatch(m.ran().slice(before.length), /systemctl .*(start|enable|reload)|sudo|tailscale (up|set|serve --bg)|enable-linger/);
});

test('without a yes it only says what it would do', linux, async (t) => {
  const m = await machine(t);
  const r = await m.run('setup');
  assert.equal(r.code, 1);
  assert.match(r.out, /Run ah in the background/);
  assert.match(r.out, /nothing was changed/);
  for (const f of ['.local/bin/ah', 'code', '.config/systemd', '.claude/settings.json']) assert.equal(existsSync(join(m.home, f)), false, f);
  assert.doesNotMatch(m.ran(), /sudo|enable|start|serve --bg/);
});

test('in a terminal it asks, and "n" changes nothing', linux, async (t) => {
  const m = await machine(t);
  const p = pty.spawn(process.execPath, [CLI, 'setup'], { env: m.env, cols: 200, rows: 50 });
  let out = '';
  let answered = false;
  p.onData((d) => {
    out += d;
    if (!answered && out.includes('Go ahead? [Y/n]')) {
      answered = true;
      p.write('n\r');
    }
  });
  const { exitCode } = await new Promise<{ exitCode: number }>((r) => p.onExit(r));
  assert.equal(exitCode, 0, out);
  assert.match(out, /Nothing was changed\./);
  assert.equal(existsSync(join(m.home, 'code')), false);
});

test('--no-tailscale leaves Tailscale out of it', linux, async (t) => {
  const m = await machine(t);
  const r = await m.run('setup', '--yes', '--no-tailscale');
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /[Tt]ailscale/);
  assert.doesNotMatch(m.ran(), /^(sh|sudo|tailscale) /m);
});

test('an address Tailscale already gives to something else is left alone', linux, async (t) => {
  const m = await machine(t, { tailscale: 'running', serve: 'http://127.0.0.1:3000' });
  const r = await m.run('setup', '--yes');
  assert.equal(r.code, 1);
  assert.match(r.out, /already gives this machine's address to http:\/\/127\.0\.0\.1:3000/);
  assert.doesNotMatch(m.ran(), /serve --bg/);
});

test('a service that was installed by hand runs as it is; one that cannot start is replaced, and kept', linux, async (t) => {
  const good = await machine(t, { tailscale: 'running' });
  mkdirSync(join(good.home, '.config/systemd/user'), { recursive: true });
  writeFileSync(good.unit('ah.service'), '[Service]\nWorkingDirectory=/somewhere/mine\n');
  const kept = await good.run('setup', '--yes', '--no-tailscale');
  assert.equal(kept.code, 0, kept.out);
  assert.match(kept.out, /Started the service that was already installed/);
  assert.equal(readFileSync(good.unit('ah.service'), 'utf8'), '[Service]\nWorkingDirectory=/somewhere/mine\n');

  const bad = await machine(t, { tailscale: 'running' });
  mkdirSync(join(bad.home, '.config/systemd/user'), { recursive: true });
  writeFileSync(bad.unit('ah.service'), '[Service]\nWorkingDirectory=/nowhere/at/all\n');
  const replaced = await bad.run('setup', '--yes', '--no-tailscale');
  assert.equal(replaced.code, 0, replaced.out);
  assert.match(readFileSync(bad.unit('ah.service.ah-backup'), 'utf8'), /\/nowhere\/at\/all/);
  assert.match(readFileSync(bad.unit('ah.service'), 'utf8'), /Written by `ah setup`/);
});

test('one started in a terminal is not doubled, and the rest is still done', linux, async (t) => {
  const m = await machine(t, { tailscale: 'running' });
  writeFileSync(join(m.is, 'started'), '');
  // Its service isn't what runs: systemd has none.
  writeFileSync(join(m.home, 'bin/systemctl'), `#!/bin/sh\necho "systemctl $*" >> "${m.home}/ran"\necho LoadState=not-found\necho ActiveState=inactive\n`);
  const r = await m.run('setup', '--yes');
  assert.equal(r.code, 1);
  assert.match(r.out, /started some other way/);
  assert.equal(existsSync(m.unit('ah.service')), false);
  assert.match(r.out, /https:\/\/box\.tail1234\.ts\.net/);
});

test('an `ah` that is something else is not replaced', linux, async (t) => {
  const m = await machine(t, { tailscale: 'running' });
  mkdirSync(join(m.home, '.local/bin'), { recursive: true });
  writeFileSync(join(m.home, '.local/bin/ah'), 'mine');
  const r = await m.run('setup', '--yes', '--no-tailscale');
  assert.equal(r.code, 1);
  assert.match(r.out, /is something else already/);
  assert.equal(readFileSync(join(m.home, '.local/bin/ah'), 'utf8'), 'mine');
});

test('what it does not install stops it before it starts', linux, async (t) => {
  const m = await machine(t);
  writeFileSync(join(m.home, 'bin/tmux'), '#!/bin/sh\nexit 127\n');
  const r = await m.run('setup', '--yes');
  assert.equal(r.code, 1);
  assert.match(r.out, /install this first.*\n\s+tmux/);
  assert.equal(existsSync(join(m.home, 'code')), false);
});
