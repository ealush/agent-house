/**
 * Runs `fn` every `ms` while the page is visible; returns the stop function.
 * A backgrounded tab (or a phone with the screen off) polls nothing, which
 * costs the host a git or tmux call each time, and catches up the moment it
 * is visible again instead of waiting out the interval.
 */
export function every(ms: number, fn: () => unknown): () => void {
  let missed = false;
  const timer = window.setInterval(() => {
    if (document.visibilityState === 'hidden') missed = true;
    else void fn();
  }, ms);
  const back = () => {
    if (document.visibilityState !== 'visible' || !missed) return;
    missed = false;
    void fn();
  };
  document.addEventListener('visibilitychange', back);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', back);
  };
}

/**
 * A question to the host with at most one out at a time. `ask`: now, or once more when the one out
 * is in (it may have been answered before what just changed). `tick`: a timer's, which asks only
 * when none is out, so a slow host is never asked faster than it answers.
 */
export function oneAtATime(fn: () => Promise<unknown>): { ask: () => void; tick: () => void } {
  let out = false;
  let again = false;
  const ask = () => {
    if (out) {
      again = true;
      return;
    }
    out = true;
    const done = () => {
      out = false;
      if (!again) return;
      again = false;
      ask();
    };
    fn().then(done, done);
  };
  return { ask, tick: () => void (out || ask()) };
}
