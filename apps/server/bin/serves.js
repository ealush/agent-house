// How an `ah` command line is read before anything runs: both entry points (bin/ah.js here and at
// the repository's root) ask this first, and the CLI again.

/** These carry another command's line, whose `-h` is its own: `ah terminal self df -h`. */
const CARRIES = ['terminal', 'verify'];
/** Their options that take a value. */
const VALUED = ['--timeout', '--task', '--host'];

/** Whether it only asks how a command is used (`--help` or `-h`, before any `--`): then nothing is done. */
export function asksHelp([cmd, ...args]) {
  const end = args.indexOf('--');
  const own = end < 0 ? args : args.slice(0, end);
  if (cmd === '--help' || cmd === '-h' || own.includes('--help')) return true;
  const h = own.indexOf('-h');
  if (h < 0 || !CARRIES.includes(cmd)) return h >= 0;
  // The first word is the target; past it they're the command's.
  return own.slice(0, h).filter((a, i) => !a.startsWith('--') && !VALUED.includes(own[i - 1])).length < 2;
}

// Whether it starts the server: `serve`, or nothing but its own flags (`ah --port 7690`). Asked
// for help, or with any other flag, it doesn't: an agent's first `ah --help` started a second
// server on the running one's state (2026-12-20).
export const serves = (argv) => ['serve', '--port', '--host'].includes(argv[0] ?? 'serve') && !asksHelp(argv);
