import { useSyncExternalStore } from 'react';
import type { SessionOrder, SessionSort } from './sessionOrder.ts';

/**
 * Device-local order of sidebar blocks. Empty until the user drags one.
 * Session order is separate and lives on the server (`ah.order`).
 */
export type SavedGroups = { project: string[]; host: string[] };

const KEY = 'ah.groupOrder.v1';

function ids(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
}

function load(): SavedGroups {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '');
    if (!raw || typeof raw !== 'object') return { project: [], host: [] };
    return { project: ids(raw.project), host: ids(raw.host) };
  } catch {
    return { project: [], host: [] };
  }
}

let state: SavedGroups = load();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function getGroupOrder(): SavedGroups {
  return state;
}

export function setGroupList(kind: 'project' | 'host', next: string[]) {
  const prev = state[kind];
  if (prev.length === next.length && prev.every((id, i) => id === next[i])) return;
  state = { ...state, [kind]: next };
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* Private mode: the order lasts until reload. */
  }
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useGroupOrder(): SavedGroups {
  return useSyncExternalStore(subscribe, getGroupOrder, getGroupOrder);
}

export function useSavedGroups(multiHost: boolean): string[] {
  const saved = useGroupOrder();
  return multiHost ? saved.host : saved.project;
}

// ---------- how the sidebar lists sessions, and which of its blocks are folded (this device's)

const SORT_KEY = 'ah.sessionSort';
const ORDER_KEY = 'ah.sessionOrder';
const FOLD_KEY = 'ah.foldedGroups.v1';

function read<T>(key: string, parse: (raw: string | null) => T): T {
  try {
    return parse(globalThis.localStorage?.getItem(key) ?? null);
  } catch {
    return parse(null);
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Private mode: it lasts until reload. */
  }
}

let sort: SessionSort = read(SORT_KEY, (raw) => (raw === 'recent' ? 'recent' : 'project'));
let order: SessionOrder = read(ORDER_KEY, (raw) => (raw === 'message' || raw === 'manual' ? raw : 'yours'));
let folded: ReadonlySet<string> = read(FOLD_KEY, (raw) => {
  try {
    return new Set(ids(JSON.parse(raw ?? '[]')));
  } catch {
    return new Set<string>();
  }
});

/** What Settings and the sidebar's own menu call them. */
export const SORTS: { id: SessionSort; label: string }[] = [
  { id: 'project', label: 'By Space' },
  { id: 'recent', label: 'All sessions' },
];
export const ORDERS: { id: SessionOrder; label: string }[] = [
  { id: 'yours', label: 'Your latest message' },
  { id: 'message', label: 'Latest message' },
  { id: 'manual', label: 'As arranged' },
];

export function setSessionSort(next: SessionSort) {
  if (next === sort) return;
  sort = next;
  write(SORT_KEY, next);
  emit();
}

export function useSessionSort(): SessionSort {
  return useSyncExternalStore(subscribe, () => sort, () => sort);
}

/** How the lists order sessions: the one you wrote to last first, unless this device chose otherwise. */
export function setSessionOrder(next: SessionOrder) {
  if (next === order) return;
  order = next;
  write(ORDER_KEY, next);
  emit();
}

export function useSessionOrder(): SessionOrder {
  return useSyncExternalStore(subscribe, () => order, () => order);
}

/** Fold a sidebar block to its header, or open it again (the app's isGroupCollapsed). */
export function toggleFolded(id: string) {
  const next = new Set(folded);
  if (!next.delete(id)) next.add(id);
  folded = next;
  write(FOLD_KEY, JSON.stringify([...next]));
  emit();
}

export function useFoldedGroups(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => folded, () => folded);
}
