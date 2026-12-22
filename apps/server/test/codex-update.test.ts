// A new Codex session that opens on Codex's own "Update available!" screen: a picker whose Enter
// takes "Update now", which updates Codex and quits it. The first message of the session was typed
// there: the picker dropped the words, their Enter took the update, Codex quit, and the message was
// in no queue and no conversation (2026-12-20).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { codexHost, startCodexAh } from './codexHost.ts';
import { cleanup, http, until, type Ah } from './helpers.ts';

let ah: Ah;
let host: ReturnType<typeof codexHost>;
before(async () => {
  ah = await startCodexAh();
  host = codexHost(ah);
});
after(() => cleanup(ah));

const home = () => join(ah.dir, 'codex');
const keys = () => (existsSync(join(home(), 'update-keys')) ? readFileSync(join(home(), 'update-keys'), 'utf8') : '');

// As 0.162 drew it, at once; then slow to draw anything (past the five seconds a new session is
// given to start) and with a footer ah has no words for, as a later Codex may word it.
for (const [how, screen] of [
  ['drawn at once', {}],
  ['slow to draw, its footer in other words', { slow: 8000, foot: 'enter confirm · esc skip' }],
] as const)
test(`a first message to a Codex that opens on its update screen (${how}) waits: nothing is typed there, and it goes in once you’ve skipped the update`, { timeout: 120_000 }, async () => {
  mkdirSync(home(), { recursive: true });
  rmSync(join(home(), 'update-keys'), { force: true });
  writeFileSync(join(home(), 'update-available'), JSON.stringify(screen));
  const { uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'codex', cwd: join(ah.dir, 'files') } })).json();
  const sent = await host.send(uid, 'Plan the migration');
  assert.equal(sent.outcome, 'queued', JSON.stringify(sent));
  // A footer ah knows: it says what's on screen, Codex's question and its rows to pick from.
  if (!('foot' in screen)) {
    await until(async () => (await host.win(uid))?.status === 'waiting', 20_000, 'waiting at the update screen');
    const w = await host.win(uid);
    assert.match(w.ask?.text ?? '', /Update available! 0\.162\.1 -> 0\.163\.0/);
    assert.deepEqual((w.ask?.options ?? []).map((o: { key: string; label: string }) => o.key), ['1', '2', '3']);
  }
  // Long past the grace a new session gets: still nothing typed, the message still waiting.
  await new Promise((r) => setTimeout(r, 16_000));
  assert.equal(keys(), '', 'nothing was typed into the update screen');
  assert.equal(existsSync(join(home(), 'updated')), false, 'Codex was not updated');
  assert.equal((await host.win(uid)).queued, 1, 'the message is in its queue');
  assert.deepEqual(await host.said(uid), []);
  // "2. Skip", from the page's own row or typed in the terminal: Codex is at its prompt, and the
  // message goes in as its first turn.
  if ('foot' in screen) ah.tmux('send-keys', '-t', (await host.win(uid)).id, '2');
  else assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/choose`, { body: { key: '2' } })).status, 200);
  await until(async () => (await host.said(uid)).includes('Plan the migration'), 30_000, 'the message, said');
  assert.equal(existsSync(join(home(), 'updated')), false);
  assert.equal((await host.win(uid)).queued, 0);
});
