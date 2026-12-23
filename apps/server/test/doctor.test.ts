// `ah doctor` as run in a terminal, and a server that finds agents where the user's shell does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, startAh, until } from './helpers.ts';

const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));
test('on a bare machine it lists what is missing, as text and as JSON, and exits 1', () => {
  // No shell either: the system's own profile would put its folders back on PATH.
  const home = mkdtempSync(join(tmpdir(), 'ah-doctor-'));
  const env = { HOME: home, PATH: '/nowhere', SHELL: '/nowhere/sh', AH_PORT: '1', XDG_STATE_HOME: home, XDG_CONFIG_HOME: home };
  const text = spawnSync(process.execPath, [CLI, 'doctor'], { encoding: 'utf8', env });
  assert.equal(text.status, 1, text.stderr);
  assert.match(text.stdout, /✗ tmux/);
  assert.match(text.stdout, /things to do\./);
  const json = spawnSync(process.execPath, [CLI, 'doctor', '--json'], { encoding: 'utf8', env });
  const report = JSON.parse(json.stdout);
  assert.equal(report.ok, false);
  assert.ok(report.checks.every((c: any) => c.id && c.name && c.detail && ['ok', 'missing', 'unknown'].includes(c.state) && ['needed', 'advised', 'optional'].includes(c.need)));
  assert.ok(report.checks.filter((c: any) => c.state === 'missing').every((c: any) => c.fix), 'each has a way to fix it');
});

test('it runs in a checkout with no packages installed yet', () => {
  const home = mkdtempSync(join(tmpdir(), 'ah-doctor-'));
  // Node resolves nothing but its own modules and ah's files: as before the first `pnpm install`.
  const none = `data:text/javascript,${encodeURIComponent("import { registerHooks, isBuiltin } from 'node:module'; registerHooks({ resolve: (s, c, next) => { if (!/^(\\.|\\/|file:|data:)/.test(s) && !isBuiltin(s)) throw new Error('needs a package: ' + s); return next(s, c); } });")}`;
  const r = spawnSync(process.execPath, ['--import', none, CLI, 'doctor'], { encoding: 'utf8', env: { HOME: home, PATH: '/nowhere', SHELL: '/nowhere/sh', AH_PORT: '1', XDG_STATE_HOME: home, XDG_CONFIG_HOME: home } });
  assert.match(r.stdout, /✗ tmux/, r.stderr);
});

test("an agent only the user's profile puts on PATH is offered", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const bin = join(dir, 'home', '.nvm', 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'only-in-my-shell'), '#!/bin/sh\nsleep 60\n');
  chmodSync(join(bin, 'only-in-my-shell'), 0o755);
  for (const f of ['.bashrc', '.bash_profile', '.profile', '.zshrc']) writeFileSync(join(dir, 'home', f), `PS1='$ '\nexport PATH="${bin}:$PATH"\n`);
  const ah = await startAh({ presets: [{ id: 'mine', name: 'Mine', command: 'only-in-my-shell' }, { id: 'none', name: 'None', command: 'not-anywhere-at-all' }] }, dir);
  try {
    const available = async (id: string) => (await http(ah, 'GET', '/api/state', { token: ah.localToken() })).json().presets.find((p: any) => p.id === id)?.available;
    await until(async () => (await available('mine')) === true, 15_000);
    assert.equal(await available('none'), false);
  } finally {
    await cleanup(ah);
  }
});
