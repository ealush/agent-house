// Resume starts an exited agent again: in its own window by a line typed into the shell it left behind and an Enter, or, where
// that shell isn't surely free, in a new window beside it. What somebody left half typed must never run by ah's Enter.
// Real host, real tmux and bash, a stand-in agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { cleanup, http, until, type Ah } from './helpers.ts';
import { launch, say, startBed, transcriptOf, windows } from './fake-agents.ts';

type Bed = Ah & { project: string };
const zz = (ms: number) => new Promise((r) => setTimeout(r, ms));
const screen = (ah: Ah, id: string) => ah.tmux('capture-pane', '-p', '-J', '-t', id).trimEnd();
const option = (ah: Ah, id: string, name: string) => ah.tmux('display-message', '-p', '-t', id, `#{${name}}`).trim();
const of = async (ah: Ah, uid: string) => (await windows(ah)).filter((w) => w.uid === uid);
const exits = async (ah: Ah, s: { uid: string }) => {
  await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'CRASH' } });
  await until(async () => (await of(ah, s.uid)).some((w) => !w.agent && w.status !== 'busy'), 15_000, 'the agent gone');
  await zz(1500);
};
const gone = async (ah: Bed) => {
  const s = await launch(ah, 'codex', ah.project);
  await say(ah, s.uid, 'hello');
  await until(() => option(ah, s.id, '@ah-prompt') !== '', 15_000, 'its prompt kept');
  await exits(ah, s);
  return s;
};
const resume = (ah: Ah, uid: string) => http(ah, 'POST', `/api/sessions/${uid}/resume`);
const back = (ah: Ah, uid: string) => until(async () => (await of(ah, uid)).find((w) => w.agent === 'codex'), 20_000, 'the agent back');
const keys = (ah: Ah, id: string, ...ks: string[]) => ks.forEach((k) => ah.tmux('send-keys', '-t', id, ...(k === 'Enter' ? [k] : ['-l', k])));

/** What's left half typed, by keys as somebody presses them. Were it to run, with ah's line behind it, a file "ran" would stand in the project. */
const HALF: Record<string, string[]> = {
  'a command': ['touch RAN '],
  'one that goes on in the next line': ['touch RAN \\', 'Enter'],
  'one that waits for the next': ['touch RAN &&', 'Enter'],
  'an open quote': ["touch RAN '", 'Enter'],
  'an open loop': ['for i in 1; do touch RAN', 'Enter'],
};
for (const [what, half] of Object.entries(HALF))
  test(`Resume with ${what} half typed in the window goes on in a new one, and leaves the old as it stands`, { timeout: 90_000 }, async () => {
    const ah = await startBed();
    try {
      const s = await gone(ah);
      keys(ah, s.id, ...half.map((k) => k.replace('RAN', join(ah.project, 'ran'))));
      await zz(500);
      const before = screen(ah, s.id);
      // Somebody has the session's terminal open, as an app does that asks for its window again when told it's gone.
      const page = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${encodeURIComponent(s.id)}?cols=80&rows=24`, { headers: { host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}` } });
      const led = once(page, 'close');
      await once(page, 'message');
      const sent = await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'waited for it' } });
      assert.equal(sent.json().outcome, 'queued');
      const r = await resume(ah, s.uid);
      assert.equal(r.status, 201, r.body);
      const w = await back(ah, s.uid);
      assert.deepEqual(readdirSync(ah.project).filter((f) => f.startsWith('ran')), [], 'nothing of it ran');
      assert.equal((await led)[0], 4404, 'whoever watched it there is led on');
      assert.equal(screen(ah, s.id).replace(/\s+/g, ''), before.replace(/\s+/g, ''), 'nothing was typed');
      assert.deepEqual([r.json().left, r.json().uid, r.json().id], [s.id, s.uid, w.id], r.body);
      assert.notEqual(w.id, s.id);
      assert.equal(w.harnessId, s.harnessId, 'on its conversation');
      await until(async () => (await transcriptOf(ah, s.uid))?.includes('Got: waited for it'), 20_000, 'what waited went in');
      // One session, and one terminal with an id of its own.
      const all = await windows(ah);
      assert.equal(all.filter((x) => x.uid === s.uid).length, 1);
      const old = all.find((x) => x.id === s.id);
      assert.ok(old && old.uid !== s.uid && !old.agent && !old.harnessId, JSON.stringify(old));
      assert.match(old.title, /\(old terminal\)$/);
    } finally {
      await cleanup(ah);
    }
  });

