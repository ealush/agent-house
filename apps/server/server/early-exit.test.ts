// A program that quits before it read what it was given fails its own call, and nothing else: with
// nobody listening on its input, the broken pipe was an error that ended the whole host.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { restoreSnapshot } from './git.ts';
import { unpinStack } from './review/git.ts';
import { pasteText } from './tmux.ts';

const dir = mkdtempSync(join(tmpdir(), 'ah-early-'));
const path = process.env.PATH;

before(() => {
  const git = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
  const shim = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  // Quits at once where it should read its input; more refs than a pipe holds, to be told all of them.
  shim('git', `case "$*" in *checkout-index*--stdin*|*update-ref*--stdin*) echo "no room" >&2; exit 3;; *refs/ah-review/*) i=0; while [ $i -lt 9000 ]; do echo "refs/ah-review/s1/a-layer-with-a-long-name/$i"; i=$((i+1)); done; exit 0;; esac\nexec '${git}' "$@"`);
  shim('tmux', 'case "$*" in *load-buffer*) echo "no server running" >&2; exit 1;; esac');
  process.env.PATH = `${dir}:${path}`;
});
after(() => {
  process.env.PATH = path;
  rmSync(dir, { recursive: true, force: true });
});

test('tmux gone as a long message is handed to it', async () => {
  await assert.rejects(pasteText('@1', 'words '.repeat(100_000), false), /no server running/);
});

test('git quitting as a stack’s refs are dropped', async () => {
  await assert.rejects(unpinStack(dir, 's1'), /update-ref exited 3/);
});

test('git quitting as files are put back', async () => {
  const repo = mkdtempSync(join(dir, 'repo-'));
  const g = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a]).toString().trim();
  g('init', '-q');
  const names = Array.from({ length: 1500 }, (_, i) => `${String(i).padStart(4, '0')}-${'n'.repeat(200)}`);
  for (const n of names) writeFileSync(join(repo, n), 'one');
  g('add', '-A');
  g('commit', '-qm', 'one');
  const target = g('rev-parse', 'HEAD');
  for (const n of names) writeFileSync(join(repo, n), 'two');
  g('commit', '-qam', 'two');
  await assert.rejects(restoreSnapshot(repo, { target, current: g('rev-parse', 'HEAD'), indexFile: join(dir, 'index') }), /no room/);
});
