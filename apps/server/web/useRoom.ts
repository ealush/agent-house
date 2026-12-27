import { useLayoutEffect, type RefObject } from 'react';
import { quietly } from './hostReach.ts';

let rooms: typeof import('./rooms.ts') | null = null;

/** The page a session stands on has a little of its project's color (rooms.ts): `inside` is anything on that page. */
export function useRoom(inside: RefObject<HTMLElement | null>, project: string | null | undefined, phone: boolean) {
  useLayoutEffect(() => {
    const frame = inside.current?.closest<HTMLElement>('.pane, .main');
    if (!frame || !project) return;
    let leave: (() => void) | null | undefined = null;
    const enter = () => void (leave === undefined || (leave = rooms!.enter(frame, project, phone)));
    if (rooms) enter();
    else void quietly(() => import('./rooms.ts')).then((m) => ((rooms = m), enter()), () => {});
    return () => {
      leave?.();
      leave = undefined;
    };
  }, [project, phone]);
}
