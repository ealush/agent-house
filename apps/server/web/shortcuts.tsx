import { memo, useEffect, useRef, useState } from 'react';
import { keepListFocus, roveKey } from './rove.ts';
import { registerProvider, type PaletteNode, type ProviderId } from './paletteProviders.ts';
import {
  chordParts,
  modLabel,
  chordsFor,
  continuations,
  formatChord,
  handleShortcutKey,
  hintChord,
  isMac,
  loadOverrides,
  registerCommand,
  subscribeShortcuts,
  type Chord,
  type CommandId,
  returnKey,
} from './shortcuts.ts';

type CommandViews = typeof import('./CommandPalette.tsx');
let views: CommandViews | null = null;

/** The command palette and the shortcut table (CommandPalette.tsx), off the page's critical path: main.tsx warms them once it's idle. */
export const loadCommandViews = () => import('./CommandPalette.tsx').then((m) => (views = m));

/**
 * Those views, once loaded: drawn in the same commit that opens them, so the keys typed right
 * after ⌘⇧P land in the palette (React.lazy would draw them a beat later, even when loaded).
 * Asks for them when `want` and they aren't here yet.
 */
export function useCommandViews(want: boolean): CommandViews | null {
  const [, loaded] = useState(0);
  useEffect(() => {
    if (want && !views) void loadCommandViews().then(() => loaded((n) => n + 1), () => {});
  }, [want]);
  return views;
}

export function useShortcutRevision() {
  const [n, setN] = useState(0);
  useEffect(() => subscribeShortcuts(() => setN((v) => v + 1)), []);
  return n;
}

/** Register `fn` while this component is mounted and `enabled`. The latest `fn` is called. */
export function useCommand(id: CommandId, fn: () => void, enabled = true) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!enabled) return;
    return registerCommand(id, () => ref.current());
  }, [id, enabled]);
}

/**
 * One raised cap per key, the only way a key is drawn anywhere in ah: modifiers as
 * this platform prints them (⌃ ⇧ ⌥ ⌘ on a Mac, Ctrl Shift Alt Super elsewhere), and
 * ↵ Esc and arrows as glyphs. Tooltips and search use the `formatChord` string, which agrees.
 */
export function Keycaps({ chord, keys }: { chord?: Chord; keys?: string[] }) {
  const parts = chord ? chordParts(chord) : (keys ?? []);
  return (
    <span className="keycaps">
      {parts.map((part, i) => (
        <kbd key={i}>{part}</kbd>
      ))}
      {/* A two-key chord: its second key after a gap ("⌃K ⌃S"). */}
      {chord?.then && (
        <>
          <span className="keycaps-then" aria-hidden />
          {chordParts(chord.then).map((part, i) => (
            <kbd key={`then${i}`}>{part}</kbd>
          ))}
        </>
      )}
    </span>
  );
}

/** The main modifier as drawn on a keycap: ⌘ on Apple devices, Ctrl elsewhere. */
export const MOD = () => (isMac() ? '⌘' : 'Ctrl');

// Memoized: it reads its own key bindings (useShortcutRevision), so a parent's redraw doesn't need it.
export const ShortcutHint = memo(function ShortcutHint({ id }: { id: CommandId }) {
  useShortcutRevision();
  const chord = hintChord(id, isMac(), loadOverrides());
  if (!chord) return null;
  return <Keycaps chord={chord} />;
});

export function shortcutTitle(label: string, id: CommandId): string {
  const chord = hintChord(id, isMac(), loadOverrides());
  return chord ? `${label} (${formatChord(chord, isMac())})` : label;
}

/**
 * A command's keys as a screen reader is told them (`aria-keyshortcuts`), for a control that shows no tooltip: only where
 * the command is taken. A two-key chord has no way to be said there.
 */
export function shortcutKeys(id: CommandId): string | undefined {
  const c = hintChord(id, isMac(), loadOverrides());
  if (!c || c.then) return undefined;
  return [c.ctrl && 'Control', c.alt && 'Alt', c.shift && 'Shift', c.meta && 'Meta', c.key === ' ' ? 'Space' : c.key === '+' ? 'Plus' : c.key].filter(Boolean).join('+');
}

/** One capture-phase listener for the whole app. Mounted once, inside the signed-in shell. */
export const Shortcuts = memo(function Shortcuts() {
  useEffect(() => {
    window.addEventListener('keydown', handleShortcutKey, true);
    // Bubble phase: lists with their own arrow handling get the key first.
    window.addEventListener('keydown', roveKey);
    const stopKeeping = keepListFocus();
    return () => {
      window.removeEventListener('keydown', handleShortcutKey, true);
      window.removeEventListener('keydown', roveKey);
      stopKeeping();
    };
  }, []);
  return null;
});

export function usePaletteProvider(id: ProviderId, fn: () => PaletteNode[] | Promise<PaletteNode[]>, enabled = true) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!enabled) return;
    return registerProvider(id, () => ref.current());
  }, [id, enabled]);
}

export function ConfirmKeys() {
  return (
    <span className="keycaps confirm-keys" aria-hidden>
      <kbd>{MOD()}</kbd>
      <kbd>{returnKey()}</kbd>
    </span>
  );
}

/**
 * Which-key, like Omarchy's: hold ⌃⌥ or ⌃⇧ (⌘⇧ on a Mac) for a moment and the
 * chords that work right now appear, each with its key. Any other key, or
 * letting go, hides it; the chord itself still runs as usual.
 */
// Memoized, as Shortcuts: no props, its own state; the app's redraws pass it by.
export const WhichKey = memo(function WhichKey() {
  const [shown, setShown] = useState<{ mods: string[]; items: ReturnType<typeof chordsFor>; then?: boolean } | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    // The first key of a two-key chord is down: its list stays until the second key comes.
    let waiting = false;
    const reset = () => {
      window.clearTimeout(timer);
      timer = undefined;
      setShown(null);
    };
    const lead = (e: Event) => {
      const first = (e as CustomEvent<Chord | null>).detail;
      waiting = !!first;
      reset();
      if (first) timer = window.setTimeout(() => setShown({ mods: chordParts(first), items: continuations(first, isMac()), then: true }));
    };
    const up = () => !waiting && reset();
    const down = (e: KeyboardEvent) => {
      const modOnly = ['Control', 'Alt', 'Shift', 'Meta'].includes(e.key);
      if (waiting) return;
      if (!modOnly || e.repeat) {
        if (!modOnly) reset();
        return;
      }
      const mods = { ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey };
      const pair = Object.values(mods).filter(Boolean).length === 2 && (mods.ctrl || mods.meta);
      window.clearTimeout(timer);
      if (!pair) return setShown(null);
      timer = window.setTimeout(() => {
        const items = chordsFor(mods, isMac(), loadOverrides());
        const caps = (['ctrl', 'shift', 'alt', 'meta'] as const).filter((m) => mods[m]).map((m) => modLabel(m));
        if (items.length) setShown({ mods: caps, items });
      }, 650);
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', reset);
    window.addEventListener('ah:chord-lead', lead);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', reset);
      window.removeEventListener('ah:chord-lead', lead);
      window.clearTimeout(timer);
    };
  }, []);
  if (!shown) return null;
  return (
    <div className="whichkey" role="status" aria-label={shown.then ? 'Waiting for the second key' : 'Shortcuts for these keys'}>
      <div className="whichkey-head">
        <Keycaps keys={shown.mods} /> <span>{shown.then ? '…' : '+'}</span>
      </div>
      <ul>
        {shown.items.map((it) => (
          <li key={it.id}>
            <kbd>{it.key}</kbd>
            <span>{it.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
});
