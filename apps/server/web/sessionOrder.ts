import type { Win } from './api.ts';

/** Sparse key between two neighbors: midpoint, or ±100 at the ends. */
export function orderBetween(before: number | null, after: number | null): number {
  if (before == null && after == null) return 100;
  if (before == null) return after! - 100;
  if (after == null) return before + 100;
  if (after - before < 0.001) return before + 0.5;
  return (before + after) / 2;
}

function created(w: Win): number {
  return typeof w.createdAt === 'number' && w.createdAt > 0 ? w.createdAt : Number.POSITIVE_INFINITY;
}

/**
 * Row order inside one pin band. Drag keys win. A session that has never been
 * given a key slots in by the time it was opened, so it stays with the
 * conversations that started around then instead of jumping to the end.
 */
function arrange(windows: Win[]): Win[] {
  const byKey = (a: Win, b: Win) => a.key.localeCompare(b.key);
  const ordered = windows.filter((w) => w.order != null).sort((a, b) => a.order! - b.order! || created(a) - created(b) || byKey(a, b));
  const fresh = windows.filter((w) => w.order == null).sort((a, b) => created(a) - created(b) || byKey(a, b));
  const out = [...ordered];
  for (const w of fresh) {
    const at = created(w);
    const i = out.findIndex((row) => created(row) > at);
    out.splice(i < 0 ? out.length : i, 0, w);
  }
  return out;
}

/**
 * How the sidebar orders sessions inside a block (Settings → Appearance → Order sessions):
 * `message` puts the one with the latest message first, either side's; `yours` the one you
 * wrote to last; `manual` keeps the order you dragged, with sessions never arranged in the order they were opened.
 */
export type SessionOrder = 'message' | 'yours' | 'manual';

/** When the person last spoke to a session, in epoch seconds: the last message of theirs, else when it was opened. */
export function yoursAt(w: Pick<Win, 'reply' | 'createdAt'>): number {
  if (w.reply?.userAt) return w.reply.userAt / 1000;
  if (w.reply?.role === 'user' && w.reply.at) return w.reply.at / 1000;
  return typeof w.createdAt === 'number' ? w.createdAt : 0;
}

/** The time a non-manual order sorts by, newest first. */
function orderTime(w: Win, order: Exclude<SessionOrder, 'manual'>): number {
  return order === 'yours' ? yoursAt(w) : lastActive(w);
}

function byTime(windows: Win[], order: Exclude<SessionOrder, 'manual'>): Win[] {
  return [...windows].sort((a, b) => orderTime(b, order) - orderTime(a, order) || a.key.localeCompare(b.key));
}

/**
 * Row order inside one block. A pin stays at the top of its block. Everything else follows the
 * order asked for: by the latest message (the default), by your latest message, or manually: a
 * drag key, with never-arranged rows in opening order. A request to you counts as a message.
 */
export function sortWindows(windows: Win[], order: SessionOrder = 'manual'): Win[] {
  const band = (ws: Win[]) => (order === 'manual' ? arrange(ws) : byTime(ws, order));
  return [...band(windows.filter((w) => w.pinned)), ...band(windows.filter((w) => !w.pinned))];
}

/**
 * When a session last did something, in epoch seconds. Waiting for you: when it asked, so its
 * age is how long you've kept it waiting. Else its conversation's last message once that has
 * been read, or its terminal's last output. Tmux's output time also ticks
 * when an agent's screen merely redraws (a resize, a reattach), which gives every agent
 * the same time at once; a working one is drawing its work, so that time is its own.
 */
export function lastActive(w: Pick<Win, 'activity' | 'status' | 'reply' | 'waitingSince'>): number {
  if (w.status === 'waiting' && w.waitingSince) return w.waitingSince;
  if (w.status === 'busy' || !w.reply?.at) return w.activity;
  return w.reply.at / 1000;
}

/** Pins on top, everything else where it was. */
export function pinsFirst(windows: Win[]): Win[] {
  return [...windows].sort((a, b) => Number(b.pinned) - Number(a.pinned));
}

/** The Inbox's order among idle and done sessions, and the sidebar's one list: pins on top, then the latest active (or the latest of yours). */
export function byRecency(windows: Win[], order: SessionOrder = 'message'): Win[] {
  const by = order === 'yours' ? 'yours' : 'message';
  return [...windows].sort((a, b) => Number(b.pinned) - Number(a.pinned) || orderTime(b, by) - orderTime(a, by) || a.key.localeCompare(b.key));
}

/** A block: a Space's sessions, a project's (those in no Space), or a machine's when there are several. `id` keeps its place and fold. */
export type SideSection = { id: string; name: string; kind: 'space' | 'project' | 'host' | 'recent'; windows: Win[] };

/** How the sidebar groups sessions (Settings → Appearance): `project`, a block per Space (and per project outside one); `recent`, one list of every session, whatever Space it is in. */
export type SessionSort = 'project' | 'recent';
/** The one block of the latest-active list: it has no header. */
export const RECENT_SECTION = '';

function openedAt(ws: Win[]): number {
  let min = Number.POSITIVE_INFINITY;
  for (const w of ws) {
    const at = created(w);
    if (at < min) min = at;
  }
  return min;
}

function byOpened(a: [string, Win[]], b: [string, Win[]]): number {
  const ao = openedAt(a[1]);
  const bo = openedAt(b[1]);
  if (ao !== bo) return ao < bo ? -1 : 1;
  return a[0].localeCompare(b[0]);
}

/**
 * Opening order, unless the user has dragged the blocks. Ids in `saved` keep
 * that sequence. A block that has never been saved (just opened) goes at the end.
 */