test('Resume at a free prompt stays in its window, though the clock in it went on', { timeout: 90_000 }, async () => {
  const ah = await startBed();
  try {
    for (const f of ['.bashrc', '.bash_profile']) writeFileSync(join(ah.dir, 'home', f), "PS1='[\\t] \\W $ '\n");
    const s = await gone(ah);
    assert.match(option(ah, s.id, '@ah-prompt'), /^\[[\d:]+\] \S+ \$$/, 'kept as it stood');
    for (let i = 0; i < 2; i++) {
      const r = await resume(ah, s.uid);
      assert.equal(r.status, 201, r.body);
      assert.deepEqual([r.json().id, r.json().left], [s.id, undefined], screen(ah, s.id));
      await back(ah, s.uid);
      await zz(500);
      if (!i) await exits(ah, s);
    }
  } finally {
    await cleanup(ah);
  }
});

test('Resume in a window opened before ah kept its prompt goes on in a new one', { timeout: 90_000 }, async () => {
  const ah = await startBed();
  try {
    const s = await gone(ah);
    for (const o of ['@ah-prompt', '@ah-line']) ah.tmux('set-option', '-w', '-u', '-t', s.id, o);
    const before = screen(ah, s.id);
    const r = await resume(ah, s.uid);
    assert.equal(r.json().left, s.id, r.body);
    await back(ah, s.uid);
    assert.equal(screen(ah, s.id), before, 'nothing was typed');
  } finally {
    await cleanup(ah);
  }
});

test('Resume starts no second agent beside a program in front, which can be the first one out of sight, and types nothing into it', { timeout: 90_000 }, async () => {
  const ah = await startBed();
  try {
    const s = await gone(ah);
    writeFileSync(join(ah.project, 'build.sh'), 'while read -r line; do echo "took $line"; done\n');
    keys(ah, s.id, `bash ${join(ah.project, 'build.sh')}`, 'Enter');
    // tmux calls the script "bash" as well.
    await until(() => option(ah, s.id, 'pane_current_command') === 'bash', 5000, 'bash in front');
    await zz(500);
    const r = await resume(ah, s.uid);
    await zz(1500);
    assert.equal(r.status, 409, r.body);
    assert.equal(r.json().code, 'window_not_free');
    assert.match(r.json().error, /Something else is running.* yourself: \S*codex resume /, r.body);
    assert.doesNotMatch(screen(ah, s.id), /took/, 'the script read nothing');
    assert.deepEqual((await of(ah, s.uid)).map((w) => w.id), [s.id], 'no window more');
  } finally {
    await cleanup(ah);
  }
});

