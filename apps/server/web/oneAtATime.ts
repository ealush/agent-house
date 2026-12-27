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
