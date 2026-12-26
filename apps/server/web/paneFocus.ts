// The keyboard into a pane (Workspace.tsx), apart from it: the page has this before the panes.

/**
 * What takes the keyboard in a pane, best first: a field asked for, a chooser's filter,
 * then the session's view: its terminal when that shows, else (the GUI) its composer.
 */
const PANE_FOCUS = ['[data-autofocus]', '.pane-picker-filter', '.xterm-helper-textarea', '.composer textarea', 'input:not([type="hidden"])', 'textarea', 'button'];

export function focusIn(pane: HTMLElement) {
  const target = PANE_FOCUS.map((q) => [...pane.querySelectorAll<HTMLElement>(q)].find((x) => x.getClientRects().length > 0)).find(Boolean);
  target?.focus({ preventScroll: true });
}

/**
 * Give a pane the keyboard at once, inside the keystroke that moved to it, so the next
 * key typed lands there and not in the pane just left. A session pane picks its own input
 * (Session.tsx: composer, question or terminal); a chooser, its first field. The
 * Workspace's per-frame claim follows up for anything still loading.
 */
export function focusPaneNow(paneId: string) {
  const el = document.querySelector<HTMLElement>(`.pane[data-pane="${CSS.escape(paneId)}"]`);
  if (!el || !el.getClientRects().length) return;
  const a = document.activeElement;
  if (a?.closest('dialog[open], [role="dialog"]') || document.querySelector('.scratchpad')) return;
  const body = el.querySelector('.session-body');
  const asked = new Event('ah:take-keyboard', { cancelable: true });
  if (body && !body.dispatchEvent(asked)) return;
  focusIn(el);
}
