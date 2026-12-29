// Whether an editor lies over an agent is read from the computer's processes. A look that failed was taken for "nobody", and
// a message went into the editor. It isn't now; nor does it hold a message for good, on a computer where the look never works.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PRESETS } from '../server/config.ts';
import { cleanup, http, sleep, startAh, until } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/asks-first.js', import.meta.url));

/** A host whose tmux won't say which process a window has while `blind` is there: what the look begins with. */
async function blindHost(presets: (dir: string) => unknown[]) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const [bin, blind] = [join(dir, 'bin'), join(dir, 'blind')];
  mkdirSync(bin);
  const real = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'tmux'), `#!/bin/sh\nfor last; do :; done\n[ "$last" = '#{pane_pid}' ] && [ -e '${blind}' ] && exit 1\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  const ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: presets(dir) }, dir).finally(() => (process.env.PATH = path));
  return { ah, sees: (sees: boolean) => (sees ? rmSync(blind, { force: true }) : writeFileSync(blind, '')) };
}

test("where ah can't tell what is over an agent: a message waits a minute at the most, once; Send Now says so, and pressed again it goes", { timeout: 150_000 }, async () => {
  const { ah, sees } = await blindHost((dir) => {
    symlinkSync(process.execPath, join(dir, 'atlas-agent'));
    return [{ id: 'atlas', name: 'Atlas', command: `exec ${dir}/atlas-agent ${fixture}`, match: '^atlas-agent$' }];
  });
  sees(false);
  try {
    const open = async (name: string) => {
      const cwd = join(ah.dir, 'files', name);
      mkdirSync(cwd);
      writeFileSync(join(cwd, 'asks.json'), JSON.stringify({ asks: [], rows: [], hook: false, late: 'never', boxless: ['  orbit: ready', '  »'] }));
      const { id, uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'atlas', cwd } })).json();
      await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('orbit: ready'), 20_000, 'it is up');
      const view = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid);
      await until(async () => ['idle', 'attention'].includes((await view())?.status), 15_000, 'idle');
      return {
        uid, view,
        keys: () => (existsSync(join(cwd, 'keys.log')) ? readFileSync(join(cwd, 'keys.log'), 'utf8') : ''),
        got: (text: string) => ah.tmux('capture-pane', '-p', '-J', '-t', id).split(`Got: ${text}`).length - 1,
        send: async (text: string) => (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).json(),
      };
    };
    const [waits, pressed] = await Promise.all([open('waits'), open('pressed')]);
    const from = Date.now();
    const [first, { queueId, outcome }] = await Promise.all([waits.send('Check the usage report'), pressed.send('Then the tests')]);
    assert.deepEqual([first.outcome, outcome], ['queued', 'queued']);
    await until(async () => (await waits.view()).queueHeld?.reason === 'unread', 15_000, 'says why it waits');

    const press = () => http(ah, 'POST', `/api/sessions/${pressed.uid}/queue/${queueId}/send-now`);
    const no = await press();
    assert.equal(no.status, 409, no.body);
    assert.match(no.json().error, /can’t tell whether another program is open over the agent; the message stays queued/);
    assert.equal(pressed.keys(), '');
    const yes = await press();
    assert.equal(yes.status, 200, yes.body);
    await until(() => pressed.got('Then the tests') > 0, 15_000, 'in at the second press');

    assert.equal(waits.keys(), '');
    await until(() => waits.got('Check the usage report') > 0, 90_000, 'in after the minute');
    assert.ok(Date.now() - from > 55_000, `${Date.now() - from} ms`);
    await sleep(3000);
    assert.deepEqual([waits.got('Check the usage report'), pressed.got('Then the tests')], [1, 1]);
  } finally {
    await cleanup(ah);
  }
});

test("an answer in words where ah can't tell what is over the agent: refused once and said so, then it goes; a program seen meanwhile refuses it again", { timeout: 90_000 }, async () => {
  const claude = DEFAULT_PRESETS.find((p) => p.id === 'claude')!;
  const { ah, sees } = await blindHost(() => [{ ...claude, command: `exec ${process.execPath} ${fixture}`, match: '^node$', catalog: undefined }]);
  try {
    const cwd = join(ah.dir, 'files', 'orbit');
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'asks.json'), JSON.stringify({ asks: [], rows: [], late: 'never', editor: ['tee', 'notes.txt'] }));
    const { id, uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd } })).json();
    const shows = () => ah.tmux('capture-pane', '-p', '-J', '-t', id);
    const view = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid);
    await until(async () => shows().includes('? for shortcuts') && ['idle', 'attention'].includes((await view())?.status), 20_000, 'idle');
    // tee is no editor ah knows: only its age says that it's over the agent (sessions.ts WITH_ITS_START).
    await sleep(4500);
    const set = (name: string, value: string) => ['set-option', '-w', '-t', id, name, value];
    ah.tmux(...set('@ah-state', 'waiting'), ';', ...set('@ah-state-at', String(Math.floor(Date.now() / 1000))), ';', ...set('@ah-ask', JSON.stringify({ kind: 'question', text: 'What shall the list be called?' })));
    const { askId } = await until(async () => { const v = await view(); return v?.status === 'waiting' && v; }, 15_000, 'it waits');
    ah.tmux('send-keys', '-t', id, 'C-g');
    await until(() => !shows().includes('? for shortcuts'), 10_000, 'the editor is open');
    const answer = async (text: string) => { const r = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text, prompt: askId } }); return [r.status, r.json().error ?? r.json().outcome]; };
    const unsure = [409, 'ah can’t tell whether another program is open over the agent; your answer wasn’t sent. Send it again, and it goes in all the same'];
    sees(false);
    assert.deepEqual(await answer('Orbit'), unsure);
    sees(true);
    assert.deepEqual(await answer('Orbit'), [409, 'tee is open in its terminal, over the agent; your answer wasn’t sent']);
    sees(false);
    assert.deepEqual(await answer('Orbit'), unsure, 'seen since: refused anew');
    await sleep(1000);
    assert.equal(readFileSync(join(cwd, 'notes.txt'), 'utf8'), '', 'nothing went into it');
    ah.tmux('send-keys', '-t', id, 'C-d');
    await until(() => shows().includes('? for shortcuts'), 10_000, 'the editor is left');
    assert.deepEqual(await answer('Orbit'), [200, 'delivered']);
    await until(() => shows().includes('Got: Orbit'), 15_000, 'answered');
  } finally {
    await cleanup(ah);
  }
});
