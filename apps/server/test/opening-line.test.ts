// The line that opens a page's terminal in tmux. A window can close, or its session end, between
// the host's look and that line: a command in it that didn't say what it's for was then done to
// another session. ah's own got a setting that let tmux end it, with every session in it unlisted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startPty } from '../server/pty.ts';
import { openingLine } from '../server/terminal.ts';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const VIEWER = 'ah-v-0a0b0c0d';

/** The commands of a line, as tmux splits it. */
const commands = (line: string[]) => line.reduce<string[][]>((all, word) => (word === ';' ? [...all, []] : (all.at(-1)!.push(word), all)), [[]]);

/** Every command in it that doesn't name exactly what it's for, those inside an if-shell or a hook too. */
function unnamed(line: string[], session: string, windowId: string): string[] {
  const named = (words: string) =>
    words === `has-session -t =${session}:${windowId}` || words === `new-session -t =${session} -s ${VIEWER}` || words === 'set-option -s set-clipboard on' // the server's own, whoever asks
    || new RegExp(`^(set-option|set-hook|if-shell|select-window|kill-session|detach-client)( -F)? -[ts] '?=${VIEWER}(:|:${windowId})?'?( |$)`).test(words);
  // A command inside a word starts it, or comes after a quote or a semicolon.
  const inside = (word: string) => [...word.replaceAll('\\"', '"').matchAll(/(?:^|["']|; )([a-z]+-[a-z]+(?=[ ;"']|$)[^;"]*)/g)].map((m) => m[1].trim());
  // What an if-shell runs comes after its condition; what a hook runs is its last word.
  const runs = (c: string[]) => (c[0] === 'if-shell' ? c.slice(c.includes('-t') ? 5 : 3) : c[0] === 'set-hook' ? c.slice(-1) : []);
  return commands(line).flatMap((c) => [c.join(' '), ...runs(c).flatMap(inside)]).filter((c) => !named(c));
}

test('every command that opens a terminal says exactly what it’s for', () => {
  const line = openingLine('it', VIEWER, '@7');
  assert.deepEqual(commands(line).map((c) => c[0]), ['has-session', 'new-session', ...Array(5).fill('set-option'), 'if-shell', 'if-shell', 'if-shell', 'set-hook']);
  assert.deepEqual(unnamed(line, 'it', '@7'), []);
  // The look itself: one without is found, wherever it stands.
  assert.deepEqual(unnamed([...line, ';', 'set-option', 'status', 'off'], 'it', '@7'), ['set-option status off']);
  for (const command of ['set-option', 'kill-session', 'detach-client', 'select-window']) {
    const without = line.map((w) => w.replace(new RegExp(`(${command}(?: -F)?) -[ts] '=[^']*'`), '$1'));
    assert.notDeepEqual(without, line, command);
    assert.notDeepEqual(unnamed(without, 'it', '@7'), [], `${command} without what it's for`);
  }
});

const ENDS: Record<string, string> = {
  'its window closes': 'kill-window -t @2',
  'its session is ended': 'kill-session -t =it',
  'its session is renamed': 'rename-session -t =it new',
  'its window moves away': 'move-window -d -s @2 -t other:',
  'the page leaves': `kill-session -t =${VIEWER}`,
};

/** `what` happens before the line (0) or after its nth command, with `pages` others open: what changed for every session but the viewer's. */
async function during(what: string, step: number, pages: number) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-line-'));
  const env = { ...process.env, TERM: 'xterm-256color', HOME: dir, SHELL: '/bin/sh' } as Record<string, string>;
  delete env.TMUX;
  delete env.TMUX_PANE;
  const socket = join(dir, 's');
  const t = (...a: string[]) => new Promise<string>((r) => execFile('tmux', ['-S', socket, '-f', '/dev/null', ...a], { env }, (err, out) => r(err ? '' : out.trimEnd())));
  const terms: ReturnType<typeof startPty>[] = [];
  const open = (line: string[]) => {
    const term = startPty('tmux', ['-S', socket, ...line], { name: 'xterm-256color', cols: 60, rows: 20, cwd: dir, env });
    term.onData(() => {});
    terms.push(term);
    return term;
  };
  try {
    await t('new-session', '-d', '-s', 'other', 'cat', ';', 'new-session', '-d', '-s', 'it', 'cat', ';', 'new-window', '-d', '-t', 'it:', 'cat', ';', 'new-window', '-d', '-t', 'it:', 'cat');
    // The owner's own, of the same names as ours.
    for (const s of ['it', 'other']) await t('set-hook', '-t', `=${s}:`, 'session-window-changed', `set-option -g @hooked ${s}`, ';', 'set-option', '-t', `=${s}:`, 'status', 'off');
    await t('set-option', '-s', 'set-clipboard', 'on');
    for (let i = 0; i < pages; i++) open(openingLine('it', `ah-v-beside${i}`, '@3'));
    await pause(pages ? 250 : 0);
    const look = async () => {
      const seen: Record<string, string> = { all: [await t('show-options', '-g'), await t('show-options', '-s'), await t('show-hooks', '-g')].join('\n') };
      for (const s of (await t('list-sessions', '-F', '#{session_name}')).split('\n')) if (s && s !== VIEWER) seen[s === 'new' ? 'it' : s] = [await t('show-options', '-t', `=${s}:`), await t('show-hooks', '-t', `=${s}:`), await t('show-environment', '-t', `=${s}`)].join('\n');
      return seen;
    };
    const before = await look();
    if (step === 0) await t(...ENDS[what].split(' '));
    const act = join(dir, 'act');
    writeFileSync(act, `#!/bin/sh\nunset TMUX TMUX_PANE\nexec tmux -S '${socket}' ${ENDS[what]}\n`, { mode: 0o755 });
    const line = commands(openingLine('it', VIEWER, '@2'));
    if (step) line.splice(step, 0, ['run-shell', act]);
    const term = open(line.flatMap((c, i) => (i ? [';', ...c] : c)));
    await pause(450);
    const after = await look();
    if (what === 'its session is ended') delete before.it;
    const viewer = await t('list-windows', '-t', `=${VIEWER}`, '-F', '#{window_id}');
    return { before, after, ended: term.ended, viewer };
  } finally {
    for (const term of terms) term.kill();
    await t('kill-server');
    rmSync(dir, { recursive: true, force: true });
  }
}

test('whatever ends at whichever step of it, no other session is changed', { timeout: 110_000 }, async () => {
  const steps = commands(openingLine('it', VIEWER, '@2')).length;
  const all = Object.keys(ENDS).flatMap((what) => [0, 1, 2].flatMap((pages) => Array.from({ length: steps + 1 }, (_, step) => ({ what, pages, step }))));
  const next = all[Symbol.iterator]();
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (const { what, pages, step } of next) {
      if (what === 'the page leaves' && step < 2) continue;
      const { before, after, ended, viewer } = await during(what, step, pages);
      const when = `${what}, ${step ? `after command ${step}` : 'before the line'}, ${pages} other pages`;
      assert.deepEqual(after, before, when);
      // What can happen, as tmux runs the line in one go: nothing is opened, nothing is left.
      if (step === 0) assert.deepEqual([ended, viewer], [true, ''], when);
    }
  }));
});
