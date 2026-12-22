// Whether an agent's command is there to run: what's offered, and what another machine refuses, go by it.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isExecutableOnPath } from './config.ts';

test('an agent is missing only when its program was looked for and not found', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-path-'));
  writeFileSync(join(dir, 'claude'), '');
  chmodSync(join(dir, 'claude'), 0o755);
  writeFileSync(join(dir, 'notes'), '');
  chmodSync(join(dir, 'notes'), 0o644);
  const there = (cmd: string) => isExecutableOnPath(cmd, `/nowhere:${dir}`);
  for (const cmd of ['', 'claude', 'claude --model opus', 'exec claude', `exec ${dir}/claude x`, 'A=1 B=two claude', 'A=1 exec claude', 'exec -a agent-name claude', 'A="b c" claude']) assert.equal(there(cmd), true, cmd);
  for (const cmd of ['codex', 'exec codex', 'A=1 codex', 'exec -a claude codex', 'A="b c" codex', `${dir}/codex`, `${dir}/notes`, 'notes', '~/no-such-folder-of-ah/claude']) assert.equal(there(cmd), false, cmd);
  // The shell's to say.
  for (const cmd of ['cd /srv && claude', '(claude)', 'exec -z claude', '$AGENT', './claude', 'source env; claude']) assert.equal(there(cmd), true, cmd);
});