export function applyGroupOrder(openingIds: string[], saved: string[]): string[] {
  if (saved.length === 0) return openingIds;
  const rank = new Map<string, number>();
  saved.forEach((id, i) => {
    if (!rank.has(id)) rank.set(id, i);
  });
  const known = openingIds.filter((id) => rank.has(id)).sort((a, b) => rank.get(a)! - rank.get(b)!);
  const fresh = openingIds.filter((id) => !rank.has(id));
  return [...known, ...fresh];
}

/**
 * Saved id list after a drag. Blocks that are closed keep their place relative
 * to the ones still on screen.
 */
export function saveGroupMove(visible: string[], saved: string[], fromId: string, toId: string, after: boolean): string[] {
  if (fromId === toId) return saved;
  const current = applyGroupOrder(visible, saved);
  if (!current.includes(fromId) || !current.includes(toId)) return saved;
  const next = current.filter((id) => id !== fromId);
  let idx = next.indexOf(toId);
  if (after) idx += 1;
  next.splice(idx, 0, fromId);
  return weave(saved, next);
}

function weave(saved: string[], visibleNext: string[]): string[] {
  if (saved.length === 0) return [...visibleNext];
  const visible = new Set(visibleNext);
  const result = [...saved];
  const slots: number[] = [];
  for (let i = 0; i < result.length; i++) if (visible.has(result[i])) slots.push(i);
  const known = new Set(saved);
  for (const id of visibleNext) {
    if (!known.has(id)) {
      result.push(id);
      slots.push(result.length - 1);
    }
  }
  visibleNext.forEach((id, i) => {
    result[slots[i]] = id;
  });
  return result;
}

/** The block a session is in: its host's, its Space's, or its project's when it's in none. */
export const blockOf = (x: { project: string; space?: string | null; host: string }, multiHost: boolean): { kind: SideSection['kind']; name: string } =>
  multiHost ? { kind: 'host', name: x.host } : x.space ? { kind: 'space', name: x.space } : { kind: 'project', name: x.project };

/**
 * Sidebar paint order. One block per Space, then one per project for the sessions in none (the
 * Spaces `made` and still empty too), or per host when more than one machine is online. A block stays in the order its first session was opened,
 * unless `savedGroups` records a drag. Drag keys apply only inside the block.
 */
export function sidebarSections(windows: Win[], multiHost: boolean, savedGroups: string[] = [], sort: SessionSort = 'project', made: string[] = [], within: SessionOrder = 'manual'): SideSection[] {
  // The one list has no header: nothing to fold or move, and no Space to be in.
  if (sort === 'recent') return windows.length ? [{ id: RECENT_SECTION, name: '', kind: 'recent', windows: byRecency(windows, within) }] : [];
  // A Space is one that was made (docs/spec/17-spaces.md); sessions in none are their project's.
  // The two can share a name: a project's block is then its own.
  const spaces = new Set([...made, ...windows.map((w) => w.space ?? '')].filter(Boolean));
  const groups = new Map<string, SideSection>();
  for (const w of windows) {
    const { kind, name } = blockOf(w, multiHost);
    const id = kind === 'project' && spaces.has(name) ? `${name} · project` : name;
    const group = groups.get(id);
    if (group) group.windows.push(w);
    else groups.set(id, { id, name, kind, windows: [w] });
  }
  const opened = [...groups].map(([id, g]) => [id, g.windows] as [string, Win[]]).sort(byOpened);
  // A Space with no session yet is there to start one in.
  const empty = multiHost ? [] : [...new Set(made)].filter((name) => !groups.has(name));
  for (const name of empty) groups.set(name, { id: name, name, kind: 'space', windows: [] });
  const order = applyGroupOrder([...opened.map(([id]) => id), ...empty], savedGroups).map((id) => groups.get(id)!);
  return [...order.filter((g) => g.kind !== 'project'), ...order.filter((g) => g.kind === 'project')].map((g) => ({ ...g, windows: sortWindows(g.windows, within) }));
}

/** Sessions in the order the sidebar draws them, top to bottom (what the next and previous session walk). */
export function sidebarOrder(windows: Win[], multiHost: boolean, savedGroups: string[] = [], sort: SessionSort = 'project', order: SessionOrder = 'manual'): Win[] {
  return sidebarSections(windows, multiHost, savedGroups, sort, [], order).flatMap((section) => section.windows);
}

/**
 * Order keys to persist so `draggedKey` lands just before or just after
 * `targetKey` in `list` (the block's current visual order). One key is enough
 * when every row already has one. A block that still has unarranged rows gets
 * a key on each row, so a later status change cannot pull them apart.
 */
export function movedSessionOrders(list: Win[], draggedKey: string, targetKey: string, after: boolean): Array<{ key: string; order: number }> {
  if (draggedKey === targetKey) return [];
  const dragged = list.find((w) => w.key === draggedKey);
  if (!dragged || !list.some((w) => w.key === targetKey)) return [];
  const rest = list.filter((w) => w.key !== draggedKey);
  let idx = rest.findIndex((w) => w.key === targetKey);
  if (after) idx += 1;
  const placed = [...rest];
  placed.splice(idx, 0, dragged);
  if (list.every((w) => w.order != null)) {
    const before = idx > 0 ? rest[idx - 1].order : null;
    const next = idx < rest.length ? rest[idx].order : null;
    const order = orderBetween(before, next);
    return order === dragged.order ? [] : [{ key: draggedKey, order }];
  }
  return placed.map((w, i) => ({ key: w.key, order: (i + 1) * 100 })).filter((row, i) => placed[i].order !== row.order);
}
