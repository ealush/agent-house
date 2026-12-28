import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describe, diagnose, type Machine } from './doctor.ts';
import { MAC_APP_CLI, tailscaleBin } from './tailscale.ts';

type Said = Record<string, { code: number; out: string } | null>;
const ok = (out = '') => ({ code: 0, out });
const no = { code: 1, out: '' };

/** A machine with everything in place; `said` changes what a command answers there ("git --version"). */
function machine(platform: 'linux' | 'darwin', said: Said = {}, o: Partial<Machine> & { without?: string[] } = {}): Machine {
  const answers: Said = {
    'xcode-select -p': ok('/Library/Developer/CommandLineTools'),
    'git --version': ok('git version 2.51.0 (Apple Git-157)'),
    'tmux -V': ok('tmux 3.4'),
    'pnpm --version': ok('12.15.0'),
    'systemctl --user show ah.service -p LoadState,ActiveState,UnitFileState': ok('LoadState=loaded\nActiveState=active\nUnitFileState=enabled\n'),
    'loginctl show-user me -p Linger': ok('Linger=yes\n'),
    'launchctl print gui/501/dev.ealush.ah': ok('state = running'),
    'gh auth token': ok('gho_secret'),
    'tailscale status --json': ok('{"BackendState":"Running"}'),
    'tailscale debug prefs': ok('{"OperatorUser":"me"}'),
    'tailscale serve status --json': ok('{"Web":{"box.tail1234.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:7681"}}}}}'),
    ...said,
  };
  return {
    platform,
    user: 'me',
    uid: 501,
    root: '~/code/ah',
    port: 7681,
    node: 'v26.1.0',
    exists: () => true,
    has: (c) => !o.without?.includes(c),
    run: async (c, args) => {
      const line = [c, ...args].join(' ');
      assert.ok(line in answers, `asked something unexpected: ${line}`);
      return answers[line];
    },
    server: async () => ({ enabled: true, enrolled: true }),
    hooks: () => ({ claude: { wired: 7, of: 7, file: '' }, codex: { wired: true, otherNotify: false, file: '' } }),
    hub: null,
    waiting: null,
    tailscale: 'tailscale',
    projectRoots: ['~/code'],
    agents: [{ id: 'claude', name: 'Claude Code', command: 'claude' }, { id: 'codex', name: 'Codex', command: 'codex' }],
    ...o,
  };
}
const missing = async (m: Machine) => Object.fromEntries((await diagnose(m)).checks.filter((c) => c.state === 'missing').map((c) => [c.id, c.fix]));

test('a machine with everything has nothing to do, on Linux and on a Mac', async () => {
  for (const platform of ['linux', 'darwin'] as const) {
    const r = await diagnose(machine(platform));
    assert.deepEqual(r.checks.filter((c) => c.state !== 'ok'), []);
    assert.equal(r.ok, true);
    assert.match(describe(r), /Everything is in place\./);
  }
});

test("GitHub's token is never in the report", async () => {
  assert.doesNotMatch(JSON.stringify(await diagnose(machine('linux'))), /gho_/);
});

test('a new Linux machine: each thing missing has its command', async () => {
  const m = machine('linux', {
    'tmux -V': null,
    'pnpm --version': null,
    'systemctl --user show ah.service -p LoadState,ActiveState,UnitFileState': ok('LoadState=not-found\nActiveState=inactive\nUnitFileState=\n'),
    'loginctl show-user me -p Linger': ok('Linger=no'),
    'tailscale status --json': null,
  }, { without: ['ah', 'claude', 'codex', 'gh'], exists: () => false, server: async () => null });
  const fixes = await missing(m);
  assert.deepEqual(Object.keys(fixes).sort(), ['agents', 'build', 'command', 'gh', 'linger', 'pnpm', 'projects', 'server', 'service', 'tailscale', 'tmux']);
  assert.match(fixes.tailscale!, /tailscale\.com\/install\.sh/);
  assert.match(fixes.command!, /ln -s ~\/code\/ah\/bin\/ah\.js/);
  assert.equal((await diagnose(m)).ok, false);
});

test('an `ah` that is linked and not on PATH needs only the PATH', async () => {
  assert.match((await missing(machine('linux', {}, { without: ['ah'] }))).command!, /export PATH="\$HOME\/\.local\/bin:\$PATH"/);
});

test('what ah runs without is said, and is no failure', async () => {
  const r = await diagnose(machine('linux', { 'tailscale status --json': null, 'gh auth token': no }));
  assert.equal(r.ok, true);
  const said = describe(r);
  assert.match(said, /✗ Tailscale .*not installed/);
  assert.match(said, /– GitHub .*\(optional\)/);
  assert.match(said, /1 thing to do\. ah runs without them\./);
});

test('versions too old are missing', async () => {
  assert.deepEqual(Object.keys(await missing(machine('linux', { 'pnpm --version': ok('10.9.0') }, { node: 'v22.4.0' }))), ['node', 'pnpm']);
  assert.deepEqual(Object.keys(await missing(machine('linux', {}, { node: 'v23.6.0' }))), []);
  assert.deepEqual(Object.keys(await missing(machine('linux', {}, { node: 'v23.5.9' }))), ['node']);
});

test("a Mac's stand-in git is never run: it would open a window", async () => {
  const m = machine('darwin', { 'xcode-select -p': { code: 2, out: '' } });
  const run = m.run;
  m.run = async (c, args) => (assert.notEqual(c, 'git'), run(c, args));
  assert.deepEqual(await missing(m), { git: 'xcode-select --install' });
});

