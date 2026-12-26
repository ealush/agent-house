// UI shortcuts for ah itself: navigation, sessions, splits. Terminal bytes
// (arrows into the pty, the touch key bar) stay in keyboard.ts.
//
// Default chords live in packages/protocol/keymap.json, which the app is held to too. A
// device may override them in localStorage (`ah.shortcuts.v1`).
// A chord needs Ctrl, Alt, or Super, so a plain letter still reaches the agent.
// Matching uses the character the layout produces (Colemak included), except
// digits and punctuation, which stay on the physical key so Shift does not turn
// "1" into "!" or "\" into "|".

import keymap from '../../../packages/protocol/keymap.json' with { type: 'json' };

export type Scope = 'app' | 'terminal' | 'field' | 'dialog' | 'ask';

export type Chord = {
  key: string;
  meta?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  /** A second key pressed after this one, like VS Code's ⌃K ⌃S (the app's two-key chords). One step at most. */
  then?: Chord;
};

/** A chord as the keymap writes it: "ctrl+shift+p", "alt+meta+n", "ctrl+shift+Space"; a two-key one "ctrl+k ctrl+s". */
export function chordFromText(text: string): Chord {
  const [step, next] = text.split(' ');
  const [, mods, key] = /^((?:(?:ctrl|alt|shift|meta)\+)*)(.+)$/.exec(step)!;
  const chord: Chord = { key: key === 'Space' ? ' ' : key };
  for (const mod of mods.split('+')) if (mod) chord[mod as 'ctrl'] = true;
  if (next) chord.then = chordFromText(next);
  return chord;
}

function defaultChords(id: CommandId): Chord[] {
  const entry = (keymap.commands as Record<string, { chords: string[]; browserTakes?: string[] }>)[id];
  return entry ? entry.chords.filter((t) => !entry.browserTakes?.includes(t)).map(chordFromText) : [];
}

type Digit = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';

export type CommandId =
  | `workspace-${Digit}`
  | `to-workspace-${Digit}`
  | 'command-palette'
  | 'switcher'
  | 'new-session'
  | 'new-project'
  | 'cycle-prev'
  | 'cycle-next'
  | 'toggle-sidebar'
  | 'go-inbox'
  | 'go-review'
  | 'go-jobs'
  | 'go-usage'
  | 'go-notes'
  | 'new-note'
  | 'go-settings'
  | 'toggle-view'
  | 'toggle-steps'
  | 'toggle-panel'
  | 'reply'
  | 'approve'
  | 'deny'
  | 'terminate'
  | 'interrupt'
  | 'send-now'
  | 'clear-queue'
  | 'rename'
  | 'fork'
  | 'send-to'
  | 'pin'
  | 'panel-diff'
  | 'panel-files'
  | 'panel-chat'
  | 'panel-queue'
  | 'panel-snapshots'
  | 'panel-preview'
  | 'panel-stack'
  | 'panel-terminal'
  | 'pick-model'
  | 'pick-effort'
  | 'copy-last'
  | 'jump-latest'
  | 'browse-messages'
  | 'scrollback'
  | 'copy-attach'
  | 'toggle-keys'
  | 'session-menu'
  | 'focus-sidebar'
  | 'focus-main'
  | 'reload-page'
  | 'split-right'
  | 'split-below'
  | 'split-left'
  | 'split-above'
  | 'balance-panes'
  | 'swap-pane-left'
  | 'swap-pane-right'
  | 'swap-pane-up'
  | 'swap-pane-down'
  | 'focus-pane-next'
  | 'focus-pane-prev'
  | 'close-pane'
  | 'focus-pane-left'
  | 'focus-pane-right'
  | 'focus-pane-up'
  | 'focus-pane-down'
  | 'move-pane-left'
  | 'move-pane-right'
  | 'move-pane-up'
  | 'move-pane-down'
  | 'toggle-split'
  | 'resize-left'
  | 'resize-right'
  | 'resize-up'
  | 'resize-down'
  | 'resize-mode'
  | 'pane-mode'
  | 'replace-pane'
  | 'open-in-pane'
  | 'scratchpad'
  | 'maximize-pane'
  | 'exit-split'
  | 'show-shortcuts'
  | 'go-search'
  | 'worktrees'
  | 'switch-branch'
  | 'move-machine';

export type CommandGroup = 'Navigate' | 'Session' | 'Workspace';

/** One to three extra words that find this item after matches on its own name. */
export type SearchTerms = readonly [string] | readonly [string, string] | readonly [string, string, string];

export type Command = {
  id: CommandId;
  group: CommandGroup;
  label: string;
  chords: Chord[];
  /** Where the chord is allowed to steal the key. `ask` is never listed: those dialogs own the keyboard. */
  scopes: Array<Exclude<Scope, 'ask'>>;
  /**
   * In a text box the chord also edits text (Ctrl+Shift+← selects a word), so it fires
   * only when that edit has nowhere to go: the caret at the start or end, or the box empty.
   */
  field?: FieldEdge;
  /** Related words. A query that hits only these ranks under one that hits the name. */
  terms?: SearchTerms;
};

