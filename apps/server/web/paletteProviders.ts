// The command palette's live branches (open sessions, the queue, models), registered by the
// components that have them as they mount. Apart from the tree and its search (palette.ts), which
// load with the palette.
import type { IconName } from './icons.tsx';
import type { CommandId, SearchTerms } from './shortcuts.ts';

export type PaletteNode = {
  /** Unique within its parent; the path of keys identifies a node. */
  key: string;
  label: string;
  icon?: IconName;
  /** A session or agent: its logo, as in the sidebar, instead of `icon` (null is a shell). */
  agent?: string | null;
  /** One line under the label (a description, a session's project). */
  detail?: string;
  /** Related words. A query that hits only these ranks under one that hits the name. */
  terms?: SearchTerms;
  /** A catalog command: its chord shows on the row, and choosing it runs it. */
  command?: CommandId;
  /** Any other action. Runs after the palette closes. */
  run?: () => void;
  /** ⌘↵ (Ctrl+↵): the other way to run it, beside what's on screen (a session, as a new pane). */
  beside?: () => void;
  /** A category. */
  children?: PaletteNode[];
};

/** Where a provider's nodes go in the static tree. */
export type ProviderId = 'sessions' | 'notes' | 'queue' | 'models' | 'efforts' | 'modes' | 'tiles' | 'projects' | 'agents' | 'settings';

type Provider = () => PaletteNode[] | Promise<PaletteNode[]>;
const providers = new Map<ProviderId, Provider[]>();

/** The newest registration wins (the focused pane registers last). Returns the unregister. */
export function registerProvider(id: ProviderId, fn: Provider): () => void {
  const list = providers.get(id) ?? [];
  list.push(fn);
  providers.set(id, list);
  return () => {
    const at = list.indexOf(fn);
    if (at >= 0) list.splice(at, 1);
  };
}

export async function provide(id: ProviderId): Promise<PaletteNode[]> {
  const fn = providers.get(id)?.at(-1);
  if (!fn) return [];
  try {
    return await fn();
  } catch {
    return [];
  }
}
