// Codex 0.162 takes a digit on its trust prompt as a move, and Enter as the choice: ah typed
// "1" for "Trust and continue" (a session started trusting its folder, and a tap in the app)
// and the prompt stayed (found dogfooding the stack on ah, from the phone).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startAh, cleanup, http, signIn, until } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/move-picker.js', import.meta.url));
const preset = { id: 'mover', name: 'Mover', command: `exec ${process.execPath} ${fixture}`, match: '^node$', trust: { pattern: 'Trust this folder\\? Codex can', accept: '^Trust and continue' } };

test('an option whose key only moves the cursor is picked: a trust chosen from the app, and one accepted at launch', async () => {
  const ah = await startAh({ idleAfter: 1, presets: [preset] });
  try {
    // Signed in: only a person's yes trusts the folder for the next one.
    const cookie = await signIn(ah);
    const screen = (id: string) => ah.tmux('capture-pane', '-p', '-J', '-t', id);
    // Chosen from the app.
    const asked = (await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'mover', cwd: `${ah.dir}/files` } })).json();
    const view = async () => (await http(ah, 'GET', '/api/state', { cookie })).json().windows.find((w: any) => w.uid === asked.uid);
    await until(async () => (await view())?.ask?.gate?.kind === 'trust', 20000, 'asking');
    const chose = await http(ah, 'POST', `/api/sessions/${asked.uid}/choose`, { cookie, body: { key: '1' } });
    assert.equal(chose.status, 200, chose.body);
    await until(() => screen(asked.id).includes('TRUSTED'), 10000, 'trusted from the app');

    // Started trusting its folder, which you have now: ah accepts the prompt itself.
    const auto = (await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'mover', cwd: `${ah.dir}/files`, trust: true } })).json();
    await until(() => screen(auto.id).includes('TRUSTED'), 20000, 'trusted at launch');
  } finally {
    await cleanup(ah);
  }
});

// Codex's review of the fixes: the added Enter, on an approval, could answer a second one that
// looks the same. On an approval the key goes in alone, as ever.
test('on an approval the key goes in alone: no Enter added', async () => {
  const ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ ...preset, command: `MOVE_PICKER_APPROVAL=1 exec ${process.execPath} ${fixture}`, trust: undefined, questions: 'codex', waitingPatterns: ['Would you like to run'] }] });
  try {
    const asked = (await http(ah, 'POST', '/api/windows', { body: { preset: 'mover', cwd: `${ah.dir}/files` } })).json();
    const view = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === asked.uid);
    await until(async () => (await view())?.status === 'waiting' && !!(await view())?.ask?.options?.length, 20000, 'asking');
    assert.equal((await view()).ask.gate ?? null, null, 'an approval, not a gate');
    assert.equal((await http(ah, 'POST', `/api/sessions/${asked.uid}/choose`, { body: { key: '1' } })).status, 200);
    await new Promise((r) => setTimeout(r, 3000));
    assert.doesNotMatch(ah.tmux('capture-pane', '-p', '-J', '-t', asked.id), /TRUSTED/, 'no Enter went in');
  } finally {
    await cleanup(ah);
  }
});
