import { HEIGHTS, heights } from './QueueRoom.tsx';

/** How tall each row of a session's queue stood, on this device, for its place the next time. The newest 50. */
export function keepRowHeights(uid: string, rows: number[]) {
  const all = heights();
  const was = all.find(([u]) => u === uid);
  if (was?.[1] === innerWidth && was[2].join() === rows.join()) return;
  try {
    localStorage.setItem(HEIGHTS, JSON.stringify([[uid, innerWidth, rows], ...all.filter(([u]) => u !== uid)].slice(0, 50)));
  } catch {
    /* Private mode: its place is a guess again. */
  }
}
