// The terminal's colours. In a file of their own: a terminal loads after the page (theme.ts paints that).
import { paletteWorn, TERMINAL_BG, type OmarchyPalette } from './theme.ts';

/** The terminal palette the way Omarchy maps colors.toml for its own terminals. */
export function omarchyTerminal(p: OmarchyPalette): Record<string, string> {
  const c = p.colors;
  const or = (k: string, f: string) => c[k] ?? c[f];
  return {
    background: c.background,
    foreground: c.foreground,
    cursor: or('bright_foreground', 'foreground'),
    cursorAccent: c.background,
    selectionBackground: or('selection', 'lighter_background'),
    black: c.background,
    red: or('red', 'foreground'),
    green: or('green', 'foreground'),
    yellow: or('yellow', 'foreground'),
    blue: or('blue', 'foreground'),
    magenta: or('magenta', 'foreground'),
    cyan: or('cyan', 'foreground'),
    white: c.foreground,
    brightBlack: or('muted', 'dark_foreground'),
    brightRed: or('bright_red', 'red'),
    brightGreen: or('bright_green', 'green'),
    brightYellow: or('bright_yellow', 'yellow'),
    brightBlue: or('bright_blue', 'blue'),
    brightMagenta: or('bright_magenta', 'magenta'),
    brightCyan: or('bright_cyan', 'cyan'),
    brightWhite: or('bright_foreground', 'foreground'),
  };
}

/** xterm's palette right now: Omarchy's while following it, else ah's own. */
export function terminalTheme(): Record<string, string> {
  const worn = paletteWorn();
  return worn ? omarchyTerminal(worn) : TERMINAL_THEME;
}

// xterm palette. The terminal stays dark in both UI themes (code surfaces
// keep one high-contrast home, like the TUIs inside it expect), so there is
// exactly one palette. The canvas paints its own background; CSS variables
// can't reach it.
export const TERMINAL_THEME: Record<string, string> = {
  background: TERMINAL_BG,
  foreground: '#e8e6e1',
  cursor: '#f47199', // --accent: the brand's pink, as text on the dark ground
  cursorAccent: '#15161f',
  selectionBackground: '#e91e6355',
  black: '#1a1d23',
  red: '#e06c75',
  green: '#98c379',
  yellow: '#e5c07b',
  blue: '#61afef',
  magenta: '#c678dd',
  cyan: '#56b6c2',
  white: '#d7dae0',
  brightBlack: '#5c6370',
  brightRed: '#ef7b84',
  brightGreen: '#a9d48a',
  brightYellow: '#f0cd8c',
  brightBlue: '#74bdfa',
  brightMagenta: '#d58ce9',
  brightCyan: '#68c7d3',
  brightWhite: '#ffffff',
};
