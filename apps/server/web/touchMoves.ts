/**
 * A touchmove listener that can cancel moves (passive: false), there only while a touch that may
 * become a swipe is down: `arm()` when one starts, `disarm()` when it lifts or turns out to be a
 * scroll. One that is always there makes every move of every scroll wait for the page's script
 * first (iOS dispatches them synchronously), so a busy main thread held the scroll back.
 */
export function blockingMoves(target: EventTarget, onMove: (e: TouchEvent) => void, capture = true) {
  let armed = false;
  const listener = onMove as EventListener;
  return {
    arm() {
      if (armed) return;
      armed = true;
      target.addEventListener('touchmove', listener, { capture, passive: false });
    },
    disarm() {
      if (!armed) return;
      armed = false;
      target.removeEventListener('touchmove', listener, { capture });
    },
  };
}