export type FieldEdge = 'start' | 'end' | 'empty';
export type FieldState = Partial<Record<FieldEdge, boolean>>;

const nav: Array<Exclude<Scope, 'ask'>> = ['app', 'terminal', 'field'];
const session: Array<Exclude<Scope, 'ask'>> = ['app', 'terminal', 'field'];
/** Ctrl+Alt chords edit nothing in a text box, so they work from the composer too. */
const act: Array<Exclude<Scope, 'ask'>> = ['app', 'terminal', 'field'];

const CATALOG: Array<Omit<Command, 'chords'>> = [
  {
    id: 'command-palette',
    group: 'Navigate',
    label: 'Command palette',
    scopes: ['app', 'terminal', 'field'],
  },
  {
    id: 'switcher',
    group: 'Navigate',
    label: 'Search or jump',
    scopes: ['app', 'terminal', 'field', 'dialog'],
  },
  {
    id: 'cycle-prev',
    group: 'Navigate',
    label: 'Previous session',
    scopes: ['app', 'terminal', 'field'],
    // In a draft, ⌥↑ moves the caret by a paragraph on a Mac: switch only from its start.
    field: 'start',
  },
  {
    id: 'cycle-next',
    group: 'Navigate',
    label: 'Next session',
    scopes: ['app', 'terminal', 'field'],
    // In a draft, ⌥↓ moves the caret by a paragraph on a Mac: switch only from its end.
    field: 'end',
  },
  {
    id: 'new-session',
    group: 'Navigate',
    label: 'New session',
    scopes: nav,
  },
  {
    id: 'new-project',
    group: 'Navigate',
    label: 'New Space',
    scopes: nav,
  },
  {
    id: 'toggle-sidebar',
    group: 'Navigate',
    label: 'Toggle sidebar',
    scopes: nav,
  },
  {
    id: 'go-inbox',
    group: 'Navigate',
    label: 'Inbox',
    scopes: nav,
  },
  {
    id: 'go-review',
    group: 'Navigate',
    label: 'Review',
    scopes: nav,
  },
  {
    id: 'go-jobs',
    group: 'Navigate',
    label: 'Jobs',
    scopes: nav,
    terms: ['schedule', 'cron', 'workflow'],
  },
  {
    id: 'go-usage',
    group: 'Navigate',
    label: 'Usage',
    scopes: nav,
    terms: ['tokens', 'cost', 'quota'],
  },
  {
    id: 'go-notes',
    group: 'Navigate',
    label: 'Notes',
    scopes: nav,
    terms: ['scratchpad', 'markdown', 'jot'],
  },
  {
    id: 'new-note',
    group: 'Navigate',
    label: 'New note',
    scopes: nav,
    terms: ['scratchpad', 'write', 'idea'],
  },
  {
    id: 'go-search',
    group: 'Navigate',
    label: 'Search',
    scopes: nav,
    // History lives in the Inbox's search now: the word still finds it.
    terms: ['history', 'find', 'full text'],
  },
  {
    id: 'worktrees',
    group: 'Navigate',
    label: 'Worktrees',
    scopes: nav,
    terms: ['branches', 'checkouts', 'clean'],
  },
  {
    id: 'go-settings',
    group: 'Navigate',
    label: 'Settings',
    scopes: nav,
  },
  {
    id: 'focus-sidebar',
    group: 'Navigate',
    label: 'Focus the session list',
    scopes: ['app', 'terminal', 'field'],
  },
  {
    id: 'focus-main',
    group: 'Navigate',
    label: 'Focus the session',
    scopes: ['app', 'terminal', 'field'],
  },
  {
    id: 'reload-page',
    group: 'Navigate',
    label: 'Reload page',
    scopes: ['app', 'terminal', 'field'],
  },
  {
    id: 'show-shortcuts',
    group: 'Navigate',
    label: 'Keyboard shortcuts',
    scopes: ['app', 'terminal', 'field'],
  },
  {
    id: 'toggle-view',
    group: 'Session',
    label: 'Chat or terminal',
    scopes: session,
  },
  {
    id: 'panel-terminal',
    group: 'Session',
    label: 'Terminal',
    scopes: session,
  },
  {
    id: 'toggle-steps',
    group: 'Session',
    label: 'Hide / show steps',
    scopes: act,
    terms: ['tool calls', 'collapse', 'thinking'],
  },
  {
    id: 'toggle-panel',
    group: 'Session',
    label: 'Toggle side panel',
    scopes: session,
  },
  {
    id: 'reply',
    group: 'Session',
    label: 'Reply',
    scopes: act,
  },
  {
    id: 'approve',
    group: 'Session',
    label: 'Approve',
    scopes: act,
  },
  {
    id: 'deny',
    group: 'Session',
    label: 'Deny',
    scopes: act,
  },
  {
    id: 'interrupt',
    group: 'Session',
    label: 'Stop the turn',
    scopes: act,
  },
  {
    id: 'send-now',
    group: 'Session',
    label: 'Send next queued now',
    scopes: act,
  },
  {
    id: 'clear-queue',
    group: 'Session',
    label: 'Cancel all queued',
    scopes: act,
  },
  {
    id: 'pick-model',
    group: 'Session',
    label: 'Switch model',
    scopes: act,
  },
  {
    id: 'pick-effort',
    group: 'Session',
    label: 'Switch reasoning effort',
    scopes: act,
  },
  {
    id: 'copy-last',
    group: 'Session',
    label: "Copy the agent's last reply",
    scopes: act,
  },
  {
    id: 'jump-latest',
    group: 'Session',
    label: 'Jump to latest',
    scopes: act,
  },
  {
    id: 'browse-messages',
    group: 'Session',
    label: 'Browse messages',
    scopes: act,
  },
  {
    id: 'switch-branch',
    group: 'Session',
    label: 'Switch branch…',
    scopes: session,
    terms: ['git', 'checkout'],
  },
  {
    id: 'move-machine',
    group: 'Session',
    label: 'Move to Another Machine…',
    scopes: act,
    terms: ['host', 'computer', 'continue'],
  },
  {
    id: 'rename',
    group: 'Session',
    label: 'Rename session',
    scopes: act,
  },
  {
    id: 'fork',
    group: 'Session',
    label: 'Fork session…',
    scopes: act,
  },
  {
    id: 'send-to',
    group: 'Session',
    label: 'Send to…',
    scopes: act,
  },
  {
    id: 'pin',
    group: 'Session',
    label: 'Pin',
    scopes: act,
  },
  {
    id: 'panel-diff',
    group: 'Session',
    label: 'Diff',
    scopes: act,
    terms: ['panel'],
  },
  {
    id: 'panel-files',
    group: 'Session',
    label: 'Files',
    scopes: act,
    terms: ['panel'],
  },
  {
    id: 'panel-chat',
    group: 'Session',
    label: 'Side chat',
    scopes: act,
    terms: ['panel'],
  },
  {
    id: 'panel-queue',
    group: 'Session',
    label: 'Queue',
    scopes: act,
    terms: ['panel'],
  },
  {
    id: 'panel-snapshots',
    group: 'Session',
    label: 'Snapshots',
    scopes: act,
    terms: ['panel'],
  },
  {
    id: 'panel-preview',
    group: 'Session',
    label: 'Preview',
    terms: ['browser', 'storybook', 'panel'],
    scopes: act,
  },
  {
    id: 'panel-stack',
    group: 'Session',
    label: 'Stack',
    terms: ['review', 'pull requests', 'gh stack'],
    scopes: act,
  },
  {
    id: 'session-menu',
    group: 'Session',
    label: 'Session menu',
    scopes: act,
  },
  {
    id: 'scrollback',
    group: 'Session',
    label: 'Scrollback as text',
    scopes: act,
  },
  {
    id: 'copy-attach',
    group: 'Session',
    label: 'Copy attach command',
    scopes: act,
  },
  {
    id: 'toggle-keys',
    group: 'Session',
    label: 'Show or hide on-screen keys',
    scopes: act,
  },
  {
    id: 'terminate',
    group: 'Session',
    label: 'Terminate session',
    scopes: act,
  },
  {
    id: 'split-right',
    group: 'Workspace',
    label: 'Split right',
    terms: ['pane'],
    scopes: session,
  },
  {
    id: 'split-below',
    group: 'Workspace',
    label: 'Split below',
    terms: ['pane'],
    scopes: session,
  },
  {
    id: 'split-left',
    group: 'Workspace',
    label: 'Split left',
    scopes: act,
    terms: ['pane', 'beside'],
  },
  {
    id: 'split-above',
    group: 'Workspace',
    label: 'Split above',
    scopes: act,
    terms: ['pane'],
  },
  {
    id: 'close-pane',
    group: 'Workspace',
    label: 'Close pane',
    scopes: session,
    field: 'empty',
  },
  {
    id: 'focus-pane-left',
    group: 'Workspace',
    label: 'Pane left',
    scopes: session,
    field: 'start',
  },
  {
    id: 'focus-pane-right',
    group: 'Workspace',
    label: 'Pane right',
    scopes: session,
    field: 'end',
  },
  {
    id: 'focus-pane-up',
    group: 'Workspace',
    label: 'Pane up',
    scopes: session,
    field: 'start',
  },
  {
    id: 'focus-pane-down',
    group: 'Workspace',
    label: 'Pane down',
    scopes: session,
    field: 'end',
  },
  {
    id: 'move-pane-left',
    group: 'Workspace',
    label: 'Move pane left',
    scopes: session,
  },
  {
    id: 'move-pane-right',
    group: 'Workspace',
    label: 'Move pane right',
    scopes: session,
  },
  {
    id: 'move-pane-up',
    group: 'Workspace',
    label: 'Move pane up',
    scopes: session,
  },
  {
    id: 'move-pane-down',
    group: 'Workspace',
    label: 'Move pane down',
    scopes: session,
  },
  {
    id: 'swap-pane-left',
    group: 'Workspace',
    label: 'Swap with pane left',
    scopes: act,
    terms: ['exchange', 'pane'],
  },
  {
    id: 'swap-pane-right',
    group: 'Workspace',
    label: 'Swap with pane right',
    scopes: act,
    terms: ['exchange', 'pane'],
  },
  {
    id: 'swap-pane-up',
    group: 'Workspace',
    label: 'Swap with pane above',
    scopes: act,
    terms: ['exchange', 'pane'],
  },
  {
    id: 'swap-pane-down',
    group: 'Workspace',
    label: 'Swap with pane below',
    scopes: act,
    terms: ['exchange', 'pane'],
  },
  {
    id: 'focus-pane-next',
    group: 'Workspace',
    label: 'Next pane',
    scopes: act,
    terms: ['cycle'],
  },
  {
    id: 'focus-pane-prev',
    group: 'Workspace',
    label: 'Previous pane',
    scopes: act,
    terms: ['cycle'],
  },
  {
    id: 'balance-panes',
    group: 'Workspace',
    label: 'Balance panes',
    scopes: act,
    terms: ['equalize', 'even', 'sizes'],
  },
  {
    id: 'toggle-split',
    group: 'Workspace',
    label: 'Flip split',
    scopes: session,
  },
  {
    id: 'resize-left',
    group: 'Workspace',
    label: 'Resize: divider left',
    scopes: session,
  },
  {
    id: 'resize-right',
    group: 'Workspace',
    label: 'Resize: divider right',
    scopes: session,
  },
  {
    id: 'resize-up',
    group: 'Workspace',
    label: 'Resize: divider up',
    scopes: session,
  },
  {
    id: 'resize-down',
    group: 'Workspace',
    label: 'Resize: divider down',
    scopes: session,
  },
  {
    id: 'resize-mode',
    group: 'Workspace',
    label: 'Resize mode',
    scopes: session,
  },
  {
    id: 'pane-mode',
    group: 'Workspace',
    label: 'Pane mode',
    scopes: ['app', 'terminal', 'field'],
  },
  {
    id: 'replace-pane',
    group: 'Workspace',
    label: 'Replace pane…',
    scopes: ['app', 'terminal', 'field'],
  },
  {
    id: 'open-in-pane',
    group: 'Workspace',
    label: 'Open a session as a new pane…',
    scopes: ['app', 'terminal', 'field'],
  },
  {
    id: 'scratchpad',
    group: 'Workspace',
    label: 'Scratchpad shell',
    scopes: ['app', 'terminal', 'field'],
  },
  {
    id: 'maximize-pane',
    group: 'Workspace',
    label: 'Maximize pane',
    scopes: session,
  },
  {
    id: 'exit-split',
    group: 'Workspace',
    label: 'Exit split',
    scopes: session,
  },
];

