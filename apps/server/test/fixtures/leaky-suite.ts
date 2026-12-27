// A suite that never cleans up after itself, for test/tmpLeaks.test.ts: it makes a folder
// and starts a host (its daemon, its private tmux server, an agent in a pane), writes where
// they are to LEAKY_MARK, then fails (LEAKY=fail) or waits to be interrupted (LEAKY=hang), or to be killed
// (LEAKY=deaf: with a listener of its own to SIGTERM, as a browser library sets one).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAh } from '../helpers.ts';

test('a suite that leaves everything behind', async () => {
  writeFileSync(join(mkdtempSync(join(tmpdir(), 'ah-log-')), 'prompts.log'), 'x');
  const ah = await startAh({ auth: { mode: 'off' } });
  ah.tmux('new-window', '-d', 'sleep 600');
  const tmux = Number(ah.tmux('display-message', '-p', '#{pid}').trim());
  writeFileSync(process.env.LEAKY_MARK!, JSON.stringify({ scratch: tmpdir(), dir: ah.dir, daemon: ah.proc.pid, tmux }));
  if (process.env.LEAKY === 'deaf') process.on('SIGTERM', () => {});
  if (process.env.LEAKY !== 'fail') await new Promise(() => setInterval(() => {}, 1000));
  assert.fail('failed with its host still running');
});
