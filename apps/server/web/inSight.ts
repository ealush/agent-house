/** A press right after what lay over it has gone is as blind as one before: for as long as a request takes no press as it comes (askGuard.ts, SETTLE_MS). */
const AFTER_MS = 400;
/** Between two places looked at on one line. */
const STEP = 32;

/** Whether every line of `words` that shows in `room` is really there to be read: by what's on top at its place, whatever that is. */
export function inSight(words: Element, room: Element): boolean {
  const [box, clip] = [words.getBoundingClientRect(), room.getBoundingClientRect()];
  const seen = window.visualViewport;
  // A phone's keyboard may push the page up, out of what's seen of it.
  const [from, to] = seen && Math.abs(seen.scale - 1) < 0.01 ? [seen.offsetTop, seen.offsetTop + seen.height] : [0, innerHeight];
  const all = document.createRange();
  all.selectNodeContents(words);
  let lines = 0;
  for (const line of all.getClientRects()) {
    const y = line.top + line.height / 2;
    if (!line.width || y < Math.max(box.top, clip.top) || y > Math.min(box.bottom, clip.bottom)) continue;
    const [left, right] = [Math.max(line.left, box.left, 0) + 1, Math.min(line.right, box.right, innerWidth) - 1];
    if (right < left) continue;
    lines++;
    if (y < from || y > to) return false;
    for (let x = left; ; x = Math.min(x + STEP, right)) {
      if (!words.contains(document.elementFromPoint(x, y))) return false;
      if (x >= right) break;
    }
  }
  return lines > 0 || !words.textContent?.trim();
}

/** Says at any moment whether `look` holds, and has for long enough to have read it. */
export function steadily(look: () => boolean): () => boolean {
  let hidden = -Infinity;
  return () => {
    if (!look()) hidden = performance.now();
    return performance.now() - hidden >= AFTER_MS;
  };
}
