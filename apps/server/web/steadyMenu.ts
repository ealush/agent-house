import type { MenuAction, MenuEntry, MenuSub } from './AhMenu.tsx';

// A menu's lines stand where they stood when it opened: what the host says a moment later never moves one
// out from under your finger. What a line says and does stays current. One that went is dimmed in its place;
// one that came is there the next time the menu opens.

const isAction = (e: MenuEntry): e is MenuAction => 'onAction' in e;

/** The line called `id`, on whichever level it is now. */
function find(items: MenuEntry[], id: string): MenuAction | MenuSub | undefined {
  for (const e of items) {
    if ('separator' in e) continue;
    if (!('section' in e) && e.id === id) return e;
    const inside = 'section' in e ? find(e.items, id) : 'sub' in e ? find(e.sub, id) : undefined;
    if (inside) return inside;
  }
  return undefined;
}

function line(was: MenuAction, now: MenuEntry[]): MenuAction {
  const is = find(now, was.id);
  if (!is || !isAction(is)) return { ...was, disabled: true };
  // Its second line keeps its room, and takes none it didn't have.
  return { ...is, detail: was.detail === undefined ? undefined : (is.detail ?? '\u00a0') };
}

/** `now`, with the lines of `was` in their places. A menu that had none yet takes them all. */
export function steady(was: MenuEntry[] | null, now: MenuEntry[]): MenuEntry[] {
  if (!was?.some((e) => 'onAction' in e || 'sub' in e || ('section' in e && e.items.length))) return now;
  return was.map((e): MenuEntry => {
    if ('separator' in e) return e;
    if ('section' in e) return { ...e, items: e.items.map((a) => line(a, now)) };
    if (isAction(e)) return line(e, now);
    const is = find(now, e.id);
    // A second level is held from when it's opened (its own `steady`), so until then it takes what came.
    return is && 'sub' in is ? is : { ...e, sub: steady(e.sub, now) };
  });
}