test('the service: stopped, not started with the machine, or ended by logging out', async () => {
  const show = 'systemctl --user show ah.service -p LoadState,ActiveState,UnitFileState';
  assert.match((await missing(machine('linux', { [show]: ok('LoadState=loaded\nActiveState=failed\nUnitFileState=enabled') }))).service!, /enable --now ah-tmux ah .*journalctl/);
  assert.match((await missing(machine('linux', { [show]: ok('LoadState=loaded\nActiveState=active\nUnitFileState=disabled') }))).service!, /enable --now/);
  assert.deepEqual(await missing(machine('linux', { 'loginctl show-user me -p Linger': ok('Linger=no') })), { linger: 'loginctl enable-linger $USER' });
  // No systemd (a container, another init): not known, so not called missing.
  const r = await diagnose(machine('linux', { [show]: null }));
  assert.equal(r.checks.find((c) => c.id === 'service')!.state, 'unknown');
  assert.deepEqual(Object.keys(await missing(machine('darwin', { 'launchctl print gui/501/dev.ealush.ah': no }))), ['service']);
});

test('Tailscale: signed out, without permission, or not serving ah', async () => {
  const status = (s: string) => ({ 'tailscale status --json': ok(JSON.stringify({ BackendState: s })) });
  assert.deepEqual(await missing(machine('linux', status('NeedsLogin'))), { tailscale: 'sudo tailscale up' });
  assert.deepEqual(await missing(machine('darwin', status('Stopped'))), { tailscale: 'Open the Tailscale app and connect' });
  assert.deepEqual(await missing(machine('linux', { 'tailscale debug prefs': ok('{"OperatorUser":""}') })), { operator: 'sudo tailscale set --operator=$USER' });
  // Its preferences can't be read: nothing is claimed about them.
  assert.deepEqual(await missing(machine('linux', { 'tailscale debug prefs': no })), {});
  assert.deepEqual(await missing(machine('linux', { 'tailscale serve status --json': ok('{}') })), { address: 'ah setup tailscale' });
});

test('no device signed in: the address to open is the one passkeys work on', async () => {
  const fix = (await missing(machine('linux', {}, { server: async () => ({ enabled: true, enrolled: false }) }))).device!;
  assert.match(fix, /http:\/\/localhost:7681/);
  // One that joined another ah has no devices of its own, nor an address to publish.
  const joined = machine('linux', { 'tailscale serve status --json': ok('{}') }, { hub: 'https://hub.tail1234.ts.net', server: async () => ({ enabled: true, enrolled: false }) });
  assert.deepEqual(await missing(joined), {});
});

test('hooks are asked for only for agents that are here', async () => {
  const hooks = () => ({ claude: { wired: 0, of: 7, file: '' }, codex: { wired: false, otherNotify: false, file: '' } });
  assert.deepEqual(await missing(machine('linux', {}, { hooks })), { hooks: 'ah hooks install' });
  const only = await diagnose(machine('linux', {}, { hooks, without: ['codex'] }));
  assert.match(only.checks.find((c) => c.id === 'hooks')!.detail, /^Claude Code doesn't/);
  assert.equal((await diagnose(machine('linux', {}, { hooks, without: ['claude', 'codex'] }))).checks.some((c) => c.id === 'hooks'), false);
  const some = await diagnose(machine('linux', {}, { hooks: () => ({ claude: { wired: 7, of: 8, file: '' }, codex: { wired: true, otherNotify: false, file: '' } }) }));
  assert.match(some.checks.find((c) => c.id === 'hooks')!.detail, /^Claude Code has 7 of 8: .*only you can approve/, 'what one from a newer ah is for');
  // Codex's missing too: neither hides the other.
  const both = await diagnose(machine('linux', {}, { hooks: () => ({ claude: { wired: 7, of: 9, file: '' }, codex: { wired: false, otherNotify: false, file: '' } }) }));
  assert.match(both.checks.find((c) => c.id === 'hooks')!.detail, /^Claude Code has 7 of 9: .*only you can approve.*\. Codex doesn't tell ah when it's waiting/);
  const broken = await diagnose(machine('linux', {}, { hooks: () => { throw new Error('Unexpected token'); } }));
  assert.equal(broken.checks.find((c) => c.id === 'hooks')!.state, 'unknown');
});

test("a Mac's Tailscale app is found when nothing is on PATH", () => {
  assert.equal(tailscaleBin('/nowhere', 'darwin', process.execPath), process.execPath);
  assert.equal(tailscaleBin('/nowhere', 'darwin', '/nowhere/Tailscale'), 'tailscale');
  assert.equal(tailscaleBin('/nowhere', 'linux', process.execPath), 'tailscale');
  assert.match(MAC_APP_CLI, /^\/Applications\/Tailscale\.app\//);
});

test('an update that keeps ah stopped until its database can be put back: why, and the one command that ends it', async () => {
  const waiting = { why: "ah is stopped: the update changed its database by half, and sqlite3 (process 12) is writing in it.", fix: 'kill 12' };
  const stopped = { 'systemctl --user show ah.service -p LoadState,ActiveState,UnitFileState': ok('LoadState=loaded\nActiveState=inactive\nUnitFileState=enabled\n') };
  const off = machine('linux', stopped, { server: async () => null, waiting });
  assert.deepEqual(await missing(off), { service: undefined, server: 'kill 12' });
  const said = describe(await diagnose(off));
  assert.match(said, /sqlite3 \(process 12\) is writing in it/);
  assert.doesNotMatch(said, /systemctl --user enable/);
  // Once it answers, nothing of it is left.
  assert.deepEqual(await missing(machine('linux', {}, { waiting })), {});
});
