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
  written = null;
  const el = document.querySelector<HTMLElement>(`.pane[data-pane="${CSS.escape(paneId)}"]`);
  if (!el || !el.getClientRects().length) return;
  const a = document.activeElement;
  if (a?.closest('dialog[open], [role="dialog"]') || document.querySelector('.scratchpad')) return;
  const body = el.querySelector('.session-body');
  const asked = new Event('ah:take-keyboard', { cancelable: true });
  if (body && !body.dispatchEvent(asked)) return;
  focusIn(el);
}

/** A screen over the panes (New session) has the keyboard. One in a pane is that pane's. */
export const screenOver = () => [...document.querySelectorAll('[data-focus-owner]')].some((el) => !el.closest('.workspace'));

let written: Element | null = null;
/** You were writing here, outside the panes, as they came: the keyboard stays, till a pane is gone to. */
export const stillWriting = (el: Element | null) => !!el && el === written;

/** The panes come (`draw`, at once) while you write: the keyboard stays in that box, or goes on in it as its session's pane has it now, the caret where it was. */
export function keepWriting(draw: () => void) {
  const box = document.activeElement;
  const text = box instanceof HTMLTextAreaElement ? box : null;
  const [from, to, words] = [text?.selectionStart, text?.selectionEnd, text?.value];
  draw();
  if (box?.isConnected && box !== document.body) return void (written = box);
  const pane = document.querySelector<HTMLElement>('.workspace .pane.focused');
  if (pane) focusPaneNow(pane.dataset.pane!);
  const now = document.activeElement;
  if (now instanceof HTMLTextAreaElement && now.value === words) now.setSelectionRange(from!, to!);
}
