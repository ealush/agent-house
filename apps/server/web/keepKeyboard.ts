/**
 * iOS raises the keyboard only for a focus made inside the tap that asked for it: a field that
 * mounts a frame later (a new note) gets the caret but no keyboard. So, inside the tap, focus a
 * field that's already there, out of sight (16 px, so the page doesn't zoom), and the field that
 * mounts next takes the focus from it with the keyboard still up. Nothing takes it: it lets go.
 */
let keeper: HTMLInputElement | null = null;
let letGo: ReturnType<typeof setTimeout> | undefined;
/** How long the field may take to come before the keyboard goes. */
const WAIT_MS = 8000;

export function holdKeyboard() {
  if (!keeper) {
    keeper = document.createElement('input');
    keeper.setAttribute('aria-hidden', 'true');
    keeper.tabIndex = -1;
    keeper.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;pointer-events:none';
    document.body.append(keeper);
  }
  const held = keeper;
  held.focus({ preventScroll: true });
  clearTimeout(letGo);
  letGo = setTimeout(() => document.activeElement === held && held.blur(), WAIT_MS);
}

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
