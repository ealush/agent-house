// Claude Code's question about its Space's folder, on a real host: what every client is given to
// show, and that only an answer of yours answers it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { cleanup, http, signIn, sleep, startAh, until } from './helpers.ts';
import { DEFAULT_PRESETS } from '../server/config.ts';
import { questionLine } from '../web/screenText.ts';

const fixture = fileURLToPath(new URL('./fixtures/added-folder.js', import.meta.url));
const { trust } = DEFAULT_PRESETS.find((p) => p.id === 'claude')!;

test('a folder added to a session is asked about whole, by name, and never answered by ah', async () => {
  const ah = await startAh({ idleAfter: 1, presets: [{ id: 'adder', name: 'Adder', command: `exec ${process.execPath} ${fixture}`, match: '^node$', questions: 'claude', trust }] });
  try {
    const cookie = await signIn(ah);
    const s = (await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'adder', cwd: `${ah.dir}/files`, trust: true } })).json();
    const view = async () => (await http(ah, 'GET', '/api/state', { cookie })).json().windows.find((w: any) => w.uid === s.uid);
    const screen = () => ah.tmux('capture-pane', '-p', '-J', '-t', s.id);
    await until(async () => (await view())?.ask?.options?.length === 2, 20_000, 'asking');
    // "Trust the folder automatically" is on, and this isn't that question.
    await sleep(2500);
    const { ask, status, answerable } = await view();
    assert.equal(status, 'waiting');
    assert.equal(questionLine(ask.text), "Adding a new directory: /home/me/garden/spaces/Shop · This session hasn't worked here before. Is this a directory you created or one you trust?");
    assert.equal(ask.gate, undefined);
    assert.equal(ask.trust, undefined);
    assert.equal(answerable, false, 'no plain Approve: it would take the row under the cursor, a no');
    assert.doesNotMatch(screen(), /ADDED|WITHOUT/, 'nobody answered it');
    const yes = ask.options.find((o: any) => o.label === 'Yes, add it');
    const r = await http(ah, 'POST', `/api/sessions/${s.uid}/choose`, { cookie, body: { key: yes.key } });
    assert.equal(r.status, 200, r.body);
    await until(() => screen().includes('ADDED'), 10_000, 'your yes');
  } finally {
    await cleanup(ah);
  }
});
