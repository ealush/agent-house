/**
 * The screen kept on while something needs it (dictation listening, Read Aloud speaking), as the
 * app keeps iOS's idle timer off for each (VoiceCapture.swift counts them). Each holder gets a
 * release; the lock goes when the last lets go. The browser drops it when the page is put away:
 * it's asked again on the way back. Where there's no Screen Wake Lock, nothing happens.
 */
type Sentinel = { release(): Promise<void>; released: boolean };
type WakeLock = { request(type: 'screen'): Promise<Sentinel> };

let holders = 0;
let sentinel: Sentinel | null = null;
let asking: Promise<void> | null = null;

const lock = (): WakeLock | undefined => (typeof navigator !== 'undefined' ? (navigator as Navigator & { wakeLock?: WakeLock }).wakeLock : undefined);

function take() {
  const wl = lock();
  if (!wl || asking || (sentinel && !sentinel.released) || document.visibilityState !== 'visible') return;
  asking = wl
    .request('screen')
    .then((s) => {
      sentinel = s;
      // Let go while it was being asked for.
      if (!holders) void s.release().catch(() => {});
    })
    .catch(() => {})
    .finally(() => (asking = null));
}

function back() {
  if (holders && document.visibilityState === 'visible') take();
}

/** Keeps the screen on until the returned release is called (once; later calls do nothing). */
export function holdAwake(): () => void {
  if (!lock()) return () => {};
  if (holders++ === 0) document.addEventListener('visibilitychange', back);
  take();
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    if (--holders > 0) return;
    document.removeEventListener('visibilitychange', back);
    const s = sentinel;
    sentinel = null;
    if (s && !s.released) void s.release().catch(() => {});
  };
}
