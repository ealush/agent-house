// Arrow keys between the items of a list: menus, pickers, the sidebar, inbox rows,
// queued messages. A container opts in with `data-rove` (its value, when set, is
// the item selector); Tab still moves in and out of it as usual. Runs after
// component handlers, so a list with its own keys (the question form) wins.

import { mayAnswer } from './askGuard.ts';
import { byPointer, takesBack } from './pressAnswers.ts';

const ITEMS = 'button, a[href], [tabindex="0"]';

/** The container's item selector; a bare `data-rove` (React renders it "true") means the default. */
const selector = (box: HTMLElement) => (box.dataset.rove && box.dataset.rove !== 'true' ? box.dataset.rove : ITEMS);

function items(box: HTMLElement): HTMLElement[] {
  return [...box.querySelectorAll<HTMLElement>(selector(box))].filter(
    (el) => !el.hasAttribute('disabled') && el.getClientRects().length > 0 && el.closest('[data-rove]') === box,
  );
}

export function roveKey(e: KeyboardEvent) {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const target = e.target as HTMLElement | null;
  if (!target || target.closest('input, textarea, select, [contenteditable="true"], .xterm')) return;
  if (pickKey(e, target)) return;
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
  // Nothing focused (a page just opened from the keyboard): the arrows go into the page's list.
  const box = target === document.body ? pageList() : target.closest<HTMLElement>('[data-rove]');
  if (!box) return;
  const list = items(box);
  if (!list.length) return;
  const at = list.indexOf(target.closest<HTMLElement>(selector(box)) ?? target);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : Math.max(0, Math.min(list.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)));
  e.preventDefault();
  list[at < 0 && e.key === 'ArrowUp' ? list.length - 1 : at < 0 && e.key === 'ArrowDown' ? 0 : next]?.focus();
}

/**
 * A segmented control or a row of tabs, as on macOS and iOS: the arrows step to
 * the next choice and pick it (←/→ across, ↑/↓ by rows, Home/End to the ends).
 * Groups with keys of their own (the agent picker) handle them first.
 */
function pickKey(e: KeyboardEvent, target: HTMLElement): boolean {
  const radio = target.closest<HTMLElement>('[role="radio"], [role="tab"]');
  const box = radio?.parentElement?.closest<HTMLElement>(radio.getAttribute('role') === 'tab' ? '[role="tablist"]' : '[role="radiogroup"]');
  if (!radio || !box) return false;
  // A tab row also roves up and down as a list (data-rove); across is ours.
  if (box.hasAttribute('data-rove') && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) return false;
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return false;
  // A single row has nothing above or below: ↑/↓ step back and forward, as a radio group's do.
  const next = radioGridMove(box, radio, e.key) ?? (e.key === 'ArrowDown' || e.key === 'ArrowUp' ? radioGridMove(box, radio, e.key === 'ArrowDown' ? 'ArrowRight' : 'ArrowLeft') : null);
  e.preventDefault();
  if (!next || next === radio) return true;
  next.focus();
  next.click();
  return true;
}

/** The list of the page in view (Inbox, History), if it has one: on top, not under New session. */
export function pageList(): HTMLElement | null {
  return (
    [...document.querySelectorAll<HTMLElement>('.page[data-rove]')].find((el) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return false;
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 200));
      return !!top && el.contains(top);
    }) ?? null
  );
}

/**
 * Arrow keys across a grid of buttons (the agent picker): the nearest item in that
 * direction, by where they sit on screen, so it follows however the grid wraps.
 */
export function gridMove(box: HTMLElement, from: HTMLElement, key: string): HTMLElement | null {
  const dir = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[key];
  if (!dir) return null;
  const c = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  const a = c(from);
  let best: HTMLElement | null = null;
  let score = Infinity;
  const all = [...box.querySelectorAll<HTMLElement>('button:not([disabled])')].filter((el) => el.getClientRects().length > 0);
  for (const el of all) {
    if (el === from) continue;
    const b = c(el);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const along = dx * dir[0] + dy * dir[1];
    if (along <= 1) continue;
    const across = Math.abs(dx * dir[1]) + Math.abs(dy * dir[0]);
    const d = along + across * 2;
    if (d < score) [score, best] = [d, el];
  }
  return best;
}

/**
 * A radio group laid out as a grid: ←/→ step through the choices in reading
 * order and wrap, ↑/↓ move between rows (gridMove), Home/End go to the ends.
 */
export function radioGridMove(box: HTMLElement, from: HTMLElement, key: string): HTMLElement | null {
  const all = [...box.querySelectorAll<HTMLElement>('button:not([disabled])')].filter((el) => el.getClientRects().length > 0);
  if (!all.length) return null;
  const at = all.indexOf(from);
  if (key === 'Home') return all[0];
  if (key === 'End') return all.at(-1)!;
  if (key === 'ArrowLeft' || key === 'ArrowRight') return all[(at + (key === 'ArrowRight' ? 1 : -1) + all.length) % all.length];
  return gridMove(box, from, key);
}

/** Focus a page's first item: the keyboard into the main view when no session is open. */
export function focusPage(): boolean {
  const box = pageList();
  const first = box ? items(box)[0] : null;
  first?.focus();
  return !!first;
}

/** Focus the first item of a list once it is drawn (a menu opened from the keyboard): the one it names (`data-first`), and not its header's Back or Close. Whoever stands on a line of it by then stays there. */
export function focusFirst(box: HTMLElement | null) {
  requestAnimationFrame(() => {
    if (!box || (box !== document.activeElement && box.contains(document.activeElement))) return;
    const all = items(box);
    (all.find((el) => el.matches('[data-first]')) ?? all.find((el) => !el.closest('header')) ?? all[0])?.focus();
  });
}

