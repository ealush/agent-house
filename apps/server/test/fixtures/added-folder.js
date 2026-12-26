#!/usr/bin/env node
// Claude Code 2.1.358's question about a folder a session is given beside its own, as captured at 80
// columns: the arrows move its cursor, Enter picks. Yes prints ADDED and a prompt, No prints WITHOUT.
// It asks about the folder of its `--add-dir`; a `.asks` file where it starts names another, or how it's written.
// A `.loses` file says how many keys it doesn't hear at first: the real one draws before it listens.
// `--screen` is another question of Claude Code's with the same two rows, No and Yes, as captured.
import { existsSync, readFileSync } from 'node:fs';
const given = process.argv[process.argv.indexOf('--add-dir') + 1];
const about = existsSync('.asks') ? readFileSync('.asks', 'utf8').replaceAll('{dir}', given) : process.argv.includes('--add-dir') ? given : null;
const other = process.argv.includes('--screen') ? process.argv[process.argv.indexOf('--screen') + 1] : 'added-folder/80.txt';
const captured = readFileSync(new URL(`../../server/fixtures/${other}`, import.meta.url), 'utf8');
let deaf = existsSync('.loses') ? Number(readFileSync('.loses', 'utf8')) : 0;
const screen = about === null ? captured : captured.replace('/home/me/garden/spaces/Shop', () => about);
let yes = false;
let done = false;
const draw = () => process.stdout.write(`\x1b[2J\x1b[H${(yes ? screen.replace('❯ No,', '  No,').replace('  Yes,', '❯ Yes,') : screen).replaceAll('\n', '\r\n')}`);
process.stdin.setRawMode(true);
process.stdin.resume();
// ah sends an arrow and Enter together: each is a key of its own.
process.stdin.on('data', (d) => {
  for (const key of d.toString().match(/\x1b[[O][AB]|\r/g) ?? []) {
    if (done) return;
    if (deaf-- > 0) continue;
    if (key === '\r') {
      done = true;
      process.stdout.write(`\x1b[2J\x1b[H${yes ? 'ADDED' : 'WITHOUT'}\r\n> `);
    } else {
      yes = key.endsWith('B');
      draw();
    }
  }
});
draw();
