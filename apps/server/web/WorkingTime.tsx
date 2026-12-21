import { useSyncExternalStore } from 'react';
import { elapsed } from './activity.ts';

// Only the visible clocks redraw each second. No live region announces every tick.
const readers = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let second = Math.floor(Date.now() / 1000);
function tick() {
  second = Math.floor(Date.now() / 1000);
  for (const notify of readers) notify();
}
function subscribe(notify: () => void) {
  readers.add(notify);
  if (readers.size === 1) {
    tick();
    timer = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
  }
  return () => {
    readers.delete(notify);
    if (!readers.size) {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    }
  };
}
const read = () => second;

export function WorkingTime({ since }: { since: number }) {
  const now = useSyncExternalStore(subscribe, read);
  const seconds = Math.max(0, Math.floor(now - since));
  return <time className="working-time" dir="ltr" dateTime={`PT${seconds}S`} title="Time working">{elapsed(seconds)}</time>;
}
