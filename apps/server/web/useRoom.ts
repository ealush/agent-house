import { useLayoutEffect, type RefObject } from 'react';
import { quietly } from './hostReach.ts';
import { whenIdle } from './idle.ts';

let rooms: typeof import('./rooms.ts') | undefined;
const load = () => quietly(() => import('./rooms.ts')).then((m) => (rooms = m), () => undefined);
whenIdle(load);

/** The page a session stands on has a little of its project's color (rooms.ts): `inside` is anything on that page. */
export function useRoom(inside: RefObject<HTMLElement | null>, project: string | null | undefined, phone: boolean) {
  useLayoutEffect(() => {
    const frame = inside.current?.closest<HTMLElement>('.pane, .main');
    if (!frame || !project) return;
    let leave: (() => void) | undefined;
    let left = false;
    const enter = () => void (left || (leave = rooms?.enter(frame, project, phone)));
    if (rooms) enter();
    else void load().then(enter);
    return () => {
      left = true;
      leave?.();
    };
  }, [project, phone]);
}
