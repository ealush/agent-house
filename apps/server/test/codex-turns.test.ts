// A Codex session's turns after its first. Codex runs its `notify` program as a turn ends and
// never as one starts or asks, so "done" stood over every later turn: it read as finished five
// seconds in, its approval dialog was never seen, and the next message was typed into that
// dialog, where its Enter approved the command and the words were lost.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, startAh, until, type Ah } from './helpers.ts';

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const APPROVAL = ['Would you like to (run|make|apply)'];
let ah: Ah;

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  copyFileSync(at('./fixtures/codex-tui.js'), join(bin, 'codex'));
  chmodSync(join(bin, 'codex'), 0o755);
  const command = `env AH_TEST_HOOK=${at('../bin/ah-hook.js')} CODEX_HOME=${join(dir, 'codex')} ${join(bin, 'codex')}`;
  ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'codex', name: 'Codex', command, match: '^codex$', feed: 'codex', waitingPatterns: APPROVAL, approveKeys: ['y'], denyKeys: ['Escape'], interruptKeys: ['Escape'] }] }, dir);
});
after(() => cleanup(ah));

const win = async (uid: string) => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
const send = async (uid: string, text: string) => (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).json();
const said = async (uid: string) => {
  const page = (await http(ah, 'GET', `/api/sessions/${uid}/feed?limit=50`)).json();
  return (page.entries ?? []).filter((e: any) => e.role === 'user').map((e: any) => e.parts.map((p: any) => p.text ?? '').join(''));
};
const settled = (uid: string, ms = 15_000) => until(async () => ['attention', 'idle'].includes((await win(uid)).status), ms);

/** A session past its first turn: what every turn here comes after. */
async function secondTurn(): Promise<string> {
  const { uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'codex', cwd: join(ah.dir, 'files') } })).json();
  await send(uid, 'hello');
  await until(async () => (await said(uid)).includes('hello') && ['attention', 'idle'].includes((await win(uid)).status), 20_000);
  // Past the grace a send gets, and its title's thread has ended too.
  await new Promise((r) => setTimeout(r, 5500));
  return uid;
}

/** Every status it had, as it changed, while `fn` ran. */
async function statuses(uid: string, fn: () => Promise<unknown>): Promise<string[]> {
  const seen: string[] = [];
  let on = true;
  const watch = (async () => {
    while (on) {
      const s = (await win(uid)).status;
      if (seen.at(-1) !== s) seen.push(s);
      await new Promise((r) => setTimeout(r, 150));
    }
  })();
  await fn();
  on = false;
  await watch;
  const end = (await win(uid)).status;
  return seen.at(-1) === end ? seen : [...seen, end];
}

describe('turns after the first', { concurrency: true }, () => {
  test('a later turn reads as working until it ends, with nobody touching it', async () => {
    const uid = await secondTurn();
    await send(uid, 'slow 9');
    const seen = await statuses(uid, async () => {
      await new Promise((r) => setTimeout(r, 8500));
      assert.equal((await win(uid)).status, 'busy', 'still working past the grace a send gets');
      await settled(uid);
    });
    assert.deepEqual(seen.filter((s, i) => i > 0 || s === 'busy'), ['busy', 'attention'], 'one stretch of work, then done, by itself');
  });

  test("a later turn's approval is seen, and a message waits behind it instead of approving it", async () => {
    const uid = await secondTurn();
    const approved = join(ah.dir, 'codex', 'approved');
    rmSync(approved, { force: true });
    await send(uid, 'escalate');
    await until(async () => (await win(uid)).status === 'waiting', 10_000);
    // It stays so for as long as nobody answers.
    await new Promise((r) => setTimeout(r, 6000));
    const w = await win(uid);
    assert.equal(w.status, 'waiting');
    assert.equal(w.answerable, true);
    assert.match(w.ask.text, /xcrun simctl list runtimes/);
    assert.equal(w.ask.options.length, 3);

    const sent = await send(uid, 'hi');
    assert.equal(sent.outcome, 'queued');
    assert.equal(sent.held, 'picker');
    await new Promise((r) => setTimeout(r, 3000));
    assert.equal(existsSync(approved), false, 'a message never approves a command');
    assert.equal((await win(uid)).queued, 1);

    await http(ah, 'POST', `/api/sessions/${uid}/answer`, { body: { answer: 'approve' } });
    await until(() => existsSync(approved), 5000);
    // The turn goes on, ends, and then the message goes in: once, in the conversation.
    await until(async () => (await said(uid)).includes('hi'), 20_000);
    assert.deepEqual((await said(uid)).filter((t: string) => t === 'hi'), ['hi']);
    assert.equal((await win(uid)).queued, 0);
  });

  test("a subagent's turn ending isn't the session's, and its thread isn't the session's conversation", async () => {
    const uid = await secondTurn();
    const { harnessId } = await win(uid);
    assert.ok((await said(uid)).length, "the title's thread didn't take the conversation's place");
    await send(uid, 'delegate 6 10');
    await new Promise((r) => setTimeout(r, 8500));
    const w = await win(uid);
    assert.equal(w.status, 'busy', 'the subagent is done, the turn is not');
    assert.equal(w.harnessId, harnessId);
    await settled(uid);
    assert.equal((await win(uid)).harnessId, harnessId);
  });

  test('a subagent still at work after the turn is counted', async () => {
    const uid = await secondTurn();
    await send(uid, 'delegate 12');
    await until(async () => (await win(uid)).subagents?.active === 1, 10_000);
    await until(async () => ['attention', 'idle'].includes((await win(uid)).status) && (await win(uid)).subagents?.active === 1, 10_000);
    await until(async () => (await win(uid)).subagents?.active === 0, 15_000);
  });
});
