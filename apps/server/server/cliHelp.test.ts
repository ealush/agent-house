import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error — no type declarations for the JS file
import { HELP, usageOf } from '../bin/cli.js';
// @ts-expect-error — no type declarations for the JS file
import { asksHelp } from '../bin/serves.js';

const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));
const ROOT_CLI = fileURLToPath(new URL('../../../bin/ah.js', import.meta.url));

test('--help on a command says how it’s used and does nothing', () => {
  // No ah listens there: a command that did anything would fail.
  for (const args of [['mail', 'broadcast', '--help'], ['send', 'abcd1234', '--help'], ['kill', 'abcd1234', '--help']]) {
    const out = execFileSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, AH_PORT: '1' } });
    assert.match(out, /^usage: ah/);
    assert.ok(out.includes(args[0]), out.slice(0, 200));
  }
});

test('asked how it’s used, no command does anything, wherever it’s carried out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-help-'));
  const env = { ...process.env, HOME: dir, XDG_STATE_HOME: join(dir, 'state'), XDG_CONFIG_HOME: join(dir, 'config'), XDG_CACHE_HOME: join(dir, 'cache'), CLAUDE_CONFIG_DIR: join(dir, '.claude'), CODEX_HOME: join(dir, '.codex'), AH_PORT: '1' };
  for (const cmd of [['hooks', 'install'], ['hooks', 'uninstall'], ['hooks', 'status'], ['mcp'], ['mail', 'broadcast'], ['join', 'https://ah.example', 'code'], ['terminal', 'self'], ['serve']])
    for (const ask of [['--help'], ['-h'], ['-h', '--', 'hello']]) {
      const r = spawnSync(process.execPath, [CLI, ...cmd, ...ask], { encoding: 'utf8', timeout: 20_000, env, input: '' });
      const line = [...cmd, ...ask].join(' ');
      assert.equal(r.status, 0, `${line}: ${r.stdout}${r.stderr}`);
      assert.match(r.stdout, new RegExp(`^usage: ah[\\s\\S]*\\b${cmd[0]}\\b`), line);
      assert.deepEqual(readdirSync(dir), [], `${line} left nothing`);
    }
});

test('what comes after -- , and the -h of a command run in a terminal, aren’t questions', () => {
  for (const argv of [['send', 'x', '--', '--help'], ['mail', 'broadcast', '--', '-h'], ['terminal', 'self', 'df', '-h'], ['verify', 'self', '--timeout', '9', 'du', '-h'], ['send', 'x', 'why -h?']]) assert.equal(asksHelp(argv), false, argv.join(' '));
  for (const argv of [['terminal', '-h'], ['terminal', 'self', '--json', '-h'], ['verify', '--timeout', '9', 'self', '-h'], ['verify', 'self', 'du', '--help'], ['send', 'x', 'hello', '-h'], ['-h'], ['--port', '1', '-h']]) assert.equal(asksHelp(argv), true, argv.join(' '));
});

test('a command’s usage is its own lines of the help, all of it when there are none', () => {
  const mail = usageOf('mail');
  assert.ok(mail.includes('broadcast') && mail.length < HELP.length / 2, mail);
  assert.equal(usageOf('nothing-like-it'), HELP);
});

test('a broadcast asked to wake is refused, not sent with the flag as its text', () => {
  assert.throws(() => execFileSync(process.execPath, [CLI, 'mail', 'broadcast', 'Linux', '--wake'], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, AH_PORT: '1' } }), /wakes nobody/);
});

// An agent's first `ah --help` started a second server on the running ah's state: it replaced the
// key the `ah` command signs in with, and every session's was refused until ah restarted.
test('ah --help is help, and no flag it doesn’t know starts a server', () => {
  for (const cli of [CLI, ROOT_CLI])
    for (const [args, status] of [[['--help'], 0], [['-h'], 0], [['serve', '--help'], 0], [['--nonsense'], 1]] as const) {
      const state = mkdtempSync(join(tmpdir(), 'ah-help-'));
      const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 20_000, env: { ...process.env, AH_PORT: '1', XDG_STATE_HOME: state } });
      assert.equal(r.status, status, `${args}: ${r.stderr}`);
      assert.match(r.stdout + r.stderr, /usage: ah/, String(args));
      assert.deepEqual(readdirSync(state), [], `${args} left nothing`);
    }
});

test('a server started where one is listening stops before it touches anything', async () => {
  const there = createServer((s) => s.destroy());
  await new Promise<void>((r) => there.listen(0, '127.0.0.1', r));
  const state = mkdtempSync(join(tmpdir(), 'ah-second-'));
  try {
    const { execFile } = await import('node:child_process');
    const r = await new Promise<{ code: unknown; err: string }>((done) =>
      execFile(process.execPath, [CLI, 'serve', '--port', String((there.address() as AddressInfo).port)], { timeout: 20_000, env: { ...process.env, XDG_STATE_HOME: state } }, (e, _out, err) => done({ code: e?.code, err })),
    );
    assert.equal(r.code, 1, r.err);
    assert.match(r.err, /listening on 127\.0\.0\.1:\d+ already/);
    assert.equal(existsSync(join(state, 'ah', 'local-token')), false, 'the key of the one running is as it was');
    assert.equal(existsSync(join(state, 'ah', 'ah.db')), false);
  } finally {
    there.close();
  }
});
