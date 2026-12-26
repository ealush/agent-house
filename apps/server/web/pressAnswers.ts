// On a card with answers a key answers: Space or Enter on a choice, its digit from anywhere on the card. A mouse takes the
// keyboard there as it comes down, before anything is pressed: slide off again, come down with another button, or press
// only the card's words, and nothing is given, but the words you go on typing are ("Take 2 of them").
// So a pointer doesn't bring the keyboard into such a card, unless its click picked something there, or it came to write
// there. Who was writing goes on writing, the caret where it was, also after an answer: one the host didn't take would be
// given again by the next space. Tab, the arrows, a screen reader and what the page does by itself don't come this way.

/** Whatever holds answers. (A button that confirms says so itself: ConfirmButton.tsx.) */
const HOLDS = '.ask-panel, .ask-banner, .card-needs, section[aria-label="Notices"], .ns-trust, .up-next';
const FIELDS = 'textarea, select, [contenteditable="true"], input:not([type="checkbox"], [type="radio"])';
const CONTROLS = 'button, a[href], summary, input';
/** Picked in a form, where more keys may follow; it isn't sent. */
const PICKS = '[role="radio"], [role="checkbox"]';

const cardOf = (el: Element | null | undefined) => el?.closest(HOLDS) ?? null;
/** Whether the keyboard is on the card already, and not to write there. (The whole card: the Inbox's holds a panel.) */
const isOn = (card: Element | null, el: Element | null) => {
  if (!card || !el || el.matches(FIELDS)) return false;
  let all = card;
  for (let up = cardOf(card.parentElement); up; up = cardOf(up.parentElement)) all = up;
  return all.contains(el);
};

let installed = false;
export function installPressAnswers(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  let finger = false;
  /** The mouse's press on a card: on which of its controls, if any, and where the keyboard was. */
  let press: { on: HTMLElement | null; card: Element | null; had: Element | null; stays: boolean } | null = null;

  window.addEventListener('pointerdown', (e) => void (finger = e.pointerType === 'touch'), { capture: true, passive: true });
  window.addEventListener('mousedown', (e) => {
    press = null;
    const at = e.target instanceof Element ? e.target : null;
    if (!at || at.closest(FIELDS)) return;
    const on = at.closest<HTMLElement>(CONTROLS);
    const card = cardOf(at);
    if (!card && !on?.hasAttribute('data-confirms')) return;
    const had = document.activeElement;
    // A finger's comes with its click.
    if (!finger) press = { on, card, had, stays: false };
    if (on) {
      if (!finger) e.preventDefault();
    } else if (card && !isOn(card, had)) {
      // Its words can still be selected; what holds them just isn't there for the keyboard at the moment.
      const took: Array<[Element, string]> = [];
      for (let el: Element | null = at; el; el = el.parentElement) {
        const tab = el.getAttribute('tabindex');
        if (tab !== null && cardOf(el)) (took.push([el, tab]), el.removeAttribute('tabindex'));
      }
      setTimeout(() => took.forEach(([el, tab]) => el.setAttribute('tabindex', tab)));
    }
  }, true);
  window.addEventListener('click', (e) => {
    const { on, card, had } = press ?? {};
    if (!press || !on || e.detail === 0 || !(e.target instanceof Element) || e.target.closest(CONTROLS) !== on) return;
    if (!on.matches(PICKS) && !isOn(card ?? null, had ?? null)) return;
    press.stays = true;
    on.focus({ preventScroll: true });
  }, true);
  // Whatever a press did after all (a label takes the keyboard to its box): its click, if any, comes in the same breath.
  window.addEventListener('mouseup', (e) => {
    const p = press;
    // On Linux the middle button puts what was last selected where the keyboard is: in the words.
    if (p?.on && e.button === 1) e.preventDefault();
    if (p) setTimeout(() => {
      const at = document.activeElement;
      if (p.stays || at === p.had || isOn(p.card, p.had)) return;
      const nowhere = !at || at === document.body;
      const inside = !nowhere && !!cardOf(at) && !at.matches(FIELDS);
      if (!inside && !(nowhere && getSelection()?.isCollapsed !== false)) return;
      if (p.had instanceof HTMLElement && p.had.matches(FIELDS) && p.had.isConnected) p.had.focus({ preventScroll: true });
      else if (inside) (at as HTMLElement).blur();
    });
  }, true);
}
