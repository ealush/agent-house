// A session is rendered by exactly one surface at a time. Each is its own component
// tree with its own transport: the terminal attaches to the tmux window, the GUI
// reads typed transcript events. Session.tsx picks one with surfaceFor and shares
// only what both have: the header and side panels. The graphical composer lives
// only in the GUI view; the terminal supplies its own input.
import { type ComponentType, type RefAttributes } from 'react';
import { lazyRetry, quietly } from './hostReach.ts';
import type { HistoryItem, HostApi, Win } from './api.ts';
import { whenIdle } from './idle.ts';
import { withGuiStyles } from './gui/styles.ts';

export type SurfaceHandle = {
  /** Put text in the agent's input without submitting it (a file path, a snippet). */
  insert: (text: string) => void;
  focus: () => void;
  /** Move focus to the answer controls of a waiting session. False when there are none. */
  focusAsk?: () => boolean;
  /** Whether what a waiting session asks is in sight here, nothing over it. */
  seesAsk?: () => boolean;
  /** Copy the agent's newest reply (GUI). */
  copyLast?: () => void;
  /** Scroll to the newest output. */
  jumpLatest?: () => void;
  /** Put the keyboard on the newest message, to walk the conversation (GUI). */
  browse?: () => boolean;
  /** The words selected on a terminal's screen (TerminalSurface). */
  selection?: () => string;
};

export type SurfaceProps = {
  w: Win;
  client: HostApi;
  /** Another tab (Diff, Files) is showing on a phone; stay mounted and connected. */
  hidden: boolean;
  showKeys: boolean;
  onAnswer: (w: Win, answer: 'approve' | 'deny') => void;
  /** Focus input to answer in words (composer in GUI, terminal otherwise). */
  onReply: () => void;
  /** Some interactions exist only in the agent's TUI (its own pickers). */
  onUseTerminal: () => void;
  /** To the session's questions in its chat, or, where it has none, in the Inbox. */
  onQuestions?: () => void;
  refresh: () => void;
  /** Past sessions in this project a blank session offers to pick back up (GUI). Only a live session has a list, even an empty one. */
  recent?: HistoryItem[];
  /** Resume one of them in place of this blank session. */
  onResume?: (h: HistoryItem) => void;
  /** Run in Terminal on the reply's code (GUI, a live agent's session). */
  snippetRun?: { place: string; run: (snippet: string, run?: boolean) => void; canType?: boolean };
  /** Open the subagent a Delegate card's call spawned (`features.subagents`), by the call's id. */
  onOpenSubagent?: (callId: string) => void;
  /** Live sessions on this host for linkable session name chips (`#<uid>`, `<uid>`, session URLs). */
  hostSessions?: Win[];
  /** Open a referenced session by uid. */
  onOpenSession?: (uid: string) => void;
};

export type View = 'terminal' | 'gui';

type Surface = ComponentType<SurfaceProps & RefAttributes<SurfaceHandle>>;

// Loaded on first use: the terminal-only path never downloads the GUI tree.
let gui: Surface | null = null;
const loadGui = () =>
  withGuiStyles(import('./gui/GuiSurface.tsx')).then((m) => {
    gui = m.default;
    return m;
  });
const LazyGui = lazyRetry(loadGui);

/**
 * The view a device starts in until you pick one: the GUI on touch screens,
 * where it reads and answers better than a terminal; the terminal elsewhere.
 */
export function defaultView(): View {
  try {
    return matchMedia('(pointer: coarse)').matches ? 'gui' : 'terminal';
  } catch {
    return 'terminal';
  }
}

// The terminal (xterm and its WebGL renderer, the biggest dependency) loads the
// same way: at boot only on devices that start in it, otherwise on first use.
let term: Surface | null = null;
const loadTerminal = () =>
  import('./TerminalSurface.tsx').then((m) => {
    term = m.TerminalSurface;
    return { default: m.TerminalSurface };
  });
const LazyTerminal = lazyRetry(loadTerminal);

// Whichever view this device starts in is fetched at boot, next to the session list, when the
// page opens on a session. Once loaded it is used directly: a lazy component suspends on every
// first mount, and React holds a suspended reveal back for a moment, which a reload would show.
// Opening on the inbox, nothing needs it yet: it waits for the page to be idle, so it doesn't
// compete with the first screen's script and font (xterm is the biggest download).
// The other one follows once the page has settled, so switching views never waits.
try {
  const gui = (localStorage.getItem('ah.view') ?? defaultView()) === 'gui';
  const [first, other] = gui ? [loadGui, loadTerminal] : [loadTerminal, loadGui];
  const ahead = (load: () => Promise<unknown>) => void quietly(load).catch(() => {});
  if (location.hash.length > 1) void first();
  else whenIdle(() => ahead(first));
  setTimeout(() => ahead(other), 4000);
} catch {}

// Once a page has had the lazy one (it asked before the code was in), it keeps it: the loaded
// one in its place is another component to React, which would remount the session under it and
// drop whatever was open there (a picture, a scroll). Loaded by then, the lazy one never waits.
let lazyGuiUsed = false;
let lazyTerminalUsed = false;

export function surfaceFor(view: View): Surface {
  if (view === 'gui') {
    if (gui && !lazyGuiUsed) return gui;
    lazyGuiUsed = true;
    return LazyGui;
  }
  if (term && !lazyTerminalUsed) return term;
  lazyTerminalUsed = true;
  return LazyTerminal;
}

export const VIEW_LABEL: Record<View, string> = { terminal: 'Terminal', gui: 'Chat' };

/** The GUI needs a transcript adapter; everything can be a terminal. */
export function viewsFor(w: Win): View[] {
  return w.feed ? ['gui', 'terminal'] : ['terminal'];
}
