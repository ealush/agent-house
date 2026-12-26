// Spaces in the web client (docs/spec/17-spaces.md): each host's list, read again when the
// hub says its list changed (state `spaces.revision`) or the hosts do. A host without the
// `spaces` feature (an older one) has no list; its projects still come from its sessions.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { hubSpaces, type HostApi, type SpaceView, type SpacesList, type State } from './api.ts';

/** Opens New Space (App.tsx), from a project when one's given: the one form there is, wherever it's asked for. */
export const newSpace = (from: { project?: string; host?: string } = {}) => window.dispatchEvent(new CustomEvent('ah:new-space', { detail: from }));

export type HostSpaces = { host: string; list: SpacesList };

/** Every host's Spaces list that answered (`read`: any has, so an empty one means none), and a way to read them again now. */
export function useSpaces(state: State | null, clientFor: (host: string) => HostApi): { lists: HostSpaces[]; read: boolean; reload: () => void } {
  const [answered, setLists] = useState<HostSpaces[] | null>(null);
  // Until then, this host's own as the page read it last, or asked for it while it loaded.
  const [, early] = useState(false);
  useEffect(() => void hubSpaces.asked?.then(() => early(true)), []);
  const hub = state?.hostname;
  const lists = useMemo(() => answered ?? (hub && hubSpaces.list ? [{ host: hub, list: hubSpaces.list }] : []), [answered, hub, hubSpaces.list]);
  const [bump, setBump] = useState(0);
  const hosts = (state?.hosts ?? []).filter((h) => h.online).map((h) => h.name);
  // The hub's own list is offered only when it says it has one; a peer is asked and may not.
  const asked = hosts.filter((h) => h !== state?.hostname || (state.features?.spaces ?? 0) > 0);
  const key = `${hub ?? ''}|${state?.spaces?.revision ?? ''}|${asked.join(',')}|${bump}`;
  useEffect(() => {
    // Before the first state nobody is asked: that isn't an answer of no Spaces.
    if (!hub) return;
    let live = true;
    void Promise.all(asked.map((host) => clientFor(host).spaces().then((list) => ({ host, list }), () => null))).then((got) => {
      if (!live) return;
      const answers = got.filter((x): x is HostSpaces => !!x);
      hubSpaces.list = answers.find((x) => x.host === hub)?.list ?? null;
      setLists(answers);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const reload = useCallback(() => setBump((n) => n + 1), []);
  return { lists, read: !!(answered ?? (hub && hubSpaces.list)), reload };
}

/** The plain Spaces, as the Inbox's menu places them: empty ones are Spaces too. */
export function plainSpaces(lists: HostSpaces[]): Array<{ project: string; host: string }> {
  return lists.flatMap((l) => l.list.spaces.filter((s) => s.kind === 'space').map((s) => ({ project: s.name, host: l.host })));
}

/** A Space as its host lists it, if it does. */
export function spaceOn(lists: HostSpaces[], host: string, name: string): SpaceView | null {
  return lists.find((l) => l.host === host)?.list.spaces.find((s) => s.name === name) ?? null;
}

/** "Repository", "Folder", "Space": what a Space is, in its settings. */
export const KIND_LABEL: Record<SpaceView['kind'], string> = { space: 'Space', repo: 'Repository', folder: 'Folder' };
