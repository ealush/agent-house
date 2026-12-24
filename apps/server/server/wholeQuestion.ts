// A question read off the screen, whole: clients show the last line that ends in "?" as what is
// asked, and an agent breaks its lines at the window's edge. At 80 columns Claude Code's "Is this a
// directory you created or one you trust?" was asked as "you trust?".

/** Claude Code (2.1.358) asks about a folder the session is given beside its own (`--add-dir`: its Space's); the folder is on the lines under this. */
const ADDED_FOLDER = /^Adding a new directory:$/;
/** Over a question it is about a command, whose lines are its own. */
const COMMAND = /^(?:(?:bash|shell|run) command\b|would you like to run\b|\$ )/i;

/** `context` with its question on one line, led by the folder where that's what it asks about. */
export function wholeQuestion(context: string): string {
  const lines = context.split('\n');
  const asks = lines.findLastIndex((l) => /\?\s*$/.test(l));
  if (asks < 1 || lines.some((l) => COMMAND.test(l.trim()))) return context;
  const edge = Math.max(...lines.map((l) => l.trimEnd().length));
  // The window broke it there: the next word had no room.
  const broken = (i: number) => lines[i - 1].trimEnd().length + 1 + lines[i].trim().split(/\s/)[0].length > edge;

  const heading = lines.findIndex((l) => ADDED_FOLDER.test(l.trim()));
  if (heading >= 0 && heading + 2 <= asks) {
    let at = heading + 1;
    let folder = lines[at++].trim();
    // A long path goes on in the next line: after a "-" or a "/", at the very edge, or at a space.
    for (; at < asks && broken(at) && !/^[A-Z][a-z]* [a-z]/.test(lines[at].trim()); at++) {
      folder += (/[-/]$/.test(folder) || lines[at - 1].trimEnd().length >= edge ? '' : ' ') + lines[at].trim();
    }
    const question = lines.slice(at, asks + 1).map((l) => l.trim()).join(' ');
    return [...lines.slice(0, heading), `${lines[heading].trim()} ${folder} · ${question}`, ...lines.slice(asks + 1)].join('\n');
  }

  let from = asks;
  while (from > 0 && /^\s*[a-z]/.test(lines[from]) && broken(from)) from--;
  if (from === asks) return context;
  return [...lines.slice(0, from), lines.slice(from, asks + 1).map((l, i) => (i ? l.trim() : l.trimEnd())).join(' '), ...lines.slice(asks + 1)].join('\n');
}
