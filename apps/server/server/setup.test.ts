import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diagnose, type Machine } from './doctor.ts';
import { launchdJobs, systemdUnits } from './service.ts';
import { blockers, carryOut, ending, plan, type Hands } from './setup.ts';

/** A Mac without ah's service: launchd, Tailscale's app and Homebrew are stand-ins. */
function mac(o: { tailscale?: 'absent' | 'signed out' | 'running'; launchd?: 'refuses' } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ah-mac-'));
  mkdirSync(join(home, 'bin'));
  symlinkSync(process.execPath, join(home, 'bin/node'));
  for (const f of ['tmux', 'pnpm', 'git']) {
    writeFileSync(join(home, 'bin', f), '#!/bin/sh\n');
    chmodSync(join(home, 'bin', f), 0o755);
  }
  const jobs = new Set<string>();
  const ran: string[] = [];
  const said: string[] = [];
  let tailscale = o.tailscale ?? 'running';
  let served = false;
  const ok = (out = '') => ({ code: 0, out });
  const no = { code: 1, out: '' };
  const m: Machine = {
    platform: 'darwin',
    user: 'me',
    uid: 501,
    root: '/Users/me/code/ah',
    port: 7681,
    node: 'v26.1.0',
    exists: () => true,
    has: () => true,
    run: async (command, args) => {
      const line = [command, ...args].join(' ');
      if (command === 'launchctl') ran.push(line);
      if (args[0] === 'bootstrap') return o.launchd === 'refuses' || !existsSync(args[2]) ? no : (jobs.add(args[2].match(/([^/]+)\.plist$/)![1]), ok());
      if (args[0] === 'print') return jobs.has(args[1].split('/').pop()!) ? ok('state = running') : no;
      if (args[0] === 'bootout') return jobs.delete(args[1].split('/').pop()!) ? ok() : no;
      if (command === 'tailscale' && tailscale === 'absent') return null;
      if (line === 'tailscale status --json') return ok(JSON.stringify({ BackendState: tailscale === 'running' ? 'Running' : 'NeedsLogin' }));
      if (line === 'tailscale serve status --json') return ok(served ? '{"Web":{"mac.tail1234.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:7681"}}}}}' : '{}');
      if (args[0] === '--version' || args[0] === '-V') return ok('v26.1.0');
      return ok();
    },
    server: async () => (jobs.has('dev.ealush.ah') ? { enabled: true, enrolled: false } : null),
    hooks: () => ({ claude: { wired: 7, of: 7, file: '' }, codex: { wired: true, otherNotify: false, file: '' } }),
    hub: null,
    waiting: null,
    tailscale: 'tailscale',
    projectRoots: ['~/code'],
    agents: [{ id: 'claude', name: 'Claude Code', command: 'claude' }],
  };
  const h: Hands = {
    home,
    path: join(home, 'bin'),
    env: {},
    say: (l) => void said.push(l),
    show: async (command, args) => {
      const line = [command, ...args].join(' ');
      ran.push(line);
      if (command === 'brew') tailscale = 'signed out';
      if (command === 'open') tailscale = 'running';
      if (line.startsWith('tailscale serve')) served = true;
      return 0;
    },
    patience: { server: 200, signIn: 200 },
  };
  return { m, h, home, ran, said };
}
const setUp = async ({ m, h }: ReturnType<typeof mac>, tailscale = true) => carryOut(plan(await diagnose(m), m, h, { tailscale }), h);

test('on a Mac: launchd runs it, Tailscale comes from Homebrew, and nothing asks for sudo', async () => {
  const x = mac({ tailscale: 'absent' });
  assert.deepEqual(await setUp(x), [], x.said.join('\n'));
  assert.deepEqual(x.ran.filter((l) => !l.startsWith('launchctl')), ['brew install --cask tailscale-app', 'open -a Tailscale', 'tailscale serve --bg --https=443 http://127.0.0.1:7681']);
  const job = readFileSync(join(x.home, 'Library/LaunchAgents/dev.ealush.ah.plist'), 'utf8');
  assert.match(job, /<string>\/Users\/me\/code\/ah<\/string>/);
  assert.match(await ending(x.m, 'ABCDE-FGHIJ', { tailscale: true }), /enter this code: ABCDE-FGHIJ[^]*Host address: https:\/\/mac\.tail1234\.ts\.net/);
  // Again: nothing to do.
  assert.deepEqual(plan(await diagnose(x.m), x.m, x.h, { tailscale: true }), []);
});