// Workspaces 1–9, Hyprland-style: Alt+N goes there, Alt+Shift+N sends the focused session.
const DIGITS: Digit[] = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
for (const d of DIGITS) {
  CATALOG.push({
    id: `workspace-${d}`,
    group: 'Workspace',
    label: `Workspace ${d}`,
    scopes: ['app', 'terminal', 'field'],
  });
}
for (const d of DIGITS) {
  CATALOG.push({
    id: `to-workspace-${d}`,
    group: 'Workspace',
    label: `Send to workspace ${d}`,
    scopes: ['app', 'terminal', 'field'],
  });
}

/**
 * Every command with its default chords, from the keymap both clients read
 * (packages/protocol/keymap.json, held to the app's by test/keymap.test.ts), less any a browser
 * keeps for itself (⌘N opens a window there, ⌘⌥I the inspector, ⌘F finds in the page).
 */
export const COMMANDS: Command[] = CATALOG.map((cmd) => ({ ...cmd, chords: defaultChords(cmd.id) }));

const BY_ID = new Map(COMMANDS.map((c) => [c.id, c]));

let details: Partial<Record<CommandId, string>> | null = null;
let loadingDetails: Promise<void> | null = null;

/** What each command does (commandDetails.ts): loaded once the palette or the shortcut table shows it, not with the page. */
export function loadCommandDetails(): Promise<void> {
  loadingDetails ??= import('./commandDetails.ts').then(
    (m) => void (details = m.DETAILS),
    () => void (loadingDetails = null),
  );
  return loadingDetails;
}

