import { useId, useInsertionEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { whenIdle } from './idle.ts';
import { loadRooms } from './theme.ts';

let rooms: typeof import('./rooms.ts') | undefined;
const load = () => loadRooms().then((m) => (rooms = m), () => undefined);
whenIdle(load);

/**
 * The page a session stands on has a little of its project's color (rooms.ts): `inside` is anything on that page, and has the id this returns.
 * It's there before anything on that page is measured (a conversation goes to its end as it comes): put on after that, all of it is styled twice.
 */
export function useRoom(inside: RefObject<HTMLElement | null>, project: string | null | undefined, phone: boolean): string {
  const id = useId();
  const leave = useRef<(() => void) | null>(null);
  const enter = (at: HTMLElement | null) => {
    const frame = at?.closest<HTMLElement>('.pane, .main');
    if (!frame || leave.current) return;
    let left = false;
    let out: (() => void) | undefined;
    const go = () => void (left || (out = rooms?.enter(frame, project ?? null, phone)));
    leave.current = () => {
      left = true;
      out?.();
    };
    if (rooms) go();
    else void load().then(go);
  };
  // As its nodes are put on the page, before their refs are given.
  useInsertionEffect(() => {
    enter(inside.current ?? document.getElementById(id));
    return () => {
      leave.current?.();
      leave.current = null;
    };
  }, [project, phone]);
  // Not on the page yet by then: what it stands in came with it.
  useLayoutEffect(() => enter(inside.current), [project, phone]);
  return id;
}
