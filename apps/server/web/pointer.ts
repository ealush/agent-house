// An iPad is touched and pointed at: a finger, then the Magic Keyboard's trackpad, a
// mouse, or the Pencil hovering. Hover styles are for the pointer, as iPadOS's own
// highlights are. A finger's tap also sets :hover in Safari, and it stayed — a button
// lit after you had left it, and a row whose hover shows more (···) took a first tap
// to show it. So <html data-touch> is set while the last pointer was a finger, and
// every :hover rule in the stylesheets is scoped :where(:root:not([data-touch])) …,
// which adds no specificity (test/hoverScope.test.ts holds them to it). A desktop
// never sets it.

let installed = false;
let last = -Infinity;

/** When you last pressed or let go of anything on this page; -Infinity since it loaded: no finger is on its way to something then. */
export const lastPress = (): number => last;

let key = -Infinity;
/** Whether a key, or a screen reader, which presses with no pointer, brought you to what opens now: not a pointer, nor nothing at all (a link, a notification). */
export const broughtByKey = (): boolean => performance.now() - key < 1000;

export function installPointer() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const root = document.documentElement;
  // A click puts a caret in a text box and :focus-visible holds there too; the ring is for when Tab
  // brought the keyboard (styles.css, data-tabbed).
  // And a control Tab reached keeps :focus-visible when it's then clicked: no ring from a press to the
  // next key. The mark (data-clicked) is on the one control that has focus, never on the page: there it
  // had every element of a long conversation styled anew at the first key you typed (~90 ms on a phone).
  let pressed = false;
  let marked: Element | null = null;
  const mark = (el: Element | null) => {
    if (el === marked) return;
    marked?.removeAttribute('data-clicked');
    marked = el && el !== document.body ? el : null;
    marked?.setAttribute('data-clicked', '');
  };
  window.addEventListener('keydown', (e) => {
    last = performance.now();
    if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) key = last;
    if (e.key === 'Tab') root.dataset.tabbed = '';
    pressed = false;
    mark(null);
  }, { capture: true });
  window.addEventListener('pointerdown', () => {
    last = performance.now();
    key = -Infinity;
    delete root.dataset.tabbed;
    pressed = true;
    mark(document.activeElement);
  }, { capture: true, passive: true });
  window.addEventListener('click', (e) => e.detail === 0 && (key = performance.now()), { capture: true });
  window.addEventListener('pointerup', () => void (last = performance.now()), { capture: true, passive: true });
  window.addEventListener('focusin', (e) => pressed && mark(e.target as Element), { capture: true });
  const touchDevice = navigator.maxTouchPoints > 0 || (typeof matchMedia === 'function' && matchMedia('(any-pointer: coarse)').matches);
  if (!touchDevice) return;
  // Whether it can be touched at all, which never changes: for a size. One by data-touch changes as a finger comes down, and moves what's under it.
  root.dataset.touchable = '';
  if (typeof matchMedia === 'function' && matchMedia('(hover: none)').matches) root.dataset.touch = '';
  // pointerover comes before the hover it would cause, so the finger's tap never lights it.
  const seen = (e: PointerEvent) => {
    const finger = e.pointerType === 'touch';
    if (finger === root.hasAttribute('data-touch')) return;
    if (finger) root.dataset.touch = '';
    else delete root.dataset.touch;
  };
  for (const t of ['pointerover', 'pointerdown', 'pointermove'] as const) window.addEventListener(t, seen, { capture: true, passive: true });
}