/** What the page itself last moved the keyboard to, and when, while it's still there. */
let given: { el: HTMLElement; at: number } | null = null;

/**
 * The keyboard goes to `el` because what it was on has gone or moved. Nobody chose it, so Enter or Space
 * pressed on and on doesn't open it: a press counts there after a pause, as on a request that has just
 * come (askGuard.ts). A click counts at once.
 *
 * The page stays where you left it: focus() would scroll to where the item is drawn, and it may still glide in from
 * under the window (useFlip.ts). Only who goes by keys has to see where the keyboard went.
 */
export function handTo(el: HTMLElement) {
  // Now, not the key that did it: that one is older than this too.
  given = { el, at: performance.now() };
  const was = byPointer();
  el.focus({ preventScroll: true });
  takesBack(el, was);
  if (keyed) void show(el);
}

/** The last thing you did here was a key: no press, and no scroll of your own. */
let keyed = false;

/** The list has moved what the page gave the keyboard to: who goes by keys still sees it where it stands now. */
export function keepInSight() {
  if (keyed && given && document.activeElement === given.el) void show(given.el);
}

/** Once it stands, it's scrolled into view, if it isn't all there and the keyboard is still on it. */
async function show(el: HTMLElement) {
  const glides = () => (el.closest('[data-flip]') ?? el).getAnimations().filter((a) => a.id === 'flip');
  for (let all = glides(); all.length; all = glides()) await Promise.allSettled(all.map((a) => a.finished));
  if (keyed && document.activeElement === el) el.scrollIntoView({ block: 'nearest' });
}

/**
 * When the focused item of a list goes away (an answered card, a hidden conversation),
 * focus moves to the item that took its place, as in a native list, instead of falling
 * to the page where the next key does nothing (handTo). Returns the uninstaller.
 */
export function keepListFocus(): () => void {
  // The last list item focused. Removing a focused element fires no focusout in every
  // browser, so removals are noticed by watching the page change.
  let last: { el: HTMLElement; box: HTMLElement; index: number } | null = null;
  const onIn = (e: FocusEvent) => {
    const el = e.target as HTMLElement;
    if (el !== given?.el) given = null;
    const box = el.closest<HTMLElement>('[data-rove]');
    if (!box) return void (last = null);
    // Its place in the list: the item it is, or the nearest one before it (a card's
    // option buttons sit under the card's title, which is the list item). By document
    // order only: measuring every item here (items()) laid out a whole review diff,
    // 12,000 lines in files off screen, on every click into it.
    const list = [...box.querySelectorAll<HTMLElement>(selector(box))];
    const own = el.closest<HTMLElement>(selector(box));
    let index = own ? list.indexOf(own) : -1;
    if (index < 0) {
      let lo = 0;
      let hi = list.length - 1;
      // The last item before it, by a binary search on document position.
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid].compareDocumentPosition(el) & (Node.DOCUMENT_POSITION_FOLLOWING | Node.DOCUMENT_POSITION_CONTAINED_BY)) (index = mid), (lo = mid + 1);
        else hi = mid - 1;
      }
    }
    last = { el, box, index };
  };
  const mo = new MutationObserver(() => {
    if (!last || last.el.isConnected) return;
    const { box, index } = last;
    last = null;
    if (!box.isConnected || index < 0) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    // The item now in its place, or the nearest after it (else before it) that can take focus.
    const list = [...box.querySelectorAll<HTMLElement>(selector(box))];
    const usable = (x: HTMLElement) => !x.hasAttribute('disabled') && x.getClientRects().length > 0 && x.closest('[data-rove]') === box;
    const at = Math.min(index, list.length - 1);
    const next = list.slice(at).find(usable) ?? list.slice(0, at).reverse().find(usable);
    if (next) handTo(next);
  });
  const onClick = (e: MouseEvent) => {
    if (!given?.el.contains(e.target as Node) || mayAnswer(given.at)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  // Page Up and Page Down scroll too, and so does Space on a link.
  const byKey = (e: KeyboardEvent) => void (keyed = !e.key.startsWith('Page') && !(e.key === ' ' && (e.target as Element).matches('a')));
  const byHand = () => void (keyed = false);
  const HAND = ['pointerdown', 'wheel', 'touchmove'];
  window.addEventListener('keydown', byKey, true);
  for (const t of HAND) window.addEventListener(t, byHand, { capture: true, passive: true });
  mo.observe(document.body, { childList: true, subtree: true });
  document.addEventListener('focusin', onIn);
  window.addEventListener('click', onClick, true);
  return () => {
    mo.disconnect();
    document.removeEventListener('focusin', onIn);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('keydown', byKey, true);
    for (const t of HAND) window.removeEventListener(t, byHand, true);
  };
}

/**
 * A radio group or a row of tabs is one stop for Tab, as a native one is (A11Y-19): its chosen
 * item (or its first) takes Tab, the rest only the arrows (pickKey above). Set as Tab is
 * pressed, before the browser moves focus, so a group drawn a moment ago is one stop too, and
 * nothing has to watch the page change.
 */
export function singleTabStops(root: ParentNode = document) {
  for (const group of root.querySelectorAll<HTMLElement>('[role="radiogroup"], [role="tablist"]')) {
    const items = [...group.querySelectorAll<HTMLElement>('[role="radio"], [role="tab"]')].filter((el) => el.closest('[role="radiogroup"], [role="tablist"]') === group && !el.hasAttribute('disabled'));
    if (!items.length) continue;
    const on = items.find((el) => el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true') ?? items[0];
    const focused = items.find((el) => el === document.activeElement);
    for (const el of items) el.tabIndex = el === (focused ?? on) ? 0 : -1;
  }
}

export function installTabStops() {
  window.addEventListener('keydown', (e) => e.key === 'Tab' && singleTabStops(), true);
}
