import { useEffect, useState } from 'react';
import { chordParts, isMac, loadOverrides, modLabel, type Chord } from './shortcuts.ts';
import { Keycaps } from './shortcuts.tsx';
import { chordsFor, continuations } from './whichKeys.ts';

/**
 * Which-key, like Omarchy's: hold ⌃⌥ or ⌃⇧ (⌘⇧ on a Mac) for a moment and the
 * chords that work right now appear, each with its key. Any other key, or
 * letting go, hides it; the chord itself still runs as usual.
 */
function HeldKeys() {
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
}


const SUBMAP_KEYS: Record<'resize' | 'pane', Array<[string[], string]>> = {
  resize: [
    [['←', '↓', '↑', '→'], 'move the divider'],
    [['H', 'J', 'K', 'L'], 'same'],
    [[modLabel('shift')], 'bigger steps'],
    [['Esc'], 'done'],
  ],
  pane: [
    [['H', 'J', 'K', 'L'], 'focus'],
    [[modLabel('shift'), 'HJKL'], 'move'],
    [['V'], 'split right'],
    [['S'], 'split below'],
    [['P'], 'replace'],
    [['X'], 'close'],
    [['F'], 'maximize'],
    [['T'], 'flip'],
    [['R'], 'resize'],
    [['O'], 'open here'],
    [['N'], 'new session'],
    [['1–9'], 'workspace'],
    [['Esc'], 'done'],
  ],
};

/** Mode hints share the late shortcut part; their words need no place in the first load. */
export function WhichKey({ submap }: { submap: 'resize' | 'pane' | null }) {
  return <>
    <HeldKeys />
    {submap && <div className="submap" role="status">
      <strong>{submap === 'resize' ? 'Resize' : 'Pane'}</strong>
      <ul>{SUBMAP_KEYS[submap].map(([keys, label]) => <li key={label}><Keycaps keys={keys} /> {label}</li>)}</ul>
    </div>}
  </>;
}