/** The same, for a module that has them already (CommandPalette.tsx). */
export const haveCommandDetails = (all: Partial<Record<CommandId, string>>) => void (details = all);

/** A command's sentence for the palette and the shortcut table; empty until loadCommandDetails(). */
export function commandDetail(id: CommandId): string {
  return details?.[id] ?? '';
}

/** Shifted glyphs we still want to name as the unshifted key. */
const CODE_CHAR: Record<string, string> = {
  Backslash: '\\',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
};

export function eventKey(e: { key: string; code: string }): string {
  if (/^Digit\d$/.test(e.code)) return e.code.slice(5);
  if (CODE_CHAR[e.code] && e.key.length === 1) return CODE_CHAR[e.code];
  return e.key.length === 1 ? e.key.toLowerCase() : e.key;
}

export function chordFromEvent(e: {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): Chord | null {
  if (e.key === 'Control' || e.key === 'Shift' || e.key === 'Alt' || e.key === 'Meta') return null;
  return {
    key: eventKey(e),
    meta: e.metaKey || undefined,
    ctrl: e.ctrlKey || undefined,
    alt: e.altKey || undefined,
    shift: e.shiftKey || undefined,
  };
}

/** The first key needs Ctrl, Alt or Super (a bare key is text); a second key may be bare, but never Escape, which cancels. */
export function chordUsable(c: Chord): boolean {
  return !!(c.meta || c.ctrl || c.alt) && (!c.then || (!!c.then.key && c.then.key !== 'Escape' && !c.then.then));
}

export function chordsEqual(a: Chord, b: Chord): boolean {
  const same = a.key === b.key && !!a.meta === !!b.meta && !!a.ctrl === !!b.ctrl && !!a.alt === !!b.alt && !!a.shift === !!b.shift;
  return same && (a.then && b.then ? chordsEqual(a.then, b.then) : !a.then && !b.then);
}

/** The first key of a chord alone. */
const leadOf = (c: Chord): Chord => ({ key: c.key, meta: c.meta, ctrl: c.ctrl, alt: c.alt, shift: c.shift });

export type Overrides = Partial<Record<CommandId, Chord[] | null>>;

function parseChord(value: unknown): Chord | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.key !== 'string' || !v.key) return null;
  const chord: Chord = { key: v.key };
  if (v.meta === true) chord.meta = true;
  if (v.ctrl === true) chord.ctrl = true;
  if (v.alt === true) chord.alt = true;
  if (v.shift === true) chord.shift = true;
  const next = v.then ? parseChord(v.then) : null;
  if (next && !next.then) chord.then = next;
  return chord;
}

