// Resume starts an exited agent again in its own window, by a line typed into the shell it left behind and an Enter. What
// somebody left half typed there must never run by that Enter. Real host, real tmux and bash, a stand-in agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, http, until, type Ah } from './helpers.ts';
import { launch, say, startBed, windows } from './fake-agents.ts';

const gone = async (ah: Ah & { project: string }) => {
  const s = await launch(ah, 'codex', ah.project);
  await say(ah, s.uid, 'hello');
  await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'CRASH' } });
  await until(async () => (await windows(ah)).some((w) => w.uid === s.uid && !w.agent && w.status !== 'busy'), 15_000, 'the agent gone');
  await new Promise((r) => setTimeout(r, 1500));
  return s;
};
const screen = (ah: Ah, id: string) => ah.tmux('capture-pane', '-p', '-J', '-t', id).trimEnd();

/** What's left half typed, by keys as somebody presses them. Were it to run, with ah's line behind it, a file "ran" would stand in the project. */
const HALF: Record<string, string[]> = {
  'a command': ['touch RAN '],
  'one that goes on in the next line': ['touch RAN \\', 'Enter'],
  'one that waits for the next': ['touch RAN &&', 'Enter'],
  'an open quote': ["touch RAN '", 'Enter'],
  'an open loop': ['for i in 1; do touch RAN', 'Enter'],
};
for (const [what, keys] of Object.entries(HALF))
  test(`Resume with ${what} half typed in the window presses no Enter on it, and says why`, { timeout: 90_000 }, async () => {
    const ah = await startBed();
    try {
      const s = await gone(ah);
      for (const k of keys) ah.tmux('send-keys', '-t', s.id, ...(k === 'Enter' ? [k] : ['-l', k.replace('RAN', join(ah.project, 'ran'))]));
      await new Promise((r) => setTimeout(r, 500));
      const before = screen(ah, s.id);
      const r = await http(ah, 'POST', `/api/sessions/${s.uid}/resume`);
      await new Promise((r) => setTimeout(r, 2500));
      const ran = readdirSync(ah.project).filter((f) => f.startsWith('ran'));
      assert.deepEqual(ran, [], 'nothing of it ran');
      assert.equal(screen(ah, s.id), before, 'nothing was typed');
      assert.equal(r.status, 409, r.body);
      assert.equal(r.json().code, 'window_not_free', r.body);
      assert.match(r.json().error, /half typed in its terminal/, r.body);
      // Cleared by hand, Resume is there again.
      ah.tmux('send-keys', '-t', s.id, 'C-c');
      await new Promise((r) => setTimeout(r, 500));
      const again = await http(ah, 'POST', `/api/sessions/${s.uid}/resume`);
      assert.equal(again.status, 201, again.body);
      await until(async () => (await windows(ah)).some((w) => w.uid === s.uid && w.agent === 'codex'), 20_000, 'the agent back');
    } finally {
      await cleanup(ah);
    }
  });

const resumes = async (ah: Ah, s: { uid: string; id: string }) => {
  const r = await http(ah, 'POST', `/api/sessions/${s.uid}/resume`);
  assert.equal(r.status, 201, `${r.body}\n${screen(ah, s.id)}`);
  await until(async () => (await windows(ah)).some((w) => w.uid === s.uid && w.agent === 'codex'), 20_000, 'the agent back');
};
const type = (ah: Ah, id: string, line: string) => ah.tmux('send-keys', '-t', id, '-l', line, ';', 'send-keys', '-t', id, 'Enter');

test('Resume types nothing into a script that runs in front, though tmux calls it bash as well', { timeout: 90_000 }, async () => {
  const ah = await startBed();
  try {
    const s = await gone(ah);
    writeFileSync(join(ah.project, 'build.sh'), 'while read -r line; do echo "took $line"; done\n');
    type(ah, s.id, `bash ${join(ah.project, 'build.sh')}`);
    await until(() => ah.tmux('display-message', '-p', '-t', s.id, '#{pane_current_command}').trim() === 'bash', 5000, 'bash in front');
    await new Promise((r) => setTimeout(r, 500));
    const r = await http(ah, 'POST', `/api/sessions/${s.uid}/resume`);
    await new Promise((r) => setTimeout(r, 1500));
    assert.doesNotMatch(screen(ah, s.id), /took/, 'the script read nothing');
    assert.equal(r.status, 409, r.body);
    assert.match(r.json().error, /Something else is running/, r.body);
  } finally {
    await cleanup(ah);
  }
});

test('Resume still works where the prompt changed since, and in a window opened before ah kept its prompt', { timeout: 120_000 }, async () => {
  const ah = await startBed();
  try {
    writeFileSync(join(ah.dir, 'home', '.bashrc'), "PS1='[\\t] \\W $ '\n");
    writeFileSync(join(ah.dir, 'home', '.bash_profile'), "PS1='[\\t] \\W $ '\n");
    const s = await gone(ah);
    assert.match(ah.tmux('show-options', '-w', '-v', '-t', s.id, '@ah-prompt'), /^\[[\d:]+\] \S+ \$$/m, 'kept as it stood');
    await resumes(ah, s);
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'CRASH' } });
    await until(async () => (await windows(ah)).some((w) => w.uid === s.uid && !w.agent && w.status !== 'busy'), 15_000, 'gone again');
    await new Promise((r) => setTimeout(r, 1500));
    ah.tmux('set-option', '-w', '-u', '-t', s.id, '@ah-prompt');
    await resumes(ah, s);
  } finally {
    await cleanup(ah);
  }
});

test("Resume where the prompt isn't known types nothing and gives the line to type yourself", { timeout: 90_000 }, async () => {
  const ah = await startBed();
  try {
    const s = await gone(ah);
    ah.tmux('set-option', '-w', '-u', '-t', s.id, '@ah-prompt');
    ah.tmux('send-keys', '-t', s.id, 'C-l');
    await new Promise((r) => setTimeout(r, 500));
    ah.tmux('clear-history', '-t', s.id);
    const before = screen(ah, s.id);
    const r = await http(ah, 'POST', `/api/sessions/${s.uid}/resume`);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(r.status, 409, r.body);
    assert.match(r.json().error, /can't tell whether .* start the agent there yourself: \S*codex resume /, r.body);
    assert.equal(screen(ah, s.id), before, 'nothing was typed');
  } finally {
    await cleanup(ah);
  }
});
