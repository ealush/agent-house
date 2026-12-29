// Terminal prompt text, made readable outside the terminal: the inbox card,
// the GUI's ask panel. An agent's TUI lays its prompts out for an 80-column
// window, so its text arrives hard-wrapped and framed by rules.

/** The prompt's own question ("Do you want to make this edit to calc.py?"), when a line of the screen text ends with one. */
export function questionLine(text: string): string | null {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.findLast((l) => l.endsWith('?')) ?? null;
}

/** The rows of a screen's text without the TUI's rules (──, ╌╌, ....), which only frame things in a terminal. */
export const unframed = (text: string, drop?: string | null): string[] =>
  text.split('\n').filter((l) => !/^[\s─━╌╍┄┅┈┉╴╶\-–—_=·•.…⎯]+$/.test(l) && (!drop || l.trim() !== drop));

/** The same as one text. Its rows stay as drawn: nothing here says which of them the window broke. */
export const cleanScreen = (text: string, drop?: string | null): string =>
  unframed(text, drop).map((l) => l.trim()).join('\n').replace(/^\n+|\n+$/g, '');
