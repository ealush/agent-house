import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { joinPaths, shellPath } from './shellPath.ts';

function home(profile: string) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-shell-'));
  writeFileSync(join(dir, '.bash_profile'), profile);
  return { ...process.env, HOME: dir };
}

test("the shell's own profile says the PATH, whatever else it prints", async () => {
  const path = await shellPath('bash', home('echo Welcome back\nexport PATH="/opt/agents/bin:$PATH"\n'));
  assert.ok(path?.startsWith('/opt/agents/bin:'), path ?? 'null');
});

test('a profile that starts tmux outside one is not sent there', async () => {
  const path = await shellPath('bash', home('[ -z "$TMUX" ] && exec sleep 60\nPATH="/in-tmux:$PATH"\n'));
  assert.ok(path?.startsWith('/in-tmux:'), path ?? 'null');
});

test('one that never finishes is given up on, and ended', async () => {
  const from = Date.now();
  assert.equal(await shellPath('bash', home('sleep 60\n'), 300), null);
  assert.ok(Date.now() - from < 5000);
});

test("a shell that isn't there says nothing", async () => {
  assert.equal(await shellPath('/nowhere/zsh'), null);
});

test('paths join with each folder once, the first first', () => {
  assert.equal(joinPaths('/a:/b', undefined, '/b::/c', null), '/a:/b:/c');
});
