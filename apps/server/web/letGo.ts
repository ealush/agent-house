/**
 * A dialog on its way out stays to be seen, not to be typed into: focus is back where it was at
 * once, so what you type right after Escape lands there, and a click reaches the page, while the
 * dialog's motion goes on over it. As a modal it would keep the page behind it inert until the motion's end.
 *
 * It goes on as a popover, still above everything and with its dim. Another Escape in that time is
 * nobody's, as before: it was meant for the dialog, not for what's behind it (in a terminal it would
 * interrupt the agent). So is the second of a double click: that one was meant for the dialog too.
 *
 * With no `opener` the keyboard is nobody's: something chosen in the dialog is still to come.
 *
 * Returns what makes it a modal dialog again (its owner kept it), or null when it can't let go
 * (not a modal dialog, or a browser without popovers): then it leaves as it did.
 */
export function letGo(el: HTMLElement, opener: Element | null): { back: () => void; gone: () => void } | null {
  if (!(el instanceof HTMLDialogElement) || !el.matches(':modal') || !('showPopover' in el)) return null;
  const inside = document.activeElement;
  // Drawn all along: hidden for a moment, what's scrolled in it would jump to its top.
  el.style.display = getComputedStyle(el).display;
  // Nor does it arrive again: its entry would start over with the popover (Reduce Motion's fade says !important).
  el.style.setProperty('animation', 'none', 'important');
  el.dataset.leaving = '';
  el.close();
  el.popover = 'manual';
  el.showPopover();
  // Its look, and what asks whether a dialog is open, go by `open`.
  el.setAttribute('open', '');
  el.inert = true;
  // Not left to `close()`: a field that took focus as the dialog was drawn is what it would go back to.
  if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) opener.focus({ preventScroll: true });
  else (document.activeElement as HTMLElement | null)?.blur();

  const swallow = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const again = (e: MouseEvent) => {
    if (e.detail < 2) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const CLICKS = ['mousedown', 'click', 'dblclick'] as const;
  addEventListener('keydown', swallow, true);
  for (const t of CLICKS) addEventListener(t, again, true);
  const gone = () => {
    removeEventListener('keydown', swallow, true);
    for (const t of CLICKS) removeEventListener(t, again, true);
  };

  const back = () => {
    gone();
    if (!el.isConnected) return;
    // A question its owner asked first is over it: a modal dialog again once that's answered.
    const over = [...document.querySelectorAll<HTMLDialogElement>('dialog:modal')].find((d) => el.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (over) return void setTimeout(back, 120);
    el.hidePopover();
    el.removeAttribute('popover');
    el.removeAttribute('open');
    el.inert = false;
    el.style.display = '';
    el.style.removeProperty('animation');
    delete el.dataset.leaving;
    el.showModal();
    if (inside instanceof HTMLElement && el.contains(inside)) inside.focus({ preventScroll: true });
  };
  return { back, gone };
}

/** Whether the dialog `selector` finds is on its way out: its key pressed again opens it anew. */
export const onItsWayOut = (selector: string) => !!document.querySelector(`${selector}[data-leaving]`);

/** Whether a dialog's `close` is only that, not its end. */
export const lettingGo = (el: HTMLElement) => 'leaving' in el.dataset;
