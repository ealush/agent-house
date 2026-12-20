import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// @ts-expect-error — no type declarations for the JS file
import { HELP, usageOf } from '../bin/cli.js';

const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));

test('--help on a command says how it’s used and does nothing', () => {
  // No ah listens there: a command that did anything would fail.
  for (const args of [['mail', 'broadcast', '--help'], ['send', 'abcd1234', '--help'], ['kill', 'abcd1234', '--help']]) {
    const out = execFileSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, AH_PORT: '1' } });
    assert.match(out, /^usage: ah/);
    assert.ok(out.includes(args[0]), out.slice(0, 200));
  }
});

test('a command’s usage is its own lines of the help, all of it when there are none', () => {
  const mail = usageOf('mail');
  assert.ok(mail.includes('broadcast') && mail.length < HELP.length / 2, mail);
  assert.equal(usageOf('nothing-like-it'), HELP);
});

test('a broadcast asked to wake is refused, not sent with the flag as its text', () => {
  assert.throws(() => execFileSync(process.execPath, [CLI, 'mail', 'broadcast', 'Linux', '--wake'], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, AH_PORT: '1' } }), /wakes nobody/);
});
