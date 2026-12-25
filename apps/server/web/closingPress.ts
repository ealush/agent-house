// A press outside an open menu closes it, and does nothing else: not what it lands on, an approval's Yes
// included, nor the focus or the terminal under it. As a native menu's, and AhMenuView's, with a mouse, a
// finger or a pen. A finger that goes on to scroll still scrolls.

/** After a finger lifts, its click may take this long to come. */
const CLICK_MS = 700;
const EATEN = ['mousedown', 'mouseup', 'click', 'auxclick', 'dblclick', 'contextmenu'] as const;

/** What the browser makes of the press `down` began is nobody's, until its click has come or can't any more. */
function eatPress(down: PointerEvent): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const eat = (e: MouseEvent) => {
    // A key's click, or a screen reader's, is no press.
    if (e.type === 'click' && e.detail === 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'click' || e.type === 'auxclick') done();
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== down.pointerId) return;
    e.stopPropagation();
    timer = setTimeout(done, e.pointerType === 'mouse' ? 50 : CLICK_MS);
  };
  const next = (e: PointerEvent) => e !== down && done();
  // Taken over by a scroll: no click will come.
  const cancel = (e: PointerEvent) => e.pointerId === down.pointerId && done();
  const done = () => {
    clearTimeout(timer);
    for (const t of EATEN) removeEventListener(t, eat, true);
    removeEventListener('pointerup', up, true);
    removeEventListener('pointerdown', next, true);
    removeEventListener('pointercancel', cancel, true);
  };
  for (const t of EATEN) addEventListener(t, eat, true);
  addEventListener('pointerup', up, true);
  addEventListener('pointerdown', next, true);
  addEventListener('pointercancel', cancel, true);
}

/** Until the returned function is called, a press that isn't `inside` closes, and does only that. */
export function onPressOutside(inside: (target: Element) => boolean, close: () => void): () => void {
  const down = (e: PointerEvent) => {
    const target = e.target as Element;
    if (inside(target)) return;
    e.stopPropagation();
    eatPress(e);
    close();
  };
  addEventListener('pointerdown', down, true);
  return () => removeEventListener('pointerdown', down, true);
}