/** Parse a stored override blob. Unknown ids and bare-key chords are dropped. */
export function readOverrides(raw: string | null): Overrides {
  if (!raw) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!data || typeof data !== 'object') return {};
  const out: Overrides = {};
  for (const cmd of COMMANDS) {
    if (!Object.prototype.hasOwnProperty.call(data, cmd.id)) continue;
    const value = (data as Record<string, unknown>)[cmd.id];
    if (value === null) {
      out[cmd.id] = null;
      continue;
    }
    if (!Array.isArray(value)) continue;
    out[cmd.id] = value.map(parseChord).filter((c): c is Chord => !!c && chordUsable(c));
  }
  return out;
}

export function resolveChords(id: CommandId, overrides: Overrides = {}): Chord[] {
  if (Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id] ?? [];
  return BY_ID.get(id)?.chords ?? [];
}

/**
 * Whether Option writes a character here that its key hasn't got otherwise: on a German Mac [ ] | { } are Option
 * with a digit and @ is Option+L, on a French one { and [ are Option+5, and # is Option+3 on a British one. Only
 * what's on every keyboard counts (ASCII): what a US or a Hebrew layout gives (™, ∫, ־) is seldom meant.
 */
export const optionWrites = (e: { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }) =>
  e.altKey && !e.ctrlKey && !e.metaKey && /^[!-~]$/.test(e.key) && e.key !== placeChar(e.code) && isMac();

/** The character a key has by its place, on a US keyboard. */
const placeChar = (code: string) => (/^(Digit|Key).$/.test(code) ? code.slice(-1).toLowerCase() : CODE_CHAR[code]);

export function matchShortcut(
  e: { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean },
  scope: Scope,
  overrides: Overrides = {},
  field: FieldState = {},
): CommandId | null {
  if (scope === 'ask') return null;
  const chord = chordFromEvent(e);
  if (!chord || !chordUsable(chord)) return null;
  const writes = (scope === 'field' || scope === 'terminal') && optionWrites(e);
  for (const cmd of COMMANDS) {
    if (!cmd.scopes.includes(scope)) continue;
    // A key of your own choosing still does what you chose.
    if (writes && !Object.hasOwn(overrides, cmd.id)) continue;
    if (scope === 'field' && cmd.field && !field[cmd.field]) continue;
    if (resolveChords(cmd.id, overrides).some((c) => chordsEqual(c, chord))) return cmd.id;
  }
  return null;
}

/** This key starts a two-key chord here: the next key finishes it (or Escape drops it). */
export function startsSequence(chord: Chord, scope: Scope, overrides: Overrides = {}): boolean {
  if (scope === 'ask' || !chordUsable(chord)) return false;
  return COMMANDS.some((cmd) => cmd.scopes.includes(scope) && resolveChords(cmd.id, overrides).some((c) => c.then && chordsEqual(leadOf(c), chord)));
}

/** The command `lead` then `next` runs here, or null. */
export function completeSequence(lead: Chord, next: Chord, scope: Scope, overrides: Overrides = {}): CommandId | null {
  const full = { ...leadOf(lead), then: next };
  return COMMANDS.find((cmd) => cmd.scopes.includes(scope as Exclude<Scope, 'ask'>) && resolveChords(cmd.id, overrides).some((c) => chordsEqual(c, full)))?.id ?? null;
}

