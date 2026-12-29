// What the keys held down can go on to be: the which-key overlay's lists (WhichKey.tsx).
import { chordParts, chordsEqual, COMMANDS, commandActive, formatChord, leadOf, loadOverrides, resolveChords, type Chord, type CommandId, type Overrides } from './shortcuts.ts';

type Mods = { ctrl: boolean; alt: boolean; shift: boolean; meta: boolean };
type Next = { id: CommandId; label: string; key: string };

/** What answers these held modifiers right now (plus one key). Only commands something mounted can run, by their current binding. */
export function chordsFor(mods: Mods, mac: boolean, overrides: Overrides = {}): Next[] {
  const out: Next[] = [];
  for (const cmd of COMMANDS) {
    if (!commandActive(cmd.id)) continue;
    const c = resolveChords(cmd.id, overrides).find((c) => !c.then && (mac ? true : !c.meta) && !!c.ctrl === mods.ctrl && !!c.alt === mods.alt && !!c.shift === mods.shift && !!c.meta === mods.meta);
    if (c) out.push({ id: cmd.id, label: cmd.label, key: chordParts(c).at(-1)! });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
}

/** What can follow `first` in a two-key chord right now: the list while one is awaited. */
export function continuations(first: Chord, mac: boolean, overrides: Overrides = loadOverrides()): Next[] {
  return COMMANDS.flatMap((cmd) => {
    if (!commandActive(cmd.id)) return [];
    const c = resolveChords(cmd.id, overrides).find((c) => c.then && chordsEqual(leadOf(c), first));
    return c?.then ? [{ id: cmd.id, label: cmd.label, key: formatChord(c.then, mac) }] : [];
  });
}
