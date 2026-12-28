// Between ah and `prisma migrate deploy` (migrator.ts), leading the group that command and its engine run in. It
// starts them once ah has written down which group that is, and its standard input ends when ah does, however
// ah ends: then all of the group does. So nothing writes in the database once ah is gone.
import { spawn } from 'node:child_process';

let begun = false;
const end = () => process.kill(-process.pid, 'SIGKILL');
process.stdin.on('data', () => {
  if (begun) return;
  begun = true;
  spawn(process.execPath, process.argv.slice(2), { stdio: ['ignore', 'inherit', 'inherit'] })
    .on('error', (err) => (console.error(err.message), process.exit(1)))
    .on('exit', (code) => process.exit(code ?? 1));
});
process.stdin.on('end', end).on('error', end);