const FIELD_WHEN: Record<FieldEdge, string> = {
  start: 'only from the start of the text',
  end: 'only from the end of the text',
  empty: 'only in an empty box',
};

/** Short "when" clause for the shortcut table. Confirm dialogs always own the keyboard. */
export function whenLabel(id: CommandId): string {
  const scopes = BY_ID.get(id)?.scopes ?? [];
  const has = (s: Exclude<Scope, 'ask'>) => scopes.includes(s);
  const edge = BY_ID.get(id)?.field;
  if (edge) return `Not in a dialog; while typing, ${FIELD_WHEN[edge]}`;
  if (has('dialog') && has('field')) return 'Anywhere except a confirm';
  if (has('field')) return 'Not in a dialog';
  return 'Not while typing or in a dialog';
}

export function hintChord(id: CommandId, mac: boolean, overrides: Overrides = {}): Chord | null {
  const chords = resolveChords(id, overrides);
  if (!chords.length) return null;
  return chords.find((c) => (mac ? !!c.meta : !c.meta)) ?? chords[0];
}

const KEY_LABEL: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Enter: 'Enter',
  Backspace: '⌫',
  Escape: 'Esc',
  ' ': 'Space',
};

/** The keys a Mac draws as glyphs in its menus (Return ↩, Delete ⌫, Tab ⇥). */
const MAC_KEY: Record<string, string> = { Enter: '↩', Backspace: '⌫', Tab: '⇥' };

/** Return as this platform draws it: ↩ on a Mac, ↵ elsewhere. */
export const returnKey = (mac = isMac()) => (mac ? '↩' : '↵');

export function formatChord(c: Chord, mac: boolean): string {
  if (c.then) return `${formatChord(leadOf(c), mac)} ${formatChord(c.then, mac)}`;
  const key = (mac && MAC_KEY[c.key]) || KEY_LABEL[c.key] || (c.key.length === 1 ? c.key.toUpperCase() : c.key);
  // Apple's order: ⌃ ⌥ ⇧ ⌘.
  if (mac) return `${c.ctrl ? '⌃' : ''}${c.alt ? '⌥' : ''}${c.shift ? '⇧' : ''}${c.meta ? '⌘' : ''}${key}`;
  const parts: string[] = [];
  if (c.ctrl) parts.push('Ctrl');
  if (c.alt) parts.push('Alt');
  if (c.shift) parts.push('Shift');
  if (c.meta) parts.push('Super');
  parts.push(key);
  return parts.join('+');
}

/** One label per key: off a Mac in the order VS Code draws a chord (Ctrl, Shift, Alt, Super), on a
 *  Mac in Apple's (⌃ ⌥ ⇧ ⌘) with its glyphs for Return, Delete and Tab; then the key. */
const PART_LABEL: Record<string, string> = {
  ...KEY_LABEL,
  Enter: '↵',
  Backspace: 'Backspace',
  Tab: 'Tab',
};

/** A modifier as a keycap shows it: Apple's glyphs on a Mac, its printed name elsewhere (as on the key itself). */
export function modLabel(mod: 'ctrl' | 'shift' | 'alt' | 'meta', mac = isMac()): string {
  return mac ? { ctrl: '⌃', shift: '⇧', alt: '⌥', meta: '⌘' }[mod] : { ctrl: 'Ctrl', shift: 'Shift', alt: 'Alt', meta: 'Super' }[mod];
}

export function chordParts(c: Chord, mac = isMac()): string[] {
  const order = mac ? (['ctrl', 'alt', 'shift', 'meta'] as const) : (['ctrl', 'shift', 'alt', 'meta'] as const);
  const parts: string[] = order.filter((m) => c[m]).map((m) => modLabel(m, mac));
  parts.push((mac && MAC_KEY[c.key]) || PART_LABEL[c.key] || (c.key.length === 1 ? c.key.toUpperCase() : c.key));
  return parts;
}

export function bindingError(id: CommandId, chord: Chord, overrides: Overrides, mac = false): string | null {
  if (!chordUsable(chord)) return chord.then && chordUsable(leadOf(chord)) ? "The second key can't be Escape." : 'Use Ctrl, Alt, or Super together with another key.';
  for (const cmd of COMMANDS) {
    if (cmd.id === id) continue;
    for (const c of resolveChords(cmd.id, overrides)) {
      // Taken outright, or a key one of them would run before the other's second key came.
      if (chordsEqual(c, chord)) return `${formatChord(chord, mac)} is already ${cmd.label}.`;
      if (!!c.then !== !!chord.then && chordsEqual(leadOf(c), leadOf(chord))) return `${formatChord(leadOf(chord), mac)} already starts ${cmd.label} (${formatChord(c, mac)}).`;
    }
  }
  return null;
}

export function isMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

const STORAGE_KEY = 'ah.shortcuts.v1';

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadOverrides(): Overrides {
  return readOverrides(storage()?.getItem(STORAGE_KEY) ?? null);
}

const listeners = new Set<() => void>();

