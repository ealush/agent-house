/** How long the field may take to come before the keyboard goes. */
export const WAIT_MS = 8000;

/**
 * The caret in a field that is about to mount: looked for after `delay`, then on every frame, as
 * a slow phone may take longer to draw it. Given up once the focus goes anywhere else: you moved on.
 */
export function focusWhenThere(selector: string, delay = 0) {
  const look = (from: Element | null, until: number) => {
    const field = document.querySelector<HTMLElement>(selector);
    field?.focus();
    const on = document.activeElement;
    if ((field && on === field) || performance.now() > until) return;
    if (on && on !== document.body && on !== from) return;
    requestAnimationFrame(() => look(from, until));
  };
  const start = () => look(document.activeElement, performance.now() + WAIT_MS);
  if (delay) setTimeout(start, delay);
  else requestAnimationFrame(start);
}
