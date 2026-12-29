// What a command printed, read back out of a window by the line ah typed for it (server/terminalCommands.ts), in windows of
// every width around that line's: real tmux, and what the shells were seen to do with a line that's longer than the window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { until } from './helpers.ts';

const TYPED = 'source /Users/someone/.local/state/ah/setups/0a1b2c3d-4e5f6a7b/go';
const PROMPT = 'someone@orbit demo % ';
const SAID = ['make: nothing to do', '', 'x'.repeat(130), 'cure it first'];

/** What stands there in a window this wide. `ahead`: typed before the shell was at its prompt, the terminal shows it once raw. */
const SHELLS: Record<string, (width: number) => string> = {
  // It breaks the line itself, at the end of each row, and leaves an empty one behind a line that ends right at the edge.
  zsh: (width) => {
    const row = `${PROMPT} ${TYPED}`;
    return `${Array.from({ length: Math.ceil(row.length / width) }, (_, i) => row.slice(i * width, (i + 1) * width)).join('\r\n')}\r\n${row.length % width ? '' : '\r\n'}`;
  },
  // It leaves that to the terminal, and one that ends right at the edge goes on there with what comes next.
  bash: (width) => {
    const row = `${PROMPT} ${TYPED}`;
    return row.length % width ? `${row}\r\n` : `${row} \r`;
  },
};

/** A tmux of this row's own, in windows of which `fn` finds what's wrong. */
async function inTmux(fn: (tmux: (...a: string[]) => Promise<string>, dir: string, commands: typeof import('../server/terminalCommands.ts')) => Promise<string[]>) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-last-'));
  mkdirSync(join(dir, 'tmux'), { mode: 0o700 });
  // The marks go into a folder of ah's own.
  Object.assign(process.env, { TMUX_TMPDIR: join(dir, 'tmux'), XDG_STATE_HOME: join(dir, 'state') });
  const { TMUX: _t, ...env } = process.env;
  const [commands, { tmux }] = await Promise.all([import('../server/terminalCommands.ts'), import('../server/tmux.ts')]);
  try {
    await tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'keep', 'sleep 300');
    const wrong = await fn(tmux, dir, commands);
    assert.deepEqual([wrong.length, ...wrong.slice(0, 4)], [0]);
  } finally {
    execFileSync('tmux', ['-S', join(dir, 'tmux', `tmux-${process.getuid!()}`, 'default'), 'kill-server'], { env });
  }
}

test('what ah’s own line printed is told from that line in a window of any width, whichever way its shell broke it', { timeout: 100_000 }, async () => {
  await inTmux(async (tmux, dir, { lastCommand }) => {
    const wrong: string[] = [];
    const all = Object.entries(SHELLS).flatMap(([shell, draw]) =>
      [true, false].flatMap((ahead) => Array.from({ length: 91 }, (_, i) => ({ shell, ahead, width: 30 + i, text: `${ahead ? ` ${TYPED}\r\n` : ''}${draw(30 + i)}${SAID.join('\r\n')}\r\nTHE END` }))));
    for (let from = 0; from < all.length; from += 24)
      await Promise.all(all.slice(from, from + 24).map(async ({ shell, ahead, width, text }, i) => {
        const file = join(dir, `${from + i}`);
        writeFileSync(file, text);
        const id = (await tmux('new-session', '-d', '-s', `w${from + i}`, '-x', String(width), '-y', '12', '-P', '-F', '#{window_id}', `cat '${file}'; sleep 100`)).trim();
        const last = await until(async () => { const l = await lastCommand(id, TYPED); return l?.output.endsWith('THE END') && l; }, 10_000, `${shell}, ${width} wide`);
        const [output, command] = [last.output.split('\n').slice(shell === 'zsh' && `${PROMPT} ${TYPED}`.length % width === 0 ? 1 : 0, -1), last.command.replace(/\s/g, '')];
        if (JSON.stringify(output) !== JSON.stringify(SAID) || last.truncated || !command.endsWith(TYPED.replace(/\s/g, ''))) wrong.push(`${shell}${ahead ? ', typed ahead' : ''}, ${width} wide: ${JSON.stringify([last.command, ...output])}`);
        await tmux('kill-session', '-t', `=w${from + i}`);
      }));
    return wrong;
  });
});

/** A command as somebody types it, and how it stands behind a prompt in a window this wide: the rows, and whether the cursor is on an empty one below. */
const broken = (shell: string, text: string, width: number) =>
  shell === 'zsh' ? `${Array.from({ length: Math.ceil(text.length / width) }, (_, i) => text.slice(i * width, (i + 1) * width)).join('\r\n')}${text.length % width ? '' : '\r\n'}` : `${text}${text.length % width ? '' : ' \r'}`;