test("ah's line that stands there not entered gets no second one behind it, and no second agent", { timeout: 90_000 }, async () => {
  const ah = await startBed();
  try {
    const s = await gone(ah);
    const line = 'codex resume stands-here';
    keys(ah, s.id, line);
    ah.tmux('set-option', '-w', '-t', s.id, '@ah-line', line);
    await zz(300);
    const before = screen(ah, s.id);
    const r = await resume(ah, s.uid);
    assert.equal(r.status, 409, r.body);
    assert.match(r.json().error, /stands in its terminal, but not entered.*press Enter there if it's right, or clear it/, r.body);
    assert.equal(screen(ah, s.id), before);
  } finally {
    await cleanup(ah);
  }
});

test('the old terminal keeps the checkout it stands in, and is nobody any more who could speak for the session', { timeout: 120_000 }, async () => {
  const ah = await startBed();
  try {
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: ah.project });
    git('init', '-qb', 'main');
    git('commit', '-qm', 'init', '--allow-empty');
    const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'codex', cwd: ah.project, worktree: true } });
    assert.equal(made.status, 201, made.body);
    const { uid, id, checkoutId, worktree } = made.json();
    assert.ok(checkoutId && worktree, made.body);
    await back(ah, uid);
    await say(ah, uid, 'hello');
    await until(() => option(ah, id, '@ah-prompt') !== '', 15_000, 'its prompt kept');
    const said = (await of(ah, uid))[0].harnessId;
    await exits(ah, { uid });
    // What the old shell was given at its start: it proves the session until this goes on elsewhere.
    keys(ah, id, `printf '%s' "$AH_SESSION_TOKEN" > ${join(ah.dir, 'token')}`, 'Enter');
    await until(() => existsSync(join(ah.dir, 'token')) && readFileSync(join(ah.dir, 'token'), 'utf8').length > 20, 5000, 'its secret');
    const as = (title: string) => http(ah, 'PATCH', `/api/sessions/${uid}`, { body: { title }, headers: { 'x-ah-session': uid, 'x-ah-session-token': readFileSync(join(ah.dir, 'token'), 'utf8') } });
    assert.notEqual((await as('before')).json()?.code, 'invalid_session_token');
    keys(ah, id, 'touch half-');
    assert.equal((await resume(ah, uid)).json().left, id);
    const w = await back(ah, uid);
    assert.equal(w.harnessId, said);
    assert.equal(option(ah, w.id, 'pane_current_path'), worktree, 'in the same checkout');
    assert.equal((await as('after')).json()?.code, 'invalid_session_token', 'its secret is an old one');
    // Ended, the session leaves the checkout; the old terminal is still in it.
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/terminate`)).status, 200);
    await until(async () => !(await of(ah, uid)).length, 10_000, 'ended');
    const kept = await http(ah, 'DELETE', `/api/checkouts/${checkoutId}`);
    assert.equal(kept.json().code, 'checkout_busy', kept.body);
    ah.tmux('kill-window', '-t', id);
    await until(async () => (await http(ah, 'DELETE', `/api/checkouts/${checkoutId}`)).status === 200, 15_000, 'free once it is closed');
  } finally {
    await cleanup(ah);
  }
});

test("the restart after a crash goes on in a new window once, then says what's in the way: no terminal more each time", { timeout: 120_000 }, async () => {
  const ah = await startBed({ recovery: { auto: true, backoffSeconds: 1, maxBackoffSeconds: 1, jitterSeconds: 0, maxActionsPerMinute: 20 } });
  try {
    // Its prompt is never what it was, as in another folder.
    for (const f of ['.bashrc', '.bash_profile']) writeFileSync(join(ah.dir, 'home', f), "PROMPT_COMMAND='PS1=\"$(tr -dc a-z </dev/urandom | head -c 6) \\$ \"'\n");
    const s = await launch(ah, 'codex', ah.project);
    await say(ah, s.uid, 'hello');
    await until(() => option(ah, s.id, '@ah-prompt') !== '', 15_000, 'its prompt kept');
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'CRASH 3000' } });
    const second = await until(async () => (await of(ah, s.uid)).find((w) => w.agent === 'codex' && w.id !== s.id), 40_000, 'back in a new window by itself');
    await until(async () => !(await of(ah, s.uid))[0]?.recovery, 20_000, 'told to go on');
    await until(() => option(ah, second.id, '@ah-prompt') !== '', 15_000, 'its prompt kept');
    const count = (await windows(ah)).length;
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'CRASH 3000' } });
    const row = await until(async () => (await of(ah, s.uid)).find((w) => w.recovery?.state === 'needs_user')?.recovery, 40_000, 'held the second time').catch(async (err) => {
      throw new Error(`${err.message}\n${(await http(ah, 'GET', `/api/sessions/${s.uid}/recovery`)).body}\n${screen(ah, second.id)}`);
    });
    assert.match(row.evidence, /half typed in its terminal.* yourself: \S*codex resume /);
    assert.equal((await windows(ah)).length, count, 'no window more');
    // Yours goes on.
    assert.equal((await resume(ah, s.uid)).json().left, second.id);
    await back(ah, s.uid);
  } finally {
    await cleanup(ah);
  }
});
