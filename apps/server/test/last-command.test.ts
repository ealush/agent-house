// What a command printed, read back out of a window by the line ah typed for it (server/terminalCommands.ts), in windows of
// every width around that line's: real tmux, and what the shells were seen to do with a line that's longer than the window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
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

test('what ah’s own line printed is told from that line in a window of any width, whichever way its shell broke it', { timeout: 100_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-last-'));
  process.env.TMUX_TMPDIR = join(dir, 'tmux');
  mkdirSync(process.env.TMUX_TMPDIR, { mode: 0o700 });
  const { TMUX: _t, ...env } = process.env;
  const [{ lastCommand }, { tmux }] = await Promise.all([import('../server/terminalCommands.ts'), import('../server/tmux.ts')]);
  const wrong: string[] = [];
  try {
    await tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'keep', 'sleep 300');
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
    assert.deepEqual([wrong.length, ...wrong.slice(0, 4)], [0]);
  } finally {
    execFileSync('tmux', ['-S', join(process.env.TMUX_TMPDIR, `tmux-${process.getuid!()}`, 'default'), 'kill-server'], { env });
  }
});