test('the last command is whole in a window of any width, whoever typed it, and nothing that stands over it is taken for a part of it', { timeout: 100_000 }, async () => {
  const LONG = `make deploy TARGET=orbit NOTE='one two three' WORDS='${'ab cd efg '.repeat(5)}' && echo done`;
  await inTmux(async (tmux, dir, { lastCommand, markCommand }) => {
    const wrong: string[] = [];
    const prompts: Record<string, (width: number) => string> = {
      'a plain prompt': () => '$ ',
      // Its first row fills the window, as many a theme draws it.
      'a prompt of two rows': (width) => `╭─ ~/demo ${'·'.repeat(width - 10)}\r\n❯ `,
    };
    const all = Object.keys(SHELLS).flatMap((shell) => Object.keys(prompts).flatMap((prompt) => ['by hand', 'by ah'].flatMap((who) => Array.from({ length: 31 }, (_, i) => ({ shell, prompt, who, width: 30 + i * 3 + (who === 'by ah' ? 1 : 0) })))));
    for (let from = 0; from < all.length; from += 16)
      await Promise.all(all.slice(from, from + 16).map(async ({ shell, prompt, who, width }, i) => {
        const [name, before] = [`w${from + i}`, prompts[prompt]!(width)];
        const symbol = before.split('\n').at(-1)!;
        const typed = (line: string) => before.slice(0, before.length - symbol.length) + broken(shell, symbol + line, width);
        // Each is drawn as that shell does, by one that waits for a Return after each.
        const parts = [typed('ls'), `\r\n${'='.repeat(width)}\r\n${typed(LONG)}`, `\r\nbuilt\r\n${'-'.repeat(width)}\r\n`, `${before}`, `pwd`, `\r\n/demo\r\n${before}`, `cat`, `\r\n${'~'.repeat(width)}\r\n`, `\r\n${before}`];
        parts.forEach((p, n) => writeFileSync(join(dir, `${name}.${n}`), p));
        const id = (await tmux('new-session', '-d', '-s', name, '-x', String(width), '-y', '30', '-P', '-F', '#{window_id}', `exec bash -c 'stty -echo; for n in ${parts.map((_, n) => n).join(' ')}; do cat "${dir}/${name}.$n"; echo $n >"${dir}/${name}.at"; read -r; done'`)).trim();
        const at = (n: number) => until(async () => readFileSync(join(dir, `${name}.at`), 'utf8').trim() === String(n) || null, 10_000, `part ${n}`).then(() => new Promise((r) => setTimeout(r, 30)));
        const go = async (n: number) => { await tmux('send-keys', '-t', id, 'Enter'); await at(n); };
        const is = async (what: string, command: string, output: string) => {
          const last = await lastCommand(id);
          if (last?.command !== command || last.output !== output) wrong.push(`${shell}, ${prompt}, ${who}, ${width} wide, ${what}: ${JSON.stringify([last?.command, last?.output])}`);
        };
        await until(async () => existsSync(join(dir, `${name}.at`)) || null, 10_000, 'drawn');
        await at(0);
        await markCommand(id, who === 'by ah' ? 'ls' : undefined);
        await go(1);
        await markCommand(id, who === 'by ah' ? LONG : undefined);
        await go(2);
        await go(3);
        await is('the long one', LONG, `built\n${'-'.repeat(width)}`);
        await go(4);
        await markCommand(id);
        await go(5);
        await is('a short one under a full row', 'pwd', '/demo');
        await go(6);
        await markCommand(id);
        await go(7);
        // A Return while it waits, on an empty row under one that fills the window.
        await markCommand(id);
        await go(8);
        await is('a Return under a full row', 'cat', '~'.repeat(width));
        await tmux('kill-session', '-t', `=${name}`);
      }));
    return wrong;
  });
});

test('so it is in the shell of this machine, typed by hand, also while it runs', { timeout: 60_000 }, async () => {
  await inTmux(async (tmux, dir, { lastCommand, markCommand }) => {
    const wrong: string[] = [];
    for (const f of ['.bashrc', '.zshrc']) writeFileSync(join(dir, f), "PS1='$ '\n");
    const line = "echo aaaa bbbb cccc dddd eeee 'ffff'";
    const shell = process.env.SHELL || 'bash';
    // Twice and three times over the edge, just at it, a blank at it, and with room to spare.
    await Promise.all([13, 17, 18, 19, 22, 38, 39, 100].map(async (width) => {
      const id = (await tmux('new-session', '-d', '-x', String(width), '-y', '20', '-e', `HOME=${dir}`, '-e', `ZDOTDIR=${dir}`, '-P', '-F', '#{window_id}', shell)).trim();
      const shows = (what: string) => until(async () => (await tmux('capture-pane', '-p', '-t', id)).replace(/\s/g, '').endsWith(what.replace(/\s/g, '')) || null, 10_000, `${what} in ${width}`).then(() => new Promise((r) => setTimeout(r, 150)));
      const run = async (what: string, till: string) => {
        await tmux('send-keys', '-t', id, '-l', '--', what);
        await shows(what);
        await markCommand(id);
        await tmux('send-keys', '-t', id, 'Enter');
        await shows(till);
      };
      const is = async (what: string, running: boolean) => {
        const last = await lastCommand(id);
        if (last?.command !== what || last.running !== running || last.output.replace(/\s/g, '') !== 'aaaabbbbccccddddeeeeffff') wrong.push(`${width} wide: ${JSON.stringify(last)}`);
      };
      await shows('$');
      await run('true', 'true$');
      await run(line, 'eeeeffff$');
      await is(line, false);
      await run(`${line}; sleep 50`, 'eeeeffff');
      await is(`${line}; sleep 50`, true);
    }));
    return wrong;
  });
});
