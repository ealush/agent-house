// Whether an editor lies over an agent is read from the computer's processes. A look that failed was taken for "nobody", and
// a message went into the editor. It isn't now; nor does it hold a message for good, on a computer where the look never works.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, sleep, startAh, until } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/asks-first.js', import.meta.url));

test("where ah can't tell what is over an agent: a message waits a minute at the most, once; Send Now says so, and pressed again it goes", { timeout: 150_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  symlinkSync(process.execPath, join(dir, 'atlas-agent'));
  // A tmux that won't say which process a window has: what the look begins with.
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const real = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'tmux'), `#!/bin/sh\nfor last; do :; done\n[ "$last" = '#{pane_pid}' ] && exit 1\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  const ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'atlas', name: 'Atlas', command: `exec ${dir}/atlas-agent ${fixture}`, match: '^atlas-agent$' }] }, dir).finally(() => (process.env.PATH = path));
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
