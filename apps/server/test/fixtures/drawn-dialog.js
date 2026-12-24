// Shows a screen captured from Claude Code, and records every key it gets as one KEY:<json> line
// in a log file. SIGUSR2 shows the next of its screens, as Claude redraws once a prompt has gone.
// In a screen, "{t}" counts seconds: the row of an agent still at work, which never stands still.
//
//   node drawn-dialog.js <log> <screen file>…
import { appendFileSync, readFileSync } from 'node:fs';

const [log, ...files] = process.argv.slice(2);
const screens = files.map((f) => readFileSync(f, 'utf8').trimEnd());
let at = 0;
let seconds = 6;
const draw = () => process.stdout.write(`\x1b[2J\x1b[H${screens[at].replaceAll('{t}', String(seconds)).split('\n').join('\r\n')}`);
process.stdin.setRawMode(true);
process.stdin.on('data', (d) => appendFileSync(log, `KEY:${JSON.stringify(d.toString('utf8'))}\n`));
process.stdout.on('resize', draw);
process.on('SIGUSR2', () => {
  at = Math.min(at + 1, screens.length - 1);
  draw();
});
setInterval(() => {
  seconds++;
  if (screens[at].includes('{t}')) draw();
}, 1000);
draw();