test("tmux's job is never unloaded: sessions live in it", async () => {
  const x = mac();
  await setUp(x);
  assert.equal(x.ran.some((l) => /bootout.*ah-tmux/.test(l)), false);
});

test('a refusal is said, what needs it is skipped, and the end says how to go on', async () => {
  const x = mac({ launchd: 'refuses' });
  assert.deepEqual(await setUp(x), ['service']);
  assert.match(x.said.join('\n'), /✗ launchd refused/);
  assert.match(await ending(x.m, null, { tailscale: true }), /Run `ah setup` again/);

  const out = mac({ tailscale: 'signed out' });
  out.h.show = async () => 1;
  assert.deepEqual(await setUp(out), ['tailscale', 'address']);
  assert.match(out.said.join('\n'), /Skipped/);
});

test('a machine that runs sessions for another gets no address of its own', async () => {
  const x = mac();
  x.m.hub = 'https://hub.tail1234.ts.net';
  assert.deepEqual(plan(await diagnose(x.m), x.m, x.h, { tailscale: true }).map((s) => s.id), ['service']);
});

const odd = { home: '/Users/a&b', root: '/Users/a&b/my 100% "ah"', nodeDir: '/opt/node/bin', tmux: '/opt/my tools/tmux', path: '/opt/node/bin:/usr/bin', env: { XDG_STATE_HOME: '/x y' } };

test('odd folder names reach systemd as they are', () => {
  const { ah, tmux } = systemdUnits(odd, '/units');
  assert.match(ah.text, /^WorkingDirectory=\/Users\/a&b\/my 100%% "ah"$/m);
  assert.match(ah.text, /^Environment="PATH=\/opt\/node\/bin:\/usr\/bin"\nEnvironment="XDG_STATE_HOME=\/x y"$/m);
  assert.match(tmux.text, /^ExecStart="\/opt\/my tools\/tmux" start-server ";" set-option -s exit-empty off$/m);
  const verify = spawnSync('systemd-analyze', ['--version']);
  if (verify.error) return;
  const dir = mkdtempSync(join(tmpdir(), 'ah-units-'));
  const real = systemdUnits({ ...odd, root: dir, tmux: '/bin/sh' }, dir);
  for (const f of [real.ah, real.tmux]) writeFileSync(f.path, f.text);
  const said = spawnSync('systemd-analyze', ['--user', 'verify', real.ah.path], { encoding: 'utf8' });
  assert.doesNotMatch(said.stderr, new RegExp(`${dir}.*(Unknown|Invalid|Failed to parse|ignoring)`), said.stderr);
});

test("a Mac's jobs are valid, and say how ah restarts and stops itself there", () => {
  const { ah, tmux } = launchdJobs(odd);
  assert.match(ah.text, /<string>\/Users\/a&amp;b\/my 100% "ah"<\/string>/);
  for (const key of ['AH_RESTART_CMD', 'AH_STOP_CMD', 'AH_START_CMD', 'AH_UPDATE_LOG_CMD']) assert.match(ah.text, new RegExp(`<key>${key}</key>`));
  if (process.platform !== 'darwin') return;
  for (const f of [ah, tmux]) {
    const lint = spawnSync('plutil', ['-lint', '-'], { input: f.text, encoding: 'utf8' });
    assert.equal(lint.status, 0, lint.stdout);
  }
});

test('pnpm is needed before the first build, and not after it', async () => {
  const x = mac();
  const run = x.m.run;
  x.m.run = async (c, args) => (c === 'pnpm' ? null : run(c, args));
  assert.deepEqual(blockers(await diagnose(x.m)), []);
  x.m.exists = (p) => !p.endsWith('dist/index.html');
  assert.deepEqual(blockers(await diagnose(x.m)).map((c) => c.id), ['pnpm']);
});