export function subscribeShortcuts(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function writeOverrides(next: Overrides) {
  const store = storage();
  if (!store) return;
  try {
    if (Object.keys(next).length) store.setItem(STORAGE_KEY, JSON.stringify(next));
    else store.removeItem(STORAGE_KEY);
  } catch {
    // Private mode and full disks keep the defaults.
  }
  listeners.forEach((fn) => fn());
}

/**
 * Bind `chords` on this device. `null` unbinds the command. Picking any default
 * chord clears the override, so both defaults (⌘K and Ctrl+Shift+K) come back.
 * Returns an error string and changes nothing when the chord is illegal or taken.
 */
export function setOverride(id: CommandId, chords: Chord[] | null): string | null {
  const chord = chords?.[0] ?? null;
  const current = loadOverrides();
  if (chord) {
    const error = bindingError(id, chord, current, isMac());
    if (error) return error;
  }
  const next: Overrides = { ...current };
  const def = BY_ID.get(id)?.chords ?? [];
  if (!chord) next[id] = null;
  else if (def.some((c) => chordsEqual(c, chord))) delete next[id];
  else next[id] = [chord];
  writeOverrides(next);
  return null;
}

export function resetOverride(id: CommandId) {
  const next = { ...loadOverrides() };
  delete next[id];
  writeOverrides(next);
}

export function resetAllOverrides() {
  writeOverrides({});
}

export function isOverridden(id: CommandId, overrides: Overrides = loadOverrides()): boolean {
  return Object.prototype.hasOwnProperty.call(overrides, id);
}

export function shortcutContext(target: EventTarget | null, root: { querySelector(sel: string): unknown } | null = typeof document === 'undefined' ? null : document): Scope {
  // One on its way out (letGo.ts) has let go of the keys already.
  if (root?.querySelector('dialog.ask[open]:not([data-leaving])')) return 'ask';
  // An open menu (React Aria's, a popover's) keeps the keys to itself, as a dialog does.
  if (root?.querySelector('dialog[open]:not([data-leaving])') || root?.querySelector('[role="menu"]')) return 'dialog';
  const candidate = target as unknown as { closest?: (sel: string) => unknown } | null;
  if (candidate && typeof candidate.closest === 'function') {
    if (candidate.closest('.xterm')) return 'terminal';
    if (candidate.closest('input, textarea, select, [contenteditable="true"]')) return 'field';
  }
  return 'app';
}

/** Where the caret sits in a text box, for chords that edit text there too. */
export function fieldState(target: EventTarget | null): FieldState {
  const el = target as { value?: unknown; selectionStart?: number | null; selectionEnd?: number | null; textContent?: string | null } | null;
  if (!el) return {};
  if (typeof el.value !== 'string') return { empty: !el.textContent?.trim() };
  const empty = el.value === '';
  // Inputs like number and email have no selection API; only an empty one is safe.
  if (el.selectionStart == null || el.selectionEnd == null) return { empty, start: empty, end: empty };
  const collapsed = el.selectionStart === el.selectionEnd;
  return { empty, start: collapsed && el.selectionStart === 0, end: collapsed && el.selectionEnd === el.value.length };
}

type Handler = () => void;
const handlers = new Map<CommandId, Set<Handler>>();

export function registerCommand(id: CommandId, fn: Handler): () => void {
  let set = handlers.get(id);
  if (!set) handlers.set(id, (set = new Set()));
  set.add(fn);
  return () => set!.delete(fn);
}

/** True when a mounted view is listening, so the action can run right now. */
export function commandActive(id: CommandId): boolean {
  return (handlers.get(id)?.size ?? 0) > 0;
}

/** Subsequence score. Contiguous runs and word starts count more. Zero when a character is missing. */
export function fuzzy(query: string, text: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  let s = 0;
  let ti = 0;
  let run = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return 0;
    run = found === ti ? run + 1 : 1;
    s += run + (found === 0 || /[\s/+·:_-]/.test(t[found - 1] ?? '') ? 3 : 0);
    ti = found + 1;
  }
  return s;
}

/**
 * Commands the palette can offer. The palette itself is left out.
 * An empty query keeps catalog order. A query ranks the label, the group, and the recorded binding.
 * The long detail counts only when it contains the query as a phrase, so a short word does not match every description.
 */
export function searchCommands(query: string, opts: { active?: (id: CommandId) => boolean; mac?: boolean; overrides?: Overrides } = {}): Command[] {
  const active = opts.active ?? commandActive;
  const mac = opts.mac ?? false;
  const overrides = opts.overrides ?? {};
  const q = query.trim().toLowerCase();
  const hits = COMMANDS.filter((cmd) => cmd.id !== 'command-palette' && active(cmd.id)).map((cmd) => {
    if (!q) return { cmd, s: 1 };
    const chords = resolveChords(cmd.id, overrides).map((c) => formatChord(c, mac));
    const chordScore = chords.reduce((best, chord) => Math.max(best, fuzzy(q, chord)), 0);
    const detail = commandDetail(cmd.id).toLowerCase().includes(q) ? q.length : 0;
    const own = Math.max(fuzzy(q, cmd.label), fuzzy(q, cmd.group), chordScore, detail);
    // A related word still finds the command, but only under matches on its own name.
    const related = own > 0 ? 0 : (cmd.terms ?? []).reduce((best, term) => Math.max(best, fuzzy(q, term)), 0);
    return { cmd, s: own || related, related: own === 0 && related > 0 };
  });
  const matched = hits.filter((hit) => hit.s > 0);
  if (q) matched.sort((a, b) => Number(a.related) - Number(b.related) || b.s - a.s || COMMANDS.indexOf(a.cmd) - COMMANDS.indexOf(b.cmd));
  return matched.map((hit) => hit.cmd);
}

