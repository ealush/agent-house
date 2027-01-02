// What was saved under a tmux window id ("@12", "mac/@12"), before keys were uids (sessionKeys.ts), pointed at the
// window's uid. Loaded only where there is such a key. Pure, so tests import it.
import { isPick, mapKeys, pickKey, type LayoutNode } from './layout.ts';
import { isLegacyKey } from './sessionKeys.ts';
import type { Slot, Spaces } from './workspaces.ts';

type Keyed = { id: string; key: string };

/** The current key for `key`: itself unless it is a window id, then the window's uid key (or null if it's gone). */
export function upgradeKey(key: string, windows: Keyed[]): string | null {
  if (!isLegacyKey(key)) return key;
  const cut = key.lastIndexOf('/');
  const host = cut < 0 ? null : key.slice(0, cut);
  const id = key.slice(cut + 1);
  const w = windows.find((w) => w.id === id && (host ? w.key.startsWith(`${host}/`) : !w.key.includes('/')));
  return w?.key ?? null;
}

/** A pane whose window is gone asks what goes in it instead. */
export function upgradeLayout(layout: LayoutNode | null, windows: Keyed[]): LayoutNode | null {
  return layout && mapKeys(layout, (k) => (isPick(k) ? k : (upgradeKey(k, windows) ?? pickKey())));
}

export function upgradeSpaces(spaces: Spaces, windows: Keyed[]): Spaces {
  const slots: Record<string, Slot> = {};
  for (const [n, slot] of Object.entries(spaces.slots)) {
    slots[n] = { layout: upgradeLayout(slot.layout, windows), selected: slot.selected && upgradeKey(slot.selected, windows) };
  }
  return { ...spaces, slots };
}
