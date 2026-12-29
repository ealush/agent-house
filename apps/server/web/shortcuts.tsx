import { memo, useEffect, useRef, useState } from 'react';
import { keepListFocus, roveKey } from './rove.ts';
import { loadRetry, quietly } from './hostReach.ts';
import { registerProvider, type PaletteNode, type ProviderId } from './paletteProviders.ts';
import {
  chordParts,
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
 * Asks for them when `want` and they aren't here yet; Coming.tsx has the keys until then.
 */
export function useCommandViews(want: boolean, onMissing: () => void): CommandViews | null {
  const [, loaded] = useState(0);
  useEffect(() => {
    // Cut off once, it's asked for again with your words kept; only then is the page loaded anew for it, as for any part.
    // A beat later: asked at once, WebKit answers with the same failure and fetches nothing.
    if (want && !views) void loadRetry(() => quietly(loadCommandViews).catch(() => new Promise((r) => setTimeout(r, 100)).then(loadCommandViews)), (m) => !!m?.CommandPalette).then(() => loaded((n) => n + 1), onMissing);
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
