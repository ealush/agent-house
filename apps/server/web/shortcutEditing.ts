// Changing a shortcut: what a new one would clash with, and keeping it. Loaded with the table that offers it (CommandPalette.tsx).
import { type Scope, type Chord, type CommandId, type FieldEdge, COMMANDS, BY_ID, chordUsable, chordsEqual, leadOf, type Overrides, resolveChords, formatChord, isMac, loadOverrides, writeOverrides } from './shortcuts.ts';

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