/** Run the most recently registered handler. False when nothing is listening. */
type Mods = { ctrl: boolean; alt: boolean; shift: boolean; meta: boolean };

/**
 * What answers these held modifiers right now (plus one key): the which-key
 * overlay. Only commands something mounted can run, by their current binding.
 */
export function chordsFor(mods: Mods, mac: boolean, overrides: Overrides = {}): Array<{ id: CommandId; label: string; key: string }> {
  const out: Array<{ id: CommandId; label: string; key: string }> = [];
  for (const cmd of COMMANDS) {
    if (!handlers.get(cmd.id)?.size) continue;
    const c = resolveChords(cmd.id, overrides).find((c) => !c.then && (mac ? true : !c.meta) && !!c.ctrl === mods.ctrl && !!c.alt === mods.alt && !!c.shift === mods.shift && !!c.meta === mods.meta);
    if (c) out.push({ id: cmd.id, label: cmd.label, key: chordParts(c).at(-1)! });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
}

export function runCommand(id: CommandId): boolean {
  const set = handlers.get(id);
  const fn = set && [...set].at(-1);
  if (!fn) return false;
  fn();
  return true;
}

/**
 * Run a command as soon as something offers it: for an action on a session that is
 * opening now (a sidebar row's menu opens the session, then renames it). Gives up
 * after `ms` if nothing ever registers it.
 */
export function runCommandSoon(id: CommandId, ms = 1500): void {
  const end = Date.now() + ms;
  const attempt = () => {
    if (runCommand(id) || Date.now() > end) return;
    requestAnimationFrame(attempt);
  };
  requestAnimationFrame(attempt);
}

/** Whether this key, where it was pressed, is one of ah's shortcuts or the first of a two-key one. */
export function hasShortcut(e: KeyboardEvent): boolean {
  const scope = shortcutContext(e.target);
  const overrides = loadOverrides();
  const chord = chordFromEvent(e);
  return !!chord && (!!matchShortcut(e, scope, overrides, scope === 'field' ? fieldState(e.target) : {}) || startsSequence(chord, scope, overrides));
}

let capture: ((e: KeyboardEvent) => void) | null = null;

/** While set, the shortcut listener hands the next key here instead of running a command. */
export function setShortcutCapture(fn: ((e: KeyboardEvent) => void) | null) {
  capture = fn;
}

/** The first key of a two-key chord, while the second is awaited. */
let lead: Chord | null = null;

function setLead(next: Chord | null) {
  lead = next;
  // WhichKey lists what the second key can be.
  globalThis.dispatchEvent?.(new CustomEvent('ah:chord-lead', { detail: next }));
}

export function handleShortcutKey(e: KeyboardEvent) {
  if (e.repeat || e.isComposing) return;
  // AltGr reports as Ctrl+Alt on some systems; it types characters, never commands.
  if (e.getModifierState?.('AltGraph')) return;
  if (capture) {
    capture(e);
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  const scope = shortcutContext(e.target);
  const overrides = loadOverrides();
  if (lead) {
    // A modifier on its own is the second key on its way.
    const next = chordFromEvent(e);
    if (!next) return;
    const first = lead;
    setLead(null);
    // The second key is the chord's either way, Escape (which only cancels) included.
    e.preventDefault();
    e.stopPropagation();
    const id = e.key === 'Escape' ? null : completeSequence(first, next, scope, overrides);
    if (id) runCommand(id);
    return;
  }
  const id = matchShortcut(e, scope, overrides, scope === 'field' ? fieldState(e.target) : {});
  if (!id) {
    const chord = chordFromEvent(e);
    if (!chord || !startsSequence(chord, scope, overrides)) return;
    setLead(chord);
  } else if (!runCommand(id)) return;
  e.preventDefault();
  e.stopPropagation();
}

/** What can follow `first` in a two-key chord right now: WhichKey's list while one is awaited. */
export function continuations(first: Chord, mac: boolean, overrides: Overrides = loadOverrides()): Array<{ id: CommandId; label: string; key: string }> {
  return COMMANDS.flatMap((cmd) => {
    if (!handlers.get(cmd.id)?.size) return [];
    const c = resolveChords(cmd.id, overrides).find((c) => c.then && chordsEqual(leadOf(c), first));
    return c?.then ? [{ id: cmd.id, label: cmd.label, key: formatChord(c.then, mac) }] : [];
  });
}

/** A command's label, the same words wherever it is offered: menus, the palette, the shortcut table. */
export function commandLabel(id: CommandId): string {
  return COMMANDS.find((c) => c.id === id)?.label ?? id;
}
