// The program an agent's command line runs. A command is a shell line its owner wrote, and may set
// a key for the agent (`KEY="a secret" claude`): what's taken from it here can leave this machine,
// so a word is only called the program when it surely is one.

/** A word that can be a program, by name or by where it is. */
const PLAIN = /^[\w.@+:~/-]+$/;
/** The words a shell acts on itself: what follows one isn't simply that program's arguments. */
const SHELL_WORDS = new Set(['.', ':', 'alias', 'builtin', 'case', 'cd', 'command', 'coproc', 'declare', 'do', 'eval', 'export', 'for', 'function', 'if', 'let', 'local', 'printf', 'read', 'readonly', 'select', 'set', 'shift', 'source', 'test', 'then', 'time', 'trap', 'typeset', 'ulimit', 'umask', 'unset', 'until', 'while']);

/** The next word of a shell line and what's after it, quotes kept together; null when it isn't plainly a word. */
function word(line: string): { text: string; rest: string } | null {
  let text = '';
  let i = 0;
  for (; i < line.length && !/\s/.test(line[i]); i++) {
    const c = line[i];
    if (c === "'" || c === '"') {
      const end = line.indexOf(c, i + 1);
      const inside = end < 0 ? '' : line.slice(i + 1, end);
      // Inside double quotes a shell still runs `…` and $(…), which can hold quotes of their own.
      if (end < 0 || (c === '"' && /[`\\]|\$[({]/.test(inside))) return null;
      text += inside;
      i = end;
    } else if (/[`\\;&|<>(){}*?[\]!#]/.test(c) || (c === '$' && !/\w/.test(line[i + 1] ?? ''))) return null;
    else text += c;
  }
  return { text, rest: line.slice(i).trimStart() };
}

/** The program a command line runs, as it's written there; '' for an empty line (a shell), null when that can't be told. */
export function programOf(command: string): string | null {
  let line = command.trim();
  if (!line) return '';
  // What's set for it, then `exec`, whose own options come before the program.
  for (let exec = false; ; ) {
    const set = /^[A-Za-z_]\w*\+?=/.test(line);
    const w = word(line);
    if (!w || !w.text) return null;
    line = w.rest;
    if (set && !exec) continue;
    if (w.text === 'exec' && !exec) {
      exec = true;
      continue;
    }
    if (exec && w.text.startsWith('-')) {
      if (w.text === '-a') {
        const name = word(line);
        if (!name) return null;
        line = name.rest;
      } else if (!/^-[cl]+$/.test(w.text) && w.text !== '--') return null;
      continue;
    }
    return !w.text.startsWith('-') && PLAIN.test(w.text) && !SHELL_WORDS.has(w.text) ? w.text : null;
  }
}

/** The same, to be said elsewhere: without where it is, and by the agent's id when it can't be told. */
export const programName = (command: string, id: string): string => {
  const program = programOf(command);
  return program === '' ? '' : program?.split('/').pop() || id;
};
