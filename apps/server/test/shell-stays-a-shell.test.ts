// A window started as a shell is one again once what looked like an agent in it is gone and left no
// conversation. Its record kept the last agent seen for good: Fork gave the wrong reason, and what
// keeps a session away from a shell on another machine goes by that record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, echoAgent, http, until, type Ah } from './helpers.ts';
import { startBed, transcriptOf, windows } from './fake-agents.ts';

const win = async (ah: Ah, uid: string) => (await windows(ah)).find((w) => w.uid === uid);
/** Why it can't be forked: it says what ah takes the session for. */
const why = async (ah: Ah, uid: string) => (await http(ah, 'POST', `/api/sessions/${uid}/fork`, { body: {} })).json().error as string;
const SHELL = /^shell sessions have no conversation/;
const NO_CONVERSATION = /no conversation id yet/;

/** `quiet`: an agent that never has a conversation ah can find. */
async function bed() {
  const quiet = echoAgent(mkdtempSync(join(tmpdir(), 'ah-quiet-')), 'quiet');
  const ah = await startBed({ more: [{ id: 'quiet', name: 'Quiet', command: quiet, match: '^quiet$' }] });
  const shell = async () => {
    const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'shell', cwd: ah.project } });
    assert.equal(made.status, 201, made.body);
    const { uid, id } = made.json() as { uid: string; id: string };
    await until(async () => await win(ah, uid), 10_000, 'the shell is there');
    await until(() => ah.tmux('capture-pane', '-p', '-t', id).trimEnd().endsWith('$'), 15_000, 'its prompt');
    return { uid, id };
  };
  return { ah, quiet, shell };
}
const type = (ah: Ah, id: string, line: string) => ah.tmux('send-keys', '-t', id, line, 'Enter');

test("a file named after an agent doesn't make a shell one", { timeout: 60_000 }, async () => {
  const { ah, shell } = await bed();
  try {
    writeFileSync(join(ah.project, 'claude'), 'notes\n');
    const { uid, id } = await shell();
    type(ah, id, 'tail claude -f');
    await until(() => ah.tmux('display-message', '-p', '-t', id, '#{pane_current_command}').trim() === 'tail', 10_000, 'it runs');
    // Several looks at it.
    for (let i = 0; i < 6; i++) {
      assert.equal((await win(ah, uid)).agent, null);
      await new Promise((r) => setTimeout(r, 400));
    }
    assert.match(await why(ah, uid), SHELL);
  } finally {
    await cleanup(ah);
  }
});

test('an agent typed into a shell that leaves without a conversation leaves a shell; one still there is left alone', { timeout: 90_000 }, async () => {
  const { ah, quiet, shell } = await bed();
  try {
    const { uid, id } = await shell();
    type(ah, id, quiet);
    await until(async () => (await win(ah, uid)).agent === 'quiet', 15_000, 'seen');
    // At its first screen, with nothing said yet: it's that agent, however long.
    for (let i = 0; i < 6; i++) {
      assert.match(await why(ah, uid), NO_CONVERSATION);
      await new Promise((r) => setTimeout(r, 400));
    }
    ah.tmux('send-keys', '-t', id, 'C-d');
    await until(async () => !(await win(ah, uid)).agent, 15_000, 'gone');
    await until(async () => SHELL.test(await why(ah, uid)), 10_000, 'a shell again');
  } finally {
    await cleanup(ah);
  }
});

test('a record that is wrong already is put right after a restart, whether the agent left before it or while ah was down', { timeout: 120_000 }, async () => {
  const { ah, quiet, shell } = await bed();
  try {
    const { uid, id } = await shell();
    type(ah, id, quiet);
    await until(async () => (await win(ah, uid)).agent === 'quiet', 15_000, 'seen');
    // What an older ah left behind: stored as that agent, which is gone when this one starts.
    await ah.stop();
    ah.tmux('send-keys', '-t', id, 'C-d');
    await until(() => ah.tmux('display-message', '-p', '-t', id, '#{pane_current_command}').trim() !== 'node', 10_000, 'gone meanwhile');
    const after = await ah.restart();
    await until(async () => SHELL.test(await why(after, uid)), 15_000, 'a shell again');
  } finally {
    await cleanup(ah);
  }
});

test('a conversation had in a shell stays its own after the agent quits, and after a restart', { timeout: 120_000 }, async () => {
  const { ah, shell } = await bed();
  try {
    const { uid, id } = await shell();
    type(ah, id, `${ah.bin}/claude`);
    const conversation = (await until(async () => { const w = await win(ah, uid); return w.agent === 'claude' && w.harnessId ? w : null; }, 15_000, 'its conversation known')).harnessId;
    await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'hello there' } });
    await until(async () => (await transcriptOf(ah, uid))?.includes('Got: hello there'), 15_000, 'answered');
    execFileSync('pkill', ['-TERM', '-P', ah.tmux('display-message', '-p', '-t', id, '#{pane_pid}').trim()]);
    await until(async () => !(await win(ah, uid)).agent, 15_000, 'quit');
    const keeps = async (at: Ah, when: string) => {
      for (let i = 0; i < 4; i++) {
        assert.equal((await win(at, uid)).harnessId, conversation, when);
        await new Promise((r) => setTimeout(r, 400));
      }
      const info = (await http(at, 'GET', `/api/sessions/${uid}/fork-info`)).json();
      assert.equal(info.canFork, true, `${when}: ${JSON.stringify(info)}`);
    };
    await keeps(ah, 'after it quit');
    await keeps(await ah.restart(), 'after a restart');
  } finally {
    await cleanup(ah);
  }
});
